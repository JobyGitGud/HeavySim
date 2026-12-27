import { TF2 } from '../constants/tf2';
import type { EnemyClassId, EnemyWeaponSlot } from '../types';

export const CLASS_PRIMARY_CLIP: Readonly<Record<EnemyClassId, number>> = Object.freeze({
  scout: 6,
  soldier: 4,
  pyro: 20,
  demoman: 4,
  heavy: 40,
  medic: 16,
});

export const ROCKET_BOMB_INTERVAL_SEC = 0.8;
export const SOLDIER_ROCKET_INTERVAL_SEC = 0.8;

export type CombatProjectileKind =
  | 'rocket'
  | 'pipe'
  | 'sticky'
  | 'flame'
  | 'pellet'
  | 'bullet'
  | 'pistol'
  | 'syringe';

export type CombatAerialMode = 'none' | 'rj_bomb' | 'sticky_jump' | 'scout_air';

export type HeavyCombatPhase = 'idle' | 'spinup' | 'firing';

export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

export interface EnemyCombatState {
  classId: EnemyClassId;
  activeSlot: EnemyWeaponSlot;
  primaryClip: number;
  reloadTimer: number;
  weaponKick: number;
  meleeSwingTimer: number;
  meleeCooldown: number;
  attackCooldown: number;
  bombShotsLeft: number;
  bombShotCooldown: number;
  heavyPhase: HeavyCombatPhase;
  heavyPhaseTimer: number;
  heavyShotTimer: number;
}

export interface EnemyCombatInput {
  dt: number;
  muzzlePos: Vec3;
  targetPos: Vec3;
  playerFeetPos: Vec3;
  enemyPos: Vec3;
  playerEyePos: Vec3;
  horizDist: number;
  hasLos: boolean;
  attackerName: string;
  grounded: boolean;
  aerialMode: CombatAerialMode;
}

export interface ProjectileSpawnRequest {
  kind: CombatProjectileKind;
  pos: Vec3;
  vel: Vec3;
  gravity: number;
  splashRadius: number;
  directDamage: number;
  splashDamage: number;
  bouncesLeft: number;
  attackerName: string;
}

export interface MeleeDamageEvent {
  amount: number;
  sourcePos: Vec3;
  attackerName: string;
}

export interface EnemyFireEvent {
  classId: EnemyClassId;
  distToPlayer: number;
  slot: EnemyWeaponSlot;
}

export interface EnemyCombatStepResult {
  state: EnemyCombatState;
  projectiles: ProjectileSpawnRequest[];
  meleeDamage: MeleeDamageEvent | null;
  fireEvent: EnemyFireEvent | null;
}

export interface EnemyCombatSnapshot {
  version: 1;
  classId: EnemyClassId;
  activeSlot: EnemyWeaponSlot;
  primaryClip: number;
  reloadTimer: number;
  weaponKick: number;
  meleeSwingTimer: number;
  meleeCooldown: number;
  attackCooldown: number;
  bombShotsLeft: number;
  bombShotCooldown: number;
  heavyPhase: HeavyCombatPhase;
  heavyPhaseTimer: number;
  heavyShotTimer: number;
}

const VALID_CLASS_IDS = new Set<string>(['scout', 'soldier', 'pyro', 'demoman', 'heavy', 'medic']);
const VALID_WEAPON_SLOTS = new Set<string>(['primary', 'secondary', 'melee']);
const VALID_HEAVY_PHASES = new Set<string>(['idle', 'spinup', 'firing']);
const VALID_AERIAL_MODES = new Set<string>(['none', 'rj_bomb', 'sticky_jump', 'scout_air']);

function cloneVec3(v: Vec3): Vec3 {
  return { x: v.x, y: v.y, z: v.z };
}

function assertFiniteNumber(value: unknown, label: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new RangeError(`${label} must be a finite number`);
  }
  return value;
}

function assertNonNegativeFinite(value: unknown, label: string): number {
  const n = assertFiniteNumber(value, label);
  if (n < 0) {
    throw new RangeError(`${label} must be non-negative`);
  }
  return n;
}

