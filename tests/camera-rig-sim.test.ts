import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import {
  MAX_FRAME_DT,
  MAX_SIM_TICKS_PER_FRAME,
  MIN_FRAME_DT,
  SHAKE_FREQ_HZ,
  SHAKE_PITCH_AMP,
  SHAKE_ROLL_AMP,
  SHAKE_TRAUMA_THRESHOLD,
  SHAKE_YAW_AMP,
  SIM_FIXED_DT,
  SIM_TICK_RATE,
  advanceFixedStepAccumulator,
  computeHorizontalFovDeg,
  computeQualityPixelRatio,
  computeTraumaShakeOffsets,
  hash1D,
  interpolateEyePosition,
  smoothNoise1D,
} from '../src/engine/cameraRigSim';
import type { GraphicsQuality } from '../src/types';

const propertyOptions = { seed: 20261226, numRuns: 200 };
const REFRESH_RATES = [60, 75, 120, 144, 165, 240, 360] as const;

describe('cameraRigSim constants and validation', () => {
  it('exports exact simulation and trauma constants matching HeavyArenaGame', () => {
    expect(SIM_TICK_RATE).toBe(200);
    expect(SIM_FIXED_DT).toBe(1 / 200);
    expect(MAX_SIM_TICKS_PER_FRAME).toBe(10);
    expect(MIN_FRAME_DT).toBe(0.0005);
    expect(MAX_FRAME_DT).toBe(0.05);
    expect(SHAKE_PITCH_AMP).toBe(0.026);
    expect(SHAKE_YAW_AMP).toBe(0.018);
    expect(SHAKE_ROLL_AMP).toBe(0.03);
    expect(SHAKE_FREQ_HZ).toBe(24);
    expect(SHAKE_TRAUMA_THRESHOLD).toBe(0.001);
  });

  it('rejects non-finite inputs with RangeError across all helpers', () => {
    const nonFiniteValues = [NaN, Infinity, -Infinity];
    for (const bad of nonFiniteValues) {
      expect(() => hash1D(bad)).toThrow(RangeError);
      expect(() => smoothNoise1D(bad, 1)).toThrow(RangeError);
      expect(() => smoothNoise1D(0.5, bad)).toThrow(RangeError);
      expect(() => computeTraumaShakeOffsets(bad, 1, true)).toThrow(RangeError);
      expect(() => computeTraumaShakeOffsets(bad, 1, false)).toThrow(RangeError);
      expect(() => computeTraumaShakeOffsets(0.5, bad, true)).toThrow(RangeError);
      expect(() => advanceFixedStepAccumulator(bad, 1 / 60, true)).toThrow(RangeError);
      expect(() => advanceFixedStepAccumulator(0, bad, true)).toThrow(RangeError);
      expect(() =>
        interpolateEyePosition({ x: bad, y: 0, z: 0 }, { x: 1, y: 1, z: 1 }, 0.5)
      ).toThrow(RangeError);
      expect(() =>
        interpolateEyePosition({ x: 0, y: 0, z: 0 }, { x: 1, y: bad, z: 1 }, 0.5)
      ).toThrow(RangeError);
      expect(() =>
        interpolateEyePosition({ x: 0, y: 0, z: 0 }, { x: 1, y: 1, z: 1 }, bad)
      ).toThrow(RangeError);
      expect(() => computeQualityPixelRatio('balanced', bad)).toThrow(RangeError);
      expect(() => computeHorizontalFovDeg(bad, 16 / 9)).toThrow(RangeError);
      expect(() => computeHorizontalFovDeg(90, bad)).toThrow(RangeError);
    }
    expect(() => computeHorizontalFovDeg(90, 0)).toThrow(RangeError);
    expect(() => computeHorizontalFovDeg(90, -1.5)).toThrow(RangeError);
    expect(() => computeHorizontalFovDeg(0, 16 / 9)).toThrow(RangeError);
    expect(() => computeHorizontalFovDeg(180, 16 / 9)).toThrow(RangeError);
  });
});

