import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_FRAME_PACING_GATE_THRESHOLDS,
  DEFAULT_FRAME_PACING_WINDOW_SIZE,
  evaluateFramePacingVerdict,
  FramePacingTracker,
  MAX_FRAME_PACING_WINDOW_SIZE,
  MIN_FRAME_PACING_WINDOW_SIZE,
  type FramePacingConfig,
  type FramePacingSample,
} from '../src/engine/framePacingStats';
import {
  effectiveRefreshCapHz,
  SELECTABLE_REFRESH_RATES,
  type RefreshRateSetting,
} from '../src/engine/refreshRate';

const propertyOptions = { seed: 941203, numRuns: 200 };

describe('FramePacingTracker monitor refresh-rate cap compliance', () => {
  const displays = [60, 144, 240, 360] as const;
  const settings: readonly RefreshRateSetting[] = ['auto', 60, 120, 144, 165, 240, 360];

  it('tracks monitor-derived target caps without leaking a hardcoded 60 FPS cap', () => {
    for (const detectedHz of displays) {
      for (const setting of settings) {
        const tracker = new FramePacingTracker(10);
        const expectedCapHz = effectiveRefreshCapHz(setting, detectedHz);
        const targetFrameMs = 1000 / expectedCapHz;

        for (let i = 0; i < 10; i++) {
          expect(tracker.recordFrame({ frameMs: targetFrameMs, simTicks: 1 })).toBe(true);
        }

        const report = tracker.summarize(setting, detectedHz);
        expect(report.targetCapHz).toBe(expectedCapHz);
        expect(report.targetFrameMs).toBeCloseTo(targetFrameMs, 10);
        expect(report.avgFps).toBeCloseTo(expectedCapHz, 10);
        expect(report.onePercentLowFps).toBeCloseTo(expectedCapHz, 10);
        expect(report.missedVsyncCount).toBe(0);
        expect(report.hitchCount).toBe(0);

        if (setting === 'auto' && detectedHz > 60) {
          expect(report.targetCapHz).toBe(detectedHz);
          expect(report.targetCapHz).toBeGreaterThan(60);
        }
        if (typeof setting === 'number' && setting > 60 && detectedHz > 60) {
          expect(report.targetCapHz).toBe(Math.min(setting, detectedHz));
          expect(report.targetCapHz).toBeGreaterThan(60);
        }
      }
    }
  });

  it('clamps extreme finite detected refresh rates to [24, 540] and falls back to 60 on non-finite', () => {
    const tracker = new FramePacingTracker(4);
    tracker.recordFrame({ frameMs: 5, simTicks: 1 });

    expect(tracker.summarize('auto', 10).targetCapHz).toBe(24);
    expect(tracker.summarize('auto', 0).targetCapHz).toBe(24);
    expect(tracker.summarize('auto', -120).targetCapHz).toBe(24);
    expect(tracker.summarize('auto', 1000).targetCapHz).toBe(540);
    expect(tracker.summarize(360, 1000).targetCapHz).toBe(360);
    expect(tracker.summarize('auto', Number.NaN).targetCapHz).toBe(60);
    expect(tracker.summarize('auto', Number.POSITIVE_INFINITY).targetCapHz).toBe(60);
    expect(tracker.summarize('auto', Number.NEGATIVE_INFINITY).targetCapHz).toBe(60);
    expect(tracker.summarize(240, Number.NaN).targetCapHz).toBe(60);
  });

  it('supports FramePacingConfig construction defaults with per-call summarize overrides', () => {
    const config: FramePacingConfig = {
      setting: 'auto',
      detectedHz: 240,
      windowSize: 8,
      hitchMultiplier: 3.0,
      missToleranceRatio: 0.25,
    };
    const tracker = new FramePacingTracker(config);
    expect(tracker.getWindowSize()).toBe(8);

    const frameMs = 1000 / 240;
    for (let i = 0; i < 6; i++) tracker.recordFrame({ frameMs, simTicks: 1 });
    tracker.recordFrame({ frameMs: frameMs * 2.5, simTicks: 2 });
    tracker.recordFrame({ frameMs: frameMs * 3.5, simTicks: 3 });

    const defaultSummary = tracker.summarize();
    expect(defaultSummary.targetCapHz).toBe(240);
    expect(defaultSummary.missedVsyncCount).toBe(2);
    expect(defaultSummary.hitchCount).toBe(1);

    const boundarySummary = tracker.summarize(144, 240, {
      missToleranceRatio: 0.1,
      hitchMultiplier: 1.5,
    });
    expect(boundarySummary.targetCapHz).toBe(144);
    expect(boundarySummary.missedVsyncCount).toBe(2);
    expect(boundarySummary.hitchCount).toBe(1);

    const overrideSummary = tracker.summarize(144, 240, {
      missToleranceRatio: 0.1,
      hitchMultiplier: 1.4,
    });
    expect(overrideSummary.targetCapHz).toBe(144);
    expect(overrideSummary.missedVsyncCount).toBe(2);
    expect(overrideSummary.hitchCount).toBe(2);
  });
});

