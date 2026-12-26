import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import * as fc from 'fast-check';
import { describe, expect, test, vi } from 'vitest';
import { TF2 } from '../src/constants/tf2';
import {
  getRampSurfaceY,
  stepEnemyMotionBatch,
  stepEnemyMotionJs,
  type EnemyMotionBody,
  type EnemyMotionStepResult,
} from '../src/enemies/enemyMotionSim';
import type { MapCollider, RampCollider } from '../src/types';

const DT_200HZ = 1 / 200;
const FC_OPTIONS = { numRuns: 100, seed: 20261226 };
const WASM_PATH = resolve(process.cwd(), 'public/wasm/heavysim_sim.wasm');

function makeBody(overrides: Partial<EnemyMotionBody> = {}): EnemyMotionBody {
  return {
    x: 0,
    y: 0,
    z: 0,
    vx: 0,
    vy: 0,
    vz: 0,
    radius: 20,
    height: 78,
    grounded: true,
    ...overrides,
  };
}

function toNextBody(prev: EnemyMotionBody, step: EnemyMotionStepResult): EnemyMotionBody {
  return {
    x: step.x,
    y: step.y,
    z: step.z,
    vx: step.vx,
    vy: step.vy,
    vz: step.vz,
    radius: prev.radius,
    height: prev.height,
    grounded: step.grounded,
  };
}

function stepManyJs(
  initial: EnemyMotionBody,
  ticks: number,
  dt: number,
  colliders: readonly MapCollider[],
  arenaHalfSize = TF2.ARENA_HALF_SIZE,
  stepHeight = TF2.STEP_HEIGHT,
  gravity = TF2.GRAVITY
): EnemyMotionStepResult[] {
  const trace: EnemyMotionStepResult[] = [];
  let current: EnemyMotionBody = { ...initial };
  for (let i = 0; i < ticks; i++) {
    const next = stepEnemyMotionJs(
      current,
      dt,
      colliders,
      arenaHalfSize,
      stepHeight,
      gravity
    );
    trace.push(next);
    current = toNextBody(current, next);
  }
  return trace;
}

function assertResultClose(
  actual: EnemyMotionStepResult,
  expected: EnemyMotionStepResult,
  posTol = 1e-2,
  velTol = 1e-2
): void {
  expect(Math.abs(actual.x - expected.x)).toBeLessThanOrEqual(posTol);
  expect(Math.abs(actual.y - expected.y)).toBeLessThanOrEqual(posTol);
  expect(Math.abs(actual.z - expected.z)).toBeLessThanOrEqual(posTol);
  expect(Math.abs(actual.vx - expected.vx)).toBeLessThanOrEqual(velTol);
  expect(Math.abs(actual.vy - expected.vy)).toBeLessThanOrEqual(velTol);
  expect(Math.abs(actual.vz - expected.vz)).toBeLessThanOrEqual(velTol);
  expect(actual.grounded).toBe(expected.grounded);
  expect(actual.hitWall).toBe(expected.hitWall);
}

async function loadIsolatedBackends() {
  vi.resetModules();
  const jsSimWasm = await import('../src/engine/simWasm');
  const jsMotion = await import('../src/enemies/enemyMotionSim');

  vi.resetModules();
  const wasmSimWasm = await import('../src/engine/simWasm');
  const wasmMotion = await import('../src/enemies/enemyMotionSim');
  const wasmBytes = readFileSync(WASM_PATH);
  const loaded = await wasmSimWasm.initSimWasmFromBytes(wasmBytes);
  expect(loaded).toBe(true);

  return { jsSimWasm, jsMotion, wasmSimWasm, wasmMotion };
}

