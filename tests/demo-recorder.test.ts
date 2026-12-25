import fc from 'fast-check';
import { expect, test } from 'vitest';
import {
  CURRENT_MAP_VERSION, CURRENT_SIM_VERSION, DEMO_LIMITS, DEMO_TICK_RATE,
  computeDemoRollingHash, decodeDemoBinary, encodeDemoBinary,
} from '../src/engine/demoFormat';
import { DemoReader, DemoRecorder } from '../src/engine/demoRecorder';
import type { DemoArchive, DemoCheckpoint, DemoTickInput } from '../src/types';

const start = { seed: 0x12345678, createdAtMs: 0 };
const sample = { buttons: 511, yaw: 1.23, pitch: -1.23 };
const checkpoint: DemoCheckpoint = {
  tick: 1, stateHash: 0xffffffff, wave: 0, kills: 1, hp: 99.51, posX: -1 / 128, posY: 1 / 128, posZ: 0,
};

function recorded(): DemoArchive {
  const recorder = new DemoRecorder();
  recorder.start(start);
  recorder.recordTick(sample);
  recorder.recordCheckpoint(checkpoint);
  return recorder.finalize();
}

test('recording is explicit and reusing buffers cannot overwrite finalized data', () => {
  const recorder = new DemoRecorder(1);
  const inactive = () => {
    expect(recorder.isRecording()).toBe(false);
    expect(() => recorder.recordTick(sample)).toThrow();
    expect(() => recorder.recordCheckpoint(checkpoint)).toThrow();
    expect(() => recorder.finalize()).toThrow();
  };
  inactive();
  recorder.start(start);
  expect(recorder.isRecording()).toBe(true);
  recorder.recordTick(sample);
  const tickHash = recorder.getRollingHash();
  recorder.recordCheckpoint(checkpoint);
  expect(recorder.getRollingHash()).toBe(tickHash);
  const first = recorder.finalize();
  inactive();
  recorder.start({ seed: 0 });
  expect(recorder.getTickCount()).toBe(0);
  for (let i = 0; i < 257; i++) recorder.recordTickQuantized(i, -i, i);
  const second = recorder.finalize();
  expect(second.tickCount).toBe(257);
  expect(second.checkpoints).toHaveLength(0);
  expect(second.yawMicroRad[256]).toBe(-256);
  expect(first).toStrictEqual(recorded());
  expect(first.checkpoints[0]).toStrictEqual({ ...checkpoint, hp: 99.515625, posX: 0, posY: 1 / 64 });
});

test('invalid initial capacities cannot silently drop ticks', () => {
  for (const value of [NaN, Infinity, -1, 0.5]) expect(() => new DemoRecorder(value)).toThrow();
});

test('an invalid restart cannot overwrite a valid recording', () => {
  const recorder = new DemoRecorder();
  recorder.start(start);
  recorder.recordTick(sample);
  const before = recorder.getRollingHash();
  const invalid = [
    { demoFormat: 2 }, { tickRate: 0 }, { tickRate: 1001 }, { tickRate: 0.5 }, { tickRate: 120 },
    ...[-1, 0.5, NaN, Infinity, 2 ** 32].map(seed => ({ seed })),
    ...[-1, 0.5, NaN, Infinity, 2 ** 53].map(createdAtMs => ({ createdAtMs })),
    ...['simVersion', 'mapVersion'].flatMap(key => ['', '  '].map(value => ({ [key]: value }))),
    ...['simVersion', 'mapVersion', 'runId', 'playerName'].flatMap(key =>
      ['\ud800', '🚀'.repeat(33), 'x'.repeat(129), 1].map(value => ({ [key]: value }))),
  ];
  for (const patch of invalid) {
    expect(() => recorder.start({ ...start, ...patch })).toThrow();
    expect(recorder.getTickCount()).toBe(1);
    expect(recorder.getRollingHash()).toBe(before);
  }
  expect(recorder.finalize().buttons[0]).toBe(511);
});

