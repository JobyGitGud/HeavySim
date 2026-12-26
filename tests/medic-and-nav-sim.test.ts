import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import * as fc from 'fast-check';
import { describe, expect, test } from 'vitest';
import { TF2 } from '../src/constants/tf2';
import {
  BOT_AIR_ACCEL,
  BOT_AIR_WISH_CAP,
  MEDIC_ACQUIRE_RANGE,
  MEDIC_BEAM_RANGE,
  MEDIC_HEAL_PRIORITY,
  MEDIC_HEAL_RATE_PER_SEC,
  MEDIC_MIN_PLAYER_DIST_FOR_HEAL,
  MEDIC_OVERHEAL_CAP_MULT,
  MEDIC_OVERHEAL_ROOM_THRESHOLD,
  NAV_HUBS,
  findNearbyWallNormalSim,
  pickClearNavWaypointSim,
  selectMedicHealTarget,
  stepBotAirStrafeSim,
  stepMedicHealTick,
  type MedicHealCandidate,
  type MedicHealPocket,
  type MedicSelectorState,
  type NavWaypointInput,
} from '../src/enemies/medicAndNavSim';
import {
  initSimWasmFromBytes,
  isSimWasmActive,
  syncWorldColliders,
} from '../src/engine/simWasm';
import type { EnemyClassId, MapCollider } from '../src/types';

const FC_OPTIONS = { numRuns: 150, seed: 3107874 };

function makeMedic(overrides: Partial<MedicSelectorState> = {}): MedicSelectorState {
  return {
    id: 1,
    pos: { x: 0, y: 0, z: 0 },
    healTargetId: -1,
    ...overrides,
  };
}

function makeCandidate(overrides: Partial<MedicHealCandidate> = {}): MedicHealCandidate {
  return {
    id: 2,
    classId: 'soldier',
    state: 'alive',
    hp: 200,
    maxHp: 200,
    pos: { x: 100, y: 0, z: 0 },
    ...overrides,
  };
}

function makePocket(overrides: Partial<MedicHealPocket> = {}): MedicHealPocket {
  return {
    id: 2,
    state: 'alive',
    hp: 150,
    maxHp: 200,
    pos: { x: 200, y: 0, z: 0 },
    ...overrides,
  };
}

describe('exported constants', () => {
  test('match EnemyManager values', () => {
    expect(MEDIC_HEAL_PRIORITY).toEqual({
      heavy: 5,
      soldier: 4,
      demoman: 3.5,
      pyro: 2.8,
      scout: 1.8,
      medic: 0,
    });
    expect(MEDIC_ACQUIRE_RANGE).toBe(560);
    expect(MEDIC_BEAM_RANGE).toBe(490);
    expect(MEDIC_HEAL_RATE_PER_SEC).toBe(24);
    expect(MEDIC_OVERHEAL_CAP_MULT).toBe(1.5);
    expect(MEDIC_OVERHEAL_ROOM_THRESHOLD).toBe(1.48);
    expect(MEDIC_MIN_PLAYER_DIST_FOR_HEAL).toBe(130);
    expect(BOT_AIR_ACCEL).toBe(10);
    expect(BOT_AIR_WISH_CAP).toBe(30);
    expect(NAV_HUBS).toEqual([
      [-540, -430],
      [540, -430],
      [-540, 430],
      [540, 430],
      [0, -390],
      [0, 390],
    ]);
  });
});

