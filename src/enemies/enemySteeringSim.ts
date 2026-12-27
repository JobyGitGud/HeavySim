import { TF2 } from '../constants/tf2';
import type { EnemyClassId } from '../types';

export const BOT_GROUND_JUMP_Z = 283;
export const SCOUT_AIRDASH_Z = 268.328;
export const SCOUT_AIRDASH_SPEED = 400;
export const STICKY_JUMP_ARM_SEC = 0.7;
export const SOLDIER_ROCKET_INTERVAL_SEC = 0.8;
export const SELF_BLAST_MIN_HP = 25;
export const SOLDIER_RJ_SELF_DAMAGE = 34;
export const DEMO_STICKY_SELF_DAMAGE = 52;
export const MEDIC_POCKET_BACK_OFFSET = 145;
export const MEDIC_POCKET_STRAFE_OFFSET = 70;
export const CROSSHAIR_THREAT_DOT = 0.972;
export const FLOCK_SEPARATION_BUFFER = 22;
export const SOLDIER_RJ_EXPLOSION_RADIUS = 121;
export const DEMO_STICKY_EXPLOSION_RADIUS = 146;

export type RngFn = () => number;
export type SteeringAerialMode = 'none' | 'rj_bomb' | 'sticky_jump' | 'scout_air';
export type HeavyPhase = 'idle' | 'spinup' | 'firing';
export type StickyJumpPhase = 'none' | 'arming';
export type SteeringWeaponSlot = 'primary' | 'secondary' | 'melee';

export interface Vec2XZ {
  readonly x: number;
  readonly z: number;
}

export interface Vec3 {
  readonly x: number;
  readonly y: number;
  readonly z: number;
}

export interface FlockNeighbor {
  readonly id?: number;
  readonly x: number;
  readonly z: number;
  readonly radius: number;
  readonly alive?: boolean;
}

export interface StrafeStepResult {
  readonly strafeDir: number;
  readonly strafeTimer: number;
  readonly flipped: boolean;
}

export interface ClassWishDirectionInput {
  readonly classId: EnemyClassId;
  readonly enemyId: number;
  readonly age: number;
  readonly pos: Vec2XZ;
  readonly playerPos: Vec2XZ;
  readonly radius: number;
  readonly strafeDir: number;
  readonly dt: number;
  readonly navWaypointTimer: number;
  readonly navWaypointX: number;
  readonly navWaypointZ: number;
  readonly avoidTimer: number;
  readonly avoidDir: number;
  readonly noLosTimer: number;
  readonly heavyPhase?: HeavyPhase;
  readonly stickyJumpState?: StickyJumpPhase;
  readonly stickyJumpPos?: Vec2XZ | null;
  readonly pocketPos?: Vec2XZ | null;
  readonly allies?: readonly FlockNeighbor[];
}

export interface ClassWishDirectionResult {
  readonly wishX: number;
  readonly wishZ: number;
  readonly speedMult: number;
  readonly horizDist: number;
  readonly dirToX: number;
  readonly dirToZ: number;
  readonly rightX: number;
  readonly rightZ: number;
  readonly navWaypointTimer: number;
  readonly avoidTimer: number;
  readonly reachedNavWaypoint: boolean;
}

export interface ScoutAerialState {
  readonly velX: number;
  readonly velY: number;
  readonly velZ: number;
  readonly grounded: boolean;
  readonly aerialMode: SteeringAerialMode;
  readonly strafeDir: number;
  readonly airStrafeDir: number;
  readonly airWishAngle: number;
  readonly airSpeedCap: number;
  readonly airTime: number;
  readonly jumpCooldown: number;
  readonly doubleJumpPending: boolean;
  readonly doubleJumpDelay: number;
}

export interface ScoutAerialInput {
  readonly pos: Vec3;
  readonly playerFeetPos: Vec2XZ;
  readonly playerEyePos: Vec3;
  readonly playerAimDir?: Vec3 | null;
  readonly height: number;
  readonly wishX: number;
  readonly wishZ: number;
  readonly age: number;
  readonly recentHitTime?: number | null;
  readonly dt: number;
}

export type ScoutDoubleJumpReason = 'recent_hit' | 'crosshair_threat' | 'apex_fall';

export interface ScoutAerialStepResult {
  readonly state: ScoutAerialState;
  readonly event: 'none' | 'ground_jump' | 'double_jump';
  readonly doubleJumpReason: ScoutDoubleJumpReason | null;
}

export interface BlastExplosionDescriptor {
  readonly pos: Vec3;
  readonly radius: number;
  readonly distToPlayer: number;
}

