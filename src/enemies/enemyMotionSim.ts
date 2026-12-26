import { TF2 } from '../constants/tf2';
import {
  ENEMY_STEP_STRIDE,
  getEnemyStepBuffer,
  stepEnemiesBatchWasm,
} from '../engine/simWasm';
import type { MapCollider, RampCollider } from '../types';

export interface EnemyMotionBody {
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  radius: number;
  height: number;
  grounded: boolean;
}

export interface EnemyMotionStepResult {
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  grounded: boolean;
  hitWall: boolean;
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

function assertPositiveFinite(value: number, name: string): void {
  if (!Number.isFinite(value) || value <= 0) {
    throw new RangeError(`${name} must be a positive finite number`);
  }
}

function validateRampCollider(ramp: RampCollider): void {
  assertFinite(ramp.minX, 'ramp.minX');
  assertFinite(ramp.maxX, 'ramp.maxX');
  assertFinite(ramp.minZ, 'ramp.minZ');
  assertFinite(ramp.maxZ, 'ramp.maxZ');
  assertFinite(ramp.baseY, 'ramp.baseY');
  assertFinite(ramp.lowY, 'ramp.lowY');
  assertFinite(ramp.highY, 'ramp.highY');
}

function validateColliders(colliders: readonly MapCollider[]): void {
  for (let i = 0; i < colliders.length; i++) {
    const c = colliders[i];
    if (c.kind === 'box') {
      assertFinite(c.minX, 'collider.minX');
      assertFinite(c.maxX, 'collider.maxX');
      assertFinite(c.minY, 'collider.minY');
      assertFinite(c.maxY, 'collider.maxY');
      assertFinite(c.minZ, 'collider.minZ');
      assertFinite(c.maxZ, 'collider.maxZ');
    } else {
      validateRampCollider(c);
    }
  }
}

function validateBody(body: EnemyMotionBody): void {
  assertFinite(body.x, 'body.x');
  assertFinite(body.y, 'body.y');
  assertFinite(body.z, 'body.z');
  assertFinite(body.vx, 'body.vx');
  assertFinite(body.vy, 'body.vy');
  assertFinite(body.vz, 'body.vz');
  assertPositiveFinite(body.radius, 'body.radius');
  assertPositiveFinite(body.height, 'body.height');
}

function validateStepParams(
  dt: number,
  arenaHalfSize: number,
  stepHeight: number,
  gravity: number
): void {
  assertNonNegativeFinite(dt, 'dt');
  assertPositiveFinite(arenaHalfSize, 'arenaHalfSize');
  assertNonNegativeFinite(stepHeight, 'stepHeight');
  assertNonNegativeFinite(gravity, 'gravity');
}

function computeRampSurfaceY(ramp: RampCollider, x: number, z: number): number {
  let t = 0;
  if (ramp.uphillDir === '+x') {
    const span = Math.max(0.001, ramp.maxX - ramp.minX);
    t = (x - ramp.minX) / span;
  } else if (ramp.uphillDir === '-x') {
    const span = Math.max(0.001, ramp.maxX - ramp.minX);
    t = (ramp.maxX - x) / span;
  } else if (ramp.uphillDir === '+z') {
    const span = Math.max(0.001, ramp.maxZ - ramp.minZ);
    t = (z - ramp.minZ) / span;
  } else {
    const span = Math.max(0.001, ramp.maxZ - ramp.minZ);
    t = (ramp.maxZ - z) / span;
  }
  const clamped = t < 0 ? 0 : t > 1 ? 1 : t;
  return ramp.lowY + clamped * (ramp.highY - ramp.lowY);
}

export function getRampSurfaceY(ramp: RampCollider, x: number, z: number): number {
  validateRampCollider(ramp);
  assertFinite(x, 'x');
  assertFinite(z, 'z');
  return computeRampSurfaceY(ramp, x, z);
}

function stepEnemyMotionJsUnchecked(
  body: EnemyMotionBody,
  dt: number,
  colliders: readonly MapCollider[],
  arenaHalfSize: number,
  stepHeight: number,
  gravity: number
): EnemyMotionStepResult {
  const r = body.radius;
  const h = body.height;
  let px = body.x;
  const prevY = body.y;
  let pz = body.z;
  let vx = body.vx;
  let vy = body.vy;
  let vz = body.vz;
  const wasGrounded = body.grounded;
  let hitWall = false;

  vy -= gravity * dt;

  px += vx * dt;
  for (let i = 0; i < colliders.length; i++) {
    const c = colliders[i];
    if (c.kind === 'box') {
      if (prevY + h <= c.minY + 1 || c.maxY <= prevY + stepHeight) continue;
      if (pz + r <= c.minZ || pz - r >= c.maxZ) continue;
      if (px + r > c.minX && px - r < c.maxX) {
        if (vx > 0) {
          px = c.minX - r;
        } else if (vx < 0) {
          px = c.maxX + r;
        } else {
          const penLeft = px + r - c.minX;
          const penRight = c.maxX - (px - r);
          px = penLeft < penRight ? c.minX - r : c.maxX + r;
        }
        vx = 0;
        hitWall = true;
      }
    } else {
      if (pz + r <= c.minZ || pz - r >= c.maxZ) continue;
      if (px + r > c.minX && px - r < c.maxX) {
        const clampX = Math.max(c.minX, Math.min(c.maxX, px));
        const clampZ = Math.max(c.minZ, Math.min(c.maxZ, pz));
        const rampY = computeRampSurfaceY(c, clampX, clampZ);
        if (rampY > prevY + stepHeight + 4 && prevY < c.highY) {
          if (vx > 0) px = c.minX - r;
          else if (vx < 0) px = c.maxX + r;
          vx = 0;
          hitWall = true;
        }
      }
    }
  }

  pz += vz * dt;
  for (let i = 0; i < colliders.length; i++) {
    const c = colliders[i];
    if (c.kind === 'box') {
      if (prevY + h <= c.minY + 1 || c.maxY <= prevY + stepHeight) continue;
      if (px + r <= c.minX || px - r >= c.maxX) continue;
      if (pz + r > c.minZ && pz - r < c.maxZ) {
        if (vz > 0) {
          pz = c.minZ - r;
        } else if (vz < 0) {
          pz = c.maxZ + r;
        } else {
          const penBack = pz + r - c.minZ;
          const penFront = c.maxZ - (pz - r);
          pz = penBack < penFront ? c.minZ - r : c.maxZ + r;
        }
        vz = 0;
        hitWall = true;
      }
    } else {
      if (px + r <= c.minX || px - r >= c.maxX) continue;
      if (pz + r > c.minZ && pz - r < c.maxZ) {
        const clampX = Math.max(c.minX, Math.min(c.maxX, px));
        const clampZ = Math.max(c.minZ, Math.min(c.maxZ, pz));
        const rampY = computeRampSurfaceY(c, clampX, clampZ);
        if (rampY > prevY + stepHeight + 4 && prevY < c.highY) {
          if (vz > 0) pz = c.minZ - r;
          else if (vz < 0) pz = c.maxZ + r;
          vz = 0;
          hitWall = true;
        }
      }
    }
  }

  const maxCoord = arenaHalfSize - r - 8;
  if (px > maxCoord) {
    px = maxCoord;
    vx = 0;
    hitWall = true;
  } else if (px < -maxCoord) {
    px = -maxCoord;
    vx = 0;
    hitWall = true;
  }
  if (pz > maxCoord) {
    pz = maxCoord;
    vz = 0;
    hitWall = true;
  } else if (pz < -maxCoord) {
    pz = -maxCoord;
    vz = 0;
    hitWall = true;
  }

  let newY = prevY + vy * dt;
  let supportY = 0;
  let foundSupport = newY <= 0;

  for (let i = 0; i < colliders.length; i++) {
    const c = colliders[i];
    if (c.kind === 'box') {
      if (
        px + r <= c.minX + 1 ||
        px - r >= c.maxX - 1 ||
        pz + r <= c.minZ + 1 ||
        pz - r >= c.maxZ - 1
      ) {
        continue;
      }
      if (
        c.maxY <= prevY + stepHeight + 2 &&
        newY <= c.maxY + (wasGrounded && vy <= 0 ? 4 : 0)
      ) {
        if (c.maxY >= supportY) {
          supportY = c.maxY;
          foundSupport = true;
        }
      } else if (vy > 0 && prevY + h <= c.minY + 4 && newY + h > c.minY) {
        newY = c.minY - h;
        vy = 0;
      }
    } else {
      const rr = r * 0.75;
      if (
        px + rr <= c.minX ||
        px - rr >= c.maxX ||
        pz + rr <= c.minZ ||
        pz - rr >= c.maxZ
      ) {
        continue;
      }
      const sx = Math.max(c.minX, Math.min(c.maxX, px));
      const sz = Math.max(c.minZ, Math.min(c.maxZ, pz));
      const rampY = computeRampSurfaceY(c, sx, sz);
      const snapDown = wasGrounded && vy <= 0 ? 14 : 2;
      if (prevY >= rampY - stepHeight - 4 && newY <= rampY + snapDown) {
        if (rampY >= supportY) {
          supportY = rampY;
          foundSupport = true;
        }
      }
    }
  }

  let finalY: number;
  let grounded: boolean;
  if (foundSupport && vy <= 0) {
    finalY = supportY;
    vy = 0;
    grounded = true;
  } else if (newY <= 0) {
    finalY = 0;
    vy = 0;
    grounded = true;
  } else {
    finalY = newY;
    grounded = false;
  }

  return {
    x: px,
    y: finalY,
    z: pz,
    vx,
    vy,
    vz,
    grounded,
    hitWall,
  };
}

export function stepEnemyMotionJs(
  body: EnemyMotionBody,
  dt: number,
  colliders: readonly MapCollider[],
  arenaHalfSize: number = TF2.ARENA_HALF_SIZE,
  stepHeight: number = TF2.STEP_HEIGHT,
  gravity: number = TF2.GRAVITY
): EnemyMotionStepResult {
  validateBody(body);
  validateStepParams(dt, arenaHalfSize, stepHeight, gravity);
  validateColliders(colliders);

  return stepEnemyMotionJsUnchecked(
    body,
    dt,
    colliders,
    arenaHalfSize,
    stepHeight,
    gravity
  );
}

export function stepEnemyMotionBatch(
  bodies: readonly EnemyMotionBody[],
  dt: number,
  colliders: MapCollider[],
  arenaHalfSize: number = TF2.ARENA_HALF_SIZE,
  stepHeight: number = TF2.STEP_HEIGHT,
  gravity: number = TF2.GRAVITY
): EnemyMotionStepResult[] {
  validateStepParams(dt, arenaHalfSize, stepHeight, gravity);
  validateColliders(colliders);
  for (let i = 0; i < bodies.length; i++) {
    validateBody(bodies[i]);
  }

  if (bodies.length === 0) {
    return [];
  }

  const stepBuf = getEnemyStepBuffer();
  if (
    stepBuf !== null &&
    bodies.length * ENEMY_STEP_STRIDE <= stepBuf.length
  ) {
    for (let i = 0; i < bodies.length; i++) {
      const b = bodies[i];
      const o = i * ENEMY_STEP_STRIDE;
      stepBuf[o] = b.x;
      stepBuf[o + 1] = b.y;
      stepBuf[o + 2] = b.z;
      stepBuf[o + 3] = b.vx;
      stepBuf[o + 4] = b.vy;
      stepBuf[o + 5] = b.vz;
      stepBuf[o + 6] = b.radius;
      stepBuf[o + 7] = b.height;
      stepBuf[o + 8] = b.grounded ? 1 : 0;
      stepBuf[o + 9] = 0;
    }
    if (stepEnemiesBatchWasm(bodies.length, dt, arenaHalfSize, stepHeight, gravity)) {
      const results: EnemyMotionStepResult[] = new Array(bodies.length);
      for (let i = 0; i < bodies.length; i++) {
        const o = i * ENEMY_STEP_STRIDE;
        results[i] = {
          x: stepBuf[o],
          y: stepBuf[o + 1],
          z: stepBuf[o + 2],
          vx: stepBuf[o + 3],
          vy: stepBuf[o + 4],
          vz: stepBuf[o + 5],
          grounded: stepBuf[o + 8] > 0.5,
          hitWall: stepBuf[o + 9] > 0.5,
        };
      }
      return results;
    }
  }

  const results: EnemyMotionStepResult[] = new Array(bodies.length);
  for (let i = 0; i < bodies.length; i++) {
    results[i] = stepEnemyMotionJsUnchecked(
      bodies[i],
      dt,
      colliders,
      arenaHalfSize,
      stepHeight,
      gravity
    );
  }
  return results;
}