describe('selectMedicHealTarget', () => {
  test('orders non-medic classes heavy > soldier > demoman > pyro > scout at equal range and full hp', () => {
    const medic = makeMedic();
    const classes: EnemyClassId[] = ['scout', 'pyro', 'demoman', 'soldier', 'heavy'];
    const pool: MedicHealCandidate[] = classes.map((classId, idx) =>
      makeCandidate({
        id: 10 + idx,
        classId,
        hp: 150,
        maxHp: 150,
        pos: { x: 120, y: 0, z: 0 },
      })
    );

    const expectedOrder: EnemyClassId[] = ['heavy', 'soldier', 'demoman', 'pyro', 'scout'];
    const remaining = [...pool];
    const pickedOrder: EnemyClassId[] = [];
    while (remaining.length > 0) {
      const picked = selectMedicHealTarget(medic, remaining);
      expect(picked).not.toBeNull();
      const idx = remaining.findIndex((c) => c.id === picked!.id);
      pickedOrder.push(remaining[idx].classId);
      remaining.splice(idx, 1);
    }
    expect(pickedOrder).toEqual(expectedOrder);
  });

  test('excludes self, dying allies, and other medics', () => {
    const medic = makeMedic({ id: 5 });
    const candidates: MedicHealCandidate[] = [
      makeCandidate({ id: 5, classId: 'heavy', state: 'alive', hp: 10, maxHp: 300 }),
      makeCandidate({ id: 6, classId: 'heavy', state: 'dying', hp: 10, maxHp: 300 }),
      makeCandidate({ id: 7, classId: 'medic', state: 'alive', hp: 10, maxHp: 150 }),
    ];
    expect(selectMedicHealTarget(medic, candidates)).toBeNull();
  });

  test('prioritizes critically injured lower-tier ally over healthy heavy', () => {
    const medic = makeMedic();
    const healthyHeavy = makeCandidate({
      id: 10,
      classId: 'heavy',
      hp: 300,
      maxHp: 300,
      pos: { x: 150, y: 0, z: 0 },
    });
    const injuredScout = makeCandidate({
      id: 11,
      classId: 'scout',
      hp: 25,
      maxHp: 125,
      pos: { x: 150, y: 0, z: 0 },
    });

    const picked = selectMedicHealTarget(medic, [healthyHeavy, injuredScout]);
    expect(picked?.id).toBe(11);
    expect(picked?.score).toBeCloseTo(1.8 + 0.8 * 6.0 + 0.6 - 150 / 520, 12);
  });

  test('applies +1.4 sticky hysteresis bonus and 1.48x overheal room bonus', () => {
    const soldier = makeCandidate({
      id: 20,
      classId: 'soldier',
      hp: 200,
      maxHp: 200,
      pos: { x: 100, y: 0, z: 0 },
    });
    const heavy = makeCandidate({
      id: 21,
      classId: 'heavy',
      hp: 300,
      maxHp: 300,
      pos: { x: 100, y: 0, z: 0 },
    });

    expect(selectMedicHealTarget(makeMedic({ healTargetId: -1 }), [soldier, heavy])?.id).toBe(21);
    expect(selectMedicHealTarget(makeMedic({ healTargetId: 20 }), [soldier, heavy])?.id).toBe(20);

    const overhealedHeavy = makeCandidate({
      id: 30,
      classId: 'heavy',
      hp: 300 * 1.48,
      maxHp: 300,
      pos: { x: 100, y: 0, z: 0 },
    });
    const nonOverhealedHeavy = makeCandidate({
      id: 31,
      classId: 'heavy',
      hp: 300 * 1.47,
      maxHp: 300,
      pos: { x: 100, y: 0, z: 0 },
    });
    const picked = selectMedicHealTarget(makeMedic(), [overhealedHeavy, nonOverhealedHeavy]);
    expect(picked?.id).toBe(31);
  });

  test('enforces 560 HU 3D acquire range cutoff', () => {
    const medic = makeMedic({ pos: { x: 0, y: 0, z: 0 } });
    const atCutoff = makeCandidate({ id: 2, pos: { x: 560, y: 0, z: 0 } });
    const beyondCutoff = makeCandidate({ id: 3, pos: { x: 560, y: 1, z: 0 } });

    expect(selectMedicHealTarget(medic, [beyondCutoff])).toBeNull();
    const picked = selectMedicHealTarget(medic, [beyondCutoff, atCutoff]);
    expect(picked?.id).toBe(2);
    expect(picked?.dist).toBe(560);
  });

  test('breaks exact score ties deterministically by lowest id regardless of array order', () => {
    const medic = makeMedic();
    const a = makeCandidate({ id: 42, classId: 'soldier', hp: 150, maxHp: 200, pos: { x: 180, y: 0, z: 0 } });
    const b = makeCandidate({ id: 7, classId: 'soldier', hp: 150, maxHp: 200, pos: { x: -180, y: 0, z: 0 } });
    const c = makeCandidate({ id: 19, classId: 'soldier', hp: 150, maxHp: 200, pos: { x: 0, y: 0, z: 180 } });

    expect(selectMedicHealTarget(medic, [a, b, c])?.id).toBe(7);
    expect(selectMedicHealTarget(medic, [c, a, b])?.id).toBe(7);
    expect(selectMedicHealTarget(medic, [b, c, a])?.id).toBe(7);
  });

  test('rejects non-finite or invalid candidate inputs', () => {
    expect(() => selectMedicHealTarget(makeMedic({ pos: { x: Number.NaN, y: 0, z: 0 } }), [])).toThrow(RangeError);
    expect(() =>
      selectMedicHealTarget(makeMedic(), [makeCandidate({ maxHp: 0 })])
    ).toThrow(RangeError);
  });
});

