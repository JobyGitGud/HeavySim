import * as fc from 'fast-check';
import { describe, expect, test } from 'vitest';
import {
  analyzeInputKinematics, BUTTON_ALT, BUTTON_FIRE, BUTTON_JUMP, SIM_TICK_RATE_HZ,
} from '../functions/_lib/inputKinematics';
import type { InputSample, InputSampleEntry, InputSampleTuple, KinematicsSummary } from '../functions/_lib/types';
import { TF2 } from '../src/constants/tf2';

const options = { numRuns: 128, seed: 340200 };
const radians = Math.PI / 180;

function samples(length: number, pose: (tick: number) => Partial<InputSample>): InputSample[] {
  return Array.from({ length }, (_, tick) => ({ tick, yaw: 0, pitch: 0, buttons: 0, ...pose(tick) }));
}

function trace(inputSamples: InputSampleEntry[], kinematicsSummary?: KinematicsSummary) {
  return analyzeInputKinematics({ inputSamples, kinematicsSummary });
}

function summary(kinematicsSummary: KinematicsSummary) {
  return analyzeInputKinematics({ kinematicsSummary });
}

const motion = fc.record({
  fps: fc.oneof(fc.constantFrom(20, 24, 30, 45, 60, 90, 120, 144, 200, 240), fc.integer({ min: 20, max: 240 })),
  sensitivity: fc.integer({ min: 50, max: 400 }),
  phase: fc.integer({ min: 0, max: 359 }),
  flickMs: fc.integer({ min: 110, max: 260 }),
  degrees: fc.integer({ min: 45, max: 160 }),
  pauseSec: fc.integer({ min: 0, max: 240 }),
});

type Motion = typeof motion extends fc.Arbitrary<infer T> ? T : never;

function humanTrace(hz: number, p: Motion) {
  const countDeg = TF2.M_YAW * p.sensitivity / 100;
  const quantize = (degrees: number) => Math.round(degrees / countDeg) * countDeg * radians;
  return samples(1200, (tick) => {
    const frameSec = Math.ceil((tick + 1) * p.fps / 200) / p.fps;
    const t = Math.floor(frameSec * hz) / hz;
    const cycle = Math.floor(t / 0.8);
    const u = Math.max(0, Math.min(1, (t - cycle * 0.8 - 0.15) * 1000 / p.flickMs));
    const eased = u ** 3 * (10 - 15 * u + 6 * u ** 2);
    const flick = (cycle % 2 ? 1 - eased : eased) * p.degrees;
    const tracking = 11 * Math.sin(4.1 * t) + 0.24 * Math.sin(59 * t + p.phase);
    const yaw = quantize(p.phase + flick + tracking);
    const pitch = quantize(6 * Math.sin(3.5 * t) + flick * 0.09 + 0.13 * Math.sin(71 * t));
    const buttons = t < 0.7 ? BUTTON_ALT : t < 2.6 || t > 3.54 ? BUTTON_FIRE : 0;
    return { yaw: Math.atan2(Math.sin(yaw), Math.cos(yaw)), pitch, buttons, targetEvent: tick % 160 === 0 };
  });
}

