import { ENEMY_CYL_STRIDE, getEnemyCylBuffer, raycastEnemiesWasm } from '../engine/simWasm';
import type { EnemyClassId } from '../types';

export const HITSCAN_RADIUS_PADDING = 2;
export const HITSCAN_AIR_KNOCKBACK_MULT = 1.12;
export const HITSCAN_AIR_LIFT_DY_THRESHOLD = 0.15;
export const HITSCAN_AIR_LIFT_SCALE = 0.24;
export const HITSCAN_AIR_LIFT_MAX_VEL_Y = 320;
export const HITSCAN_LAUNCH_HEIGHT_THRESHOLD = 18;
export const HITSCAN_LAUNCH_VEL_Y_THRESHOLD = 120;
export const HITSCAN_LAUNCH_DAMAGE_THRESHOLD = 65;

const RAY_AXIS_EPSILON = 1e-8;
const FLINCH_BASE = 0.38;
const FLINCH_DAMAGE_DIVISOR = 55;
const FLINCH_MAX = 1.2;

export interface HitscanCylinderTarget {
  readonly id: number;
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly radius: number;
  readonly height: number;
  readonly alive?: boolean;
}

export interface HitscanRay {
  readonly origin: { readonly x: number; readonly y: number; readonly z: number };
  readonly dir: { readonly x: number; readonly y: number; readonly z: number };
}

export interface HitscanRayHit {
  index: number;
  id: number;
  dist: number;
  point: { x: number; y: number; z: number };
}

export interface HitscanImpactInput {
  readonly classId: EnemyClassId;
  readonly hp: number;
  readonly damage: number;
  readonly knockbackStrength: number;
  readonly grounded: boolean;
  readonly posY: number;
  readonly vel: { readonly x: number; readonly y: number; readonly z: number };
  readonly dir: { readonly x: number; readonly y: number; readonly z: number };
  readonly feetYaw: number;
}

export interface HitscanImpactResult {
  nextHp: number;
  killed: boolean;
  isLaunch: boolean;
  knockback: number;
  nextVel: { x: number; y: number; z: number };
  localHitX: number;
  localHitZ: number;
  flinchStrength: number;
}

function isValidRayAndMaxDist(ray: HitscanRay, maxDist: number): boolean {
  return (
    Number.isFinite(ray.origin.x) &&
    Number.isFinite(ray.origin.y) &&
    Number.isFinite(ray.origin.z) &&
    Number.isFinite(ray.dir.x) &&
    Number.isFinite(ray.dir.y) &&
    Number.isFinite(ray.dir.z) &&
    Number.isFinite(maxDist) &&
    maxDist > 0
  );
}

function isValidTarget(target: HitscanCylinderTarget): boolean {
  return (
    target.alive !== false &&
    Number.isFinite(target.x) &&
    Number.isFinite(target.y) &&
    Number.isFinite(target.z) &&
    Number.isFinite(target.radius) &&
    Number.isFinite(target.height) &&
    target.radius > 0 &&
    target.height > 0
  );
}

function assertFinite(value: number, fieldName: string): void {
  if (!Number.isFinite(value)) {
    throw new RangeError(`Expected finite number for ${fieldName}`);
  }
}

function createHitResult(
  index: number,
  id: number,
  dist: number,
  ray: HitscanRay
): HitscanRayHit {
  return {
    index,
    id,
    dist,
    point: {
      x: ray.origin.x + ray.dir.x * dist,
      y: ray.origin.y + ray.dir.y * dist,
      z: ray.origin.z + ray.dir.z * dist,
    },
  };
}

export function raycastEnemyCylindersJs(
  ray: HitscanRay,
  targets: readonly HitscanCylinderTarget[],
  maxDist: number
): HitscanRayHit | null {
  if (!isValidRayAndMaxDist(ray, maxDist)) {
    return null;
  }

  const ox = ray.origin.x;
  const oy = ray.origin.y;
  const oz = ray.origin.z;
  const dx = ray.dir.x;
  const dy = ray.dir.y;
  const dz = ray.dir.z;
  const a = dx * dx + dz * dz;

  let bestT = maxDist;
  let bestIndex = -1;

  for (let i = 0; i < targets.length; i++) {
    const target = targets[i];
    if (!isValidTarget(target)) continue;

    const hitR = target.radius + HITSCAN_RADIUS_PADDING;
    const minY = target.y;
    const maxY = target.y + target.height;

    const rx = ox - target.x;
    const rz = oz - target.z;
    const b = 2 * (rx * dx + rz * dz);
    const c = rx * rx + rz * rz - hitR * hitR;

    let tCylMin = -Infinity;
    let tCylMax = Infinity;

    if (a > RAY_AXIS_EPSILON) {
      const disc = b * b - 4 * a * c;
      if (disc < 0) continue;
      const sqrtDisc = Math.sqrt(disc);
      const inv2a = 0.5 / a;
      tCylMin = (-b - sqrtDisc) * inv2a;
      tCylMax = (-b + sqrtDisc) * inv2a;
    } else if (c > 0) {
      continue;
    }

    let tYMin = -Infinity;
    let tYMax = Infinity;
    if (Math.abs(dy) > RAY_AXIS_EPSILON) {
      let ty1 = (minY - oy) / dy;
      let ty2 = (maxY - oy) / dy;
      if (ty1 > ty2) {
        const tmp = ty1;
        ty1 = ty2;
        ty2 = tmp;
      }
      tYMin = ty1;
      tYMax = ty2;
    } else if (oy < minY || oy > maxY) {
      continue;
    }

    const tEnter = Math.max(tCylMin, tYMin);
    const tExit = Math.min(tCylMax, tYMax);
    if (tEnter > tExit || tExit < 0) continue;

    const tHit = tEnter >= 0 ? tEnter : 0;
    if (tHit < bestT) {
      bestT = tHit;
      bestIndex = i;
    }
  }

  if (bestIndex < 0) {
    return null;
  }

  return createHitResult(bestIndex, targets[bestIndex].id, bestT, ray);
}