describe('stepMedicHealTick', () => {
  test('caps healing at Math.round(maxHp * 1.5) and never reduces HP above cap', () => {
    const medicPos = { x: 0, y: 0, z: 0 };

    for (const [maxHp, expectedCap] of [
      [125, 188],
      [175, 263],
      [200, 300],
      [300, 450],
    ] as const) {
      const pocket = makePocket({ hp: expectedCap - 1, maxHp });
      const res = stepMedicHealTick(medicPos, pocket, 300, 0.5);
      expect(res.beamActive).toBe(true);
      expect(res.weaponSlot).toBe('secondary');
      expect(res.beingHealed).toBe(true);
      expect(res.maxOverhealHp).toBe(expectedCap);
      expect(res.nextHp).toBe(expectedCap);
      expect(res.healedAmount).toBe(1);
      expect(pocket.hp).toBe(expectedCap - 1);
    }

    const overCapped = makePocket({ hp: 315, maxHp: 200 });
    const overRes = stepMedicHealTick(medicPos, overCapped, 300, 0.1);
    expect(overRes.beamActive).toBe(true);
    expect(overRes.weaponSlot).toBe('secondary');
    expect(overRes.beingHealed).toBe(true);
    expect(overRes.nextHp).toBe(315);
    expect(overRes.healedAmount).toBe(0);
  });

  test('switches to primary when player is within 130 HU or pocket exceeds 490 HU', () => {
    const medicPos = { x: 0, y: 0, z: 0 };
    const inRangePocket = makePocket({ pos: { x: 490, y: 0, z: 0 }, hp: 100, maxHp: 200 });
    const outOfRangePocket = makePocket({ pos: { x: 490.01, y: 0, z: 0 }, hp: 100, maxHp: 200 });

    const atDefenseEdge = stepMedicHealTick(medicPos, inRangePocket, 130, 0.005);
    expect(atDefenseEdge.beamActive).toBe(false);
    expect(atDefenseEdge.weaponSlot).toBe('primary');
    expect(atDefenseEdge.beingHealed).toBe(false);
    expect(atDefenseEdge.nextHp).toBe(100);

    const outsideDefenseEdge = stepMedicHealTick(medicPos, inRangePocket, 130.01, 0.005);
    expect(outsideDefenseEdge.beamActive).toBe(true);
    expect(outsideDefenseEdge.weaponSlot).toBe('secondary');
    expect(outsideDefenseEdge.nextHp).toBeCloseTo(100.12, 12);

    const outOfBeam = stepMedicHealTick(medicPos, outOfRangePocket, 400, 0.005);
    expect(outOfBeam.beamActive).toBe(false);
    expect(outOfBeam.weaponSlot).toBe('primary');
    expect(outOfBeam.nextHp).toBe(100);

    const dyingPocket = makePocket({ state: 'dying', hp: 10, maxHp: 200 });
    expect(stepMedicHealTick(medicPos, dyingPocket, 400, 0.005).beamActive).toBe(false);

    const noPocket = stepMedicHealTick(medicPos, null, 400, 0.005);
    expect(noPocket.beamActive).toBe(false);
    expect(noPocket.weaponSlot).toBe('primary');
    expect(noPocket.distToPocket).toBeNull();
  });

  test('satisfies 200 Hz multi-tick additive invariance before cap', () => {
    const medicPos = { x: 0, y: 0, z: 0 };
    const startPocket = makePocket({ hp: 100, maxHp: 200 });
    const single = stepMedicHealTick(medicPos, startPocket, 300, 1.0);

    let hp = startPocket.hp;
    for (let i = 0; i < 200; i++) {
      const tick = stepMedicHealTick(medicPos, { ...startPocket, hp }, 300, 0.005);
      expect(tick.beamActive).toBe(true);
      hp = tick.nextHp;
    }

    expect(hp).toBeCloseTo(single.nextHp, 10);
    expect(hp).toBeCloseTo(124, 10);

    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 200 }),
        fc.integer({ min: 1, max: 300 }),
        (startHp, maxHp) => {
          const cap = Math.round(maxHp * MEDIC_OVERHEAL_CAP_MULT);
          const boundedStart = Math.min(startHp, cap);
          const pocket = makePocket({ hp: boundedStart, maxHp });
          const oneSec = stepMedicHealTick(medicPos, pocket, 300, 1.0);
          let steppedHp = boundedStart;
          for (let i = 0; i < 200; i++) {
            steppedHp = stepMedicHealTick(medicPos, { ...pocket, hp: steppedHp }, 300, 0.005).nextHp;
          }
          expect(Math.abs(steppedHp - oneSec.nextHp)).toBeLessThan(1e-9);
          expect(steppedHp).toBeLessThanOrEqual(cap);
        }
      ),
      FC_OPTIONS
    );
  });

  test('throws RangeError on non-finite inputs or negative dt', () => {
    const pos = { x: 0, y: 0, z: 0 };
    const pocket = makePocket();
    expect(() => stepMedicHealTick(pos, pocket, 300, -0.005)).toThrow(RangeError);
    expect(() => stepMedicHealTick(pos, pocket, 300, Number.NaN)).toThrow(RangeError);
    expect(() => stepMedicHealTick(pos, pocket, Number.POSITIVE_INFINITY, 0.005)).toThrow(RangeError);
    expect(() => stepMedicHealTick({ x: Number.NaN, y: 0, z: 0 }, pocket, 300, 0.005)).toThrow(RangeError);
    expect(() => stepMedicHealTick(pos, makePocket({ hp: Number.NaN }), 300, 0.005)).toThrow(RangeError);
  });
});

