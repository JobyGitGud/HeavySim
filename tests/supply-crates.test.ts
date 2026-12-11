import { statSync } from 'node:fs';
import { resolve } from 'node:path';
import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { ARENA_DECAL_SPECS } from '../src/map/arenaDecals';
import {
  buildSupplyCrateCollider,
  HU_PER_METER,
  remapPlanarFrontUv,
  SUPPLY_CRATE_LOCAL_BOUNDS,
  SUPPLY_CRATE_PLACEMENTS,
} from '../src/map/supplyCrates';
import type { AABBCollider } from '../src/types';

function boxesOverlapXZ(a: AABBCollider, b: AABBCollider): boolean {
  return a.minX < b.maxX && a.maxX > b.minX && a.minZ < b.maxZ && a.maxZ > b.minZ;
}

describe('supply crates v2', () => {
  it('places two grounded crates with tight non-overlapping AABBs clear of battlements, spawns, and craters', () => {
    expect(HU_PER_METER).toBeCloseTo(52.4934, 4);
    expect(SUPPLY_CRATE_PLACEMENTS).toEqual([
      { tag: 'supply-crate-north', x: 152, y: 0, z: -474, rotY: 0 },
      { tag: 'supply-crate-south', x: -152, y: 0, z: 474, rotY: Math.PI },
    ]);

    const colliders = SUPPLY_CRATE_PLACEMENTS.map(buildSupplyCrateCollider);
    expect(colliders.map((c) => c.tag)).toEqual(['supply-crate-north', 'supply-crate-south']);

    const expectedWidth = SUPPLY_CRATE_LOCAL_BOUNDS.maxX - SUPPLY_CRATE_LOCAL_BOUNDS.minX;
    const expectedHeight = SUPPLY_CRATE_LOCAL_BOUNDS.maxY - SUPPLY_CRATE_LOCAL_BOUNDS.minY;
    const expectedDepth = SUPPLY_CRATE_LOCAL_BOUNDS.maxZ - SUPPLY_CRATE_LOCAL_BOUNDS.minZ;

    for (const box of colliders) {
      expect(box.minY).toBe(0);
      expect(box.maxY).toBeCloseTo(expectedHeight, 2);
      expect(box.maxX - box.minX).toBeCloseTo(expectedWidth, 2);
      expect(box.maxZ - box.minZ).toBeCloseTo(expectedDepth, 2);
    }

    const obstacles: AABBCollider[] = [
      { kind: 'box', minX: -210, maxX: 210, minY: 0, maxY: 112, minZ: -660, maxZ: -500 },
      { kind: 'box', minX: -210, maxX: 210, minY: 0, maxY: 112, minZ: 500, maxZ: 660 },
      { kind: 'box', minX: -450, maxX: -210, minY: 0, maxY: 112, minZ: -640, maxZ: -520 },
      { kind: 'box', minX: 210, maxX: 450, minY: 0, maxY: 112, minZ: -640, maxZ: -520 },
      { kind: 'box', minX: -450, maxX: -210, minY: 0, maxY: 112, minZ: 520, maxZ: 640 },
      { kind: 'box', minX: 210, maxX: 450, minY: 0, maxY: 112, minZ: 520, maxZ: 640 },
      { kind: 'box', minX: -180, maxX: 180, minY: 0, maxY: 32, minZ: -180, maxZ: 180 },
      { kind: 'box', minX: -445, maxX: -295, minY: 0, maxY: 104, minZ: -294, maxZ: -206 },
      { kind: 'box', minX: 295, maxX: 445, minY: 0, maxY: 104, minZ: -294, maxZ: -206 },
      { kind: 'box', minX: -445, maxX: -295, minY: 0, maxY: 104, minZ: 206, maxZ: 294 },
      { kind: 'box', minX: 295, maxX: 445, minY: 0, maxY: 104, minZ: 206, maxZ: 294 },
    ];

    const spawns = [
      { x: 0, z: 120 },
      { x: -560, z: -885 },
      { x: 560, z: -885 },
      { x: -560, z: 885 },
      { x: 560, z: 885 },
      { x: -610, z: -745 },
      { x: 610, z: -745 },
      { x: -610, z: 745 },
      { x: 610, z: 745 },
      { x: 620, z: 0 },
      { x: -620, z: 0 },
    ];

    const craters = ARENA_DECAL_SPECS.find((s) => s.kind === 'arena_crater')!.placements;

    for (const box of colliders) {
      for (const obstacle of obstacles) {
        expect(boxesOverlapXZ(box, obstacle)).toBe(false);
      }
      for (const pt of spawns) {
        const clampedX = Math.max(box.minX, Math.min(pt.x, box.maxX));
        const clampedZ = Math.max(box.minZ, Math.min(pt.z, box.maxZ));
        expect(Math.hypot(pt.x - clampedX, pt.z - clampedZ)).toBeGreaterThan(48);
      }
      for (const crater of craters) {
        const clampedX = Math.max(box.minX, Math.min(crater.x, box.maxX));
        const clampedZ = Math.max(box.minZ, Math.min(crater.z, box.maxZ));
        expect(Math.hypot(crater.x - clampedX, crater.z - clampedZ)).toBeGreaterThan(
          crater.diameter * 0.5
        );
      }
    }
  });

  it('remaps planar front UVs to [0, 1] upright across X and Y', () => {
    const geo = new THREE.BufferGeometry();
    geo.setAttribute(
      'position',
      new THREE.Float32BufferAttribute([-10, 4, 0, 10, 4, 0, -10, 24, 0, 10, 24, 0], 3)
    );
    geo.setAttribute('uv', new THREE.Float32BufferAttribute([0.9, 0.9, 0.1, 0.9, 0.9, 0.1, 0.1, 0.1], 2));

    remapPlanarFrontUv(geo);
    const uv = geo.attributes.uv as THREE.BufferAttribute;
    expect([uv.getX(0), uv.getY(0)]).toEqual([0, 0]);
    expect([uv.getX(1), uv.getY(1)]).toEqual([1, 0]);
    expect([uv.getX(2), uv.getY(2)]).toEqual([0, 1]);
    expect([uv.getX(3), uv.getY(3)]).toEqual([1, 1]);
    geo.dispose();
  });

  it('ships heavy_ammo_crate_v2.glb and all 6 prop WebP maps', () => {
    const glbPath = resolve(process.cwd(), 'public/models/heavy_ammo_crate_v2.glb');
    expect(statSync(glbPath).size).toBeGreaterThan(10000);

    const propsDir = resolve(process.cwd(), 'public/textures/props');
    for (const prefix of ['crate_olive', 'crate_plate']) {
      for (const map of ['albedo', 'normal', 'roughness']) {
        expect(statSync(resolve(propsDir, `${prefix}_${map}.webp`)).size).toBeGreaterThan(1000);
      }
    }
  });
});
