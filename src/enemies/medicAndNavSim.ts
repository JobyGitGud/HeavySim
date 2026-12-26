import { TF2 } from '../constants/tf2';
import { raycastWorldSim, type SimRayHit } from '../engine/simWasm';
import type { EnemyClassId, EnemyWeaponSlot, MapCollider } from '../types';

export const MEDIC_HEAL_PRIORITY: Readonly<Record<EnemyClassId, number>> = Object.freeze({
  heavy: 5,
  soldier: 4,
  demoman: 3.5,
  pyro: 2.8,
  scout: 1.8,
  medic: 0,
});

export const MEDIC_ACQUIRE_RANGE = 560;
export const MEDIC_BEAM_RANGE = 490;
export const MEDIC_HEAL_RATE_PER_SEC = 24;
export const MEDIC_OVERHEAL_CAP_MULT = 1.5;
export const MEDIC_OVERHEAL_ROOM_THRESHOLD = 1.48;
export const MEDIC_MIN_PLAYER_DIST_FOR_HEAL = 130;
export const BOT_AIR_ACCEL = 10;
export const BOT_AIR_WISH_CAP = 30;

export const NAV_HUBS: readonly (readonly [number, number])[] = Object.freeze([
  Object.freeze([-540, -430] as const),
  Object.freeze([540, -430] as const),
  Object.freeze([-540, 430] as const),
  Object.freeze([540, 430] as const),
  Object.freeze([0, -390] as const),
  Object.freeze([0, 390] as const),
]);

const MEDIC_MISSING_HP_WEIGHT = 6.0;
const MEDIC_OVERHEAL_ROOM_BONUS = 0.6;
const MEDIC_STICKY_BONUS = 1.4;
const MEDIC_DIST_PENALTY_DIVISOR = 520;
const WALL_PROBE_DIST = 86;
const WALL_PROBE_Y_OFFSET = 32;
const WALL_MIN_CLEAR_ABOVE_PROBE = 24;
const WALL_SPAN_PADDING = 24;
const NAV_BACKYARD_MAX_Y = 48;
const NAV_BACKYARD_Z_THRESHOLD = 615;
const NAV_BACKYARD_X_LIMIT = 480;
const NAV_BACKYARD_PLAYER_Z_LIMIT = 540;
const NAV_BACKYARD_EXIT_X = 530;
const NAV_BACKYARD_INNER_X = 460;
const NAV_BACKYARD_FAR_Z = 695;
const NAV_BACKYARD_NEAR_Z = 440;
const NAV_BACKYARD_TIMER = 2.4;
const NAV_HUB_MIN_BOT_DIST = 90;
const NAV_HUB_PLAYER_DIST_WEIGHT = 0.45;
const NAV_HUB_TIMER = 2.6;
const NAV_PROBE_Y_OFFSET = 34;
const NAV_PROBE_MAX_DIST = 280;
const NAV_PROBE_ANGLES: readonly number[] = Object.freeze([0.95, -0.95, 1.5, -1.5, 2.25, -2.25]);
const NAV_ARENA_MARGIN = 85;
const NAV_WALL_PENALTY = 0.55;
const NAV_ALIGN_WEIGHT = 0.25;
const NAV_STEP_MIN = 150;
const NAV_STEP_MAX = 260;
const NAV_PROBE_TIMER = 1.75;
const BOT_AIR_STRAFE_MIN_SPEED = 25;

export interface SimVec3 {
  x: number;
  y: number;
  z: number;
}

export interface MedicSelectorState {
  id: number;
  pos: SimVec3;
  healTargetId: number;
}

export interface MedicHealCandidate {
  id: number;
  classId: EnemyClassId;
  state: 'alive' | 'dying';
  hp: number;
  maxHp: number;
  pos: SimVec3;
}

export interface MedicHealTargetSelection {
  id: number;
  score: number;
  dist: number;
}

export interface MedicHealPocket {
  id: number;
  state: 'alive' | 'dying';
  hp: number;
  maxHp: number;
  pos: SimVec3;
}

export interface MedicHealTickResult {
  beamActive: boolean;
  weaponSlot: EnemyWeaponSlot;
  beingHealed: boolean;
  nextHp: number;
  healedAmount: number;
  maxOverhealHp: number;
  distToPocket: number | null;
}

