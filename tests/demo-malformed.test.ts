import fc from 'fast-check';
import { expect, test } from 'vitest';
import {
  DEMO_LIMITS, decodeBase64Url, decodeDemoBase64Url, decodeDemoBinary, encodeBase64Url,
  encodeDemoBinary, fnv1aUpdateBytes, type DemoDecodeErrorCode,
} from '../src/engine/demoFormat';
import { DemoRecorder } from '../src/engine/demoRecorder';

const offsets = {
  format: 4, rate: 6, createdAtMs: 12, simVersion: 20, mapVersion: 22,
  runId: 24, playerName: 25, ticks: 26, checkpoints: 30, hash: 34, stream: 38,
};

function payload(buttons: number[] = [], checkpointTicks: number[] = []): Uint8Array {
  const recorder = new DemoRecorder(64);
  recorder.start({ seed: 1, simVersion: 's', mapVersion: 'm', createdAtMs: 0 });
  for (const mask of buttons) recorder.recordTickQuantized(mask, 0, 0);
  for (const tick of checkpointTicks) {
    recorder.recordCheckpoint({ tick, stateHash: 1, wave: 1, kills: 0, hp: 0, posX: 0, posY: 0, posZ: 0 });
  }
  return encodeDemoBinary(recorder.finalize()).slice(0, -4);
}

function seal(body: Uint8Array): Uint8Array {
  const bytes = new Uint8Array(body.length + 4);
  bytes.set(body);
  new DataView(bytes.buffer).setUint32(body.length, fnv1aUpdateBytes(body), true);
  return bytes;
}

function replace(body: Uint8Array, offset: number, length: number, ...bytes: number[]) {
  return new Uint8Array([...body.slice(0, offset), ...bytes, ...body.slice(offset + length)]);
}

function withUint32(body: Uint8Array, offset: number, value: number) {
  const next = body.slice();
  new DataView(next.buffer).setUint32(offset, value, true);
  return next;
}

function reject(body: Uint8Array, code?: DemoDecodeErrorCode) {
  const bytes = seal(body);
  const direct = decodeDemoBinary(bytes);
  expect(direct).toMatchObject(code ? { ok: false, code } : { ok: false });
  expect(decodeDemoBase64Url(encodeBase64Url(bytes))).toStrictEqual(direct);
}

test('rejects nonminimal varints in the header, tick stream and checkpoints', () => {
  reject(replace(payload(), offsets.simVersion, 1, 0x81, 0));
  reject(replace(payload([1]), offsets.stream + 1, 1, 0x81, 0));
  reject(replace(payload([], [0]), offsets.stream, 1, 0x80, 0));
});

test('rejects redundant button and angle updates and adjacent runs', () => {
  for (const op of [1, 2, 4]) reject(replace(payload([0]), offsets.stream, 1, op, 0));
  reject(replace(payload([1]), offsets.stream, 2, 7, 1, 0, 0));
  reject(replace(payload([0, 0]), offsets.stream, 1, 0x81, 0x81));
});

test('rejects unsafe millisecond timestamps and blank v1 versions even with matching hashes', () => {
  reject(withUint32(payload(), offsets.createdAtMs + 4, 0x20_0000));
  reject(withUint32(replace(payload(), offsets.simVersion + 1, 1, 32), offsets.hash, 0x010cad78));
  reject(withUint32(replace(payload(), offsets.mapVersion + 1, 1, 32), offsets.hash, 0xb5de7fd4));
});

test('base64url limits must be safe nonnegative byte counts', () => {
  for (const limit of [NaN, Infinity, -1, 1.5, Number.MAX_SAFE_INTEGER + 1]) {
    expect(decodeBase64Url('AA', limit)).toBeNull();
    expect(decodeBase64Url('', limit)).toBeNull();
  }
});

test('rejects bad types, oversized containers, truncated prefixes and stale checksums', () => {
  expect(decodeDemoBinary(null as unknown as Uint8Array)).toMatchObject({ ok: false, code: 'INVALID_TYPE' });
  expect(decodeDemoBase64Url(null as unknown as string)).toMatchObject({ ok: false, code: 'INVALID_BASE64URL' });
  const max = DEMO_LIMITS.MAX_BINARY_BYTES;
  expect(decodeDemoBinary(new Uint8Array(max + 1))).toMatchObject({ ok: false, code: 'TOO_LARGE' });
  expect(decodeDemoBase64Url('A'.repeat(Math.ceil(max * 4 / 3) + 1))).toMatchObject({ ok: false, code: 'TOO_LARGE' });
  const bytes = seal(payload([0, 1, 1, 1, 2], [0, 2, 5]));
  for (let end = 0; end < bytes.length; end++) expect(decodeDemoBinary(bytes.subarray(0, end)).ok).toBe(false);
  bytes[offsets.stream] ^= 1;
  expect(decodeDemoBinary(bytes)).toMatchObject({ ok: false, code: 'CHECKSUM_MISMATCH' });
});

test('rejects invalid base64url alphabet, padding, lengths and unused bits', () => {
  for (const value of ['A', 'AAAAA', 'AA=', 'AA==', 'A!', 'A+', 'A/', 'A ', 'AA\n', 'Aä', 'AAä', 'AAAä', 'AB', 'AAB']) {
    expect(decodeBase64Url(value)).toBeNull();
    expect(decodeDemoBase64Url(value)).toMatchObject({ ok: false, code: 'INVALID_BASE64URL' });
  }
  expect(decodeBase64Url('AAA', 1)).toBeNull();
  expect(decodeBase64Url('AAA', 2)).toEqual(new Uint8Array(2));
});

