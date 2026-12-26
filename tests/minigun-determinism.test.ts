import * as fc from 'fast-check';
import { Vector3 } from 'three';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { TF2 } from '../src/constants/tf2';
import {
  MinigunController,
  sampleSpreadDirection,
  type MinigunSnapshot,
} from '../src/weapons/minigun';

const DT_200HZ = 1 / 200;
const FC_OPTIONS = { numRuns: 150, seed: 20261225 };

interface InputSegment {
  fireHeld: boolean;
  altFireHeld: boolean;
  ticks: number;
}

interface TickInput {
  fireHeld: boolean;
  altFireHeld: boolean;
}

interface VolleyRecord {
  tick: number;
  timeSec: number;
  spreadRatio: number;
  rampProgress: number;
}

function createMulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function createSequenceRng(values: readonly number[]): () => number {
  let index = 0;
  return () => {
    const value = values[index % values.length];
    index++;
    return value;
  };
}

function basisFromAngles(yaw: number, pitch: number): {
  forward: Vector3;
  right: Vector3;
  up: Vector3;
} {
  const cosPitch = Math.cos(pitch);
  const forward = new Vector3(
    -Math.sin(yaw) * cosPitch,
    Math.sin(pitch),
    -Math.cos(yaw) * cosPitch
  ).normalize();
  const worldUp = new Vector3(0, 1, 0);
  const right = new Vector3().crossVectors(forward, worldUp).normalize();
  const up = new Vector3().crossVectors(right, forward).normalize();
  return { forward, right, up };
}

function expandSegments(segments: readonly InputSegment[]): TickInput[] {
  const ticks: TickInput[] = [];
  for (const segment of segments) {
    for (let i = 0; i < segment.ticks; i++) {
      ticks.push({
        fireHeld: segment.fireHeld,
        altFireHeld: segment.altFireHeld,
      });
    }
  }
  return ticks;
}

function expectBitIdenticalSnapshot(actual: MinigunSnapshot, expected: MinigunSnapshot): void {
  expect(actual.state).toBe(expected.state);
  expect(Object.is(actual.spinProgress, expected.spinProgress)).toBe(true);
  expect(Object.is(actual.rampProgress, expected.rampProgress)).toBe(true);
  expect(Object.is(actual.barrelAngle, expected.barrelAngle)).toBe(true);
  expect(Object.is(actual.muzzleFlashAlpha, expected.muzzleFlashAlpha)).toBe(true);
  expect(Object.is(actual.fireTimer, expected.fireTimer)).toBe(true);
  expect(actual.revInitiatedFromLowSpin).toBe(expected.revInitiatedFromLowSpin);
}

function expectBitIdenticalVector(actual: Vector3, expected: Vector3): void {
  expect(Object.is(actual.x, expected.x)).toBe(true);
  expect(Object.is(actual.y, expected.y)).toBe(true);
  expect(Object.is(actual.z, expected.z)).toBe(true);
}

function expectWithinSpreadCone(
  direction: Vector3,
  forward: Vector3,
  spreadRatio: number
): void {
  expect(Number.isFinite(direction.x)).toBe(true);
  expect(Number.isFinite(direction.y)).toBe(true);
  expect(Number.isFinite(direction.z)).toBe(true);
  expect(Math.abs(direction.length() - 1)).toBeLessThan(1e-12);

  const cosHalfAngle = direction.dot(forward);
  const minCosHalfAngle = 1 / Math.sqrt(1 + spreadRatio * spreadRatio);
  expect(cosHalfAngle).toBeGreaterThanOrEqual(minCosHalfAngle - 1e-12);

  const parallel = forward.clone().multiplyScalar(cosHalfAngle);
  const perp = direction.clone().sub(parallel).length();
  expect(perp / cosHalfAngle).toBeLessThanOrEqual(spreadRatio + 1e-12);
}

function expectBitIdenticalVolleys(
  actual: readonly VolleyRecord[],
  expected: readonly VolleyRecord[]
): void {
  expect(actual.length).toBe(expected.length);
  for (let i = 0; i < expected.length; i++) {
    expect(actual[i].tick).toBe(expected[i].tick);
    expect(Object.is(actual[i].timeSec, expected[i].timeSec)).toBe(true);
    expect(Object.is(actual[i].spreadRatio, expected[i].spreadRatio)).toBe(true);
    expect(Object.is(actual[i].rampProgress, expected[i].rampProgress)).toBe(true);
  }
}