describe('200 Hz mouse input', () => {
  test.each([125, 500, 1000])('accepts quantized %i Hz flicks, tracking, frame batching and pauses', (hz) => {
    expect(SIM_TICK_RATE_HZ).toBe(200);
    fc.assert(fc.property(motion, (p) => {
      const inputSamples = humanTrace(hz, p);
      const result = analyzeInputKinematics({
        inputSamples,
        kinematicsSummary: { tickRateHz: 200, totalTicks: inputSamples.length, activeWallSec: 6 },
      }, { serverElapsedSec: 6 + p.pauseSec, durationSec: 6 });
      expect(result.flags).toEqual([]);
      expect(result.riskScore).toBe(0);
      expect(result.signals.sampleCount).toBe(1200);
      expect(result.signals.reactionSampleCount).toBeGreaterThan(0);
    }), options);
  });

  test.each([false, true])('counts isolated single-tick snaps once, snap-back = %s', (snapBack) => {
    fc.assert(fc.property(
      fc.integer({ min: 14, max: 165 }), fc.integer({ min: 12, max: 60 }), fc.boolean(),
      (angle, period, negative) => {
        const input = samples(period * 4, (tick) => {
          const i = Math.floor((tick + 5) / period);
          const on = snapBack ? (tick + 5) % period === 0 : i % 2;
          const yaw = Math.PI - 0.05 + (on ? (negative ? -angle : angle) * radians : 0);
          return { yaw: Math.atan2(Math.sin(yaw), Math.cos(yaw)) };
        });
        const result = trace(input);
        expect(result.flags).toEqual(['kinematics_ballistic_snap']);
        expect(result.signals.snapCount).toBe(4);
        expect(result.signals.maxSnapDeg).toBeCloseTo(angle);
        const tuples = input.map(({ tick, yaw, pitch, buttons }): InputSampleTuple => [tick, yaw, pitch, buttons]);
        expect(trace(tuples)).toEqual(result);
      },
    ), options);
  });

  test('requires both flanks and does not treat a yaw wrap or missing ticks as a snap', () => {
    const input = samples(200, (tick) => ({ yaw: tick % 40 < 20 ? Math.PI - 0.01 : 0.01 - Math.PI }));
    expect(trace(input).signals.snapCount).toBe(0);
    const gaps = input.filter(({ tick }) => tick % 20 !== 0).map((s) => ({ ...s, yaw: s.yaw > 0 ? 1 : 0 }));
    expect(trace(gaps).signals.snapCount).toBe(0);
    const one = trace(samples(20, (tick) => ({ pitch: tick >= 10 ? 0.5 : 0 })));
    expect(one.signals.snapCount).toBe(1);
    expect(one.flags).toEqual([]);
  });

  test('detects constant angular velocity and noiseless curves, excluding idle or slow aim', () => {
    const straight = samples(201, (tick) => ({ yaw: tick * 0.004 }));
    const smooth = samples(201, (tick) => ({
      yaw: 0.5 * Math.sin(tick / 80), pitch: 0.5 * Math.cos(tick / 80),
    }));
    for (const lock of [straight, smooth]) {
      const result = trace(lock);
      expect(result.flags).toEqual(['kinematics_robotic_aim']);
      expect(result.signals.roboticAimWindows).toBeGreaterThanOrEqual(5);
    }
    for (const speed of [0, 0.0001]) {
      expect(trace(samples(401, (tick) => ({ yaw: tick * speed }))).riskScore).toBe(0);
    }
  });

  test('measures complete moving windows independently of the idle prefix', () => {
    fc.assert(fc.property(fc.integer({ min: 0, max: 100 }), (idle) => {
      const result = trace(samples(idle + 76, (tick) => ({ yaw: Math.max(0, tick - idle) * 0.004 })));
      expect(result.signals.roboticAimWindows).toBe(3);
      expect(result.flags).toEqual(['kinematics_robotic_aim']);
    }), options);
  });
});

function reversals(count: number, delay: number, overlap = 1) {
  return samples(count * 100, (tick) => {
    const offset = tick % 100 - 10;
    const track = Math.max(-5, Math.min(offset, delay - 1));
    const response = Math.max(0, Math.min(6, offset - delay + 1));
    const yaw = track * 0.003 + Math.sin(track) * 0.0006 - response * 0.009;
    return { yaw, targetEvent: offset >= 0 && offset < overlap };
  });
}

describe('reaction evidence', () => {
  test('applies a strict 95 ms floor only to sustained evidence', () => {
    const flag = 'kinematics_inhuman_reaction';
    expect(summary({ reactionSamplesMs: [1, 2, 3, 4] }).flags).toEqual([]);
    expect(summary({ reactionSamplesMs: [0, 70, 80, 94.999, 180] }).flags).toEqual([flag]);
    expect(summary({ reactionSamplesMs: [95, 96, 100, 120, 150] }).flags).toEqual([]);
    expect(trace(samples(6, () => ({ reactionMs: 80 }))).flags).toEqual([flag]);
    for (const ticks of [18, 19, 30]) {
      const result = trace(reversals(6, ticks));
      expect(result.signals.medianReactionMs).toBe(ticks * 5);
      expect(result.flags).toEqual(ticks < 19 ? [flag] : []);
    }
  });

  test('counts each reversal once even when several target events overlap', () => {
    const result = trace(reversals(1, 15, 7));
    expect(result.signals.reactionSampleCount).toBe(1);
    expect(result.flags).toEqual([]);
  });

  test('ignores inactive periods and does not infer a reaction across missing samples', () => {
    const input = reversals(6, 15).filter(({ tick }) => tick % 100 !== 18);
    expect(trace(input).signals.reactionSampleCount).toBe(0);
    const paused = trace(samples(6, () => ({ reactionMs: 4000 })), { reactionSamplesMs: [180, 210, 8000] });
    expect(paused.flags).toEqual([]);
    expect(paused.signals.reactionSampleCount).toBe(2);
  });

  test('does not count the same reactions again in a summary or let it hide measured reversals', () => {
    expect(trace(reversals(3, 15), { reactionSamplesMs: [75, 75, 75] }).flags).toEqual([]);
    const result = trace(reversals(6, 15), { reactionSamplesMs: Array(30).fill(185) });
    expect(result.flags).toContain('kinematics_inhuman_reaction');
    expect(result.signals.medianReactionMs).toBe(75);
  });
});