test('validates v1 header boundaries and UTF-8 before decoding ticks', () => {
  const body = payload([1]);
  reject(replace(body, 0, 1, 0), 'INVALID_MAGIC');
  reject(replace(body, offsets.format, 2, 2, 0), 'UNSUPPORTED_FORMAT_VERSION');
  for (const rate of [0, 1001]) reject(replace(body, offsets.rate, 2, rate & 255, rate >> 8), 'INVALID_TICK_RATE');
  for (const offset of [offsets.simVersion, offsets.mapVersion]) reject(replace(body, offset, 2, 0), 'INVALID_STRING');
  for (const offset of [offsets.simVersion, offsets.mapVersion, offsets.runId, offsets.playerName]) {
    const width = 1 + body[offset];
    reject(replace(body, offset, width, 3, 0xed, 0xa0, 0x80), 'INVALID_STRING');
    reject(replace(body, offset, width, 0x81, 1, ...Array(129).fill(65)), 'INVALID_STRING');
  }
});

test('bounds declared counts before allocation and detects missing or extra records', () => {
  const body = payload();
  reject(withUint32(body, offsets.ticks, DEMO_LIMITS.MAX_TICKS + 1), 'TICK_COUNT_EXCEEDS_LIMIT');
  reject(withUint32(body, offsets.checkpoints, DEMO_LIMITS.MAX_CHECKPOINTS + 1), 'CHECKPOINT_COUNT_EXCEEDS_LIMIT');
  reject(withUint32(body, offsets.checkpoints, DEMO_LIMITS.MAX_CHECKPOINTS), 'TRUNCATED_DATA');
  reject(withUint32(payload([0]), offsets.ticks, DEMO_LIMITS.MAX_TICKS), 'TRUNCATED_DATA');
  reject(replace(body, offsets.stream, 0, 0x81), 'TRAILING_DATA');
  reject(withUint32(payload([1]), offsets.hash, 0), 'ROLLING_HASH_MISMATCH');
  reject(replace(payload([], [0]), offsets.stream, 1, 1), 'INVALID_CHECKPOINT');
  const regression = payload([1], [1, 1]);
  regression[payload([1], [1]).length] = 0;
  reject(regression, 'INVALID_CHECKPOINT');
  reject(payload([], [0]).slice(0, -1), 'TRUNCATED_DATA');
});

test('rejects invalid opcodes, varint overflow, out-of-range deltas and run lengths', () => {
  const body = payload([0]);
  const tick = (...bytes: number[]) => replace(body, offsets.stream, 1, ...bytes);
  for (const op of [0, 8, 16, 32, 64]) reject(tick(op), 'INVALID_OPCODE');
  for (const op of [1, 2, 4, 0x80]) {
    reject(tick(op, 0x80), 'INVALID_VARINT');
    reject(tick(op, 0xff, 0xff, 0xff, 0xff, 0x10), 'INVALID_VARINT');
  }
  reject(tick(1, 0x80, 4), 'INVALID_BUTTON_MASK');
  for (const op of [2, 4]) reject(tick(op, 0xff, 0xff, 0xff, 0xff, 0x0f), 'ANGLE_OUT_OF_RANGE');
  for (const length of [0, 1, 127]) reject(tick(0x80, length), 'INVALID_VARINT');
  reject(tick(0x82), 'TICK_STREAM_OVERFLOW');
  reject(tick(0x80, 0xff, 0xff, 0xff, 0xff, 0x0f), 'TICK_STREAM_OVERFLOW');
  reject(withUint32(body, offsets.ticks, 2), 'TICK_STREAM_UNDERFLOW');
});

test('arbitrary inputs and checksummed mutations either fail cleanly or round-trip byte for byte', () => {
  const original = withUint32(payload([0, 1, 1, 0, 511, 511, 511, 2], [0, 3, 3, 8]), offsets.createdAtMs, 1);
  const mutation = fc.tuple(fc.integer({ min: 4, max: original.length - 1 }), fc.integer({ min: 1, max: 255 }));
  fc.assert(fc.property(
    fc.uint8Array({ maxLength: 512, size: 'max' }),
    fc.string({ maxLength: 96, size: 'max' }),
    fc.array(mutation, { minLength: 1, maxLength: 5 }),
    (junk, text, changes) => {
      const body = original.slice();
      for (const [index, mask] of changes) body[index] ^= mask;
      for (const bytes of [junk, seal(body)]) {
        const result = decodeDemoBinary(bytes);
        expect(decodeDemoBase64Url(encodeBase64Url(bytes))).toStrictEqual(result);
        if (result.ok) expect(encodeDemoBinary(result.archive)).toStrictEqual(bytes);
      }
      const decoded = decodeBase64Url(text);
      if (decoded) expect(encodeBase64Url(decoded)).toBe(text);
      else expect(decodeDemoBase64Url(text)).toMatchObject({ ok: false, code: 'INVALID_BASE64URL' });
    }
  ), { seed: 330205, numRuns: 256 });
});