function makeDirtyController(): MinigunController {
  const dirty = new MinigunController();
  for (let i = 0; i < 235; i++) {
    dirty.update(DT_200HZ, true, false);
  }
  return dirty;
}

const inputSegmentsArb = fc.array(
  fc.record({
    fireHeld: fc.boolean(),
    altFireHeld: fc.boolean(),
    ticks: fc.integer({ min: 1, max: 45 }),
  }),
  { minLength: 4, maxLength: 16 }
);

afterEach(() => {
  vi.restoreAllMocks();
});

describe('sampleSpreadDirection determinism and bounds', () => {
  it('produces bit-identical normalized unit vectors within the cone for a deterministic RNG', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 0xffffffff }),
        fc.integer({ min: -314, max: 314 }),
        fc.integer({ min: -140, max: 140 }),
        fc.integer({ min: 0, max: 200 }),
        fc.integer({ min: 1, max: 16 }),
        (seed, yawHundredths, pitchHundredths, spreadThousandths, shots) => {
          const { forward, right, up } = basisFromAngles(
            yawHundredths / 100,
            pitchHundredths / 100
          );
          const spreadRatio =
            spreadThousandths === 0 ? 0 : TF2.MINIGUN_SPREAD_RATIO + spreadThousandths / 1000;
          const rngA = createMulberry32(seed);
          const rngB = createMulberry32(seed);
          const reusedOut = new Vector3();

          for (let i = 0; i < shots; i++) {
            const allocated = sampleSpreadDirection(
              forward,
              right,
              up,
              spreadRatio,
              undefined,
              rngA
            );
            const returned = sampleSpreadDirection(
              forward,
              right,
              up,
              spreadRatio,
              reusedOut,
              rngB
            );

            expect(returned).toBe(reusedOut);
            expectBitIdenticalVector(allocated, returned);
            expectWithinSpreadCone(allocated, forward, spreadRatio);
          }
        }
      ),
      FC_OPTIONS
    );
  });

  it('handles boundary, out-of-range, and non-finite RNG samples safely', () => {
    const { forward, right, up } = basisFromAngles(0.7, -0.35);
    const spreadRatio = TF2.MINIGUN_SPREAD_RATIO * TF2.MINIGUN_INITIAL_SPREAD_MULT;

    const zeroSample = sampleSpreadDirection(
      forward,
      right,
      up,
      spreadRatio,
      undefined,
      createSequenceRng([0, 0])
    );
    expectBitIdenticalVector(zeroSample, forward);
    expectWithinSpreadCone(zeroSample, forward, spreadRatio);

    const highBoundary = sampleSpreadDirection(
      forward,
      right,
      up,
      spreadRatio,
      undefined,
      createSequenceRng([0.999999999999, 0.999999999999])
    );
    const expectedR = Math.sqrt(0.999999999999) * spreadRatio;
    const expectedTheta = 0.999999999999 * Math.PI * 2;
    const expectedHigh = forward
      .clone()
      .addScaledVector(right, Math.cos(expectedTheta) * expectedR)
      .addScaledVector(up, Math.sin(expectedTheta) * expectedR)
      .normalize();
    expectBitIdenticalVector(highBoundary, expectedHigh);
    expectWithinSpreadCone(highBoundary, forward, spreadRatio);

    const invalidSamples = [
      -0,
      -0.25,
      -1e6,
      1,
      1.5,
      1e6,
      Number.NaN,
      Number.POSITIVE_INFINITY,
      Number.NEGATIVE_INFINITY,
    ];

    for (const rSample of invalidSamples) {
      for (const thetaSample of invalidSamples) {
        const dir = sampleSpreadDirection(
          forward,
          right,
          up,
          spreadRatio,
          undefined,
          createSequenceRng([rSample, thetaSample])
        );
        expectWithinSpreadCone(dir, forward, spreadRatio);
      }
    }

    const fallbackCases = [
      -0.5,
      -100,
      Number.NaN,
      Number.POSITIVE_INFINITY,
      Number.NEGATIVE_INFINITY,
    ];
    for (const badSample of fallbackCases) {
      const dir = sampleSpreadDirection(
        forward,
        right,
        up,
        spreadRatio,
        undefined,
        createSequenceRng([badSample, badSample])
      );
      expectBitIdenticalVector(dir, zeroSample);
    }

    const overflowDir = sampleSpreadDirection(
      forward,
      right,
      up,
      spreadRatio,
      undefined,
      createSequenceRng([1, 0.25])
    );
    const largerOverflowDir = sampleSpreadDirection(
      forward,
      right,
      up,
      spreadRatio,
      undefined,
      createSequenceRng([42, 0.25])
    );
    expectBitIdenticalVector(overflowDir, largerOverflowDir);
    expectWithinSpreadCone(overflowDir, forward, spreadRatio);
  });

  it('preserves default Math.random compatibility when nextRandom is omitted', () => {
    const { forward, right, up } = basisFromAngles(-0.4, 0.2);
    const spreadRatio = TF2.MINIGUN_SPREAD_RATIO;
    const spy = vi
      .spyOn(Math, 'random')
      .mockReturnValueOnce(0.25)
      .mockReturnValueOnce(0.5)
      .mockReturnValueOnce(0.25)
      .mockReturnValueOnce(0.5);

    const out = new Vector3();
    const withOut = sampleSpreadDirection(forward, right, up, spreadRatio, out);
    const withoutOut = sampleSpreadDirection(forward, right, up, spreadRatio);
    const explicit = sampleSpreadDirection(
      forward,
      right,
      up,
      spreadRatio,
      undefined,
      createSequenceRng([0.25, 0.5])
    );

    expect(spy).toHaveBeenCalledTimes(4);
    expect(withOut).toBe(out);
    expectBitIdenticalVector(withOut, explicit);
    expectBitIdenticalVector(withoutOut, explicit);
    expectWithinSpreadCone(withOut, forward, spreadRatio);
  });
});

