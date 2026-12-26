import { TF2 } from '../constants/tf2';
import type { MapCollider } from '../types';

export const ENEMY_CROUCH_HEIGHT_REDUCTION = 18;
export const ENEMY_MIN_CROUCH_HEIGHT = 44;
export const PLAYER_PUSH_EPSILON = 0.25;
export const ENEMY_PUSH_EPSILON = 0.5;
export const HEAD_LAND_MARGIN = 16;
export const HEAD_LAND_SLIDE_SPEED = 130;
export const AERIAL_BOMB_COLLISION_DAMPING = 0.65;

const NORMAL_EPSILON = 1e-4;
const COLLIDER_VERTICAL_MARGIN = 0.5;

export type EnemyAerialMode = 'none' | 'rj_bomb' | 'sticky_jump' | 'scout_air';

export interface PlayerBodyState {
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  hullHeight: number;
}

export interface EnemyBodyCollider {
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  radius: number;
  height: number;
  yaw: number;
  grounded: boolean;
  crouchTucked: boolean;
  aerialMode: EnemyAerialMode;
  alive?: boolean;
}

export interface EnemyBodyCollisionResult {
  enemy: EnemyBodyCollider;
  player: PlayerBodyState;
  collided: boolean;
  headLanded: boolean;
}

function assertFinite(value: number, fieldName: string): void {
  if (!Number.isFinite(value)) {
    throw new RangeError(`Expected finite number for ${fieldName}`);
  }
}

function assertPositiveFinite(value: number, fieldName: string): void {
  if (!Number.isFinite(value) || value <= 0) {
    throw new RangeError(`Expected positive finite number for ${fieldName}`);
  }
}

function validatePlayerBodyState(player: PlayerBodyState): void {
  assertFinite(player.x, 'player.x');
  assertFinite(player.y, 'player.y');
  assertFinite(player.z, 'player.z');
  assertFinite(player.vx, 'player.vx');
  assertFinite(player.vy, 'player.vy');
  assertFinite(player.vz, 'player.vz');
  assertPositiveFinite(player.hullHeight, 'player.hullHeight');
}

function validateEnemyBodyCollider(enemy: EnemyBodyCollider, prefix: string): void {
  assertFinite(enemy.x, `${prefix}.x`);
  assertFinite(enemy.y, `${prefix}.y`);
  assertFinite(enemy.z, `${prefix}.z`);
  assertFinite(enemy.vx, `${prefix}.vx`);
  assertFinite(enemy.vy, `${prefix}.vy`);
  assertFinite(enemy.vz, `${prefix}.vz`);
  assertPositiveFinite(enemy.radius, `${prefix}.radius`);
  assertPositiveFinite(enemy.height, `${prefix}.height`);
  assertFinite(enemy.yaw, `${prefix}.yaw`);
}

function validateBoxColliders(colliders: readonly MapCollider[]): void {
  for (let i = 0; i < colliders.length; i++) {
    const c = colliders[i];
    if (c.kind === 'ramp') continue;
    assertFinite(c.minX, `colliders[${i}].minX`);
    assertFinite(c.maxX, `colliders[${i}].maxX`);
    assertFinite(c.minY, `colliders[${i}].minY`);
    assertFinite(c.maxY, `colliders[${i}].maxY`);
    assertFinite(c.minZ, `colliders[${i}].minZ`);
    assertFinite(c.maxZ, `colliders[${i}].maxZ`);
  }
}

function clonePlayerBodyState(player: PlayerBodyState): PlayerBodyState {
  return {
    x: player.x,
    y: player.y,
    z: player.z,
    vx: player.vx,
    vy: player.vy,
    vz: player.vz,
    hullHeight: player.hullHeight,
  };
}

function cloneEnemyBodyCollider(enemy: EnemyBodyCollider): EnemyBodyCollider {
  return {
    x: enemy.x,
    y: enemy.y,
    z: enemy.z,
    vx: enemy.vx,
    vy: enemy.vy,
    vz: enemy.vz,
    radius: enemy.radius,
    height: enemy.height,
    yaw: enemy.yaw,
    grounded: enemy.grounded,
    crouchTucked: enemy.crouchTucked,
    aerialMode: enemy.aerialMode,
    ...(enemy.alive !== undefined ? { alive: enemy.alive } : {}),
  };
}

