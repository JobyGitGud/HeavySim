import { Group, Mesh } from 'three';
import { expect, test } from 'vitest';
import { TF2 } from '../src/constants/tf2';
import { DEMO_LIMITS } from '../src/engine/demoFormat';
import { PlayerPhysics } from '../src/engine/physics';
import { captureReplayMap, createReplayMapLookup, restoreReplayMap } from '../src/engine/replayMap';
import type { ArenaMap, RampCollider } from '../src/types';

function ramp(uphillDir: RampCollider['uphillDir']): RampCollider {
  return {
    kind: 'ramp', minX: 48, maxX: 176, minZ: -80, maxZ: 80,
    baseY: 0, lowY: 0, highY: 40, uphillDir, tag: `slope-${uphillDir}`,
  };
}

function course(barrierX = 208): ArenaMap {
  return {
    root: new Group(),
    raycastMeshes: [new Mesh()],
    update() {},
    colliders: [
      { kind: 'box', minX: -100, maxX: 400, minY: -64.12345678901234, maxY: 0, minZ: -100, maxZ: 100 },
      ramp('+x'),
      { kind: 'box', minX: barrierX, maxX: barrierX + 16, minY: 0, maxY: 200, minZ: -80, maxZ: 80, tag: 'wall' },
    ],
    playerSpawn: { x: 1 / 3, y: 0, z: -0.125, facingYaw: -Math.PI / 2 },
    enemySpawns: [
      { x: 90, y: 20.25, z: 32, facingYaw: Math.PI / 7 },
      { x: -25, y: 0, z: 1 / 11, facingYaw: -2.5 },
    ],
    medkits: [
      {
        id: 'west', x: -42, y: 0, z: Math.PI, available: true, cooldownRemaining: 0,
        mesh: new Group(), ringMesh: new Mesh(),
      },
    ],
  };
}

test('schema 1 survives JSON with exact ordered geometry, tags, yaw and static pads', () => {
  const map = course();
  map.colliders.push(ramp('-z'), ramp('-x'), ramp('+z'));
  const snapshot = captureReplayMap('arena-v1', map);
  const expected = {
    schemaVersion: 1,
    mapVersion: 'arena-v1',
    colliders: map.colliders,
    playerSpawn: map.playerSpawn,
    enemySpawns: map.enemySpawns,
    medkits: [{ id: 'west', x: -42, y: 0, z: Math.PI }],
  };
  expect(snapshot).toStrictEqual(expected);
  const parsed = JSON.parse(JSON.stringify(snapshot));
  expect(parsed).toStrictEqual(expected);
  expect(restoreReplayMap(parsed)).toStrictEqual(expected);
});

test('cosmetics, callbacks and pickup state cannot change the serialized snapshot', () => {
  const map = course();
  const original = JSON.stringify(captureReplayMap('v1', map));
  map.root.add(new Mesh());
  map.raycastMeshes.push(map.root);
  map.update = () => { throw new Error('Unexpected map update'); };
  Object.assign(map.playerSpawn, { marker: map.root });
  Object.assign(map.colliders[1], { mesh: map.root });
  Object.assign(map.medkits[0], { mesh: new Mesh(), ringMesh: new Mesh(), available: false, cooldownRemaining: 12 });
  expect(JSON.stringify(captureReplayMap('v1', map))).toBe(original);
});

test('capture, restore, registration and each lookup isolate nested objects and arrays', () => {
  const map = course();
  const captured = captureReplayMap('v1', map);
  const expected = JSON.parse(JSON.stringify(captured));
  const restored = restoreReplayMap(captured);
  const lookup = createReplayMapLookup([restored]);
  const first = lookup('v1');
  for (const [source, copy] of [[map, captured], [captured, restored], [restored, first]]) {
    source.colliders[1].minX = 0;
    source.colliders.pop();
    source.playerSpawn.x = 55;
    source.enemySpawns[0].facingYaw = 0;
    source.enemySpawns.reverse();
    source.medkits[0].z = 12;
    source.medkits.pop();
    expect(copy).toStrictEqual(expected);
  }
  first.colliders[0].minX = 10;
  first.enemySpawns.pop();
  first.medkits[0].id = 'changed';
  expect(lookup('v1')).toStrictEqual(expected);
});

test('lookup uses exact versions, accepts equivalent duplicates and rejects conflicting layouts', () => {
  const old = captureReplayMap('v1', course());
  const current = captureReplayMap('v2', course(144));
  const duplicate = { ...old, playerSpawn: { facingYaw: -Math.PI / 2, x: 1 / 3, z: -0.125, y: 0 } };
  const lookup = createReplayMapLookup([current, old, duplicate]);
  expect(lookup('v1')).toStrictEqual(old);
  expect(lookup('v2')).toStrictEqual(current);
  for (const version of ['v3', 'V1', 'v1 ', 'toString']) {
    expect(() => lookup(version)).toThrow(/Unknown replay map version/);
  }
  expect(() => createReplayMapLookup([old, { ...current, mapVersion: 'v1' }])).toThrow(/Conflicting/);
  const reordered = { ...old, enemySpawns: [...old.enemySpawns].reverse() };
  expect(() => createReplayMapLookup([old, reordered])).toThrow(/Conflicting/);
});

