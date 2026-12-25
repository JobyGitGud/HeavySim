import fc from 'fast-check';
import { expect, test } from 'vitest';
import { PlayerPhysics, type PhysicsStepEvents, type PlayerMoveInput } from '../src/engine/physics';
import { ReplayClock, type ReplaySpeed, type ReplayStep } from '../src/engine/replayClock';
import type { MapCollider } from '../src/types';

const options = { tickCount: 400, tickRate: 200, maxTicksPerAdvance: 8 };
const ticks = (count: number) => Array.from({ length: count }, (_, i) => i);

function frames(hz: number): number[] {
  const time = (i: number) => Math.floor(i * 1_000_000 / hz);
  return ticks(hz).map(i => time(i + 1) - time(i));
}

function drain(clock: ReplayClock, step: ReplayStep) {
  let remaining = clock.pendingTicks;
  while (remaining > 0) {
    const consumed = clock.advance(0, step);
    expect(consumed).toBeGreaterThan(0);
    remaining -= consumed;
  }
  expect(clock.pendingTicks).toBe(0);
  expect(clock.advance(0, step)).toBe(0);
}

const schedules = [
  { name: '30 Hz', intervals: frames(30) },
  { name: '60 Hz', intervals: frames(60) },
  { name: '144 Hz', intervals: frames(144) },
  { name: 'irregular frames', intervals: [1, 33_333, 0, 700_000, 6_944, 259_722] },
];

test.each(schedules)('one second at $name yields exactly 200 fixed steps', ({ intervals }) => {
  const clock = new ReplayClock(options);
  const seen: number[] = [];
  const step: ReplayStep = (tick, dt) => {
    expect(dt).toBe(1 / 200);
    seen.push(tick);
  };
  for (const us of intervals) clock.advance(us, step);
  drain(clock, step);
  expect(seen).toEqual(ticks(200));
  expect(clock.finished).toBe(false);
});

test('a stall can reach the end of the recording before the last tick is delivered', () => {
  const clock = new ReplayClock({ ...options, tickCount: 11, maxTicksPerAdvance: 3 });
  const seen: number[] = [];
  const step = (tick: number) => seen.push(tick);
  expect(clock.advance(60_000_000, step)).toBe(3);
  expect(clock.pendingTicks).toBe(8);
  expect(clock.finished).toBe(false);
  expect(clock.advance(0, step)).toBe(3);
  expect(clock.advance(0, step)).toBe(3);
  expect(clock.advance(0, step)).toBe(2);
  expect(clock.finished).toBe(true);
  expect(clock.advance(1_000_000, step)).toBe(0);
  expect(seen).toEqual(ticks(11));
});

test.each([0, 1])('handles exactly %i recorded ticks', tickCount => {
  const clock = new ReplayClock({ ...options, tickCount });
  const seen: number[] = [];
  const step = (tick: number) => seen.push(tick);
  expect(clock.finished).toBe(tickCount === 0);
  expect(clock.advance(4_999, step)).toBe(0);
  expect(clock.advance(1, step)).toBe(tickCount);
  expect(clock.finished).toBe(true);
  expect(clock.advance(5_000, step)).toBe(0);
  expect(seen).toEqual(ticks(tickCount));
});

test('pause freezes whole and partial ticks and speed changes apply only to new time', () => {
  const clock = new ReplayClock({ ...options, maxTicksPerAdvance: 1 });
  const seen: number[] = [];
  const step = (tick: number) => seen.push(tick);
  clock.setSpeed(2);
  expect(clock.advance(8_750, step)).toBe(1);
  clock.pause();
  clock.setSpeed(0.25);
  expect(clock.advance(1_000_000, step)).toBe(0);
  expect(clock.advance(0, step)).toBe(0);
  expect(clock.pendingTicks).toBe(2);
  clock.resume();
  expect(clock.advance(0, step)).toBe(1);
  expect(clock.advance(9_999, step)).toBe(1);
  expect(clock.advance(0, step)).toBe(0);
  expect(clock.advance(1, step)).toBe(1);
  expect(seen).toEqual(ticks(4));
});

