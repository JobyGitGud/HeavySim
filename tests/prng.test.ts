import fc from 'fast-check';
import { expect, test } from 'vitest';
import { SeededPrng, type PrngState } from '../src/engine/prng';

const options = { seed: 331286, numRuns: 200 };
const uint32 = fc.integer({ min: 0, max: 0xffffffff });
const invalidWords = [-1, 0.5, 0x100000000, Number.MAX_SAFE_INTEGER, Infinity, -Infinity, NaN];
const words = (rng: SeededPrng, length: number) => Array.from({ length }, () => rng.nextUint32());

test.each([
  {
    seed: 0,
    initialHash: 0x4eec9570,
    stream: [3809008728, 1133695204, 53579671, 2891528803, 139681546, 2203266335, 104831812, 1587294886],
    finalHash: 0x0e34a781,
  },
  {
    seed: 0xffffffff,
    initialHash: 0xff6359dd,
    stream: [835879718, 1921286648, 2356205009, 1885780724, 980451116, 1053911718, 3677392737, 2464361898],
    finalHash: 0x4f406ce3,
  },
])('pins the xoshiro128** stream and little-endian state hashes for seed $seed', vector => {
  const rng = new SeededPrng(vector.seed);
  expect(rng.hashState()).toBe(vector.initialHash);
  expect(words(rng, vector.stream.length)).toEqual(vector.stream);
  expect(rng.hashState()).toBe(vector.finalHash);
});

test('rejects seeds that cannot be stored as uint32 without loss', () => {
  for (const seed of invalidWords) expect(() => new SeededPrng(seed)).toThrow(RangeError);
  expect(new SeededPrng(-0).getSeed()).toBe(0);
});

test('rejects malformed states without replacing any word', () => {
  const rng = new SeededPrng(1);
  const original = rng.getState();
  const invalid: unknown[] = [null, '1234', [0, 0, 0, 0], [1, 2, 3], [1, 2, 3, 4, 5], { ...original, length: 4 }];
  const sparse = original.slice();
  delete sparse[1];
  invalid.push(sparse);
  for (const value of invalidWords) {
    for (let i = 0; i < 4; i++) invalid.push(original.map((word, index) => i === index ? value : word));
  }
  for (const state of invalid) {
    expect(() => rng.setState(state as PrngState)).toThrow(RangeError);
    expect(rng.getState()).toEqual(original);
  }
});

test('clones and detached JSON snapshots resume at the next word', () => {
  fc.assert(fc.property(uint32, fc.integer({ min: 0, max: 500 }), (seed, count) => {
    const rng = new SeededPrng(seed);
    words(rng, count);
    const clone = rng.clone();
    const saved = rng.getState();
    const decoded = JSON.parse(JSON.stringify(saved));
    const restored = new SeededPrng(seed);
    restored.setState(decoded);
    saved.fill(0);
    decoded.fill(0);
    expect(clone.getSeed()).toBe(seed);
    expect(restored.hashState()).toBe(clone.hashState());
    const expected = words(rng, 32);
    expect(words(restored, 32)).toEqual(expected);
    expect(words(clone, 32)).toEqual(expected);
    expect(restored.getState()).toEqual(rng.getState());
  }), options);
});

test('rejects unsupported integer bounds without consuming a draw', () => {
  const rng = new SeededPrng(0);
  const before = rng.getState();
  for (const bound of [-1, 0, 0.5, 1.5, 0x100000001, Number.MAX_SAFE_INTEGER, Infinity, -Infinity, NaN]) {
    expect(() => rng.nextInt(bound)).toThrow(RangeError);
  }
  expect(rng.nextInt(1)).toBe(0);
  expect(rng.getState()).toEqual(before);
});

test('rejection sampling skips the biased tail and supports a full uint32 draw', () => {
  const rng = new SeededPrng(0);
  expect(rng.nextInt(0x80000001)).toBe(1133695204);
  expect(rng.nextInt(0x100000000)).toBe(53579671);
});

test('scaled draws preserve the uint32 sequence and integer bounds', () => {
  fc.assert(fc.property(uint32, fc.integer({ min: 2, max: 0x100000000 }), (seed, bound) => {
    const rng = new SeededPrng(seed);
    const reference = rng.clone();
    expect(rng.nextFloat()).toBe(reference.nextUint32() / 2 ** 32);
    expect(rng.nextSigned()).toBe(reference.nextUint32() / 2 ** 31 - 1);
    expect(rng.nextRange(-4, 10)).toBe(-4 + reference.nextUint32() / 2 ** 32 * 14);
    const bucketCount = 2n ** 32n / BigInt(bound);
    let draw = BigInt(reference.nextUint32());
    while (draw / BigInt(bound) === bucketCount) draw = BigInt(reference.nextUint32());
    expect(rng.nextInt(bound)).toBe(Number(draw % BigInt(bound)));
    expect(rng.getState()).toEqual(reference.getState());
  }), options);
});

test('finite increasing bounds yield finite half-open draws even at floating-point extremes', () => {
  const finite = fc.double({ noNaN: true, noDefaultInfinity: true });
  fc.assert(fc.property(uint32, finite, finite, (seed, a, b) => {
    const rng = new SeededPrng(seed);
    const lo = Math.min(a, b);
    const hi = Math.max(a, b);
    if (lo === hi) return;
    const value = rng.nextRange(lo, hi);
    expect(value >= lo && value < hi).toBe(true);
    const expected = new SeededPrng(seed);
    expected.nextUint32();
    expect(rng.getState()).toEqual(expected.getState());
  }), {
    ...options,
    examples: [
      [0, -Number.MAX_VALUE, Number.MAX_VALUE],
      [0, 1, 1 + Number.EPSILON],
      [0, -Number.MIN_VALUE, 0],
      [0, -1 - Number.EPSILON, -1],
    ],
  });
});

test('non-finite or collapsed range requests leave the sequence untouched', () => {
  const rng = new SeededPrng(123);
  const before = rng.getState();
  for (const value of [Infinity, -Infinity, NaN]) {
    expect(() => rng.nextRange(value, 1)).toThrow(RangeError);
    expect(() => rng.nextRange(0, value)).toThrow(RangeError);
  }
  expect(rng.nextRange(5, 5)).toBe(5);
  expect(rng.nextRange(5, 4)).toBe(5);
  expect(rng.getState()).toEqual(before);
});

test('in-place shuffling is a deterministic permutation', () => {
  expect(new SeededPrng(42).shuffleInPlace([0, 1, 2, 3, 4, 5, 6, 7])).toEqual([1, 7, 3, 0, 5, 2, 6, 4]);
  fc.assert(fc.property(uint32, fc.array(fc.integer()), (seed, values) => {
    const input = values.slice();
    const rng = new SeededPrng(seed);
    expect(rng.shuffleInPlace(input)).toBe(input);
    expect(input).toEqual(new SeededPrng(seed).shuffleInPlace(values.slice()));
    expect(input.sort()).toEqual(values.slice().sort());
  }), options);
});