test('rejects reserved bits, fractional, nonfinite or overflowing tick data before changing the stream', () => {
  const recorder = new DemoRecorder(64);
  recorder.start(start);
  const before = recorder.getRollingHash();
  for (const value of [NaN, Infinity, -Infinity, 2 ** 32, -1, 0.5, 512, 65535]) {
    expect(() => recorder.recordTick({ ...sample, buttons: value })).toThrow();
    expect(() => recorder.recordTickQuantized(value, 0, 0)).toThrow();
  }
  for (const value of [NaN, Infinity, -Infinity]) {
    expect(() => recorder.recordTick({ ...sample, yaw: value })).toThrow();
    expect(() => recorder.recordTick({ ...sample, pitch: value })).toThrow();
  }
  for (const value of [NaN, Infinity, 0.5, 2 ** 32, -3141594, 3141594]) {
    expect(() => recorder.recordTickQuantized(0, value, 0)).toThrow();
    expect(() => recorder.recordTickQuantized(0, 0, value)).toThrow();
  }
  expect(() => recorder.recordTickQuantized(0, 0, 1570797)).toThrow();
  expect(recorder.getTickCount()).toBe(0);
  expect(recorder.getRollingHash()).toBe(before);
});

test('rejects invalid checkpoint fields, future and regressing ticks without truncation', () => {
  const recorder = new DemoRecorder();
  recorder.start(start);
  recorder.recordTick(sample);
  for (const field of ['tick', 'stateHash', 'wave', 'kills']) {
    for (const value of [-1, 0.5, NaN, Infinity, 2 ** 32]) {
      expect(() => recorder.recordCheckpoint({ ...checkpoint, [field]: value })).toThrow();
    }
  }
  for (const field of ['hp', 'posX', 'posY', 'posZ']) {
    for (const value of [NaN, Infinity, 2 ** 25, -(2 ** 25) - 1 / 64]) {
      expect(() => recorder.recordCheckpoint({ ...checkpoint, [field]: value })).toThrow();
    }
  }
  expect(() => recorder.recordCheckpoint({ ...checkpoint, tick: 2 })).toThrow();
  recorder.recordCheckpoint(checkpoint);
  expect(() => recorder.recordCheckpoint({ ...checkpoint, tick: 0 })).toThrow();
  expect(recorder.finalize().checkpoints).toHaveLength(1);
});

test('reader and encoder reject invalid archives and stale rolling hashes', () => {
  const a = recorded();
  const invalid: DemoArchive[] = [
    ...[NaN, -1, 0.5, 2, DEMO_LIMITS.MAX_TICKS + 1].map(tickCount => ({ ...a, tickCount })),
    { ...a, buttons: new Uint16Array([512]) },
    { ...a, yawMicroRad: new Int32Array([3141594]) },
    { ...a, pitchMicroRad: new Int32Array([-1570797]) },
    { ...a, yawMicroRad: new Int32Array([12]) },
    { ...a, rollingHash: 0x100000000 },
    { ...a, rollingHash: a.rollingHash + 1 },
    { ...a, checkpoints: [{ ...checkpoint, tick: 2 }] },
    { ...a, checkpoints: [checkpoint, { ...checkpoint, tick: 0 }] },
    { ...a, checkpoints: [{ ...checkpoint, tick: 0.5 }] },
    { ...a, checkpoints: [{ ...checkpoint, wave: 2 ** 32 }] },
    { ...a, checkpoints: [{ ...checkpoint, posX: Infinity }] },
    { ...a, checkpoints: Array(DEMO_LIMITS.MAX_CHECKPOINTS + 1).fill(checkpoint) },
    ...[{ demoFormat: 2 }, { simVersion: '\ud800' }, { mapVersion: ' ' }, { seed: -1 },
      { createdAtMs: 2 ** 53 }, { tickRate: 0 }].map(patch => ({ ...a, header: { ...a.header, ...patch } })),
  ];
  for (const archive of invalid) {
    expect(() => new DemoReader(archive)).toThrow();
    expect(() => encodeDemoBinary(archive)).toThrow();
  }
});

