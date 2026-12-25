import * as fc from 'fast-check';
import { expect, test } from 'vitest';
import { TF2 } from '../src/constants/tf2';
import { PlayerPhysics, type PlayerMoveInput, type PlayerPhysicsSnapshot } from '../src/engine/physics';
import type { AABBCollider, MapCollider } from '../src/types';

const dt = 1 / 200;
const still: PlayerMoveInput = { forward: 0, right: 0, jumpHeld: false, jumpPressed: false, crouch: false };
const right = { ...still, right: 1 };
const jump = { ...still, jumpPressed: true, jumpHeld: true };
const floor: AABBCollider = { kind: 'box', minX: -500, maxX: 500, minY: -32, maxY: 0, minZ: -500, maxZ: 500 };
const ledge: MapCollider[] = [floor, { ...floor, maxX: 0, minY: 0, maxY: 64 }];
const tunnel: MapCollider[] = [floor, { ...floor, minX: 30, maxX: 60, minY: 70, maxY: 90 }];
const ramp: MapCollider[] = [
  floor,
  { kind: 'ramp', minX: 40, maxX: 168, minZ: -80, maxZ: 80, baseY: -2, lowY: 0, highY: 48, uphillDir: '+x' },
];

type Command = PlayerMoveInput & { yaw?: number; revved?: boolean; canJump?: boolean };

function playerAt(x: number, y: number) {
  const player = new PlayerPhysics();
  player.reset({ x, y, z: 0, facingYaw: 0 });
  return player;
}

function tick(player: PlayerPhysics, arena: MapCollider[], input: Command) {
  return player.update(dt, input, input.yaw ?? 0, input.revved ?? false, arena, input.canJump);
}

function advance(player: PlayerPhysics, arena: MapCollider[], input: Command, ticks: number) {
  for (let i = 0; i < ticks; i++) tick(player, arena, input);
}

function trace(player: PlayerPhysics, arena: MapCollider[], inputs: Command[]) {
  return inputs.map(input => ({ events: tick(player, arena, input), state: player.captureState() }));
}

function compareResume(player: PlayerPhysics, arena: MapCollider[], inputs: Command[]) {
  const saved = player.captureState();
  const expected = trace(player, arena, inputs);
  const resumed = new PlayerPhysics();
  for (let pass = 0; pass < 2; pass++) {
    resumed.restoreState(saved);
    expect(resumed.captureState()).toStrictEqual(saved);
    expect(trace(resumed, arena, inputs)).toStrictEqual(expected);
  }
  return expected;
}

test('resumes a coyote jump after walking off a ledge', () => {
  const player = playerAt(-10, 64);
  advance(player, ledge, right, 50);
  expect(player.isGrounded).toBe(false);
  expect(player.captureState().coyoteTimer).toBeGreaterThan(0);
  expect(player.captureState().coyoteTimer).toBeLessThan(0.08);
  const frames = compareResume(player, ledge, [jump, ...Array(200).fill(right)]);
  expect(frames[0].events.jumped).toBe(true);
  expect(frames.some(frame => frame.events.landed)).toBe(true);
});

test('resumes a buffered jump on the tick after landing', () => {
  const player = playerAt(0, 32);
  advance(player, [floor], still, 47);
  tick(player, [floor], jump);
  expect(player.isGrounded).toBe(false);
  expect(player.captureState().jumpBufferTimer).toBeGreaterThan(0);
  const frames = compareResume(player, [floor], Array(170).fill(still));
  const landing = frames.findIndex(frame => frame.events.landed);
  expect(landing).toBeGreaterThan(0);
  expect(frames[landing].events.landSpeed).toBeGreaterThan(0);
  expect(frames[landing + 1].events.jumped).toBe(true);
});

test('resumes eye interpolation while a low ceiling prevents standing', () => {
  const player = playerAt(0, 0);
  tick(player, tunnel, still);
  advance(player, tunnel, { ...right, crouch: true }, 42);
  expect(player.eyeHeight).toBeGreaterThan(TF2.PLAYER_EYE_CROUCH);
  expect(player.eyeHeight).toBeLessThan(TF2.PLAYER_EYE_STAND);
  const frames = compareResume(player, tunnel, Array(300).fill(right));
  expect(frames[0].state.isCrouching).toBe(true);
  expect(player.isCrouching).toBe(false);
  expect(player.eyeHeight).toBe(TF2.PLAYER_EYE_STAND);
});

test('resumes a moving jump from a ramp through landing', () => {
  const player = playerAt(0, 0);
  advance(player, ramp, right, 55);
  expect(player.isGrounded).toBe(true);
  expect(player.pos.y).toBeGreaterThan(0);
  tick(player, ramp, { ...jump, right: 1 });
  advance(player, ramp, { ...still, forward: 1, yaw: 0.17 }, 25);
  expect(player.isGrounded).toBe(false);
  expect(player.vel.toArray().every(v => v !== 0)).toBe(true);
  const frames = compareResume(player, ramp, Array(180).fill(still));
  expect(frames.some(frame => frame.events.landed)).toBe(true);
});

