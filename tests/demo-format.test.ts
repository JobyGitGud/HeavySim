import fc from 'fast-check';
import { expect, test } from 'vitest';
import {
  ANGLE_MICRO_RAD_SCALE, DEMO_BUTTON_MASK, DEMO_LIMITS, clampPitchRadians, computeDemoRollingHash,
  decodeBase64Url, decodeDemoBase64Url, decodeDemoBinary, dequantizeFixedInt32, dequantizeMicroRad,
  encodeBase64Url, encodeDemoBase64Url, encodeDemoBinary, hashDemoState, packDemoButtons,
  quantizeFixedInt32, quantizePitchMicroRad, quantizeYawMicroRad, unpackDemoButtons, wrapYawRadians,
} from '../src/engine/demoFormat';
import { DemoReader, DemoRecorder } from '../src/engine/demoRecorder';
import type { DemoArchive } from '../src/types';

const legacyV1 = 'SFNETQEAyACYutz-NYTBr44BAAADc86yA-mbqgFyAUGCAAAAAQAAAM215zgH_wOyv_8C19-_AYCAAQcA4_7-BbC__wKCAe_Nq4kB_____w_AAZ8B_v___w______D14HZG8';

function roundTrip(archive: DemoArchive) {
  const binary = encodeDemoBinary(archive);
  const encoded = encodeDemoBase64Url(archive);
  expect(decodeBase64Url(encoded)).toStrictEqual(binary);
  expect(decodeDemoBinary(binary)).toStrictEqual({ ok: true, archive });
  expect(decodeDemoBase64Url(encoded)).toStrictEqual({ ok: true, archive });
}

test('v1 preserves historical bytes, extended runs, both angle endpoints and full-width checkpoint fields', () => {
  const result = decodeDemoBase64Url(legacyV1);
  if (!result.ok) throw new Error(result.message);
  const a = result.archive;
  expect(a.header).toStrictEqual({
    demoFormat: 1, simVersion: 'sβ', mapVersion: '雪', seed: 0xfedcba98, tickRate: 200,
    createdAtMs: 1712345678901, runId: 'r', playerName: 'A',
  });
  expect(a.tickCount).toBe(130);
  expect(a.rollingHash).toBe(954709453);
  expect([...a.buttons]).toEqual([...Array(129).fill(511), 0]);
  expect([...a.yawMicroRad]).toEqual([...Array(129).fill(3141593), -3141593]);
  expect([...a.pitchMicroRad]).toEqual([...Array(129).fill(-1570796), 1570796]);
  expect(a.checkpoints).toStrictEqual([{
    tick: 130, stateHash: 0x89abcdef, wave: 1, kills: 0xffffffff,
    hp: 1.5, posX: -1.25, posY: 0x7fffffff / 64, posZ: -0x80000000 / 64,
  }]);
  expect(encodeDemoBase64Url(a)).toBe(legacyV1);
  const recorder = new DemoRecorder(1);
  const reader = new DemoReader(a);
  recorder.start(reader.getHeader());
  while (reader.hasMoreTicks()) recorder.recordTick(reader.readNextTick()!);
  recorder.recordCheckpoint(a.checkpoints[0]);
  expect(encodeDemoBase64Url(recorder.finalize())).toBe(legacyV1);
});

test('angle rounding is stable at half units and on every v1 boundary', () => {
  expect(quantizeYawMicroRad(1.5e-6)).toBe(2);
  expect(quantizeYawMicroRad(-0.5e-6)).toBe(0);
  expect(wrapYawRadians(Math.PI)).toBe(-Math.PI);
  expect(wrapYawRadians(-0)).toBe(0);
  expect(clampPitchRadians(4)).toBe(Math.PI / 2);
  expect(clampPitchRadians(-4)).toBe(-Math.PI / 2);
  fc.assert(fc.property(
    fc.integer({ min: -3141593, max: 3141593 }),
    fc.integer({ min: -1570796, max: 1570796 }),
    fc.double({ noNaN: true, noDefaultInfinity: true }),
    (yaw, pitch, angle) => {
      expect(quantizeYawMicroRad(dequantizeMicroRad(yaw))).toBe(yaw);
      expect(quantizePitchMicroRad(dequantizeMicroRad(pitch))).toBe(pitch);
      const wrapped = wrapYawRadians(angle);
      expect(wrapped >= -Math.PI && wrapped < Math.PI).toBe(true);
      expect(wrapYawRadians(wrapped)).toBe(wrapped);
      const diff = dequantizeMicroRad(quantizeYawMicroRad(angle)) - wrapped;
      expect(Math.abs(wrapYawRadians(diff))).toBeLessThanOrEqual(0.500001 / ANGLE_MICRO_RAD_SCALE);
    }), { seed: 33001, numRuns: 500 });
});

test('fixed point values round once, normalize signed zero and reject overflow', () => {
  for (const value of [-0x80000000, -1, 0, 1, 0x7fffffff]) {
    expect(quantizeFixedInt32(dequantizeFixedInt32(value, 64), 64)).toBe(value);
  }
  expect(quantizeFixedInt32(-1 / 128, 64)).toBe(0);
  expect(quantizeFixedInt32(1 / 128, 64)).toBe(1);
  expect(hashDemoState([-0, 1])).toBe(hashDemoState([0, 1]));
  for (const value of [NaN, Infinity, -Infinity, Number.MAX_VALUE, 0x80000000 / 64, -0x80000001 / 64]) {
    expect(() => quantizeFixedInt32(value, 64)).toThrow();
    if (!Number.isFinite(value)) expect(() => hashDemoState([value])).toThrow();
  }
  for (const scale of [0, -1, Infinity, NaN]) {
    expect(() => quantizeFixedInt32(1, scale)).toThrow();
    expect(() => dequantizeFixedInt32(1, scale)).toThrow();
  }
});

