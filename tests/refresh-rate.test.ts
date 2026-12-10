import { expect, it } from 'vitest';
import fc from 'fast-check';
import {
  computeFpsStatusLevel, effectiveRefreshCapHz, FramePacer, RefreshRateDetector,
  SELECTABLE_REFRESH_RATES, snapDetectedRefreshRate, STANDARD_REFRESH_RATES, type RefreshRateSetting,
} from '../src/engine/refreshRate';
import { readRefreshRate, sanitizeSettings } from '../src/ui/settingsStore';

const propertyOptions = { seed: 73091, numRuns: 200 };

it('loads existing settings with automatic refresh pacing', () => {
  expect(sanitizeSettings({}).refreshRate).toBe('auto');
});

it('snaps common timings, handles invalid rates and respects snap boundaries', () => {
  for (const standard of STANDARD_REFRESH_RATES) expect(snapDetectedRefreshRate(standard)).toBe(standard);
  for (const [raw, expected] of [[59.94, 60], [119.88, 120], [143.8, 144], [164.9, 165],
    [239.8, 240], [359.5, 360], [56, 60], [55.9, 56], [127.2, 120], [127.3, 127],
    [1, 24], [1000, 540], [NaN, 60], [Infinity, 60], [0, 60], [-1, 60]]) {
    expect(snapDetectedRefreshRate(raw)).toBe(expected);
  }
  fc.assert(fc.property(fc.double(), raw => {
    const hz = snapDetectedRefreshRate(raw);
    return Number.isInteger(hz) && hz >= 24 && hz <= 540;
  }), propertyOptions);
});

it.each([60, 120, 144, 165, 240, 360])('detects %i Hz through jitter and dropped frames', hz => {
  const detector = new RefreshRateDetector();
  for (let i = 0; i < 90; i++) {
    for (const invalid of [NaN, Infinity, 1.5, 101]) detector.sample(invalid);
    const delta = (1000 / hz) * (i % 5 === 0 ? 2 : 1 + 0.01 * Math.sin(i));
    const detectedHz = detector.sample(delta);
    expect(detector.hasDetection()).toBe(i >= 11);
    expect(detectedHz).toBe(i >= 11 ? hz : 60);
  }
});

it('averages the two middle intervals before converting to Hz', () => {
  const detector = new RefreshRateDetector();
  for (const interval of [20, 25]) {
    for (let i = 0; i < 6; i++) detector.sample(interval);
  }
  expect(detector.getDetectedHz()).toBe(44);
});

it('adapts to display changes and clears old samples on reset', () => {
  const detector = new RefreshRateDetector();
  for (const hz of [60, 144]) {
    for (let i = 0; i < 30; i++) detector.sample(1000 / hz);
    expect(detector.getDetectedHz()).toBe(hz);
  }
  detector.reset();
  expect(detector.getDetectedHz()).toBe(60);
  expect(detector.hasDetection()).toBe(false);
  for (let i = 0; i < 12; i++) detector.sample(100);
  expect(detector.getDetectedHz()).toBe(24);
});

function countRendered(monitor: number, cap: RefreshRateSetting, seconds: number, jitterMs = 0): number {
  const pacer = new FramePacer();
  let count = 0;
  for (let frame = 0; frame < monitor * seconds; frame++) {
    const now = frame * 1000 / monitor + Math.sin(frame) * jitterMs;
    if (pacer.shouldRender(now, cap)) count++;
  }
  return count;
}

it('retains phase between renders and accepts every vsync at or below the selected rate', () => {
  expect(countRendered(144, 60, 10)).toBe(600);
  expect(countRendered(60, 60, 10, 0.7)).toBe(600);
  expect(countRendered(60, 240, 10, 0.7)).toBe(600);
  fc.assert(fc.property(fc.integer({ min: 60, max: 360 }), fc.constantFrom(...SELECTABLE_REFRESH_RATES),
    (monitor, cap) => countRendered(monitor, 'auto', 4) === monitor * 4
      && Math.abs(countRendered(monitor, cap, 4) - 4 * Math.min(monitor, cap)) <= 1), propertyOptions);
});

it('reanchors after a stall, reset, or automatic pacing', () => {
  const pacer = new FramePacer();
  expect(pacer.shouldRender(0, 60)).toBe(true);
  expect(pacer.shouldRender(1500, 60)).toBe(true);
  expect(pacer.shouldRender(1501, 60)).toBe(false);
  expect(pacer.shouldRender(1502, 'auto')).toBe(true);
  expect(pacer.shouldRender(1503, 60)).toBe(true);
  pacer.reset();
  expect(pacer.shouldRender(1504, 60)).toBe(true);
});

it('sanitizes stored refresh rates without coercing arbitrary objects', () => {
  const storedRate = (value: unknown) => sanitizeSettings({ refreshRate: value as RefreshRateSetting }).refreshRate;
  for (const hz of SELECTABLE_REFRESH_RATES) {
    expect(storedRate(hz)).toBe(hz);
    expect(storedRate(` ${hz} `)).toBe(hz);
  }
  expect(readRefreshRate(' AuTo ', 144)).toBe('auto');
  for (const value of [90, '60 Hz', [144], {}, NaN, Infinity, null, Symbol()]) expect(storedRate(value)).toBe('auto');
  fc.assert(fc.property(fc.anything(), value => {
    const numeric = typeof value === 'string' ? Number(value) : value;
    return storedRate(value) === (SELECTABLE_REFRESH_RATES.find(hz => hz === numeric) ?? 'auto');
  }), propertyOptions);
});

it('reports the achievable target and scales low-FPS thresholds', () => {
  expect(effectiveRefreshCapHz('auto', 144)).toBe(144);
  expect(effectiveRefreshCapHz(240, 60)).toBe(60);
  expect(effectiveRefreshCapHz(60, 144)).toBe(60);
  for (const [fps, target, level] of [[-1, 60, 0], [0, 60, 0], [29, 360, 2], [30, 360, 1],
    [54, 360, 1], [55, 360, 0], [54, 60, 0], [11, 24, 2], [12, 24, 1], [22, 24, 0]]) {
    expect(computeFpsStatusLevel(fps, target)).toBe(level);
  }
});