test('reader isolates verified data and never advances for invalid seeks or failed output writes', () => {
  const a = recorded();
  const reader = new DemoReader(a);
  const header = reader.getHeader();
  header.mapVersion = 'changed';
  a.header.seed = 0;
  a.buttons[0] = 0;
  a.pitchMicroRad[0] = 12;
  a.yawMicroRad[0] = 1;
  a.checkpoints[0].wave = 42;
  a.checkpoints.length = 0;
  a.tickCount = 0;
  a.rollingHash = 0;
  expect(reader.getHeader()).toEqual(recorded().header);
  expect(reader.getRollingHash()).toBe(recorded().rollingHash);
  expect(reader.getCheckpoints()).toStrictEqual(recorded().checkpoints);
  expect(reader.getCheckpointAtTick(1)).toStrictEqual(recorded().checkpoints[0]);
  expect(Reflect.set(reader.getCheckpoints()[0], 'wave', 36)).toBe(false);
  expect(Reflect.set(reader.getCheckpoints(), 'length', 0)).toBe(false);
  for (const tick of [-1, NaN, Infinity, 0.5, 2]) {
    expect(() => reader.seekTick(tick)).toThrow();
    expect(reader.readTickAt(tick)).toBeNull();
  }
  expect(() => reader.readNextTick(Object.freeze({ ...sample }))).toThrow();
  expect(reader.getCursor()).toBe(0);
  const out = { buttons: 0, yaw: 0, pitch: 0 };
  expect(reader.readNextTick(out)).toBe(out);
  expect(out).toEqual(sample);
  expect(reader.hasMoreTicks()).toBe(false);
  expect(reader.readNextTick()).toBeNull();
  reader.reset();
  expect(reader.remainingTicks()).toBe(1);
});

test('random access and checkpoint lookup select the last recorded occurrence at or before a tick', () => {
  fc.assert(fc.property(
    fc.array(fc.nat(2), { minLength: 1, maxLength: 50 }),
    (gaps) => {
      const recorder = new DemoRecorder(1);
      recorder.start(start);
      for (const [wave, gap] of gaps.entries()) {
        for (let i = 0; i < gap; i++) recorder.recordTickQuantized(recorder.getTickCount(), 0, 0);
        recorder.recordCheckpoint({ ...checkpoint, tick: recorder.getTickCount(), wave });
      }
      const a = recorder.finalize();
      const reader = new DemoReader(a);
      const descending = a.checkpoints.slice().reverse();
      for (let tick = 0; tick <= a.tickCount; tick++) {
        expect(reader.getCheckpointAtTick(tick)).toStrictEqual(descending.find(cp => cp.tick === tick) ?? null);
        expect(reader.findNearestCheckpointAtOrBefore(tick)).toStrictEqual(descending.find(cp => cp.tick <= tick) ?? null);
        reader.seekTick(tick);
        const out: DemoTickInput = { ...sample };
        expect(reader.readTickAt(tick, out)).toEqual(tick === a.tickCount ? null : { buttons: tick, yaw: 0, pitch: 0 });
        expect(reader.getCursor()).toBe(tick);
      }
    }), { numRuns: 80, seed: 33123 });
});

