import * as fc from 'fast-check';
import { Euler, Vector3 } from 'three';
import { assert, expect, test, vi } from 'vitest';
import { computeRunDigest, evaluateRunAntiCheat, waveEnemyCount } from '../functions/_lib/anticheat';
import { formatGuestDisplayName, guestTagForId, sanitizeDisplayName } from '../functions/_lib/auth';
import type { RunSubmissionPayload } from '../functions/_lib/types';
import { computeMinigunBulletDamage, TF2 } from '../src/constants/tf2';
import { DEFAULT_SETTINGS, type GameSettings } from '../src/types';
import { sanitizeSettings } from '../src/ui/settingsStore';
import { MinigunController, sampleSpreadDirection } from '../src/weapons/minigun';

const options = { numRuns: 150, seed: 491627 };
const unit = fc.double({ min: 0, max: 1, noNaN: true });

test('minigun damage rises with ramp, falls with distance and reaches stock limits', () => {
  const distance = fc.integer({ min: 0, max: TF2.MINIGUN_MAX_RANGE });
  fc.assert(fc.property(distance, distance, unit, unit, (a, b, p, q) => {
    const [near, far] = [Math.min(a, b), Math.max(a, b)];
    const [early, late] = [Math.min(p, q), Math.max(p, q)];
    const low = computeMinigunBulletDamage(far, early);
    const high = computeMinigunBulletDamage(near, late);
    expect(low).toBeGreaterThanOrEqual(9 * 0.5 * 0.55);
    expect(high).toBeLessThanOrEqual(13.5);
    expect(computeMinigunBulletDamage(near, early)).toBeGreaterThanOrEqual(low);
    expect(computeMinigunBulletDamage(far, late)).toBeGreaterThanOrEqual(low);
    expect(computeMinigunBulletDamage(near, early)).toBeLessThanOrEqual(high);
    expect(computeMinigunBulletDamage(far, late)).toBeLessThanOrEqual(high);
  }), options);
  expect([0, 512, 1024].map((d) => computeMinigunBulletDamage(d, 1))).toEqual([13.5, 9, 4.5]);
  expect(computeMinigunBulletDamage(512, 0)).toBeCloseTo(9 * 0.55);
});

test('spread returns unit vectors inside the cone for rotated aim', () => {
  fc.assert(fc.property(unit, unit, unit, unit, unit, (yaw, pitch, width, radial, azimuth) => {
    const rotation = new Euler((pitch - 0.5) * Math.PI, yaw * 2 * Math.PI, 0, 'YXZ');
    const forward = new Vector3(0, 0, -1).applyEuler(rotation);
    const right = new Vector3(1, 0, 0).applyEuler(rotation);
    const up = new Vector3(0, 1, 0).applyEuler(rotation);
    const spread = width * TF2.MINIGUN_SPREAD_RATIO * TF2.MINIGUN_INITIAL_SPREAD_MULT;
    const rng = vi.spyOn(Math, 'random').mockReturnValueOnce(radial).mockReturnValueOnce(azimuth);
    try {
      const result = sampleSpreadDirection(forward, right, up, spread);
      expect(result.length()).toBeCloseTo(1, 12);
      expect(result.angleTo(forward)).toBeLessThanOrEqual(Math.atan(spread) + 3e-8);
      expect(forward.clone().cross(result).length() / forward.dot(result)).toBeCloseTo(Math.sqrt(radial) * spread, 12);
    } finally {
      rng.mockRestore();
    }
  }), options);
});