describe('MinigunController 200 Hz determinism and snapshot resume', () => {
  it('keeps twin controllers bit-identical across 200 Hz input streams and spread samples', () => {
    fc.assert(
      fc.property(
        inputSegmentsArb,
        fc.integer({ min: 0, max: 0xffffffff }),
        (segments, seed) => {
          const inputs = expandSegments(segments);
          const gunA = new MinigunController();
          const gunB = new MinigunController();
          const rngA = createMulberry32(seed);
          const rngB = createMulberry32(seed);
          const { forward, right, up } = basisFromAngles(0.5, -0.1);

          const volleysA: VolleyRecord[] = [];
          const volleysB: VolleyRecord[] = [];
          const bulletsA: Vector3[] = [];
          const bulletsB: Vector3[] = [];

          for (let tick = 0; tick < inputs.length; tick++) {
            const { fireHeld, altFireHeld } = inputs[tick];
            const didFireA = gunA.update(DT_200HZ, fireHeld, altFireHeld, (spreadRatio, ramp) => {
              volleysA.push({ tick, timeSec: tick * DT_200HZ, spreadRatio, rampProgress: ramp });
              for (let b = 0; b < TF2.MINIGUN_BULLETS_PER_SHOT; b++) {
                bulletsA.push(sampleSpreadDirection(forward, right, up, spreadRatio, undefined, rngA));
              }
            });
            const didFireB = gunB.update(DT_200HZ, fireHeld, altFireHeld, (spreadRatio, ramp) => {
              volleysB.push({ tick, timeSec: tick * DT_200HZ, spreadRatio, rampProgress: ramp });
              for (let b = 0; b < TF2.MINIGUN_BULLETS_PER_SHOT; b++) {
                bulletsB.push(sampleSpreadDirection(forward, right, up, spreadRatio, undefined, rngB));
              }
            });

            expect(didFireA).toBe(didFireB);
            expect(gunA.isRevved()).toBe(gunB.isRevved());
            expect(gunA.canStartJumpRev()).toBe(gunB.canStartJumpRev());
            expect(Object.is(gunA.getCurrentSpreadRatio(), gunB.getCurrentSpreadRatio())).toBe(true);
            expectBitIdenticalSnapshot(gunA.captureSnapshot(), gunB.captureSnapshot());
          }

          expectBitIdenticalVolleys(volleysA, volleysB);
          expect(bulletsA.length).toBe(bulletsB.length);
          for (let i = 0; i < bulletsA.length; i++) {
            expectBitIdenticalVector(bulletsA[i], bulletsB[i]);
          }
        }
      ),
      FC_OPTIONS
    );
  });

  it('reproduces exact subsequent simulation from every minigun state boundary', () => {
    const scenarios: Array<{
      name: string;
      prefix: TickInput[];
      suffix: TickInput[];
      assertBoundary: (gun: MinigunController, snapshot: MinigunSnapshot) => void;
    }> = [
      {
        name: 'idle',
        prefix: expandSegments([
          { fireHeld: false, altFireHeld: true, ticks: 20 },
          { fireHeld: false, altFireHeld: false, ticks: 40 },
        ]),
        suffix: expandSegments([
          { fireHeld: true, altFireHeld: false, ticks: 240 },
          { fireHeld: false, altFireHeld: false, ticks: 60 },
        ]),
        assertBoundary: (gun, snapshot) => {
          expect(snapshot.state).toBe('idle');
          expect(snapshot.spinProgress).toBe(0);
          expect(gun.canStartJumpRev()).toBe(true);
        },
      },
      {
        name: 'spinning_up with jump-rev grace active',
        prefix: expandSegments([{ fireHeld: false, altFireHeld: true, ticks: 8 }]),
        suffix: expandSegments([
          { fireHeld: false, altFireHeld: true, ticks: 20 },
          { fireHeld: true, altFireHeld: false, ticks: 200 },
        ]),
        assertBoundary: (gun, snapshot) => {
          expect(snapshot.state).toBe('spinning_up');
          expect(snapshot.revInitiatedFromLowSpin).toBe(true);
          expect(gun.canStartJumpRev()).toBe(true);
        },
      },
      {
        name: 'spinning_up re-revved above low-spin threshold without jump-rev grace',
        prefix: expandSegments([
          { fireHeld: false, altFireHeld: true, ticks: 60 },
          { fireHeld: false, altFireHeld: false, ticks: 15 },
          { fireHeld: false, altFireHeld: true, ticks: 5 },
        ]),
        suffix: expandSegments([
          { fireHeld: true, altFireHeld: false, ticks: 200 },
          { fireHeld: false, altFireHeld: false, ticks: 30 },
        ]),
        assertBoundary: (gun, snapshot) => {
          expect(snapshot.state).toBe('spinning_up');
          expect(snapshot.revInitiatedFromLowSpin).toBe(false);
          expect(gun.canStartJumpRev()).toBe(false);
        },
      },
      {
        name: 'spun_up with partial ramp',
        prefix: expandSegments([{ fireHeld: false, altFireHeld: true, ticks: 210 }]),
        suffix: expandSegments([
          { fireHeld: true, altFireHeld: false, ticks: 120 },
          { fireHeld: false, altFireHeld: true, ticks: 40 },
        ]),
        assertBoundary: (gun, snapshot) => {
          expect(snapshot.state).toBe('spun_up');
          expect(snapshot.spinProgress).toBe(1);
          expect(snapshot.rampProgress).toBeGreaterThan(0);
          expect(snapshot.rampProgress).toBeLessThan(1);
          expect(gun.canStartJumpRev()).toBe(false);
        },
      },
      {
        name: 'mid-volley firing with active fireTimer and decaying muzzleFlashAlpha',
        prefix: expandSegments([{ fireHeld: true, altFireHeld: false, ticks: 183 }]),
        suffix: expandSegments([
          { fireHeld: true, altFireHeld: false, ticks: 140 },
          { fireHeld: false, altFireHeld: false, ticks: 50 },
        ]),
        assertBoundary: (_gun, snapshot) => {
          expect(snapshot.state).toBe('firing');
          expect(snapshot.fireTimer).toBeGreaterThan(0);
          expect(snapshot.fireTimer).toBeLessThan(TF2.MINIGUN_FIRE_INTERVAL);
          expect(snapshot.muzzleFlashAlpha).toBeGreaterThan(0);
          expect(snapshot.muzzleFlashAlpha).toBeLessThan(1);
        },
      },
      {
        name: 'spinning_down then re-revving from below low-spin threshold',
        prefix: expandSegments([
          { fireHeld: true, altFireHeld: false, ticks: 210 },
          { fireHeld: false, altFireHeld: false, ticks: 165 },
        ]),
        suffix: expandSegments([
          { fireHeld: false, altFireHeld: true, ticks: 25 },
          { fireHeld: true, altFireHeld: false, ticks: 210 },
        ]),
        assertBoundary: (gun, snapshot) => {
          expect(snapshot.state).toBe('spinning_down');
          expect(snapshot.spinProgress).toBeGreaterThan(0);
          expect(snapshot.spinProgress).toBeLessThan(0.09);
          expect(gun.canStartJumpRev()).toBe(true);
        },
      },
    ];

    for (const scenario of scenarios) {
      const reference = new MinigunController();
      for (const input of scenario.prefix) {
        reference.update(DT_200HZ, input.fireHeld, input.altFireHeld);
      }

      const boundarySnapshot = reference.captureSnapshot();
      scenario.assertBoundary(reference, boundarySnapshot);

      const resumedFresh = new MinigunController();
      resumedFresh.restoreSnapshot(boundarySnapshot);

      const resumedDirty = makeDirtyController();
      resumedDirty.restoreSnapshot(JSON.parse(JSON.stringify(boundarySnapshot)) as MinigunSnapshot);

      const refVolleys: VolleyRecord[] = [];
      const freshVolleys: VolleyRecord[] = [];
      const dirtyVolleys: VolleyRecord[] = [];

      for (let tick = 0; tick < scenario.suffix.length; tick++) {
        const { fireHeld, altFireHeld } = scenario.suffix[tick];
        const refDidFire = reference.update(DT_200HZ, fireHeld, altFireHeld, (spread, ramp) => {
          refVolleys.push({ tick, timeSec: tick * DT_200HZ, spreadRatio: spread, rampProgress: ramp });
        });
        const freshDidFire = resumedFresh.update(
          DT_200HZ,
          fireHeld,
          altFireHeld,
          (spread, ramp) => {
            freshVolleys.push({
              tick,
              timeSec: tick * DT_200HZ,
              spreadRatio: spread,
              rampProgress: ramp,
            });
          }
        );
        const dirtyDidFire = resumedDirty.update(
          DT_200HZ,
          fireHeld,
          altFireHeld,
          (spread, ramp) => {
            dirtyVolleys.push({
              tick,
              timeSec: tick * DT_200HZ,
              spreadRatio: spread,
              rampProgress: ramp,
            });
          }
        );

        expect(freshDidFire, scenario.name).toBe(refDidFire);
        expect(dirtyDidFire, scenario.name).toBe(refDidFire);
        expect(resumedFresh.canStartJumpRev(), scenario.name).toBe(reference.canStartJumpRev());
        expect(resumedDirty.canStartJumpRev(), scenario.name).toBe(reference.canStartJumpRev());
        expect(resumedFresh.isRevved(), scenario.name).toBe(reference.isRevved());
        expect(resumedDirty.isRevved(), scenario.name).toBe(reference.isRevved());
        expectBitIdenticalSnapshot(resumedFresh.captureSnapshot(), reference.captureSnapshot());
        expectBitIdenticalSnapshot(resumedDirty.captureSnapshot(), reference.captureSnapshot());
      }

      expectBitIdenticalVolleys(freshVolleys, refVolleys);
      expectBitIdenticalVolleys(dirtyVolleys, refVolleys);
    }
  });

  it('reproduces bit-identical state and volleys across arbitrary fast-check 200 Hz checkpoints', () => {
    fc.assert(
      fc.property(
        inputSegmentsArb,
        fc.array(fc.integer({ min: 0, max: 1000 }), { minLength: 1, maxLength: 5 }),
        (segments, rawCheckpoints) => {
          const inputs = expandSegments(segments);
          const checkpoints = new Set<number>(
            rawCheckpoints.map((value) => value % (inputs.length + 1))
          );

          const reference = new MinigunController();
          let resumed = makeDirtyController();
          resumed.restoreSnapshot(reference.captureSnapshot());

          const refVolleys: VolleyRecord[] = [];
          const resumedVolleys: VolleyRecord[] = [];

          for (let tick = 0; tick < inputs.length; tick++) {
            if (checkpoints.has(tick)) {
              const snapshot = resumed.captureSnapshot();
              const clone = JSON.parse(JSON.stringify(snapshot)) as MinigunSnapshot;
              resumed = makeDirtyController();
              resumed.restoreSnapshot(clone);
              expectBitIdenticalSnapshot(resumed.captureSnapshot(), reference.captureSnapshot());
              expect(resumed.canStartJumpRev()).toBe(reference.canStartJumpRev());
            }

            const { fireHeld, altFireHeld } = inputs[tick];
            const refDidFire = reference.update(DT_200HZ, fireHeld, altFireHeld, (spread, ramp) => {
              refVolleys.push({
                tick,
                timeSec: tick * DT_200HZ,
                spreadRatio: spread,
                rampProgress: ramp,
              });
            });
            const resumedDidFire = resumed.update(
              DT_200HZ,
              fireHeld,
              altFireHeld,
              (spread, ramp) => {
                resumedVolleys.push({
                  tick,
                  timeSec: tick * DT_200HZ,
                  spreadRatio: spread,
                  rampProgress: ramp,
                });
              }
            );

            expect(resumedDidFire).toBe(refDidFire);
            expect(resumed.isRevved()).toBe(reference.isRevved());
            expect(resumed.canStartJumpRev()).toBe(reference.canStartJumpRev());
            expect(Object.is(resumed.getCurrentSpreadRatio(), reference.getCurrentSpreadRatio())).toBe(
              true
            );
            expectBitIdenticalSnapshot(resumed.captureSnapshot(), reference.captureSnapshot());
          }

          expectBitIdenticalVolleys(resumedVolleys, refVolleys);
        }
      ),
      FC_OPTIONS
    );
  });
});

