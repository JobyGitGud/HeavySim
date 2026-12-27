import { TF2 } from '../constants/tf2';
import { raycastWorldSim, type SimRayHit } from '../engine/simWasm';
import type { AABBCollider, MapCollider, RampCollider, SpawnPoint } from '../types';

export const WASM_MAX_BOXES = 256;
export const WASM_MAX_RAMPS = 64;
export const MAX_WALKABLE_RAMP_SLOPE = 1.0;
export const LARGEST_ENEMY_RADIUS = 24;
export const LARGEST_ENEMY_HEIGHT = 83;
export const DEFAULT_HULL_EPSILON = 0.05;
export const DEFAULT_MAX_MEDKIT_ELEVATION = 160;

export type ColliderAuditIssueCode =
  | 'non-finite'
  | 'degenerate-bounds'
  | 'invalid-ramp-elevation'
  | 'invalid-ramp-direction'
  | 'steep-ramp'
  | 'box-budget-exceeded'
  | 'ramp-budget-exceeded';

export interface ColliderAuditIssue {
  colliderIndex: number;
  kind: 'box' | 'ramp' | 'budget';
  code: ColliderAuditIssueCode;
  message: string;
  tag?: string;
}

export interface ColliderAuditReport {
  ok: boolean;
  totalColliders: number;
  boxCount: number;
  rampCount: number;
  boxBudgetOk: boolean;
  rampBudgetOk: boolean;
  maxRampSlope: number;
  rampsWalkable: boolean;
  issues: ColliderAuditIssue[];
}

export interface HullClearanceResult {
  clear: boolean;
  blockingBoxIndex: number;
}

export interface MedkitLocation {
  id?: string;
  x: number;
  y: number;
  z: number;
}

export type SpawnMedkitIssueCode =
  | 'non-finite'
  | 'hull-blocked'
  | 'below-floor'
  | 'missing-support'
  | 'duplicate-position'
  | 'out-of-bounds'
  | 'unreachable-elevation';

export interface SpawnMedkitIssue {
  subject: 'playerSpawn' | 'enemySpawn' | 'medkit';
  index: number;
  id?: string;
  code: SpawnMedkitIssueCode;
  message: string;
  blockingBoxIndex?: number;
}

export interface ArenaSpawnsAndMedkitsReport {
  ok: boolean;
  playerSpawnOk: boolean;
  enemySpawnCount: number;
  enemySpawnsOk: boolean;
  medkitCount: number;
  medkitsOk: boolean;
  issues: SpawnMedkitIssue[];
}

export interface Vec3Point {
  x: number;
  y: number;
  z: number;
}

export interface SightlineSegment {
  id?: string;
  from: Vec3Point;
  to: Vec3Point;
}

export interface SightlineAuditEntry {
  id?: string;
  length: number;
  hit: boolean;
  clear: boolean;
  dist: number;
  nx: number;
  ny: number;
  nz: number;
}

function areAllFinite(values: readonly number[]): boolean {
  for (let i = 0; i < values.length; i++) {
    if (!Number.isFinite(values[i])) return false;
  }
  return true;
}

function isValidUphillDir(dir: RampCollider['uphillDir']): boolean {
  return dir === '+x' || dir === '-x' || dir === '+z' || dir === '-z';
}

function auditBoxCollider(
  box: AABBCollider,
  colliderIndex: number,
  issues: ColliderAuditIssue[]
): void {
  if (!areAllFinite([box.minX, box.maxX, box.minY, box.maxY, box.minZ, box.maxZ])) {
    issues.push({
      colliderIndex,
      kind: 'box',
      code: 'non-finite',
      message: `Box collider #${colliderIndex} has non-finite bounds`,
      tag: box.tag,
    });
    return;
  }

  if (!(box.minX < box.maxX && box.minY < box.maxY && box.minZ < box.maxZ)) {
    issues.push({
      colliderIndex,
      kind: 'box',
      code: 'degenerate-bounds',
      message: `Box collider #${colliderIndex} has inverted or zero-thickness bounds`,
      tag: box.tag,
    });
  }
}

