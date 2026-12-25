import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { AnimationMixer, LoopOnce, Quaternion, Vector3 } from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';

globalThis.self = globalThis;
globalThis.ProgressEvent ??= class ProgressEvent extends Event {};

const turns = { demoman: 47, heavy: 45, medic: 48, pyro: 46.5, rocket_trooper: 47.5, scout: 49 };
const strafes = ['run_left', 'run_right'];
const clips = [
  'idle', 'run', 'jump_tuck', 'fire_recoil', 'death', 'run_fwd', 'run_back', ...strafes,
  'death_front', 'death_back', 'death_left', 'death_right', 'death_launch',
];

function readModel(name, revision) {
  const path = `public/models/${name}.glb`;
  const bytes = revision
    ? execFileSync('git', ['show', `${revision}:${path}`], { maxBuffer: 8 << 20 })
    : readFileSync(path);
  assert.equal(bytes.toString('ascii', 0, 4), 'glTF');
  assert.equal(bytes.readUInt32LE(4), 2);
  assert.equal(bytes.readUInt32LE(8), bytes.length);
  assert.equal(bytes.toString('ascii', 16, 20), 'JSON');
  const end = 20 + bytes.readUInt32LE(12);
  const doc = JSON.parse(bytes.subarray(20, end));
  const data = bytes.subarray(end + 8);
  assert.equal(bytes.toString('ascii', end + 4, end + 8), 'BIN\0');
  assert.equal(bytes.readUInt32LE(end), data.length);
  return { doc, data };
}

function staticContent({ doc, data }) {
  const { animations, accessors, buffers, bufferViews, ...scene } = doc;
  const tracks = new Set(animations.flatMap(a => a.samplers.flatMap(s => [s.input, s.output])));
  const animatedViews = new Set([...tracks].map(i => accessors[i].bufferView));
  const views = bufferViews.map((view, index) => {
    if (animatedViews.has(index)) return null;
    const stored = view.extensions?.EXT_meshopt_compression ?? view;
    assert.equal(stored.buffer, 0);
    const start = stored.byteOffset ?? 0;
    const bytes = data.subarray(start, start + stored.byteLength);
    assert.equal(bytes.length, stored.byteLength);
    const { byteOffset, ...layout } = view;
    return { layout, bytes };
  });
  const geometry = accessors.flatMap((a, index) => tracks.has(index) ? [] : [[index, a]]);
  const untouched = animations.filter(a => !strafes.includes(a.name));
  return { scene, geometry, views, untouched };
}

async function loadRig({ doc, data }) {
  delete doc.materials;
  delete doc.images;
  delete doc.textures;
  for (const mesh of doc.meshes) for (const p of mesh.primitives) delete p.material;
  doc.buffers[0].uri = 'data:application/octet-stream;base64,' + data.toString('base64');
  const loader = new GLTFLoader().setMeshoptDecoder(MeshoptDecoder);
  const { scene, animations } = await loader.parseAsync(JSON.stringify(doc), '');
  const byName = new Map(animations.map(a => [a.name, a]));
  assert.deepEqual(animations.map(a => a.name).sort(), [...clips].sort());
  const mixer = new AnimationMixer(scene);
  const bones = {};
  const meshes = [];
  scene.traverse(obj => {
    if (obj.name) bones[obj.name.replaceAll('_', '')] = obj;
    if (obj.isSkinnedMesh) meshes.push(obj);
  });
  scene.updateMatrixWorld(true);
  const position = name => bones[name].getWorldPosition(new Vector3());
  const rotation = name => bones[name].getWorldQuaternion(new Quaternion());
  function play(name) {
    mixer.stopAllAction();
    const clip = byName.get(name);
    const action = mixer.clipAction(clip).reset().setLoop(LoopOnce, 1).play();
    action.clampWhenFinished = true;
    return phase => {
      action.time = phase * clip.duration;
      mixer.update(0);
      scene.updateMatrixWorld(true);
    };
  }
  return { byName, position, rotation, play, meshes };
}

function checkTracks(original, candidate) {
  for (const [name, clip] of original.byName) {
    const next = candidate.byName.get(name);
    assert(next.validate(), `Invalid keyframes in ${name}`);
    assert.equal(next.duration, clip.duration, name);
    assert.deepEqual(next.tracks.map(t => t.name), clip.tracks.map(t => t.name), name);
    for (const [index, track] of next.tracks.entries()) {
      const previous = clip.tracks[index];
      assert.equal(track.getInterpolation(), previous.getInterpolation());
      if (!strafes.includes(name)) {
        assert.deepEqual(track.times, previous.times, name);
        assert.deepEqual(track.values, previous.values, `${name} changed ${track.name}`);
      }
    }
  }
}