describe('FramePacingTracker exact statistics and ring-buffer wraparound', () => {
  it('computes exact percentiles, averages, 1% lows, missed vsyncs, hitches, and sim clamps', () => {
    const tracker = new FramePacingTracker(200);
    const targetHz = 100;
    const targetFrameMs = 10;

    for (let i = 1; i <= 200; i++) {
      const frameMs = i <= 190 ? 10 : i <= 198 ? 12 : i === 199 ? 25 : 45;
      const simTicks = i <= 190 ? 2 : i <= 198 ? 3 : 10;
      const clampedAccumulator = i > 198;
      expect(tracker.recordFrame({ frameMs, simTicks, clampedAccumulator })).toBe(true);
    }

    const report = tracker.summarize('auto', targetHz);
    const totalFrameMs = 190 * 10 + 8 * 12 + 25 + 45;
    const expectedAvgMs = totalFrameMs / 200;
    const expectedAvgSimTicks = (190 * 2 + 8 * 3 + 2 * 10) / 200;

    expect(report.sampleCount).toBe(200);
    expect(report.targetCapHz).toBe(100);
    expect(report.targetFrameMs).toBe(targetFrameMs);
    expect(report.p50Ms).toBe(10);
    expect(report.p95Ms).toBe(10);
    expect(report.p99Ms).toBe(12);
    expect(report.maxMs).toBe(45);
    expect(report.avgMs).toBeCloseTo(expectedAvgMs, 10);
    expect(report.avgFps).toBeCloseTo(1000 / expectedAvgMs, 10);
    expect(report.onePercentLowFps).toBeCloseTo(1000 / ((25 + 45) / 2), 10);
    expect(report.missedVsyncCount).toBe(10);
    expect(report.missedVsyncRatio).toBeCloseTo(10 / 200, 10);
    expect(report.hitchCount).toBe(2);
    expect(report.simClampCount).toBe(2);
    expect(report.avgSimTicksPerFrame).toBeCloseTo(expectedAvgSimTicks, 10);
  });

  it('computes exact nearest-rank percentiles on an unsorted 1..100 distribution', () => {
    const tracker = new FramePacingTracker(100);
    for (let i = 0; i < 100; i++) {
      const shuffledValue = ((i * 37) % 100) + 1;
      tracker.recordFrame({ frameMs: shuffledValue, simTicks: 1 });
    }

    const report = tracker.summarize('auto', 100);
    expect(report.sampleCount).toBe(100);
    expect(report.p50Ms).toBe(50);
    expect(report.p95Ms).toBe(95);
    expect(report.p99Ms).toBe(99);
    expect(report.maxMs).toBe(100);
    expect(report.avgMs).toBeCloseTo(50.5, 10);
    expect(report.avgFps).toBeCloseTo(1000 / 50.5, 10);
    expect(report.onePercentLowFps).toBeCloseTo(1000 / 100, 10);
  });

  it('evicts stale hitches, missed vsyncs, and sim clamps accurately after ring-buffer wraparound', () => {
    const tracker = new FramePacingTracker(5);

    tracker.recordFrame({ frameMs: 50, simTicks: 10, clampedAccumulator: true });
    tracker.recordFrame({ frameMs: 40, simTicks: 8, clampedAccumulator: true });
    tracker.recordFrame({ frameMs: 6.9, simTicks: 1, clampedAccumulator: false });
    tracker.recordFrame({ frameMs: 6.9, simTicks: 1, clampedAccumulator: false });
    tracker.recordFrame({ frameMs: 6.9, simTicks: 1, clampedAccumulator: false });

    const beforeWrap = tracker.summarize('auto', 144);
    expect(beforeWrap.sampleCount).toBe(5);
    expect(beforeWrap.hitchCount).toBe(2);
    expect(beforeWrap.missedVsyncCount).toBe(2);
    expect(beforeWrap.simClampCount).toBe(2);
    expect(beforeWrap.maxMs).toBe(50);

    tracker.recordFrame({ frameMs: 7.0, simTicks: 2, clampedAccumulator: false });
    const afterOneOverwrite = tracker.summarize('auto', 144);
    expect(afterOneOverwrite.sampleCount).toBe(5);
    expect(afterOneOverwrite.hitchCount).toBe(1);
    expect(afterOneOverwrite.simClampCount).toBe(1);
    expect(afterOneOverwrite.maxMs).toBe(40);

    tracker.recordFrame({ frameMs: 7.1, simTicks: 2, clampedAccumulator: false });
    const afterTwoOverwrites = tracker.summarize('auto', 144);
    expect(afterTwoOverwrites.sampleCount).toBe(5);
    expect(afterTwoOverwrites.hitchCount).toBe(0);
    expect(afterTwoOverwrites.missedVsyncCount).toBe(0);
    expect(afterTwoOverwrites.simClampCount).toBe(0);
    expect(afterTwoOverwrites.p50Ms).toBeCloseTo(6.9, 10);
    expect(afterTwoOverwrites.maxMs).toBeCloseTo(7.1, 10);
    expect(afterTwoOverwrites.avgSimTicksPerFrame).toBeCloseTo((1 + 1 + 1 + 2 + 2) / 5, 10);
  });

  it('validates and clamps windowSize boundaries cleanly', () => {
    expect(new FramePacingTracker().getWindowSize()).toBe(DEFAULT_FRAME_PACING_WINDOW_SIZE);
    expect(new FramePacingTracker(1).getWindowSize()).toBe(MIN_FRAME_PACING_WINDOW_SIZE);
    expect(new FramePacingTracker(0).getWindowSize()).toBe(MIN_FRAME_PACING_WINDOW_SIZE);
    expect(new FramePacingTracker(-50).getWindowSize()).toBe(MIN_FRAME_PACING_WINDOW_SIZE);
    expect(new FramePacingTracker(99999).getWindowSize()).toBe(MAX_FRAME_PACING_WINDOW_SIZE);
    expect(new FramePacingTracker(12.9).getWindowSize()).toBe(12);
    expect(new FramePacingTracker(Number.NaN).getWindowSize()).toBe(DEFAULT_FRAME_PACING_WINDOW_SIZE);
    expect(new FramePacingTracker(Number.POSITIVE_INFINITY).getWindowSize()).toBe(
      DEFAULT_FRAME_PACING_WINDOW_SIZE
    );
  });
});

