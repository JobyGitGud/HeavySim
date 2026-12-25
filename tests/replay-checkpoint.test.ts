import { expect, test } from 'vitest';
import { PlayerPhysics } from '../src/engine/physics';
import { buildReplayCheckpoint, type ReplayCheckpointSample } from '../src/engine/replayCheckpoint';
import type { MapCollider } from '../src/types';

const medic = {
  id: 2, classId: 'medic', hp: 100.25,
  pos: { x: -8, y: 1, z: 0.5 },
  vel: { x: 0, y: -1, z: 2 },
};
const scout = {
  id: 10, classId: 'scout', hp: 63.5,
  pos: { x: 0, y: 3, z: -4 },
  vel: { x: 1.25, y: -0.125, z: 0 },
};
const sample = {
  simVersion: 'sβ', mapVersion: '雪', seed: 0x89abcdef, tickRate: 200,
  completedTicks: 257, wave: 3, kills: 12, rngState: 0xfedcba98, hp: 99.5,
  player: { pos: { x: -1.25, y: 0, z: 2 + 1 / 64 }, vel: { x: -2.5, y: 0, z: 4.125 } },
  actors: Object.freeze([scout, medic]),
} satisfies ReplayCheckpointSample;

test('v1 FNV-1a over length-prefixed UTF-8, little-endian uint32, signed 1/64 units and binary64', () => {
  const bytes = [
    '18000000 48656176 7953696d 2f726570 6c61792d 73746174 652f7631',
    '03000000 73ceb2 03000000 e99baa',
    'efcdab89 c8000000 01010000 03000000 0c000000 98badcfe',
    'e0180000 b0ffffff 00000000 81000000',
    '00000000000004c0 0000000000000000 0000000000801040',
    '02000000',
    '02000000 05000000 6d65646963',
    '00000000000020c0 000000000000f03f 000000000000e03f',
    '0000000000000000 000000000000f0bf 0000000000000040 0000000000105940',
    '0a000000 05000000 73636f7574',
    '0000000000000000 0000000000000840 00000000000010c0',
    '000000000000f43f 000000000000c0bf 0000000000000000 0000000000c04f40',
  ].join('').replaceAll(' ', '').match(/../g)!;
  expect(bytes).toHaveLength(248);
  const hash = bytes.reduce((h, byte) => ((h ^ BigInt('0x' + byte)) * 16777619n) & 0xffffffffn, 2166136261n);
  expect(Number(hash)).toBe(0xf015c386);
  expect(buildReplayCheckpoint(sample)).toStrictEqual({
    tick: 257, stateHash: 0xf015c386, wave: 3, kills: 12,
    hp: 99.5, posX: -1.25, posY: 0, posZ: 2 + 1 / 64,
  });
  expect(buildReplayCheckpoint({ ...sample, actors: [] }).stateHash).toBe(0x01068f45);
});

test('every permutation of distinct actor IDs gives the same checkpoint without mutating the caller', () => {
  const third = { ...scout, id: 0xffffffff };
  const expected = buildReplayCheckpoint({ ...sample, actors: [medic, scout, third] });
  for (const actors of [
    [medic, scout, third], [medic, third, scout], [scout, medic, third],
    [scout, third, medic], [third, scout, medic], [third, medic, scout],
  ]) {
    expect(buildReplayCheckpoint({ ...sample, actors: Object.freeze(actors) })).toStrictEqual(expected);
  }
});

test('ignores wall time, display state, player identity and cosmetics', () => {
  const extra = {
    ...sample, timestamp: 12345, playerName: 'name', fps: 60,
    player: { ...sample.player, id: 123, eyeHeight: 75 },
    actors: [scout, { ...medic, rig: {}, walkPhase: 0.25 }],
  };
  expect(buildReplayCheckpoint(extra)).toStrictEqual(buildReplayCheckpoint(sample));
});

test('each metadata field, counter, RNG word and player component contributes to the hash', () => {
  const baseline = buildReplayCheckpoint(sample).stateHash;
  const changes: Partial<ReplayCheckpointSample>[] = [
    { simVersion: 's' }, { mapVersion: 'other' }, { seed: 0 }, { rngState: 0 },
    { completedTicks: 258 }, { wave: 4 }, { kills: 13 }, { hp: sample.hp + 1 / 64 },
  ];
  for (const key of ['pos', 'vel'] as const) {
    const vector = sample.player[key];
    const delta = key === 'pos' ? 1 / 64 : 2 ** -40;
    for (const axis of ['x', 'y', 'z'] as const) {
      changes.push({ player: { ...sample.player, [key]: { ...vector, [axis]: vector[axis] + delta } } });
    }
  }
  for (const change of changes) {
    expect(buildReplayCheckpoint({ ...sample, ...change }).stateHash).not.toBe(baseline);
  }
  const shifted = { ...sample, simVersion: 's', mapVersion: 'β雪' };
  expect(buildReplayCheckpoint(shifted).stateHash).not.toBe(baseline);
});

test('actor membership, numeric ID, class, and full binary64 motion and health contribute', () => {
  const baseline = buildReplayCheckpoint(sample).stateHash;
  const changes: Partial<typeof medic>[] = [{ id: 3 }, { classId: 'scout' }, { hp: medic.hp + 2 ** -40 }];
  for (const key of ['pos', 'vel'] as const) {
    for (const axis of ['x', 'y', 'z'] as const) {
      changes.push({ [key]: { ...medic[key], [axis]: medic[key][axis] + 2 ** -40 } });
    }
  }
  for (const change of changes) {
    expect(buildReplayCheckpoint({ ...sample, actors: [scout, { ...medic, ...change }] }).stateHash).not.toBe(baseline);
  }
  expect(buildReplayCheckpoint({ ...sample, actors: [medic] }).stateHash).not.toBe(baseline);
});