export interface WallNormalSim {
  nx: number;
  ny: number;
  nz: number;
}

export interface NavWaypointInput {
  posX: number;
  posY: number;
  posZ: number;
  playerX: number;
  playerZ: number;
  dirToX: number;
  dirToZ: number;
  avoidDir: number;
  forceHub: boolean;
}

export interface NavWaypointResult {
  x: number;
  z: number;
  timer: number;
}

export interface BotAirStrafeState {
  vx: number;
  vz: number;
  airWishAngle: number;
  airSpeedCap: number;
  strafeDir: number;
  wishSpeed: number;
  turnRateRadSec: number;
}

export interface BotAirStrafeResult {
  vx: number;
  vz: number;
  airWishAngle: number;
}

function assertFiniteNumber(value: number, label: string): void {
  if (!Number.isFinite(value)) {
    throw new RangeError(`${label} must be finite`);
  }
}

function assertNonNegativeFinite(value: number, label: string): void {
  if (!Number.isFinite(value) || value < 0) {
    throw new RangeError(`${label} must be a non-negative finite number`);
  }
}

function assertPositiveFinite(value: number, label: string): void {
  if (!Number.isFinite(value) || value <= 0) {
    throw new RangeError(`${label} must be a positive finite number`);
  }
}

function clamp(value: number, min: number, max: number): number {
  return value < min ? min : value > max ? max : value;
}

function distance3D(a: SimVec3, b: SimVec3): number {
  const dx = a.x - b.x;
  const dy = a.y - b.y;
  const dz = a.z - b.z;
  return Math.sqrt(dx * dx + dy * dy + dz * dz);
}

export function selectMedicHealTarget(
  medic: MedicSelectorState,
  candidates: readonly MedicHealCandidate[]
): MedicHealTargetSelection | null {
  assertFiniteNumber(medic.id, 'medic.id');
  assertFiniteNumber(medic.pos.x, 'medic.pos.x');
  assertFiniteNumber(medic.pos.y, 'medic.pos.y');
  assertFiniteNumber(medic.pos.z, 'medic.pos.z');
  assertFiniteNumber(medic.healTargetId, 'medic.healTargetId');

  let best: MedicHealTargetSelection | null = null;
  let bestScore = -1;

  for (let i = 0; i < candidates.length; i++) {
    const candidate = candidates[i];
    if (
      candidate.id === medic.id ||
      candidate.state !== 'alive' ||
      candidate.classId === 'medic'
    ) {
      continue;
    }

    assertFiniteNumber(candidate.id, 'candidate.id');
    assertFiniteNumber(candidate.hp, 'candidate.hp');
    assertPositiveFinite(candidate.maxHp, 'candidate.maxHp');
    assertFiniteNumber(candidate.pos.x, 'candidate.pos.x');
    assertFiniteNumber(candidate.pos.y, 'candidate.pos.y');
    assertFiniteNumber(candidate.pos.z, 'candidate.pos.z');

    const dist = distance3D(medic.pos, candidate.pos);
    if (dist > MEDIC_ACQUIRE_RANGE) continue;

    const missingRatio = Math.max(0, 1 - candidate.hp / candidate.maxHp);
    const overhealRoom =
      candidate.hp < candidate.maxHp * MEDIC_OVERHEAL_ROOM_THRESHOLD
        ? MEDIC_OVERHEAL_ROOM_BONUS
        : 0;
    const stickyBonus = candidate.id === medic.healTargetId ? MEDIC_STICKY_BONUS : 0;
    const score =
      MEDIC_HEAL_PRIORITY[candidate.classId] +
      missingRatio * MEDIC_MISSING_HP_WEIGHT +
      overhealRoom +
      stickyBonus -
      dist / MEDIC_DIST_PENALTY_DIVISOR;

    if (score > bestScore || (best !== null && score === bestScore && candidate.id < best.id)) {
      bestScore = score;
      best = { id: candidate.id, score, dist };
    }
  }

  return best;
}