describe('findNearbyWallNormalSim', () => {
  test('detects all four arena perimeter walls before checking colliders', () => {
    const lim = TF2.ARENA_HALF_SIZE - 86;
    expect(findNearbyWallNormalSim(lim + 1, 0, 0, [])).toEqual({ nx: -1, ny: 0, nz: 0 });
    expect(findNearbyWallNormalSim(-lim - 1, 0, 0, [])).toEqual({ nx: 1, ny: 0, nz: 0 });
    expect(findNearbyWallNormalSim(0, 0, lim + 1, [])).toEqual({ nx: 0, ny: 0, nz: -1 });
    expect(findNearbyWallNormalSim(0, 0, -lim - 1, [])).toEqual({ nx: 0, ny: 0, nz: 1 });
    expect(findNearbyWallNormalSim(lim, 0, 0, [])).toBeNull();
  });

  test('returns nearest tall box face normal across all faces with 24 HU span padding', () => {
    const tallBox: MapCollider = {
      kind: 'box',
      minX: 100,
      maxX: 200,
      minY: 0,
      maxY: 140,
      minZ: -50,
      maxZ: 50,
    };
    const fartherBox: MapCollider = {
      kind: 'box',
      minX: -120,
      maxX: -60,
      minY: 0,
      maxY: 140,
      minZ: -50,
      maxZ: 50,
    };

    expect(findNearbyWallNormalSim(60, 0, 74, [tallBox])).toEqual({ nx: -1, ny: 0, nz: 0 });
    expect(findNearbyWallNormalSim(60, 0, 75, [tallBox])).toBeNull();
    expect(findNearbyWallNormalSim(240, 0, 0, [tallBox])).toEqual({ nx: 1, ny: 0, nz: 0 });
    expect(findNearbyWallNormalSim(150, 0, -90, [tallBox])).toEqual({ nx: 0, ny: 0, nz: -1 });
    expect(findNearbyWallNormalSim(150, 0, 90, [tallBox])).toEqual({ nx: 0, ny: 0, nz: 1 });

    expect(findNearbyWallNormalSim(21, 0, 0, [fartherBox, tallBox])).toEqual({ nx: -1, ny: 0, nz: 0 });
    expect(findNearbyWallNormalSim(19, 0, 0, [fartherBox, tallBox])).toEqual({ nx: 1, ny: 0, nz: 0 });
  });

  test('ignores low boxes, boxes above probe height, and ramps', () => {
    const lowBox: MapCollider = {
      kind: 'box',
      minX: 40,
      maxX: 90,
      minY: 0,
      maxY: 55,
      minZ: -80,
      maxZ: 80,
    };
    const overheadBox: MapCollider = {
      kind: 'box',
      minX: 40,
      maxX: 90,
      minY: 33,
      maxY: 180,
      minZ: -80,
      maxZ: 80,
    };
    const ramp: MapCollider = {
      kind: 'ramp',
      minX: 40,
      maxX: 140,
      minZ: -80,
      maxZ: 80,
      baseY: 0,
      lowY: 0,
      highY: 120,
      uphillDir: '+x',
    };

    expect(findNearbyWallNormalSim(0, 0, 0, [lowBox, overheadBox, ramp])).toBeNull();

    const barelyTallBox: MapCollider = { ...lowBox, maxY: 56 };
    expect(findNearbyWallNormalSim(0, 0, 0, [barelyTallBox])).toEqual({ nx: -1, ny: 0, nz: 0 });
  });
});