describe('button cadence', () => {
  test.each([BUTTON_FIRE, BUTTON_JUMP])('detects a periodic button %i burst despite a longer irregular summary', (button) => {
    const input = samples(350, (tick) => ({ buttons: tick % 32 < 10 ? button : 0 }));
    const irregular = Array.from({ length: 25 }, (_, i) => 100 + i * 15);
    for (const extra of [undefined, { fireIntervalsMs: irregular, jumpIntervalsMs: irregular }]) {
      expect(trace(input, extra).flags).toEqual(['kinematics_macro_cadence']);
    }
  });

  test('detects repeated one-tick trigger pulses with irregular onsets but not a held trigger', () => {
    const starts = new Set([4, 43, 72, 200, 223, 251]);
    const pulses = trace(samples(300, (tick) => ({ buttons: starts.has(tick) ? BUTTON_FIRE : 0 })));
    expect(pulses.signals.microFirePulseCount).toBe(6);
    expect(pulses.flags).toEqual(['kinematics_macro_cadence']);
    expect(trace(samples(300, () => ({ buttons: BUTTON_FIRE }))).riskScore).toBe(0);
  });

  test('detects periodic jumps at both rapid and ordinary intervals', () => {
    fc.assert(fc.property(fc.integer({ min: 2, max: 300 }), (period) => {
      const input = samples(10 * period, (tick) => ({ buttons: tick % period === 1 ? BUTTON_JUMP : 0 }));
      expect(trace(input).flags).toEqual(['kinematics_macro_cadence']);
    }), options);
  });

  test('does not manufacture a burst by joining isolated pairs across long pauses', () => {
    const input = samples(4000, (tick) => {
      const phase = tick % 400;
      return { buttons: phase < 8 || (phase >= 40 && phase < 48) ? BUTTON_FIRE : 0 };
    });
    expect(trace(input).flags).toEqual([]);
    expect(summary({ jumpIntervalsMs: [200, 3000, 200, 3000, 200, 200, 200, 200, 200, 200] }).flags).toEqual([]);
  });
});

describe('clock consistency', () => {
  const context = { serverElapsedSec: 60, durationSec: 60 };

  test.each([
    { tickRateHz: 250 }, { tickRateHz: 0 }, { totalTicks: 0 }, { totalTicks: 24000 }, { totalTicks: 4000 },
    { totalTicks: 12000, activeWallSec: 120 }, { totalTicks: 12000, activeWallSec: 30 },
  ])('flags timing inconsistent with server, duration or active time %j', (kinematicsSummary) => {
    expect(analyzeInputKinematics({ kinematicsSummary }, context).flags).toContain('kinematics_time_dilation');
  });

  test('a summary cannot shorten observed time or change the fixed step', () => {
    const inputSamples: InputSampleTuple[] = [[0, 0, 0, 0], [23999, 0, 0, 0]];
    for (const kinematicsSummary of [undefined, { totalTicks: 12000 }, { tickRateHz: 220, totalTicks: 0 }]) {
      const result = analyzeInputKinematics({ inputSamples, kinematicsSummary }, context);
      expect(result.flags).toContain('kinematics_time_dilation');
      expect(result.signals.simulatedSec).toBe(120);
    }
  });

  test('checks the server clock independently of the reported duration and input rate', () => {
    fc.assert(fc.property(fc.integer({ min: 10, max: 300 }), (serverElapsedSec) => {
      const durationSec = Math.ceil(serverElapsedSec * 1.2) + 5;
      const result = analyzeInputKinematics({
        kinematicsSummary: { tickRateHz: 220, totalTicks: durationSec * 200 },
      }, { serverElapsedSec, durationSec });
      expect(result.flags).toEqual(['kinematics_time_dilation']);
      expect(result.signals).toMatchObject({ tickRateHz: 200, reportedTickRateHz: 220, simulatedSec: durationSec });
    }), options);
  });

  test('tolerates pauses and a partial sample stream without inferring a slowdown', () => {
    const inputSamples: InputSampleTuple[] = [[4000, 0, 0, 0], [5999, 0, 0, 0]];
    for (const totalTicks of [12000, undefined]) {
      const result = analyzeInputKinematics({
        inputSamples, kinematicsSummary: { activeWallSec: 60, totalTicks },
      }, { ...context, serverElapsedSec: 300 });
      expect(result.flags).toEqual([]);
      expect(result.riskScore).toBe(0);
    }
  });
});