export function raycastEnemyCylinders(
  ray: HitscanRay,
  targets: readonly HitscanCylinderTarget[],
  maxDist: number
): HitscanRayHit | null {
  if (!isValidRayAndMaxDist(ray, maxDist)) {
    return null;
  }

  const cylBuf = getEnemyCylBuffer();
  if (!cylBuf) {
    return raycastEnemyCylindersJs(ray, targets, maxDist);
  }

  const capacity = Math.floor(cylBuf.length / ENEMY_CYL_STRIDE);
  const sourceIndices: number[] = [];
  let count = 0;

  for (let i = 0; i < targets.length; i++) {
    const target = targets[i];
    if (!isValidTarget(target)) continue;
    if (count >= capacity) {
      return raycastEnemyCylindersJs(ray, targets, maxDist);
    }

    const offset = count * ENEMY_CYL_STRIDE;
    cylBuf[offset] = target.x;
    cylBuf[offset + 1] = target.y;
    cylBuf[offset + 2] = target.z;
    cylBuf[offset + 3] = target.radius + HITSCAN_RADIUS_PADDING;
    cylBuf[offset + 4] = target.height;
    sourceIndices.push(i);
    count++;
  }

  if (count === 0) {
    return null;
  }

  const hit = raycastEnemiesWasm(
    ray.origin.x,
    ray.origin.y,
    ray.origin.z,
    ray.dir.x,
    ray.dir.y,
    ray.dir.z,
    maxDist,
    count
  );
  if (!hit || hit.index < 0 || hit.index >= sourceIndices.length) {
    return null;
  }

  const targetIndex = sourceIndices[hit.index];
  return createHitResult(targetIndex, targets[targetIndex].id, hit.dist, ray);
}

export function getEnemyClassMassScale(classId: EnemyClassId): number {
  switch (classId) {
    case 'heavy':
      return 0.42;
    case 'scout':
      return 1.15;
    case 'soldier':
      return 0.95;
    default:
      return 1.0;
  }
}

export function computeHitscanImpact(input: HitscanImpactInput): HitscanImpactResult {
  assertFinite(input.hp, 'hp');
  assertFinite(input.damage, 'damage');
  assertFinite(input.knockbackStrength, 'knockbackStrength');
  assertFinite(input.posY, 'posY');
  assertFinite(input.feetYaw, 'feetYaw');
  assertFinite(input.vel.x, 'vel.x');
  assertFinite(input.vel.y, 'vel.y');
  assertFinite(input.vel.z, 'vel.z');
  assertFinite(input.dir.x, 'dir.x');
  assertFinite(input.dir.y, 'dir.y');
  assertFinite(input.dir.z, 'dir.z');

  const massScale = getEnemyClassMassScale(input.classId);
  const cosY = Math.cos(input.feetYaw);
  const sinY = Math.sin(input.feetYaw);
  const localHitX = input.dir.x * cosY - input.dir.z * sinY;
  const localHitZ = input.dir.x * sinY + input.dir.z * cosY;
  const flinchStrength = Math.min(FLINCH_MAX, (FLINCH_BASE + input.damage / FLINCH_DAMAGE_DIVISOR) * massScale);

  const airMult = input.grounded ? 1.0 : HITSCAN_AIR_KNOCKBACK_MULT;
  const knockback = input.knockbackStrength * massScale * airMult;

  const nextVelX = input.vel.x + input.dir.x * knockback;
  let nextVelY = input.vel.y;
  const nextVelZ = input.vel.z + input.dir.z * knockback;

  if (!input.grounded && input.dir.y > HITSCAN_AIR_LIFT_DY_THRESHOLD) {
    nextVelY = Math.min(
      nextVelY + input.dir.y * knockback * HITSCAN_AIR_LIFT_SCALE,
      HITSCAN_AIR_LIFT_MAX_VEL_Y
    );
  }

  const remainingHp = input.hp - input.damage;
  const killed = remainingHp <= 0;
  const nextHp = killed ? 0 : remainingHp;
  const isLaunch =
    killed &&
    (!input.grounded ||
      input.posY > HITSCAN_LAUNCH_HEIGHT_THRESHOLD ||
      nextVelY > HITSCAN_LAUNCH_VEL_Y_THRESHOLD ||
      input.damage >= HITSCAN_LAUNCH_DAMAGE_THRESHOLD);

  return {
    nextHp,
    killed,
    isLaunch,
    knockback,
    nextVel: {
      x: nextVelX,
      y: nextVelY,
      z: nextVelZ,
    },
    localHitX,
    localHitZ,
    flinchStrength,
  };
}