describe('FramePacingTracker safety, immutability, and verdict evaluation', () => {
  it('rejects non-finite and invalid samples without corrupting buffer state', () => {
    const tracker = new FramePacingTracker(4);
    expect(tracker.recordFrame({ frameMs: 8, simTicks: 2 })).toBe(true);
    expect(tracker.recordFrame({ frameMs: 10, simTicks: 2 })).toBe(true);

    const invalidSamples: FramePacingSample[] = [
      { frameMs: 0, simTicks: 1 },
      { frameMs: -16.6, simTicks: 1 },
      { frameMs: Number.NaN, simTicks: 1 },
      { frameMs: Number.POSITIVE_INFINITY, simTicks: 1 },
      { frameMs: Number.NEGATIVE_INFINITY, simTicks: 1 },
      { frameMs: 8, simTicks: -1 },
      { frameMs: 8, simTicks: Number.NaN },
      { frameMs: 8, simTicks: Number.POSITIVE_INFINITY },
      { frameMs: 8, simTicks: Number.NEGATIVE_INFINITY },
    ];

    for (const sample of invalidSamples) {
      expect(tracker.recordFrame(sample)).toBe(false);
    }

    expect(tracker.getSampleCount()).toBe(2);
    const report = tracker.summarize('auto', 120);
    expect(report.sampleCount).toBe(2);
    expect(report.avgMs).toBeCloseTo(9, 10);
    expect(report.avgSimTicksPerFrame).toBeCloseTo(2, 10);
    expect(report.simClampCount).toBe(0);
  });

  it('returns clean zeroed metrics on empty and reset trackers', () => {
    const tracker = new FramePacingTracker(16);
    const empty = tracker.summarize('auto', 240);

    expect(empty).toEqual({
      sampleCount: 0,
      targetCapHz: 240,
      targetFrameMs: 1000 / 240,
      p50Ms: 0,
      p95Ms: 0,
      p99Ms: 0,
      maxMs: 0,
      avgMs: 0,
      avgFps: 0,
      onePercentLowFps: 0,
      missedVsyncCount: 0,
      missedVsyncRatio: 0,
      hitchCount: 0,
      simClampCount: 0,
      avgSimTicksPerFrame: 0,
    });

    tracker.recordFrame({ frameMs: 12, simTicks: 3, clampedAccumulator: true });
    expect(tracker.getSampleCount()).toBe(1);
    tracker.reset();
    expect(tracker.getSampleCount()).toBe(0);
    expect(tracker.summarize('auto', 240)).toEqual(empty);
  });

  it('returns detached reports and does not retain input sample object references', () => {
    const tracker = new FramePacingTracker(8);
    const sample: FramePacingSample = { frameMs: 4.1, simTicks: 1, clampedAccumulator: false };
    expect(tracker.recordFrame(sample)).toBe(true);

    sample.frameMs = 999;
    sample.simTicks = 50;
    sample.clampedAccumulator = true;

    const firstReport = tracker.summarize('auto', 240);
    expect(firstReport.avgMs).toBeCloseTo(4.1, 10);
    expect(firstReport.avgSimTicksPerFrame).toBe(1);
    expect(firstReport.simClampCount).toBe(0);

    const snapshotBeforeMutation = { ...firstReport };
    firstReport.p95Ms = 9999;
    firstReport.hitchCount = 999;

    tracker.recordFrame({ frameMs: 100, simTicks: 10, clampedAccumulator: true });
    const secondReport = tracker.summarize('auto', 240);
    expect(secondReport.sampleCount).toBe(2);
    expect(secondReport.hitchCount).toBe(1);
    expect(snapshotBeforeMutation.sampleCount).toBe(1);

    tracker.reset();
    expect(secondReport.sampleCount).toBe(2);
    expect(secondReport.simClampCount).toBe(1);
  });

  it('evaluates all frame-pacing verdict gates independently and with overrides', () => {
    const tracker = new FramePacingTracker(120);
    const targetHz = 144;
    const frameMs = 1000 / targetHz;

    for (let i = 0; i < DEFAULT_FRAME_PACING_GATE_THRESHOLDS.minSampleCount; i++) {
      tracker.recordFrame({ frameMs, simTicks: 1, clampedAccumulator: false });
    }

    const healthy = tracker.summarize('auto', targetHz);
    expect(evaluateFramePacingVerdict(healthy)).toEqual({ pass: true, reasons: [] });

    const tooFewSamples = evaluateFramePacingVerdict(
      { ...healthy, sampleCount: 10 },
      { minSampleCount: 60 }
    );
    expect(tooFewSamples.pass).toBe(false);
    expect(tooFewSamples.reasons).toHaveLength(1);
    expect(tooFewSamples.reasons[0]).toContain('sampleCount');

    const slowP95 = evaluateFramePacingVerdict({
      ...healthy,
      p95Ms: healthy.targetFrameMs * 1.4,
    });
    expect(slowP95.pass).toBe(false);
    expect(slowP95.reasons).toHaveLength(1);
    expect(slowP95.reasons[0]).toContain('p95Ms');

    const tooManyMisses = evaluateFramePacingVerdict({
      ...healthy,
      missedVsyncRatio: 0.12,
    });
    expect(tooManyMisses.pass).toBe(false);
    expect(tooManyMisses.reasons).toHaveLength(1);
    expect(tooManyMisses.reasons[0]).toContain('missedVsyncRatio');

    const hitchFailure = evaluateFramePacingVerdict({
      ...healthy,
      hitchCount: 1,
    });
    expect(hitchFailure.pass).toBe(false);
    expect(hitchFailure.reasons).toHaveLength(1);
    expect(hitchFailure.reasons[0]).toContain('hitchCount');

    const clampFailure = evaluateFramePacingVerdict({
      ...healthy,
      simClampCount: 2,
    });
    expect(clampFailure.pass).toBe(false);
    expect(clampFailure.reasons).toHaveLength(1);
    expect(clampFailure.reasons[0]).toContain('simClampCount');

    const relaxed = evaluateFramePacingVerdict(
      {
        ...healthy,
        p95Ms: healthy.targetFrameMs * 1.4,
        missedVsyncRatio: 0.12,
        hitchCount: 1,
        simClampCount: 2,
      },
      {
        maxP95BudgetMultiplier: 1.5,
        maxMissedVsyncRatio: 0.15,
        maxHitchCount: 1,
        maxSimClampCount: 2,
      }
    );
    expect(relaxed).toEqual({ pass: true, reasons: [] });

    const multiFailure = evaluateFramePacingVerdict({
      ...healthy,
      sampleCount: 5,
      p95Ms: healthy.targetFrameMs * 2,
      missedVsyncRatio: 0.5,
      hitchCount: 3,
      simClampCount: 4,
    });
    expect(multiFailure.pass).toBe(false);
    expect(multiFailure.reasons).toHaveLength(5);
  });
});

