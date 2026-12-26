import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import * as fc from 'fast-check';
import { describe, expect, test, vi } from 'vitest';
import {
  computeHitscanImpact,
  getEnemyClassMassScale,
  HITSCAN_AIR_KNOCKBACK_MULT,
  HITSCAN_AIR_LIFT_DY_THRESHOLD,
  HITSCAN_AIR_LIFT_MAX_VEL_Y,
  HITSCAN_AIR_LIFT_SCALE,
  HITSCAN_LAUNCH_DAMAGE_THRESHOLD,
  HITSCAN_LAUNCH_HEIGHT_THRESHOLD,
  HITSCAN_LAUNCH_VEL_Y_THRESHOLD,
  HITSCAN_RADIUS_PADDING,
  raycastEnemyCylinders,
  raycastEnemyCylindersJs,
  type HitscanCylinderTarget,
  type HitscanImpactInput,
  type HitscanRay,
} from '../src/enemies/hitscanCombat';
import {
  ENEMY_CYL_STRIDE,
  getEnemyCylBuffer,
  initSimWasmFromBytes,
  isSimWasmActive,
  raycastEnemiesWasm,
  syncWorldColliders,
} from '../src/engine/simWasm';
import type { EnemyClassId } from '../src/types';

const FC_OPTIONS = { numRuns: 200, seed: 20261226 };
const WASM_PATH = resolve(process.cwd(), 'public/wasm/heavysim_sim.wasm');

function makeRay(
  ox: number,
  oy: number,
  oz: number,
  dx: number,
  dy: number,
  dz: number
): HitscanRay {
  return {
    origin: { x: ox, y: oy, z: oz },
    dir: { x: dx, y: dy, z: dz },
  };
}

function makeTarget(overrides: Partial<HitscanCylinderTarget> = {}): HitscanCylinderTarget {
  return {
    id: 1,
    x: 100,
    y: 0,
    z: 0,
    radius: 18,
    height: 76,
    alive: true,
    ...overrides,
  };
}

function makeImpactInput(overrides: Partial<HitscanImpactInput> = {}): HitscanImpactInput {
  return {
    classId: 'pyro',
    hp: 175,
    damage: 25,
    knockbackStrength: 40,
    grounded: true,
    posY: 0,
    vel: { x: 10, y: 0, z: -5 },
    dir: { x: 1, y: 0, z: 0 },
    feetYaw: 0,
    ...overrides,
  };
}

function normalizeDir(dx: number, dy: number, dz: number): { x: number; y: number; z: number } {
  const len = Math.hypot(dx, dy, dz);
  return { x: dx / len, y: dy / len, z: dz / len };
}

function computeRayClearanceToTarget(
  ray: HitscanRay,
  target: HitscanCylinderTarget,
  maxDist: number
): { hit: boolean; tHit: number; edgeMargin: number } {
  const hitR = target.radius + HITSCAN_RADIUS_PADDING;
  const rx = ray.origin.x - target.x;
  const rz = ray.origin.z - target.z;
  const dx = ray.dir.x;
  const dy = ray.dir.y;
  const dz = ray.dir.z;
  const a = dx * dx + dz * dz;
  const b = 2 * (rx * dx + rz * dz);
  const c = rx * rx + rz * rz - hitR * hitR;

  let tCylMin = -Infinity;
  let tCylMax = Infinity;
  let radialMargin = Infinity;

  if (a > 1e-8) {
    const disc = b * b - 4 * a * c;
    const perpDist = Math.abs(rx * dz - rz * dx) / Math.sqrt(a);
    radialMargin = Math.abs(perpDist - hitR);
    if (disc < 0) {
      return { hit: false, tHit: Infinity, edgeMargin: radialMargin };
    }
    const sqrtDisc = Math.sqrt(disc);
    const inv2a = 0.5 / a;
    tCylMin = (-b - sqrtDisc) * inv2a;
    tCylMax = (-b + sqrtDisc) * inv2a;
  } else {
    radialMargin = Math.abs(Math.hypot(rx, rz) - hitR);
    if (c > 0) {
      return { hit: false, tHit: Infinity, edgeMargin: radialMargin };
    }
  }

  const minY = target.y;
  const maxY = target.y + target.height;
  let tYMin = -Infinity;
  let tYMax = Infinity;
  let yMargin = Infinity;

  if (Math.abs(dy) > 1e-8) {
    let ty1 = (minY - ray.origin.y) / dy;
    let ty2 = (maxY - ray.origin.y) / dy;
    if (ty1 > ty2) {
      const tmp = ty1;
      ty1 = ty2;
      ty2 = tmp;
    }
    tYMin = ty1;
    tYMax = ty2;
  } else {
    yMargin = Math.min(Math.abs(ray.origin.y - minY), Math.abs(ray.origin.y - maxY));
    if (ray.origin.y < minY || ray.origin.y > maxY) {
      return { hit: false, tHit: Infinity, edgeMargin: Math.min(radialMargin, yMargin) };
    }
  }

  const tEnter = Math.max(tCylMin, tYMin);
  const tExit = Math.min(tCylMax, tYMax);
  const intervalMargin = Math.min(Math.abs(tExit - tEnter), Math.abs(tExit), Math.abs(tEnter));

  if (tEnter > tExit || tExit < 0) {
    return { hit: false, tHit: Infinity, edgeMargin: Math.min(radialMargin, yMargin, intervalMargin) };
  }

  const tHit = tEnter >= 0 ? tEnter : 0;
  const maxDistMargin = Math.abs(maxDist - tHit);
  if (tHit >= maxDist) {
    return { hit: false, tHit: Infinity, edgeMargin: Math.min(radialMargin, yMargin, maxDistMargin) };
  }

  return {
    hit: true,
    tHit,
    edgeMargin: Math.min(radialMargin, yMargin, intervalMargin, maxDistMargin),
  };
}

