import { readFile } from 'node:fs/promises';
import { AnimationMixer, Box3, Vector3, LoopOnce } from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js';
import { resolve } from 'node:path';

const classes = ['scout', 'rocket_trooper', 'pyro', 'demoman', 'heavy', 'medic'];
const weapons = ['scattergun', 'rocket_launcher', 'flamethrower', 'grenade_launcher', 'minigun', 'medigun'];
const side = 160;
const vector = new Vector3();
globalThis.self = globalThis;
globalThis.ProgressEvent ??= class ProgressEvent extends Event {};

async function loadAsset(directory, name, skinned = true) {
  const bytes = await readFile(resolve(directory, name + '.glb'));
  const length = bytes.readUInt32LE(12);
  const doc = JSON.parse(bytes.subarray(20, 20 + length));
  const data = bytes.subarray(length + 28);
  delete doc.materials;
  delete doc.images;
  delete doc.textures;
  for (const mesh of doc.meshes) for (const prim of mesh.primitives) delete prim.material;
  doc.buffers[0].uri = 'data:application/octet-stream;base64,' + data.toString('base64');
  const { scene, animations } = await new GLTFLoader().setMeshoptDecoder(MeshoptDecoder).parseAsync(JSON.stringify(doc), '');
  const meshes = [];
  scene.traverse(mesh => {
    if (skinned ? mesh.isSkinnedMesh : mesh.isMesh) meshes.push(mesh);
  });
  if (!meshes.length || (skinned && !scene.getObjectByName('weapon_R'))) throw Error('Missing geometry or rig for ' + name);
  return { scene, meshes, animations, mixer: new AnimationMixer(scene) };
}

function weightSignature(mesh, i) {
  const { skinIndex, skinWeight } = mesh.geometry.attributes;
  const weights = [];
  let total = 0;
  for (let column = 0; column < 4; column++) {
    const joint = skinIndex.getComponent(i, column);
    const value = Math.round(255 * skinWeight.getComponent(i, column));
    if (value === 0) continue;
    if (!mesh.skeleton.bones[joint] || value < 0) throw Error('Invalid joint influence');
    weights.push(mesh.skeleton.bones[joint].name + '=' + value);
    total += value;
  }
  if (total !== 255) throw Error('Unnormalized weights');
  return weights.sort().join('/');
}

function validateBindings(original, optimized) {
  const cells = new Map();
  const cellSize = 0.1;
  const retained = [];
  let maximum = 0;
  let checked = 0;
  for (const actor of [original, optimized]) {
    actor.scene.updateMatrixWorld(true);
    for (const [part, mesh] of actor.meshes.entries()) {
      const references = [];
      if (actor === optimized) retained.push(references);
      for (let i = 0; i < mesh.geometry.attributes.position.count; i++) {
        mesh.getVertexPosition(i, vector).applyMatrix4(mesh.matrixWorld);
        const x = Math.floor(vector.x / cellSize);
        const y = Math.floor(vector.y / cellSize);
        const z = Math.floor(vector.z / cellSize);
        const signature = weightSignature(mesh, i);
        if (actor === original) {
          const key = [signature, x, y, z].join(':');
          if (!cells.has(key)) cells.set(key, []);
          cells.get(key).push({ position: vector.clone(), i, part });
          continue;
        }
        let distance = Infinity;
        let closest;
        for (let dx = -1; dx <= 1; dx++) {
          for (let dy = -1; dy <= 1; dy++) {
            for (let dz = -1; dz <= 1; dz++) {
              const key = [signature, x + dx, y + dy, z + dz].join(':');
              for (const source of cells.get(key) ?? []) {
                const separation = vector.distanceTo(source.position);
                if (separation < distance) {
                  distance = separation;
                  closest = source;
                }
              }
            }
          }
        }
        if (distance > cellSize) throw Error('Changed skin binding near ' + vector.toArray());
        references.push(closest);
        maximum = Math.max(maximum, distance);
        checked++;
      }
    }
  }
  return { verticesChecked: checked, maxRestOffsetHU: maximum, retained };
}

function pose(actor, clip, time) {
  actor.mixer.stopAllAction();
  const action = actor.mixer.clipAction(clip);
  action.clampWhenFinished = true;
  action.reset().setLoop(LoopOnce, 1).play();
  action.time = time;
  actor.mixer.update(0);
  return geometry(actor);
}

function geometry(actor) {
  actor.scene.updateMatrixWorld(true);
  const bounds = new Box3();
  const parts = actor.meshes.map(mesh => {
    const positions = new Float32Array(mesh.geometry.attributes.position.count * 3);
    for (let i = 0; i < positions.length / 3; i++) {
      mesh.getVertexPosition(i, vector).applyMatrix4(mesh.matrixWorld);
      if (!Number.isFinite(vector.lengthSq())) throw Error('Invalid skin position');
      bounds.expandByPoint(vector);
      vector.toArray(positions, i * 3);
    }
    return { positions, indices: mesh.geometry.index.array };
  });
  return { bounds, parts };
}