test('minigun commands preserve spin, accuracy, damage and volley cadence', () => {
  type Model = { time: number; lastVolley: number; volleys: number };
  const interval = TF2.MINIGUN_FIRE_INTERVAL;
  const reset = fc.constant<fc.Command<Model, MinigunController>>({
    check: () => true,
    run(_, gun) {
      gun.reset();
      expect([gun.state, gun.spinProgress, gun.rampProgress]).toEqual(['idle', 0, 0]);
    },
    toString: () => 'reset',
  });
  const update = fc.tuple(fc.integer({ min: 0, max: 130 }), fc.constantFrom('fire', 'spin', 'idle'),
    fc.integer({ min: 1, max: 24 })).map(([ms, mode, ticks]): fc.Command<Model, MinigunController> => ({
    check: () => true,
    run(model, gun) {
      for (let i = 0; i < ticks; i++) {
        model.time += Math.min(ms, 100) / 1000;
        const previous = model.volleys;
        const fired = gun.update(ms / 1000, mode === 'fire', mode === 'spin', (spread, ramp) => {
          expect(mode).toBe('fire');
          expect(gun.isRevved()).toBe(true);
          expect(gun.spinProgress).toBe(1);
          expect(spread).toBe(gun.getCurrentSpreadRatio());
          expect(ramp).toBe(gun.rampProgress);
          expect(model.time - model.lastVolley).toBeGreaterThanOrEqual(interval - 1e-9);
          model.lastVolley = model.time;
          model.volleys++;
        });
        assert(fired === (model.volleys > previous), 'Fire event disagrees with emitted volleys');
        const accuracyRamp = (TF2.MINIGUN_INITIAL_SPREAD_MULT -
          gun.getCurrentSpreadRatio() / TF2.MINIGUN_SPREAD_RATIO) / (TF2.MINIGUN_INITIAL_SPREAD_MULT - 1);
        assert(gun.spinProgress >= 0 && gun.spinProgress <= 1, 'Spin left [0, 1]');
        assert(gun.rampProgress >= 0 && gun.rampProgress <= 1, 'Damage ramp left [0, 1]');
        assert(accuracyRamp >= -1e-12 && accuracyRamp <= 1 + 1e-12, 'Accuracy ramp left [0, 1]');
      }
    },
    toString: () => `${mode}(${ms}ms × ${ticks})`,
  }));
  fc.assert(fc.property(fc.commands([update, update, reset], { maxCommands: 60, size: 'max' }), (commands) => {
    fc.modelRun(() => ({ model: { time: 0, lastVolley: -Infinity, volleys: 0 }, real: new MinigunController() }), commands);
  }), options);
  const gun = new MinigunController();
  let volleys = 0;
  for (let i = 0; i < 50; i++) gun.update(interval, true, false, () => volleys++);
  expect(volleys * TF2.MINIGUN_BULLETS_PER_SHOT).toBe(168);
});

const context = { nonce: 'invariant-test', serverElapsedSec: 500 };
async function plausibleRun(wave: number, secondsPerWave: number, clearedCurrent = false): Promise<RunSubmissionPayload> {
  let kills = 0;
  const checkpoints = Array.from({ length: clearedCurrent ? wave : wave - 1 }, (_, i) => {
    kills += waveEnemyCount(i + 1);
    return { wave: i + 1, elapsedSec: (i + 1) * secondsPerWave, kills, damage: kills * 100,
      shotsFired: kills * 15, shotsHit: kills * 10 };
  });
  const run = { runToken: 'fixture', wave, kills, score: kills * 100, totalDamage: kills * 100,
    shotsFired: kills * 15, shotsHit: kills * 10, bestStreak: kills,
    durationSec: wave === 1 ? 0 : wave * secondsPerWave, checkpoints };
  return { ...run, digest: await computeRunDigest(context.nonce, run) };
}

test('wave counts grow and plausible runs verify', async () => {
  fc.assert(fc.property(fc.integer({ min: 1, max: 249 }), (wave) => {
    expect(waveEnemyCount(wave + 1)).toBeGreaterThan(waveEnemyCount(wave));
  }), options);
  expect([1, 2, 3, 4, 5].map(waveEnemyCount)).toEqual([6, 8, 10, 12, 15]);
  await fc.assert(fc.asyncProperty(fc.integer({ min: 2, max: 10 }), fc.integer({ min: 10, max: 45 }), fc.boolean(),
    async (wave, seconds, clearedCurrent) => {
      const verdict = await evaluateRunAntiCheat(await plausibleRun(wave, seconds, clearedCurrent), context);
      expect(verdict.trustStatus).toBe('verified');
      expect(verdict.flagReasons).toEqual([]);
    }), options);
});