function isAwayFromFloat32Boundary(
  ray: HitscanRay,
  targets: readonly HitscanCylinderTarget[],
  maxDist: number
): boolean {
  const hitDistances: number[] = [];
  for (const target of targets) {
    if (
      target.alive === false ||
      !Number.isFinite(target.x) ||
      !Number.isFinite(target.y) ||
      !Number.isFinite(target.z) ||
      !Number.isFinite(target.radius) ||
      !Number.isFinite(target.height) ||
      target.radius <= 0 ||
      target.height <= 0
    ) {
      continue;
    }
    const info = computeRayClearanceToTarget(ray, target, maxDist);
    if (info.edgeMargin < 0.05) {
      return false;
    }
    if (info.hit) {
      hitDistances.push(info.tHit);
    }
  }
  hitDistances.sort((a, b) => a - b);
  for (let i = 1; i < hitDistances.length; i++) {
    if (hitDistances[i] - hitDistances[i - 1] < 0.05) {
      return false;
    }
  }
  return true;
}

describe('raycastEnemyCylindersJs', () => {
  test('hits direct center and padded cylinder radius, and misses just outside padding', () => {
    const target = makeTarget({ id: 42, x: 100, y: 10, z: 0, radius: 18, height: 76 });
    const paddedRadius = target.radius + HITSCAN_RADIUS_PADDING;

    const centerHit = raycastEnemyCylindersJs(makeRay(0, 48, 0, 1, 0, 0), [target], 500);
    expect(centerHit).toEqual({
      index: 0,
      id: 42,
      dist: 100 - paddedRadius,
      point: { x: 100 - paddedRadius, y: 48, z: 0 },
    });

    const insidePaddingHit = raycastEnemyCylindersJs(
      makeRay(0, 48, paddedRadius - 0.25, 1, 0, 0),
      [target],
      500
    );
    expect(insidePaddingHit).not.toBeNull();
    expect(insidePaddingHit!.id).toBe(42);
    expect(insidePaddingHit!.dist).toBeCloseTo(100 - Math.sqrt(paddedRadius ** 2 - (paddedRadius - 0.25) ** 2), 9);

    const grazingMiss = raycastEnemyCylindersJs(
      makeRay(0, 48, paddedRadius + 0.05, 1, 0, 0),
      [target],
      500
    );
    expect(grazingMiss).toBeNull();

    expect(raycastEnemyCylindersJs(makeRay(0, 10, 0, 1, 0, 0), [target], 500)).not.toBeNull();
    expect(raycastEnemyCylindersJs(makeRay(0, 86, 0, 1, 0, 0), [target], 500)).not.toBeNull();
    expect(raycastEnemyCylindersJs(makeRay(0, 9.99, 0, 1, 0, 0), [target], 500)).toBeNull();
    expect(raycastEnemyCylindersJs(makeRay(0, 86.01, 0, 1, 0, 0), [target], 500)).toBeNull();
  });

  test('selects closest target, preserves deterministic earliest index on ties, and skips dead targets', () => {
    const targets: HitscanCylinderTarget[] = [
      makeTarget({ id: 10, x: 220, y: 0, z: 0, radius: 18, height: 76, alive: true }),
      makeTarget({ id: 20, x: 60, y: 0, z: 0, radius: 18, height: 76, alive: false }),
      makeTarget({ id: 30, x: 140, y: 0, z: 0, radius: 18, height: 76 }),
      makeTarget({ id: 40, x: 140, y: 0, z: 0, radius: 18, height: 76, alive: true }),
    ];

    const hit = raycastEnemyCylindersJs(makeRay(0, 40, 0, 1, 0, 0), targets, 500);
    expect(hit).toEqual({
      index: 2,
      id: 30,
      dist: 120,
      point: { x: 120, y: 40, z: 0 },
    });
  });

  test('handles vertical rays (a <= 1e-8) inside and outside cylinder radius', () => {
    const target = makeTarget({ id: 7, x: 50, y: 20, z: -30, radius: 16, height: 72 });

    const downwardHit = raycastEnemyCylindersJs(makeRay(55, 160, -25, 0, -1, 0), [target], 300);
    expect(downwardHit).toEqual({
      index: 0,
      id: 7,
      dist: 68,
      point: { x: 55, y: 92, z: -25 },
    });

    const upwardHit = raycastEnemyCylindersJs(makeRay(50, -10, -30, 0, 1, 0), [target], 300);
    expect(upwardHit).toEqual({
      index: 0,
      id: 7,
      dist: 30,
      point: { x: 50, y: 20, z: -30 },
    });

    const outsideMiss = raycastEnemyCylindersJs(makeRay(50 + 19, 160, -30, 0, -1, 0), [target], 300);
    expect(outsideMiss).toBeNull();

    const awayMiss = raycastEnemyCylindersJs(makeRay(50, 160, -30, 0, 1, 0), [target], 300);
    expect(awayMiss).toBeNull();
  });

  test('returns dist 0 with detached hit point when ray origin starts inside cylinder', () => {
    const target = makeTarget({ id: 99, x: 10, y: 5, z: -10, radius: 20, height: 80 });
    const ray = makeRay(12, 40, -8, 0, 0, 1);

    const hit = raycastEnemyCylindersJs(ray, [target], 200);
    expect(hit).toEqual({
      index: 0,
      id: 99,
      dist: 0,
      point: { x: 12, y: 40, z: -8 },
    });

    hit!.point.x = 9999;
    expect(ray.origin.x).toBe(12);
  });

  test('clips hits at maxDist and rejects non-positive maxDist', () => {
    const target = makeTarget({ id: 5, x: 100, y: 0, z: 0, radius: 18, height: 76 });
    const ray = makeRay(0, 40, 0, 1, 0, 0);

    expect(raycastEnemyCylindersJs(ray, [target], 80)).toBeNull();
    expect(raycastEnemyCylindersJs(ray, [target], 79.99)).toBeNull();
    expect(raycastEnemyCylindersJs(ray, [target], 80.01)).toEqual({
      index: 0,
      id: 5,
      dist: 80,
      point: { x: 80, y: 40, z: 0 },
    });
    expect(raycastEnemyCylindersJs(ray, [target], 0)).toBeNull();
    expect(raycastEnemyCylindersJs(ray, [target], -50)).toBeNull();
  });

  test('skips invalid targets and guards against non-finite ray or maxDist inputs', () => {
    const validBehind = makeTarget({ id: 500, x: 200, y: 0, z: 0, radius: 18, height: 76 });
    const targets: HitscanCylinderTarget[] = [
      makeTarget({ id: 1, x: Number.NaN }),
      makeTarget({ id: 2, y: Number.POSITIVE_INFINITY }),
      makeTarget({ id: 3, z: Number.NEGATIVE_INFINITY }),
      makeTarget({ id: 4, radius: 0 }),
      makeTarget({ id: 5, radius: -5 }),
      makeTarget({ id: 6, radius: Number.NaN }),
      makeTarget({ id: 7, height: 0 }),
      makeTarget({ id: 8, height: -10 }),
      makeTarget({ id: 9, height: Number.POSITIVE_INFINITY }),
      validBehind,
    ];

    const hit = raycastEnemyCylindersJs(makeRay(0, 40, 0, 1, 0, 0), targets, 500);
    expect(hit).toEqual({
      index: 9,
      id: 500,
      dist: 180,
      point: { x: 180, y: 40, z: 0 },
    });

    const badRays: HitscanRay[] = [
      makeRay(Number.NaN, 40, 0, 1, 0, 0),
      makeRay(0, Number.POSITIVE_INFINITY, 0, 1, 0, 0),
      makeRay(0, 40, Number.NEGATIVE_INFINITY, 1, 0, 0),
      makeRay(0, 40, 0, Number.NaN, 0, 0),
      makeRay(0, 40, 0, 0, Number.POSITIVE_INFINITY, 0),
      makeRay(0, 40, 0, 0, 0, Number.NEGATIVE_INFINITY),
      makeRay(Number.NaN, 40, 0, 0, 0, 0),
    ];
    for (const badRay of badRays) {
      expect(raycastEnemyCylindersJs(badRay, [validBehind], 500)).toBeNull();
    }
    expect(raycastEnemyCylindersJs(makeRay(0, 40, 0, 1, 0, 0), [validBehind], Number.NaN)).toBeNull();
    expect(raycastEnemyCylindersJs(makeRay(0, 40, 0, 1, 0, 0), [validBehind], Number.POSITIVE_INFINITY)).toBeNull();
  });
});

