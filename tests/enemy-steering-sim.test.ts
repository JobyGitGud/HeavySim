import * as fc from 'fast-check';
import { describe, expect, test } from 'vitest';
import { TF2 } from '../src/constants/tf2';
import type { EnemyClassId } from '../src/types';
import {
  BOT_GROUND_JUMP_Z,
  CROSSHAIR_THREAT_DOT,
  DEMO_STICKY_EXPLOSION_RADIUS,
  DEMO_STICKY_SELF_DAMAGE,
  FLOCK_SEPARATION_BUFFER,
  MEDIC_POCKET_BACK_OFFSET,
  MEDIC_POCKET_STRAFE_OFFSET,
  SCOUT_AIRDASH_SPEED,
  SCOUT_AIRDASH_Z,
  SELF_BLAST_MIN_HP,
  SOLDIER_RJ_EXPLOSION_RADIUS,
  SOLDIER_RJ_SELF_DAMAGE,
  SOLDIER_ROCKET_INTERVAL_SEC,
  STICKY_JUMP_ARM_SEC,
  applySelfBlastDamageSim,
  computeClassWishDirectionSim,
  stepDemomanStickyJumpSim,
  stepScoutAerialSim,
  stepStrafeDirectionSim,
  tryTriggerSoldierRocketJumpSim,
  type ClassWishDirectionInput,
  type DemomanStickyJumpInput,
  type DemomanStickyJumpState,
  type RngFn,
  type ScoutAerialInput,
  type ScoutAerialState,
  type SoldierRocketJumpInput,
  type SoldierRocketJumpState,
} from '../src/enemies/enemySteeringSim';

const ALL_CLASSES: readonly EnemyClassId[] = [
  'scout',
  'soldier',
  'pyro',
  'demoman',
  'heavy',
  'medic',
];

const FC_OPTIONS = { numRuns: 200, seed: 20261226 };