export interface SoldierRocketJumpState {
  readonly hp: number;
  readonly primaryClip: number;
  readonly activeSlot: SteeringWeaponSlot;
  readonly weaponKick: number;
  readonly velX: number;
  readonly velY: number;
  readonly velZ: number;
  readonly grounded: boolean;
  readonly crouchTucked: boolean;
  readonly aerialMode: SteeringAerialMode;
  readonly strafeDir: number;
  readonly airStrafeDir: number;
  readonly airWishAngle: number;
  readonly airSpeedCap: number;
  readonly airTime: number;
  readonly bombShotsLeft: number;
  readonly bombShotCooldown: number;
  readonly attackCooldown: number;
  readonly reloadTimer: number;
  readonly jumpCooldown: number;
}

export interface SoldierRocketJumpInput {
  readonly pos: Vec3;
  readonly playerFeetPos: Vec2XZ;
  readonly playerEyePos: Vec3;
  readonly nearbyWallNormal?: Vec2XZ | null;
  readonly dt: number;
}

export interface SoldierRocketJumpResult {
  readonly state: SoldierRocketJumpState;
  readonly triggered: boolean;
  readonly launchKind: 'wall_skip' | 'ground_blast' | null;
  readonly explosion: BlastExplosionDescriptor | null;
  readonly firedSlot: 'primary' | null;
}

export interface DemomanStickyJumpState {
  readonly hp: number;
  readonly activeSlot: SteeringWeaponSlot;
  readonly weaponKick: number;
  readonly velX: number;
  readonly velY: number;
  readonly velZ: number;
  readonly grounded: boolean;
  readonly crouchTucked: boolean;
  readonly aerialMode: SteeringAerialMode;
  readonly strafeDir: number;
  readonly airStrafeDir: number;
  readonly airWishAngle: number;
  readonly airSpeedCap: number;
  readonly airTime: number;
  readonly bombShotsLeft: number;
  readonly bombShotCooldown: number;
  readonly attackCooldown: number;
  readonly jumpCooldown: number;
  readonly stickyJumpState: StickyJumpPhase;
  readonly stickyJumpTimer: number;
  readonly stickyJumpPos: Vec3;
}

export interface DemomanStickyJumpInput {
  readonly pos: Vec3;
  readonly playerFeetPos: Vec2XZ;
  readonly playerEyePos: Vec3;
  readonly dt: number;
}

export interface DemomanStickyJumpResult {
  readonly state: DemomanStickyJumpState;
  readonly event: 'none' | 'placed' | 'arming' | 'aborted' | 'detonated';
  readonly abortReason: 'too_far' | 'low_hp' | null;
  readonly armFraction: number;
  readonly explosion: BlastExplosionDescriptor | null;
  readonly firedSlot: 'secondary' | null;
  readonly fireDistToPlayer: number | null;
}

function assertFinite(value: number, name: string): void {
  if (!Number.isFinite(value)) {
    throw new RangeError(`${name} must be finite`);
  }
}

function assertNonNegativeFinite(value: number, name: string): void {
  if (!Number.isFinite(value) || value < 0) {
    throw new RangeError(`${name} must be a non-negative finite number`);
  }
}

function assertVec2Finite(vec: Vec2XZ, name: string): void {
  assertFinite(vec.x, `${name}.x`);
  assertFinite(vec.z, `${name}.z`);
}

function assertVec3Finite(vec: Vec3, name: string): void {
  assertFinite(vec.x, `${name}.x`);
  assertFinite(vec.y, `${name}.y`);
  assertFinite(vec.z, `${name}.z`);
}

function sampleUnitRng(rng: RngFn, name: string): number {
  const value = rng();
  if (!Number.isFinite(value) || value < 0 || value > 1) {
    throw new RangeError(`${name} rng sample must be finite and within [0, 1]`);
  }
  return value;
}

function negateSign(value: number): number {
  return value === 0 ? 0 : -value;
}

function computeHorizontalBasis(from: Vec2XZ, to: Vec2XZ): {
  horizDist: number;
  dirToX: number;
  dirToZ: number;
  rightX: number;
  rightZ: number;
} {
  const toX = to.x - from.x;
  const toZ = to.z - from.z;
  const horizDist = Math.hypot(toX, toZ);
  const invDist = horizDist > 1e-4 ? 1 / horizDist : 0;
  const dirToX = toX * invDist;
  const dirToZ = toZ * invDist;
  return {
    horizDist,
    dirToX,
    dirToZ,
    rightX: -dirToZ,
    rightZ: dirToX,
  };
}

function distance3D(a: Vec3, b: Vec3): number {
  return Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
}

export function applySelfBlastDamageSim(hp: number, amount: number): number {
  assertFinite(hp, 'hp');
  assertNonNegativeFinite(amount, 'amount');
  if (hp <= SELF_BLAST_MIN_HP) {
    return hp;
  }
  return Math.max(SELF_BLAST_MIN_HP, hp - amount);
}