function assertPositiveFinite(value: unknown, label: string): number {
  const n = assertFiniteNumber(value, label);
  if (n <= 0) {
    throw new RangeError(`${label} must be positive`);
  }
  return n;
}

function assertFiniteVec3(v: unknown, label: string): Vec3 {
  if (typeof v !== 'object' || v === null) {
    throw new RangeError(`${label} must be a Vec3 object`);
  }
  const candidate = v as Partial<Vec3>;
  return {
    x: assertFiniteNumber(candidate.x, `${label}.x`),
    y: assertFiniteNumber(candidate.y, `${label}.y`),
    z: assertFiniteNumber(candidate.z, `${label}.z`),
  };
}

function validateCombatStateFields(raw: unknown, label: string): EnemyCombatState {
  if (typeof raw !== 'object' || raw === null) {
    throw new RangeError(`${label} must be an object`);
  }
  const s = raw as Partial<EnemyCombatState>;
  if (typeof s.classId !== 'string' || !VALID_CLASS_IDS.has(s.classId)) {
    throw new RangeError(`${label}.classId is invalid`);
  }
  const classId = s.classId as EnemyClassId;
  if (typeof s.activeSlot !== 'string' || !VALID_WEAPON_SLOTS.has(s.activeSlot)) {
    throw new RangeError(`${label}.activeSlot is invalid`);
  }
  const activeSlot = s.activeSlot as EnemyWeaponSlot;
  if (typeof s.heavyPhase !== 'string' || !VALID_HEAVY_PHASES.has(s.heavyPhase)) {
    throw new RangeError(`${label}.heavyPhase is invalid`);
  }
  const heavyPhase = s.heavyPhase as HeavyCombatPhase;

  const primaryClip = assertFiniteNumber(s.primaryClip, `${label}.primaryClip`);
  const maxClip = CLASS_PRIMARY_CLIP[classId];
  if (!Number.isInteger(primaryClip) || primaryClip < 0 || primaryClip > maxClip) {
    throw new RangeError(`${label}.primaryClip must be an integer in [0, ${maxClip}]`);
  }

  const bombShotsLeft = assertFiniteNumber(s.bombShotsLeft, `${label}.bombShotsLeft`);
  if (!Number.isInteger(bombShotsLeft) || bombShotsLeft < 0) {
    throw new RangeError(`${label}.bombShotsLeft must be a non-negative integer`);
  }

  return {
    classId,
    activeSlot,
    primaryClip,
    reloadTimer: assertNonNegativeFinite(s.reloadTimer, `${label}.reloadTimer`),
    weaponKick: assertNonNegativeFinite(s.weaponKick, `${label}.weaponKick`),
    meleeSwingTimer: assertNonNegativeFinite(s.meleeSwingTimer, `${label}.meleeSwingTimer`),
    meleeCooldown: assertNonNegativeFinite(s.meleeCooldown, `${label}.meleeCooldown`),
    attackCooldown: assertFiniteNumber(s.attackCooldown, `${label}.attackCooldown`),
    bombShotsLeft,
    bombShotCooldown: assertFiniteNumber(s.bombShotCooldown, `${label}.bombShotCooldown`),
    heavyPhase,
    heavyPhaseTimer: assertFiniteNumber(s.heavyPhaseTimer, `${label}.heavyPhaseTimer`),
    heavyShotTimer: assertNonNegativeFinite(s.heavyShotTimer, `${label}.heavyShotTimer`),
  };
}

function validateCombatInput(input: EnemyCombatInput): void {
  if (typeof input !== 'object' || input === null) {
    throw new RangeError('input must be an object');
  }
  assertNonNegativeFinite(input.dt, 'input.dt');
  assertFiniteVec3(input.muzzlePos, 'input.muzzlePos');
  assertFiniteVec3(input.targetPos, 'input.targetPos');
  assertFiniteVec3(input.playerFeetPos, 'input.playerFeetPos');
  assertFiniteVec3(input.enemyPos, 'input.enemyPos');
  assertFiniteVec3(input.playerEyePos, 'input.playerEyePos');
  assertNonNegativeFinite(input.horizDist, 'input.horizDist');
  if (typeof input.hasLos !== 'boolean') {
    throw new RangeError('input.hasLos must be a boolean');
  }
  if (typeof input.grounded !== 'boolean') {
    throw new RangeError('input.grounded must be a boolean');
  }
  if (typeof input.attackerName !== 'string') {
    throw new RangeError('input.attackerName must be a string');
  }
  if (typeof input.aerialMode !== 'string' || !VALID_AERIAL_MODES.has(input.aerialMode)) {
    throw new RangeError('input.aerialMode is invalid');
  }
}