describe('MinigunSnapshot isolation and validation', () => {
  it('returns detached snapshots whose mutation does not affect the controller', () => {
    const gun = new MinigunController();
    const twin = new MinigunController();
    for (let i = 0; i < 190; i++) {
      gun.update(DT_200HZ, true, false);
      twin.update(DT_200HZ, true, false);
    }

    const captured = gun.captureSnapshot();
    const originalCopy: MinigunSnapshot = { ...captured };

    captured.state = 'idle';
    captured.spinProgress = 0;
    captured.rampProgress = 0;
    captured.barrelAngle = 123;
    captured.muzzleFlashAlpha = 0;
    captured.fireTimer = 99;
    captured.revInitiatedFromLowSpin = true;

    expectBitIdenticalSnapshot(gun.captureSnapshot(), originalCopy);

    const restored = new MinigunController();
    const inputSnap: MinigunSnapshot = { ...originalCopy };
    restored.restoreSnapshot(inputSnap);
    inputSnap.state = 'spinning_down';
    inputSnap.spinProgress = 0.25;
    inputSnap.fireTimer = 5;

    expectBitIdenticalSnapshot(restored.captureSnapshot(), originalCopy);

    for (let i = 0; i < 50; i++) {
      gun.update(DT_200HZ, true, false);
      twin.update(DT_200HZ, true, false);
      restored.update(DT_200HZ, true, false);
      expectBitIdenticalSnapshot(gun.captureSnapshot(), twin.captureSnapshot());
      expectBitIdenticalSnapshot(restored.captureSnapshot(), twin.captureSnapshot());
    }
  });

  it('throws RangeError on invalid snapshots without mutating live controller state', () => {
    const gun = new MinigunController();
    const reference = new MinigunController();
    for (let i = 0; i < 185; i++) {
      gun.update(DT_200HZ, true, false);
      reference.update(DT_200HZ, true, false);
    }
    const before = gun.captureSnapshot();

    const validBase: MinigunSnapshot = {
      state: 'spinning_up',
      spinProgress: 0.4,
      rampProgress: 0.2,
      barrelAngle: 1.5,
      muzzleFlashAlpha: 0.5,
      fireTimer: 0.05,
      revInitiatedFromLowSpin: true,
    };

    const invalidSnapshots: unknown[] = [
      null,
      undefined,
      42,
      'idle',
      [],
      { ...validBase, state: 'revving' },
      { ...validBase, state: '' },
      { ...validBase, state: 1 },
      { ...validBase, state: undefined },
      { ...validBase, spinProgress: -0.001 },
      { ...validBase, spinProgress: 1.001 },
      { ...validBase, spinProgress: Number.NaN },
      { ...validBase, spinProgress: Number.POSITIVE_INFINITY },
      { ...validBase, spinProgress: Number.NEGATIVE_INFINITY },
      { ...validBase, spinProgress: '0.5' },
      { ...validBase, rampProgress: -0.01 },
      { ...validBase, rampProgress: 1.01 },
      { ...validBase, rampProgress: Number.NaN },
      { ...validBase, rampProgress: Number.POSITIVE_INFINITY },
      { ...validBase, rampProgress: null },
      { ...validBase, barrelAngle: Number.NaN },
      { ...validBase, barrelAngle: Number.POSITIVE_INFINITY },
      { ...validBase, barrelAngle: Number.NEGATIVE_INFINITY },
      { ...validBase, barrelAngle: '1.5' },
      { ...validBase, muzzleFlashAlpha: -0.0001 },
      { ...validBase, muzzleFlashAlpha: 1.0001 },
      { ...validBase, muzzleFlashAlpha: Number.NaN },
      { ...validBase, muzzleFlashAlpha: Number.POSITIVE_INFINITY },
      { ...validBase, fireTimer: -0.0001 },
      { ...validBase, fireTimer: Number.NaN },
      { ...validBase, fireTimer: Number.POSITIVE_INFINITY },
      { ...validBase, fireTimer: Number.NEGATIVE_INFINITY },
      { ...validBase, fireTimer: '0' },
      { ...validBase, revInitiatedFromLowSpin: 0 },
      { ...validBase, revInitiatedFromLowSpin: 1 },
      { ...validBase, revInitiatedFromLowSpin: 'true' },
      { ...validBase, revInitiatedFromLowSpin: null },
      { ...validBase, revInitiatedFromLowSpin: undefined },
    ];

    for (const invalid of invalidSnapshots) {
      expect(() => gun.restoreSnapshot(invalid as MinigunSnapshot)).toThrow(RangeError);
      expectBitIdenticalSnapshot(gun.captureSnapshot(), before);
    }

    for (let i = 0; i < 40; i++) {
      const gunFired = gun.update(DT_200HZ, true, false);
      const refFired = reference.update(DT_200HZ, true, false);
      expect(gunFired).toBe(refFired);
      expectBitIdenticalSnapshot(gun.captureSnapshot(), reference.captureSnapshot());
    }
  });

  it('accepts valid boundary snapshot values across all MinigunState variants', () => {
    const gun = new MinigunController();
    const boundarySnapshots: MinigunSnapshot[] = [
      {
        state: 'idle',
        spinProgress: 0,
        rampProgress: 0,
        barrelAngle: 0,
        muzzleFlashAlpha: 0,
        fireTimer: 0,
        revInitiatedFromLowSpin: false,
      },
      {
        state: 'spinning_up',
        spinProgress: 0.09,
        rampProgress: 0,
        barrelAngle: -12.5,
        muzzleFlashAlpha: 0,
        fireTimer: 0,
        revInitiatedFromLowSpin: true,
      },
      {
        state: 'spun_up',
        spinProgress: 1,
        rampProgress: 1,
        barrelAngle: 100.25,
        muzzleFlashAlpha: 0,
        fireTimer: 0,
        revInitiatedFromLowSpin: false,
      },
      {
        state: 'firing',
        spinProgress: 1,
        rampProgress: 0.5,
        barrelAngle: Math.PI,
        muzzleFlashAlpha: 1,
        fireTimer: TF2.MINIGUN_FIRE_INTERVAL,
        revInitiatedFromLowSpin: false,
      },
      {
        state: 'spinning_down',
        spinProgress: 0.5,
        rampProgress: 0.25,
        barrelAngle: 2,
        muzzleFlashAlpha: 0.25,
        fireTimer: 0.02,
        revInitiatedFromLowSpin: false,
      },
    ];

    for (const snap of boundarySnapshots) {
      gun.restoreSnapshot(snap);
      expectBitIdenticalSnapshot(gun.captureSnapshot(), snap);
    }
  });
});