export function stepStrafeDirectionSim(
  classId: EnemyClassId,
  strafeDir: number,
  strafeTimer: number,
  dt: number,
  rng: RngFn
): StrafeStepResult {
  assertFinite(strafeDir, 'strafeDir');
  assertFinite(strafeTimer, 'strafeTimer');
  assertNonNegativeFinite(dt, 'dt');

  const nextTimer = strafeTimer - dt;
  if (nextTimer > 0) {
    return {
      strafeDir,
      strafeTimer: nextTimer,
      flipped: false,
    };
  }

  const u = sampleUnitRng(rng, 'stepStrafeDirectionSim');
  const resetTimer =
    classId === 'scout'
      ? 0.65 + u * 0.85
      : classId === 'pyro'
        ? 0.55 + u * 0.65
        : 1.2 + u * 1.4;

  return {
    strafeDir: negateSign(strafeDir),
    strafeTimer: resetTimer,
    flipped: true,
  };
}

export function computeClassWishDirectionSim(
  input: ClassWishDirectionInput
): ClassWishDirectionResult {
  assertFinite(input.enemyId, 'enemyId');
  assertFinite(input.age, 'age');
  assertVec2Finite(input.pos, 'pos');
  assertVec2Finite(input.playerPos, 'playerPos');
  assertNonNegativeFinite(input.radius, 'radius');
  assertFinite(input.strafeDir, 'strafeDir');
  assertNonNegativeFinite(input.dt, 'dt');
  assertFinite(input.navWaypointTimer, 'navWaypointTimer');
  assertFinite(input.navWaypointX, 'navWaypointX');
  assertFinite(input.navWaypointZ, 'navWaypointZ');
  assertFinite(input.avoidTimer, 'avoidTimer');
  assertFinite(input.avoidDir, 'avoidDir');
  assertFinite(input.noLosTimer, 'noLosTimer');

  if (input.stickyJumpPos != null) {
    assertVec2Finite(input.stickyJumpPos, 'stickyJumpPos');
  }
  if (input.pocketPos != null) {
    assertVec2Finite(input.pocketPos, 'pocketPos');
  }
  if (input.allies != null) {
    for (let i = 0; i < input.allies.length; i++) {
      const ally = input.allies[i];
      if (ally.id !== undefined) {
        assertFinite(ally.id, `allies[${i}].id`);
      }
      assertFinite(ally.x, `allies[${i}].x`);
      assertFinite(ally.z, `allies[${i}].z`);
      assertNonNegativeFinite(ally.radius, `allies[${i}].radius`);
    }
  }

  const { horizDist, dirToX, dirToZ, rightX, rightZ } = computeHorizontalBasis(
    input.pos,
    input.playerPos
  );

  let moveForward = 0;
  let moveStrafe = 0;
  let speedMult = 1.0;

  if (input.classId === 'scout') {
    if (horizDist > 360) moveForward = 0.85;
    else if (horizDist < 170) moveForward = -0.55;
    else moveForward = Math.sin(input.age * 2.4) * 0.25;
    moveStrafe = input.strafeDir * 1.0;
  } else if (input.classId === 'soldier') {
    if (horizDist > 580) moveForward = 0.8;
    else if (horizDist < 240) moveForward = -0.45;
    else moveForward = 0.1;
    moveStrafe = input.strafeDir * 0.78;
  } else if (input.classId === 'pyro') {
    const zigZag = Math.sin(input.age * 4.8 + input.enemyId) * 0.9;
    if (horizDist > 210) {
      moveForward = 0.95;
      moveStrafe = zigZag;
    } else if (horizDist < 110) {
      moveForward = -0.25;
      moveStrafe = input.strafeDir * 1.0;
    } else {
      moveForward = 0.25;
      moveStrafe = input.strafeDir * 0.95;
    }
  } else if (input.classId === 'demoman') {
    if (input.stickyJumpState === 'arming' && input.stickyJumpPos != null) {
      const sDx = input.stickyJumpPos.x - input.pos.x;
      const sDz = input.stickyJumpPos.z - input.pos.z;
      const sDist = Math.hypot(sDx, sDz);
      if (sDist > 36) {
        const sx = sDx / sDist;
        const sz = sDz / sDist;
        moveForward = sx * dirToX + sz * dirToZ;
        moveStrafe = sx * rightX + sz * rightZ;
      } else {
        moveForward = 0.85;
        moveStrafe = input.strafeDir * 0.25;
      }
      speedMult = 0.88;
    } else if (horizDist > 540) {
      moveForward = 0.75;
      moveStrafe = input.strafeDir * 0.82;
    } else if (horizDist < 240) {
      moveForward = -0.5;
      moveStrafe = input.strafeDir * 0.82;
    } else {
      moveForward = 0.08;
      moveStrafe = input.strafeDir * 0.82;
    }
  } else if (input.classId === 'medic') {
    if (input.pocketPos != null) {
      const pToPlayerX = input.playerPos.x - input.pocketPos.x;
      const pToPlayerZ = input.playerPos.z - input.pocketPos.z;
      const pDist = Math.max(1, Math.hypot(pToPlayerX, pToPlayerZ));
      const desiredX =
        input.pocketPos.x -
        (pToPlayerX / pDist) * MEDIC_POCKET_BACK_OFFSET +
        rightX * input.strafeDir * MEDIC_POCKET_STRAFE_OFFSET;
      const desiredZ =
        input.pocketPos.z -
        (pToPlayerZ / pDist) * MEDIC_POCKET_BACK_OFFSET +
        rightZ * input.strafeDir * MEDIC_POCKET_STRAFE_OFFSET;
      const dX = desiredX - input.pos.x;
      const dZ = desiredZ - input.pos.z;
      const dLen = Math.hypot(dX, dZ);
      if (dLen > 32) {
        const nx = dX / dLen;
        const nz = dZ / dLen;
        moveForward = nx * dirToX + nz * dirToZ;
        moveStrafe = nx * rightX + nz * rightZ;
      } else {
        moveStrafe = input.strafeDir * 0.65;
      }
    } else {
      if (horizDist > 420) moveForward = 0.55;
      else if (horizDist < 250) moveForward = -0.7;
      moveStrafe = input.strafeDir * 0.95;
    }
  } else {
    const isRevved = input.heavyPhase === 'spinup' || input.heavyPhase === 'firing';
    speedMult = isRevved ? TF2.SPEED_REVVED / TF2.SPEED_WALK : 1.0;
    if (horizDist > 480) moveForward = 0.9;
    else if (horizDist < 220) moveForward = -0.2;
    else moveForward = 0.3;
    moveStrafe = input.strafeDir * 0.42;
  }

  let wishX = dirToX * moveForward + rightX * moveStrafe;
  let wishZ = dirToZ * moveForward + rightZ * moveStrafe;
  let navWaypointTimer = input.navWaypointTimer;
  let avoidTimer = input.avoidTimer;
  let reachedNavWaypoint = false;

  if (navWaypointTimer > 0) {
    navWaypointTimer = Math.max(0, navWaypointTimer - input.dt);
    const wx = input.navWaypointX - input.pos.x;
    const wz = input.navWaypointZ - input.pos.z;
    const wDist = Math.hypot(wx, wz);
    if (wDist < 68) {
      navWaypointTimer = 0;
      reachedNavWaypoint = true;
    } else {
      wishX = wx / wDist;
      wishZ = wz / wDist;
    }
  } else if (avoidTimer > 0) {
    avoidTimer = Math.max(0, avoidTimer - input.dt);
    wishX += rightX * input.avoidDir * 1.35 + dirToX * 0.35;
    wishZ += rightZ * input.avoidDir * 1.35 + dirToZ * 0.35;
  } else if (input.noLosTimer > 1.2 && horizDist > 160 && input.classId !== 'medic') {
    wishX = dirToX * 0.92 + rightX * input.strafeDir * 0.38;
    wishZ = dirToZ * 0.92 + rightZ * input.strafeDir * 0.38;
  }

  if (input.allies != null) {
    let sepX = 0;
    let sepZ = 0;
    for (let i = 0; i < input.allies.length; i++) {
      const other = input.allies[i];
      if (other.alive === false) continue;
      if (other.id !== undefined && other.id === input.enemyId) continue;
      const dx = input.pos.x - other.x;
      const dz = input.pos.z - other.z;
      const minSep = input.radius + other.radius + FLOCK_SEPARATION_BUFFER;
      const dSq = dx * dx + dz * dz;
      if (dSq > 1e-4 && dSq < minSep * minSep) {
        const d = Math.sqrt(dSq);
        const push = (minSep - d) / minSep;
        sepX += (dx / d) * push * 1.4;
        sepZ += (dz / d) * push * 1.4;
      }
    }
    wishX += sepX;
    wishZ += sepZ;
  }

  const wishLen = Math.hypot(wishX, wishZ);
  if (wishLen > 1e-4) {
    wishX /= wishLen;
    wishZ /= wishLen;
  } else {
    wishX = 0;
    wishZ = 0;
  }

  return {
    wishX,
    wishZ,
    speedMult,
    horizDist,
    dirToX,
    dirToZ,
    rightX,
    rightZ,
    navWaypointTimer,
    avoidTimer,
    reachedNavWaypoint,
  };
}