function legProbes({ position, meshes }) {
  const left = position('shinL');
  const length = position('thighL').distanceTo(left) + left.distanceTo(position('footL'));
  const kneeHalfHeight = length * 0.18;
  const knees = { L: [], R: [] };
  const feet = [];
  const v = new Vector3();
  for (const mesh of meshes) {
    const { position: vertices, skinIndex } = mesh.geometry.attributes;
    for (let i = 0; i < vertices.count; i++) {
      const sample = () => mesh.getVertexPosition(i, v).applyMatrix4(mesh.matrixWorld);
      const { y } = sample();
      if (y < left.y * 0.65) feet.push(sample);
      const joint = mesh.skeleton.bones[skinIndex.getX(i)].name;
      const side = joint.at(-1);
      if (/^(shin|thigh|kneepad|shorts_hem)/.test(joint) && Math.abs(y - left.y) <= kneeHalfHeight) {
        knees[side].push(sample);
      }
    }
  }
  assert(feet.length && knees.L.length && knees.R.length);
  return {
    length,
    sole: () => Math.min(...feet.map(sample => sample().y)),
    gap: axis => Math.min(...knees.L.map(sample => sample().dot(axis)))
      - Math.max(...knees.R.map(sample => sample().dot(axis))),
  };
}

function measureStrafe(rig, legs, reference, name) {
  const { byName, play, position, rotation } = rig;
  const direction = name === 'run_left' ? 1 : -1;
  const pose = play(name);
  const clip = byName.get(name);
  const phases = new Set(Array.from({ length: 201 }, (_, i) => i / 200));
  let seam = 0;
  for (const track of clip.tracks) {
    for (const t of track.times) phases.add(t / clip.duration);
    const last = track.values.length - track.getValueSize();
    for (let i = 0; i < track.getValueSize(); i++) {
      seam = Math.max(seam, Math.abs(track.values[i] - track.values[last + i]));
    }
  }
  const angles = { pelvis: [], spine: [], chest: [], head: [], weaponR: [] };
  const soles = [];
  const strides = [];
  const lifts = [];
  let kneeSpacing = Infinity;
  let gap = Infinity;
  for (const phase of [...phases].sort((a, b) => a - b)) {
    pose(phase);
    for (const [joint, values] of Object.entries(angles)) {
      const delta = rotation(joint).multiply(reference[joint]);
      const forward = new Vector3(0, 0, 1).applyQuaternion(delta);
      values.push(direction * Math.atan2(forward.x, forward.z) * 180 / Math.PI);
    }
    const axis = position('shinL').sub(position('shinR'));
    kneeSpacing = Math.min(kneeSpacing, axis.length());
    gap = Math.min(gap, legs.gap(axis.normalize()));
    soles.push(legs.sole());
    const step = position('footL').sub(position('footR'));
    if (phase === 0 || phase === 0.5) strides.push(direction * step.x * (phase === 0 ? 1 : -1) / legs.length);
    if (phase === 0.25 || phase === 0.75) lifts.push(step.y * (phase === 0.25 ? -1 : 1) / legs.length);
  }
  const { pelvis, ...upper } = angles;
  const span = values => Math.max(...values) - Math.min(...values);
  return {
    turn: (Math.min(...pelvis) + Math.max(...pelvis)) / 2,
    swing: span(pelvis) / 2,
    aimSpan: Math.max(...Object.values(upper).map(span)),
    aimError: Math.max(...Object.values(upper).flat().map(Math.abs)),
    stride: Math.min(...strides), lift: Math.min(...lifts), kneeSpacing, gap,
    soleMin: Math.min(...soles), soleMax: Math.max(...soles), seam,
  };
}

async function checkStrafes(name, target, base, revision) {
  const original = readModel(name, base);
  const candidate = readModel(name, revision);
  assert.deepEqual(staticContent(candidate), staticContent(original), `${name} changed mesh, UV, rig or PBR data`);
  const { skins } = candidate.doc;
  assert(skins.length && skins.every(s => s.joints.length > 0 && s.joints.length < 64));
  const rig = await loadRig(candidate);
  checkTracks(await loadRig(original), rig);
  const legs = legProbes(rig);
  const reference = { pelvis: rig.rotation('pelvis').invert() };
  rig.play('idle')(0);
  for (const joint of ['spine', 'chest', 'head', 'weaponR']) reference[joint] = rig.rotation(joint).invert();
  console.log(name, skins[0].joints.length, 'joints, 14 clips, NON_STRAFE_INTACT, STATIC_INTACT');
  for (const clip of strafes) {
    const m = measureStrafe(rig, legs, reference, clip);
    console.log(clip, Object.entries(m).map(([k, v]) => `${k}=${v.toFixed(4)}`).join(' '));
    assert(Math.abs(m.turn - target) <= 0.1 && m.swing >= 2.4 && m.swing <= 3.1, `${name} ${clip} pelvis yaw`);
    assert(m.aimSpan <= 0.15 && m.aimError <= 0.15, `${name} ${clip} aim`);
    assert(m.stride >= 0.80 && m.lift >= 0.20, `${name} ${clip} crossover and recovery`);
    assert(m.kneeSpacing > 11 && m.gap > 0, `${name} ${clip} knee clearance`);
    assert(m.soleMin >= 0.04 && m.soleMax <= 0.12, `${name} ${clip} sole grounding`);
    assert.equal(m.seam, 0, `${name} ${clip} loop closure`);
  }
}

const [base = 'origin/main', revision] = process.argv.slice(2);
for (const [name, target] of Object.entries(turns)) await checkStrafes(name, target, base, revision);