test('all button combinations survive packing into a reused state', () => {
  const out = unpackDemoButtons(0);
  for (let buttons = 0; buttons <= DEMO_BUTTON_MASK; buttons++) {
    expect(unpackDemoButtons(buttons, out)).toBe(out);
    expect(packDemoButtons(out)).toBe(buttons);
  }
});

test('version and optional strings preserve UTF-8 including leading BOM and 128-byte names', () => {
  const recorder = new DemoRecorder();
  recorder.start({
    seed: 0xffffffff, createdAtMs: Number.MAX_SAFE_INTEGER, simVersion: '\ufeffsim',
    mapVersion: '\ufeffmap', playerName: '🚀'.repeat(32), runId: '\ufeffrun',
  });
  roundTrip(recorder.finalize());
});

test('unpadded base64url agrees with the platform encoder and respects byte limits', () => {
  fc.assert(fc.property(fc.uint8Array({ maxLength: 4096, size: 'max' }), bytes => {
    const reference = btoa(String.fromCharCode(...bytes)).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
    expect(encodeBase64Url(bytes)).toBe(reference);
    expect(decodeBase64Url(reference, bytes.length)).toStrictEqual(bytes);
    if (bytes.length) expect(decodeBase64Url(reference, bytes.length - 1)).toBeNull();
  }), { seed: 33002, numRuns: 100 });
});

test('mixed RLE and delta streams round-trip with exact rolling hash and int32 checkpoints', () => {
  const word = fc.integer({ min: 0, max: 0xffffffff });
  const units = fc.integer().map(n => n / 64);
  const run = fc.tuple(fc.integer({ min: 0, max: 511 }), fc.integer({ min: -3141593, max: 3141593 }),
    fc.integer({ min: -1570796, max: 1570796 }), fc.constantFrom(1, 2, 3, 127, 128, 129));
  fc.assert(fc.property(word, fc.array(run, { maxLength: 10 }),
    fc.record({ stateHash: word, wave: word, kills: word, hp: units, posX: units, posY: units, posZ: units }),
    (seed, runs, fields) => {
      const recorder = new DemoRecorder(64);
      recorder.start({ seed, createdAtMs: 0 });
      let tick = 0;
      recorder.recordCheckpoint({ tick, ...fields });
      for (const [buttons, yaw, pitch, count] of runs) {
        for (let i = 0; i < count; i++) recorder.recordTickQuantized(buttons, yaw, pitch);
        tick += count;
        recorder.recordCheckpoint({ tick, ...fields });
      }
      const a = recorder.finalize();
      expect(a.rollingHash).toBe(computeDemoRollingHash(a.header, tick, a.buttons, a.yawMicroRad, a.pitchMicroRad));
      roundTrip(a);
    }), { seed: 33003, numRuns: 100 });
});

test('a full hour of repeated input fits in one extended run', () => {
  const recorder = new DemoRecorder();
  recorder.start({ seed: 0, createdAtMs: 0 });
  for (let i = 0; i < DEMO_LIMITS.MAX_TICKS; i++) recorder.recordTickQuantized(0, 0, 0);
  expect(() => recorder.recordTickQuantized(0, 0, 0)).toThrow();
  const a = recorder.finalize();
  const bytes = encodeDemoBinary(a);
  expect(bytes.length).toBeLessThan(80);
  const decoded = decodeDemoBinary(bytes);
  if (!decoded.ok) throw new Error(decoded.message);
  expect(decoded.archive.tickCount).toBe(720000);
  expect(decoded.archive.rollingHash).toBe(a.rollingHash);
  expect(decoded.archive.buttons.at(-1)).toBe(0);
});

test('the writer accepts exactly 8 MiB and rejects the next byte', () => {
  const recorder = new DemoRecorder(DEMO_LIMITS.MAX_TICKS);
  recorder.start({ seed: 0, createdAtMs: 0, simVersion: 's', mapVersion: 'm' });
  for (let i = 0; i < DEMO_LIMITS.MAX_TICKS; i += 2) {
    recorder.recordTickQuantized(511, 3141593, 1570796);
    recorder.recordTickQuantized(510, -3141593, -1570796);
  }
  const min = -0x80000000 / 64;
  const largest = {
    tick: DEMO_LIMITS.MAX_TICKS, stateHash: 0xffffffff, wave: 0xffffffff, kills: 0xffffffff,
    hp: min, posX: min, posY: min, posZ: min,
  };
  for (let i = 1; i < 12664; i++) recorder.recordCheckpoint(largest);
  recorder.recordCheckpoint({ ...largest, hp: 128 });
  const archive = recorder.finalize();
  const bytes = encodeDemoBinary(archive);
  expect(bytes.length).toBe(DEMO_LIMITS.MAX_BINARY_BYTES);
  const decoded = decodeDemoBinary(bytes);
  if (!decoded.ok) throw new Error(decoded.message);
  expect(decoded.archive.rollingHash).toBe(archive.rollingHash);
  expect(decoded.archive.checkpoints.at(-1)).toStrictEqual(archive.checkpoints.at(-1));
  archive.checkpoints.at(-1)!.hp = 16384;
  expect(() => encodeDemoBinary(archive)).toThrow(/binary byte limit/);
});

test('angle and button helpers reject coercion and reserved input', () => {
  for (const input of ['3.141593', '-3.141593', null, NaN, Infinity]) {
    expect(() => quantizeYawMicroRad(input as number)).toThrow();
  }
  for (const mask of [512, -1, 2 ** 32, 0.5, NaN, Infinity]) {
    expect(() => unpackDemoButtons(mask)).toThrow();
  }
});