describe('getRampSurfaceY', () => {
  test('interpolates and clamps across all four uphill directions', () => {
    const rampPosX: RampCollider = {
      kind: 'ramp',
      minX: 100,
      maxX: 228,
      minZ: -64,
      maxZ: 64,
      baseY: 0,
      lowY: 0,
      highY: 64,
      uphillDir: '+x',
    };
    expect(getRampSurfaceY(rampPosX, 50, 0)).toBe(0);
    expect(getRampSurfaceY(rampPosX, 100, 0)).toBe(0);
    expect(getRampSurfaceY(rampPosX, 164, 0)).toBe(32);
    expect(getRampSurfaceY(rampPosX, 228, 0)).toBe(64);
    expect(getRampSurfaceY(rampPosX, 300, 0)).toBe(64);

    const rampNegX: RampCollider = { ...rampPosX, uphillDir: '-x' };
    expect(getRampSurfaceY(rampNegX, 50, 0)).toBe(64);
    expect(getRampSurfaceY(rampNegX, 100, 0)).toBe(64);
    expect(getRampSurfaceY(rampNegX, 164, 0)).toBe(32);
    expect(getRampSurfaceY(rampNegX, 228, 0)).toBe(0);
    expect(getRampSurfaceY(rampNegX, 300, 0)).toBe(0);

    const rampPosZ: RampCollider = {
      kind: 'ramp',
      minX: -64,
      maxX: 64,
      minZ: 100,
      maxZ: 228,
      baseY: 0,
      lowY: 16,
      highY: 80,
      uphillDir: '+z',
    };
    expect(getRampSurfaceY(rampPosZ, 0, 50)).toBe(16);
    expect(getRampSurfaceY(rampPosZ, 0, 100)).toBe(16);
    expect(getRampSurfaceY(rampPosZ, 0, 164)).toBe(48);
    expect(getRampSurfaceY(rampPosZ, 0, 228)).toBe(80);
    expect(getRampSurfaceY(rampPosZ, 0, 300)).toBe(80);

    const rampNegZ: RampCollider = { ...rampPosZ, uphillDir: '-z' };
    expect(getRampSurfaceY(rampNegZ, 0, 50)).toBe(80);
    expect(getRampSurfaceY(rampNegZ, 0, 100)).toBe(80);
    expect(getRampSurfaceY(rampNegZ, 0, 164)).toBe(48);
    expect(getRampSurfaceY(rampNegZ, 0, 228)).toBe(16);
    expect(getRampSurfaceY(rampNegZ, 0, 300)).toBe(16);

    const zeroSpanRamp: RampCollider = {
      ...rampPosX,
      minX: 100,
      maxX: 100,
    };
    expect(getRampSurfaceY(zeroSpanRamp, 100, 0)).toBe(0);
    expect(getRampSurfaceY(zeroSpanRamp, 101, 0)).toBe(64);
  });
});

