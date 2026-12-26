import type { MapCollider } from '../types';
import { raycastWorldSim, type SimRayHit } from '../engine/simWasm';

export const PLAYER_PROJECTILE_HULL_RADIUS = 22;
export const PLAYER_PROJECTILE_HULL_HEIGHT = 78;
export const PLAYER_CENTER_Y_OFFSET = 40;
export const PIPE_BOUNCE_OFFSET = 4.5;
export const PIPE_BOUNCE_RESTITUTION_FACTOR = 1.55;
export const PIPE_BOUNCE_SPEED_DAMPING = 0.76;
export const STICKY_SURFACE_OFFSET = 4.2;
export const STICKY_PROXIMITY_SQ_SCALE = 0.85;

export interface SimVec3 {
  x: number;
  y: number;
  z: number;
}

export type ProjectileKind =
  | 'rocket'
  | 'pipe'
  | 'sticky'
  | 'flame'
  | 'pellet'
  | 'bullet'
  | 'pistol'
  | 'syringe';

export interface SimProjectile {
  kind: ProjectileKind;
  pos: SimVec3;
  vel: SimVec3;
  age: number;
  maxAge: number;
  gravity: number;
  splashRadius: number;
  directDamage: number;
  splashDamage: number;
  bouncesLeft: number;
  stuck: boolean;
  armTime: number;
  attackerName: string;
  radius: number;
}

export interface ProjectileDamageEvent {
  amount: number;
  sourcePos: SimVec3;
  attackerName: string;
  direct: boolean;
  kind: ProjectileKind;
}

export interface ProjectileExplosionEvent {
  pos: SimVec3;
  radius: number;
  distToPlayer: number;
  attackerName: string;
  kind: ProjectileKind;
}

export interface ProjectileStepOutput {
  surviving: SimProjectile[];
  damageEvents: ProjectileDamageEvent[];
  explosionEvents: ProjectileExplosionEvent[];
}

export interface ProjectileSnapshot {
  kind: ProjectileKind;
  pos: SimVec3;
  vel: SimVec3;
  age: number;
  maxAge: number;
  gravity: number;
  splashRadius: number;
  directDamage: number;
  splashDamage: number;
  bouncesLeft: number;
  stuck: boolean;
  armTime: number;
  attackerName: string;
  radius: number;
}

const VALID_PROJECTILE_KINDS: ReadonlySet<string> = new Set<ProjectileKind>([
  'rocket',
  'pipe',
  'sticky',
  'flame',
  'pellet',
  'bullet',
  'pistol',
  'syringe',
]);

function isFiniteVec3(v: unknown): v is SimVec3 {
  if (typeof v !== 'object' || v === null) return false;
  const candidate = v as Record<string, unknown>;
  return (
    typeof candidate.x === 'number' &&
    typeof candidate.y === 'number' &&
    typeof candidate.z === 'number' &&
    Number.isFinite(candidate.x) &&
    Number.isFinite(candidate.y) &&
    Number.isFinite(candidate.z)
  );
}

function isProjectileKind(kind: unknown): kind is ProjectileKind {
  return typeof kind === 'string' && VALID_PROJECTILE_KINDS.has(kind);
}