test('archive ties round toward positive infinity and all signed zeros hash as positive zero', () => {
  const rounded = buildReplayCheckpoint({
    ...sample, hp: 99.5 + 1 / 128,
    player: { pos: { x: -1.25 - 1 / 128, y: -1 / 128, z: 2 + 1 / 128 }, vel: { ...sample.player.vel, y: -0 } },
    actors: [scout, { ...medic, vel: { ...medic.vel, x: -0 } }],
  });
  expect(rounded).toStrictEqual(buildReplayCheckpoint({ ...sample, hp: 99.5 + 1 / 64 }));
  expect(rounded.posY).toBe(0);
  expect(buildReplayCheckpoint({ ...sample, hp: -0.001 }).hp).toBe(0);
  expect(buildReplayCheckpoint({ ...sample, hp: -1 / 128 - Number.EPSILON }).hp).toBe(-1 / 64);
});

test('checks signed int32 bounds after rounding and rejects multiplication overflow', () => {
  const min = -0x80000000 / 64;
  const max = 0x7fffffff / 64;
  const at = (x: number) => ({ ...sample.player, pos: { ...sample.player.pos, x } });
  expect(buildReplayCheckpoint({ ...sample, hp: min - 1 / 128, player: at(max + 1 / 256) }))
    .toMatchObject({ hp: min, posX: max });
  for (const value of [min - 1 / 64, max + 1 / 128, Number.MAX_VALUE, NaN, Infinity, -Infinity]) {
    expect(() => buildReplayCheckpoint({ ...sample, hp: value })).toThrow();
    expect(() => buildReplayCheckpoint({ ...sample, player: at(value) })).toThrow();
  }
});

test.each(['seed', 'rngState', 'completedTicks', 'wave', 'kills'] as const)('%s must be a uint32', field => {
  for (const value of [0, 0xffffffff]) {
    expect(() => buildReplayCheckpoint({ ...sample, [field]: value })).not.toThrow();
  }
  for (const value of [-1, 0.1, 0x100000000, NaN, Infinity, undefined, '1']) {
    expect(() => buildReplayCheckpoint({ ...sample, [field]: value })).toThrow();
  }
});

test('rejects missing or malformed metadata and incomplete motion', () => {
  for (const value of [undefined, null, 1, '', '  ', '\ud800']) {
    for (const field of ['simVersion', 'mapVersion']) {
      expect(() => buildReplayCheckpoint({ ...sample, [field]: value })).toThrow();
    }
    const actors = [{ ...scout, classId: value }];
    expect(() => buildReplayCheckpoint({ ...sample, actors } as ReplayCheckpointSample)).toThrow();
  }
  for (const patch of [
    { tickRate: 199 }, { tickRate: '200' }, { tickRate: undefined }, { actors: undefined }, { actors: {} },
    { player: undefined }, { player: { ...sample.player, pos: {} } },
    { player: { ...sample.player, vel: { ...sample.player.vel, z: NaN } } },
  ]) {
    expect(() => buildReplayCheckpoint({ ...sample, ...patch } as ReplayCheckpointSample)).toThrow();
  }
});

test('rejects duplicate IDs, invalid singleton IDs and nonfinite actor state', () => {
  expect(() => buildReplayCheckpoint({ ...sample, actors: [medic, scout, { ...scout, id: 2 }] })).toThrow(/duplicate/i);
  for (const change of [
    { id: -1 }, { id: 1.5 }, { id: 0x100000000 }, { id: NaN }, { hp: Infinity },
    { pos: { ...scout.pos, y: NaN } }, { vel: { ...scout.vel, z: -Infinity } },
  ]) {
    expect(() => buildReplayCheckpoint({ ...sample, actors: [{ ...scout, ...change }] })).toThrow();
  }
});

function runPhysics(jumpTick?: number) {
  const physics = new PlayerPhysics();
  physics.reset({ x: -10, y: 0, z: 20, facingYaw: 0 });
  const floor: MapCollider[] = [
    { kind: 'box', minX: -1000, maxX: 1000, minY: -64, maxY: 0, minZ: -1000, maxZ: 1000 },
  ];
  return Array.from({ length: 200 }, (_, index) => {
    const completedTicks = index + 1;
    const jump = completedTicks === jumpTick;
    const move = { forward: 1, right: 0, crouch: false, jumpHeld: jump, jumpPressed: jump };
    physics.update(1 / 200, move, 0, false, floor);
    return buildReplayCheckpoint({ ...sample, completedTicks, player: physics, actors: [] });
  });
}

test('200 Hz PlayerPhysics reproduces every sample and first diverges on the completed jump tick', () => {
  const reference = runPhysics();
  expect(runPhysics()).toStrictEqual(reference);
  const jumped = runPhysics(73);
  const firstChange = jumped.findIndex((checkpoint, i) => checkpoint.stateHash !== reference[i].stateHash);
  expect(firstChange).toBe(72);
  expect(jumped[firstChange].tick).toBe(73);
  expect(jumped[firstChange].posY).toBeGreaterThan(reference[firstChange].posY);
});

test('checkpoint versions obey the same byte limit as the archive header', () => {
  for (const field of ['simVersion', 'mapVersion']) {
    expect(() => buildReplayCheckpoint({ ...sample, [field]: '🚀'.repeat(32) })).not.toThrow();
    expect(() => buildReplayCheckpoint({ ...sample, [field]: '🚀'.repeat(33) })).toThrow();
  }
});
