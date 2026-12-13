import { raycastWorldSim } from '../engine/simWasm';
import type { MapCollider } from '../types';

const MAX_RANGE = 490;
const ENDPOINT_TOLERANCE = 0.001;

export interface HealLinkPoint {
  x: number;
  y: number;
  z: number;
}

export interface HealLinkPose {
  feet: HealLinkPoint;
  height: number;
}

export interface HealLinkQuery {
  candidate: HealLinkPose & { yaw: number };
  ally: HealLinkPose;
  colliders: MapCollider[];
  start?: HealLinkPoint;
  maxRange?: number;
}

export type HealLinkResult =
  | { status: 'invalid'; start: null; end: null }
  | {
      status: 'degenerate' | 'out-of-range' | 'blocked' | 'clear';
      start: HealLinkPoint;
      end: HealLinkPoint;
    };

function validPoint(point: HealLinkPoint): boolean {
  return Number.isFinite(point.x) && Number.isFinite(point.y) && Number.isFinite(point.z);
}

function validPose(pose: HealLinkPose): boolean {
  return validPoint(pose.feet) && Number.isFinite(pose.height) && pose.height > 0;
}

function validSpan(min: number, max: number): boolean {
  return Number.isFinite(min) && Number.isFinite(max) && min <= max;
}

function validCollider(c: MapCollider): boolean {
  if (!validSpan(c.minX, c.maxX) || !validSpan(c.minZ, c.maxZ)) return false;
  if (c.kind === 'box') return validSpan(c.minY, c.maxY);
  return (
    c.kind === 'ramp' &&
    validSpan(c.baseY, c.lowY) &&
    validSpan(c.lowY, c.highY) &&
    (c.uphillDir === '+x' || c.uphillDir === '-x' || c.uphillDir === '+z' || c.uphillDir === '-z')
  );
}

function insideSolid({ x, y, z }: HealLinkPoint, c: MapCollider): boolean {
  if (x <= c.minX || x >= c.maxX || z <= c.minZ || z >= c.maxZ) return false;
  if (c.kind === 'box') return y > c.minY && y < c.maxY;
  if (y <= c.baseY || y >= c.highY) return false;
  const alongX = c.uphillDir === '+x' || c.uphillDir === '-x';
  const run = alongX ? c.maxX - c.minX : c.maxZ - c.minZ;
  const offset = alongX ? x - c.minX : z - c.minZ;
  const uphill = c.uphillDir === '+x' || c.uphillDir === '+z' ? offset : run - offset;
  return y < c.lowY + (c.highY - c.lowY) * uphill / Math.max(0.001, run);
}

function beamStart({ candidate, start }: HealLinkQuery): HealLinkPoint {
  if (start !== undefined) return { x: start.x, y: start.y, z: start.z };
  const { feet, yaw, height } = candidate;
  return {
    x: feet.x + Math.sin(yaw) * 20,
    y: feet.y + height * 0.56,
    z: feet.z + Math.cos(yaw) * 20,
  };
}

export function queryHealLink(query: HealLinkQuery): HealLinkResult {
  const { candidate, ally, colliders, maxRange = MAX_RANGE } = query;
  if (
    !validPose(candidate) ||
    !validPose(ally) ||
    !Number.isFinite(candidate.yaw) ||
    !Number.isFinite(maxRange) ||
    maxRange <= 0 ||
    maxRange > MAX_RANGE
  ) {
    return { status: 'invalid', start: null, end: null };
  }

  const from = candidate.feet;
  const to = ally.feet;
  const start = beamStart(query);
  const end = { x: to.x, y: to.y + ally.height * 0.58, z: to.z };
  if (!validPoint(start) || !validPoint(end)) {
    return { status: 'invalid', start: null, end: null };
  }

  let endInsideSolid = false;
  for (const collider of colliders) {
    if (!validCollider(collider)) return { status: 'invalid', start: null, end: null };
    if (insideSolid(end, collider)) endInsideSolid = true;
  }

  const feetDistanceSq = (from.x - to.x) ** 2 + (from.y - to.y) ** 2 + (from.z - to.z) ** 2;
  if (feetDistanceSq > maxRange ** 2) return { status: 'out-of-range', start, end };

  const dx = end.x - start.x;
  const dy = end.y - start.y;
  const dz = end.z - start.z;
  const length = Math.hypot(dx, dy, dz);
  if (!Number.isFinite(length)) return { status: 'invalid', start: null, end: null };
  if (length <= ENDPOINT_TOLERANCE) return { status: 'degenerate', start, end };

  const hit = raycastWorldSim(
    start.x, start.y, start.z,
    dx / length, dy / length, dz / length,
    length - ENDPOINT_TOLERANCE, colliders, false,
    { dist: 0, nx: 0, ny: 0, nz: 0 }
  );
  if (hit || endInsideSolid) return { status: 'blocked', start, end };
  return { status: 'clear', start, end };
}