function cloneAndValidateProjectile(raw: SimProjectile | ProjectileSnapshot, index: number): SimProjectile {
  if (typeof raw !== 'object' || raw === null) {
    throw new RangeError(`Projectile at index ${index} must be an object`);
  }
  if (!isProjectileKind(raw.kind)) {
    throw new RangeError(`Invalid projectile kind at index ${index}: ${String(raw.kind)}`);
  }
  if (!isFiniteVec3(raw.pos)) {
    throw new RangeError(`Invalid projectile pos at index ${index}`);
  }
  if (!isFiniteVec3(raw.vel)) {
    throw new RangeError(`Invalid projectile vel at index ${index}`);
  }
  if (typeof raw.age !== 'number' || !Number.isFinite(raw.age) || raw.age < 0) {
    throw new RangeError(`Invalid projectile age at index ${index}: ${String(raw.age)}`);
  }
  if (typeof raw.maxAge !== 'number' || !Number.isFinite(raw.maxAge) || raw.maxAge <= 0) {
    throw new RangeError(`Invalid projectile maxAge at index ${index}: ${String(raw.maxAge)}`);
  }
  if (typeof raw.gravity !== 'number' || !Number.isFinite(raw.gravity)) {
    throw new RangeError(`Invalid projectile gravity at index ${index}: ${String(raw.gravity)}`);
  }
  if (
    typeof raw.splashRadius !== 'number' ||
    !Number.isFinite(raw.splashRadius) ||
    raw.splashRadius < 0
  ) {
    throw new RangeError(
      `Invalid projectile splashRadius at index ${index}: ${String(raw.splashRadius)}`
    );
  }
  if (
    typeof raw.directDamage !== 'number' ||
    !Number.isFinite(raw.directDamage) ||
    raw.directDamage < 0
  ) {
    throw new RangeError(
      `Invalid projectile directDamage at index ${index}: ${String(raw.directDamage)}`
    );
  }
  if (
    typeof raw.splashDamage !== 'number' ||
    !Number.isFinite(raw.splashDamage) ||
    raw.splashDamage < 0
  ) {
    throw new RangeError(
      `Invalid projectile splashDamage at index ${index}: ${String(raw.splashDamage)}`
    );
  }
  if (
    typeof raw.bouncesLeft !== 'number' ||
    !Number.isFinite(raw.bouncesLeft) ||
    !Number.isInteger(raw.bouncesLeft) ||
    raw.bouncesLeft < 0
  ) {
    throw new RangeError(
      `Invalid projectile bouncesLeft at index ${index}: ${String(raw.bouncesLeft)}`
    );
  }
  if (typeof raw.stuck !== 'boolean') {
    throw new RangeError(`Invalid projectile stuck flag at index ${index}`);
  }
  if (typeof raw.armTime !== 'number' || !Number.isFinite(raw.armTime) || raw.armTime < 0) {
    throw new RangeError(`Invalid projectile armTime at index ${index}: ${String(raw.armTime)}`);
  }
  if (typeof raw.attackerName !== 'string') {
    throw new RangeError(`Invalid projectile attackerName at index ${index}`);
  }
  if (typeof raw.radius !== 'number' || !Number.isFinite(raw.radius) || raw.radius < 0) {
    throw new RangeError(`Invalid projectile radius at index ${index}: ${String(raw.radius)}`);
  }

  return {
    kind: raw.kind,
    pos: { x: raw.pos.x, y: raw.pos.y, z: raw.pos.z },
    vel: { x: raw.vel.x, y: raw.vel.y, z: raw.vel.z },
    age: raw.age,
    maxAge: raw.maxAge,
    gravity: raw.gravity,
    splashRadius: raw.splashRadius,
    directDamage: raw.directDamage,
    splashDamage: raw.splashDamage,
    bouncesLeft: raw.bouncesLeft,
    stuck: raw.stuck,
    armTime: raw.armTime,
    attackerName: raw.attackerName,
    radius: raw.radius,
  };
}

export function raycastPlayerCylinder(
  origin: SimVec3,
  dir: SimVec3,
  maxDist: number,
  playerFeetPos: SimVec3,
  radius: number,
  height: number
): number | null {
  if (
    !isFiniteVec3(origin) ||
    !isFiniteVec3(dir) ||
    !isFiniteVec3(playerFeetPos) ||
    typeof maxDist !== 'number' ||
    !Number.isFinite(maxDist) ||
    maxDist < 0 ||
    typeof radius !== 'number' ||
    !Number.isFinite(radius) ||
    radius < 0 ||
    typeof height !== 'number' ||
    !Number.isFinite(height) ||
    height < 0
  ) {
    return null;
  }

  const rx = origin.x - playerFeetPos.x;
  const rz = origin.z - playerFeetPos.z;
  const a = dir.x * dir.x + dir.z * dir.z;
  const b = 2 * (rx * dir.x + rz * dir.z);
  const c = rx * rx + rz * rz - radius * radius;

  let tCylMin = -Infinity;
  let tCylMax = Infinity;
  if (a > 1e-8) {
    const disc = b * b - 4 * a * c;
    if (disc < 0) return null;
    const s = Math.sqrt(disc);
    tCylMin = (-b - s) / (2 * a);
    tCylMax = (-b + s) / (2 * a);
  } else if (c > 0) {
    return null;
  }

  let tYMin = -Infinity;
  let tYMax = Infinity;
  const minY = playerFeetPos.y;
  const maxY = playerFeetPos.y + height;
  if (Math.abs(dir.y) > 1e-8) {
    let t1 = (minY - origin.y) / dir.y;
    let t2 = (maxY - origin.y) / dir.y;
    if (t1 > t2) {
      const tmp = t1;
      t1 = t2;
      t2 = tmp;
    }
    tYMin = t1;
    tYMax = t2;
  } else if (origin.y < minY || origin.y > maxY) {
    return null;
  }

  const tEnter = Math.max(tCylMin, tYMin);
  const tExit = Math.min(tCylMax, tYMax);
  if (tEnter > tExit || tExit < 0 || tEnter > maxDist) return null;
  return tEnter >= 0 ? tEnter : 0;
}