describe('stepEnemyMotionJs core physics and validation', () => {
  test('flat floor gravity landing returns detached result and settles at y = 0', () => {
    const start = makeBody({ x: 12, y: 80, z: -15, vx: 60, vy: 0, vz: -40, grounded: false });
    const snapshot = { ...start };
    const first = stepEnemyMotionJs(start, DT_200HZ, []);
    expect(start).toEqual(snapshot);
    expect(first.grounded).toBe(false);
    expect(first.hitWall).toBe(false);
    expect(first.vy).toBeCloseTo(-TF2.GRAVITY * DT_200HZ, 10);
    expect(first.y).toBeCloseTo(80 - TF2.GRAVITY * DT_200HZ * DT_200HZ, 10);

    const trace = stepManyJs(start, 160, DT_200HZ, []);
    const landed = trace[trace.length - 1];
    expect(landed.y).toBe(0);
    expect(landed.vy).toBe(0);
    expect(landed.grounded).toBe(true);
    expect(landed.hitWall).toBe(false);
    expect(landed.x).toBeCloseTo(12 + 60 * 160 * DT_200HZ, 8);
    expect(landed.z).toBeCloseTo(-15 - 40 * 160 * DT_200HZ, 8);
  });

  test('box walls block movement on X and Z axes including zero-velocity depenetration', () => {
    const wall: MapCollider = {
      kind: 'box',
      minX: 100,
      maxX: 160,
      minY: 0,
      maxY: 120,
      minZ: -80,
      maxZ: 80,
    };

    const hitPosX = stepEnemyMotionJs(
      makeBody({ x: 78, z: 0, vx: 200, vz: 50 }),
      0.05,
      [wall]
    );
    expect(hitPosX.x).toBe(80);
    expect(hitPosX.vx).toBe(0);
    expect(hitPosX.vz).toBe(50);
    expect(hitPosX.hitWall).toBe(true);

    const hitNegX = stepEnemyMotionJs(
      makeBody({ x: 182, z: 0, vx: -200, vz: -50 }),
      0.05,
      [wall]
    );
    expect(hitNegX.x).toBe(180);
    expect(hitNegX.vx).toBe(0);
    expect(hitNegX.vz).toBe(-50);
    expect(hitNegX.hitWall).toBe(true);

    const pushLeft = stepEnemyMotionJs(
      makeBody({ x: 92, z: 0, vx: 0, vz: 0 }),
      DT_200HZ,
      [wall]
    );
    expect(pushLeft.x).toBe(80);
    expect(pushLeft.hitWall).toBe(true);

    const pushRight = stepEnemyMotionJs(
      makeBody({ x: 168, z: 0, vx: 0, vz: 0 }),
      DT_200HZ,
      [wall]
    );
    expect(pushRight.x).toBe(180);
    expect(pushRight.hitWall).toBe(true);

    const zWall: MapCollider = {
      kind: 'box',
      minX: -80,
      maxX: 80,
      minY: 0,
      maxY: 120,
      minZ: 100,
      maxZ: 160,
    };

    const hitPosZ = stepEnemyMotionJs(
      makeBody({ x: 0, z: 78, vx: 40, vz: 200 }),
      0.05,
      [zWall]
    );
    expect(hitPosZ.z).toBe(80);
    expect(hitPosZ.vz).toBe(0);
    expect(hitPosZ.vx).toBe(40);
    expect(hitPosZ.hitWall).toBe(true);

    const hitNegZ = stepEnemyMotionJs(
      makeBody({ x: 0, z: 182, vx: -40, vz: -200 }),
      0.05,
      [zWall]
    );
    expect(hitNegZ.z).toBe(180);
    expect(hitNegZ.vz).toBe(0);
    expect(hitNegZ.vx).toBe(-40);
    expect(hitNegZ.hitWall).toBe(true);

    const zDepenetrationColliders: MapCollider[] = [
      {
        kind: 'box',
        minX: 100,
        maxX: 190,
        minY: 0,
        maxY: 120,
        minZ: 100,
        maxZ: 160,
      },
      {
        kind: 'box',
        minX: 195,
        maxX: 240,
        minY: 0,
        maxY: 120,
        minZ: 0,
        maxZ: 220,
      },
    ];

    const pushBack = stepEnemyMotionJs(
      makeBody({ x: 210, z: 92, vx: 100, vz: 0 }),
      0.01,
      zDepenetrationColliders
    );
    expect(pushBack.x).toBe(175);
    expect(pushBack.z).toBe(80);
    expect(pushBack.hitWall).toBe(true);

    const pushFront = stepEnemyMotionJs(
      makeBody({ x: 210, z: 168, vx: 100, vz: 0 }),
      0.01,
      zDepenetrationColliders
    );
    expect(pushFront.x).toBe(175);
    expect(pushFront.z).toBe(180);
    expect(pushFront.hitWall).toBe(true);
  });

  test('step-up climbs boxes up to TF2.STEP_HEIGHT and blocks taller boxes', () => {
    const lowStep: MapCollider = {
      kind: 'box',
      minX: 60,
      maxX: 160,
      minY: 0,
      maxY: TF2.STEP_HEIGHT,
      minZ: -60,
      maxZ: 60,
    };
    const highStep: MapCollider = {
      kind: 'box',
      minX: 60,
      maxX: 160,
      minY: 0,
      maxY: TF2.STEP_HEIGHT + 4,
      minZ: -60,
      maxZ: 60,
    };

    const climbTrace = stepManyJs(
      makeBody({ x: 30, y: 0, z: 0, vx: 200, grounded: true }),
      40,
      DT_200HZ,
      [lowStep]
    );
    const top = climbTrace[climbTrace.length - 1];
    expect(top.x).toBeGreaterThan(60);
    expect(top.y).toBe(TF2.STEP_HEIGHT);
    expect(top.grounded).toBe(true);
    expect(top.hitWall).toBe(false);

    const blocked = stepEnemyMotionJs(
      makeBody({ x: 38, y: 0, z: 0, vx: 200, grounded: true }),
      0.05,
      [highStep]
    );
    expect(blocked.x).toBe(40);
    expect(blocked.vx).toBe(0);
    expect(blocked.y).toBe(0);
    expect(blocked.hitWall).toBe(true);
  });

  test('overhead box bumps rising enemy ceiling and zeroes upward velocity', () => {
    const ceiling: MapCollider = {
      kind: 'box',
      minX: -100,
      maxX: 100,
      minY: 100,
      maxY: 140,
      minZ: -100,
      maxZ: 100,
    };
    const res = stepEnemyMotionJs(
      makeBody({ x: 0, y: 20, z: 0, vy: 300, height: 78, grounded: false }),
      0.02,
      [ceiling]
    );
    expect(res.y).toBe(22);
    expect(res.vy).toBe(0);
    expect(res.grounded).toBe(false);
    expect(res.hitWall).toBe(false);
  });

  test('ramp climb, descent snap, footprint radius factor, and steep side-wall blocking', () => {
    const ramp: RampCollider = {
      kind: 'ramp',
      minX: 40,
      maxX: 200,
      minZ: -60,
      maxZ: 60,
      baseY: 0,
      lowY: 0,
      highY: 64,
      uphillDir: '+x',
    };

    const climbTrace = stepManyJs(
      makeBody({ x: 24, y: 0, z: 0, vx: 200, grounded: true }),
      140,
      DT_200HZ,
      [ramp]
    );
    for (const s of climbTrace) {
      expect(s.grounded).toBe(true);
      expect(s.hitWall).toBe(false);
      if (s.x >= ramp.minX && s.x <= ramp.maxX) {
        expect(s.y).toBeCloseTo(getRampSurfaceY(ramp, s.x, s.z), 8);
      }
    }
    const summit = climbTrace[climbTrace.length - 1];
    expect(summit.y).toBeCloseTo(getRampSurfaceY(ramp, summit.x, summit.z), 8);
    expect(summit.y).toBeGreaterThan(40);

    const descentTrace = stepManyJs(
      makeBody({ x: 184, y: getRampSurfaceY(ramp, 184, 0), z: 0, vx: -200, grounded: true }),
      120,
      DT_200HZ,
      [ramp]
    );
    for (const s of descentTrace) {
      expect(s.grounded).toBe(true);
      expect(s.hitWall).toBe(false);
      if (s.x >= ramp.minX && s.x <= ramp.maxX) {
        expect(s.y).toBeCloseTo(getRampSurfaceY(ramp, s.x, s.z), 8);
      }
    }
    expect(descentTrace[descentTrace.length - 1].y).toBeLessThan(20);

    const edgeMiss = stepEnemyMotionJs(
      makeBody({ x: 160, y: 48, z: 76, vx: 0, vy: 0, vz: 0, radius: 20, grounded: true }),
      DT_200HZ,
      [ramp]
    );
    expect(edgeMiss.grounded).toBe(false);

    const edgeHit = stepEnemyMotionJs(
      makeBody({ x: 160, y: 48, z: 74, vx: 0, vy: 0, vz: 0, radius: 20, grounded: true }),
      DT_200HZ,
      [ramp]
    );
    expect(edgeHit.grounded).toBe(true);
    expect(edgeHit.y).toBeCloseTo(48, 8);

    const steepBlockX = stepEnemyMotionJs(
      makeBody({ x: 222, y: 0, z: 0, vx: -200, grounded: true }),
      0.05,
      [ramp]
    );
    expect(steepBlockX.x).toBe(220);
    expect(steepBlockX.vx).toBe(0);
    expect(steepBlockX.hitWall).toBe(true);

    const steepBlockZ = stepEnemyMotionJs(
      makeBody({ x: 180, y: 0, z: 82, vz: -200, grounded: true }),
      0.05,
      [ramp]
    );
    expect(steepBlockZ.z).toBe(80);
    expect(steepBlockZ.vz).toBe(0);
    expect(steepBlockZ.hitWall).toBe(true);
  });

  test('arena boundary clamp enforces TF2.ARENA_HALF_SIZE - radius - 8 on all four sides', () => {
    const r = 24;
    const expectedLimit = TF2.ARENA_HALF_SIZE - r - 8;

    const posX = stepEnemyMotionJs(
      makeBody({ x: expectedLimit - 1, radius: r, vx: 200 }),
      0.05,
      []
    );
    expect(posX.x).toBe(expectedLimit);
    expect(posX.vx).toBe(0);
    expect(posX.hitWall).toBe(true);

    const negX = stepEnemyMotionJs(
      makeBody({ x: -expectedLimit + 1, radius: r, vx: -200 }),
      0.05,
      []
    );
    expect(negX.x).toBe(-expectedLimit);
    expect(negX.vx).toBe(0);
    expect(negX.hitWall).toBe(true);

    const posZ = stepEnemyMotionJs(
      makeBody({ z: expectedLimit - 1, radius: r, vz: 200 }),
      0.05,
      []
    );
    expect(posZ.z).toBe(expectedLimit);
    expect(posZ.vz).toBe(0);
    expect(posZ.hitWall).toBe(true);

    const negZ = stepEnemyMotionJs(
      makeBody({ z: -expectedLimit + 1, radius: r, vz: -200 }),
      0.05,
      []
    );
    expect(negZ.z).toBe(-expectedLimit);
    expect(negZ.vz).toBe(0);
    expect(negZ.hitWall).toBe(true);
  });

  test('rejects invalid and non-finite inputs with RangeError', () => {
    const valid = makeBody();
    const validRamp: RampCollider = {
      kind: 'ramp',
      minX: 0,
      maxX: 100,
      minZ: 0,
      maxZ: 100,
      baseY: 0,
      lowY: 0,
      highY: 40,
      uphillDir: '+x',
    };

    expect(() => getRampSurfaceY(validRamp, Number.NaN, 0)).toThrow(RangeError);
    expect(() => getRampSurfaceY(validRamp, 0, Number.POSITIVE_INFINITY)).toThrow(RangeError);
    expect(() => getRampSurfaceY({ ...validRamp, highY: Number.NaN }, 10, 10)).toThrow(RangeError);

    const invalidCases: Array<() => unknown> = [
      () => stepEnemyMotionJs(valid, -0.005, []),
      () => stepEnemyMotionJs(valid, Number.NaN, []),
      () => stepEnemyMotionJs(valid, Number.POSITIVE_INFINITY, []),
      () => stepEnemyMotionJs(makeBody({ x: Number.NaN }), DT_200HZ, []),
      () => stepEnemyMotionJs(makeBody({ y: Number.NEGATIVE_INFINITY }), DT_200HZ, []),
      () => stepEnemyMotionJs(makeBody({ z: Number.POSITIVE_INFINITY }), DT_200HZ, []),
      () => stepEnemyMotionJs(makeBody({ vx: Number.NaN }), DT_200HZ, []),
      () => stepEnemyMotionJs(makeBody({ vy: Number.NaN }), DT_200HZ, []),
      () => stepEnemyMotionJs(makeBody({ vz: Number.NaN }), DT_200HZ, []),
      () => stepEnemyMotionJs(makeBody({ radius: 0 }), DT_200HZ, []),
      () => stepEnemyMotionJs(makeBody({ radius: -10 }), DT_200HZ, []),
      () => stepEnemyMotionJs(makeBody({ radius: Number.NaN }), DT_200HZ, []),
      () => stepEnemyMotionJs(makeBody({ height: 0 }), DT_200HZ, []),
      () => stepEnemyMotionJs(makeBody({ height: -20 }), DT_200HZ, []),
      () => stepEnemyMotionJs(makeBody({ height: Number.POSITIVE_INFINITY }), DT_200HZ, []),
      () => stepEnemyMotionJs(valid, DT_200HZ, [], 0),
      () => stepEnemyMotionJs(valid, DT_200HZ, [], -100),
      () => stepEnemyMotionJs(valid, DT_200HZ, [], Number.NaN),
      () => stepEnemyMotionJs(valid, DT_200HZ, [], TF2.ARENA_HALF_SIZE, -1),
      () => stepEnemyMotionJs(valid, DT_200HZ, [], TF2.ARENA_HALF_SIZE, Number.NaN),
      () => stepEnemyMotionJs(valid, DT_200HZ, [], TF2.ARENA_HALF_SIZE, TF2.STEP_HEIGHT, -1),
      () => stepEnemyMotionJs(valid, DT_200HZ, [], TF2.ARENA_HALF_SIZE, TF2.STEP_HEIGHT, Number.NaN),
      () =>
        stepEnemyMotionJs(valid, DT_200HZ, [
          { kind: 'box', minX: Number.NaN, maxX: 10, minY: 0, maxY: 10, minZ: 0, maxZ: 10 },
        ]),
      () => stepEnemyMotionBatch([valid], -1, []),
      () => stepEnemyMotionBatch([makeBody({ vx: Number.POSITIVE_INFINITY })], DT_200HZ, []),
    ];

    for (const run of invalidCases) {
      expect(run).toThrow(RangeError);
    }
  });
});