describe('FramePacingTracker fast-check invariants', () => {
  const settingArb = fc.constantFrom<RefreshRateSetting>('auto', ...SELECTABLE_REFRESH_RATES);
  const validSampleArb = fc.record({
    frameMs: fc.double({ min: 0.5, max: 500, noNaN: true, noDefaultInfinity: true }),
    simTicks: fc.integer({ min: 0, max: 10 }),
    clampedAccumulator: fc.boolean(),
  });

  it('preserves percentile ordering, ratio bounds, hitch <= miss monotonicity, and FPS bounds', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 2, max: 128 }),
        fc.array(validSampleArb, { minLength: 1, maxLength: 256 }),
        settingArb,
        fc.double({ min: 24, max: 540, noNaN: true, noDefaultInfinity: true }),
        fc.double({ min: 0, max: 1.5, noNaN: true, noDefaultInfinity: true }),
        fc.double({ min: 0, max: 3, noNaN: true, noDefaultInfinity: true }),
        (windowSize, samples, setting, detectedHz, missToleranceRatio, extraHitchMargin) => {
          const hitchMultiplier = 1 + missToleranceRatio + extraHitchMargin;
          const tracker = new FramePacingTracker(windowSize);

          for (const sample of samples) {
            expect(tracker.recordFrame(sample)).toBe(true);
          }

          const report = tracker.summarize(setting, detectedHz, {
            missToleranceRatio,
            hitchMultiplier,
          });

          const expectedWindow = samples.slice(-windowSize);
          expect(report.sampleCount).toBe(expectedWindow.length);
          expect(report.targetCapHz).toBe(effectiveRefreshCapHz(setting, detectedHz));
          expect(report.targetFrameMs).toBeCloseTo(1000 / report.targetCapHz, 10);

          expect(report.p50Ms).toBeGreaterThan(0);
          expect(report.p50Ms).toBeLessThanOrEqual(report.p95Ms);
          expect(report.p95Ms).toBeLessThanOrEqual(report.p99Ms);
          expect(report.p99Ms).toBeLessThanOrEqual(report.maxMs);

          expect(report.missedVsyncRatio).toBeGreaterThanOrEqual(0);
          expect(report.missedVsyncRatio).toBeLessThanOrEqual(1);
          expect(report.missedVsyncRatio).toBeCloseTo(
            report.missedVsyncCount / report.sampleCount,
            12
          );
          expect(report.hitchCount).toBeLessThanOrEqual(report.missedVsyncCount);

          expect(report.onePercentLowFps).toBeGreaterThan(0);
          expect(report.onePercentLowFps).toBeLessThanOrEqual(report.avgFps + 1e-9);
          expect(report.onePercentLowFps).toBeGreaterThanOrEqual(1000 / report.maxMs - 1e-9);

          const expectedClamps = expectedWindow.reduce(
            (sum, s) => sum + (s.clampedAccumulator ? 1 : 0),
            0
          );
          expect(report.simClampCount).toBe(expectedClamps);
        }
      ),
      propertyOptions
    );
  });

  it('ignores interleaved invalid frames and matches an exact sliding-window oracle', () => {
    const maybeInvalidSampleArb = fc.oneof(
      validSampleArb,
      fc.record({
        frameMs: fc.constantFrom(0, -1, Number.NaN, Number.POSITIVE_INFINITY),
        simTicks: fc.integer({ min: 0, max: 10 }),
        clampedAccumulator: fc.boolean(),
      }),
      fc.record({
        frameMs: fc.double({ min: 1, max: 100, noNaN: true, noDefaultInfinity: true }),
        simTicks: fc.constantFrom(-1, Number.NaN, Number.POSITIVE_INFINITY),
        clampedAccumulator: fc.boolean(),
      })
    );

    fc.assert(
      fc.property(
        fc.integer({ min: 2, max: 64 }),
        fc.array(maybeInvalidSampleArb, { minLength: 0, maxLength: 160 }),
        (windowSize, stream) => {
          const tracker = new FramePacingTracker(windowSize);
          const accepted: FramePacingSample[] = [];

          for (const sample of stream) {
            const valid =
              Number.isFinite(sample.frameMs) &&
              sample.frameMs > 0 &&
              Number.isFinite(sample.simTicks) &&
              sample.simTicks >= 0;
            expect(tracker.recordFrame(sample)).toBe(valid);
            if (valid) accepted.push(sample);
          }

          const expectedWindow = accepted.slice(-windowSize);
          expect(tracker.getSampleCount()).toBe(expectedWindow.length);
          const report = tracker.summarize('auto', 144);
          expect(report.sampleCount).toBe(expectedWindow.length);
          if (expectedWindow.length === 0) {
            expect(report.avgMs).toBe(0);
            expect(report.maxMs).toBe(0);
          } else {
            const expectedMax = Math.max(...expectedWindow.map(s => s.frameMs));
            expect(report.maxMs).toBe(expectedMax);
          }
        }
      ),
      propertyOptions
    );
  });
});