export function computeSplashDamage(
  splashDamage: number,
  distToPlayer: number,
  splashRadius: number
): number {
  if (
    !Number.isFinite(splashDamage) ||
    !Number.isFinite(distToPlayer) ||
    !Number.isFinite(splashRadius) ||
    splashDamage <= 0 ||
    splashRadius <= 0 ||
    distToPlayer < 0 ||
    distToPlayer >= splashRadius
  ) {
    return 0;
  }
  const falloff = 1 - distToPlayer / splashRadius;
  const dmg = Math.round(splashDamage * (0.45 + 0.55 * falloff));
  return dmg > 0 ? dmg : 0;
}

function detonateProjectile(
  p: SimProjectile,
  pos: SimVec3,
  playerFeetPos: SimVec3,
  playerCenterY: number,
  isDirectHit: boolean,
  damageEvents: ProjectileDamageEvent[],
  explosionEvents: ProjectileExplosionEvent[]
): void {
  const dx = playerFeetPos.x - pos.x;
  const dy = playerCenterY - pos.y;
  const dz = playerFeetPos.z - pos.z;
  const distToPlayer = Math.sqrt(dx * dx + dy * dy + dz * dz);

  explosionEvents.push({
    pos: { x: pos.x, y: pos.y, z: pos.z },
    radius: p.splashRadius,
    distToPlayer,
    attackerName: p.attackerName,
    kind: p.kind,
  });

  if (isDirectHit) {
    damageEvents.push({
      amount: p.directDamage,
      sourcePos: { x: pos.x, y: pos.y, z: pos.z },
      attackerName: p.attackerName,
      direct: true,
      kind: p.kind,
    });
  } else {
    const dmg = computeSplashDamage(p.splashDamage, distToPlayer, p.splashRadius);
    if (dmg > 0) {
      damageEvents.push({
        amount: dmg,
        sourcePos: { x: pos.x, y: pos.y, z: pos.z },
        attackerName: p.attackerName,
        direct: false,
        kind: p.kind,
      });
    }
  }
}

