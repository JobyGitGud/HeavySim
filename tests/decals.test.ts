import { statSync } from 'node:fs';
import { resolve } from 'node:path';
import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { ARENA_DECAL_SPECS, buildDecalQuaternion } from '../src/map/arenaDecals';
import { ARENA_DECAL_TUNING, DECAL_NORMAL_LIFT, pbrDecalsEnabled } from '../src/utils/decalMaterial';

describe('arena environmental decals', () => {
  it('ships only arena_crater and wall_scorch with valid placements and distinct wall faces', () => {
    expect(ARENA_DECAL_SPECS.map((s) => s.kind)).toEqual(['arena_crater', 'wall_scorch']);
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
    const faceKeys = scorches.map((p) => `${p.normal.join(',')}:${p.z}`);
    expect(new Set(faceKeys).size).toBe(scorches.length);
  });

  it('orients floor, north wall, and anti-parallel south wall decals cleanly', () => {
    const cases: Array<readonly [number, number, number]> = [
      [0, 1, 0],
      [0, 0, 1],
      [0, 0, -1],
    ];
    for (const normal of cases) {
      const quat = buildDecalQuaternion(normal, 1.25);
      expect(Number.isFinite(quat.x) && Number.isFinite(quat.y) && Number.isFinite(quat.z) && Number.isFinite(quat.w)).toBe(true);
      const out = new THREE.Vector3(0, 0, 1).applyQuaternion(quat);
      expect(out.x).toBeCloseTo(normal[0], 5);
      expect(out.y).toBeCloseTo(normal[1], 5);
      expect(out.z).toBeCloseTo(normal[2], 5);
    }
  });

  it('honors decals query flag and includes all 8 WebP texture maps', () => {
    expect(pbrDecalsEnabled()).toBe(true);
    const originalWindow = globalThis.window;
    try {
      Object.defineProperty(globalThis, 'window', {
        configurable: true,
        value: { location: { search: '?decals=off' } },
      });
      expect(pbrDecalsEnabled()).toBe(false);
      Object.defineProperty(globalThis, 'window', {
        configurable: true,
        value: { location: { search: '?decals=on' } },
      });
      expect(pbrDecalsEnabled()).toBe(true);
    } finally {
      Object.defineProperty(globalThis, 'window', { configurable: true, value: originalWindow });
    }

    const base = resolve(process.cwd(), 'public/textures/decals');
    for (const kind of ['arena_crater', 'wall_scorch']) {
      for (const map of ['albedo', 'normal', 'roughness', 'ao']) {
        const size = statSync(resolve(base, `${kind}_${map}.webp`)).size;
        expect(size).toBeGreaterThan(500);
      }
    }
  });
});