describe('pickClearNavWaypointSim', () => {
  test('routes backyard exits for north and south battlements below y=48', () => {
    const northInner: NavWaypointInput = {
      posX: -120,
      posY: 10,
      posZ: -650,
      playerX: 0,
      playerZ: 0,
      dirToX: 0,
      dirToZ: 1,
      avoidDir: 1,
      forceHub: true,
    };
    expect(pickClearNavWaypointSim(northInner, [])).toEqual({ x: -530, z: -695, timer: 2.4 });

    const northOuter: NavWaypointInput = { ...northInner, posX: 470 };
    expect(pickClearNavWaypointSim(northOuter, [])).toEqual({ x: 530, z: -440, timer: 2.4 });

    const southInner: NavWaypointInput = {
      posX: 0,
      posY: 0,
      posZ: 640,
      playerX: 0,
      playerZ: 0,
      dirToX: 0,
      dirToZ: -1,
      avoidDir: 1,
      forceHub: true,
    };
    expect(pickClearNavWaypointSim(southInner, [])).toEqual({ x: 530, z: 695, timer: 2.4 });

    const southOuter: NavWaypointInput = { ...southInner, posX: -465 };
    expect(pickClearNavWaypointSim(southOuter, [])).toEqual({ x: -530, z: 440, timer: 2.4 });

    const elevated: NavWaypointInput = { ...northInner, posY: 48, forceHub: true };
    expect(pickClearNavWaypointSim(elevated, []).timer).toBe(2.6);
  });

  test('scores NAV_HUBS when forceHub is true and skips hubs within 90 HU', () => {
    const nearNorthMid: NavWaypointInput = {
      posX: 10,
      posY: 0,
      posZ: -380,
      playerX: 300,
      playerZ: -300,
      dirToX: 1,
      dirToZ: 0,
      avoidDir: 1,
      forceHub: true,
    };
    expect(pickClearNavWaypointSim(nearNorthMid, [])).toEqual({ x: 540, z: -430, timer: 2.6 });

    const southWestBot: NavWaypointInput = {
      posX: -400,
      posY: 0,
      posZ: 300,
      playerX: -200,
      playerZ: 200,
      dirToX: 1,
      dirToZ: 0,
      avoidDir: 1,
      forceHub: true,
    };
    expect(pickClearNavWaypointSim(southWestBot, [])).toEqual({ x: -540, z: 430, timer: 2.6 });
  });

  test('avoids blocking walls via 6-angle ray probes', () => {
    const rightWall: MapCollider = {
      kind: 'box',
      minX: 25,
      maxX: 60,
      minY: 0,
      maxY: 160,
      minZ: 5,
      maxZ: 260,
    };
    const input: NavWaypointInput = {
      posX: 0,
      posY: 0,
      posZ: 0,
      playerX: 300,
      playerZ: 0,
      dirToX: 1,
      dirToZ: 0,
      avoidDir: 1,
      forceHub: false,
    };
    const waypoint = pickClearNavWaypointSim(input, [rightWall]);
    expect(waypoint.timer).toBe(1.75);
    expect(waypoint.z).toBeLessThan(-100);
    expect(waypoint.x).toBeGreaterThan(50);
  });

  test('fast-check proves waypoints are always finite and clamped inside arenaHalfSize - 85', () => {
    const colliders: MapCollider[] = [
      { kind: 'box', minX: -120, maxX: 120, minY: 0, maxY: 160, minZ: 180, maxZ: 220 },
      { kind: 'box', minX: 240, maxX: 290, minY: 0, maxY: 180, minZ: -200, maxZ: 200 },
      { kind: 'ramp', minX: -320, maxX: -160, minZ: -120, maxZ: 120, baseY: 0, lowY: 0, highY: 96, uphillDir: '+x' },
    ];
    const coord = fc.double({ min: -1200, max: 1200, noNaN: true, noDefaultInfinity: true });
    const dir = fc.double({ min: -2, max: 2, noNaN: true, noDefaultInfinity: true });

    fc.assert(
      fc.property(
        coord,
        fc.double({ min: 0, max: 200, noNaN: true, noDefaultInfinity: true }),
        coord,
        coord,
        coord,
        dir,
        dir,
        fc.constantFrom(-1, 1),
        fc.boolean(),
        fc.integer({ min: 150, max: 1200 }),
        (posX, posY, posZ, playerX, playerZ, dirToX, dirToZ, avoidDir, forceHub, arenaHalfSize) => {
          const result = pickClearNavWaypointSim(
            { posX, posY, posZ, playerX, playerZ, dirToX, dirToZ, avoidDir, forceHub },
            colliders,
            arenaHalfSize
          );
          const limit = arenaHalfSize - 85;
          expect(Number.isFinite(result.x)).toBe(true);
          expect(Number.isFinite(result.z)).toBe(true);
          expect(Number.isFinite(result.timer)).toBe(true);
          expect(result.x).toBeGreaterThanOrEqual(-limit);
          expect(result.x).toBeLessThanOrEqual(limit);
          expect(result.z).toBeGreaterThanOrEqual(-limit);
          expect(result.z).toBeLessThanOrEqual(limit);
          expect(result.timer).toBeGreaterThan(0);
        }
      ),
      FC_OPTIONS
    );
  });

  test('matches between JS raycast and shipped heavysim_sim.wasm on unambiguous obstacle courses', async () => {
    const courses: Array<{ name: string; colliders: MapCollider[]; input: NavWaypointInput }> = [
      {
        name: 'front-right box wall',
        colliders: [
          { kind: 'box', minX: 30, maxX: 80, minY: 0, maxY: 160, minZ: 10, maxZ: 280 },
          { kind: 'box', minX: -220, maxX: -170, minY: 0, maxY: 160, minZ: -240, maxZ: 60 },
        ],
        input: {
          posX: 0,
          posY: 0,
          posZ: 0,
          playerX: 400,
          playerZ: 0,
          dirToX: 1,
          dirToZ: 0,
          avoidDir: 1,
          forceHub: false,
        },
      },
      {
        name: 'narrow left corridor with tall ramp obstruction',
        colliders: [
          { kind: 'box', minX: -260, maxX: -10, minY: 0, maxY: 160, minZ: -260, maxZ: -15 },
          { kind: 'ramp', minX: 40, maxX: 180, minZ: -160, maxZ: -20, baseY: 0, lowY: 0, highY: 140, uphillDir: '+x' },
        ],
        input: {
          posX: -60,
          posY: 0,
          posZ: 60,
          playerX: 120,
          playerZ: -320,
          dirToX: 180 / Math.hypot(180, -380),
          dirToZ: -380 / Math.hypot(180, -380),
          avoidDir: -1,
          forceHub: false,
        },
      },
      {
        name: 'arena corner wall penalty with interior pillar',
        colliders: [
          { kind: 'box', minX: 460, maxX: 540, minY: 0, maxY: 180, minZ: 420, maxZ: 520 },
          { kind: 'box', minX: 320, maxX: 380, minY: 0, maxY: 180, minZ: 560, maxZ: 700 },
        ],
        input: {
          posX: 600,
          posY: 0,
          posZ: 580,
          playerX: 700,
          playerZ: 700,
          dirToX: Math.SQRT1_2,
          dirToZ: Math.SQRT1_2,
          avoidDir: 1,
          forceHub: false,
        },
      },
    ];

    expect(isSimWasmActive()).toBe(false);
    const jsBeforeWasm = courses.map((course) =>
      pickClearNavWaypointSim(course.input, course.colliders)
    );

    const wasmPath = resolve(process.cwd(), 'public/wasm/heavysim_sim.wasm');
    const wasmBytes = readFileSync(wasmPath);
    const loaded = await initSimWasmFromBytes(wasmBytes);
    expect(loaded).toBe(true);

    for (let i = 0; i < courses.length; i++) {
      const course = courses[i];
      syncWorldColliders(course.colliders);
      expect(isSimWasmActive()).toBe(true);

      const wasmResult = pickClearNavWaypointSim(course.input, course.colliders);
      const jsFallbackResult = pickClearNavWaypointSim(course.input, [...course.colliders]);

      expect(wasmResult.timer).toBe(jsBeforeWasm[i].timer);
      expect(wasmResult.x).toBeCloseTo(jsBeforeWasm[i].x, 3);
      expect(wasmResult.z).toBeCloseTo(jsBeforeWasm[i].z, 3);
      expect(jsFallbackResult).toEqual(jsBeforeWasm[i]);
    }
  });
});