function createSeededRng(seed: number): RngFn {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function createSequenceRng(values: readonly number[]): RngFn {
  let index = 0;
  return () => {
    const value = values[index % values.length];
    index += 1;
    return value;
  };
}

function makeBaseWishInput(
  overrides: Partial<ClassWishDirectionInput> = {}
): ClassWishDirectionInput {
  return {
    classId: 'soldier',
    enemyId: 1,
    age: 1.0,
    pos: { x: 0, z: 0 },
    playerPos: { x: 400, z: 0 },
    radius: 22,
    strafeDir: 1,
    dt: 0.05,
    navWaypointTimer: 0,
    navWaypointX: 0,
    navWaypointZ: 0,
    avoidTimer: 0,
    avoidDir: 1,
    noLosTimer: 0,
    ...overrides,
  };
}

function makeScoutState(overrides: Partial<ScoutAerialState> = {}): ScoutAerialState {
  return {
    velX: 0,
    velY: 0,
    velZ: 0,
    grounded: true,
    aerialMode: 'none',
    strafeDir: 1,
    airStrafeDir: 1,
    airWishAngle: 0,
    airSpeedCap: SCOUT_AIRDASH_SPEED,
    airTime: 0,
    jumpCooldown: 0,
    doubleJumpPending: false,
    doubleJumpDelay: 0,
    ...overrides,
  };
}

function makeScoutInput(overrides: Partial<ScoutAerialInput> = {}): ScoutAerialInput {
  return {
    pos: { x: 0, y: 0, z: 0 },
    playerFeetPos: { x: 400, z: 0 },
    playerEyePos: { x: 400, y: 68, z: 0 },
    playerAimDir: null,
    height: 74,
    wishX: 1,
    wishZ: 0,
    age: 5.0,
    recentHitTime: -10,
    dt: 0.05,
    ...overrides,
  };
}

function makeSoldierState(
  overrides: Partial<SoldierRocketJumpState> = {}
): SoldierRocketJumpState {
  return {
    hp: 200,
    primaryClip: 4,
    activeSlot: 'primary',
    weaponKick: 0,
    velX: 0,
    velY: 0,
    velZ: 0,
    grounded: true,
    crouchTucked: false,
    aerialMode: 'none',
    strafeDir: 1,
    airStrafeDir: 1,
    airWishAngle: 0,
    airSpeedCap: 240,
    airTime: 0,
    bombShotsLeft: 0,
    bombShotCooldown: 0,
    attackCooldown: 0,
    reloadTimer: 0,
    jumpCooldown: 0,
    ...overrides,
  };
}

function makeSoldierInput(
  overrides: Partial<SoldierRocketJumpInput> = {}
): SoldierRocketJumpInput {
  return {
    pos: { x: 0, y: 0, z: 0 },
    playerFeetPos: { x: 500, z: 0 },
    playerEyePos: { x: 500, y: 68, z: 0 },
    nearbyWallNormal: null,
    dt: 0.05,
    ...overrides,
  };
}

function makeDemomanState(
  overrides: Partial<DemomanStickyJumpState> = {}
): DemomanStickyJumpState {
  return {
    hp: 175,
    activeSlot: 'primary',
    weaponKick: 0,
    velX: 0,
    velY: 0,
    velZ: 0,
    grounded: true,
    crouchTucked: false,
    aerialMode: 'none',
    strafeDir: 1,
    airStrafeDir: 1,
    airWishAngle: 0,
    airSpeedCap: 280,
    airTime: 0,
    bombShotsLeft: 0,
    bombShotCooldown: 0,
    attackCooldown: 0,
    jumpCooldown: 0,
    stickyJumpState: 'none',
    stickyJumpTimer: 0,
    stickyJumpPos: { x: 0, y: 0, z: 0 },
    ...overrides,
  };
}

function makeDemomanInput(
  overrides: Partial<DemomanStickyJumpInput> = {}
): DemomanStickyJumpInput {
  return {
    pos: { x: 0, y: 0, z: 0 },
    playerFeetPos: { x: 500, z: 0 },
    playerEyePos: { x: 500, y: 68, z: 0 },
    dt: 0.05,
    ...overrides,
  };
}

describe('exported constants', () => {
  test('match enemyManager tactical steering and launch constants', () => {
    expect(BOT_GROUND_JUMP_Z).toBe(283);
    expect(SCOUT_AIRDASH_Z).toBe(268.328);
    expect(SCOUT_AIRDASH_SPEED).toBe(400);
    expect(STICKY_JUMP_ARM_SEC).toBe(0.7);
    expect(SOLDIER_ROCKET_INTERVAL_SEC).toBe(0.8);
    expect(SELF_BLAST_MIN_HP).toBe(25);
    expect(SOLDIER_RJ_SELF_DAMAGE).toBe(34);
    expect(DEMO_STICKY_SELF_DAMAGE).toBe(52);
    expect(MEDIC_POCKET_BACK_OFFSET).toBe(145);
    expect(MEDIC_POCKET_STRAFE_OFFSET).toBe(70);
    expect(CROSSHAIR_THREAT_DOT).toBe(0.972);
    expect(FLOCK_SEPARATION_BUFFER).toBe(22);
    expect(SOLDIER_RJ_EXPLOSION_RADIUS).toBe(121);
    expect(DEMO_STICKY_EXPLOSION_RADIUS).toBe(146);
  });
});

describe('applySelfBlastDamageSim and stepStrafeDirectionSim', () => {
  test('clamps self-blast damage to SELF_BLAST_MIN_HP without healing low-HP enemies', () => {
    expect(applySelfBlastDamageSim(200, SOLDIER_RJ_SELF_DAMAGE)).toBe(166);
    expect(applySelfBlastDamageSim(50, SOLDIER_RJ_SELF_DAMAGE)).toBe(SELF_BLAST_MIN_HP);
    expect(applySelfBlastDamageSim(56, DEMO_STICKY_SELF_DAMAGE)).toBe(SELF_BLAST_MIN_HP);
    expect(applySelfBlastDamageSim(25, SOLDIER_RJ_SELF_DAMAGE)).toBe(25);
    expect(applySelfBlastDamageSim(12, DEMO_STICKY_SELF_DAMAGE)).toBe(12);
    expect(applySelfBlastDamageSim(0, SOLDIER_RJ_SELF_DAMAGE)).toBe(0);
  });

  test('flips strafe direction with class-specific timer intervals and avoids unused RNG draws', () => {
    let calls = 0;
    const countingRng: RngFn = () => {
      calls += 1;
      return 0.5;
    };

    const held = stepStrafeDirectionSim('scout', 1, 0.5, 0.2, countingRng);
    expect(held).toEqual({ strafeDir: 1, strafeTimer: 0.3, flipped: false });
    expect(calls).toBe(0);

    expect(stepStrafeDirectionSim('scout', 1, 0.05, 0.05, () => 0)).toEqual({
      strafeDir: -1,
      strafeTimer: 0.65,
      flipped: true,
    });
    expect(stepStrafeDirectionSim('scout', -1, 0.05, 0.05, () => 1)).toEqual({
      strafeDir: 1,
      strafeTimer: 1.5,
      flipped: true,
    });

    expect(stepStrafeDirectionSim('pyro', 1, 0.01, 0.05, () => 0)).toEqual({
      strafeDir: -1,
      strafeTimer: 0.55,
      flipped: true,
    });
    const pyroHigh = stepStrafeDirectionSim('pyro', 1, 0.01, 0.05, () => 1);
    expect(pyroHigh.strafeDir).toBe(-1);
    expect(pyroHigh.strafeTimer).toBeCloseTo(1.2, 10);
    expect(pyroHigh.flipped).toBe(true);

    for (const classId of ['soldier', 'demoman', 'heavy', 'medic'] as const) {
      const low = stepStrafeDirectionSim(classId, 1, 0.01, 0.05, () => 0);
      const high = stepStrafeDirectionSim(classId, -1, 0.01, 0.05, () => 1);
      expect(low.strafeDir).toBe(-1);
      expect(low.strafeTimer).toBeCloseTo(1.2, 10);
      expect(high.strafeDir).toBe(1);
      expect(high.strafeTimer).toBeCloseTo(2.6, 10);
    }
  });
});

describe('computeClassWishDirectionSim', () => {
  test('computes distinct range-band wish directions and speed multipliers across all 6 classes', () => {
    const scoutFar = computeClassWishDirectionSim(
      makeBaseWishInput({ classId: 'scout', playerPos: { x: 500, z: 0 } })
    );
    const scoutClose = computeClassWishDirectionSim(
      makeBaseWishInput({ classId: 'scout', playerPos: { x: 100, z: 0 } })
    );
    expect(scoutFar.wishX).toBeGreaterThan(0.5);
    expect(scoutFar.wishZ).toBeGreaterThan(0.5);
    expect(scoutClose.wishX).toBeLessThan(-0.4);
    expect(scoutFar.speedMult).toBe(1);

    const soldierFar = computeClassWishDirectionSim(
      makeBaseWishInput({ classId: 'soldier', playerPos: { x: 650, z: 0 } })
    );
    const soldierClose = computeClassWishDirectionSim(
      makeBaseWishInput({ classId: 'soldier', playerPos: { x: 180, z: 0 } })
    );
    expect(soldierFar.wishX).toBeGreaterThan(0.6);
    expect(soldierClose.wishX).toBeLessThan(-0.4);

    const pyroFarA = computeClassWishDirectionSim(
      makeBaseWishInput({ classId: 'pyro', enemyId: 2, age: 0.1, playerPos: { x: 350, z: 0 } })
    );
    const pyroFarB = computeClassWishDirectionSim(
      makeBaseWishInput({ classId: 'pyro', enemyId: 2, age: 0.75, playerPos: { x: 350, z: 0 } })
    );
    const pyroClose = computeClassWishDirectionSim(
      makeBaseWishInput({ classId: 'pyro', playerPos: { x: 90, z: 0 } })
    );
    expect(pyroFarA.wishX).toBeGreaterThan(0.6);
    expect(Math.sign(pyroFarA.wishZ)).not.toBe(Math.sign(pyroFarB.wishZ));
    expect(pyroClose.wishX).toBeLessThan(0);

    const demoArmFar = computeClassWishDirectionSim(
      makeBaseWishInput({
        classId: 'demoman',
        pos: { x: 0, z: 0 },
        playerPos: { x: 500, z: 0 },
        stickyJumpState: 'arming',
        stickyJumpPos: { x: 0, z: -120 },
      })
    );
    expect(demoArmFar.speedMult).toBe(0.88);
    expect(demoArmFar.wishZ).toBeCloseTo(-1, 6);

    const demoArmNear = computeClassWishDirectionSim(
      makeBaseWishInput({
        classId: 'demoman',
        pos: { x: 0, z: 0 },
        playerPos: { x: 500, z: 0 },
        stickyJumpState: 'arming',
        stickyJumpPos: { x: 10, z: 0 },
      })
    );
    expect(demoArmNear.speedMult).toBe(0.88);
    expect(demoArmNear.wishX).toBeGreaterThan(0.9);

    const heavyIdle = computeClassWishDirectionSim(
      makeBaseWishInput({ classId: 'heavy', heavyPhase: 'idle', playerPos: { x: 520, z: 0 } })
    );
    const heavySpinup = computeClassWishDirectionSim(
      makeBaseWishInput({ classId: 'heavy', heavyPhase: 'spinup', playerPos: { x: 520, z: 0 } })
    );
    const heavyFiring = computeClassWishDirectionSim(
      makeBaseWishInput({ classId: 'heavy', heavyPhase: 'firing', playerPos: { x: 180, z: 0 } })
    );
    expect(heavyIdle.speedMult).toBe(1);
    expect(heavySpinup.speedMult).toBeCloseTo(TF2.SPEED_REVVED / TF2.SPEED_WALK, 10);
    expect(heavyFiring.speedMult).toBeCloseTo(TF2.SPEED_REVVED / TF2.SPEED_WALK, 10);
    expect(heavyFiring.wishX).toBeLessThan(0);
  });

  test('positions Medic 145 HU behind pocket away from player plus 70 HU strafe offset', () => {
    const pocketPos = { x: 200, z: 0 };
    const playerPos = { x: 600, z: 0 };
    const desiredX = pocketPos.x - MEDIC_POCKET_BACK_OFFSET;
    const desiredZ = pocketPos.z + MEDIC_POCKET_STRAFE_OFFSET;

    const medicInFrontOfPocket = computeClassWishDirectionSim(
      makeBaseWishInput({
        classId: 'medic',
        pos: { x: 260, z: 0 },
        playerPos,
        pocketPos,
        strafeDir: 1,
      })
    );
    const expectedDx = desiredX - 260;
    const expectedDz = desiredZ - 0;
    const expectedLen = Math.hypot(expectedDx, expectedDz);
    expect(medicInFrontOfPocket.wishX).toBeCloseTo(expectedDx / expectedLen, 6);
    expect(medicInFrontOfPocket.wishZ).toBeCloseTo(expectedDz / expectedLen, 6);
    expect(medicInFrontOfPocket.wishX).toBeLessThan(0);

    const medicAtDesired = computeClassWishDirectionSim(
      makeBaseWishInput({
        classId: 'medic',
        pos: { x: desiredX, z: desiredZ },
        playerPos,
        pocketPos,
        strafeDir: 1,
      })
    );
    expect(
      medicAtDesired.wishX * medicAtDesired.dirToX +
        medicAtDesired.wishZ * medicAtDesired.dirToZ
    ).toBeCloseTo(0, 6);
    expect(
      medicAtDesired.wishX * medicAtDesired.rightX +
        medicAtDesired.wishZ * medicAtDesired.rightZ
    ).toBeCloseTo(1, 6);

    const soloMedicClose = computeClassWishDirectionSim(
      makeBaseWishInput({
        classId: 'medic',
        pos: { x: 0, z: 0 },
        playerPos: { x: 200, z: 0 },
        pocketPos: null,
        strafeDir: 1,
      })
    );
    expect(soloMedicClose.wishX).toBeLessThan(-0.5);
  });

  test('applies nav-waypoint override, avoidTimer bias, noLos push, and flock separation', () => {
    const navOverride = computeClassWishDirectionSim(
      makeBaseWishInput({
        classId: 'heavy',
        pos: { x: 0, z: 0 },
        playerPos: { x: 400, z: 0 },
        navWaypointTimer: 1.0,
        navWaypointX: 0,
        navWaypointZ: -200,
        dt: 0.25,
      })
    );
    expect(navOverride.wishX).toBeCloseTo(0, 6);
    expect(navOverride.wishZ).toBeCloseTo(-1, 6);
    expect(navOverride.navWaypointTimer).toBeCloseTo(0.75, 10);
    expect(navOverride.reachedNavWaypoint).toBe(false);

    const navReached = computeClassWishDirectionSim(
      makeBaseWishInput({
        classId: 'heavy',
        pos: { x: 0, z: 0 },
        playerPos: { x: 520, z: 0 },
        navWaypointTimer: 1.0,
        navWaypointX: 0,
        navWaypointZ: -40,
        dt: 0.1,
      })
    );
    expect(navReached.navWaypointTimer).toBe(0);
    expect(navReached.reachedNavWaypoint).toBe(true);
    expect(navReached.wishX).toBeGreaterThan(0.8);

    const avoidSteer = computeClassWishDirectionSim(
      makeBaseWishInput({
        classId: 'soldier',
        pos: { x: 0, z: 0 },
        playerPos: { x: 400, z: 0 },
        strafeDir: 1,
        avoidTimer: 0.5,
        avoidDir: -1,
        dt: 0.1,
      })
    );
    expect(avoidSteer.avoidTimer).toBeCloseTo(0.4, 10);
    expect(avoidSteer.wishZ).toBeLessThan(0);

    const soldierNoLos = computeClassWishDirectionSim(
      makeBaseWishInput({
        classId: 'soldier',
        pos: { x: 0, z: 0 },
        playerPos: { x: 200, z: 0 },
        noLosTimer: 1.5,
      })
    );
    expect(soldierNoLos.wishX).toBeGreaterThan(0.9);

    const medicNoLos = computeClassWishDirectionSim(
      makeBaseWishInput({
        classId: 'medic',
        pos: { x: 0, z: 0 },
        playerPos: { x: 200, z: 0 },
        pocketPos: null,
        noLosTimer: 2.0,
      })
    );
    expect(medicNoLos.wishX).toBeLessThan(0);

    const crowded = computeClassWishDirectionSim(
      makeBaseWishInput({
        classId: 'soldier',
        enemyId: 10,
        pos: { x: 0, z: 0 },
        playerPos: { x: 400, z: 0 },
        radius: 22,
        strafeDir: 0,
        allies: [
          { id: 10, x: 0, z: 0, radius: 22, alive: true },
          { id: 11, x: 10, z: 0, radius: 22, alive: true },
          { id: 12, x: -10, z: 0, radius: 22, alive: false },
          { id: 13, x: 0, z: 100, radius: 22, alive: true },
        ],
      })
    );
    expect(crowded.wishX).toBeCloseTo(-1, 6);
    expect(crowded.wishZ).toBeCloseTo(0, 6);
  });
});

describe('stepScoutAerialSim', () => {
  test('initiates grounded jump with BOT_GROUND_JUMP_Z and speed floor boost', () => {
    const res = stepScoutAerialSim(
      makeScoutState({ velX: 100, velZ: 0, strafeDir: -1, jumpCooldown: 0.02 }),
      makeScoutInput({ wishX: 0.6, wishZ: 0.8, dt: 0.05 }),
      createSequenceRng([0.5, 0.25])
    );

    expect(res.event).toBe('ground_jump');
    expect(res.doubleJumpReason).toBeNull();
    expect(res.state.grounded).toBe(false);
    expect(res.state.aerialMode).toBe('scout_air');
    expect(res.state.velY).toBe(BOT_GROUND_JUMP_Z);
    expect(res.state.velX).toBeCloseTo(0.6 * SCOUT_AIRDASH_SPEED, 6);
    expect(res.state.velZ).toBeCloseTo(0.8 * SCOUT_AIRDASH_SPEED, 6);
    expect(res.state.doubleJumpPending).toBe(true);
    expect(res.state.doubleJumpDelay).toBeCloseTo(0.28 + 0.5 * 0.22, 10);
    expect(res.state.jumpCooldown).toBeCloseTo(2.0 + 0.25 * 1.8, 10);
    expect(res.state.airStrafeDir).toBe(-1);

    const fastLaunch = stepScoutAerialSim(
      makeScoutState({ velX: 380, velZ: 0, jumpCooldown: 0 }),
      makeScoutInput({ wishX: 0, wishZ: 1 }),
      createSequenceRng([0, 0])
    );
    expect(fastLaunch.event).toBe('ground_jump');
    expect(fastLaunch.state.velX).toBe(380);
    expect(fastLaunch.state.velZ).toBe(0);

    const tooFar = stepScoutAerialSim(
      makeScoutState({ jumpCooldown: 0 }),
      makeScoutInput({ playerFeetPos: { x: 800, z: 0 } }),
      createSequenceRng([0.5, 0.5])
    );
    expect(tooFar.event).toBe('none');
    expect(tooFar.state.grounded).toBe(true);
  });

  test('triggers airborne double-jump on recent hit, crosshair threat, and apex fall', () => {
    const airborneBase = makeScoutState({
      grounded: false,
      aerialMode: 'scout_air',
      velX: 0,
      velY: 120,
      velZ: 200,
      strafeDir: 1,
      airStrafeDir: 1,
      airTime: 0.2,
      doubleJumpPending: true,
      doubleJumpDelay: 0.3,
    });

    const hitTrigger = stepScoutAerialSim(
      airborneBase,
      makeScoutInput({ age: 5.0, recentHitTime: 4.88, dt: 0.05 }),
      () => {
        throw new Error('double-jump should not draw RNG');
      }
    );
    expect(hitTrigger.event).toBe('double_jump');
    expect(hitTrigger.doubleJumpReason).toBe('recent_hit');
    expect(hitTrigger.state.doubleJumpPending).toBe(false);
    expect(hitTrigger.state.velY).toBe(SCOUT_AIRDASH_Z);
    expect(Math.hypot(hitTrigger.state.velX, hitTrigger.state.velZ)).toBeCloseTo(
      SCOUT_AIRDASH_SPEED,
      6
    );
    expect(hitTrigger.state.strafeDir).toBe(-1);
    expect(hitTrigger.state.airStrafeDir).toBe(-1);

    const scoutCenterY = 0 + 74 * 0.55;
    const toScoutX = 0 - 400;
    const toScoutY = scoutCenterY - 68;
    const toScoutZ = 0;
    const len = Math.hypot(toScoutX, toScoutY, toScoutZ);
    const directAim = { x: toScoutX / len, y: toScoutY / len, z: toScoutZ / len };

    const threatTrigger = stepScoutAerialSim(
      airborneBase,
      makeScoutInput({
        age: 5.0,
        recentHitTime: 1.0,
        playerAimDir: directAim,
        dt: 0.05,
      }),
      () => 0
    );
    expect(threatTrigger.event).toBe('double_jump');
    expect(threatTrigger.doubleJumpReason).toBe('crosshair_threat');
    expect(threatTrigger.state.velY).toBe(SCOUT_AIRDASH_Z);
    expect(Math.hypot(threatTrigger.state.velX, threatTrigger.state.velZ)).toBeCloseTo(
      SCOUT_AIRDASH_SPEED,
      6
    );

    const offAim = { x: -0.9, y: 0, z: Math.sqrt(1 - 0.81) };
    const noThreat = stepScoutAerialSim(
      airborneBase,
      makeScoutInput({ age: 5.0, recentHitTime: 1.0, playerAimDir: offAim, dt: 0.05 }),
      () => 0
    );
    expect(noThreat.event).toBe('none');
    expect(noThreat.state.doubleJumpPending).toBe(true);

    const waitingAtApex = stepScoutAerialSim(
      makeScoutState({
        ...airborneBase,
        velY: -10,
        doubleJumpDelay: 0.01,
      }),
      makeScoutInput({ dt: 0.05 }),
      () => 0
    );
    expect(waitingAtApex.event).toBe('none');

    const apexFallTrigger = stepScoutAerialSim(
      makeScoutState({
        ...airborneBase,
        velY: -40,
        doubleJumpDelay: 0.02,
      }),
      makeScoutInput({ dt: 0.05 }),
      () => 0
    );
    expect(apexFallTrigger.event).toBe('double_jump');
    expect(apexFallTrigger.doubleJumpReason).toBe('apex_fall');
    expect(apexFallTrigger.state.velY).toBe(SCOUT_AIRDASH_Z);
    expect(Math.hypot(apexFallTrigger.state.velX, apexFallTrigger.state.velZ)).toBeCloseTo(
      SCOUT_AIRDASH_SPEED,
      6
    );
  });
});

describe('tryTriggerSoldierRocketJumpSim', () => {
  test('distinguishes wall-skip from ground-blast launches with self-blast and explosion descriptors', () => {
    const groundRes = tryTriggerSoldierRocketJumpSim(
      makeSoldierState({ hp: 200, primaryClip: 4, strafeDir: 1 }),
      makeSoldierInput({ nearbyWallNormal: null }),
      createSequenceRng([0.5, 0.5, 0.5])
    );
    const wallRes = tryTriggerSoldierRocketJumpSim(
      makeSoldierState({ hp: 200, primaryClip: 4, strafeDir: 1 }),
      makeSoldierInput({ nearbyWallNormal: { x: 1, z: 0 } }),
      createSequenceRng([0.5, 0.5, 0.5])
    );

    expect(groundRes.triggered).toBe(true);
    expect(groundRes.launchKind).toBe('ground_blast');
    expect(wallRes.triggered).toBe(true);
    expect(wallRes.launchKind).toBe('wall_skip');

    const groundHoriz = Math.hypot(groundRes.state.velX, groundRes.state.velZ);
    const wallHoriz = Math.hypot(wallRes.state.velX, wallRes.state.velZ);
    expect(wallHoriz).toBeGreaterThan(groundHoriz);
    expect(wallRes.state.velY).toBeLessThan(groundRes.state.velY);

    expect(wallHoriz).toBeCloseTo(720 + 0.5 * 150, 6);
    expect(wallRes.state.velY).toBeCloseTo(355 + 0.5 * 85, 6);
    expect(groundHoriz).toBeCloseTo(590 + 0.5 * 160, 6);
    expect(groundRes.state.velY).toBeCloseTo(485 + 0.5 * 110, 6);

    expect(wallRes.explosion?.pos).toEqual({ x: -26, y: 26, z: 0 });
    expect(wallRes.explosion?.radius).toBe(SOLDIER_RJ_EXPLOSION_RADIUS);
    expect(groundRes.explosion?.pos.y).toBe(4);
    expect(groundRes.explosion?.radius).toBe(SOLDIER_RJ_EXPLOSION_RADIUS);

    for (const res of [groundRes, wallRes]) {
      expect(res.state.hp).toBe(200 - SOLDIER_RJ_SELF_DAMAGE);
      expect(res.state.primaryClip).toBe(3);
      expect(res.state.activeSlot).toBe('primary');
      expect(res.state.weaponKick).toBe(1.0);
      expect(res.state.grounded).toBe(false);
      expect(res.state.crouchTucked).toBe(true);
      expect(res.state.aerialMode).toBe('rj_bomb');
      expect(res.state.bombShotsLeft).toBe(2);
      expect(res.state.bombShotCooldown).toBe(SOLDIER_ROCKET_INTERVAL_SEC);
      expect(res.state.attackCooldown).toBe(SOLDIER_ROCKET_INTERVAL_SEC);
      expect(res.state.jumpCooldown).toBeCloseTo(5.2 + 0.5 * 3.2, 10);
      expect(res.firedSlot).toBe('primary');
    }

    const wallFacingAway = tryTriggerSoldierRocketJumpSim(
      makeSoldierState(),
      makeSoldierInput({ nearbyWallNormal: { x: -1, z: 0 } }),
      createSequenceRng([0.5, 0.5, 0.5])
    );
    expect(wallFacingAway.launchKind).toBe('ground_blast');
  });

  test('enforces Soldier rocket-jump eligibility gates', () => {
    const blockedCases: Array<[Partial<SoldierRocketJumpState>, Partial<SoldierRocketJumpInput>]> = [
      [{ grounded: false }, {}],
      [{ jumpCooldown: 1.0 }, {}],
      [{ attackCooldown: 0.1 }, {}],
      [{ reloadTimer: 0.2 }, {}],
      [{ hp: 75 }, {}],
      [{ primaryClip: 1 }, {}],
      [{}, { playerFeetPos: { x: 250, z: 0 } }],
      [{}, { playerFeetPos: { x: 960, z: 0 } }],
    ];

    for (const [stateOver, inputOver] of blockedCases) {
      const res = tryTriggerSoldierRocketJumpSim(
        makeSoldierState(stateOver),
        makeSoldierInput(inputOver),
        () => {
          throw new Error('ineligible rocket jump should not draw RNG');
        }
      );
      expect(res.triggered).toBe(false);
      expect(res.launchKind).toBeNull();
      expect(res.explosion).toBeNull();
      expect(res.firedSlot).toBeNull();
    }
  });
});

describe('stepDemomanStickyJumpSim', () => {
  test('places sticky, counts down arming timer, and detonates with launch and self-blast', () => {
    const placed = stepDemomanStickyJumpSim(
      makeDemomanState({ hp: 175, jumpCooldown: 0 }),
      makeDemomanInput({ pos: { x: 0, y: 0, z: 0 }, playerFeetPos: { x: 500, z: 0 }, dt: 0.05 }),
      () => {
        throw new Error('placing sticky should not draw RNG');
      }
    );
    expect(placed.event).toBe('placed');
    expect(placed.firedSlot).toBe('secondary');
    expect(placed.state.activeSlot).toBe('secondary');
    expect(placed.state.weaponKick).toBe(0.75);
    expect(placed.state.stickyJumpState).toBe('arming');
    expect(placed.state.stickyJumpTimer).toBe(STICKY_JUMP_ARM_SEC);
    expect(placed.state.attackCooldown).toBeCloseTo(STICKY_JUMP_ARM_SEC + 0.25, 10);
    expect(placed.state.stickyJumpPos).toEqual({ x: 110, y: 4.5, z: 0 });

    const midArm = stepDemomanStickyJumpSim(
      placed.state,
      makeDemomanInput({ pos: { x: 80, y: 0, z: 0 }, dt: 0.35 }),
      () => 0
    );
    expect(midArm.event).toBe('arming');
    expect(midArm.state.stickyJumpTimer).toBeCloseTo(0.35, 10);
    expect(midArm.armFraction).toBeCloseTo(0.5, 6);

    const detonated = stepDemomanStickyJumpSim(
      midArm.state,
      makeDemomanInput({ pos: { x: 105, y: 0, z: 0 }, dt: 0.35 }),
      createSequenceRng([0.5, 0.25, 0.75])
    );
    expect(detonated.event).toBe('detonated');
    expect(detonated.state.stickyJumpState).toBe('none');
    expect(detonated.state.stickyJumpTimer).toBe(0);
    expect(detonated.state.hp).toBe(175 - DEMO_STICKY_SELF_DAMAGE);
    expect(detonated.state.grounded).toBe(false);
    expect(detonated.state.crouchTucked).toBe(true);
    expect(detonated.state.aerialMode).toBe('sticky_jump');
    expect(detonated.state.bombShotsLeft).toBe(1);
    expect(detonated.state.bombShotCooldown).toBe(0.36);
    expect(detonated.state.attackCooldown).toBe(0.42);
    expect(detonated.state.jumpCooldown).toBeCloseTo(6.4 + 0.75 * 3.4, 10);
    expect(Math.hypot(detonated.state.velX, detonated.state.velZ)).toBeCloseTo(
      740 + 0.5 * 170,
      6
    );
    expect(detonated.state.velY).toBeCloseTo(445 + 0.25 * 105, 6);
    expect(detonated.explosion?.pos).toEqual({ x: 110, y: 4.5, z: 0 });
    expect(detonated.explosion?.radius).toBe(DEMO_STICKY_EXPLOSION_RADIUS);
  });

  test('aborts arming sticky when too far or at low HP and respects placement gates', () => {
    const armingState = makeDemomanState({
      hp: 140,
      stickyJumpState: 'arming',
      stickyJumpTimer: 0.4,
      stickyJumpPos: { x: 110, y: 4.5, z: 0 },
    });

    const tooFarAbort = stepDemomanStickyJumpSim(
      armingState,
      makeDemomanInput({ pos: { x: 400, y: 0, z: 0 }, dt: 0.05 }),
      () => 0
    );
    expect(tooFarAbort.event).toBe('aborted');
    expect(tooFarAbort.abortReason).toBe('too_far');
    expect(tooFarAbort.state.stickyJumpState).toBe('none');
    expect(tooFarAbort.state.stickyJumpTimer).toBe(0);
    expect(tooFarAbort.state.jumpCooldown).toBe(2.4);
    expect(tooFarAbort.explosion).toBeNull();

    const lowHpAbort = stepDemomanStickyJumpSim(
      { ...armingState, hp: 55 },
      makeDemomanInput({ pos: { x: 110, y: 0, z: 0 }, dt: 0.05 }),
      () => 0
    );
    expect(lowHpAbort.event).toBe('aborted');
    expect(lowHpAbort.abortReason).toBe('low_hp');
    expect(lowHpAbort.state.stickyJumpState).toBe('none');
    expect(lowHpAbort.state.jumpCooldown).toBe(2.4);

    const blockedPlacement: Array<[Partial<DemomanStickyJumpState>, Partial<DemomanStickyJumpInput>]> = [
      [{ grounded: false }, {}],
      [{ jumpCooldown: 1 }, {}],
      [{ hp: 95 }, {}],
      [{}, { playerFeetPos: { x: 320, z: 0 } }],
      [{}, { playerFeetPos: { x: 980, z: 0 } }],
    ];
    for (const [stateOver, inputOver] of blockedPlacement) {
      const res = stepDemomanStickyJumpSim(
        makeDemomanState(stateOver),
        makeDemomanInput(inputOver),
        () => 0
      );
      expect(res.event).toBe('none');
      expect(res.state.stickyJumpState).toBe('none');
    }
  });
});

describe('finite input validation', () => {
  test('throws RangeError on non-finite inputs, negative dt, or invalid RNG values', () => {
    expect(() => applySelfBlastDamageSim(Number.NaN, 34)).toThrow(RangeError);
    expect(() => applySelfBlastDamageSim(100, -1)).toThrow(RangeError);
    expect(() => applySelfBlastDamageSim(Number.POSITIVE_INFINITY, 34)).toThrow(RangeError);

    expect(() => stepStrafeDirectionSim('scout', 1, 0.1, -0.01, () => 0.5)).toThrow(RangeError);
    expect(() => stepStrafeDirectionSim('scout', Number.NaN, 0.1, 0.01, () => 0.5)).toThrow(
      RangeError
    );
    expect(() => stepStrafeDirectionSim('scout', 1, 0, 0.01, () => Number.NaN)).toThrow(RangeError);
    expect(() => stepStrafeDirectionSim('scout', 1, 0, 0.01, () => 1.5)).toThrow(RangeError);

    expect(() => computeClassWishDirectionSim(makeBaseWishInput({ dt: -0.05 }))).toThrow(RangeError);
    expect(() =>
      computeClassWishDirectionSim(makeBaseWishInput({ pos: { x: Number.NaN, z: 0 } }))
    ).toThrow(RangeError);
    expect(() =>
      computeClassWishDirectionSim(
        makeBaseWishInput({ allies: [{ x: 0, z: 0, radius: -5 }] })
      )
    ).toThrow(RangeError);

    expect(() =>
      stepScoutAerialSim(makeScoutState(), makeScoutInput({ dt: -0.01 }), () => 0.5)
    ).toThrow(RangeError);
    expect(() =>
      stepScoutAerialSim(
        makeScoutState({ velY: Number.POSITIVE_INFINITY }),
        makeScoutInput(),
        () => 0.5
      )
    ).toThrow(RangeError);

    expect(() =>
      tryTriggerSoldierRocketJumpSim(makeSoldierState(), makeSoldierInput({ dt: -1 }), () => 0.5)
    ).toThrow(RangeError);
    expect(() =>
      tryTriggerSoldierRocketJumpSim(
        makeSoldierState(),
        makeSoldierInput({ nearbyWallNormal: { x: Number.NaN, z: 0 } }),
        () => 0.5
      )
    ).toThrow(RangeError);

    expect(() =>
      stepDemomanStickyJumpSim(makeDemomanState(), makeDemomanInput({ dt: -0.1 }), () => 0.5)
    ).toThrow(RangeError);
    expect(() =>
      stepDemomanStickyJumpSim(
        makeDemomanState({ stickyJumpPos: { x: 0, y: Number.NaN, z: 0 } }),
        makeDemomanInput(),
        () => 0.5
      )
    ).toThrow(RangeError);
  });
});

describe('fast-check invariants', () => {
  const coordArb = fc.double({ min: -2000, max: 2000, noNaN: true, noDefaultInfinity: true });
  const dtArb = fc.double({ min: 0, max: 0.25, noNaN: true, noDefaultInfinity: true });
  const classArb = fc.constantFrom<EnemyClassId>(...ALL_CLASSES);
  const signArb = fc.constantFrom(-1, 1);

  test('computeClassWishDirectionSim always outputs normalized wish vectors and finite values', () => {
    const allyArb = fc.record({
      id: fc.integer({ min: 1, max: 40 }),
      x: coordArb,
      z: coordArb,
      radius: fc.double({ min: 12, max: 32, noNaN: true, noDefaultInfinity: true }),
      alive: fc.boolean(),
    });

    fc.assert(
      fc.property(
        classArb,
        fc.integer({ min: 1, max: 40 }),
        fc.double({ min: 0, max: 600, noNaN: true, noDefaultInfinity: true }),
        coordArb,
        coordArb,
        coordArb,
        coordArb,
        signArb,
        dtArb,
        fc.double({ min: 0, max: 2, noNaN: true, noDefaultInfinity: true }),
        coordArb,
        coordArb,
        fc.double({ min: 0, max: 1, noNaN: true, noDefaultInfinity: true }),
        signArb,
        fc.double({ min: 0, max: 4, noNaN: true, noDefaultInfinity: true }),
        fc.constantFrom<'idle' | 'spinup' | 'firing'>('idle', 'spinup', 'firing'),
        fc.constantFrom<'none' | 'arming'>('none', 'arming'),
        fc.option(fc.record({ x: coordArb, z: coordArb }), { nil: null }),
        fc.option(fc.record({ x: coordArb, z: coordArb }), { nil: null }),
        fc.array(allyArb, { maxLength: 8 }),
        (
          classId,
          enemyId,
          age,
          ex,
          ez,
          px,
          pz,
          strafeDir,
          dt,
          navWaypointTimer,
          navWaypointX,
          navWaypointZ,
          avoidTimer,
          avoidDir,
          noLosTimer,
          heavyPhase,
          stickyJumpState,
          stickyJumpPos,
          pocketPos,
          allies
        ) => {
          const result = computeClassWishDirectionSim({
            classId,
            enemyId,
            age,
            pos: { x: ex, z: ez },
            playerPos: { x: px, z: pz },
            radius: 22,
            strafeDir,
            dt,
            navWaypointTimer,
            navWaypointX,
            navWaypointZ,
            avoidTimer,
            avoidDir,
            noLosTimer,
            heavyPhase,
            stickyJumpState,
            stickyJumpPos,
            pocketPos,
            allies,
          });

          const length = Math.hypot(result.wishX, result.wishZ);
          expect(Number.isFinite(result.wishX)).toBe(true);
          expect(Number.isFinite(result.wishZ)).toBe(true);
          expect(Number.isFinite(result.speedMult)).toBe(true);
          expect(result.speedMult).toBeGreaterThan(0);
          expect(length === 0 || Math.abs(length - 1) < 1e-6).toBe(true);
          expect(result.navWaypointTimer).toBeGreaterThanOrEqual(0);
          expect(result.avoidTimer).toBeGreaterThanOrEqual(0);
        }
      ),
      FC_OPTIONS
    );
  });

  test('applySelfBlastDamageSim never kills or heals across arbitrary HP and blast damage', () => {
    fc.assert(
      fc.property(
        fc.double({ min: 0, max: 600, noNaN: true, noDefaultInfinity: true }),
        fc.double({ min: 0, max: 300, noNaN: true, noDefaultInfinity: true }),
        (hp, amount) => {
          const nextHp = applySelfBlastDamageSim(hp, amount);
          expect(Number.isFinite(nextHp)).toBe(true);
          expect(nextHp).toBeLessThanOrEqual(hp);
          if (hp <= SELF_BLAST_MIN_HP) {
            expect(nextHp).toBe(hp);
          } else {
            expect(nextHp).toBeGreaterThanOrEqual(SELF_BLAST_MIN_HP);
          }
          if (hp > 0) {
            expect(nextHp).toBeGreaterThan(0);
          }
        }
      ),
      FC_OPTIONS
    );
  });

  test('aerial launches produce finite velocities/timers and deterministic repeatability for identical seeds', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 1_000_000 }),
        coordArb,
        coordArb,
        coordArb,
        coordArb,
        signArb,
        fc.double({ min: 1, max: 250, noNaN: true, noDefaultInfinity: true }),
        fc.integer({ min: 0, max: 4 }),
        fc.option(
          fc.record({
            x: fc.double({ min: -1, max: 1, noNaN: true, noDefaultInfinity: true }),
            z: fc.double({ min: -1, max: 1, noNaN: true, noDefaultInfinity: true }),
          }),
          { nil: null }
        ),
        dtArb,
        (seed, ex, ez, px, pz, strafeDir, hp, clip, wallNormal, dt) => {
          const runOnce = () => {
            const rng = createSeededRng(seed);
            const strafe = stepStrafeDirectionSim('scout', strafeDir, 0.01, dt, rng);
            const wish = computeClassWishDirectionSim(
              makeBaseWishInput({
                classId: 'scout',
                pos: { x: ex, z: ez },
                playerPos: { x: px, z: pz },
                strafeDir: strafe.strafeDir,
                dt,
              })
            );
            const scout = stepScoutAerialSim(
              makeScoutState({ strafeDir: strafe.strafeDir, jumpCooldown: 0 }),
              makeScoutInput({
                pos: { x: ex, y: 0, z: ez },
                playerFeetPos: { x: px, z: pz },
                playerEyePos: { x: px, y: 68, z: pz },
                wishX: wish.wishX,
                wishZ: wish.wishZ,
                dt,
              }),
              rng
            );
            const soldier = tryTriggerSoldierRocketJumpSim(
              makeSoldierState({ hp, primaryClip: clip, strafeDir }),
              makeSoldierInput({
                pos: { x: ex, y: 0, z: ez },
                playerFeetPos: { x: px, z: pz },
                playerEyePos: { x: px, y: 68, z: pz },
                nearbyWallNormal: wallNormal,
                dt,
              }),
              rng
            );
            const demoPlace = stepDemomanStickyJumpSim(
              makeDemomanState({ hp, strafeDir }),
              makeDemomanInput({
                pos: { x: ex, y: 0, z: ez },
                playerFeetPos: { x: px, z: pz },
                playerEyePos: { x: px, y: 68, z: pz },
                dt,
              }),
              rng
            );
            const demoStep = stepDemomanStickyJumpSim(
              demoPlace.state,
              makeDemomanInput({
                pos: { x: ex, y: 0, z: ez },
                playerFeetPos: { x: px, z: pz },
                playerEyePos: { x: px, y: 68, z: pz },
                dt: STICKY_JUMP_ARM_SEC,
              }),
              rng
            );
            return { strafe, wish, scout, soldier, demoPlace, demoStep };
          };

          const first = runOnce();
          const second = runOnce();
          expect(first).toEqual(second);

          const finiteValues = [
            first.strafe.strafeTimer,
            first.scout.state.velX,
            first.scout.state.velY,
            first.scout.state.velZ,
            first.scout.state.jumpCooldown,
            first.scout.state.doubleJumpDelay,
            first.soldier.state.hp,
            first.soldier.state.velX,
            first.soldier.state.velY,
            first.soldier.state.velZ,
            first.soldier.state.jumpCooldown,
            first.demoStep.state.hp,
            first.demoStep.state.velX,
            first.demoStep.state.velY,
            first.demoStep.state.velZ,
            first.demoStep.state.jumpCooldown,
          ];
          for (const value of finiteValues) {
            expect(Number.isFinite(value)).toBe(true);
          }

          if (first.soldier.triggered) {
            expect(first.soldier.state.hp).toBeGreaterThanOrEqual(SELF_BLAST_MIN_HP);
            expect(first.soldier.state.crouchTucked).toBe(true);
            expect(first.soldier.state.aerialMode).toBe('rj_bomb');
          }
          if (first.demoStep.event === 'detonated') {
            expect(first.demoStep.state.hp).toBeGreaterThanOrEqual(SELF_BLAST_MIN_HP);
            expect(first.demoStep.state.crouchTucked).toBe(true);
            expect(first.demoStep.state.aerialMode).toBe('sticky_jump');
          }
        }
      ),
      FC_OPTIONS
    );
  });
});