describe('getEnemyClassMassScale and computeHitscanImpact', () => {
  test('returns exact mass scales for every enemy class', () => {
    const expected: Record<EnemyClassId, number> = {
      heavy: 0.42,
      scout: 1.15,
      soldier: 0.95,
      pyro: 1.0,
      demoman: 1.0,
      medic: 1.0,
    };

    for (const [classId, scale] of Object.entries(expected) as [EnemyClassId, number][]) {
      expect(getEnemyClassMassScale(classId)).toBe(scale);
    }
  });

  test('computes grounded vs airborne knockback, upward lift threshold, and 320 vel.y clamp', () => {
    const groundedInput = makeImpactInput({
      classId: 'heavy',
      knockbackStrength: 100,
      grounded: true,
      vel: { x: 10, y: 25, z: -20 },
      dir: { x: 0.6, y: 0.8, z: 0 },
    });
    const groundedRes = computeHitscanImpact(groundedInput);
    expect(groundedRes.knockback).toBeCloseTo(42, 12);
    expect(groundedRes.nextVel.x).toBeCloseTo(10 + 0.6 * 42, 12);
    expect(groundedRes.nextVel.y).toBe(25);
    expect(groundedRes.nextVel.z).toBe(-20);

    groundedRes.nextVel.x = -9999;
    expect(groundedInput.vel.x).toBe(10);

    const airNoLiftRes = computeHitscanImpact(
      makeImpactInput({
        classId: 'scout',
        knockbackStrength: 100,
        grounded: false,
        vel: { x: 0, y: 50, z: 0 },
        dir: { x: 0.98, y: HITSCAN_AIR_LIFT_DY_THRESHOLD, z: 0 },
      })
    );
    expect(airNoLiftRes.knockback).toBeCloseTo(100 * 1.15 * HITSCAN_AIR_KNOCKBACK_MULT, 12);
    expect(airNoLiftRes.nextVel.y).toBe(50);

    const airLiftRes = computeHitscanImpact(
      makeImpactInput({
        classId: 'soldier',
        knockbackStrength: 200,
        grounded: false,
        vel: { x: 0, y: 50, z: 0 },
        dir: { x: 0.6, y: 0.8, z: 0 },
      })
    );
    const expectedKb = 200 * 0.95 * HITSCAN_AIR_KNOCKBACK_MULT;
    expect(airLiftRes.knockback).toBeCloseTo(expectedKb, 12);
    expect(airLiftRes.nextVel.y).toBeCloseTo(50 + 0.8 * expectedKb * HITSCAN_AIR_LIFT_SCALE, 12);

    const clampedAirLiftRes = computeHitscanImpact(
      makeImpactInput({
        classId: 'scout',
        knockbackStrength: 2500,
        grounded: false,
        vel: { x: 0, y: 200, z: 0 },
        dir: { x: 0, y: 1, z: 0 },
      })
    );
    expect(clampedAirLiftRes.nextVel.y).toBe(HITSCAN_AIR_LIFT_MAX_VEL_Y);

    fc.assert(
      fc.property(
        fc.constantFrom<EnemyClassId>('scout', 'soldier', 'pyro', 'demoman', 'heavy', 'medic'),
        fc.double({ min: -500, max: 500, noNaN: true }),
        fc.double({ min: 0, max: 3000, noNaN: true }),
        fc.double({ min: HITSCAN_AIR_LIFT_DY_THRESHOLD + 0.001, max: 1, noNaN: true }),
        (classId, velY, knockbackStrength, dy) => {
          const result = computeHitscanImpact(
            makeImpactInput({
              classId,
              grounded: false,
              knockbackStrength,
              vel: { x: 0, y: velY, z: 0 },
              dir: { x: 0, y: dy, z: 0 },
            })
          );
          expect(result.nextVel.y).toBeLessThanOrEqual(HITSCAN_AIR_LIFT_MAX_VEL_Y);
        }
      ),
      FC_OPTIONS
    );
  });

  test('projects local-space flinch direction with cos(feetYaw)/sin(feetYaw) and caps flinchStrength at 1.2', () => {
    const yaw = Math.PI / 2;
    const res = computeHitscanImpact(
      makeImpactInput({
        classId: 'scout',
        damage: 100,
        dir: { x: 1, y: 0, z: 0 },
        feetYaw: yaw,
      })
    );
    expect(res.localHitX).toBeCloseTo(0, 12);
    expect(res.localHitZ).toBeCloseTo(1, 12);
    expect(res.flinchStrength).toBe(1.2);

    fc.assert(
      fc.property(
        fc.constantFrom<EnemyClassId>('scout', 'soldier', 'pyro', 'demoman', 'heavy', 'medic'),
        fc.double({ min: 0, max: 150, noNaN: true }),
        fc.double({ min: -Math.PI * 2, max: Math.PI * 2, noNaN: true }),
        fc.double({ min: -1, max: 1, noNaN: true }),
        fc.double({ min: -1, max: 1, noNaN: true }),
        (classId, damage, feetYaw, dx, dz) => {
          const impact = computeHitscanImpact(
            makeImpactInput({
              classId,
              damage,
              feetYaw,
              dir: { x: dx, y: 0, z: dz },
            })
          );
          const cosY = Math.cos(feetYaw);
          const sinY = Math.sin(feetYaw);
          expect(impact.localHitX).toBeCloseTo(dx * cosY - dz * sinY, 12);
          expect(impact.localHitZ).toBeCloseTo(dx * sinY + dz * cosY, 12);
          expect(Math.hypot(impact.localHitX, impact.localHitZ)).toBeCloseTo(Math.hypot(dx, dz), 11);
          const expectedFlinch = Math.min(1.2, (0.38 + damage / 55) * getEnemyClassMassScale(classId));
          expect(impact.flinchStrength).toBeCloseTo(expectedFlinch, 12);
        }
      ),
      FC_OPTIONS
    );
  });

  test('classifies non-lethal hits and all four kill-launch triggers accurately', () => {
    const nonLethal = computeHitscanImpact(
      makeImpactInput({
        hp: 200,
        damage: 90,
        grounded: false,
        posY: 100,
        vel: { x: 0, y: 200, z: 0 },
      })
    );
    expect(nonLethal.killed).toBe(false);
    expect(nonLethal.nextHp).toBe(110);
    expect(nonLethal.isLaunch).toBe(false);

    const groundedNormalKill = computeHitscanImpact(
      makeImpactInput({
        hp: 50,
        damage: HITSCAN_LAUNCH_DAMAGE_THRESHOLD - 0.01,
        grounded: true,
        posY: HITSCAN_LAUNCH_HEIGHT_THRESHOLD,
        vel: { x: 0, y: HITSCAN_LAUNCH_VEL_Y_THRESHOLD, z: 0 },
      })
    );
    expect(groundedNormalKill.killed).toBe(true);
    expect(groundedNormalKill.nextHp).toBe(0);
    expect(groundedNormalKill.isLaunch).toBe(false);

    const launchAirborne = computeHitscanImpact(
      makeImpactInput({
        hp: 20,
        damage: 20,
        grounded: false,
        posY: 0,
        vel: { x: 0, y: 0, z: 0 },
      })
    );
    expect(launchAirborne.killed).toBe(true);
    expect(launchAirborne.isLaunch).toBe(true);

    const launchHeight = computeHitscanImpact(
      makeImpactInput({
        hp: 20,
        damage: 20,
        grounded: true,
        posY: HITSCAN_LAUNCH_HEIGHT_THRESHOLD + 0.01,
        vel: { x: 0, y: 0, z: 0 },
      })
    );
    expect(launchHeight.killed).toBe(true);
    expect(launchHeight.isLaunch).toBe(true);

    const launchVelY = computeHitscanImpact(
      makeImpactInput({
        hp: 20,
        damage: 20,
        grounded: true,
        posY: 0,
        vel: { x: 0, y: HITSCAN_LAUNCH_VEL_Y_THRESHOLD + 0.01, z: 0 },
      })
    );
    expect(launchVelY.killed).toBe(true);
    expect(launchVelY.isLaunch).toBe(true);

    const launchDamage = computeHitscanImpact(
      makeImpactInput({
        hp: 20,
        damage: HITSCAN_LAUNCH_DAMAGE_THRESHOLD,
        grounded: true,
        posY: 0,
        vel: { x: 0, y: 0, z: 0 },
      })
    );
    expect(launchDamage.killed).toBe(true);
    expect(launchDamage.isLaunch).toBe(true);
  });

  test('throws RangeError when any numeric impact input is non-finite', () => {
    const nonFiniteValues = [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY];
    const builders: Array<(bad: number) => HitscanImpactInput> = [
      (bad) => makeImpactInput({ hp: bad }),
      (bad) => makeImpactInput({ damage: bad }),
      (bad) => makeImpactInput({ knockbackStrength: bad }),
      (bad) => makeImpactInput({ posY: bad }),
      (bad) => makeImpactInput({ feetYaw: bad }),
      (bad) => makeImpactInput({ vel: { x: bad, y: 0, z: 0 } }),
      (bad) => makeImpactInput({ vel: { x: 0, y: bad, z: 0 } }),
      (bad) => makeImpactInput({ vel: { x: 0, y: 0, z: bad } }),
      (bad) => makeImpactInput({ dir: { x: bad, y: 0, z: 0 } }),
      (bad) => makeImpactInput({ dir: { x: 0, y: bad, z: 0 } }),
      (bad) => makeImpactInput({ dir: { x: 0, y: 0, z: bad } }),
    ];

    for (const bad of nonFiniteValues) {
      for (const build of builders) {
        expect(() => computeHitscanImpact(build(bad))).toThrow(RangeError);
      }
    }
  });
});

