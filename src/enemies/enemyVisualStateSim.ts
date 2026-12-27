import { TF2 } from '../constants/tf2';

export const DEATH_DURATION = 0.65;
export const CONTACT_SHADOW_MAX_HEIGHT = 180;
export const FEET_TURN_IN_PLACE_RAD = 0.84;
export const STUCK_CHECK_INTERVAL_SEC = 0.45;
export const STUCK_HOP_VELOCITY = 265;

const TWO_PI = Math.PI * 2;
const CONTACT_SHADOW_MAX_OPACITY = 0.62;
const ARENA_DYING_WALL_MARGIN = 24;

export interface EnemyYawTrackingResult {
  yaw: number;
  feetYaw: number;
  aimYawDelta: number;
}

export interface FeetLocalLocomotionResult {
  localMoveX: number;
  localMoveZ: number;
  runTimeScale: number;
  aimPitch: number;
  horizSpeed: number;
}

export interface ContactShadowParams {
  visible: boolean;
  height: number;
  fade: number;
  opacity: number;
  radiusX: number;
  radiusZ: number;
}

export interface EnemyStuckDetectorState {
  stuckTimer: number;
  stuckStreak: number;
  lastCheckX: number;
  lastCheckZ: number;
}

export interface EnemyStuckDetectorResult {
  state: EnemyStuckDetectorState;
  checked: boolean;
  movedDist: number;
  needsWaypoint: boolean;
  forceHub: boolean;
  flipAvoidAndStrafe: boolean;
  shouldHop: boolean;
  hopVelocityY: number;
}

export interface DyingEnemyState {
  posX: number;
  posY: number;
  posZ: number;
  velX: number;
  velY: number;
  velZ: number;
  deathTimer: number;
  deathIsLaunch: boolean;
  hasSkelAnim: boolean;
}

export interface DyingEnemySimResult {
  state: DyingEnemyState;
  scale: number;
  finished: boolean;
}

function assertFinite(value: number, name: string): void {
  if (!Number.isFinite(value)) {
    throw new RangeError(`${name} must be finite`);
  }
}

function assertNonNegativeFinite(value: number, name: string): void {
  assertFinite(value, name);
  if (value < 0) {
    throw new RangeError(`${name} must be >= 0`);
  }
}

function normalizeZero(value: number): number {
  return value === 0 ? 0 : value;
}

export function wrapAngleRad(rad: number): number {
  assertFinite(rad, 'rad');
  if (rad > -Math.PI && rad <= Math.PI) {
    return normalizeZero(rad);
  }
  let wrapped = rad % TWO_PI;
  if (wrapped <= -Math.PI) {
    wrapped += TWO_PI;
  } else if (wrapped > Math.PI) {
    wrapped -= TWO_PI;
  }
  if (wrapped <= -Math.PI) {
    wrapped += TWO_PI;
  } else if (wrapped > Math.PI) {
    wrapped -= TWO_PI;
  }
  return normalizeZero(wrapped);
}

export function lerpAngleShortestArc(fromYaw: number, toYaw: number, alpha: number): number {
  assertFinite(fromYaw, 'fromYaw');
  assertFinite(toYaw, 'toYaw');
  assertFinite(alpha, 'alpha');
  const t = Math.max(0, Math.min(1, alpha));
  const start = wrapAngleRad(fromYaw);
  const target = wrapAngleRad(toYaw);
  const delta = wrapAngleRad(target - start);
  return wrapAngleRad(start + delta * t);
}

export function stepEnemyYawAndFeetTracking(
  yaw: number,
  feetYaw: number,
  desiredYaw: number,
  horizSpeed: number,
  grounded: boolean,
  dt: number
): EnemyYawTrackingResult {
  assertFinite(yaw, 'yaw');
  assertFinite(feetYaw, 'feetYaw');
  assertFinite(desiredYaw, 'desiredYaw');
  assertFinite(horizSpeed, 'horizSpeed');
  assertNonNegativeFinite(dt, 'dt');

  const yawDiff = wrapAngleRad(desiredYaw - yaw);
  const nextYaw = wrapAngleRad(yaw + yawDiff * (1 - Math.exp(-10 * dt)));

  const yawGap = wrapAngleRad(nextYaw - feetYaw);
  let nextFeetYaw = wrapAngleRad(feetYaw);
  if (horizSpeed > 20 || !grounded) {
    nextFeetYaw = wrapAngleRad(feetYaw + yawGap * (1 - Math.exp(-12 * dt)));
  } else if (Math.abs(yawGap) > FEET_TURN_IN_PLACE_RAD) {
    nextFeetYaw = wrapAngleRad(feetYaw + yawGap * (1 - Math.exp(-8.5 * dt)));
  }

  const aimYawDelta = wrapAngleRad(nextYaw - nextFeetYaw);
  return {
    yaw: nextYaw,
    feetYaw: nextFeetYaw,
    aimYawDelta,
  };
}