function distance3(a: Vec3, b: Vec3): number {
  return Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
}

function normalizeVec3(v: Vec3): Vec3 {
  const len = Math.hypot(v.x, v.y, v.z);
  if (len === 0) {
    return { x: 0, y: 0, z: 0 };
  }
  return { x: v.x / len, y: v.y / len, z: v.z / len };
}

function scaleVec3(v: Vec3, scalar: number): Vec3 {
  return { x: v.x * scalar, y: v.y * scalar, z: v.z * scalar };
}

function directionWithSpread(
  from: Vec3,
  to: Vec3,
  spreadX: number,
  spreadY: number,
  spreadZ: number,
  rng: () => number
): Vec3 {
  const base = normalizeVec3({
    x: to.x - from.x,
    y: to.y - from.y,
    z: to.z - from.z,
  });
  return normalizeVec3({
    x: base.x + (rng() - 0.5) * spreadX,
    y: base.y + (rng() - 0.5) * spreadY,
    z: base.z + (rng() - 0.5) * spreadZ,
  });
}

function tryRareMeleeAttack(
  state: EnemyCombatState,
  input: EnemyCombatInput,
  rng: () => number
): { meleeDamage: MeleeDamageEvent; fireEvent: EnemyFireEvent } | null {
  if (input.horizDist > 84 || state.meleeCooldown > 0) {
    return null;
  }
  state.meleeCooldown = 2.6 + rng() * 2.4;
  if (rng() > 0.07) {
    return null;
  }

  state.activeSlot = 'melee';
  state.meleeSwingTimer = 0.34;
  state.meleeCooldown = 6.5 + rng() * 4.5;
  state.attackCooldown = 0.72;
  const amount = state.classId === 'scout' ? 35 : 65;

  return {
    meleeDamage: {
      amount,
      sourcePos: cloneVec3(input.enemyPos),
      attackerName: input.attackerName,
    },
    fireEvent: {
      classId: state.classId,
      distToPlayer: distance3(input.enemyPos, input.playerEyePos),
      slot: 'melee',
    },
  };
}

function fireStockShotgun(
  state: EnemyCombatState,
  input: EnemyCombatInput,
  rng: () => number,
  projectiles: ProjectileSpawnRequest[]
): EnemyFireEvent {
  state.activeSlot = 'secondary';
  state.weaponKick = 1.0;
  const baseDmg = input.horizDist < 260 ? 8 : input.horizDist < 520 ? 5 : 3;
  for (let p = 0; p < 2; p++) {
    const dir = directionWithSpread(input.muzzlePos, input.targetPos, 0.085, 0.06, 0.085, rng);
    projectiles.push({
      kind: 'pellet',
      pos: cloneVec3(input.muzzlePos),
      vel: scaleVec3(dir, 1950),
      gravity: 0,
      splashRadius: 0,
      directDamage: baseDmg,
      splashDamage: 0,
      bouncesLeft: 0,
      attackerName: input.attackerName,
    });
  }
  return {
    classId: state.classId,
    distToPlayer: distance3(input.muzzlePos, input.playerEyePos),
    slot: 'secondary',
  };
}