type ChangeRun = (run: RunSubmissionPayload, offset: number) => Partial<RunSubmissionPayload>;
const invalidRuns: [string, string, number, ChangeRun][] = [
  ['impossible damage rate', 'damage_rate_exceeded', 2, (run, n) => {
    const totalDamage = Math.ceil((run.durationSec + 1) * 540) + n;
    const shotsHit = Math.ceil(totalDamage / 13.5);
    return { totalDamage, shotsHit, shotsFired: shotsHit };
  }],
  ['impossible firing rate', 'fire_rate_exceeded', 2, (run, n) => ({ shotsFired: Math.ceil((run.durationSec + 2.5) * 46) + n })],
  ['negative duration', 'duration_invalid', 1, (_, n) => ({ durationSec: -n })],
  ['non-finite duration', 'duration_invalid', 1, (_, n) => ({ durationSec: [NaN, Infinity, -Infinity][n % 3] })],
  ['wave below range', 'wave_out_of_range', 1, (_, n) => ({ wave: 1 - n })],
  ['wave above range', 'wave_exceeds_ceiling', 2, (_, n) => ({ wave: 250 + n })],
  ['checkpoint kill mismatch', 'checkpoint_wave_kills_mismatch', 2, ({ checkpoints: [first, ...rest] }, n) =>
    ({ checkpoints: [{ ...first, kills: first.kills + (n % 2 ? -1 : 1) }, ...rest] })],
  ['checkpoint wave mismatch', 'checkpoint_wave_mismatch', 2, ({ checkpoints: [first, ...rest] }, n) =>
    ({ checkpoints: [{ ...first, wave: first.wave + n }, ...rest] })],
  ['forged checksum', 'telemetry_digest_mismatch', 2, (run, n) =>
    ({ digest: run.digest!.slice(0, n % 64) + 'g' + run.digest!.slice(n % 64 + 1) })],
];
test.each(invalidRuns)('flags %s', async (_, reason, minWave, change) => {
  await fc.assert(fc.asyncProperty(fc.integer({ min: minWave, max: minWave === 1 ? 1 : 10 }),
    fc.integer({ min: 10, max: 45 }), fc.integer({ min: 1, max: 100 }), async (wave, seconds, offset) => {
      const run = await plausibleRun(wave, seconds);
      const verdict = await evaluateRunAntiCheat({ ...run, ...change(run, offset) }, context);
      expect(verdict.trustStatus).toBe('flagged');
      expect(verdict.flagReasons).toContain(reason);
    }), options);
});

test('display names are cleaned and guests get one identity-derived four-digit tag', () => {
  fc.assert(fc.property(fc.string({ maxLength: 60 }), fc.string({ minLength: 2, maxLength: 20, unit: 'grapheme-ascii' }),
    fc.integer({ min: 0, max: 9999 }), (id, name, tag) => {
      const base = name.replace(/[^a-z]/gi, 'a');
      const clean = sanitizeDisplayName(` <${base}>\u0000 `);
      expect(clean).toBe(base);
      expect(sanitizeDisplayName(base.repeat(11))).toBeNull();
      const suffix = String(tag).padStart(4, '0');
      expect(guestTagForId(id)).toMatch(/^\d{4}$/);
      expect(formatGuestDisplayName(`<${base} #${suffix} #${suffix}>`, id)).toBe(`${base.slice(0, 15)}#${guestTagForId(id)}`);
    }), options);
});

test('settings normalize malformed stored values to stable bounded settings', () => {
  const values = fc.oneof(fc.jsonValue(), fc.constantFrom(NaN, -Infinity, Infinity), fc.double());
  fc.assert(fc.property(values, values, fc.integer({ min: 0, max: 10 }), (numeric, toggle, length) => {
    const raw = { sensitivity: numeric, mouseDpi: numeric, deathSoundVolume: numeric, deathSoundEnabled: toggle,
      crosshairColor: '#' + 'a'.repeat(length), graphicsQuality: toggle };
    const settings = sanitizeSettings(raw as Partial<GameSettings>);
    expect(sanitizeSettings(settings)).toEqual(settings);
    expect(settings.sensitivity).toBeGreaterThanOrEqual(0.05);
    expect(settings.sensitivity).toBeLessThanOrEqual(30);
    expect(settings.mouseDpi).toBeGreaterThanOrEqual(100);
    expect(settings.mouseDpi).toBeLessThanOrEqual(12800);
    expect(settings.deathSoundVolume).toBeGreaterThanOrEqual(0);
    expect(settings.deathSoundVolume).toBeLessThanOrEqual(1);
    expect(settings.deathSoundEnabled).toBe(typeof toggle === 'boolean' ? toggle : DEFAULT_SETTINGS.deathSoundEnabled);
    expect(settings.graphicsQuality).toBe(DEFAULT_SETTINGS.graphicsQuality);
    expect(settings.crosshairColor).toBe([3, 4, 6, 8].includes(length) ? raw.crosshairColor : DEFAULT_SETTINGS.crosshairColor);
  }), options);
});