function auditRampCollider(
  ramp: RampCollider,
  colliderIndex: number,
  issues: ColliderAuditIssue[]
): number | null {
  if (
    !areAllFinite([
      ramp.minX,
      ramp.maxX,
      ramp.minZ,
      ramp.maxZ,
      ramp.baseY,
      ramp.lowY,
      ramp.highY,
    ])
  ) {
    issues.push({
      colliderIndex,
      kind: 'ramp',
      code: 'non-finite',
      message: `Ramp collider #${colliderIndex} has non-finite coordinates`,
      tag: ramp.tag,
    });
    return null;
  }

  if (!isValidUphillDir(ramp.uphillDir)) {
    issues.push({
      colliderIndex,
      kind: 'ramp',
      code: 'invalid-ramp-direction',
      message: `Ramp collider #${colliderIndex} has invalid uphillDir`,
      tag: ramp.tag,
    });
    return null;
  }

  if (!(ramp.minX < ramp.maxX && ramp.minZ < ramp.maxZ)) {
    issues.push({
      colliderIndex,
      kind: 'ramp',
      code: 'degenerate-bounds',
      message: `Ramp collider #${colliderIndex} has inverted or zero-width XZ bounds`,
      tag: ramp.tag,
    });
    return null;
  }

  if (!(ramp.lowY <= ramp.highY && ramp.baseY <= ramp.lowY)) {
    issues.push({
      colliderIndex,
      kind: 'ramp',
      code: 'invalid-ramp-elevation',
      message: `Ramp collider #${colliderIndex} violates baseY <= lowY <= highY`,
      tag: ramp.tag,
    });
    return null;
  }

  const run =
    ramp.uphillDir === '+x' || ramp.uphillDir === '-x'
      ? ramp.maxX - ramp.minX
      : ramp.maxZ - ramp.minZ;
  const rise = ramp.highY - ramp.lowY;
  const slope = rise / run;

  if (slope > MAX_WALKABLE_RAMP_SLOPE) {
    issues.push({
      colliderIndex,
      kind: 'ramp',
      code: 'steep-ramp',
      message: `Ramp collider #${colliderIndex} slope ${slope.toFixed(4)} exceeds walkable limit ${MAX_WALKABLE_RAMP_SLOPE}`,
      tag: ramp.tag,
    });
  }

  return slope;
}

export function auditColliderSet(colliders: readonly MapCollider[]): ColliderAuditReport {
  const issues: ColliderAuditIssue[] = [];
  let boxCount = 0;
  let rampCount = 0;
  let maxRampSlope = 0;

  for (let i = 0; i < colliders.length; i++) {
    const col = colliders[i];
    if (col.kind === 'box') {
      boxCount++;
      auditBoxCollider(col, i, issues);
    } else {
      rampCount++;
      const slope = auditRampCollider(col, i, issues);
      if (slope !== null && slope > maxRampSlope) {
        maxRampSlope = slope;
      }
    }
  }

  const boxBudgetOk = boxCount <= WASM_MAX_BOXES;
  if (!boxBudgetOk) {
    issues.push({
      colliderIndex: -1,
      kind: 'budget',
      code: 'box-budget-exceeded',
      message: `Box collider count ${boxCount} exceeds WASM limit ${WASM_MAX_BOXES}`,
    });
  }

  const rampBudgetOk = rampCount <= WASM_MAX_RAMPS;
  if (!rampBudgetOk) {
    issues.push({
      colliderIndex: -1,
      kind: 'budget',
      code: 'ramp-budget-exceeded',
      message: `Ramp collider count ${rampCount} exceeds WASM limit ${WASM_MAX_RAMPS}`,
    });
  }

  const rampsWalkable =
    maxRampSlope <= MAX_WALKABLE_RAMP_SLOPE &&
    !issues.some((issue) => issue.kind === 'ramp');

  return {
    ok: issues.length === 0,
    totalColliders: colliders.length,
    boxCount,
    rampCount,
    boxBudgetOk,
    rampBudgetOk,
    maxRampSlope,
    rampsWalkable,
    issues,
  };
}

export function isHullClearOfBoxes(
  x: number,
  y: number,
  z: number,
  halfWidth: number,
  height: number,
  colliders: readonly MapCollider[],
  epsilon = DEFAULT_HULL_EPSILON
): HullClearanceResult {
  const minX = x - halfWidth;
  const maxX = x + halfWidth;
  const minY = y + epsilon;
  const maxY = y + height - epsilon;
  const minZ = z - halfWidth;
  const maxZ = z + halfWidth;

  for (let i = 0; i < colliders.length; i++) {
    const col = colliders[i];
    if (col.kind !== 'box') continue;
    if (
      maxX > col.minX &&
      minX < col.maxX &&
      maxY > col.minY &&
      minY < col.maxY &&
      maxZ > col.minZ &&
      minZ < col.maxZ
    ) {
      return { clear: false, blockingBoxIndex: i };
    }
  }

  return { clear: true, blockingBoxIndex: -1 };
}

function sampleRampSurfaceY(ramp: RampCollider, x: number, z: number): number {
  const cx = Math.max(ramp.minX, Math.min(ramp.maxX, x));
  const cz = Math.max(ramp.minZ, Math.min(ramp.maxZ, z));
  let t: number;
  if (ramp.uphillDir === '+x') {
    t = (cx - ramp.minX) / Math.max(0.001, ramp.maxX - ramp.minX);
  } else if (ramp.uphillDir === '-x') {
    t = (ramp.maxX - cx) / Math.max(0.001, ramp.maxX - ramp.minX);
  } else if (ramp.uphillDir === '+z') {
    t = (cz - ramp.minZ) / Math.max(0.001, ramp.maxZ - ramp.minZ);
  } else {
    t = (ramp.maxZ - cz) / Math.max(0.001, ramp.maxZ - ramp.minZ);
  }
  const clamped = Math.max(0, Math.min(1, t));
  return ramp.lowY + clamped * (ramp.highY - ramp.lowY);
}