export function stepMedicHealTick(
  medicPos: SimVec3,
  pocket: MedicHealPocket | null,
  playerHorizDist: number,
  dt: number
): MedicHealTickResult {
  assertFiniteNumber(medicPos.x, 'medicPos.x');
  assertFiniteNumber(medicPos.y, 'medicPos.y');
  assertFiniteNumber(medicPos.z, 'medicPos.z');
  assertFiniteNumber(playerHorizDist, 'playerHorizDist');
  assertNonNegativeFinite(dt, 'dt');

  if (pocket === null) {
    return {
      beamActive: false,
      weaponSlot: 'primary',
      beingHealed: false,
      nextHp: 0,
      healedAmount: 0,
      maxOverhealHp: 0,
      distToPocket: null,
    };
  }

  assertFiniteNumber(pocket.id, 'pocket.id');
  assertFiniteNumber(pocket.hp, 'pocket.hp');
  assertNonNegativeFinite(pocket.maxHp, 'pocket.maxHp');
  assertFiniteNumber(pocket.pos.x, 'pocket.pos.x');
  assertFiniteNumber(pocket.pos.y, 'pocket.pos.y');
  assertFiniteNumber(pocket.pos.z, 'pocket.pos.z');

  const distToPocket = distance3D(medicPos, pocket.pos);
  const maxOverhealHp = Math.round(pocket.maxHp * MEDIC_OVERHEAL_CAP_MULT);
  const beamActive =
    pocket.state === 'alive' &&
    distToPocket <= MEDIC_BEAM_RANGE &&
    playerHorizDist > MEDIC_MIN_PLAYER_DIST_FOR_HEAL;

  if (!beamActive) {
    return {
      beamActive: false,
      weaponSlot: 'primary',
      beingHealed: false,
      nextHp: pocket.hp,
      healedAmount: 0,
      maxOverhealHp,
      distToPocket,
    };
  }

  const nextHp =
    pocket.hp < maxOverhealHp
      ? Math.min(maxOverhealHp, pocket.hp + MEDIC_HEAL_RATE_PER_SEC * dt)
      : pocket.hp;

  return {
    beamActive: true,
    weaponSlot: 'secondary',
    beingHealed: true,
    nextHp,
    healedAmount: nextHp - pocket.hp,
    maxOverhealHp,
    distToPocket,
  };
}

export function findNearbyWallNormalSim(
  posX: number,
  posY: number,
  posZ: number,
  colliders: readonly MapCollider[],
  arenaHalfSize = TF2.ARENA_HALF_SIZE
): WallNormalSim | null {
  assertFiniteNumber(posX, 'posX');
  assertFiniteNumber(posY, 'posY');
  assertFiniteNumber(posZ, 'posZ');
  assertPositiveFinite(arenaHalfSize, 'arenaHalfSize');

  const py = posY + WALL_PROBE_Y_OFFSET;
  const limit = arenaHalfSize - WALL_PROBE_DIST;

  if (posX > limit) return { nx: -1, ny: 0, nz: 0 };
  if (posX < -limit) return { nx: 1, ny: 0, nz: 0 };
  if (posZ > limit) return { nx: 0, ny: 0, nz: -1 };
  if (posZ < -limit) return { nx: 0, ny: 0, nz: 1 };

  let bestDist = WALL_PROBE_DIST;
  let found = false;
  let nx = 0;
  let ny = 0;
  let nz = 0;

  for (let i = 0; i < colliders.length; i++) {
    const collider = colliders[i];
    if (
      collider.kind !== 'box' ||
      collider.maxY < py + WALL_MIN_CLEAR_ABOVE_PROBE ||
      collider.minY > py
    ) {
      continue;
    }

    if (posZ >= collider.minZ - WALL_SPAN_PADDING && posZ <= collider.maxZ + WALL_SPAN_PADDING) {
      const dLeft = collider.minX - posX;
      if (dLeft > 0 && dLeft < bestDist) {
        bestDist = dLeft;
        nx = -1;
        ny = 0;
        nz = 0;
        found = true;
      }
      const dRight = posX - collider.maxX;
      if (dRight > 0 && dRight < bestDist) {
        bestDist = dRight;
        nx = 1;
        ny = 0;
        nz = 0;
        found = true;
      }
    }

    if (posX >= collider.minX - WALL_SPAN_PADDING && posX <= collider.maxX + WALL_SPAN_PADDING) {
      const dFront = collider.minZ - posZ;
      if (dFront > 0 && dFront < bestDist) {
        bestDist = dFront;
        nx = 0;
        ny = 0;
        nz = -1;
        found = true;
      }
      const dBack = posZ - collider.maxZ;
      if (dBack > 0 && dBack < bestDist) {
        bestDist = dBack;
        nx = 0;
        ny = 0;
        nz = 1;
        found = true;
      }
    }
  }

  return found ? { nx, ny, nz } : null;
}