describe('fixed-step 200 Hz accumulator', () => {
  it.each(REFRESH_RATES)(
    'conserves 200 Hz simulation ticks over 1s of steady %i Hz frames',
    (hz) => {
      let accumulator = 0;
      let totalTicks = 0;
      const frameDt = 1 / hz;

      for (let i = 0; i < hz; i++) {
        const step = advanceFixedStepAccumulator(accumulator, frameDt, true);
        expect(step.clampedDt).toBeCloseTo(frameDt, 12);
        expect(step.alpha).toBeGreaterThanOrEqual(0);
        expect(step.alpha).toBeLessThanOrEqual(1);
        expect(step.hitTickCap).toBe(false);
        expect(step.ticksToRun).toBeGreaterThanOrEqual(0);
        expect(step.ticksToRun).toBeLessThan(MAX_SIM_TICKS_PER_FRAME);
        totalTicks += step.ticksToRun;
        accumulator = step.nextAccumulatorSec;
      }

      expect(Math.abs(totalTicks - SIM_TICK_RATE)).toBeLessThanOrEqual(1);
      expect(totalTicks + accumulator / SIM_FIXED_DT).toBeCloseTo(SIM_TICK_RATE, 9);
    }
  );

  it('clamps stall and hitch frames cleanly at MAX_SIM_TICKS_PER_FRAME without runaway catch-up', () => {
    for (const stallDt of [0.05, 0.1, 0.25, 1.0, 10.0]) {
      const step = advanceFixedStepAccumulator(0, stallDt, true);
      expect(step.clampedDt).toBe(MAX_FRAME_DT);
      expect(step.ticksToRun).toBe(MAX_SIM_TICKS_PER_FRAME);
      expect(step.hitTickCap).toBe(true);
      expect(Number.isFinite(step.nextAccumulatorSec)).toBe(true);
      expect(step.nextAccumulatorSec).toBeGreaterThanOrEqual(0);
      expect(step.nextAccumulatorSec).toBeLessThan(SIM_FIXED_DT);
      expect(step.alpha).toBeGreaterThanOrEqual(0);
      expect(step.alpha).toBeLessThanOrEqual(1);

      const recovery = advanceFixedStepAccumulator(step.nextAccumulatorSec, 1 / 120, true);
      expect(recovery.hitTickCap).toBe(false);
      expect(recovery.ticksToRun).toBeLessThanOrEqual(2);
    }

    const overflow = advanceFixedStepAccumulator(0.004, 0.048, true);
    expect(overflow.ticksToRun).toBe(MAX_SIM_TICKS_PER_FRAME);
    expect(overflow.hitTickCap).toBe(true);
    expect(overflow.nextAccumulatorSec).toBeLessThan(SIM_FIXED_DT);
  });

  it('clamps tiny/negative frame deltas to MIN_FRAME_DT and resets accumulator when not playing', () => {
    const micro = advanceFixedStepAccumulator(0, -0.02, true);
    expect(micro.clampedDt).toBe(MIN_FRAME_DT);
    expect(micro.ticksToRun).toBe(0);
    expect(micro.nextAccumulatorSec).toBe(MIN_FRAME_DT);
    expect(micro.alpha).toBeCloseTo(MIN_FRAME_DT / SIM_FIXED_DT, 12);
    expect(micro.hitTickCap).toBe(false);

    const paused = advanceFixedStepAccumulator(0.0035, 1 / 60, false);
    expect(paused.clampedDt).toBeCloseTo(1 / 60, 12);
    expect(paused.ticksToRun).toBe(0);
    expect(paused.nextAccumulatorSec).toBe(0);
    expect(paused.alpha).toBe(1);
    expect(paused.hitTickCap).toBe(false);
  });
});