test('only supported versions at 200 Hz qualify for simulation', () => {
  const a = recorded();
  const current = new DemoReader(a);
  expect(current.getCompatibility()).toMatchObject({ isFullyCurrent: true, canSimulate: true });
  expect(current.getPlaybackHeader()).toStrictEqual(a.header);
  for (const [simVersion, mapVersion, tickRate] of [
    ['older', CURRENT_MAP_VERSION, DEMO_TICK_RATE],
    [CURRENT_SIM_VERSION, 'earlier', DEMO_TICK_RATE],
    [CURRENT_SIM_VERSION, CURRENT_MAP_VERSION, 120],
  ] as const) {
    const header = { ...a.header, simVersion, mapVersion, tickRate };
    const rollingHash = computeDemoRollingHash(header, a.tickCount, a.buttons, a.yawMicroRad, a.pitchMicroRad);
    const result = decodeDemoBinary(encodeDemoBinary({ ...a, header, rollingHash }));
    if (!result.ok) throw new Error(result.message);
    const reader = new DemoReader(result.archive);
    expect(reader.getCompatibility()).toMatchObject({ isFullyCurrent: false, canSimulate: false });
    expect(() => reader.getPlaybackHeader()).toThrow(RangeError);
    expect(reader.getHeader()).toStrictEqual(header);
    expect(reader.getCompatibility([simVersion], [mapVersion]).canSimulate).toBe(tickRate === 200);
    if (tickRate === 200) {
      expect(reader.getPlaybackHeader([simVersion], [mapVersion])).toStrictEqual(header);
    } else {
      expect(() => reader.getPlaybackHeader([simVersion], [mapVersion])).toThrow(RangeError);
    }
  }
});

test('a recording step exposes exactly the angles and buttons the reader will deliver', () => {
  const recorder = new DemoRecorder(0);
  recorder.start(start);
  const canonical = { buttons: -1, yaw: 0, pitch: 0 };
  const input = { buttons: 129, yaw: 1.2345678, pitch: Math.PI };
  recorder.recordTick(input, canonical);
  expect(input.yaw).toBe(1.2345678);
  expect(canonical).toStrictEqual({ buttons: 129, yaw: 1.234568, pitch: 1.570796 });
  const inPlace = { buttons: -0, yaw: -Math.PI, pitch: -0 };
  recorder.recordTick(inPlace, inPlace);
  expect(inPlace.buttons).toBe(0);
  expect(inPlace.pitch).toBe(0);
  const reader = new DemoReader(recorder.finalize());
  expect(reader.readNextTick()).toStrictEqual(canonical);
  expect(reader.readNextTick()).toStrictEqual(inPlace);
});

test('metadata is stored without changing the simulation hash and checkpoint count is bounded', () => {
  const recorder = new DemoRecorder();
  recorder.start({ ...start, runId: 'another', playerName: 'tester', createdAtMs: 2 ** 48 });
  recorder.recordTick(sample);
  for (let i = 0; i < DEMO_LIMITS.MAX_CHECKPOINTS; i++) recorder.recordCheckpoint(checkpoint);
  expect(() => recorder.recordCheckpoint(checkpoint)).toThrow();
  const a = recorder.finalize();
  expect(a.rollingHash).toBe(recorded().rollingHash);
  const result = decodeDemoBinary(encodeDemoBinary(a));
  if (!result.ok) throw new Error(result.message);
  expect(result.archive.header).toStrictEqual(a.header);
  expect(result.archive.checkpoints.length).toBe(DEMO_LIMITS.MAX_CHECKPOINTS);
});

test('the reader and encoder use the same tick values they verified', () => {
  const changing = () => {
    const a = recorded();
    Object.defineProperty(a.checkpoints[0], 'tick', {
      get() {
        a.buttons[0] = 0;
        return 1;
      },
    });
    return a;
  };
  expect(() => new DemoReader(changing())).toThrow(/rolling hash/);
  expect(() => encodeDemoBinary(changing())).toThrow(/rolling hash/);
});

test('zero-valued unsigned metadata and seeks are identical before and after binary storage', () => {
  const recorder = new DemoRecorder();
  recorder.start({ seed: -0, createdAtMs: -0 });
  const a = recorder.finalize();
  const unsigned = { ...a, tickCount: -0, header: { ...a.header, seed: -0, createdAtMs: -0 } };
  const decoded = decodeDemoBinary(encodeDemoBinary(unsigned));
  expect(decoded).toStrictEqual({ ok: true, archive: a });
  const reader = new DemoReader(unsigned);
  reader.seekTick(-0);
  expect(reader.getHeader()).toStrictEqual(a.header);
  expect(reader.getTickCount()).toBe(0);
  expect(reader.getCursor()).toBe(0);
  expect(reader.remainingTicks()).toBe(0);
});