export function stepScoutAerialSim(
  state: ScoutAerialState,
  input: ScoutAerialInput,
  rng: RngFn
): ScoutAerialStepResult {
  assertFinite(state.velX, 'state.velX');
  assertFinite(state.velY, 'state.velY');
  assertFinite(state.velZ, 'state.velZ');
  assertFinite(state.strafeDir, 'state.strafeDir');
  assertFinite(state.airStrafeDir, 'state.airStrafeDir');
  assertFinite(state.airWishAngle, 'state.airWishAngle');
  assertFinite(state.airSpeedCap, 'state.airSpeedCap');
  assertFinite(state.airTime, 'state.airTime');
  assertFinite(state.jumpCooldown, 'state.jumpCooldown');
  assertFinite(state.doubleJumpDelay, 'state.doubleJumpDelay');

  assertVec3Finite(input.pos, 'input.pos');
  assertVec2Finite(input.playerFeetPos, 'input.playerFeetPos');
  assertVec3Finite(input.playerEyePos, 'input.playerEyePos');
  if (input.playerAimDir != null) {
    assertVec3Finite(input.playerAimDir, 'input.playerAimDir');
  }
  assertNonNegativeFinite(input.height, 'input.height');
  assertFinite(input.wishX, 'input.wishX');
  assertFinite(input.wishZ, 'input.wishZ');
  assertFinite(input.age, 'input.age');
  if (input.recentHitTime != null) {
    assertFinite(input.recentHitTime, 'input.recentHitTime');
  }
  assertNonNegativeFinite(input.dt, 'input.dt');

  const { horizDist, dirToX, dirToZ, rightX, rightZ } = computeHorizontalBasis(
    input.pos,
    input.playerFeetPos
  );

  let jumpCooldown = state.jumpCooldown;
  if (state.grounded) {
    jumpCooldown -= input.dt;
  }

  if (state.grounded && jumpCooldown <= 0 && horizDist < 760) {
    let velX = state.velX;
    let velZ = state.velZ;
    const hSpd = Math.hypot(velX, velZ);
    if (hSpd < SCOUT_AIRDASH_SPEED * 0.85) {
      velX = input.wishX * SCOUT_AIRDASH_SPEED;
      velZ = input.wishZ * SCOUT_AIRDASH_SPEED;
    }
    const airStrafeDir = state.strafeDir;
    const airWishAngle = Math.atan2(velZ, velX) + airStrafeDir * (Math.PI * 0.5);
    const delaySample = sampleUnitRng(rng, 'scout.doubleJumpDelay');
    const cooldownSample = sampleUnitRng(rng, 'scout.jumpCooldown');

    return {
      state: {
        velX,
        velY: BOT_GROUND_JUMP_Z,
        velZ,
        grounded: false,
        aerialMode: 'scout_air',
        strafeDir: state.strafeDir,
        airStrafeDir,
        airWishAngle,
        airSpeedCap: SCOUT_AIRDASH_SPEED,
        airTime: 0,
        jumpCooldown: 2.0 + cooldownSample * 1.8,
        doubleJumpPending: true,
        doubleJumpDelay: 0.28 + delaySample * 0.22,
      },
      event: 'ground_jump',
      doubleJumpReason: null,
    };
  }

  if (!state.grounded && state.doubleJumpPending) {
    const doubleJumpDelay = state.doubleJumpDelay - input.dt;
    const wasRecentlyHit =
      input.recentHitTime != null &&
      input.age - input.recentHitTime >= 0 &&
      input.age - input.recentHitTime < 0.2 &&
      state.airTime > 0.08;

    let crosshairThreat = false;
    if (input.playerAimDir != null && state.airTime > 0.14 && horizDist < 680) {
      const aimLen = Math.hypot(
        input.playerAimDir.x,
        input.playerAimDir.y,
        input.playerAimDir.z
      );
      if (aimLen > 1e-6) {
        const sx = input.pos.x - input.playerEyePos.x;
        const sy = input.pos.y + input.height * 0.55 - input.playerEyePos.y;
        const sz = input.pos.z - input.playerEyePos.z;
        const sLen = Math.hypot(sx, sy, sz);
        if (sLen > 1) {
          const aimDot =
            (sx * input.playerAimDir.x +
              sy * input.playerAimDir.y +
              sz * input.playerAimDir.z) /
            (sLen * aimLen);
          crosshairThreat = aimDot > CROSSHAIR_THREAT_DOT;
        }
      }
    }

    const apexFallTrigger = doubleJumpDelay <= 0 && state.velY < -25;
    if (wasRecentlyHit || crosshairThreat || apexFallTrigger) {
      const reason: ScoutDoubleJumpReason = wasRecentlyHit
        ? 'recent_hit'
        : crosshairThreat
          ? 'crosshair_threat'
          : 'apex_fall';
      const currentLat = state.velX * rightX + state.velZ * rightZ;
      const escapeSign =
        Math.abs(currentLat) > 40 ? (currentLat > 0 ? -1 : 1) : negateSign(state.airStrafeDir);
      const fwdBias = horizDist > 360 ? 0.3 : horizDist < 190 ? -0.3 : 0.08;
      let dodgeX = rightX * escapeSign * 0.95 + dirToX * fwdBias;
      let dodgeZ = rightZ * escapeSign * 0.95 + dirToZ * fwdBias;
      const dLen = Math.hypot(dodgeX, dodgeZ);
      if (dLen > 1e-4) {
        dodgeX /= dLen;
        dodgeZ /= dLen;
      } else {
        dodgeX = 0;
        dodgeZ = 0;
      }
      const velX = dodgeX * SCOUT_AIRDASH_SPEED;
      const velZ = dodgeZ * SCOUT_AIRDASH_SPEED;
      const airWishAngle = Math.atan2(velZ, velX) + escapeSign * (Math.PI * 0.5);

      return {
        state: {
          ...state,
          velX,
          velY: SCOUT_AIRDASH_Z,
          velZ,
          strafeDir: escapeSign,
          airStrafeDir: escapeSign,
          airWishAngle,
          airSpeedCap: SCOUT_AIRDASH_SPEED,
          jumpCooldown,
          doubleJumpPending: false,
          doubleJumpDelay,
        },
        event: 'double_jump',
        doubleJumpReason: reason,
      };
    }

    return {
      state: {
        ...state,
        jumpCooldown,
        doubleJumpDelay,
      },
      event: 'none',
      doubleJumpReason: null,
    };
  }

  return {
    state: {
      ...state,
      jumpCooldown,
    },
    event: 'none',
    doubleJumpReason: null,
  };
}

