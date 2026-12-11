import { statSync } from 'node:fs';
import { resolve } from 'node:path';
import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { ARENA_DECAL_SPECS } from '../src/map/arenaDecals';
import {
  buildMedCabinetCollider,
  MED_CABINET_LOCAL_BOUNDS,
  MED_CABINET_PLACEMENTS,
} from '../src/map/medCabinets';
import {
  buildSupplyCrateCollider,
  HU_PER_METER,
  remapPlanarFrontUv,
  SUPPLY_CRATE_PLACEMENTS,
} from '../src/map/supplyCrates';
import type { AABBCollider } from '../src/types';

function boxesOverlapXZ(a: AABBCollider, b: AABBCollider): boolean {
  return a.minX < b.maxX && a.maxX > b.minX && a.minZ < b.maxZ && a.maxZ > b.minZ;
}

describe('field med cabinets', () => {
  it('places two grounded cabinets with tight non-overlapping AABBs clear of spawns, medkits, ramps, containers, crates, and walls', () => {
    expect(HU_PER_METER).toBeCloseTo(52.4934, 4);
    expect(MED_CABINET_PLACEMENTS).toEqual([
      { tag: 'med-cabinet-east', x: 525, y: 0, z: 0, rotY: -Math.PI / 2 },
      { tag: 'med-cabinet-west', x: -525, y: 0, z: 0, rotY: Math.PI / 2 },
    ]);

    const colliders = MED_CABINET_PLACEMENTS.map(buildMedCabinetCollider);
    expect(colliders.map((c) => c.tag)).toEqual(['med-cabinet-east', 'med-cabinet-west']);

    const expectedWidthAlongZ = MED_CABINET_LOCAL_BOUNDS.maxX - MED_CABINET_LOCAL_BOUNDS.minX;
    const expectedDepthAlongX = MED_CABINET_LOCAL_BOUNDS.maxZ - MED_CABINET_LOCAL_BOUNDS.minZ;
    const expectedHeight = MED_CABINET_LOCAL_BOUNDS.maxY - MED_CABINET_LOCAL_BOUNDS.minY;

    for (const box of colliders) {
      expect(box.minY).toBe(0);
      expect(box.maxY).toBeCloseTo(expectedHeight, 2);
      expect(box.maxX - box.minX).toBeCloseTo(expectedDepthAlongX, 2);
      expect(box.maxZ - box.minZ).toBeCloseTo(expectedWidthAlongZ, 2);
      expect(box.minX).toBeGreaterThan(-984);
      expect(box.maxX).toBeLessThan(984);
      expect(box.minZ).toBeGreaterThan(-984);
      expect(box.maxZ).toBeLessThan(984);
    }

    const supplyCrateColliders = SUPPLY_CRATE_PLACEMENTS.map(buildSupplyCrateCollider);
    const obstacles: AABBCollider[] = [
      { kind: 'box', minX: -210, maxX: 210, minY: 0, maxY: 112, minZ: -660, maxZ: -500 },
      { kind: 'box', minX: -210, maxX: 210, minY: 0, maxY: 112, minZ: 500, maxZ: 660 },
      { kind: 'box', minX: -450, maxX: -210, minY: 0, maxY: 112, minZ: -640, maxZ: -520 },
      { kind: 'box', minX: 210, maxX: 450, minY: 0, maxY: 112, minZ: -640, maxZ: -520 },
      { kind: 'box', minX: -450, maxX: -210, minY: 0, maxY: 112, minZ: 520, maxZ: 640 },
      { kind: 'box', minX: 210, maxX: 450, minY: 0, maxY: 112, minZ: 520, maxZ: 640 },
      { kind: 'box', minX: -180, maxX: 180, minY: 0, maxY: 32, minZ: -180, maxZ: 180 },
      { kind: 'box', minX: -60, maxX: 60, minY: 0, maxY: 32, minZ: -308, maxZ: -180 },
      { kind: 'box', minX: -60, maxX: 60, minY: 0, maxY: 32, minZ: 180, maxZ: 308 },
      { kind: 'box', minX: 180, maxX: 308, minY: 0, maxY: 32, minZ: -60, maxZ: 60 },
      { kind: 'box', minX: -308, maxX: -180, minY: 0, maxY: 32, minZ: -60, maxZ: 60 },
      { kind: 'box', minX: -445, maxX: -295, minY: 0, maxY: 104, minZ: -294, maxZ: -206 },
      { kind: 'box', minX: 295, maxX: 445, minY: 0, maxY: 104, minZ: -294, maxZ: -206 },
      { kind: 'box', minX: -445, maxX: -295, minY: 0, maxY: 104, minZ: 206, maxZ: 294 },
      { kind: 'box', minX: 295, maxX: 445, minY: 0, maxY: 104, minZ: 206, maxZ: 294 },
      { kind: 'box', minX: -501, maxX: -445, minY: 0, maxY: 56, minZ: -290, maxZ: -234 },
      { kind: 'box', minX: 445, maxX: 501, minY: 0, maxY: 56, minZ: -290, maxZ: -234 },
      { kind: 'box', minX: -501, maxX: -445, minY: 0, maxY: 56, minZ: 234, maxZ: 290 },
      { kind: 'box', minX: 445, maxX: 501, minY: 0, maxY: 56, minZ: 234, maxZ: 290 },
      ...supplyCrateColliders,
    ];

    const spawnsAndMedkits = [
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

    expect(boxesOverlapXZ(colliders[0], colliders[1])).toBe(false);

    for (const box of colliders) {
      for (const obstacle of obstacles) {
        expect(boxesOverlapXZ(box, obstacle)).toBe(false);
      }
      for (const pt of spawnsAndMedkits) {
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

  it('remaps placard planar front UVs upright and unmirrored across X and Y', () => {
    const geo = new THREE.BufferGeometry();
    geo.setAttribute(
      'position',
      new THREE.Float32BufferAttribute(
        [-0.31, 1.205, 0.31, 0.31, 1.205, 0.31, -0.31, 1.415, 0.31, 0.31, 1.415, 0.31],
        3
      )
    );
    geo.setAttribute('uv', new THREE.Float32BufferAttribute([1, 1, 0, 1, 1, 0, 0, 0], 2));

    remapPlanarFrontUv(geo);
    const uv = geo.attributes.uv as THREE.BufferAttribute;
    expect(uv.getX(0)).toBeCloseTo(0, 5);
    expect(uv.getY(0)).toBeCloseTo(0, 5);
    expect(uv.getX(1)).toBeCloseTo(1, 5);
    expect(uv.getY(1)).toBeCloseTo(0, 5);
    expect(uv.getX(2)).toBeCloseTo(0, 5);
    expect(uv.getY(2)).toBeCloseTo(1, 5);
    expect(uv.getX(3)).toBeCloseTo(1, 5);
    expect(uv.getY(3)).toBeCloseTo(1, 5);
    geo.dispose();
  });

  it('ships field_med_cabinet.glb and all 6 med cabinet prop WebP maps', () => {
    const glbPath = resolve(process.cwd(), 'public/models/field_med_cabinet.glb');
    expect(statSync(glbPath).size).toBeGreaterThan(10000);

    const propsDir = resolve(process.cwd(), 'public/textures/props');
    for (const prefix of ['med_enamel', 'med_placard']) {
      for (const map of ['albedo', 'normal', 'roughness']) {
        expect(statSync(resolve(propsDir, `${prefix}_${map}.webp`)).size).toBeGreaterThan(1000);
      }
    }
  });
});