function isHorizontalHullBlockedUnchecked(
  x: number,
  y: number,
  z: number,
  radius: number,
  height: number,
  colliders: readonly MapCollider[]
): boolean {
  const minY = y + TF2.STEP_HEIGHT * 0.5;
  const maxY = y + height;
  for (let i = 0; i < colliders.length; i++) {
    const c = colliders[i];
    if (c.kind === 'ramp') continue;
    if (maxY <= c.minY + COLLIDER_VERTICAL_MARGIN || minY >= c.maxY - COLLIDER_VERTICAL_MARGIN) {
      continue;
    }
    if (
      x + radius > c.minX &&
      x - radius < c.maxX &&
      z + radius > c.minZ &&
      z - radius < c.maxZ
    ) {
      return true;
    }
  }
  return false;
}

export function getEffectiveEnemyHullHeight(height: number, crouchTucked: boolean): number {
  assertPositiveFinite(height, 'height');
  return crouchTucked
    ? Math.max(ENEMY_MIN_CROUCH_HEIGHT, height - ENEMY_CROUCH_HEIGHT_REDUCTION)
    : height;
}

export function isHorizontalHullBlocked(
  x: number,
  y: number,
  z: number,
  radius: number,
  height: number,
  colliders: readonly MapCollider[]
): boolean {
  assertFinite(x, 'x');
  assertFinite(y, 'y');
  assertFinite(z, 'z');
  assertPositiveFinite(radius, 'radius');
  assertPositiveFinite(height, 'height');
  validateBoxColliders(colliders);
  return isHorizontalHullBlockedUnchecked(x, y, z, radius, height, colliders);
}

export function resolvePlayerAgainstEnemies(
  player: PlayerBodyState,
  enemies: readonly EnemyBodyCollider[],
  colliders: readonly MapCollider[]
): PlayerBodyState {
  validatePlayerBodyState(player);
  validateBoxColliders(colliders);
  for (let i = 0; i < enemies.length; i++) {
    validateEnemyBodyCollider(enemies[i], `enemies[${i}]`);
  }

  const nextPlayer = clonePlayerBodyState(player);
  const arenaLimit = TF2.ARENA_HALF_SIZE - TF2.PLAYER_HALF_WIDTH;

  for (let i = 0; i < enemies.length; i++) {
    const enemy = enemies[i];
    if (enemy.alive === false) continue;

    const enemyHeight = getEffectiveEnemyHullHeight(enemy.height, enemy.crouchTucked);
    if (
      enemy.y >= nextPlayer.y + nextPlayer.hullHeight ||
      enemy.y + enemyHeight <= nextPlayer.y
    ) {
      continue;
    }

    const dx = nextPlayer.x - enemy.x;
    const dz = nextPlayer.z - enemy.z;
    const minDist = TF2.PLAYER_HALF_WIDTH + enemy.radius;
    const distSq = dx * dx + dz * dz;
    if (distSq >= minDist * minDist) continue;

    let nx: number;
    let nz: number;
    const dist = Math.sqrt(distSq);
    if (dist > NORMAL_EPSILON) {
      nx = dx / dist;
      nz = dz / dist;
    } else {
      const vLen = Math.hypot(nextPlayer.vx, nextPlayer.vz);
      if (vLen > NORMAL_EPSILON) {
        nx = -nextPlayer.vx / vLen;
        nz = -nextPlayer.vz / vLen;
      } else {
        nx = 1;
        nz = 0;
      }
    }

    const pen = minDist - dist;
    const nextX = Math.max(
      -arenaLimit,
      Math.min(arenaLimit, nextPlayer.x + nx * (pen + PLAYER_PUSH_EPSILON))
    );
    const nextZ = Math.max(
      -arenaLimit,
      Math.min(arenaLimit, nextPlayer.z + nz * (pen + PLAYER_PUSH_EPSILON))
    );
    if (
      !isHorizontalHullBlockedUnchecked(
        nextX,
        nextPlayer.y,
        nextZ,
        TF2.PLAYER_HALF_WIDTH,
        nextPlayer.hullHeight,
        colliders
      )
    ) {
      nextPlayer.x = nextX;
      nextPlayer.z = nextZ;
    }

    const vn = nextPlayer.vx * nx + nextPlayer.vz * nz;
    if (vn < 0) {
      nextPlayer.vx -= vn * nx;
      nextPlayer.vz -= vn * nz;
    }
  }

  return nextPlayer;
}

