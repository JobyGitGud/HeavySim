import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { ENEMY_SPECS } from '../src/enemies/models';
import type { EnemyClassId } from '../src/types';
import { CELL_HU, type Coverage, loadActor, measurePose, sampleClip } from './support/poseCoverage';

const cylinder = { radius: 1, height: 2 };
const aligned = { meshOnly: 0, cylinderOnly: 0, both: 16, neither: 0 };
const shifted = { meshOnly: 8, cylinderOnly: 8, both: 8, neither: 0 };
const triangle = { meshOnly: 0, cylinderOnly: 6, both: 10, neither: 0 };

function panel(joints = 1) {
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute([
    -1, 0, -1, 1, 0, 1, 1, 2, 1, -1, 2, -1,
  ], 3));
  geometry.setIndex([0, 1, 2, 0, 3, 2]);
  geometry.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(new Uint16Array(16), 4));
  geometry.setAttribute('skinWeight', new THREE.Float32BufferAttribute([
    1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0,
  ], 4));
  const mesh = new THREE.SkinnedMesh(geometry);
  const bones = Array.from({ length: joints }, () => new THREE.Bone());
  bones[0].name = 'joint';
  mesh.add(...bones);
  mesh.bind(new THREE.Skeleton(bones));
  const scene = new THREE.Group().add(mesh);
  return { scene, mesh };
}

describe('posed triangle projections', () => {
  it('counts triangle interiors and shared edges once in either winding, excluding rigid props', () => {
    const { scene, mesh } = panel();
    scene.add(new THREE.Mesh(new THREE.PlaneGeometry(50, 50)));
    expect(measurePose(scene, cylinder)).toEqual({ front: aligned, side: aligned });
    mesh.geometry.setIndex([0, 1, 2, 2, 1, 0]);
    expect(measurePose(scene, cylinder)).toEqual({ front: triangle, side: triangle });
  });

  it('clips indexed triangles to the active draw range', () => {
    const { scene, mesh } = panel();
    mesh.geometry.setDrawRange(3, 3);
    expect(measurePose(scene, cylinder)).toEqual({ front: triangle, side: triangle });
  });

  it('excludes hidden materials and groups from the posed silhouette', () => {
    const { scene, mesh } = panel();
    const hidden = new THREE.MeshBasicMaterial({ visible: false });
    mesh.geometry = mesh.geometry.toNonIndexed();
    mesh.geometry.addGroup(0, 3, 0);
    mesh.geometry.addGroup(3, 3, 1);
    mesh.material = [hidden, new THREE.MeshBasicMaterial()];
    expect(measurePose(scene, cylinder)).toEqual({ front: triangle, side: triangle });
    mesh.geometry.setDrawRange(0, 3);
    expect(() => measurePose(scene, cylinder)).toThrow(/No visible/);
    mesh.material = hidden;
    expect(() => measurePose(scene, cylinder)).toThrow(/No visible/);
  });

  it('preserves parent scale without fitting the posed body to the cylinder', () => {
    const { scene } = panel();
    const parent = new THREE.Group().add(scene);
    parent.scale.set(0.5, 1, 2);
    expect(measurePose(scene, cylinder)).toEqual({
      front: { meshOnly: 0, cylinderOnly: 8, both: 8, neither: 0 },
      side: { meshOnly: 16, cylinderOnly: 0, both: 16, neither: 0 },
    });
  });

  it('uses world coordinates and extends the shared grid below the feet and past the radius', () => {
    const { scene } = panel();
    scene.position.set(1, -0.5, 0);
    expect(measurePose(scene, cylinder)).toEqual({
      front: { meshOnly: 10, cylinderOnly: 10, both: 6, neither: 4 },
      side: { meshOnly: 4, cylinderOnly: 4, both: 12, neither: 0 },
    });
  });

  it('skins a moving bone at absolute normalized times and restores the pose', () => {
    const { scene, mesh } = panel();
    mesh.geometry = mesh.geometry.toNonIndexed();
    const track = new THREE.VectorKeyframeTrack('joint.position', [0, 2], [0, 0, 0, 0, 0, 2]);
    const animations = [new THREE.AnimationClip('move', 2, [track])];
    const poses = sampleClip({ scene, animations }, cylinder, 'move', [0, 0.5, 1, 0.5]);
    expect(poses.map((pose) => pose.side)).toEqual([
      aligned, shifted, { meshOnly: 16, cylinderOnly: 16, both: 0, neither: 0 }, shifted,
    ]);
    expect(poses.every((pose) => pose.front.both === 16)).toBe(true);
    expect(measurePose(scene, cylinder).side).toEqual(aligned);
  });

  it('rejects invalid cylinders, missing clips and invalid sample times', () => {
    const { scene } = panel();
    for (const radius of [0, -1, NaN, Infinity]) {
      expect(() => measurePose(scene, { ...cylinder, radius })).toThrow(/dimensions/);
    }
    expect(() => measurePose(scene, { ...cylinder, height: 0.1 })).toThrow(/Empty/);
    expect(() => measurePose(scene, { ...cylinder, height: 1e10 })).toThrow(/grid/);
    expect(() => sampleClip({ scene, animations: [] }, cylinder, 'idle', [0])).toThrow(/idle/);
    const track = new THREE.VectorKeyframeTrack('joint.position', [0], [0, 0, 0]);
    const animations = [new THREE.AnimationClip('idle', 1, [track])];
    for (const times of [[], [NaN], [-0.1], [1.1]]) {
      expect(() => sampleClip({ scene, animations }, cylinder, 'idle', times)).toThrow(/normalized/);
    }
  });

  it('rejects empty, malformed, degenerate and nonfinite poses and oversized skeletons', () => {
    expect(() => measurePose(new THREE.Group(), cylinder)).toThrow(/No visible/);
    expect(() => measurePose(panel(64).scene, cylinder)).toThrow(/joints/);
    const { scene, mesh } = panel(63);
    expect(measurePose(scene, cylinder).front).toEqual(aligned);
    mesh.geometry.setIndex([]);
    expect(() => measurePose(scene, cylinder)).toThrow(/geometry/);
    mesh.geometry.setIndex([0, 1, 4]);
    expect(() => measurePose(scene, cylinder)).toThrow(/index/);
    mesh.geometry.setIndex([0, 1, 1]);
    expect(() => measurePose(scene, cylinder)).toThrow(/Empty/);
    mesh.skeleton.bones[0].position.y = NaN;
    expect(() => measurePose(scene, cylinder)).toThrow(/transform/);
  });
});