export function computeBallisticLaunchVelocity(
  muzzle: Vec3,
  target: Vec3,
  maxSpeed: number,
  gravity: number,
  minFlightSec: number,
  maxFlightSec: number
): Vec3 {
  const m = assertFiniteVec3(muzzle, 'muzzle');
  const t = assertFiniteVec3(target, 'target');
  const speedLimit = assertPositiveFinite(maxSpeed, 'maxSpeed');
  const g = assertFiniteNumber(gravity, 'gravity');
  const minFlight = assertPositiveFinite(minFlightSec, 'minFlightSec');
  const maxFlight = assertPositiveFinite(maxFlightSec, 'maxFlightSec');
  if (maxFlight < minFlight) {
    throw new RangeError('maxFlightSec must be greater than or equal to minFlightSec');
  }

  const dx = t.x - m.x;
  const dy = t.y - m.y;
  const dz = t.z - m.z;
  const horizDist = Math.hypot(dx, dz);
  const flightTime = Math.max(minFlight, Math.min(maxFlight, horizDist / speedLimit));

  let vx = dx / flightTime;
  let vy = (dy + 0.5 * g * flightTime * flightTime) / flightTime;
  let vz = dz / flightTime;

  const speed = Math.hypot(vx, vy, vz);
  if (speed > speedLimit) {
    const scale = speedLimit / speed;
    vx *= scale;
    vy *= scale;
    vz *= scale;
  }

  return { x: vx, y: vy, z: vz };
}

export function stepEnemyReloadTimers(state: EnemyCombatState, dt: number): EnemyCombatState {
  const next = validateCombatStateFields(state, 'state');
  const delta = assertNonNegativeFinite(dt, 'dt');

  if (next.meleeCooldown > 0) {
    next.meleeCooldown = Math.max(0, next.meleeCooldown - delta);
  }
  if (next.meleeSwingTimer > 0) {
    next.meleeSwingTimer = Math.max(0, next.meleeSwingTimer - delta);
  }
  if (next.weaponKick > 0) {
    next.weaponKick = Math.max(0, next.weaponKick - delta * 6.5);
  }
  if (next.reloadTimer > 0) {
    next.reloadTimer -= delta;
    if (next.reloadTimer <= 0) {
      next.reloadTimer = 0;
      next.primaryClip = CLASS_PRIMARY_CLIP[next.classId];
    }
  }

  return next;
}

export function stepHeavyCombatSim(
  state: EnemyCombatState,
  input: EnemyCombatInput,
  rng: () => number
): EnemyCombatStepResult {
  const next = validateCombatStateFields(state, 'state');
  if (next.classId !== 'heavy') {
    throw new RangeError('stepHeavyCombatSim requires classId "heavy"');
  }
  validateCombatInput(input);

  const projectiles: ProjectileSpawnRequest[] = [];

  if (next.heavyPhase === 'idle') {
    const melee = tryRareMeleeAttack(next, input, rng);
    if (melee) {
      return {
        state: next,
        projectiles,
        meleeDamage: melee.meleeDamage,
        fireEvent: melee.fireEvent,
      };
    }
  }

  next.heavyPhaseTimer -= input.dt;

  if (next.heavyPhase === 'idle') {
    next.activeSlot = 'primary';
    if (next.heavyPhaseTimer <= 0 && input.horizDist < 1050) {
      if (input.hasLos) {
        next.heavyPhase = 'spinup';
        next.heavyPhaseTimer = 0.72;
      } else {
        next.heavyPhaseTimer = 0.22;
      }
    }
    return {
      state: next,
      projectiles,
      meleeDamage: null,
      fireEvent: null,
    };
  }

  if (next.heavyPhase === 'spinup') {
    next.activeSlot = 'primary';
    if (next.heavyPhaseTimer <= 0) {
      next.heavyPhase = 'firing';
      next.heavyPhaseTimer = 2.8 + rng() * 0.8;
      next.heavyShotTimer = 0.04;
    }
    return {
      state: next,
      projectiles,
      meleeDamage: null,
      fireEvent: null,
    };
  }

  next.activeSlot = 'primary';
  let fireEvent: EnemyFireEvent | null = null;
  next.heavyShotTimer -= input.dt;
  if (next.heavyShotTimer <= 0) {
    next.heavyShotTimer = 0.11;
    if (input.hasLos) {
      const dmg = input.horizDist < 340 ? 9 : input.horizDist < 650 ? 7 : 5;
      const dir = directionWithSpread(input.muzzlePos, input.targetPos, 0.055, 0.045, 0.055, rng);
      projectiles.push({
        kind: 'bullet',
        pos: cloneVec3(input.muzzlePos),
        vel: scaleVec3(dir, 2100),
        gravity: 0,
        splashRadius: 0,
        directDamage: dmg,
        splashDamage: 0,
        bouncesLeft: 0,
        attackerName: input.attackerName,
      });
      fireEvent = {
        classId: next.classId,
        distToPlayer: distance3(input.muzzlePos, input.playerEyePos),
        slot: 'primary',
      };
    } else {
      next.heavyPhaseTimer = Math.min(next.heavyPhaseTimer, 0.35);
    }
  }

  if (next.heavyPhaseTimer <= 0) {
    if (input.horizDist < 920 && input.hasLos) {
      next.heavyPhaseTimer = 1.6 + rng() * 0.6;
    } else {
      next.heavyPhase = 'idle';
      next.heavyPhaseTimer = 0.55 + rng() * 0.3;
    }
  }

  return {
    state: next,
    projectiles,
    meleeDamage: null,
    fireEvent,
  };
}

