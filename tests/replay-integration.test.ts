import fc from 'fast-check';
import { Vector3 } from 'three';
import { expect, test } from 'vitest';
import {
  CURRENT_MAP_VERSION, CURRENT_SIM_VERSION, DEMO_BUTTON, DEMO_TICK_RATE, decodeDemoBase64Url,
  decodeDemoBinary, encodeDemoBase64Url, encodeDemoBinary, unpackDemoButtons, type DemoDecodeResult, type DemoPlaybackHeader,
} from '../src/engine/demoFormat';
import { DemoReader, DemoRecorder } from '../src/engine/demoRecorder';
import { PlayerPhysics } from '../src/engine/physics';
import { SeededPrng } from '../src/engine/prng';
import { buildReplayCheckpoint, type ReplayCheckpoint } from '../src/engine/replayCheckpoint';
import { ReplayClock, type ReplaySpeed } from '../src/engine/replayClock';
import { compareReplayCheckpoints } from '../src/engine/replayDivergence';
import { captureReplayMap, createReplayMapLookup, type ReplayMapSnapshot } from '../src/engine/replayMap';
import type { DemoArchive, DemoTickInput } from '../src/types';

const recordedMap = captureReplayMap('archived-arena', {
  colliders: [
    { kind: 'box', minX: -1000, maxX: 1000, minY: -32, maxY: 0, minZ: -1000, maxZ: 1000 },
    { kind: 'ramp', minX: 48, maxX: 176, minZ: -100, maxZ: 100, baseY: -1, lowY: 0, highY: 40, uphillDir: '+x' },
    { kind: 'box', minX: 202, maxX: 220, minZ: -90, maxZ: 90, minY: 0, maxY: 240 },
  ],
  playerSpawn: { x: 1 / 3, y: 0, z: -0.25, facingYaw: -Math.PI / 2 },
  enemySpawns: [{ x: 90, y: 23, z: 34, facingYaw: 0 }],
  medkits: [{ id: 'west', x: -80, y: 0, z: 35 }],
});
const lookup = createReplayMapLookup([
  captureReplayMap(CURRENT_MAP_VERSION, { ...recordedMap, colliders: recordedMap.colliders.slice(0, 1) }),
  JSON.parse(JSON.stringify(recordedMap)),
]);

function simulation(
  { seed, tickRate, simVersion }: Pick<DemoPlaybackHeader, 'seed' | 'tickRate' | 'simVersion'>,
  map: ReplayMapSnapshot
) {
  const player = new PlayerPhysics();
  player.reset(map.playerSpawn);
  const rng = new SeededPrng(seed);
  return { seed, tickRate, simVersion, player, rng, map };
}

function step(sim: ReturnType<typeof simulation>, tick: number, input: DemoTickInput, dt: number) {
  const { player, rng, map, seed } = sim;
  const buttons = unpackDemoButtons(input.buttons);
  if (buttons.fire && tick % 10 === 0) {
    player.applyImpulse(new Vector3(rng.nextSigned() * 3, Math.sin(input.pitch), rng.nextSigned() * 3));
  }
  const events = player.update(dt, {
    forward: Number(buttons.forward) - Number(buttons.back),
    right: Number(buttons.right) - Number(buttons.left),
    jumpPressed: buttons.jump, jumpHeld: buttons.jump, crouch: buttons.crouch, walk: buttons.walk,
  }, input.yaw, buttons.altFire, map.colliders);
  const checkpoint = buildReplayCheckpoint({
    simVersion: sim.simVersion, mapVersion: map.mapVersion, seed, tickRate: sim.tickRate,
    completedTicks: tick + 1, wave: 1, kills: 0, hp: 300, rngState: rng.hashState(), player,
    actors: [{ id: 1, classId: 'scout', hp: 125, pos: map.enemySpawns[0], vel: { x: 0, y: 0, z: 0 } }],
  });
  const state = player.captureState();
  const exact = [
    input.buttons, input.yaw, input.pitch, dt, ...rng.getState(),
    state.pos.x, state.pos.y, state.pos.z, state.vel.x, state.vel.y, state.vel.z,
    state.isGrounded, state.isCrouching, state.eyeHeight, state.coyoteTimer, state.jumpBufferTimer,
    events.jumped, events.landed, events.landSpeed,
  ];
  return { exact, checkpoint };
}

