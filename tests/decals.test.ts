import { statSync } from 'node:fs';
import { resolve } from 'node:path';
import * as THREE from 'three';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CombatEffects } from '../src/combat/effects';
import { ARENA_DECAL_SPECS, buildDecalQuaternion, createArenaDecals } from '../src/map/arenaDecals';
import { ARENA_DECAL_TUNING, DECAL_NORMAL_LIFT, pbrDecalsEnabled } from '../src/utils/decalMaterial';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('arena environmental decals', () => {
  it('ships arena_crater, wall_scorch, and wall_stencil with valid placements and distinct wall faces', () => {
    expect(ARENA_DECAL_SPECS.map((s) => s.kind)).toEqual([
      'arena_crater',
      'wall_scorch',
      'wall_stencil',
    ]);
    expect(DECAL_NORMAL_LIFT).toBeGreaterThan(0);

    for (const spec of ARENA_DECAL_SPECS) {
      expect(ARENA_DECAL_TUNING[spec.kind]).toBeDefined();
      expect(spec.placements.length).toBeGreaterThan(0);
      for (const p of spec.placements) {
        expect(Number.isFinite(p.x) && Number.isFinite(p.y) && Number.isFinite(p.z)).toBe(true);
        expect(p.diameter).toBeGreaterThan(0);
        const len = Math.hypot(p.normal[0], p.normal[1], p.normal[2]);
        expect(len).toBeCloseTo(1, 5);
      }
    }

    const scorches = ARENA_DECAL_SPECS.find((s) => s.kind === 'wall_scorch')!.placements;
    const scorchFaces = scorches.map((p) => `${p.normal.join(',')}:${p.z}`);
    expect(new Set(scorchFaces).size).toBe(scorches.length);

    const stencils = ARENA_DECAL_SPECS.find((s) => s.kind === 'wall_stencil')!.placements;
    expect(stencils).toEqual([
      { x: 0, y: 62, z: -500, normal: [0, 0, 1], diameter: 88, roll: 0 },
      { x: 0, y: 62, z: 500, normal: [0, 0, -1], diameter: 88, roll: 0 },
    ]);
  });

  it('orients floor, north wall, and anti-parallel south wall decals cleanly', () => {
    const cases: Array<readonly [number, number, number]> = [
      [0, 1, 0],
      [0, 0, 1],
      [0, 0, -1],
    ];
    for (const normal of cases) {
      const quat = buildDecalQuaternion(normal, 1.25);
      expect(
        Number.isFinite(quat.x) &&
          Number.isFinite(quat.y) &&
          Number.isFinite(quat.z) &&
          Number.isFinite(quat.w)
      ).toBe(true);
      const out = new THREE.Vector3(0, 0, 1).applyQuaternion(quat);
      expect(out.x).toBeCloseTo(normal[0], 5);
      expect(out.y).toBeCloseTo(normal[1], 5);
      expect(out.z).toBeCloseTo(normal[2], 5);
    }
  });

  it('honors decals query flag and includes all 20 WebP texture maps', () => {
    expect(pbrDecalsEnabled()).toBe(true);
    vi.stubGlobal('window', { location: { search: '?decals=off' } });
    expect(pbrDecalsEnabled()).toBe(false);
    vi.stubGlobal('window', { location: { search: '?decals=on' } });
    expect(pbrDecalsEnabled()).toBe(true);

    const base = resolve(process.cwd(), 'public/textures/decals');
    for (const kind of [
      'arena_crater',
      'wall_scorch',
      'wall_stencil',
      'bullet_impact',
      'bullet_impact_b',
    ] as const) {
      expect(ARENA_DECAL_TUNING[kind]).toBeDefined();
      for (const map of ['albedo', 'normal', 'roughness', 'ao']) {
        const size = statSync(resolve(base, `${kind}_${map}.webp`)).size;
        expect(size).toBeGreaterThan(500);
      }
    }
  });

  it('reveals arena decal layers after all maps load and disposes GPU resources', async () => {
    const images: EventTarget[] = [];
    vi.stubGlobal('document', {
      createElementNS: () => {
        const image = new EventTarget();
        images.push(image);
        return image;
      },
    });
    const root = new THREE.Group();
    const decals = createArenaDecals(root);
    const meshes = root.children as Array<
      THREE.InstancedMesh<THREE.PlaneGeometry, THREE.MeshStandardMaterial>
    >;
    expect(meshes.map((m) => m.count)).toEqual([5, 2, 2]);
    expect(images).toHaveLength(12);
    for (const image of images.slice(0, 11)) image.dispatchEvent(new Event('load'));
    expect(meshes[2].material.visible).toBe(false);
    images[11].dispatchEvent(new Event('load'));
    await decals.waitForReady();
    for (const mesh of meshes) expect(mesh.material.visible).toBe(true);

    const first = meshes[0];
    const { map, normalMap, roughnessMap, aoMap } = first.material;
    const disposals = [
      first,
      first.geometry,
      first.material,
      map!,
      normalMap!,
      roughnessMap!,
      aoMap!,
    ].map((resource) => vi.spyOn(resource, 'dispose'));
    decals.dispose();
    expect(root.children).toHaveLength(0);
    for (const dispose of disposals) expect(dispose).toHaveBeenCalledOnce();
  });

  it('uses dual PBR bullet impact pools when enabled and falls back to procedural when decals=off', async () => {
    const images: EventTarget[] = [];
    vi.stubGlobal('window', { location: { search: '' } });
    vi.stubGlobal('document', {
      createElementNS: () => {
        const image = new EventTarget();
        images.push(image);
        return image;
      },
    });

    const pbrScene = new THREE.Scene();
    const pbrEffects = new CombatEffects(pbrScene);
    expect(images).toHaveLength(8);
    for (const image of images) image.dispatchEvent(new Event('load'));
    await pbrEffects.waitForDecalsReady();

    pbrEffects.addImpactDecal(new THREE.Vector3(0, 10, -500), new THREE.Vector3(0, 0, 1), () => 0.5);
    pbrEffects.addImpactDecal(new THREE.Vector3(10, 10, -500), new THREE.Vector3(0, 0, 1), () => 0.5);

    const pbrMeshes: THREE.InstancedMesh[] = [];
    pbrScene.traverse((obj) => {
      if (obj instanceof THREE.InstancedMesh && obj.renderOrder === 2) pbrMeshes.push(obj);
    });
    expect(pbrMeshes).toHaveLength(2);
    expect(pbrMeshes.map((m) => m.count)).toEqual([1, 1]);
    for (const mesh of pbrMeshes) {
      const mat = mesh.material as THREE.MeshStandardMaterial;
      expect(mat).toBeInstanceOf(THREE.MeshStandardMaterial);
      expect(mat.alphaTest).toBeCloseTo(0.02);
      expect(mat.depthWrite).toBe(false);
      expect(mat.polygonOffset).toBe(true);
    }
    pbrEffects.dispose();

    vi.stubGlobal('window', { location: { search: '?decals=off' } });
    const loadSpy = vi.spyOn(THREE.TextureLoader.prototype, 'load');
    const procScene = new THREE.Scene();
    const procEffects = new CombatEffects(procScene);
    await procEffects.waitForDecalsReady();
    procEffects.addImpactDecal(new THREE.Vector3(), new THREE.Vector3(0, 1, 0), () => 0.5);

    const procMeshes: THREE.InstancedMesh[] = [];
    procScene.traverse((obj) => {
      if (obj instanceof THREE.InstancedMesh && obj.renderOrder === 2) procMeshes.push(obj);
    });
    expect(procMeshes).toHaveLength(1);
    expect(procMeshes[0].material).toBeInstanceOf(THREE.MeshBasicMaterial);
    expect(loadSpy).not.toHaveBeenCalled();
    procEffects.dispose();
  });
});