function probeClearDistanceSim(
  originX: number,
  originY: number,
  originZ: number,
  dirX: number,
  dirZ: number,
  maxDist: number,
  colliders: MapCollider[],
  rayHit: SimRayHit
): number {
  const len = Math.hypot(dirX, dirZ);
  if (len <= 1e-8) return maxDist;
  const invLen = 1 / len;
  const hit = raycastWorldSim(
    originX,
    originY,
    originZ,
    dirX * invLen,
    0,
    dirZ * invLen,
    maxDist,
    colliders,
    true,
    rayHit
  );
  return hit ? rayHit.dist : maxDist;
}

export function pickClearNavWaypointSim(
  input: NavWaypointInput,
  colliders: MapCollider[],
  arenaHalfSize = TF2.ARENA_HALF_SIZE
): NavWaypointResult {
  assertFiniteNumber(input.posX, 'input.posX');
  assertFiniteNumber(input.posY, 'input.posY');
  assertFiniteNumber(input.posZ, 'input.posZ');
  assertFiniteNumber(input.playerX, 'input.playerX');
  assertFiniteNumber(input.playerZ, 'input.playerZ');
  assertFiniteNumber(input.dirToX, 'input.dirToX');
  assertFiniteNumber(input.dirToZ, 'input.dirToZ');
  assertFiniteNumber(input.avoidDir, 'input.avoidDir');
  assertFiniteNumber(arenaHalfSize, 'arenaHalfSize');

  const lim = arenaHalfSize - NAV_ARENA_MARGIN;
  if (lim < 0) {
    throw new RangeError(`arenaHalfSize must be at least ${NAV_ARENA_MARGIN}`);
  }

  const px = input.posX;
  const pz = input.posZ;

  if (input.posY < NAV_BACKYARD_MAX_Y) {
    if (
      pz < -NAV_BACKYARD_Z_THRESHOLD &&
      Math.abs(px) < NAV_BACKYARD_X_LIMIT &&
      input.playerZ > -NAV_BACKYARD_PLAYER_Z_LIMIT
    ) {
      const side = px >= 0 ? 1 : -1;
      return {
        x: clamp(side * NAV_BACKYARD_EXIT_X, -lim, lim),
        z: clamp(Math.abs(px) < NAV_BACKYARD_INNER_X ? -NAV_BACKYARD_FAR_Z : -NAV_BACKYARD_NEAR_Z, -lim, lim),
        timer: NAV_BACKYARD_TIMER,
      };
    }
    if (
      pz > NAV_BACKYARD_Z_THRESHOLD &&
      Math.abs(px) < NAV_BACKYARD_X_LIMIT &&
      input.playerZ < NAV_BACKYARD_PLAYER_Z_LIMIT
    ) {
      const side = px >= 0 ? 1 : -1;
      return {
        x: clamp(side * NAV_BACKYARD_EXIT_X, -lim, lim),
        z: clamp(Math.abs(px) < NAV_BACKYARD_INNER_X ? NAV_BACKYARD_FAR_Z : NAV_BACKYARD_NEAR_Z, -lim, lim),
        timer: NAV_BACKYARD_TIMER,
      };
    }
  }

  if (input.forceHub) {
    let bestX = 0;
    let bestZ = 0;
    let bestScore = Infinity;
    for (let i = 0; i < NAV_HUBS.length; i++) {
      const [hx, hz] = NAV_HUBS[i];
      const dBot = Math.hypot(hx - px, hz - pz);
      if (dBot < NAV_HUB_MIN_BOT_DIST) continue;
      const dPlayer = Math.hypot(hx - input.playerX, hz - input.playerZ);
      const score = dBot + dPlayer * NAV_HUB_PLAYER_DIST_WEIGHT;
      if (score < bestScore) {
        bestScore = score;
        bestX = hx;
        bestZ = hz;
      }
    }
    return {
      x: clamp(bestX, -lim, lim),
      z: clamp(bestZ, -lim, lim),
      timer: NAV_HUB_TIMER,
    };
  }

  let dirToX = input.dirToX;
  let dirToZ = input.dirToZ;
  const dirLen = Math.hypot(dirToX, dirToZ);
  if (dirLen > 1e-4 && Math.abs(dirLen - 1) > 1e-6) {
    dirToX /= dirLen;
    dirToZ /= dirLen;
  }

  const probeY = input.posY + NAV_PROBE_Y_OFFSET;
  const baseAngle = Math.atan2(dirToZ, dirToX);
  let bestDirX = -dirToZ * input.avoidDir;
  let bestDirZ = dirToX * input.avoidDir;
  let bestScore = -1;
  const rayHit: SimRayHit = { dist: 0, nx: 0, ny: 0, nz: 0 };

  for (let i = 0; i < NAV_PROBE_ANGLES.length; i++) {
    const angle = baseAngle + NAV_PROBE_ANGLES[i];
    const cx = Math.cos(angle);
    const cz = Math.sin(angle);
    const clearDist = probeClearDistanceSim(
      px,
      probeY,
      pz,
      cx,
      cz,
      NAV_PROBE_MAX_DIST,
      colliders,
      rayHit
    );
    const endX = px + cx * clearDist;
    const endZ = pz + cz * clearDist;
    const wallPenalty = Math.abs(endX) > lim || Math.abs(endZ) > lim ? NAV_WALL_PENALTY : 1.0;
    const alignBonus = 1.0 + (cx * dirToX + cz * dirToZ) * NAV_ALIGN_WEIGHT;
    const score = clearDist * wallPenalty * alignBonus;
    if (score > bestScore) {
      bestScore = score;
      bestDirX = cx;
      bestDirZ = cz;
    }
  }

  const step = Math.max(NAV_STEP_MIN, Math.min(NAV_STEP_MAX, bestScore));
  return {
    x: clamp(px + bestDirX * step, -lim, lim),
    z: clamp(pz + bestDirZ * step, -lim, lim),
    timer: NAV_PROBE_TIMER,
  };
}