function stepMedicSyringeCombat(
  next: EnemyCombatState,
  input: EnemyCombatInput,
  rng: () => number
): EnemyCombatStepResult {
  const projectiles: ProjectileSpawnRequest[] = [];

  const melee = tryRareMeleeAttack(next, input, rng);
  if (melee) {
    return {
      state: next,
      projectiles,
      meleeDamage: melee.meleeDamage,
      fireEvent: melee.fireEvent,
    };
  }

  next.activeSlot = 'primary';
  next.attackCooldown -= input.dt;
  if (next.attackCooldown > 0 || input.horizDist > 760) {
    return { state: next, projectiles, meleeDamage: null, fireEvent: null };
  }
  if (!input.hasLos) {
    next.attackCooldown = 0.25;
    return { state: next, projectiles, meleeDamage: null, fireEvent: null };
  }

  const syringeSpeed = 990;
  const syringeGrav = 260;
  const flight = Math.min(0.9, input.horizDist / syringeSpeed);
  const aimPos: Vec3 = {
    x: input.targetPos.x,
    y: input.targetPos.y + 0.5 * syringeGrav * flight * flight,
    z: input.targetPos.z,
  };
  const dir = directionWithSpread(input.muzzlePos, aimPos, 0.055, 0.035, 0.055, rng);

  next.weaponKick = 0.55;
  projectiles.push({
    kind: 'syringe',
    pos: cloneVec3(input.muzzlePos),
    vel: scaleVec3(dir, syringeSpeed),
    gravity: syringeGrav,
    splashRadius: 0,
    directDamage: 9,
    splashDamage: 0,
    bouncesLeft: 0,
    attackerName: input.attackerName,
  });
  next.attackCooldown = 0.18;

  return {
    state: next,
    projectiles,
    meleeDamage: null,
    fireEvent: {
      classId: next.classId,
      distToPlayer: distance3(input.muzzlePos, input.playerEyePos),
      slot: 'primary',
    },
  };
}