function record(seed: number, count: number) {
  const source = new SeededPrng((seed ^ 0x9e3779b9) >>> 0);
  const options = {
    seed, tickRate: DEMO_TICK_RATE, simVersion: CURRENT_SIM_VERSION, mapVersion: recordedMap.mapVersion, createdAtMs: 0,
  } as const;
  const live = simulation(options, recordedMap);
  const recorder = new DemoRecorder(64);
  recorder.start(options);
  const input = { buttons: DEMO_BUTTON.FORWARD, yaw: recordedMap.playerSpawn.facingYaw, pitch: 0 };
  const canonical = { ...input };
  const trace = Array.from({ length: count }, (_, tick) => {
    if (tick >= 130) {
      if (tick % 10 === 0) {
        input.buttons = source.nextInt(512);
        input.yaw = source.nextRange(-4 * Math.PI, 4 * Math.PI);
        input.pitch = source.nextRange(-2, 2);
      } else {
        input.buttons &= ~DEMO_BUTTON.JUMP;
        input.yaw += source.nextSigned() * 0.03;
      }
      if (tick === 130) input.buttons = DEMO_BUTTON.JUMP | DEMO_BUTTON.FIRE;
    }
    recorder.recordTick(input, canonical);
    const frame = step(live, tick, canonical, 1 / DEMO_TICK_RATE);
    recorder.recordCheckpoint(frame.checkpoint);
    return frame.exact;
  });
  return { archive: recorder.finalize(), trace };
}

function read(result: DemoDecodeResult): DemoReader {
  if (!result.ok) throw new Error(result.message);
  return new DemoReader(result.archive);
}

function playbackHeader(reader: DemoReader) {
  return reader.getPlaybackHeader([CURRENT_SIM_VERSION], [recordedMap.mapVersion, CURRENT_MAP_VERSION]);
}

function replay(archive: DemoArchive, resumeAt: number, budget: number, changeAt?: number) {
  let reader = read(decodeDemoBinary(encodeDemoBinary(archive)));
  expect(compareReplayCheckpoints(archive.checkpoints, reader.getCheckpoints()))
    .toStrictEqual({ status: 'match', matched: archive.tickCount });
  const url = encodeDemoBase64Url(archive);
  const header = playbackHeader(reader);
  const clock = new ReplayClock({ tickCount: reader.getTickCount(), tickRate: header.tickRate, maxTicksPerAdvance: budget });
  let sim = simulation(header, lookup(header.mapVersion));
  const trace: (number | boolean)[][] = [];
  const observed: ReplayCheckpoint[] = [];
  const input = { buttons: 0, yaw: 0, pitch: 0 };
  const schedule = new SeededPrng((header.seed ^ 0xdeadbeef) >>> 0);
  const speeds: ReplaySpeed[] = [0.25, 0.5, 1, 2, 4];
  const deliver = (tick: number, dt: number) => {
    if (tick !== reader.getCursor() || !reader.readNextTick(input)) throw new Error('Clock and cursor diverged');
    if (tick === changeAt) input.buttons ^= DEMO_BUTTON.JUMP;
    const frame = step(sim, tick, input, dt);
    observed.push(frame.checkpoint);
    trace.push(frame.exact);
    if (tick + 1 === resumeAt) clock.pause();
  };
  let advances = 0;
  let resumed = false;
  while (!clock.finished) {
    if (++advances > archive.tickCount * 2) throw new Error('Replay did not drain');
    clock.setSpeed(speeds[schedule.nextInt(speeds.length)]);
    const elapsed = advances % 13 === 0 ? 750_001 : schedule.nextInt(32_001);
    if (clock.advance(elapsed, deliver) > budget) throw new Error('Exceeded playback budget');
    if (!resumed && clock.nextTick === resumeAt) {
      expect(clock.advance(1_000_000, deliver)).toBe(0);
      const saved = sim.player.captureState();
      const words = sim.rng.getState();
      reader = read(decodeDemoBase64Url(url));
      expect(reader.getRollingHash()).toBe(archive.rollingHash);
      reader.seekTick(resumeAt);
      const restoredHeader = playbackHeader(reader);
      expect(restoredHeader).toStrictEqual(header);
      sim = simulation(restoredHeader, lookup(restoredHeader.mapVersion));
      sim.player.restoreState(saved);
      sim.rng.setState(words);
      resumed = true;
      clock.resume();
    }
  }
  expect(resumed).toBe(true);
  expect(reader.remainingTicks()).toBe(0);
  expect(clock.pendingTicks).toBe(0);
  return { trace, comparison: compareReplayCheckpoints(reader.getCheckpoints(), observed) };
}