test('restart clears queued ticks, fractional time and EOF while retaining speed', () => {
  const clock = new ReplayClock({ ...options, tickCount: 3, maxTicksPerAdvance: 1 });
  const seen: number[] = [];
  const step = (tick: number) => seen.push(tick);
  clock.setSpeed(0.5);
  clock.advance(29_999, step);
  clock.pause();
  clock.restart();
  expect(clock.nextTick).toBe(0);
  expect(clock.advance(9_999, step)).toBe(0);
  expect(clock.advance(20_001, step)).toBe(1);
  drain(clock, step);
  expect(clock.finished).toBe(true);
  clock.restart();
  expect(clock.finished).toBe(false);
  expect(clock.advance(10_000, step)).toBe(1);
  expect(seen).toEqual([0, 0, 1, 2, 0]);
});

test('invalid inputs leave playback unchanged', () => {
  const invalid = [-1, 0.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1];
  for (const key of ['tickCount', 'tickRate', 'maxTicksPerAdvance']) {
    for (const value of key === 'tickCount' ? invalid : [0, ...invalid]) {
      expect(() => new ReplayClock({ ...options, [key]: value })).toThrow(RangeError);
    }
  }
  const clock = new ReplayClock(options);
  const seen: number[] = [];
  const step = (tick: number) => seen.push(tick);
  clock.setSpeed(4);
  clock.advance(1_249, step);
  for (const us of invalid) expect(() => clock.advance(us, step)).toThrow(RangeError);
  for (const speed of [0, -1, 0.3, 1.5, 8, NaN, Infinity, '1']) {
    expect(() => clock.setSpeed(speed as ReplaySpeed)).toThrow(RangeError);
  }
  expect(() => clock.advance(1, null as unknown as ReplayStep)).toThrow(TypeError);
  expect(clock.nextTick).toBe(0);
  expect(clock.advance(1, step)).toBe(1);
  expect(seen).toEqual([0]);
});

test('safe inputs stay exact even when their product exceeds safe integer precision', () => {
  const tickCount = Number.MAX_SAFE_INTEGER;
  const tickRate = tickCount - 1;
  const clock = new ReplayClock({ tickCount, tickRate, maxTicksPerAdvance: 1 });
  const step: ReplayStep = (_, dt) => expect(dt).toBe(1 / tickRate);
  clock.advance(750_000, step);
  expect(clock.pendingTicks).toBe(tickRate - Math.ceil(tickRate / 4) - 1);
  clock.advance(Number.MAX_SAFE_INTEGER, step);
  expect(clock.pendingTicks).toBe(tickCount - 2);
});

test('a callback cannot bypass the budget or rewind a tick in progress', () => {
  const clock = new ReplayClock(options);
  const seen: number[] = [];
  expect(clock.advance(15_000, tick => {
    seen.push(tick);
    expect(() => clock.advance(5_000, () => {})).toThrow();
    expect(() => clock.restart()).toThrow();
    clock.pause();
  })).toBe(1);
  clock.resume();
  drain(clock, tick => seen.push(tick));
  expect(seen).toEqual([0, 1, 2]);
});

test('a thrown step propagates without redelivering its tick or losing later ticks', () => {
  const clock = new ReplayClock(options);
  const seen: number[] = [];
  expect(() => clock.advance(15_000, tick => {
    seen.push(tick);
    throw new Error('step failed');
  })).toThrow('step failed');
  drain(clock, tick => seen.push(tick));
  expect(seen).toEqual([0, 1, 2]);
});