describe('JS vs shipped WASM hitscan raycast parity', () => {
  test('executes JS fallback identically when WASM is inactive (!isSimWasmActive())', async () => {
    vi.resetModules();
    const freshSimWasm = await import('../src/engine/simWasm');
    const freshHitscan = await import('../src/enemies/hitscanCombat');

    expect(freshSimWasm.isSimWasmActive()).toBe(false);
    expect(freshSimWasm.getEnemyCylBuffer()).toBeNull();

    const targetArb = fc.record({
      id: fc.integer({ min: 1, max: 10000 }),
      x: fc.double({ min: -800, max: 800, noNaN: true }),
      y: fc.double({ min: 0, max: 200, noNaN: true }),
      z: fc.double({ min: -800, max: 800, noNaN: true }),
      radius: fc.double({ min: 12, max: 32, noNaN: true }),
      height: fc.double({ min: 56, max: 92, noNaN: true }),
      alive: fc.boolean(),
    });

    fc.assert(
      fc.property(
        fc.array(targetArb, { minLength: 1, maxLength: 16 }),
        fc.double({ min: -500, max: 500, noNaN: true }),
        fc.double({ min: 0, max: 180, noNaN: true }),
        fc.double({ min: -500, max: 500, noNaN: true }),
        fc.double({ min: -1, max: 1, noNaN: true }),
        fc.double({ min: -1, max: 1, noNaN: true }),
        fc.double({ min: -1, max: 1, noNaN: true }),
        fc.double({ min: 100, max: 2500, noNaN: true }),
        (targets, ox, oy, oz, rawDx, rawDy, rawDz, maxDist) => {
          fc.pre(Math.hypot(rawDx, rawDy, rawDz) > 0.05);
          const dir = normalizeDir(rawDx, rawDy, rawDz);
          const ray: HitscanRay = { origin: { x: ox, y: oy, z: oz }, dir };
          const dispatched = freshHitscan.raycastEnemyCylinders(ray, targets, maxDist);
          const directJs = freshHitscan.raycastEnemyCylindersJs(ray, targets, maxDist);
          expect(dispatched).toEqual(directJs);
        }
      ),
      { numRuns: 120, seed: 20261227 }
    );
  });

  test('executes shipped public/wasm/heavysim_sim.wasm and matches JS across randomized multi-enemy scenes', async () => {
    const wasmBytes = readFileSync(WASM_PATH);
    const initialized = await initSimWasmFromBytes(wasmBytes);
    expect(initialized).toBe(true);
    syncWorldColliders([]);
    expect(isSimWasmActive()).toBe(true);

    const cylBuf = getEnemyCylBuffer();
    expect(cylBuf).not.toBeNull();
    const maxWasmCapacity = Math.floor(cylBuf!.length / ENEMY_CYL_STRIDE);
    expect(maxWasmCapacity).toBe(64);

    cylBuf!.fill(-999);
    const probeTargets: HitscanCylinderTarget[] = [
      makeTarget({ id: 101, x: 50, y: 0, z: 0, radius: 18, height: 76, alive: false }),
      makeTarget({ id: 202, x: 180, y: 12, z: -4, radius: 22, height: 82, alive: true }),
    ];
    const probeRay = makeRay(0, 50, 0, 1, 0, 0);
    const probeWasmDispatch = raycastEnemyCylinders(probeRay, probeTargets, 500);
    expect(cylBuf![0]).toBe(180);
    expect(cylBuf![1]).toBe(12);
    expect(cylBuf![2]).toBe(-4);
    expect(cylBuf![3]).toBe(22 + HITSCAN_RADIUS_PADDING);
    expect(cylBuf![4]).toBe(82);

    const directWasm = raycastEnemiesWasm(0, 50, 0, 1, 0, 0, 500, 1);
    expect(directWasm).not.toBeNull();
    expect(probeWasmDispatch).not.toBeNull();
    expect(probeWasmDispatch!.index).toBe(1);
    expect(probeWasmDispatch!.id).toBe(202);
    expect(probeWasmDispatch!.dist).toBe(directWasm!.dist);

    const targetArb = fc.record({
      id: fc.integer({ min: 1, max: 100000 }),
      x: fc.double({ min: -900, max: 900, noNaN: true }),
      y: fc.double({ min: 0, max: 240, noNaN: true }),
      z: fc.double({ min: -900, max: 900, noNaN: true }),
      radius: fc.double({ min: 12, max: 32, noNaN: true }),
      height: fc.double({ min: 56, max: 92, noNaN: true }),
      alive: fc.boolean(),
    });

    let matchedHits = 0;
    let matchedMisses = 0;

    fc.assert(
      fc.property(
        fc.array(targetArb, { minLength: 1, maxLength: 32 }),
        fc.double({ min: -600, max: 600, noNaN: true }),
        fc.double({ min: 0, max: 220, noNaN: true }),
        fc.double({ min: -600, max: 600, noNaN: true }),
        fc.boolean(),
        fc.integer({ min: 0, max: 31 }),
        fc.double({ min: -1, max: 1, noNaN: true }),
        fc.double({ min: -1, max: 1, noNaN: true }),
        fc.double({ min: -1, max: 1, noNaN: true }),
        fc.double({ min: 150, max: 2600, noNaN: true }),
        (targets, ox, oy, oz, aimAtTarget, aimIdx, rawDx, rawDy, rawDz, maxDist) => {
          let dir: { x: number; y: number; z: number };
          if (aimAtTarget) {
            const chosen = targets[aimIdx % targets.length];
            const tx = chosen.x - ox;
            const ty = chosen.y + chosen.height * 0.5 - oy;
            const tz = chosen.z - oz;
            fc.pre(Math.hypot(tx, ty, tz) > 1);
            dir = normalizeDir(tx, ty, tz);
          } else {
            fc.pre(Math.hypot(rawDx, rawDy, rawDz) > 0.05);
            dir = normalizeDir(rawDx, rawDy, rawDz);
          }

          const ray: HitscanRay = { origin: { x: ox, y: oy, z: oz }, dir };
          fc.pre(isAwayFromFloat32Boundary(ray, targets, maxDist));

          const jsHit = raycastEnemyCylindersJs(ray, targets, maxDist);
          const wasmHit = raycastEnemyCylinders(ray, targets, maxDist);

          if (jsHit === null) {
            expect(wasmHit).toBeNull();
            matchedMisses++;
          } else {
            expect(wasmHit).not.toBeNull();
            expect(wasmHit!.index).toBe(jsHit.index);
            expect(wasmHit!.id).toBe(jsHit.id);
            const tol = Math.max(1e-3, jsHit.dist * 1e-5);
            expect(Math.abs(wasmHit!.dist - jsHit.dist)).toBeLessThanOrEqual(tol);
            expect(Math.abs(wasmHit!.point.x - jsHit.point.x)).toBeLessThanOrEqual(tol);
            expect(Math.abs(wasmHit!.point.y - jsHit.point.y)).toBeLessThanOrEqual(tol);
            expect(Math.abs(wasmHit!.point.z - jsHit.point.z)).toBeLessThanOrEqual(tol);
            matchedHits++;
          }
        }
      ),
      FC_OPTIONS
    );

    expect(matchedHits).toBeGreaterThan(20);
    expect(matchedMisses).toBeGreaterThan(20);
  });

  test('matches JS on WASM edge cases (vertical rays, origin inside cylinder, dead/invalid targets, detached results)', async () => {
    if (!isSimWasmActive()) {
      await initSimWasmFromBytes(readFileSync(WASM_PATH));
      syncWorldColliders([]);
    }
    expect(isSimWasmActive()).toBe(true);

    const targets: HitscanCylinderTarget[] = [
      makeTarget({ id: 1, x: 50, y: 20, z: -30, radius: 16, height: 72, alive: false }),
      makeTarget({ id: 2, x: Number.NaN, y: 20, z: -30, radius: 16, height: 72, alive: true }),
      makeTarget({ id: 3, x: 50, y: 20, z: -30, radius: 16, height: 72, alive: true }),
      makeTarget({ id: 4, x: 200, y: 0, z: 0, radius: 20, height: 80, alive: true }),
    ];

    const verticalDown = makeRay(54, 160, -26, 0, -1, 0);
    const verticalUp = makeRay(50, -10, -30, 0, 1, 0);
    const insideOrigin = makeRay(52, 50, -28, 1, 0, 0);
    const hitSecond = makeRay(0, 40, 0, 1, 0, 0);

    for (const ray of [verticalDown, verticalUp, insideOrigin, hitSecond]) {
      const jsHit = raycastEnemyCylindersJs(ray, targets, 500);
      const wasmHit = raycastEnemyCylinders(ray, targets, 500);
      expect(wasmHit).not.toBeNull();
      expect(jsHit).not.toBeNull();
      expect(wasmHit!.index).toBe(jsHit!.index);
      expect(wasmHit!.id).toBe(jsHit!.id);
      expect(Math.abs(wasmHit!.dist - jsHit!.dist)).toBeLessThanOrEqual(1e-3);
    }

    const firstHit = raycastEnemyCylinders(insideOrigin, targets, 500);
    const secondHit = raycastEnemyCylinders(hitSecond, targets, 500);
    expect(firstHit).not.toBeNull();
    expect(secondHit).not.toBeNull();
    expect(firstHit!.index).toBe(2);
    expect(firstHit!.dist).toBe(0);
    expect(secondHit!.index).toBe(3);
    expect(secondHit!.dist).toBeCloseTo(178, 3);

    const allDead = targets.map((target) => ({ ...target, alive: false }));
    expect(raycastEnemyCylinders(hitSecond, allDead, 500)).toBeNull();
  });

  test('falls back cleanly to JS when alive target count exceeds WASM buffer capacity (> 64)', async () => {
    if (!isSimWasmActive()) {
      await initSimWasmFromBytes(readFileSync(WASM_PATH));
      syncWorldColliders([]);
    }
    expect(isSimWasmActive()).toBe(true);

    const crowdedTargets: HitscanCylinderTarget[] = Array.from({ length: 70 }, (_, i) =>
      makeTarget({
        id: 1000 + i,
        x: i === 68 ? 90 : 300 + i * 20,
        y: 0,
        z: 0,
        radius: 18,
        height: 76,
        alive: true,
      })
    );
    const ray = makeRay(0, 40, 0, 1, 0, 0);
    const overflowHit = raycastEnemyCylinders(ray, crowdedTargets, 2500);
    const jsHit = raycastEnemyCylindersJs(ray, crowdedTargets, 2500);

    expect(overflowHit).toEqual(jsHit);
    expect(overflowHit).not.toBeNull();
    expect(overflowHit!.index).toBe(68);
    expect(overflowHit!.id).toBe(1068);

    const mixedTargets: HitscanCylinderTarget[] = Array.from({ length: 70 }, (_, i) =>
      makeTarget({
        id: 2000 + i,
        x: i === 68 ? 110 : 400 + i * 20,
        y: 0,
        z: 0,
        radius: 18,
        height: 76,
        alive: i >= 10,
      })
    );
    const wasmMappedHit = raycastEnemyCylinders(ray, mixedTargets, 2500);
    const jsMixedHit = raycastEnemyCylindersJs(ray, mixedTargets, 2500);
    expect(wasmMappedHit).not.toBeNull();
    expect(wasmMappedHit!.index).toBe(68);
    expect(wasmMappedHit!.id).toBe(2068);
    expect(Math.abs(wasmMappedHit!.dist - jsMixedHit!.dist)).toBeLessThanOrEqual(1e-3);
  });
});
