import fc from 'fast-check';
import { expect, it } from 'vitest';
import { compareReplayCheckpoints as compare, type ReplayCheckpoint } from '../src/engine/replayDivergence';

function checkpoint(tick: number, changes: Partial<ReplayCheckpoint> = {}): ReplayCheckpoint {
  return { tick, stateHash: 0, wave: 0, kills: 0, hp: 100, posX: 0, posY: 0, posZ: 0, ...changes };
}

it('requires a nonempty pair and simultaneous exhaustion for a match', () => {
  expect(compare([], [])).toEqual({ status: 'empty', matched: 0 });
  const recorded = Object.freeze([
    Object.freeze(checkpoint(0)), Object.freeze(checkpoint(0, { wave: 1 })),
    Object.freeze(checkpoint(Number.MAX_SAFE_INTEGER, { stateHash: 0xffffffff, kills: Number.MAX_SAFE_INTEGER })),
  ]);
  expect(compare(recorded, recorded.values())).toEqual({ status: 'match', matched: 3 });
});

it('pairs duplicate ticks in order and resets the one-based occurrence on a new tick', () => {
  const first = checkpoint(0);
  const second = checkpoint(0, { wave: 1 });
  const third = checkpoint(0, { wave: 2 });
  expect(compare([first, second, third], [first, third, second])).toEqual({
    status: 'mismatch', tick: 0, occurrence: 2, matched: 1,
    differences: [{ field: 'wave', expected: 1, observed: 2 }],
  });
  expect(compare([first, second, checkpoint(7)], [first, second, checkpoint(7, { stateHash: 1 })])).toEqual({
    status: 'mismatch', tick: 7, occurrence: 1, matched: 2,
    differences: [{ field: 'stateHash', expected: 0, observed: 1 }],
  });
});

it('reports every differing field in stable order at the first divergence even when hashes match', () => {
  const changed = checkpoint(2, { posZ: -3, hp: 99.99, wave: 3, kills: 4, posX: 1, posY: 2 });
  expect(compare([checkpoint(2), checkpoint(5)], [changed, checkpoint(5, { stateHash: 9 })])).toEqual({
    status: 'mismatch', matched: 0, tick: 2, occurrence: 1,
    differences: [
      { field: 'wave', expected: 0, observed: 3 },
      { field: 'kills', expected: 0, observed: 4 },
      { field: 'hp', expected: 100, observed: 99.99 },
      { field: 'posX', expected: 0, observed: 1 },
      { field: 'posY', expected: 0, observed: 2 },
      { field: 'posZ', expected: 0, observed: -3 },
    ],
  });
});

it.each([
  { ticks: [0], prefix: 0, next: null, occurrence: 1 },
  { ticks: [0, 3, 9], prefix: 1, next: 9, occurrence: 1 },
  { ticks: [1, 1, 1, 5], prefix: 2, next: 5, occurrence: 3 },
  { ticks: [0, 3, 9], prefix: 2, next: null, occurrence: 1 },
  { ticks: [1, 1], prefix: 1, next: null, occurrence: 2 },
])('detects missing and unexpected checkpoints in $ticks after $prefix matches', ({ ticks, prefix, next, occurrence }) => {
  const full = ticks.map(tick => checkpoint(tick));
  const shorter = full.filter((_, i) => i !== prefix);
  const tick = ticks[prefix];
  const gap = { matched: prefix, tick, occurrence, field: 'tick' };
  expect(compare(full, shorter)).toEqual({ ...gap, status: 'missing', expected: tick, observed: next });
  expect(compare(shorter, full)).toEqual({ ...gap, status: 'unexpected', expected: next, observed: tick });
});

it.each(['hp', 'posX', 'posY', 'posZ'] as const)('rounds %s in signed 1/64 units with ties toward positive infinity', field => {
  const at = (value: number) => [checkpoint(0, { [field]: value })];
  for (const [a, b] of [[-0.5, 0], [-1.5, -1], [0.499, 0], [0.5, 1],
    [-2147483648.5, -2147483648], [2147483647.49, 2147483647]]) {
    expect(compare(at(a / 64), at(b / 64))).toEqual({ status: 'match', matched: 1 });
  }
  for (const [a, b] of [[-0.501, -0.5], [-1.501, -1.5], [0.499, 0.5]]) {
    expect(compare(at(a / 64), at(b / 64))).toEqual({
      status: 'mismatch', matched: 0, tick: 0, occurrence: 1,
      differences: [{ field, expected: a / 64, observed: b / 64 }],
    });
  }
  for (const value of [-2147483648.51 / 64, 2147483647.5 / 64, Number.MAX_VALUE]) {
    expect(compare(at(value), at(value))).toMatchObject({
      status: 'invalid', side: 'expected', field, value, reason: 'int32-overflow',
    });
  }
});

it.each(['tick', 'wave', 'kills', 'stateHash'] as const)('rejects invalid %s even on identical inputs', field => {
  const tooLarge = field === 'stateHash' ? 2 ** 32 : Number.MAX_SAFE_INTEGER + 1;
  for (const value of [-1, 0.5, NaN, Infinity, tooLarge]) {
    const invalid = checkpoint(0, { [field]: value });
    expect(compare([invalid], [invalid])).toMatchObject({
      status: 'invalid', matched: 0, side: 'expected', field, value,
      reason: field === 'stateHash' ? 'uint32' : 'nonnegative-integer',
    });
  }
});