export function projectVelocityToFeetLocal(
  vx: number,
  vz: number,
  feetYaw: number,
  moveSpeed: number,
  enemyPosY: number,
  enemyHeight: number,
  playerEyeX: number,
  playerEyeY: number,
  playerEyeZ: number,
  enemyPosX: number,
  enemyPosZ: number
): FeetLocalLocomotionResult {
  assertFinite(vx, 'vx');
  assertFinite(vz, 'vz');
  assertFinite(feetYaw, 'feetYaw');
  assertFinite(moveSpeed, 'moveSpeed');
  assertFinite(enemyPosY, 'enemyPosY');
  assertFinite(enemyHeight, 'enemyHeight');
  assertFinite(playerEyeX, 'playerEyeX');
  assertFinite(playerEyeY, 'playerEyeY');
  assertFinite(playerEyeZ, 'playerEyeZ');
  assertFinite(enemyPosX, 'enemyPosX');
  assertFinite(enemyPosZ, 'enemyPosZ');

  const horizSpeed = Math.hypot(vx, vz);
  const maxSpeed = Math.max(120, moveSpeed);
  const runTimeScale = Math.max(0.75, Math.min(1.6, horizSpeed / maxSpeed));
  const chestY = enemyPosY + enemyHeight * 0.68;
  const toPlayerX = playerEyeX - enemyPosX;
  const toPlayerZ = playerEyeZ - enemyPosZ;
  const horizDist = Math.max(24, Math.hypot(toPlayerX, toPlayerZ));
  const aimPitch = Math.atan2(playerEyeY - chestY, horizDist);
  const cosY = Math.cos(feetYaw);
  const sinY = Math.sin(feetYaw);
  const localMoveX = normalizeZero((vx * cosY - vz * sinY) / maxSpeed);
  const localMoveZ = normalizeZero((vx * sinY + vz * cosY) / maxSpeed);

  return {
    localMoveX,
    localMoveZ,
    runTimeScale,
    aimPitch: normalizeZero(aimPitch),
    horizSpeed,
  };
}

export function computeContactShadowParams(
  enemyY: number,
  floorY: number,
  floorNormalY: number,
  radius: number
): ContactShadowParams {
  assertFinite(enemyY, 'enemyY');
  assertFinite(floorY, 'floorY');
  assertFinite(floorNormalY, 'floorNormalY');
  assertNonNegativeFinite(radius, 'radius');

  const height = Math.max(0, enemyY - floorY);
  if (floorNormalY <= 0 || height >= CONTACT_SHADOW_MAX_HEIGHT) {
    return {
      visible: false,
      height,
      fade: 0,
      opacity: 0,
      radiusX: 0,
      radiusZ: 0,
    };
  }

  const fade = 1 - height / CONTACT_SHADOW_MAX_HEIGHT;
  const opacity = CONTACT_SHADOW_MAX_OPACITY * fade * fade;
  const radiusX = radius * (1.35 - fade * 0.25);
  const radiusZ = radiusX * 0.78;

  return {
    visible: true,
    height,
    fade,
    opacity,
    radiusX,
    radiusZ,
  };
}