test('partitioning elapsed time preserves the tick sequence and fractional remainder', () => {
  fc.assert(fc.property(
    fc.array(fc.integer({ min: 0, max: 50_000 }), { minLength: 1, maxLength: 25 }),
    fc.constantFrom(0.25, 0.5, 1, 2, 4),
    fc.integer({ min: 1, max: 250 }),
    fc.integer({ min: 1, max: 20 }),
    (intervals, speed, tickRate, maxTicksPerAdvance) => {
      const total = intervals.reduce((sum, us) => sum + us, 0);
      const due = Math.floor(total * speed * tickRate / 1_000_000);
      const untilNext = Math.ceil((due + 1) * 1_000_000 / (speed * tickRate)) - total;
      for (const partition of [intervals, [total]]) {
        const clock = new ReplayClock({ tickCount: due + 2, tickRate, maxTicksPerAdvance });
        const seen: number[] = [];
        const step = (tick: number) => seen.push(tick);
        clock.setSpeed(speed);
        for (const us of partition) expect(clock.advance(us, step)).toBeLessThanOrEqual(maxTicksPerAdvance);
        drain(clock, step);
        expect(seen).toEqual(ticks(due));
        expect(clock.advance(untilNext - 1, step)).toBe(0);
        expect(clock.advance(1, step)).toBe(1);
      }
    }), { seed: 200144, numRuns: 150 });
});

test('clocked movement matches direct PlayerPhysics ticks, jump and landing events and final state', () => {
  const floor: MapCollider[] = [
    { kind: 'box', minX: -2000, maxX: 2000, minY: -64, maxY: 0, minZ: -2000, maxZ: 2000 },
  ];
  const moves: PlayerMoveInput[] = ticks(400).map(tick => ({
    forward: tick < 220 ? 1 : 0,
    right: tick >= 120 ? 1 : 0,
    jumpPressed: tick === 40,
    jumpHeld: tick >= 40 && tick < 60,
    crouch: tick >= 300 && tick < 350,
  }));
  function run(play: (step: ReplayStep) => void) {
    const player = new PlayerPhysics();
    player.reset({ x: 0, y: 0, z: 0, facingYaw: 0 });
    const seen: number[] = [];
    const events: PhysicsStepEvents[] = [];
    play((tick, dt) => {
      seen.push(tick);
      events.push(player.update(dt, moves[tick], 0, false, floor));
    });
    return { seen, events, player };
  }

  const direct = run(step => moves.forEach((_, tick) => step(tick, 1 / 200)));
  expect(direct.events[40].jumped).toBe(true);
  expect(direct.events.some(event => event.landed)).toBe(true);
  const replay = run(step => {
    const clock = new ReplayClock({ ...options, tickCount: moves.length });
    for (const us of frames(144)) clock.advance(us, step);
    clock.pause();
    clock.advance(500_000, step);
    clock.resume();
    clock.setSpeed(2);
    clock.advance(500_000, step);
    drain(clock, step);
    expect(clock.finished).toBe(true);
  });
  expect(replay).toEqual(direct);
});

test('mixed speeds and pauses preserve exact fractional credit and bounded catch-up on every frame', () => {
  const frame = fc.record({
    speed: fc.constantFrom(0.25, 0.5, 1, 2, 4),
    elapsed: fc.oneof(fc.nat(35_000), fc.constantFrom(0, 1, 1249, 4999, 5000, 5001, 2_000_007)),
    paused: fc.boolean(),
  });
  fc.assert(fc.property(
    fc.array(frame, { minLength: 30, maxLength: 90, size: 'max' }),
    fc.integer({ min: 1, max: 32 }),
    (frames, budget) => {
      const tickCount = 20_000;
      const clock = new ReplayClock({ tickCount, tickRate: 200, maxTicksPerAdvance: budget });
      let quarterMicros = 0;
      let delivered = 0;
      const seen: number[] = [];
      const actual: number[][] = [];
      const expected: number[][] = [];
      for (const { elapsed, paused, speed } of frames) {
        clock.setSpeed(speed);
        if (paused) clock.pause();
        else clock.resume();
        if (!paused) quarterMicros += elapsed * speed * 4;
        const due = Math.min(tickCount, Math.floor(quarterMicros / 20_000));
        const take = paused ? 0 : Math.min(due - delivered, budget);
        delivered += take;
        expected.push([take, delivered, due - delivered]);
        const advanced = clock.advance(elapsed, tick => seen.push(tick));
        actual.push([advanced, clock.nextTick, clock.pendingTicks]);
      }
      expect(actual).toStrictEqual(expected);
      expect(seen).toStrictEqual(ticks(delivered));
    }), { seed: 440200, numRuns: 120 });
});