test('snapshots are detached plain values and restore preserves vector identities and precision', () => {
  const player = playerAt(Math.PI, 12.123456789);
  player.vel.set(-0, -1 / 3, Number.MIN_VALUE);
  const saved = player.captureState();
  expect(saved).toStrictEqual({
    version: 1,
    pos: { x: Math.PI, y: 12.123456789, z: 0 },
    vel: { x: -0, y: -1 / 3, z: Number.MIN_VALUE },
    isGrounded: false, isCrouching: false, eyeHeight: TF2.PLAYER_EYE_STAND,
    coyoteTimer: 0, jumpBufferTimer: 0,
  });
  const resumed = new PlayerPhysics();
  const { pos, vel } = resumed;
  resumed.restoreState(saved);
  expect(resumed.pos).toBe(pos);
  expect(resumed.vel).toBe(vel);
  const original = player.captureState();
  saved.pos.x = 99;
  saved.vel.y = 99;
  expect(player.captureState()).toStrictEqual(original);
  expect(resumed.captureState()).toStrictEqual(original);
  tick(resumed, [floor], right);
  expect(player.captureState()).toStrictEqual(original);
});

test('reset clears restored movement and both timing windows', () => {
  const walking = playerAt(-10, 64);
  advance(walking, ledge, right, 50);
  const falling = playerAt(0, 5);
  tick(falling, [floor], { ...jump, crouch: true });
  const resumed = new PlayerPhysics();
  for (const saved of [walking.captureState(), falling.captureState()]) {
    resumed.restoreState(saved);
    expect(resumed.captureState()).toStrictEqual(saved);
    resumed.reset({ x: 1, y: 2, z: 0, facingYaw: 0 });
    expect(resumed.captureState()).toStrictEqual(playerAt(1, 2).captureState());
    expect(tick(resumed, [floor], jump).jumped).toBe(false);
  }
});

test('invalid snapshots fail before any state is written', () => {
  const player = playerAt(-10, 64);
  advance(player, ledge, right, 50);
  const before = player.captureState();
  const other = playerAt(100, 0);
  tick(other, [floor], still);
  tick(other, [floor], { ...still, crouch: true, forward: 1 });
  const valid = other.captureState();
  const reject = (value: unknown) => {
    expect(() => player.restoreState(value as PlayerPhysicsSnapshot)).toThrow();
    expect(player.captureState()).toStrictEqual(before);
  };
  reject(null);
  reject({ ...valid, version: 2 });
  for (const key of Object.keys(valid)) {
    const partial = { ...valid };
    Reflect.deleteProperty(partial, key);
    reject(partial);
  }
  for (const key of ['isGrounded', 'isCrouching']) {
    for (const value of [0, 1, 'false', null]) reject({ ...valid, [key]: value });
  }
  for (const value of [NaN, Infinity, -Infinity, '0', undefined]) {
    for (const key of ['eyeHeight', 'coyoteTimer', 'jumpBufferTimer']) reject({ ...valid, [key]: value });
    for (const key of ['pos', 'vel'] as const) {
      for (const axis of ['x', 'y', 'z']) reject({ ...valid, [key]: { ...valid[key], [axis]: value } });
    }
  }
  reject({ ...valid, coyoteTimer: -Number.MIN_VALUE });
  reject({ ...valid, coyoteTimer: 0.08 + Number.EPSILON });
  reject({ ...valid, jumpBufferTimer: -Number.MIN_VALUE });
  reject({ ...valid, jumpBufferTimer: 0.1 + Number.EPSILON });
  const limits = { ...valid, coyoteTimer: 0.08, jumpBufferTimer: 0.1 };
  player.restoreState(limits);
  expect(player.captureState()).toStrictEqual(limits);
});

test('capture and restore enforce the eye height range without changing the player', () => {
  const player = playerAt(0, 0);
  const before = player.captureState();
  for (const eyeHeight of [TF2.PLAYER_EYE_CROUCH - 0.01, TF2.PLAYER_EYE_STAND + 0.01]) {
    expect(() => player.restoreState({ ...before, eyeHeight })).toThrow(/eye height/);
    expect(player.captureState()).toStrictEqual(before);
    const invalid = playerAt(0, 0);
    invalid.eyeHeight = eyeHeight;
    expect(() => invalid.captureState()).toThrow(/eye height/);
  }
});

test('rejects finite snapshots that overflow friction or displacement before resuming', () => {
  const player = playerAt(0, 0);
  const before = player.captureState();
  const limit = Number.MAX_VALUE;
  for (const invalid of [
    { ...before, isGrounded: true, vel: { x: limit, y: 0, z: limit } },
    { ...before, pos: { x: 0, y: limit, z: 0 }, vel: { x: 0, y: limit, z: 0 } },
    { ...before, pos: { x: -limit, y: 0, z: 0 }, vel: { x: -limit / 8, y: 0, z: 0 } },
  ]) {
    expect(() => player.restoreState(invalid)).toThrow(/overflow/);
    expect(player.captureState()).toStrictEqual(before);
  }
});

test('arbitrary 200 Hz split points preserve every subsequent event and state', () => {
  const command = fc.record({
    forward: fc.integer({ min: -1, max: 1 }), right: fc.integer({ min: -1, max: 1 }),
    yaw: fc.integer({ min: -314, max: 314 }).map(n => n / 100),
    jumpPressed: fc.boolean(), jumpHeld: fc.boolean(), crouch: fc.boolean(),
    walk: fc.boolean(), revved: fc.boolean(), canJump: fc.boolean(),
  });
  const segment = fc.array(command, { maxLength: 100, size: 'max' });
  const fixture = fc.constantFrom({ arena: ledge, y: 64 }, { arena: tunnel, y: 0 }, { arena: ramp, y: 0 });
  fc.assert(fc.property(segment, segment, fixture, (prefix, suffix, { arena, y }) => {
    const player = playerAt(0, y);
    for (const input of prefix) tick(player, arena, input);
    compareResume(player, arena, suffix);
  }), { numRuns: 150, seed: 141821 });
});