export function stepStandardEnemyCombatSim(
  state: EnemyCombatState,
  input: EnemyCombatInput,
  rng: () => number
): EnemyCombatStepResult {
  const next = validateCombatStateFields(state, 'state');
  validateCombatInput(input);

  if (next.classId === 'heavy') {
    return stepHeavyCombatSim(next, input, rng);
  }

  if (next.classId === 'medic') {
    return stepMedicSyringeCombat(next, input, rng);
  }

  const projectiles: ProjectileSpawnRequest[] = [];

  if (
    !input.grounded &&
    input.aerialMode === 'rj_bomb' &&
    next.classId === 'soldier' &&
    next.bombShotsLeft > 0 &&
    next.primaryClip > 0
  ) {
    next.bombShotCooldown -= input.dt;
    let fireEvent: EnemyFireEvent | null = null;
    if (next.bombShotCooldown <= 0 && input.hasLos) {
      next.activeSlot = 'primary';
      next.weaponKick = 1.0;
      next.primaryClip -= 1;
      next.bombShotsLeft -= 1;
      const aimPos: Vec3 = {
        x: input.playerFeetPos.x,
        y: input.playerFeetPos.y + 18,
        z: input.playerFeetPos.z,
      };
      const dir = directionWithSpread(input.muzzlePos, aimPos, 0.022, 0.018, 0.022, rng);
      projectiles.push({
        kind: 'rocket',
        pos: cloneVec3(input.muzzlePos),
        vel: scaleVec3(dir, 1100),
        gravity: 0,
        splashRadius: 146,
        directDamage: 44,
        splashDamage: 38,
        bouncesLeft: 0,
        attackerName: input.attackerName,
      });
      fireEvent = {
        classId: next.classId,
        distToPlayer: distance3(input.muzzlePos, input.playerEyePos),
        slot: 'primary',
      };
      next.bombShotCooldown = ROCKET_BOMB_INTERVAL_SEC;
      next.attackCooldown = SOLDIER_ROCKET_INTERVAL_SEC;
      if (next.primaryClip <= 0) {
        next.reloadTimer = 2.6;
      }
    }
    return { state: next, projectiles, meleeDamage: null, fireEvent };
  }

  if (
    !input.grounded &&
    input.aerialMode === 'sticky_jump' &&
    next.classId === 'demoman' &&
    next.bombShotsLeft > 0 &&
    next.primaryClip > 0
  ) {
    next.bombShotCooldown -= input.dt;
    let fireEvent: EnemyFireEvent | null = null;
    if (next.bombShotCooldown <= 0 && input.hasLos) {
      next.activeSlot = 'primary';
      next.weaponKick = 0.95;
      next.primaryClip -= 1;
      next.bombShotsLeft -= 1;
      const pipeSpeed = 1100;
      const pipeGravity = TF2.GRAVITY * 0.82;
      const vel = computeBallisticLaunchVelocity(
        input.muzzlePos,
        input.targetPos,
        pipeSpeed,
        pipeGravity,
        0.14,
        0.95
      );
      projectiles.push({
        kind: 'pipe',
        pos: cloneVec3(input.muzzlePos),
        vel,
        gravity: pipeGravity,
        splashRadius: 135,
        directDamage: 40,
        splashDamage: 34,
        bouncesLeft: 1,
        attackerName: input.attackerName,
      });
      fireEvent = {
        classId: next.classId,
        distToPlayer: distance3(input.muzzlePos, input.playerEyePos),
        slot: 'primary',
      };
      next.bombShotCooldown = 0.7;
      next.attackCooldown = 0.9;
      if (next.primaryClip <= 0) {
        next.reloadTimer = 2.4;
      }
    }
    return { state: next, projectiles, meleeDamage: null, fireEvent };
  }

  next.attackCooldown -= input.dt;
  if (next.attackCooldown > 0) {
    return { state: next, projectiles, meleeDamage: null, fireEvent: null };
  }

  const melee = tryRareMeleeAttack(next, input, rng);
  if (melee) {
    return {
      state: next,
      projectiles,
      meleeDamage: melee.meleeDamage,
      fireEvent: melee.fireEvent,
    };
  }

  if (!input.hasLos) {
    next.attackCooldown = 0.25;
    return { state: next, projectiles, meleeDamage: null, fireEvent: null };
  }

  if (next.classId === 'scout') {
    const usePistol = input.horizDist > 420 || next.primaryClip <= 0;
    if (usePistol) {
      if (input.horizDist > 920) {
        next.attackCooldown = 0.25;
        return { state: next, projectiles, meleeDamage: null, fireEvent: null };
      }
      next.activeSlot = 'secondary';
      next.weaponKick = 0.65;
      const dir = directionWithSpread(input.muzzlePos, input.targetPos, 0.045, 0.035, 0.045, rng);
      const pistolDmg = input.horizDist < 360 ? 12 : 8;
      projectiles.push({
        kind: 'pistol',
        pos: cloneVec3(input.muzzlePos),
        vel: scaleVec3(dir, 2250),
        gravity: 0,
        splashRadius: 0,
        directDamage: pistolDmg,
        splashDamage: 0,
        bouncesLeft: 0,
        attackerName: input.attackerName,
      });
      next.attackCooldown = 0.24 + rng() * 0.08;
      if (next.reloadTimer <= 0 && next.primaryClip <= 0) {
        next.reloadTimer = 1.8;
      }
      return {
        state: next,
        projectiles,
        meleeDamage: null,
        fireEvent: {
          classId: next.classId,
          distToPlayer: distance3(input.muzzlePos, input.playerEyePos),
          slot: 'secondary',
        },
      };
    }

    next.activeSlot = 'primary';
    next.weaponKick = 1.0;
    next.primaryClip -= 1;
    const baseDmg = input.horizDist < 240 ? 9 : input.horizDist < 420 ? 6 : 4;
    for (let p = 0; p < 2; p++) {
      const dir = directionWithSpread(input.muzzlePos, input.targetPos, 0.09, 0.06, 0.09, rng);
      projectiles.push({
        kind: 'pellet',
        pos: cloneVec3(input.muzzlePos),
        vel: scaleVec3(dir, 1900),
        gravity: 0,
        splashRadius: 0,
        directDamage: baseDmg,
        splashDamage: 0,
        bouncesLeft: 0,
        attackerName: input.attackerName,
      });
    }
    next.attackCooldown = 0.92 + rng() * 0.3;
    if (next.primaryClip <= 0) {
      next.reloadTimer = 2.0;
    }
    return {
      state: next,
      projectiles,
      meleeDamage: null,
      fireEvent: {
        classId: next.classId,
        distToPlayer: distance3(input.muzzlePos, input.playerEyePos),
        slot: 'primary',
      },
    };
  }

  if (next.classId === 'soldier') {
    const useShotgun =
      next.primaryClip <= 0 || next.reloadTimer > 0 || (input.horizDist < 210 && rng() < 0.65);
    if (useShotgun) {
      if (input.horizDist > 780) {
        next.attackCooldown = 0.25;
        return { state: next, projectiles, meleeDamage: null, fireEvent: null };
      }
      const fireEvent = fireStockShotgun(next, input, rng, projectiles);
      next.attackCooldown = 0.82 + rng() * 0.22;
      if (next.reloadTimer <= 0 && next.primaryClip <= 0) {
        next.reloadTimer = 2.4;
      }
      return { state: next, projectiles, meleeDamage: null, fireEvent };
    }

    if (input.horizDist > 1150) {
      next.attackCooldown = 0.3;
      return { state: next, projectiles, meleeDamage: null, fireEvent: null };
    }
    next.activeSlot = 'primary';
    next.weaponKick = 1.0;
    next.primaryClip -= 1;
    const aimPos: Vec3 = {
      x: input.playerFeetPos.x,
      y: input.playerFeetPos.y + 26,
      z: input.playerFeetPos.z,
    };
    const dir = directionWithSpread(input.muzzlePos, aimPos, 0.025, 0.02, 0.025, rng);
    projectiles.push({
      kind: 'rocket',
      pos: cloneVec3(input.muzzlePos),
      vel: scaleVec3(dir, 1100),
      gravity: 0,
      splashRadius: 146,
      directDamage: 40,
      splashDamage: 36,
      bouncesLeft: 0,
      attackerName: input.attackerName,
    });
    next.attackCooldown = 1.55 + rng() * 0.4;
    if (next.primaryClip <= 0) {
      next.reloadTimer = 2.6;
    }
    return {
      state: next,
      projectiles,
      meleeDamage: null,
      fireEvent: {
        classId: next.classId,
        distToPlayer: distance3(input.muzzlePos, input.playerEyePos),
        slot: 'primary',
      },
    };
  }

  if (next.classId === 'pyro') {
    if (input.horizDist <= 270) {
      next.activeSlot = 'primary';
      const dir = directionWithSpread(input.muzzlePos, input.targetPos, 0.14, 0.08, 0.14, rng);
      projectiles.push({
        kind: 'flame',
        pos: cloneVec3(input.muzzlePos),
        vel: scaleVec3(dir, 620),
        gravity: -35,
        splashRadius: 0,
        directDamage: 7,
        splashDamage: 0,
        bouncesLeft: 0,
        attackerName: input.attackerName,
      });
      next.attackCooldown = 0.22;
      return {
        state: next,
        projectiles,
        meleeDamage: null,
        fireEvent: {
          classId: next.classId,
          distToPlayer: distance3(input.muzzlePos, input.playerEyePos),
          slot: 'primary',
        },
      };
    }
    if (input.horizDist <= 880) {
      const fireEvent = fireStockShotgun(next, input, rng, projectiles);
      next.attackCooldown = 0.88 + rng() * 0.25;
      return { state: next, projectiles, meleeDamage: null, fireEvent };
    }
    next.attackCooldown = 0.3;
    return { state: next, projectiles, meleeDamage: null, fireEvent: null };
  }

  if (input.horizDist > 980) {
    next.attackCooldown = 0.3;
    return { state: next, projectiles, meleeDamage: null, fireEvent: null };
  }

  const useSticky = next.primaryClip <= 0 || (input.horizDist > 340 && rng() < 0.35);
  if (useSticky) {
    next.activeSlot = 'secondary';
    next.weaponKick = 0.85;
    const stickySpeed = 920;
    const stickyGravity = TF2.GRAVITY * 0.78;
    const aimTarget: Vec3 = {
      x: input.playerFeetPos.x,
      y: input.playerFeetPos.y + 12,
      z: input.playerFeetPos.z,
    };
    const baseVel = computeBallisticLaunchVelocity(
      input.muzzlePos,
      aimTarget,
      stickySpeed,
      stickyGravity,
      0.18,
      1.25
    );
    const vel: Vec3 = {
      x: baseVel.x + (rng() - 0.5) * 55,
      y: baseVel.y,
      z: baseVel.z + (rng() - 0.5) * 55,
    };
    projectiles.push({
      kind: 'sticky',
      pos: cloneVec3(input.muzzlePos),
      vel,
      gravity: stickyGravity,
      splashRadius: 145,
      directDamage: 36,
      splashDamage: 36,
      bouncesLeft: 0,
      attackerName: input.attackerName,
    });
    next.attackCooldown = 1.2 + rng() * 0.35;
    if (next.reloadTimer <= 0 && next.primaryClip <= 0) {
      next.reloadTimer = 2.4;
    }
    return {
      state: next,
      projectiles,
      meleeDamage: null,
      fireEvent: {
        classId: next.classId,
        distToPlayer: distance3(input.muzzlePos, input.playerEyePos),
        slot: 'secondary',
      },
    };
  }

  next.activeSlot = 'primary';
  next.weaponKick = 0.95;
  next.primaryClip -= 1;
  const pipeSpeed = 1100;
  const pipeGravity = TF2.GRAVITY * 0.82;
  const baseVel = computeBallisticLaunchVelocity(
    input.muzzlePos,
    input.targetPos,
    pipeSpeed,
    pipeGravity,
    0.15,
    1.15
  );
  const vel: Vec3 = {
    x: baseVel.x + (rng() - 0.5) * 45,
    y: baseVel.y,
    z: baseVel.z + (rng() - 0.5) * 45,
  };
  projectiles.push({
    kind: 'pipe',
    pos: cloneVec3(input.muzzlePos),
    vel,
    gravity: pipeGravity,
    splashRadius: 135,
    directDamage: 38,
    splashDamage: 34,
    bouncesLeft: 1,
    attackerName: input.attackerName,
  });
  next.attackCooldown = 1.45 + rng() * 0.45;
  if (next.primaryClip <= 0) {
    next.reloadTimer = 2.4;
  }
  return {
    state: next,
    projectiles,
    meleeDamage: null,
    fireEvent: {
      classId: next.classId,
      distToPlayer: distance3(input.muzzlePos, input.playerEyePos),
      slot: 'primary',
    },
  };
}

export function captureEnemyCombatSnapshot(state: EnemyCombatState): EnemyCombatSnapshot {
  const valid = validateCombatStateFields(state, 'state');
  return {
    version: 1,
    ...valid,
  };
}

export function restoreEnemyCombatSnapshot(snapshot: EnemyCombatSnapshot): EnemyCombatState {
  if (typeof snapshot !== 'object' || snapshot === null) {
    throw new RangeError('snapshot must be an object');
  }
  if ((snapshot as Partial<EnemyCombatSnapshot>).version !== 1) {
    throw new RangeError('snapshot.version must be 1');
  }
  return validateCombatStateFields(snapshot, 'snapshot');
}