describe('smoothNoise1D and trauma² camera shake', () => {
  it('produces deterministic, bounded, locally continuous smooth noise', () => {
    for (let seed = -3; seed <= 5; seed++) {
      for (let i = -20; i <= 20; i++) {
        const h = hash1D(i);
        expect(h).toBeGreaterThanOrEqual(-1);
        expect(h).toBeLessThanOrEqual(1);
        expect(hash1D(i)).toBe(h);

        const knot = smoothNoise1D(i, seed);
        expect(knot).toBe(hash1D(i + seed * 1013));
      }

      const eps = 1e-4;
      for (let step = 0; step <= 200; step++) {
        const t = step * 0.073 - 5;
        const n0 = smoothNoise1D(t, seed);
        const n1 = smoothNoise1D(t + eps, seed);
        expect(n0).toBe(smoothNoise1D(t, seed));
        expect(n0).toBeGreaterThanOrEqual(-1);
        expect(n0).toBeLessThanOrEqual(1);
        expect(Math.abs(n1 - n0)).toBeLessThanOrEqual(3 * eps + 1e-9);
      }
    }
  });

  it('returns exact zeroes when disabled or at/below threshold and obeys quadratic ceilings', () => {
    expect(computeTraumaShakeOffsets(1, 3.25, false)).toEqual({ pitch: 0, yaw: 0, roll: 0 });
    expect(computeTraumaShakeOffsets(0, 3.25, true)).toEqual({ pitch: 0, yaw: 0, roll: 0 });
    expect(computeTraumaShakeOffsets(-0.5, 3.25, true)).toEqual({ pitch: 0, yaw: 0, roll: 0 });
    expect(computeTraumaShakeOffsets(SHAKE_TRAUMA_THRESHOLD, 3.25, true)).toEqual({
      pitch: 0,
      yaw: 0,
      roll: 0,
    });

    const atOne = computeTraumaShakeOffsets(1, 1.37, true);
    const aboveOne = computeTraumaShakeOffsets(2.5, 1.37, true);
    expect(aboveOne).toEqual(atOne);

    const quarter = computeTraumaShakeOffsets(0.25, 1.37, true);
    const half = computeTraumaShakeOffsets(0.5, 1.37, true);
    expect(half.pitch).toBeCloseTo(quarter.pitch * 4, 12);
    expect(half.yaw).toBeCloseTo(quarter.yaw * 4, 12);
    expect(half.roll).toBeCloseTo(quarter.roll * 4, 12);

    for (const trauma of [0.002, 0.14, 0.5, 0.85, 1.0]) {
      const sq = trauma * trauma;
      for (let sample = 0; sample < 50; sample++) {
        const offsets = computeTraumaShakeOffsets(trauma, sample * 0.113, true);
        expect(Math.abs(offsets.pitch)).toBeLessThanOrEqual(SHAKE_PITCH_AMP * sq);
        expect(Math.abs(offsets.yaw)).toBeLessThanOrEqual(SHAKE_YAW_AMP * sq);
        expect(Math.abs(offsets.roll)).toBeLessThanOrEqual(SHAKE_ROLL_AMP * sq);
      }
    }
  });
});

describe('quality DPR scaling and Source Hor+ FOV', () => {
  it('scales pixel ratio across fast/balanced/high qualities and DPR range 0.5..4', () => {
    const cases: Array<[number, number, number, number]> = [
      [-1, 1, 1, 1],
      [0, 1, 1, 1],
      [0.5, 1, 0.5, 0.5],
      [1, 1, 1, 1],
      [1.25, 1, 1.25, 1.25],
      [1.4, 1, 1.25, 1.4],
      [1.5, 1, 1.25, 1.5],
      [2, 1, 1.25, 1.5],
      [3, 1, 1.25, 1.5],
      [4, 1, 1.25, 1.5],
    ];
    for (const [dpr, fastExp, balancedExp, highExp] of cases) {
      expect(computeQualityPixelRatio('fast', dpr)).toBe(fastExp);
      expect(computeQualityPixelRatio('balanced', dpr)).toBe(balancedExp);
      expect(computeQualityPixelRatio('high', dpr)).toBe(highExp);
    }
  });

  it('derives exact Source Hor+ horizontal FOV across 4:3, 16:9, and ultrawide aspects', () => {
    expect(computeHorizontalFovDeg(90, 4 / 3)).toBeCloseTo(90, 10);
    expect(computeHorizontalFovDeg(90, 16 / 9)).toBeCloseTo(106.26020470831196, 6);
    expect(computeHorizontalFovDeg(75, 4 / 3)).toBeCloseTo(75, 10);
    expect(computeHorizontalFovDeg(90, 21 / 9)).toBeGreaterThan(
      computeHorizontalFovDeg(90, 16 / 9)
    );
  });
});