function hasSupportBelowFeet(
  x: number,
  y: number,
  z: number,
  halfWidth: number,
  colliders: readonly MapCollider[],
  tolerance = 1.0
): boolean {
  if (y < 0) return false;
  if (y <= tolerance) return true;

  for (let i = 0; i < colliders.length; i++) {
    const col = colliders[i];
    if (col.kind === 'box') {
      if (
        x + halfWidth > col.minX &&
        x - halfWidth < col.maxX &&
        z + halfWidth > col.minZ &&
        z - halfWidth < col.maxZ &&
        Math.abs(col.maxY - y) <= tolerance
      ) {
        return true;
      }
    } else if (
      x + halfWidth > col.minX &&
      x - halfWidth < col.maxX &&
      z + halfWidth > col.minZ &&
      z - halfWidth < col.maxZ
    ) {
      const surfaceY = sampleRampSurfaceY(col, x, z);
      if (Math.abs(surfaceY - y) <= tolerance) {
        return true;
      }
    }
  }

  return false;
}

export function auditArenaSpawnsAndMedkits(
  colliders: readonly MapCollider[],
  playerSpawn: SpawnPoint,
  enemySpawns: readonly SpawnPoint[],
  medkits: readonly MedkitLocation[],
  arenaHalfSize = TF2.ARENA_HALF_SIZE
): ArenaSpawnsAndMedkitsReport {
  const issues: SpawnMedkitIssue[] = [];

  if (!areAllFinite([playerSpawn.x, playerSpawn.y, playerSpawn.z, playerSpawn.facingYaw])) {
    issues.push({
      subject: 'playerSpawn',
      index: 0,
      code: 'non-finite',
      message: 'Player spawn contains non-finite coordinates',
    });
  } else {
    if (playerSpawn.y < 0) {
      issues.push({
        subject: 'playerSpawn',
        index: 0,
        code: 'below-floor',
        message: `Player spawn elevation ${playerSpawn.y} is below floor`,
      });
    } else if (
      !hasSupportBelowFeet(
        playerSpawn.x,
        playerSpawn.y,
        playerSpawn.z,
        TF2.PLAYER_HALF_WIDTH,
        colliders
      )
    ) {
      issues.push({
        subject: 'playerSpawn',
        index: 0,
        code: 'missing-support',
        message: `Player spawn at (${playerSpawn.x}, ${playerSpawn.y}, ${playerSpawn.z}) lacks support below feet`,
      });
    }

    const playerClearance = isHullClearOfBoxes(
      playerSpawn.x,
      playerSpawn.y,
      playerSpawn.z,
      TF2.PLAYER_HALF_WIDTH,
      TF2.PLAYER_STAND_HEIGHT,
      colliders
    );
    if (!playerClearance.clear) {
      issues.push({
        subject: 'playerSpawn',
        index: 0,
        code: 'hull-blocked',
        message: `Player spawn hull blocked by collider #${playerClearance.blockingBoxIndex}`,
        blockingBoxIndex: playerClearance.blockingBoxIndex,
      });
    }
  }

  const validEnemySpawns: Array<{ index: number; spawn: SpawnPoint }> = [];
  for (let i = 0; i < enemySpawns.length; i++) {
    const spawn = enemySpawns[i];
    if (!areAllFinite([spawn.x, spawn.y, spawn.z, spawn.facingYaw])) {
      issues.push({
        subject: 'enemySpawn',
        index: i,
        code: 'non-finite',
        message: `Enemy spawn #${i} contains non-finite coordinates`,
      });
      continue;
    }

    if (spawn.y < 0) {
      issues.push({
        subject: 'enemySpawn',
        index: i,
        code: 'below-floor',
        message: `Enemy spawn #${i} elevation ${spawn.y} is below floor`,
      });
    } else if (
      !hasSupportBelowFeet(spawn.x, spawn.y, spawn.z, LARGEST_ENEMY_RADIUS, colliders)
    ) {
      issues.push({
        subject: 'enemySpawn',
        index: i,
        code: 'missing-support',
        message: `Enemy spawn #${i} lacks support below feet`,
      });
    }

    const clearance = isHullClearOfBoxes(
      spawn.x,
      spawn.y,
      spawn.z,
      LARGEST_ENEMY_RADIUS,
      LARGEST_ENEMY_HEIGHT,
      colliders
    );
    if (!clearance.clear) {
      issues.push({
        subject: 'enemySpawn',
        index: i,
        code: 'hull-blocked',
        message: `Enemy spawn #${i} hull blocked by collider #${clearance.blockingBoxIndex}`,
        blockingBoxIndex: clearance.blockingBoxIndex,
      });
    }

    for (let j = 0; j < validEnemySpawns.length; j++) {
      const prev = validEnemySpawns[j];
      const dist = Math.hypot(
        spawn.x - prev.spawn.x,
        spawn.y - prev.spawn.y,
        spawn.z - prev.spawn.z
      );
      if (dist < 1e-3) {
        issues.push({
          subject: 'enemySpawn',
          index: i,
          code: 'duplicate-position',
          message: `Enemy spawn #${i} duplicates enemy spawn #${prev.index}`,
        });
        break;
      }
    }

    validEnemySpawns.push({ index: i, spawn });
  }

  for (let i = 0; i < medkits.length; i++) {
    const kit = medkits[i];
    if (!areAllFinite([kit.x, kit.y, kit.z])) {
      issues.push({
        subject: 'medkit',
        index: i,
        id: kit.id,
        code: 'non-finite',
        message: `Medkit #${i} contains non-finite coordinates`,
      });
      continue;
    }

    if (Math.abs(kit.x) > arenaHalfSize || Math.abs(kit.z) > arenaHalfSize) {
      issues.push({
        subject: 'medkit',
        index: i,
        id: kit.id,
        code: 'out-of-bounds',
        message: `Medkit #${i} at (${kit.x}, ${kit.z}) lies outside [-${arenaHalfSize}, ${arenaHalfSize}]`,
      });
    }

    if (
      kit.y < 0 ||
      kit.y > DEFAULT_MAX_MEDKIT_ELEVATION ||
      !hasSupportBelowFeet(kit.x, kit.y, kit.z, TF2.PLAYER_HALF_WIDTH, colliders)
    ) {
      issues.push({
        subject: 'medkit',
        index: i,
        id: kit.id,
        code: 'unreachable-elevation',
        message: `Medkit #${i} elevation ${kit.y} is unreachable or unsupported`,
      });
    }

    const clearance = isHullClearOfBoxes(
      kit.x,
      kit.y,
      kit.z,
      TF2.PLAYER_HALF_WIDTH,
      TF2.PLAYER_STAND_HEIGHT,
      colliders
    );
    if (!clearance.clear) {
      issues.push({
        subject: 'medkit',
        index: i,
        id: kit.id,
        code: 'hull-blocked',
        message: `Medkit #${i} blocked by collider #${clearance.blockingBoxIndex}`,
        blockingBoxIndex: clearance.blockingBoxIndex,
      });
    }
  }

  const playerSpawnOk = !issues.some((issue) => issue.subject === 'playerSpawn');
  const enemySpawnsOk = !issues.some((issue) => issue.subject === 'enemySpawn');
  const medkitsOk = !issues.some((issue) => issue.subject === 'medkit');

  return {
    ok: issues.length === 0,
    playerSpawnOk,
    enemySpawnCount: enemySpawns.length,
    enemySpawnsOk,
    medkitCount: medkits.length,
    medkitsOk,
    issues,
  };
}