describe('stepBotAirStrafeSim', () => {
  test('leaves velocity and wish angle untouched at or below 25 HU/s and detaches output', () => {
    const state = {
      vx: 15,
      vz: 20,
      airWishAngle: 0.75,
      airSpeedCap: 350,
      strafeDir: 1,
      wishSpeed: 240,
      turnRateRadSec: 1.35,
    };
    const next = stepBotAirStrafeSim(state, 0.005);
    expect(next).toEqual({ vx: 15, vz: 20, airWishAngle: 0.75 });
    expect(next).not.toBe(state);
    expect(state.airWishAngle).toBe(0.75);
  });

  test('rejects non-finite or negative dt inputs', () => {
    const valid = {
      vx: 200,
      vz: 0,
      airWishAngle: 0,
      airSpeedCap: 400,
      strafeDir: 1,
      wishSpeed: 240,
      turnRateRadSec: 1.35,
    };
    expect(() => stepBotAirStrafeSim(valid, -0.005)).toThrow(RangeError);
    expect(() => stepBotAirStrafeSim(valid, Number.NaN)).toThrow(RangeError);
    expect(() => stepBotAirStrafeSim({ ...valid, vx: Number.POSITIVE_INFINITY }, 0.005)).toThrow(RangeError);
  });

  test('fast-check proves finite outputs and speed cap preservation across arbitrary states and 200 Hz steps', () => {
    const vel = fc.double({ min: -1200, max: 1200, noNaN: true, noDefaultInfinity: true });
    const angle = fc.double({ min: -Math.PI * 4, max: Math.PI * 4, noNaN: true, noDefaultInfinity: true });
    const speed = fc.double({ min: 0, max: 1200, noNaN: true, noDefaultInfinity: true });
    const turnRate = fc.double({ min: -6, max: 6, noNaN: true, noDefaultInfinity: true });
    const dt = fc.double({ min: 0, max: 0.1, noNaN: true, noDefaultInfinity: true });

    fc.assert(
      fc.property(
        vel,
        vel,
        angle,
        speed,
        fc.constantFrom(-1, 0, 1),
        speed,
        turnRate,
        dt,
        (vx, vz, airWishAngle, airSpeedCap, strafeDir, wishSpeed, turnRateRadSec, stepDt) => {
          const preHorizSpeed = Math.hypot(vx, vz);
          const result = stepBotAirStrafeSim(
            { vx, vz, airWishAngle, airSpeedCap, strafeDir, wishSpeed, turnRateRadSec },
            stepDt
          );

          expect(Number.isFinite(result.vx)).toBe(true);
          expect(Number.isFinite(result.vz)).toBe(true);
          expect(Number.isFinite(result.airWishAngle)).toBe(true);

          const postHorizSpeed = Math.hypot(result.vx, result.vz);
          const maxAllowed = Math.max(preHorizSpeed, airSpeedCap);
          expect(postHorizSpeed).toBeLessThanOrEqual(maxAllowed + 1e-9);
        }
      ),
      FC_OPTIONS
    );

    fc.assert(
      fc.property(
        vel,
        vel,
        angle,
        speed,
        fc.constantFrom(-1, 1),
        fc.double({ min: 100, max: 450, noNaN: true, noDefaultInfinity: true }),
        fc.integer({ min: 1, max: 60 }),
        (initVx, initVz, initAngle, airSpeedCap, strafeDir, wishSpeed, ticks) => {
          const initialCap = Math.max(Math.hypot(initVx, initVz), airSpeedCap);
          let vx = initVx;
          let vz = initVz;
          let airWishAngle = initAngle;
          for (let i = 0; i < ticks; i++) {
            const next = stepBotAirStrafeSim(
              { vx, vz, airWishAngle, airSpeedCap, strafeDir, wishSpeed, turnRateRadSec: 1.35 },
              0.005
            );
            expect(Math.hypot(next.vx, next.vz)).toBeLessThanOrEqual(initialCap + 1e-9);
            vx = next.vx;
            vz = next.vz;
            airWishAngle = next.airWishAngle;
          }
        }
      ),
      FC_OPTIONS
    );
  });
});