describe('multi-tick 200 Hz continuous vs detached determinism', () => {
  const arena: MapCollider[] = [
    { kind: 'box', minX: 120, maxX: 220, minY: 0, maxY: 16, minZ: -120, maxZ: 120 },
    { kind: 'box', minX: 260, maxX: 320, minY: 0, maxY: 160, minZ: -140, maxZ: 140 },
    { kind: 'box', minX: -240, maxX: -80, minY: 110, maxY: 145, minZ: -100, maxZ: 100 },
    {
      kind: 'ramp',
      minX: -120,
      maxX: 40,
      minZ: -80,
      maxZ: 80,
      baseY: 0,
      lowY: 0,
      highY: 48,
      uphillDir: '+x',
    },
  ];

  test('continuous 240-tick run matches split detached step-by-step resume bit-for-bit', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: -300, max: 200 }),
        fc.integer({ min: 0, max: 80 }),
        fc.integer({ min: -160, max: 160 }),
        fc.integer({ min: -280, max: 280 }),
        fc.integer({ min: -120, max: 260 }),
        fc.integer({ min: -280, max: 280 }),
        fc.integer({ min: 1, max: 239 }),
        (x, y, z, vx, vy, vz, splitAt) => {
          const initial = makeBody({
            x,
            y,
            z,
            vx,
            vy,
            vz,
            grounded: y === 0 && vy <= 0,
          });
          const continuous = stepManyJs(initial, 240, DT_200HZ, arena);

          const firstHalf = stepManyJs(initial, splitAt, DT_200HZ, arena);
          const boundary = firstHalf[firstHalf.length - 1];
          const detachedResumeBody = makeBody({
            x: boundary.x,
            y: boundary.y,
            z: boundary.z,
            vx: boundary.vx,
            vy: boundary.vy,
            vz: boundary.vz,
            radius: initial.radius,
            height: initial.height,
            grounded: boundary.grounded,
          });
          const secondHalf = stepManyJs(
            detachedResumeBody,
            240 - splitAt,
            DT_200HZ,
            arena
          );
          const stitched = [...firstHalf, ...secondHalf];

          expect(stitched).toEqual(continuous);
        }
      ),
      FC_OPTIONS
    );
  });
});