describe('fast-check invariants', () => {
  it('maintains bounded, finite accumulator outputs across randomized frame-time jitter sequences', () => {
    fc.assert(
      fc.property(
        fc.array(
          fc.oneof(
            fc.double({ min: -0.01, max: 0.04, noNaN: true, noDefaultInfinity: true }),
            fc.double({ min: 0.04, max: 2.0, noNaN: true, noDefaultInfinity: true })
          ),
          { minLength: 1, maxLength: 180 }
        ),
        (rawFrameDts) => {
          let accumulator = 0;
          let totalTicks = 0;
          let totalClampedDt = 0;
          let anyHitCap = false;

          for (const rawDt of rawFrameDts) {
            const step = advanceFixedStepAccumulator(accumulator, rawDt, true);
            if (
              !Number.isFinite(step.clampedDt) ||
              !Number.isFinite(step.nextAccumulatorSec) ||
              !Number.isFinite(step.alpha)
            ) {
              return false;
            }
            if (step.clampedDt < MIN_FRAME_DT || step.clampedDt > MAX_FRAME_DT) return false;
            if (!Number.isInteger(step.ticksToRun)) return false;
            if (step.ticksToRun < 0 || step.ticksToRun > MAX_SIM_TICKS_PER_FRAME) return false;
            if (step.alpha < 0 || step.alpha > 1) return false;
            if (step.nextAccumulatorSec < 0 || step.nextAccumulatorSec >= SIM_FIXED_DT) {
              return false;
            }
            totalTicks += step.ticksToRun;
            totalClampedDt += step.clampedDt;
            anyHitCap = anyHitCap || step.hitTickCap;
            accumulator = step.nextAccumulatorSec;
          }

          if (!anyHitCap) {
            const simulatedSec = totalTicks * SIM_FIXED_DT + accumulator;
            if (Math.abs(simulatedSec - totalClampedDt) > 1e-9) return false;
          }
          return true;
        }
      ),
      propertyOptions
    );
  });

  it('interpolates eye positions finitely and monotonically between prev and curr', () => {
    const coordArb = fc.double({ min: -1e5, max: 1e5, noNaN: true, noDefaultInfinity: true });
    const vecArb = fc.record({ x: coordArb, y: coordArb, z: coordArb });
    const alphaArb = fc.double({ min: -1, max: 2, noNaN: true, noDefaultInfinity: true });

    fc.assert(
      fc.property(vecArb, vecArb, alphaArb, alphaArb, (prev, curr, rawA, rawB) => {
        const a1 = Math.min(rawA, rawB);
        const a2 = Math.max(rawA, rawB);
        const p0 = interpolateEyePosition(prev, curr, -0.5);
        const p1 = interpolateEyePosition(prev, curr, a1);
        const p2 = interpolateEyePosition(prev, curr, a2);
        const pEnd = interpolateEyePosition(prev, curr, 1.5);

        if (p0.x !== prev.x || p0.y !== prev.y || p0.z !== prev.z) return false;
        if (pEnd.x !== curr.x || pEnd.y !== curr.y || pEnd.z !== curr.z) return false;

        for (const axis of ['x', 'y', 'z'] as const) {
          const v1 = p1[axis];
          const v2 = p2[axis];
          if (!Number.isFinite(v1) || !Number.isFinite(v2)) return false;
          const lo = Math.min(prev[axis], curr[axis]);
          const hi = Math.max(prev[axis], curr[axis]);
          if (v1 < lo || v1 > hi || v2 < lo || v2 > hi) return false;
          if (prev[axis] <= curr[axis] && v1 > v2) return false;
          if (prev[axis] >= curr[axis] && v1 < v2) return false;
        }
        return true;
      }),
      propertyOptions
    );
  });

  it('enforces noise continuity, shake ceilings, DPR caps, and Hor+ FOV monotonicity', () => {
    const qualityArb = fc.constantFrom<GraphicsQuality>('fast', 'balanced', 'high');
    fc.assert(
      fc.property(
        fc.double({ min: -1000, max: 1000, noNaN: true, noDefaultInfinity: true }),
        fc.integer({ min: -1000, max: 1000 }),
        fc.double({ min: 0, max: 0.05, noNaN: true, noDefaultInfinity: true }),
        (t, seed, delta) => {
          const n0 = smoothNoise1D(t, seed);
          const n1 = smoothNoise1D(t + delta, seed);
          return (
            Number.isFinite(n0) &&
            Number.isFinite(n1) &&
            n0 >= -1 &&
            n0 <= 1 &&
            n1 >= -1 &&
            n1 <= 1 &&
            Math.abs(n1 - n0) <= 3 * delta + 1e-9
          );
        }
      ),
      propertyOptions
    );

    fc.assert(
      fc.property(
        fc.double({ min: -0.5, max: 1.5, noNaN: true, noDefaultInfinity: true }),
        fc.double({ min: 0, max: 1e4, noNaN: true, noDefaultInfinity: true }),
        fc.boolean(),
        (trauma, elapsedSec, enabled) => {
          const clamped = Math.max(0, Math.min(1, trauma));
          const offsets = computeTraumaShakeOffsets(trauma, elapsedSec, enabled);
          if (!enabled || clamped <= SHAKE_TRAUMA_THRESHOLD) {
            return offsets.pitch === 0 && offsets.yaw === 0 && offsets.roll === 0;
          }
          const sq = clamped * clamped;
          return (
            Number.isFinite(offsets.pitch) &&
            Number.isFinite(offsets.yaw) &&
            Number.isFinite(offsets.roll) &&
            Math.abs(offsets.pitch) <= SHAKE_PITCH_AMP * sq &&
            Math.abs(offsets.yaw) <= SHAKE_YAW_AMP * sq &&
            Math.abs(offsets.roll) <= SHAKE_ROLL_AMP * sq
          );
        }
      ),
      propertyOptions
    );

    fc.assert(
      fc.property(
        qualityArb,
        fc.double({ min: -4, max: 8, noNaN: true, noDefaultInfinity: true }),
        (quality, dpr) => {
          const ratio = computeQualityPixelRatio(quality, dpr);
          if (!Number.isFinite(ratio) || ratio <= 0) return false;
          if (quality === 'fast') return ratio === 1;
          if (quality === 'balanced') return ratio <= 1.25;
          return ratio <= 1.5;
        }
      ),
      propertyOptions
    );

    fc.assert(
      fc.property(
        fc.double({ min: 30, max: 150, noNaN: true, noDefaultInfinity: true }),
        fc.double({ min: 0.5, max: 4.0, noNaN: true, noDefaultInfinity: true }),
        fc.double({ min: 0.01, max: 2.0, noNaN: true, noDefaultInfinity: true }),
        (fovDesired, aspect, aspectDelta) => {
          const at4x3 = computeHorizontalFovDeg(fovDesired, 4 / 3);
          const h1 = computeHorizontalFovDeg(fovDesired, aspect);
          const h2 = computeHorizontalFovDeg(fovDesired, aspect + aspectDelta);
          return (
            Math.abs(at4x3 - fovDesired) < 1e-9 &&
            h1 > 0 &&
            h1 < 180 &&
            h2 > h1 &&
            h2 < 180
          );
        }
      ),
      propertyOptions
    );
  });
});