it('rejects nonfinite state before reporting any field differences at that occurrence', () => {
  for (const field of ['hp', 'posX', 'posY', 'posZ']) {
    for (const value of [NaN, Infinity, -Infinity]) {
      const valid = checkpoint(7);
      const invalid = checkpoint(7, { stateHash: 42, [field]: value });
      expect(compare([valid, valid], [valid, invalid])).toEqual({
        status: 'invalid', matched: 1, side: 'observed', tick: 7, occurrence: 2, field, value, reason: 'nonfinite',
      });
    }
  }
});

it('rejects a decreasing tick on either side even at premature EOF', () => {
  const prefix = [checkpoint(0), checkpoint(4), checkpoint(4)];
  const regression = [...prefix, checkpoint(3)];
  const error = {
    status: 'invalid', matched: 3, tick: 3, occurrence: 1, field: 'tick', value: 3,
    reason: 'tick-regression', previousTick: 4,
  };
  expect(compare(regression, prefix)).toEqual({ ...error, side: 'expected' });
  expect(compare([...prefix, checkpoint(6)], regression)).toEqual({ ...error, side: 'observed' });
});

it('reports an earlier missing tick before validating a later payload', () => {
  expect(compare([checkpoint(1)], [checkpoint(2, { hp: NaN })])).toMatchObject({ status: 'missing', tick: 1 });
  expect(compare([], [checkpoint(2, { hp: NaN })])).toMatchObject({ status: 'invalid', side: 'observed', field: 'hp' });
});

it('reads only through the first mismatch and closes both generators', () => {
  const reads = [0, 0];
  const closed = [false, false];
  function* stream(side: number) {
    try {
      reads[side]++;
      yield checkpoint(0);
      reads[side]++;
      yield checkpoint(0, { kills: side });
      throw new Error('read beyond divergence');
    } finally {
      closed[side] = true;
    }
  }
  expect(compare(stream(0), stream(1))).toMatchObject({ status: 'mismatch', matched: 1, tick: 0, occurrence: 2 });
  expect(reads).toEqual([2, 2]);
  expect(closed).toEqual([true, true]);
});

it('finds the earliest changed field and occurrence in seeded ordered streams', () => {
  const entries = fc.array(fc.record({
    gap: fc.integer({ min: 0, max: 2 }),
    stateHash: fc.integer({ min: 0, max: 0xfffffffe }),
    wave: fc.nat(500), kills: fc.nat(5000),
    hp: fc.integer({ min: -100, max: 500 }),
    posX: fc.integer(), posY: fc.integer(), posZ: fc.integer(),
  }), { minLength: 1, maxLength: 60 });
  const fields = fc.constantFrom('tick', 'stateHash', 'wave', 'kills', 'hp', 'posX', 'posY', 'posZ');
  fc.assert(fc.property(entries, fc.nat(), fields, (rows, choice, field) => {
    let tick = 0;
    const expected = rows.map(({ gap, posX, posY, posZ, ...rest }) => {
      tick += gap;
      return { tick, ...rest, posX: posX / 128, posY: posY / 128, posZ: posZ / 128 };
    });
    const selected = choice % expected.length;
    const index = field === 'tick' ? expected.map(row => row.tick).lastIndexOf(expected[selected].tick) : selected;
    const target = expected[index];
    const occurrence = expected.slice(0, index + 1).filter(row => row.tick === target.tick).length;
    const value = target[field] + (['hp', 'posX', 'posY', 'posZ'].includes(field) ? 1 / 64 : 1);
    const observed = expected.slice();
    observed[index] = { ...target, [field]: value };
    if (field === 'tick') {
      expect(compare(expected, observed)).toEqual({
        status: 'missing', matched: index, tick: target.tick, occurrence, field, expected: target.tick, observed: value,
      });
      return;
    }
    expect(compare(expected, observed)).toEqual({
      status: 'mismatch', matched: index, tick: target.tick, occurrence,
      differences: [{ field, expected: target[field], observed: value }],
    });
  }), { seed: 173391, numRuns: 300 });
});

it('closes the first stream if opening the second stream fails', () => {
  let closed = false;
  const expected = {
    [Symbol.iterator]() {
      return {
        next: () => ({ done: true as const, value: undefined }),
        return() {
          closed = true;
          return { done: true as const, value: undefined };
        },
      };
    },
  };
  const observed = { [Symbol.iterator](): never { throw new Error('unavailable'); } };
  expect(() => compare(expected, observed)).toThrow('unavailable');
  expect(closed).toBe(true);
});

it('compares independent values when two streams reuse the same scratch checkpoint', () => {
  const scratch = checkpoint(0);
  function* stream(hp: number) {
    yield Object.assign(scratch, { hp });
  }
  expect(compare(stream(30), stream(20))).toStrictEqual({
    status: 'mismatch', tick: 0, occurrence: 1, matched: 0,
    differences: [{ field: 'hp', expected: 30, observed: 20 }],
  });
});
