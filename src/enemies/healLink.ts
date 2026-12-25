import { isSimWasmActive, raycastWorldSim } from '../engine/simWasm';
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
  return point != null && Number.isFinite(point.x) && Number.isFinite(point.y) && Number.isFinite(point.z);
}

function validPose(pose: HealLinkPose): boolean {
  return pose != null && validPoint(pose.feet) && Number.isFinite(pose.height) && pose.height > 0;
}

function validSpan(min: number, max: number): boolean {
  return Number.isFinite(min) && Number.isFinite(max) && min <= max;
}

function validCollider(c: MapCollider): boolean {
  if (c == null || !validSpan(c.minX, c.maxX) || !validSpan(c.minZ, c.maxZ)) return false;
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
  const min = alongX ? c.minX : c.minZ;
  const max = alongX ? c.maxX : c.maxZ;
  const pos = alongX ? x : z;
  const uphill = c.uphillDir === '+x' || c.uphillDir === '+z' ? pos - min : max - pos;
  const fraction = uphill / Math.max(0.001, max - min);
  const surface = c.lowY + fraction * (c.highY - c.lowY);
  const roundoff = Number.EPSILON * Math.max(Math.abs(c.lowY), Math.abs(c.highY));
  return surface - y > roundoff;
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
  if (!query || !Array.isArray(query.colliders)) return { status: 'invalid', start: null, end: null };
  const { candidate, ally, colliders, maxRange = MAX_RANGE } = query;
  if (
    !validPose(candidate) ||
    !validPose(ally) ||
    (query.start !== undefined && !validPoint(query.start)) ||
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

  let embedded = false;
  for (const collider of colliders) {
    if (!validCollider(collider)) return { status: 'invalid', start: null, end: null };
    embedded ||= insideSolid(start, collider) || insideSolid(end, collider);
  }

  const feetDistanceSq = (from.x - to.x) ** 2 + (from.y - to.y) ** 2 + (from.z - to.z) ** 2;
  if (Math.sqrt(feetDistanceSq) > maxRange) return { status: 'out-of-range', start, end };

  const dx = end.x - start.x;
  const dy = end.y - start.y;
  const dz = end.z - start.z;
  const length = Math.hypot(dx, dy, dz);
  if (!Number.isFinite(length)) return { status: 'invalid', start: null, end: null };
  if (length <= ENDPOINT_TOLERANCE) return { status: 'degenerate', start, end };

  const hit = { dist: 0, nx: 0, ny: 0, nz: 0 };
  const cast = (world: MapCollider[]) => raycastWorldSim(
    start.x, start.y, start.z,
    dx / length, dy / length, dz / length,
    length - ENDPOINT_TOLERANCE, world, false, hit
  );
  let blocked = cast(colliders) || embedded;
  if (blocked && !embedded && isSimWasmActive()) {
    const normalTravel = Math.abs(dx * hit.nx + dy * hit.ny + dz * hit.nz);
    const endToPlane = normalTravel * (1 - hit.dist / length);
    if (hit.dist === 0 || endToPlane <= ENDPOINT_TOLERANCE) {
      const unsyncedColliders = colliders.slice();
      blocked = cast(unsyncedColliders);
    }
  }
  return { status: blocked ? 'blocked' : 'clear', start, end };
}