export function resolveEnemyAgainstPlayer(
  enemy: EnemyBodyCollider,
  player: PlayerBodyState,
  colliders: readonly MapCollider[]
): EnemyBodyCollisionResult {
  validateEnemyBodyCollider(enemy, 'enemy');
  validatePlayerBodyState(player);
  validateBoxColliders(colliders);

  const nextEnemy = cloneEnemyBodyCollider(enemy);
  const nextPlayer = clonePlayerBodyState(player);

  if (nextEnemy.alive === false) {
    return {
      enemy: nextEnemy,
      player: nextPlayer,
      collided: false,
      headLanded: false,
    };
  }

  const enemyHeight = getEffectiveEnemyHullHeight(nextEnemy.height, nextEnemy.crouchTucked);
  const playerTop = nextPlayer.y + nextPlayer.hullHeight;
  if (nextEnemy.y >= playerTop || nextEnemy.y + enemyHeight <= nextPlayer.y) {
    return {
      enemy: nextEnemy,
      player: nextPlayer,
      collided: false,
      headLanded: false,
    };
  }

  const dx = nextEnemy.x - nextPlayer.x;
  const dz = nextEnemy.z - nextPlayer.z;
  const minDist = TF2.PLAYER_HALF_WIDTH + nextEnemy.radius;
  const distSq = dx * dx + dz * dz;
  if (distSq >= minDist * minDist) {
    return {
      enemy: nextEnemy,
      player: nextPlayer,
      collided: false,
      headLanded: false,
    };
  }

  let nx: number;
  let nz: number;
  const dist = Math.sqrt(distSq);
  if (dist > NORMAL_EPSILON) {
    nx = dx / dist;
    nz = dz / dist;
  } else {
    const vLen = Math.hypot(nextEnemy.vx, nextEnemy.vz);
    if (vLen > NORMAL_EPSILON) {
      nx = -nextEnemy.vx / vLen;
      nz = -nextEnemy.vz / vLen;
    } else {
      nx = Math.sin(nextEnemy.yaw);
      nz = Math.cos(nextEnemy.yaw);
    }
  }

  if (nextEnemy.y >= playerTop - HEAD_LAND_MARGIN && nextEnemy.vy <= 0) {
    nextEnemy.y = playerTop;
    nextEnemy.vy = Math.max(0, nextEnemy.vy);
    nextEnemy.vx += nx * HEAD_LAND_SLIDE_SPEED;
    nextEnemy.vz += nz * HEAD_LAND_SLIDE_SPEED;
    return {
      enemy: nextEnemy,
      player: nextPlayer,
      collided: true,
      headLanded: true,
    };
  }

  const pen = minDist - dist;
  const arenaLimit = TF2.ARENA_HALF_SIZE - nextEnemy.radius;
  const targetX = Math.max(
    -arenaLimit,
    Math.min(arenaLimit, nextEnemy.x + nx * (pen + ENEMY_PUSH_EPSILON))
  );
  const targetZ = Math.max(
    -arenaLimit,
    Math.min(arenaLimit, nextEnemy.z + nz * (pen + ENEMY_PUSH_EPSILON))
  );

  if (
    !isHorizontalHullBlockedUnchecked(
      targetX,
      nextEnemy.y,
      targetZ,
      nextEnemy.radius,
      enemyHeight,
      colliders
    )
  ) {
    nextEnemy.x = targetX;
    nextEnemy.z = targetZ;
  } else {
    const playerLimit = TF2.ARENA_HALF_SIZE - TF2.PLAYER_HALF_WIDTH;
    const altPlayerX = Math.max(
      -playerLimit,
      Math.min(playerLimit, nextPlayer.x - nx * (pen + ENEMY_PUSH_EPSILON))
    );
    const altPlayerZ = Math.max(
      -playerLimit,
      Math.min(playerLimit, nextPlayer.z - nz * (pen + ENEMY_PUSH_EPSILON))
    );
    if (
      !isHorizontalHullBlockedUnchecked(
        altPlayerX,
        nextPlayer.y,
        altPlayerZ,
        TF2.PLAYER_HALF_WIDTH,
        nextPlayer.hullHeight,
        colliders
      )
    ) {
      nextPlayer.x = altPlayerX;
      nextPlayer.z = altPlayerZ;
    }
  }

  const relVx = nextEnemy.vx - nextPlayer.vx;
  const relVz = nextEnemy.vz - nextPlayer.vz;
  const vn = relVx * nx + relVz * nz;
  if (vn < 0) {
    nextEnemy.vx -= vn * nx;
    nextEnemy.vz -= vn * nz;
    if (
      !nextEnemy.grounded &&
      (nextEnemy.aerialMode === 'rj_bomb' || nextEnemy.aerialMode === 'sticky_jump')
    ) {
      nextEnemy.vx *= AERIAL_BOMB_COLLISION_DAMPING;
      nextEnemy.vz *= AERIAL_BOMB_COLLISION_DAMPING;
    }
  }

  return {
    enemy: nextEnemy,
    player: nextPlayer,
    collided: true,
    headLanded: false,
  };
}