export function auditSightlineSegments(
  segments: readonly SightlineSegment[],
  colliders: MapCollider[],
  includeFloor = false
): SightlineAuditEntry[] {
  const results: SightlineAuditEntry[] = [];
  const hitOut: SimRayHit = { dist: 0, nx: 0, ny: 0, nz: 0 };

  for (let i = 0; i < segments.length; i++) {
    const seg = segments[i];
    const rx = seg.to.x - seg.from.x;
    const ry = seg.to.y - seg.from.y;
    const rz = seg.to.z - seg.from.z;
    const length = Math.hypot(rx, ry, rz);

    if (length <= 1e-8) {
      results.push({
        id: seg.id,
        length: 0,
        hit: false,
        clear: true,
        dist: 0,
        nx: 0,
        ny: 0,
        nz: 0,
      });
      continue;
    }

    const invLen = 1 / length;
    hitOut.dist = 0;
    hitOut.nx = 0;
    hitOut.ny = 0;
    hitOut.nz = 0;

    const hit = raycastWorldSim(
      seg.from.x,
      seg.from.y,
      seg.from.z,
      rx * invLen,
      ry * invLen,
      rz * invLen,
      length,
      colliders,
      includeFloor,
      hitOut
    );

    results.push({
      id: seg.id,
      length,
      hit,
      clear: !hit,
      dist: hit ? hitOut.dist : length,
      nx: hit ? hitOut.nx : 0,
      ny: hit ? hitOut.ny : 0,
      nz: hit ? hitOut.nz : 0,
    });
  }

  return results;
}