export function stepEnemyStuckDetector(
  state: EnemyStuckDetectorState,
  posX: number,
  posZ: number,
  targetSpeed: number,
  horizDist: number,
  dt: number,
  lowClearDist: number,
  grounded: boolean
): EnemyStuckDetectorResult {
  assertFinite(state.stuckTimer, 'state.stuckTimer');
  assertFinite(state.stuckStreak, 'state.stuckStreak');
  assertFinite(state.lastCheckX, 'state.lastCheckX');
  assertFinite(state.lastCheckZ, 'state.lastCheckZ');
  assertFinite(posX, 'posX');
  assertFinite(posZ, 'posZ');
  assertFinite(targetSpeed, 'targetSpeed');
  assertFinite(horizDist, 'horizDist');
  assertNonNegativeFinite(dt, 'dt');
  assertFinite(lowClearDist, 'lowClearDist');

  const nextTimer = state.stuckTimer + dt;
  if (nextTimer < STUCK_CHECK_INTERVAL_SEC) {
    return {
      state: {
        stuckTimer: nextTimer,
        stuckStreak: state.stuckStreak,
        lastCheckX: state.lastCheckX,
        lastCheckZ: state.lastCheckZ,
      },
      checked: false,
      movedDist: 0,
      needsWaypoint: false,
      forceHub: false,
      flipAvoidAndStrafe: false,
      shouldHop: false,
      hopVelocityY: 0,
    };
  }

  const movedDist = Math.hypot(posX - state.lastCheckX, posZ - state.lastCheckZ);
  if (movedDist < targetSpeed * 0.2 && horizDist > 140) {
    const nextStreak = state.stuckStreak + 1;
    const shouldHop = grounded && lowClearDist >= 58 && nextStreak === 1;
    return {
      state: {
        stuckTimer: 0,
        stuckStreak: nextStreak,
        lastCheckX: posX,
        lastCheckZ: posZ,
      },
      checked: true,
      movedDist,
      needsWaypoint: true,
      forceHub: nextStreak >= 3,
      flipAvoidAndStrafe: nextStreak >= 2,
      shouldHop,
      hopVelocityY: shouldHop ? STUCK_HOP_VELOCITY : 0,
    };
  }

  return {
    state: {
      stuckTimer: 0,
      stuckStreak: 0,
      lastCheckX: posX,
      lastCheckZ: posZ,
    },
    checked: true,
    movedDist,
    needsWaypoint: false,
    forceHub: false,
    flipAvoidAndStrafe: false,
    shouldHop: false,
    hopVelocityY: 0,
  };
}

export function stepDyingEnemySim(
  state: DyingEnemyState,
  dt: number,
  arenaHalfSize: number = TF2.ARENA_HALF_SIZE
): DyingEnemySimResult {
  assertFinite(state.posX, 'state.posX');
  assertFinite(state.posY, 'state.posY');
  assertFinite(state.posZ, 'state.posZ');
  assertFinite(state.velX, 'state.velX');
  assertFinite(state.velY, 'state.velY');
  assertFinite(state.velZ, 'state.velZ');
  assertFinite(state.deathTimer, 'state.deathTimer');
  assertNonNegativeFinite(dt, 'dt');
  assertFinite(arenaHalfSize, 'arenaHalfSize');
  if (arenaHalfSize < ARENA_DYING_WALL_MARGIN) {
    throw new RangeError(`arenaHalfSize must be >= ${ARENA_DYING_WALL_MARGIN}`);
  }

  const nextDeathTimer = state.deathTimer - dt;
  const progress = 1 - Math.max(0, nextDeathTimer / DEATH_DURATION);

  let velX = state.velX;
  let velY = state.velY;
  let velZ = state.velZ;

  if (state.deathIsLaunch || !state.hasSkelAnim || state.posY > 0.5) {
    velY -= TF2.GRAVITY * dt;
  }

  let posX = state.posX + velX * dt;
  let posY = state.posY + velY * dt;
  let posZ = state.posZ + velZ * dt;

  if (posY <= 0) {
    posY = 0;
    velY = state.deathIsLaunch ? velY * -0.25 : 0;
    const drag = state.deathIsLaunch ? 0.65 : Math.exp(-8.5 * dt);
    velX *= drag;
    velZ *= drag;
  }

  const lim = arenaHalfSize - ARENA_DYING_WALL_MARGIN;
  if (posX < -lim || posX > lim) {
    posX = Math.max(-lim, Math.min(lim, posX));
    velX *= -0.35;
  }
  if (posZ < -lim || posZ > lim) {
    posZ = Math.max(-lim, Math.min(lim, posZ));
    velZ *= -0.35;
  }

  let scale = 1;
  if (state.hasSkelAnim) {
    if (progress > 0.8) {
      const shrinkT = (progress - 0.8) / 0.2;
      scale = Math.max(0.02, 1 - shrinkT);
    }
  } else if (progress > 0.68) {
    const shrinkT = (progress - 0.68) / 0.32;
    scale = Math.max(0.02, 1 - shrinkT);
  }

  return {
    state: {
      posX: normalizeZero(posX),
      posY: normalizeZero(posY),
      posZ: normalizeZero(posZ),
      velX: normalizeZero(velX),
      velY: normalizeZero(velY),
      velZ: normalizeZero(velZ),
      deathTimer: nextDeathTimer,
      deathIsLaunch: state.deathIsLaunch,
      hasSkelAnim: state.hasSkelAnim,
    },
    scale,
    finished: nextDeathTimer <= 0,
  };
}