function mask(parts, axes, bounds) {
  const [u, v] = axes;
  const result = new Uint8Array(side * side);
  const lo = bounds.min.toArray();
  const hi = bounds.max.toArray();
  const scale = (side - 6) / Math.max(hi[u] - lo[u], hi[v] - lo[v]);
  for (const { positions, indices } of parts) {
    for (let i = 0; i < indices.length; i += 3) {
      const a = indices[i] * 3;
      const b = indices[i + 1] * 3;
      const c = indices[i + 2] * 3;
      const ax = (positions[a + u] - lo[u]) * scale + 3;
      const ay = (positions[a + v] - lo[v]) * scale + 3;
      const bx = (positions[b + u] - lo[u]) * scale + 3;
      const by = (positions[b + v] - lo[v]) * scale + 3;
      const cx = (positions[c + u] - lo[u]) * scale + 3;
      const cy = (positions[c + v] - lo[v]) * scale + 3;
      const x0 = Math.max(0, Math.ceil(Math.min(ax, bx, cx)));
      const y0 = Math.max(0, Math.ceil(Math.min(ay, by, cy)));
      const x1 = Math.min(side - 1, Math.floor(Math.max(ax, bx, cx)));
      const y1 = Math.min(side - 1, Math.floor(Math.max(ay, by, cy)));
      for (let y = y0; y <= y1; y++) {
        for (let x = x0; x <= x1; x++) {
          const ab = (bx - ax) * (y - ay) - (by - ay) * (x - ax);
          const bc = (cx - bx) * (y - by) - (cy - by) * (x - bx);
          const ca = (ax - cx) * (y - cy) - (ay - cy) * (x - cx);
          if ((ab >= 0 && bc >= 0 && ca >= 0) || (ab <= 0 && bc <= 0 && ca <= 0)) result[y * side + x] = 1;
        }
      }
    }
  }
  return result;
}

function silhouetteIoU(a, b, axes) {
  const bounds = a.bounds.clone().union(b.bounds);
  const original = mask(a.parts, axes, bounds);
  const optimized = mask(b.parts, axes, bounds);
  let intersection = 0;
  let union = 0;
  for (let i = 0; i < original.length; i++) {
    intersection += original[i] & optimized[i];
    union += original[i] | optimized[i];
  }
  if (!union) throw Error('Empty silhouette');
  return intersection / union;
}

const [source, candidate] = process.argv.slice(2);
if (!source || !candidate) throw Error('Expected reference and candidate model directories');
const report = {};
const selected = process.argv[4];
if (selected && ![...classes, ...weapons].includes(selected)) throw Error('Unknown model ' + selected);
for (const name of classes.filter(name => !selected || name === selected)) {
  const original = await loadAsset(source, name);
  const optimized = await loadAsset(candidate, name);
  const { retained, ...bindings } = validateBindings(original, optimized);
  let maxPoseOffset = 0;
  const clips = {};
  for (const clip of original.animations) {
    const other = optimized.animations.find(a => a.name === clip.name);
    if (!other || other.duration !== clip.duration || other.tracks.length !== clip.tracks.length) {
      throw Error('Clip mismatch ' + clip.name);
    }
    let minimum = 1;
    for (const phase of [0.25, 0.5, 0.9]) {
      const a = pose(original, clip, phase * clip.duration);
      const b = pose(optimized, other, phase * other.duration);
      for (const [part, references] of retained.entries()) {
        for (const [v, ref] of references.entries()) {
          const before = a.parts[ref.part].positions;
          const after = b.parts[part].positions;
          const i = ref.i * 3;
          const j = v * 3;
          const distance = Math.hypot(before[i] - after[j], before[i + 1] - after[j + 1], before[i + 2] - after[j + 2]);
          maxPoseOffset = Math.max(maxPoseOffset, distance);
        }
      }
      for (const axes of [[0, 1], [2, 1]]) {
        minimum = Math.min(minimum, silhouetteIoU(a, b, axes));
      }
    }
    if (minimum < 0.85) throw Error('Changed silhouette for ' + name + '/' + clip.name);
    clips[clip.name] = minimum;
  }

  if (maxPoseOffset > 0.02) throw Error('Posed skin mismatch for ' + name);
  report[name] = { ...bindings, maxPoseOffsetHU: maxPoseOffset, minimumClipIoU: clips };
}
for (const name of weapons.filter(name => !selected || name === selected)) {
  const original = geometry(await loadAsset(source, name, false));
  const optimized = geometry(await loadAsset(candidate, name, false));
  const ratios = [[0, 1], [2, 1], [0, 2]].map(axes => silhouetteIoU(original, optimized, axes));
  if (Math.min(...ratios) < 0.9) throw Error('Changed weapon silhouette for ' + name);
  report[name] = { silhouetteIoU: ratios };
}
console.log(JSON.stringify(report, null, 2));