const classes: EnemyClassId[] = ['scout', 'soldier', 'pyro', 'demoman', 'heavy', 'medic'];
const clips = ['idle', 'run_left', 'run_right', 'jump_tuck'];
const phases = [0, 0.25, 0.5, 0.75];
const views = ['front', 'side'] as const;
const minBodyInsideCylinder = 0.8;
const minCylinderFilledByBody = 0.2;

async function measureClass(id: EnemyClassId) {
  const actor = await loadActor(id);
  const spec = ENEMY_SPECS[id];
  const bodyCylinder = { radius: spec.radius + 2, height: spec.height };
  return clips.flatMap((name) => sampleClip(actor, bodyCylinder, name, phases))
    .flatMap((pose) => views.map((view) => ({
      name: pose.name, phase: pose.phase, view, ...pose[view],
    })));
}

function mismatch(counts: Coverage) {
  return counts.meshOnly + counts.cylinderOnly;
}

describe('shipped actor silhouettes against current collision cylinders', () => {
  it.each(classes)('reproduces %s coverage across independent decodes', async (id) => {
    const samples = await measureClass(id);
    expect(await measureClass(id)).toEqual(samples);
    expect(samples).toHaveLength(clips.length * phases.length * views.length);
    const { radius, height } = ENEMY_SPECS[id];
    const cylinderCells = 2 * (radius + 2) * height / CELL_HU ** 2;
    const total = { meshOnly: 0, cylinderOnly: 0, both: 0, neither: 0 };
    for (const sample of samples) {
      const label = `${id} ${sample.name}@${sample.phase} ${sample.view}`;
      expect(sample.both + sample.cylinderOnly).toBe(cylinderCells);
      expect(sample.both / (sample.both + sample.meshOnly), label).toBeGreaterThan(minBodyInsideCylinder);
      expect(sample.both / cylinderCells, label).toBeGreaterThan(minCylinderFilledByBody);
      total.meshOnly += sample.meshOnly;
      total.cylinderOnly += sample.cylinderOnly;
      total.both += sample.both;
      total.neither += sample.neither;
    }
    for (const name of clips) {
      const front = samples.filter((s) => s.name === name && s.view === 'front');
      expect(new Set(front.map((s) => s.both)).size, name).toBeGreaterThan(1);
    }
    expect(total.meshOnly).toBeGreaterThan(0);
    expect(total.cylinderOnly).toBeGreaterThan(0);
    const worst = samples.reduce((a, b) => mismatch(b) > mismatch(a) ? b : a);
    process.stdout.write(
      `${id} | ${samples.length} projections, ${CELL_HU ** 2} HU²/cell | meshOnly=${total.meshOnly} ` +
      `cylinderOnly=${total.cylinderOnly} both=${total.both} neither=${total.neither} | ` +
      `worst ${worst.name}@${worst.phase} ${worst.view} Δ=${mismatch(worst) * CELL_HU ** 2} HU²\n`
    );
  });
});