export function tryTriggerSoldierRocketJumpSim(
  state: SoldierRocketJumpState,
  input: SoldierRocketJumpInput,
  rng: RngFn
): SoldierRocketJumpResult {
  assertFinite(state.hp, 'state.hp');
  assertFinite(state.primaryClip, 'state.primaryClip');
  assertFinite(state.weaponKick, 'state.weaponKick');
  assertFinite(state.velX, 'state.velX');
  assertFinite(state.velY, 'state.velY');
  assertFinite(state.velZ, 'state.velZ');
  assertFinite(state.strafeDir, 'state.strafeDir');
  assertFinite(state.airStrafeDir, 'state.airStrafeDir');
  assertFinite(state.airWishAngle, 'state.airWishAngle');
  assertFinite(state.airSpeedCap, 'state.airSpeedCap');
  assertFinite(state.airTime, 'state.airTime');
  assertFinite(state.bombShotsLeft, 'state.bombShotsLeft');
  assertFinite(state.bombShotCooldown, 'state.bombShotCooldown');
  assertFinite(state.attackCooldown, 'state.attackCooldown');
  assertFinite(state.reloadTimer, 'state.reloadTimer');
  assertFinite(state.jumpCooldown, 'state.jumpCooldown');

  assertVec3Finite(input.pos, 'input.pos');
  assertVec2Finite(input.playerFeetPos, 'input.playerFeetPos');
  assertVec3Finite(input.playerEyePos, 'input.playerEyePos');
  if (input.nearbyWallNormal != null) {
    assertVec2Finite(input.nearbyWallNormal, 'input.nearbyWallNormal');
  }
  assertNonNegativeFinite(input.dt, 'input.dt');

  const { horizDist, dirToX, dirToZ, rightX, rightZ } = computeHorizontalBasis(
    input.pos,
    input.playerFeetPos
  );
  const nextJumpCooldown = state.jumpCooldown - input.dt;

  if (
    !state.grounded ||
    nextJumpCooldown > 0 ||
    state.attackCooldown > 0 ||
    state.reloadTimer > 0 ||
    state.hp <= 75 ||
    state.primaryClip < 2 ||
    horizDist <= 250 ||
    horizDist >= 960
  ) {
    return {
      state: {
        ...state,
        jumpCooldown: nextJumpCooldown,
      },
      triggered: false,
      launchKind: null,
      explosion: null,
      firedSlot: null,
    };
  }

  let wallNormalX = 0;
  let wallNormalZ = 0;
  let nearWall = false;
  if (input.nearbyWallNormal != null) {
    const nLen = Math.hypot(input.nearbyWallNormal.x, input.nearbyWallNormal.z);
    if (nLen > 1e-4) {
      wallNormalX = input.nearbyWallNormal.x / nLen;
      wallNormalZ = input.nearbyWallNormal.z / nLen;
      nearWall = true;
    }
  }
  const canWallSkip = nearWall && wallNormalX * dirToX + wallNormalZ * dirToZ > -0.25;

  let launchX: number;
  let launchZ: number;
  let horizSpeed: number;
  let vertSpeed: number;
  let blastPos: Vec3;

  const horizSample = sampleUnitRng(rng, 'soldier.horizSpeed');
  const vertSample = sampleUnitRng(rng, 'soldier.vertSpeed');
  const cooldownSample = sampleUnitRng(rng, 'soldier.jumpCooldown');

  if (canWallSkip) {
    launchX = wallNormalX * 0.6 + dirToX * 0.55 + rightX * state.strafeDir * 0.35;
    launchZ = wallNormalZ * 0.6 + dirToZ * 0.55 + rightZ * state.strafeDir * 0.35;
    horizSpeed = 720 + horizSample * 150;
    vertSpeed = 355 + vertSample * 85;
    blastPos = {
      x: input.pos.x - wallNormalX * 26,
      y: input.pos.y + 26,
      z: input.pos.z - wallNormalZ * 26,
    };
  } else {
    launchX = dirToX * 0.8 + rightX * state.strafeDir * 0.58;
    launchZ = dirToZ * 0.8 + rightZ * state.strafeDir * 0.58;
    horizSpeed = 590 + horizSample * 160;
    vertSpeed = 485 + vertSample * 110;
    blastPos = {
      x: input.pos.x - launchX * 22,
      y: input.pos.y + 4,
      z: input.pos.z - launchZ * 22,
    };
  }

  const lLen = Math.hypot(launchX, launchZ);
  if (lLen > 1e-4) {
    launchX /= lLen;
    launchZ /= lLen;
  } else {
    launchX = 0;
    launchZ = 0;
  }

  const nextClip = Math.max(0, state.primaryClip - 1);
  const nextHp = applySelfBlastDamageSim(state.hp, SOLDIER_RJ_SELF_DAMAGE);
  const velX = launchX * horizSpeed;
  const velZ = launchZ * horizSpeed;
  const airStrafeDir = state.strafeDir;
  const airWishAngle = Math.atan2(velZ, velX) + airStrafeDir * (Math.PI * 0.5);
  const distToPlayer = distance3D(blastPos, input.playerEyePos);

  return {
    state: {
      hp: nextHp,
      primaryClip: nextClip,
      activeSlot: 'primary',
      weaponKick: 1.0,
      velX,
      velY: vertSpeed,
      velZ,
      grounded: false,
      crouchTucked: true,
      aerialMode: 'rj_bomb',
      strafeDir: state.strafeDir,
      airStrafeDir,
      airWishAngle,
      airSpeedCap: horizSpeed + 40,
      airTime: 0,
      bombShotsLeft: Math.min(2, nextClip),
      bombShotCooldown: SOLDIER_ROCKET_INTERVAL_SEC,
      attackCooldown: SOLDIER_ROCKET_INTERVAL_SEC,
      reloadTimer: state.reloadTimer,
      jumpCooldown: 5.2 + cooldownSample * 3.2,
    },
    triggered: true,
    launchKind: canWallSkip ? 'wall_skip' : 'ground_blast',
    explosion: {
      pos: blastPos,
      radius: SOLDIER_RJ_EXPLOSION_RADIUS,
      distToPlayer,
    },
    firedSlot: 'primary',
  };
}