export function stepProjectilesSim(
  projectiles: readonly SimProjectile[],
  dt: number,
  playerFeetPos: SimVec3,
  colliders: MapCollider[]
): ProjectileStepOutput {
  if (!Array.isArray(projectiles)) {
    throw new RangeError('projectiles must be an array');
  }
  if (typeof dt !== 'number' || !Number.isFinite(dt) || dt < 0) {
    throw new RangeError(`Invalid projectile simulation dt: ${String(dt)}`);
  }
  if (!isFiniteVec3(playerFeetPos)) {
    throw new RangeError('Invalid playerFeetPos');
  }

  const playerCenterY = playerFeetPos.y + PLAYER_CENTER_Y_OFFSET;
  const surviving: SimProjectile[] = [];
  const damageEvents: ProjectileDamageEvent[] = [];
  const explosionEvents: ProjectileExplosionEvent[] = [];
  const worldHitScratch: SimRayHit = { dist: 0, nx: 0, ny: 0, nz: 0 };

  for (let i = 0; i < projectiles.length; i++) {
    const p = cloneAndValidateProjectile(projectiles[i], i);
    p.age += dt;

    if (p.age >= p.maxAge) {
      if (p.kind === 'pipe' || p.kind === 'sticky') {
        detonateProjectile(
          p,
          p.pos,
          playerFeetPos,
          playerCenterY,
          false,
          damageEvents,
          explosionEvents
        );
      }
      continue;
    }

    if (p.kind === 'sticky' && p.stuck) {
      if (p.age >= p.armTime) {
        const dx = playerFeetPos.x - p.pos.x;
        const dy = playerCenterY - p.pos.y;
        const dz = playerFeetPos.z - p.pos.z;
        if (
          dx * dx + dy * dy + dz * dz <=
          p.splashRadius * p.splashRadius * STICKY_PROXIMITY_SQ_SCALE
        ) {
          detonateProjectile(
            p,
            p.pos,
            playerFeetPos,
            playerCenterY,
            false,
            damageEvents,
            explosionEvents
          );
          continue;
        }
      }
      surviving.push(p);
      continue;
    }

    if (p.gravity !== 0) {
      p.vel.y -= p.gravity * dt;
    }

    const speed = Math.sqrt(p.vel.x * p.vel.x + p.vel.y * p.vel.y + p.vel.z * p.vel.z);
    const stepDist = speed * dt;
    if (stepDist < 1e-4) {
      surviving.push(p);
      continue;
    }

    const invSpeed = 1 / speed;
    const dirX = p.vel.x * invSpeed;
    const dirY = p.vel.y * invSpeed;
    const dirZ = p.vel.z * invSpeed;
    const dir: SimVec3 = { x: dirX, y: dirY, z: dirZ };

    const hitPlayerT = raycastPlayerCylinder(
      p.pos,
      dir,
      stepDist,
      playerFeetPos,
      PLAYER_PROJECTILE_HULL_RADIUS + p.radius,
      PLAYER_PROJECTILE_HULL_HEIGHT
    );

    const hasWorldHit = raycastWorldSim(
      p.pos.x,
      p.pos.y,
      p.pos.z,
      dirX,
      dirY,
      dirZ,
      stepDist + p.radius * 0.5,
      colliders,
      true,
      worldHitScratch
    );

    if (hitPlayerT !== null && (!hasWorldHit || hitPlayerT <= worldHitScratch.dist)) {
      const hitPos: SimVec3 = {
        x: p.pos.x + dirX * hitPlayerT,
        y: p.pos.y + dirY * hitPlayerT,
        z: p.pos.z + dirZ * hitPlayerT,
      };
      if (p.splashRadius > 0) {
        detonateProjectile(
          p,
          hitPos,
          playerFeetPos,
          playerCenterY,
          true,
          damageEvents,
          explosionEvents
        );
      } else {
        damageEvents.push({
          amount: p.directDamage,
          sourcePos: hitPos,
          attackerName: p.attackerName,
          direct: true,
          kind: p.kind,
        });
      }
      continue;
    }

    if (hasWorldHit) {
      const hitX = p.pos.x + dirX * worldHitScratch.dist;
      const hitY = p.pos.y + dirY * worldHitScratch.dist;
      const hitZ = p.pos.z + dirZ * worldHitScratch.dist;
      const nx = worldHitScratch.nx;
      const ny = worldHitScratch.ny;
      const nz = worldHitScratch.nz;

      if (p.kind === 'sticky') {
        p.stuck = true;
        p.pos.x = hitX + nx * STICKY_SURFACE_OFFSET;
        p.pos.y = hitY + ny * STICKY_SURFACE_OFFSET;
        p.pos.z = hitZ + nz * STICKY_SURFACE_OFFSET;
        p.vel.x = 0;
        p.vel.y = 0;
        p.vel.z = 0;
        surviving.push(p);
        continue;
      }

      if (p.kind === 'pipe' && p.bouncesLeft > 0) {
        p.bouncesLeft -= 1;
        p.pos.x = hitX + nx * PIPE_BOUNCE_OFFSET;
        p.pos.y = hitY + ny * PIPE_BOUNCE_OFFSET;
        p.pos.z = hitZ + nz * PIPE_BOUNCE_OFFSET;
        const vn = p.vel.x * nx + p.vel.y * ny + p.vel.z * nz;
        const impulse = -PIPE_BOUNCE_RESTITUTION_FACTOR * vn;
        p.vel.x = (p.vel.x + nx * impulse) * PIPE_BOUNCE_SPEED_DAMPING;
        p.vel.y = (p.vel.y + ny * impulse) * PIPE_BOUNCE_SPEED_DAMPING;
        p.vel.z = (p.vel.z + nz * impulse) * PIPE_BOUNCE_SPEED_DAMPING;
        surviving.push(p);
        continue;
      }

      if (p.splashRadius > 0) {
        detonateProjectile(
          p,
          { x: hitX, y: hitY, z: hitZ },
          playerFeetPos,
          playerCenterY,
          false,
          damageEvents,
          explosionEvents
        );
      }
      continue;
    }

    p.pos.x += p.vel.x * dt;
    p.pos.y += p.vel.y * dt;
    p.pos.z += p.vel.z * dt;
    surviving.push(p);
  }

  return { surviving, damageEvents, explosionEvents };
}

export function captureProjectileSnapshot(
  projectiles: readonly SimProjectile[]
): ProjectileSnapshot[] {
  if (!Array.isArray(projectiles)) {
    throw new RangeError('projectiles must be an array');
  }
  const snapshot: ProjectileSnapshot[] = new Array(projectiles.length);
  for (let i = 0; i < projectiles.length; i++) {
    snapshot[i] = cloneAndValidateProjectile(projectiles[i], i);
  }
  return snapshot;
}

export function restoreProjectileSnapshot(
  snapshot: readonly ProjectileSnapshot[]
): SimProjectile[] {
  if (!Array.isArray(snapshot)) {
    throw new RangeError('snapshot must be an array');
  }
  const restored: SimProjectile[] = new Array(snapshot.length);
  for (let i = 0; i < snapshot.length; i++) {
    restored[i] = cloneAndValidateProjectile(snapshot[i], i);
  }
  return restored;
}