export function stepBotAirStrafeSim(
  state: BotAirStrafeState,
  dt: number
): BotAirStrafeResult {
  assertFiniteNumber(state.vx, 'state.vx');
  assertFiniteNumber(state.vz, 'state.vz');
  assertFiniteNumber(state.airWishAngle, 'state.airWishAngle');
  assertNonNegativeFinite(state.airSpeedCap, 'state.airSpeedCap');
  assertFiniteNumber(state.strafeDir, 'state.strafeDir');
  assertNonNegativeFinite(state.wishSpeed, 'state.wishSpeed');
  assertFiniteNumber(state.turnRateRadSec, 'state.turnRateRadSec');
  assertNonNegativeFinite(dt, 'dt');

  let vx = state.vx;
  let vz = state.vz;
  let airWishAngle = state.airWishAngle;
  const preHorizSpeed = Math.hypot(vx, vz);

  if (preHorizSpeed > BOT_AIR_STRAFE_MIN_SPEED) {
    airWishAngle += state.strafeDir * state.turnRateRadSec * dt;
    const wishX = Math.cos(airWishAngle);
    const wishZ = Math.sin(airWishAngle);

    const cappedWish = Math.min(state.wishSpeed, BOT_AIR_WISH_CAP);
    const currentSpeed = vx * wishX + vz * wishZ;
    const addSpeed = cappedWish - currentSpeed;
    if (addSpeed > 0) {
      const accelSpeed = Math.min(addSpeed, BOT_AIR_ACCEL * state.wishSpeed * dt);
      vx += accelSpeed * wishX;
      vz += accelSpeed * wishZ;
    }

    const postHorizSpeed = Math.hypot(vx, vz);
    const maxAllowed = Math.max(preHorizSpeed, state.airSpeedCap);
    if (postHorizSpeed > maxAllowed && postHorizSpeed > 1e-4) {
      const scale = maxAllowed / postHorizSpeed;
      vx *= scale;
      vz *= scale;
    }
  }

  return { vx, vz, airWishAngle };
}