describe('untrusted telemetry', () => {
  test('keeps absent telemetry neutral and refuses malformed tuples, objects and summaries', () => {
    expect(analyzeInputKinematics({})).toEqual({ riskScore: 0, flags: [], signals: {} });
    const valid = { tick: 0, yaw: 0, pitch: 0, buttons: 0 };
    const invalidSamples = [
      null, {}, 'bad', [0, 0, 0], [1, null, 0, 0], [1, 0, 0, 0, 0], [1, '0', 0, 0],
      { ...valid, yaw: Infinity }, { ...valid, yaw: NaN }, { ...valid, pitch: Math.PI },
      { ...valid, tick: 0.5 }, { ...valid, tick: -1 }, { ...valid, tick: 2 ** 53 },
      { ...valid, buttons: -1 }, { ...valid, buttons: 65536 }, { ...valid, buttons: 0.5 },
      { ...valid, reactionMs: -10 }, { ...valid, targetEvent: 'false' }, { ...valid, yaw: { toString: 0 } },
    ];
    for (const item of invalidSamples) {
      expect(trace([item as InputSampleEntry]).flags).toContain('kinematics_invalid');
    }
    for (const malformed of [
      null, 1, [], { snapCount: -1 }, { zeroJitterWindows: 1.2 }, { activeWallSec: Infinity },
      { totalTicks: '500' }, { reactionSamplesMs: {} }, { jumpIntervalsMs: [-5] }, { fireIntervalsMs: [null] },
      { tickRateHz: { toString: 0 } }, { snapCount: 1e200 },
    ]) {
      expect(summary(malformed as KinematicsSummary).flags).toContain('kinematics_invalid');
    }
    expect(trace([valid, valid]).flags).toContain('kinematics_invalid');
    expect(trace([{ ...valid, tick: 3 }, valid]).flags).toContain('kinematics_invalid');
    expect(trace(Array.from({ length: 24001 }, (_, tick) => ({ ...valid, tick }))).flags)
      .toContain('kinematics_invalid');
    expect(summary({ reactionSamplesMs: Array(2001).fill(155) }).flags).toContain('kinematics_invalid');
  });

  test('reports finite bounded results for arbitrary payload components without coercion', () => {
    const value = fc.oneof(fc.jsonValue(), fc.double(), fc.constantFrom({ toString: false }, NaN, Infinity, 1e-300));
    fc.assert(fc.property(value, value, value, (tick, yaw, scalar) => {
      const input = {
        inputSamples: [[tick, yaw, 0, 0]],
        kinematicsSummary: { tickRateHz: scalar, totalTicks: 10000, reactionSamplesMs: [tick], snapCount: yaw },
      } as unknown as Parameters<typeof analyzeInputKinematics>[0];
      const result = analyzeInputKinematics(input);
      expect(result.riskScore).toBeGreaterThanOrEqual(0);
      expect(result.riskScore).toBeLessThanOrEqual(100);
      expect(Object.values(result.signals).every(Number.isFinite)).toBe(true);
      expect(result).toEqual(analyzeInputKinematics(input));
    }), { ...options, numRuns: 256 });
  });

  test('bounds angular arithmetic on extreme finite angles and tiny clock values', () => {
    const input: InputSampleTuple[] = [[0, 0, 0, 0], [1, 1e12, 0, 0]];
    const result = trace(input, { tickRateHz: Number.MIN_VALUE, activeWallSec: Number.MIN_VALUE });
    expect(result.flags).toEqual(['kinematics_time_dilation']);
    expect(Object.values(result.signals).every(Number.isFinite)).toBe(true);
    expect(trace([[0, Number.MAX_VALUE, 0, 0]]).flags).toContain('kinematics_invalid');
  });

  test('retains evidence from a full-run summary alongside a short sample window', () => {
    const result = trace(samples(120, () => ({})), {
      snapCount: 4, zeroJitterWindows: 6, reactionSamplesMs: [20, 40, 30, 50, 35],
    });
    expect(result.flags).toEqual(expect.arrayContaining([
      'kinematics_ballistic_snap', 'kinematics_robotic_aim', 'kinematics_inhuman_reaction',
    ]));
    expect(result.riskScore).toBe(100);
  });
});