test('map versions fit the demo header without Unicode replacement or truncation', () => {
  const version = '🗺'.repeat(DEMO_LIMITS.MAX_STRING_BYTES / 4);
  const snapshot = captureReplayMap(version, course());
  expect(createReplayMapLookup([snapshot])(version).mapVersion).toBe(version);
  for (const mapVersion of [version + 'a', 'v\ud800', '\udfff']) {
    expect(() => captureReplayMap(mapVersion, course())).toThrow(/mapVersion/);
    expect(() => restoreReplayMap({ ...snapshot, mapVersion })).toThrow(/mapVersion/);
  }
});

test('signed zero in map coordinates is stable across JSON and duplicate registration order', () => {
  const map = course();
  map.playerSpawn.x = -0;
  map.enemySpawns[0].facingYaw = -0;
  map.medkits[0].y = -0;
  const snapshot = captureReplayMap('v1', map);
  const parsed = JSON.parse(JSON.stringify(snapshot));
  expect(snapshot).toStrictEqual(parsed);
  expect(createReplayMapLookup([parsed, snapshot])('v1')).toStrictEqual(parsed);
  expect(createReplayMapLookup([snapshot, parsed])('v1')).toStrictEqual(parsed);
});

test('finite ramp endpoints cannot overflow interpolation spans', () => {
  const snapshot = captureReplayMap('v1', course());
  const limit = Number.MAX_VALUE;
  for (const collider of [
    { ...ramp('+x'), minX: -limit, maxX: limit },
    { ...ramp('-z'), minZ: -limit, maxZ: limit },
    { ...ramp('-x'), baseY: -limit, lowY: -limit, highY: limit },
  ]) {
    expect(() => restoreReplayMap({ ...snapshot, colliders: [collider] })).toThrow(/colliders\[0\]/);
  }
});

test('rejects malformed schemas, collections, spawns and medkits at the data boundary', () => {
  const valid = captureReplayMap('v1', course());
  const pad = valid.medkits[0];
  for (const invalid of [
    null, [], {}, { ...valid, schemaVersion: 2 }, { ...valid, schemaVersion: '1' },
    { ...valid, mapVersion: '  ' }, { ...valid, mapVersion: 1 },
    { ...valid, colliders: {} }, { ...valid, colliders: Array(1) },
    { ...valid, playerSpawn: null }, { ...valid, playerSpawn: { ...valid.playerSpawn, y: Infinity } },
    { ...valid, enemySpawns: undefined }, { ...valid, enemySpawns: [{ x: 1, y: 2, z: 3 }] },
    { ...valid, enemySpawns: [{ ...valid.enemySpawns[0], facingYaw: NaN }] },
    { ...valid, medkits: null }, { ...valid, medkits: [pad, { ...pad }] },
    { ...valid, medkits: [{ ...pad, id: '' }] }, { ...valid, medkits: [{ ...pad, z: -Infinity }] },
  ]) {
    expect(() => restoreReplayMap(invalid)).toThrow();
    expect(() => createReplayMapLookup([valid, invalid])).toThrow();
  }
});

test('rejects invalid collider kinds, tags, directions, coordinates and bounds', () => {
  const valid = captureReplayMap('v1', course());
  const [box, slope] = valid.colliders;
  for (const invalid of [
    null, { ...box, kind: 'sphere' }, { ...box, tag: 2 }, { ...box, maxY: NaN },
    { ...box, maxX: box.minX }, { ...box, minZ: 101 }, { ...box, minY: 0 },
    { ...slope, uphillDir: 'x' }, { ...slope, maxZ: '80' }, { ...slope, minX: Infinity },
    { ...slope, minZ: slope.maxZ }, { ...slope, baseY: 1 }, { ...slope, highY: 0 },
    { ...slope, lowY: 41 }, { ...slope, baseY: -Infinity },
  ]) {
    expect(() => restoreReplayMap({ ...valid, colliders: [invalid] })).toThrow(/colliders\[0\]/);
  }
  const map = course();
  map.colliders[0].maxX = NaN;
  expect(() => captureReplayMap('v1', map)).toThrow(/maxX/);
});

function movementTrace({ playerSpawn, colliders }: Pick<ArenaMap, 'playerSpawn' | 'colliders'>) {
  const player = new PlayerPhysics();
  player.reset(playerSpawn);
  const move = { forward: 1, right: 0, jumpHeld: false, jumpPressed: false, crouch: false };
  return Array.from({ length: 240 }, () => {
    player.update(1 / 200, move, playerSpawn.facingYaw, false, colliders);
    const { x, y, z } = player.pos;
    return { x, y, z, velocity: player.vel.toArray(), grounded: player.isGrounded };
  });
}

test('the recorded version reproduces every PlayerPhysics tick after the barrier moves', () => {
  const original = course();
  const recorded = movementTrace(original);
  const archive = JSON.stringify(captureReplayMap('v1', original));
  const changed = course(144);
  const lookup = createReplayMapLookup([JSON.parse(archive), captureReplayMap('v2', changed)]);
  expect(recorded[0]).toMatchObject({ y: 0, grounded: true });
  expect(recorded.some(({ y }) => y > 0 && y < 40)).toBe(true);
  expect(recorded.at(-1)).toMatchObject({ x: 208 - TF2.PLAYER_HALF_WIDTH, y: 40, grounded: true });
  expect(movementTrace(lookup('v1'))).toStrictEqual(recorded);
  const later = movementTrace(lookup('v2'));
  expect(later).toStrictEqual(movementTrace(changed));
  expect(later).not.toEqual(recorded);
  expect(later.at(-1)?.x).toBe(144 - TF2.PLAYER_HALF_WIDTH);
});