export function stepDemomanStickyJumpSim(
  state: DemomanStickyJumpState,
  input: DemomanStickyJumpInput,
  rng: RngFn
): DemomanStickyJumpResult {
  assertFinite(state.hp, 'state.hp');
  assertFinite(state.weaponKick, 'state.weaponKick');
  assertFinite(state.velX, 'state.velX');
  assertFinite(state.velY, 'state.velY');
  assertFinite(state.velZ, 'state.velZ');
  assertFinite(state.strafeDir, 'state.strafeDir');
  assertFinite(state.airStrafeDir, 'state.airStrafeDir');
  assertFinite(state.airWishAngle, 'state.airWishAngle');
  assertFinite(state.airSpeedCap, 'state.airSpeedCap');
  assertFinite(state.airTime, 'state.airTime');
  assertFinite(state.bombShotsLeft, 'state.bombShotsLeft');
  assertFinite(state.bombShotCooldown, 'state.bombShotCooldown');
  assertFinite(state.attackCooldown, 'state.attackCooldown');
  assertFinite(state.jumpCooldown, 'state.jumpCooldown');
  assertFinite(state.stickyJumpTimer, 'state.stickyJumpTimer');
  assertVec3Finite(state.stickyJumpPos, 'state.stickyJumpPos');

  assertVec3Finite(input.pos, 'input.pos');
  assertVec2Finite(input.playerFeetPos, 'input.playerFeetPos');
  assertVec3Finite(input.playerEyePos, 'input.playerEyePos');
  assertNonNegativeFinite(input.dt, 'input.dt');

  const { horizDist, dirToX, dirToZ, rightX, rightZ } = computeHorizontalBasis(
    input.pos,
    input.playerFeetPos
  );
  const nextJumpCooldown = state.jumpCooldown - input.dt;
  const stickyPosCopy: Vec3 = {
    x: state.stickyJumpPos.x,
    y: state.stickyJumpPos.y,
    z: state.stickyJumpPos.z,
  };

  if (state.stickyJumpState === 'arming') {
    const nextStickyTimer = state.stickyJumpTimer - input.dt;
    const distToSticky = Math.hypot(
      input.pos.x - state.stickyJumpPos.x,
      input.pos.z - state.stickyJumpPos.z
    );

    if (distToSticky > 240 || state.hp <= 55) {
      return {
        state: {
          ...state,
          jumpCooldown: 2.4,
          stickyJumpState: 'none',
          stickyJumpTimer: 0,
          stickyJumpPos: stickyPosCopy,
        },
        event: 'aborted',
        abortReason: distToSticky > 240 ? 'too_far' : 'low_hp',
        armFraction: 0,
        explosion: null,
        firedSlot: null,
        fireDistToPlayer: null,
      };
    }

    if (nextStickyTimer <= 0) {
      let launchX = dirToX * 0.84 + rightX * state.strafeDir * 0.52;
      let launchZ = dirToZ * 0.84 + rightZ * state.strafeDir * 0.52;
      const lLen = Math.hypot(launchX, launchZ);
      if (lLen > 1e-4) {
        launchX /= lLen;
        launchZ /= lLen;
      } else {
        launchX = 0;
        launchZ = 0;
      }

      const horizSample = sampleUnitRng(rng, 'demoman.horizSpeed');
      const vertSample = sampleUnitRng(rng, 'demoman.vertSpeed');
      const cooldownSample = sampleUnitRng(rng, 'demoman.jumpCooldown');
      const horizSpeed = 740 + horizSample * 170;
      const vertSpeed = 445 + vertSample * 105;

      const nextHp = applySelfBlastDamageSim(state.hp, DEMO_STICKY_SELF_DAMAGE);
      const velX = launchX * horizSpeed;
      const velZ = launchZ * horizSpeed;
      const airStrafeDir = state.strafeDir;
      const airWishAngle = Math.atan2(velZ, velX) + airStrafeDir * (Math.PI * 0.5);
      const distToPlayer = distance3D(stickyPosCopy, input.playerEyePos);

      return {
        state: {
          ...state,
          hp: nextHp,
          velX,
          velY: vertSpeed,
          velZ,
          grounded: false,
          crouchTucked: true,
          aerialMode: 'sticky_jump',
          airStrafeDir,
          airWishAngle,
          airSpeedCap: horizSpeed + 40,
          airTime: 0,
          bombShotsLeft: 1,
          bombShotCooldown: 0.36,
          attackCooldown: 0.42,
          jumpCooldown: 6.4 + cooldownSample * 3.4,
          stickyJumpState: 'none',
          stickyJumpTimer: 0,
          stickyJumpPos: stickyPosCopy,
        },
        event: 'detonated',
        abortReason: null,
        armFraction: 1,
        explosion: {
          pos: stickyPosCopy,
          radius: DEMO_STICKY_EXPLOSION_RADIUS,
          distToPlayer,
        },
        firedSlot: null,
        fireDistToPlayer: null,
      };
    }

    const armFraction = Math.min(1, Math.max(0, 1 - nextStickyTimer / STICKY_JUMP_ARM_SEC));
    return {
      state: {
        ...state,
        jumpCooldown: nextJumpCooldown,
        stickyJumpTimer: nextStickyTimer,
        stickyJumpPos: stickyPosCopy,
      },
      event: 'arming',
      abortReason: null,
      armFraction,
      explosion: null,
      firedSlot: null,
      fireDistToPlayer: null,
    };
  }

  if (
    state.grounded &&
    nextJumpCooldown <= 0 &&
    state.hp > 95 &&
    horizDist > 320 &&
    horizDist < 980
  ) {
    const placedPos: Vec3 = {
      x: input.pos.x + dirToX * 110,
      y: input.pos.y + 4.5,
      z: input.pos.z + dirToZ * 110,
    };
    return {
      state: {
        ...state,
        activeSlot: 'secondary',
        weaponKick: 0.75,
        attackCooldown: STICKY_JUMP_ARM_SEC + 0.25,
        jumpCooldown: nextJumpCooldown,
        stickyJumpState: 'arming',
        stickyJumpTimer: STICKY_JUMP_ARM_SEC,
        stickyJumpPos: placedPos,
      },
      event: 'placed',
      abortReason: null,
      armFraction: 0,
      explosion: null,
      firedSlot: 'secondary',
      fireDistToPlayer: distance3D(input.pos, input.playerEyePos),
    };
  }

  return {
    state: {
      ...state,
      jumpCooldown: nextJumpCooldown,
      stickyJumpPos: stickyPosCopy,
    },
    event: 'none',
    abortReason: null,
    armFraction: 0,
    explosion: null,
    firedSlot: null,
    fireDistToPlayer: null,
  };
}