describe('JS fallback vs shipped WASM parity', () => {
  test('both backends execute, empty/overflow batches behave cleanly, and all core fixtures match', async () => {
    const { jsSimWasm, jsMotion, wasmSimWasm, wasmMotion } = await loadIsolatedBackends();

    const fixturesColliders: MapCollider[] = [
      { kind: 'box', minX: 200, maxX: 260, minY: 0, maxY: 160, minZ: -80, maxZ: 80 },
      { kind: 'box', minX: -80, maxX: 80, minY: 0, maxY: 160, minZ: 200, maxZ: 260 },
      { kind: 'box', minX: -260, maxX: -140, minY: 0, maxY: 16, minZ: -80, maxZ: 80 },
      { kind: 'box', minX: -480, maxX: -320, minY: 100, maxY: 140, minZ: -80, maxZ: 80 },
      {
        kind: 'ramp',
        minX: -40,
        maxX: 120,
        minZ: -340,
        maxZ: -200,
        baseY: 0,
        lowY: 0,
        highY: 48,
        uphillDir: '+x',
      },
      {
        kind: 'ramp',
        minX: 240,
        maxX: 400,
        minZ: -340,
        maxZ: -200,
        baseY: 0,
        lowY: 0,
        highY: 48,
        uphillDir: '-x',
      },
      {
        kind: 'ramp',
        minX: -440,
        maxX: -300,
        minZ: 220,
        maxZ: 380,
        baseY: 0,
        lowY: 0,
        highY: 48,
        uphillDir: '+z',
      },
      {
        kind: 'ramp',
        minX: 300,
        maxX: 440,
        minZ: 220,
        maxZ: 380,
        baseY: 0,
        lowY: 0,
        highY: 48,
        uphillDir: '-z',
      },
    ];

    wasmSimWasm.syncWorldColliders(fixturesColliders);

    expect(jsSimWasm.isSimWasmActive()).toBe(false);
    expect(jsSimWasm.getEnemyStepBuffer()).toBeNull();
    expect(wasmSimWasm.isSimWasmActive()).toBe(true);
    const wasmBuf = wasmSimWasm.getEnemyStepBuffer();
    expect(wasmBuf).not.toBeNull();

    expect(jsMotion.stepEnemyMotionBatch([], DT_200HZ, fixturesColliders)).toEqual([]);
    expect(wasmMotion.stepEnemyMotionBatch([], DT_200HZ, fixturesColliders)).toEqual([]);

    const scenarioBodies: EnemyMotionBody[] = [
      makeBody({ x: 0, y: 64, z: 0, vx: 40, vy: 0, vz: -20, grounded: false }),
      makeBody({ x: 170, y: 0, z: 0, vx: 220, vy: 0, vz: 30, grounded: true }),
      makeBody({ x: 290, y: 0, z: 0, vx: -220, vy: 0, vz: -30, grounded: true }),
      makeBody({ x: 0, y: 0, z: 170, vx: 30, vy: 0, vz: 220, grounded: true }),
      makeBody({ x: 0, y: 0, z: 290, vx: -30, vy: 0, vz: -220, grounded: true }),
      makeBody({ x: -290, y: 0, z: 0, vx: 200, vy: 0, vz: 0, grounded: true }),
      makeBody({ x: -400, y: 12, z: 0, vx: 20, vy: 280, vz: 0, height: 78, grounded: false }),
      makeBody({ x: -50, y: 0, z: -270, vx: 180, vy: 0, vz: 0, grounded: true }),
      makeBody({ x: 90, y: 39, z: -270, vx: -180, vy: 0, vz: 0, grounded: true }),
      makeBody({ x: 410, y: 0, z: -270, vx: -180, vy: 0, vz: 0, grounded: true }),
      makeBody({ x: -370, y: 0, z: 210, vx: 0, vy: 0, vz: 180, grounded: true }),
      makeBody({ x: 370, y: 0, z: 390, vx: 0, vy: 0, vz: -180, grounded: true }),
      makeBody({ x: 145, y: 0, z: -270, vx: -220, vy: 0, vz: 0, grounded: true }),
      makeBody({ x: 800, y: 0, z: 0, vx: 260, vy: 0, vz: 0, radius: 24, grounded: true }),
      makeBody({ x: 0, y: 0, z: -800, vx: 0, vy: 0, vz: -260, radius: 24, grounded: true }),
    ];

    let jsBodies = scenarioBodies.map((b) => ({ ...b }));
    let wasmBodies = scenarioBodies.map((b) => ({ ...b }));

    let sawFlatLanding = false;
    let sawBoxWallX = false;
    let sawBoxWallZ = false;
    let sawStepUp = false;
    let sawCeilingBump = false;
    let sawRampClimb = false;
    let sawRampDescent = false;
    let sawSteepRampBlock = false;
    let sawArenaClamp = false;

    for (let tick = 0; tick < 120; tick++) {
      expect(jsSimWasm.isSimWasmActive()).toBe(false);
      expect(wasmSimWasm.isSimWasmActive()).toBe(true);

      const jsDirect = jsBodies.map((b) =>
        jsMotion.stepEnemyMotionJs(b, DT_200HZ, fixturesColliders)
      );
      const jsOut = jsMotion.stepEnemyMotionBatch(jsBodies, DT_200HZ, fixturesColliders);
      expect(jsOut).toEqual(jsDirect);

      wasmBuf!.fill(Number.NaN);
      const wasmOut = wasmMotion.stepEnemyMotionBatch(wasmBodies, DT_200HZ, fixturesColliders);

      for (let i = 0; i < wasmOut.length; i++) {
        const o = i * wasmSimWasm.ENEMY_STEP_STRIDE;
        expect(Number.isFinite(wasmBuf![o])).toBe(true);
        expect(wasmOut[i].x).toBe(wasmBuf![o]);
        expect(wasmOut[i].y).toBe(wasmBuf![o + 1]);
        expect(wasmOut[i].z).toBe(wasmBuf![o + 2]);
        expect(wasmOut[i].vx).toBe(wasmBuf![o + 3]);
        expect(wasmOut[i].vy).toBe(wasmBuf![o + 4]);
        expect(wasmOut[i].vz).toBe(wasmBuf![o + 5]);
        expect(wasmOut[i].grounded).toBe(wasmBuf![o + 8] > 0.5);
        expect(wasmOut[i].hitWall).toBe(wasmBuf![o + 9] > 0.5);

        assertResultClose(wasmOut[i], jsOut[i], 2e-2, 2e-2);
      }

      if (wasmOut[0].grounded && wasmOut[0].y === 0) sawFlatLanding = true;
      if (wasmOut[1].hitWall && wasmOut[2].hitWall) sawBoxWallX = true;
      if (wasmOut[3].hitWall && wasmOut[4].hitWall) sawBoxWallZ = true;
      if (wasmOut[5].y === 16 && wasmOut[5].grounded && !wasmOut[5].hitWall) sawStepUp = true;
      if (tick > 0 && wasmOut[6].y === 22 && wasmOut[6].vy === 0 && !wasmOut[6].grounded) {
        sawCeilingBump = true;
      }
      if (wasmOut[7].y > 20 && wasmOut[7].grounded) sawRampClimb = true;
      if (wasmOut[8].y < 25 && wasmOut[8].y > 5 && wasmOut[8].grounded) sawRampDescent = true;
      if (wasmOut[12].hitWall) sawSteepRampBlock = true;
      if (wasmOut[13].hitWall && wasmOut[14].hitWall) sawArenaClamp = true;

      jsBodies = jsBodies.map((b, i) => toNextBody(b, jsOut[i]));
      wasmBodies = wasmBodies.map((b, i) => toNextBody(b, wasmOut[i]));
    }

    expect(sawFlatLanding).toBe(true);
    expect(sawBoxWallX).toBe(true);
    expect(sawBoxWallZ).toBe(true);
    expect(sawStepUp).toBe(true);
    expect(sawCeilingBump).toBe(true);
    expect(sawRampClimb).toBe(true);
    expect(sawRampDescent).toBe(true);
    expect(sawSteepRampBlock).toBe(true);
    expect(sawArenaClamp).toBe(true);

    const overflowBodies = Array.from({ length: 65 }, (_, idx) =>
      makeBody({ x: -300 + idx * 8, y: 20, z: -500, vx: 50, vy: 0, vz: 0, grounded: false })
    );
    wasmBuf!.fill(Number.NaN);
    const overflowWasmCall = wasmMotion.stepEnemyMotionBatch(
      overflowBodies,
      DT_200HZ,
      fixturesColliders
    );
    expect(Number.isNaN(wasmBuf![0])).toBe(true);
    const overflowJsDirect = overflowBodies.map((b) =>
      wasmMotion.stepEnemyMotionJs(b, DT_200HZ, fixturesColliders)
    );
    expect(overflowWasmCall).toEqual(overflowJsDirect);
  });

  test('fast-check trajectories maintain JS vs shipped WASM parity', async () => {
    const { jsSimWasm, jsMotion, wasmSimWasm, wasmMotion } = await loadIsolatedBackends();

    const parityArena: MapCollider[] = [
      { kind: 'box', minX: 160, maxX: 240, minY: 0, maxY: 140, minZ: -100, maxZ: 100 },
      { kind: 'box', minX: -280, maxX: -160, minY: 0, maxY: 16, minZ: -100, maxZ: 100 },
      { kind: 'box', minX: -120, maxX: 120, minY: 120, maxY: 160, minZ: 220, maxZ: 340 },
      {
        kind: 'ramp',
        minX: -100,
        maxX: 60,
        minZ: -320,
        maxZ: -180,
        baseY: 0,
        lowY: 0,
        highY: 48,
        uphillDir: '+x',
      },
    ];

    wasmSimWasm.syncWorldColliders(parityArena);
    expect(jsSimWasm.isSimWasmActive()).toBe(false);
    expect(wasmSimWasm.isSimWasmActive()).toBe(true);
    const wasmBuf = wasmSimWasm.getEnemyStepBuffer()!;

    fc.assert(
      fc.property(
        fc.array(
          fc.record({
            x: fc.integer({ min: -760, max: 760 }),
            y: fc.integer({ min: 0, max: 90 }),
            z: fc.integer({ min: -760, max: 760 }),
            vx: fc.integer({ min: -240, max: 240 }),
            vy: fc.integer({ min: -160, max: 240 }),
            vz: fc.integer({ min: -240, max: 240 }),
            radius: fc.constantFrom(18, 20, 24),
            height: fc.constantFrom(72, 78, 82),
          }),
          { minLength: 1, maxLength: 6 }
        ),
        fc.integer({ min: 15, max: 50 }),
        (specs, ticks) => {
          let bodies: EnemyMotionBody[] = specs.map((s) => ({
            ...s,
            grounded: s.y === 0 && s.vy <= 0,
          }));

          for (let t = 0; t < ticks; t++) {
            const jsOut = jsMotion.stepEnemyMotionBatch(bodies, DT_200HZ, parityArena);
            wasmBuf.fill(Number.NaN);
            const wasmOut = wasmMotion.stepEnemyMotionBatch(bodies, DT_200HZ, parityArena);
            expect(Number.isFinite(wasmBuf[0])).toBe(true);

            for (let i = 0; i < bodies.length; i++) {
              const j = jsOut[i];
              const w = wasmOut[i];
              expect([w.x, w.y, w.z, w.vx, w.vy, w.vz].every(Number.isFinite)).toBe(true);
              expect(w.y).toBeGreaterThanOrEqual(0);
              const maxCoord = TF2.ARENA_HALF_SIZE - bodies[i].radius - 8;
              expect(Math.abs(w.x)).toBeLessThanOrEqual(maxCoord + 1e-3);
              expect(Math.abs(w.z)).toBeLessThanOrEqual(maxCoord + 1e-3);

              assertResultClose(w, j, 5e-3, 5e-3);
            }

            bodies = bodies.map((b, i) => toNextBody(b, wasmOut[i]));
          }
        }
      ),
      FC_OPTIONS
    );
  });

  test('fast-check independent multi-tick trajectories stay locked between JS and WASM', async () => {
    const { jsSimWasm, jsMotion, wasmSimWasm, wasmMotion } = await loadIsolatedBackends();

    const openCorridorArena: MapCollider[] = [
      { kind: 'box', minX: 260, maxX: 340, minY: 0, maxY: 160, minZ: -160, maxZ: 160 },
      { kind: 'box', minX: -340, maxX: -220, minY: 0, maxY: 14, minZ: -160, maxZ: 160 },
      { kind: 'box', minX: -120, maxX: 120, minY: 130, maxY: 170, minZ: 220, maxZ: 380 },
      {
        kind: 'ramp',
        minX: -120,
        maxX: 80,
        minZ: -380,
        maxZ: -200,
        baseY: 0,
        lowY: 0,
        highY: 48,
        uphillDir: '+x',
      },
    ];

    wasmSimWasm.syncWorldColliders(openCorridorArena);
    expect(jsSimWasm.isSimWasmActive()).toBe(false);
    expect(wasmSimWasm.isSimWasmActive()).toBe(true);
    const wasmBuf = wasmSimWasm.getEnemyStepBuffer()!;

    fc.assert(
      fc.property(
        fc.constantFrom(
          { x: -160, y: 0, z: -290, vx: 180, vy: 0, vz: 0 },
          { x: 180, y: 0, z: 0, vx: 200, vy: 0, vz: 20 },
          { x: -380, y: 0, z: 0, vx: 190, vy: 0, vz: 0 },
          { x: 0, y: 20, z: 290, vx: 30, vy: 260, vz: 0 },
          { x: 750, y: 40, z: 0, vx: 240, vy: 0, vz: -40 }
        ),
        fc.integer({ min: -25, max: 25 }),
        fc.integer({ min: -25, max: 25 }),
        fc.integer({ min: -20, max: 20 }),
        (base, dx, dz, dv) => {
          let jsBody = makeBody({
            x: base.x + dx,
            y: base.y,
            z: base.z + dz,
            vx: base.vx + dv,
            vy: base.vy,
            vz: base.vz,
            grounded: base.y === 0 && base.vy <= 0,
          });
          let wasmBody = { ...jsBody };

          for (let t = 0; t < 80; t++) {
            const [j] = jsMotion.stepEnemyMotionBatch([jsBody], DT_200HZ, openCorridorArena);
            wasmBuf.fill(Number.NaN);
            const [w] = wasmMotion.stepEnemyMotionBatch([wasmBody], DT_200HZ, openCorridorArena);
            expect(Number.isFinite(wasmBuf[0])).toBe(true);

            assertResultClose(w, j, 2e-2, 2e-2);

            jsBody = toNextBody(jsBody, j);
            wasmBody = toNextBody(wasmBody, w);
          }
        }
      ),
      FC_OPTIONS
    );
  });
});