test('randomized 200 Hz runs retain every physics bit, event, RNG word and checkpoint across resumes', () => {
  fc.assert(fc.property(
    fc.integer({ min: 0, max: 0xffffffff }), fc.integer({ min: 400, max: 900 }),
    fc.nat(), fc.integer({ min: 1, max: 32 }),
    (seed, ticks, split, budget) => {
      const { archive, trace } = record(seed, ticks);
      const result = replay(archive, 1 + split % (ticks - 1), budget);
      expect(result.comparison).toStrictEqual({ status: 'match', matched: ticks });
      expect(result.trace.length).toBe(ticks);
      for (let tick = 0; tick < ticks; tick++) {
        const actual = result.trace[tick];
        if (actual.length !== trace[tick].length || !actual.every((value, i) => Object.is(value, trace[tick][i]))) {
          expect(actual, `Mismatch at tick ${tick}`).toStrictEqual(trace[tick]);
        }
      }
    }), { seed: 334448, numRuns: 100, examples: [[0, 400, 0, 1], [0xffffffff, 900, 898, 32]] });
});

test('a changed jump immediately after resume first diverges at the next completed tick', () => {
  const { archive } = record(123, 600);
  const { comparison } = replay(archive, 130, 13, 130);
  expect(comparison).toMatchObject({ status: 'mismatch', tick: 131, occurrence: 1, matched: 130 });
  if (comparison.status !== 'mismatch') throw new Error('Expected a mismatch');
  expect(comparison.differences.map(d => d.field)).toContain('stateHash');
  expect(comparison.differences.map(d => d.field)).toContain('posY');
});

test('a v1 recording from the original replay stack retains all five movement checkpoints', () => {
  const legacy = 'SFNETQEAyAAFAAAAAAAAAAAAAAAOc2ltLTIwMjYtMTItdjEOYXJjaGl2ZWQtYXJlbmEAAJABAAAFAAAAY-GGbgEIgIEBARgBCICAAQEAgIsBAd66MzkBAICsAjIAH4IBHDTuYQEAgKwCpogBjCMfgwGpMyIEAQCArAKmiAHEJB-EAiywyDEBAICsAsKbAfg1H5ADLcXiKgEAgKwCnJ4BgCgf9ov7rw';
  const reader = read(decodeDemoBase64Url(legacy));
  const header = playbackHeader(reader);
  const sim = simulation(header, lookup(header.mapVersion));
  const observed: ReplayCheckpoint[] = [];
  expect(reader.getTickCount()).toBe(400);
  while (reader.hasMoreTicks()) {
    const tick = reader.getCursor();
    const frame = step(sim, tick, reader.readNextTick()!, 1 / header.tickRate);
    if (reader.getCheckpointAtTick(tick + 1)) observed.push(frame.checkpoint);
  }
  expect(observed.map(cp => cp.tick)).toStrictEqual([1, 130, 131, 260, 400]);
  expect(compareReplayCheckpoints(reader.getCheckpoints(), observed)).toStrictEqual({ status: 'match', matched: 5 });
});
