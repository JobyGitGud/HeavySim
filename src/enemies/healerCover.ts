import { TF2 } from '../constants/tf2';
import { raycastWorldSim, type SimRayHit } from '../engine/simWasm';
import type { AABBCollider, MapCollider, RampCollider } from '../types';

export const DEFAULT_HEALER_RADIUS = 19.5;
export const DEFAULT_HEALER_HEIGHT = 81;
export const DEFAULT_MIN_PLAYER_DIST = 0;
export const DEFAULT_ARENA_HALF_SIZE = TF2.ARENA_HALF_SIZE;
export const CHEST_PROBE_HEIGHT_RATIO = 0.56;
export const HEAD_PROBE_HEIGHT_RATIO = 0.85;

const ENDPOINT_TOLERANCE = 0.01;
const STANDOFF_SCORE_SCALE = 400;
const TRAVEL_SCORE_SCALE = 800;
const STANDOFF_SCORE_WEIGHT = 10_000;
const TRAVEL_SCORE_WEIGHT = 2_000;
const OCCLUSION_SCORE_WEIGHT = 100_000;

export interface HealerPoint {
  x: number;
  y: number;
  z: number;
}

export type HealerCoverStatus =
  | 'covered'
  | 'exposed'
  | 'out_of_bounds'
  | 'hull_blocked'
  | 'too_close'
  | 'no_ally_link'
  | 'invalid';

export interface HealerCoverQuery {
  candidate: HealerPoint;
  medicPos: HealerPoint;
  playerEyePos: HealerPoint;
  colliders: MapCollider[];
  radius?: number;
  height?: number;
  minPlayerDist?: number;
  arenaHalfSize?: number;
  hasAllyLink?: (candidate: HealerPoint) => boolean;
}

export type HealerCoverRankQuery = Omit<HealerCoverQuery, 'candidate'>;

export interface InvalidHealerCoverResult {
  status: 'invalid';
  candidate: null;
  travelDistance: number;
  playerDistance: number;
  occlusionFraction: 0;
  score: number;
}

export interface RejectedHealerCoverResult {
  status: 'out_of_bounds' | 'hull_blocked' | 'too_close' | 'no_ally_link';
  candidate: HealerPoint;
  travelDistance: number;
  playerDistance: number;
  occlusionFraction: 0;
  score: number;
}

export interface ExposedHealerCoverResult {
  status: 'exposed';
  candidate: HealerPoint;
  travelDistance: number;
  playerDistance: number;
  occlusionFraction: number;
  score: number;
}

export interface CoveredHealerCoverResult {
  status: 'covered';
  candidate: HealerPoint;
  travelDistance: number;
  playerDistance: number;
  occlusionFraction: 1;
  score: number;
}

export type HealerCoverResult =
  | InvalidHealerCoverResult
  | RejectedHealerCoverResult
  | ExposedHealerCoverResult
  | CoveredHealerCoverResult;

export type RankedHealerCoverCandidate = HealerCoverResult & {
  index: number;
};

export interface SelectBestHealerCoverOptions {
  allowExposedFallback?: boolean;
}

const STATUS_RANK: Record<HealerCoverStatus, number> = {
  covered: 0,
  exposed: 1,
  no_ally_link: 2,
  too_close: 3,
  hull_blocked: 4,
  out_of_bounds: 5,
  invalid: 6,
};

const STATUS_BASE_SCORE: Record<Exclude<HealerCoverStatus, 'invalid'>, number> = {
  covered: 1_000_000,
  exposed: 500_000,
  no_ally_link: -100_000,
  too_close: -200_000,
  hull_blocked: -300_000,
  out_of_bounds: -400_000,
};

function isFinitePoint(point: HealerPoint | null | undefined): point is HealerPoint {
  return (
    point != null &&
    typeof point === 'object' &&
    Number.isFinite(point.x) &&
    Number.isFinite(point.y) &&
    Number.isFinite(point.z)
  );
}

function isValidSpan(min: number, max: number): boolean {
  return Number.isFinite(min) && Number.isFinite(max) && min <= max;
}

function isValidCollider(collider: MapCollider | null | undefined): collider is MapCollider {
  if (collider == null || typeof collider !== 'object') return false;
  if (!isValidSpan(collider.minX, collider.maxX) || !isValidSpan(collider.minZ, collider.maxZ)) {
    return false;
  }
  if (collider.kind === 'box') {
    return isValidSpan(collider.minY, collider.maxY);
  }
  if (collider.kind === 'ramp') {
    return (
      isValidSpan(collider.baseY, collider.lowY) &&
      isValidSpan(collider.lowY, collider.highY) &&
      (collider.uphillDir === '+x' ||
        collider.uphillDir === '-x' ||
        collider.uphillDir === '+z' ||
        collider.uphillDir === '-z')
    );
  }
  return false;
}

function clonePoint(point: HealerPoint): HealerPoint {
  return { x: point.x, y: point.y, z: point.z };
}

function invalidResult(): InvalidHealerCoverResult {
  return {
    status: 'invalid',
    candidate: null,
    travelDistance: Number.NaN,
    playerDistance: Number.NaN,
    occlusionFraction: 0,
    score: Number.NEGATIVE_INFINITY,
  };
}

function computeScore(
  status: Exclude<HealerCoverStatus, 'invalid'>,
  occlusionFraction: number,
  playerDistance: number,
  travelDistance: number
): number {
  const standOffTerm =
    STANDOFF_SCORE_WEIGHT * (playerDistance / (playerDistance + STANDOFF_SCORE_SCALE));
  const travelPenalty =
    TRAVEL_SCORE_WEIGHT * (travelDistance / (travelDistance + TRAVEL_SCORE_SCALE));
  return (
    STATUS_BASE_SCORE[status] +
    occlusionFraction * OCCLUSION_SCORE_WEIGHT +
    standOffTerm -
    travelPenalty
  );
}

function makeRejectedResult(
  status: RejectedHealerCoverResult['status'],
  candidate: HealerPoint,
  travelDistance: number,
  playerDistance: number
): RejectedHealerCoverResult {
  return {
    status,
    candidate,
    travelDistance,
    playerDistance,
    occlusionFraction: 0,
    score: computeScore(status, 0, playerDistance, travelDistance),
  };
}

function overlapsBoxHull(
  candidate: HealerPoint,
  radius: number,
  height: number,
  box: AABBCollider
): boolean {
  if (box.maxY <= candidate.y || box.minY >= candidate.y + height) {
    return false;
  }
  const closestX = Math.max(box.minX, Math.min(candidate.x, box.maxX));
  const closestZ = Math.max(box.minZ, Math.min(candidate.z, box.maxZ));
  const dx = candidate.x - closestX;
  const dz = candidate.z - closestZ;
  return dx * dx + dz * dz < radius * radius;
}

function rampSurfaceY(ramp: RampCollider, x: number, z: number): number {
  const alongX = ramp.uphillDir === '+x' || ramp.uphillDir === '-x';
  const min = alongX ? ramp.minX : ramp.minZ;
  const max = alongX ? ramp.maxX : ramp.maxZ;
  const pos = alongX ? x : z;
  const span = Math.max(0.001, max - min);
  const t = ramp.uphillDir === '+x' || ramp.uphillDir === '+z' ? (pos - min) / span : (max - pos) / span;
  const clamped = t < 0 ? 0 : t > 1 ? 1 : t;
  return ramp.lowY + clamped * (ramp.highY - ramp.lowY);
}

function isEmbeddedInRamp(candidate: HealerPoint, height: number, ramp: RampCollider): boolean {
  if (
    candidate.x <= ramp.minX ||
    candidate.x >= ramp.maxX ||
    candidate.z <= ramp.minZ ||
    candidate.z >= ramp.maxZ
  ) {
    return false;
  }
  if (candidate.y + height <= ramp.baseY) {
    return false;
  }
  const surface = rampSurfaceY(ramp, candidate.x, candidate.z);
  const roundoff = Number.EPSILON * Math.max(1, Math.abs(ramp.lowY), Math.abs(ramp.highY));
  return surface - candidate.y > roundoff;
}

function isHullBlocked(
  candidate: HealerPoint,
  radius: number,
  height: number,
  colliders: MapCollider[]
): boolean {
  for (let i = 0; i < colliders.length; i++) {
    const collider = colliders[i];
    if (collider.kind === 'box') {
      if (overlapsBoxHull(candidate, radius, height, collider)) {
        return true;
      }
    } else if (isEmbeddedInRamp(candidate, height, collider)) {
      return true;
    }
  }
  return false;
}

function isProbeOccluded(
  playerEyePos: HealerPoint,
  probe: HealerPoint,
  colliders: MapCollider[],
  hit: SimRayHit
): boolean {
  const dx = probe.x - playerEyePos.x;
  const dy = probe.y - playerEyePos.y;
  const dz = probe.z - playerEyePos.z;
  const dist = Math.hypot(dx, dy, dz);
  if (dist <= ENDPOINT_TOLERANCE) {
    return false;
  }
  const maxDist = dist - ENDPOINT_TOLERANCE;
  return raycastWorldSim(
    playerEyePos.x,
    playerEyePos.y,
    playerEyePos.z,
    dx / dist,
    dy / dist,
    dz / dist,
    maxDist,
    colliders,
    false,
    hit
  );
}

export function evaluateHealerCoverCandidate(query: HealerCoverQuery): HealerCoverResult {
  if (query == null || typeof query !== 'object' || !Array.isArray(query.colliders)) {
    return invalidResult();
  }
  const {
    candidate,
    medicPos,
    playerEyePos,
    colliders,
    radius = DEFAULT_HEALER_RADIUS,
    height = DEFAULT_HEALER_HEIGHT,
    minPlayerDist = DEFAULT_MIN_PLAYER_DIST,
    arenaHalfSize = DEFAULT_ARENA_HALF_SIZE,
    hasAllyLink,
  } = query;

  if (
    !isFinitePoint(candidate) ||
    !isFinitePoint(medicPos) ||
    !isFinitePoint(playerEyePos) ||
    !Number.isFinite(radius) ||
    radius <= 0 ||
    !Number.isFinite(height) ||
    height <= 0 ||
    !Number.isFinite(minPlayerDist) ||
    minPlayerDist < 0 ||
    !Number.isFinite(arenaHalfSize) ||
    arenaHalfSize <= 0 ||
    (hasAllyLink !== undefined && typeof hasAllyLink !== 'function')
  ) {
    return invalidResult();
  }

  for (let i = 0; i < colliders.length; i++) {
    if (!isValidCollider(colliders[i])) {
      return invalidResult();
    }
  }

  const chestY = candidate.y + height * CHEST_PROBE_HEIGHT_RATIO;
  const headY = candidate.y + height * HEAD_PROBE_HEIGHT_RATIO;
  const topY = candidate.y + height;
  if (!Number.isFinite(chestY) || !Number.isFinite(headY) || !Number.isFinite(topY)) {
    return invalidResult();
  }

  const travelDistance = Math.hypot(
    candidate.x - medicPos.x,
    candidate.y - medicPos.y,
    candidate.z - medicPos.z
  );
  const clampedPlayerY = Math.max(candidate.y, Math.min(topY, playerEyePos.y));
  const playerDistance = Math.hypot(
    candidate.x - playerEyePos.x,
    playerEyePos.y - clampedPlayerY,
    candidate.z - playerEyePos.z
  );
  if (!Number.isFinite(travelDistance) || !Number.isFinite(playerDistance)) {
    return invalidResult();
  }

  const detachedCandidate = clonePoint(candidate);
  const maxCoord = arenaHalfSize - radius;
  if (Math.abs(detachedCandidate.x) > maxCoord || Math.abs(detachedCandidate.z) > maxCoord) {
    return makeRejectedResult('out_of_bounds', detachedCandidate, travelDistance, playerDistance);
  }

  if (isHullBlocked(detachedCandidate, radius, height, colliders)) {
    return makeRejectedResult('hull_blocked', detachedCandidate, travelDistance, playerDistance);
  }

  if (playerDistance < minPlayerDist) {
    return makeRejectedResult('too_close', detachedCandidate, travelDistance, playerDistance);
  }

  if (hasAllyLink !== undefined && !hasAllyLink(clonePoint(detachedCandidate))) {
    return makeRejectedResult('no_ally_link', detachedCandidate, travelDistance, playerDistance);
  }

  const chestProbe: HealerPoint = { x: detachedCandidate.x, y: chestY, z: detachedCandidate.z };
  const headProbe: HealerPoint = { x: detachedCandidate.x, y: headY, z: detachedCandidate.z };
  const hit: SimRayHit = { dist: 0, nx: 0, ny: 0, nz: 0 };

  let blockedCount = 0;
  if (isProbeOccluded(playerEyePos, chestProbe, colliders, hit)) {
    blockedCount++;
  }
  if (isProbeOccluded(playerEyePos, headProbe, colliders, hit)) {
    blockedCount++;
  }

  if (blockedCount === 2) {
    return {
      status: 'covered',
      candidate: detachedCandidate,
      travelDistance,
      playerDistance,
      occlusionFraction: 1,
      score: computeScore('covered', 1, playerDistance, travelDistance),
    };
  }

  const occlusionFraction = blockedCount / 2;
  return {
    status: 'exposed',
    candidate: detachedCandidate,
    travelDistance,
    playerDistance,
    occlusionFraction,
    score: computeScore('exposed', occlusionFraction, playerDistance, travelDistance),
  };
}

function compareRankedCandidates(
  a: RankedHealerCoverCandidate,
  b: RankedHealerCoverCandidate
): number {
  const rankDiff = STATUS_RANK[a.status] - STATUS_RANK[b.status];
  if (rankDiff !== 0) return rankDiff;
  if (a.status === 'invalid' || b.status === 'invalid') {
    return a.index - b.index;
  }
  if (a.occlusionFraction !== b.occlusionFraction) {
    return a.occlusionFraction > b.occlusionFraction ? -1 : 1;
  }
  if (a.score !== b.score) {
    return a.score > b.score ? -1 : 1;
  }
  if (a.playerDistance !== b.playerDistance) {
    return a.playerDistance > b.playerDistance ? -1 : 1;
  }
  if (a.travelDistance !== b.travelDistance) {
    return a.travelDistance < b.travelDistance ? -1 : 1;
  }
  return a.index - b.index;
}

export function rankHealerCoverCandidates(
  candidates: readonly HealerPoint[],
  query: HealerCoverRankQuery
): RankedHealerCoverCandidate[] {
  if (!Array.isArray(candidates) || candidates.length === 0) {
    return [];
  }
  const ranked: RankedHealerCoverCandidate[] = new Array(candidates.length);
  for (let i = 0; i < candidates.length; i++) {
    const evaluated = evaluateHealerCoverCandidate({
      ...query,
      candidate: candidates[i],
    });
    ranked[i] = { ...evaluated, index: i };
  }
  ranked.sort(compareRankedCandidates);
  return ranked;
}

export function selectBestHealerCoverCandidate(
  candidates: readonly HealerPoint[],
  query: HealerCoverRankQuery,
  options?: SelectBestHealerCoverOptions
): RankedHealerCoverCandidate | null {
  const ranked = rankHealerCoverCandidates(candidates, query);
  if (ranked.length === 0) return null;
  const best = ranked[0];
  if (best.status === 'covered') return best;
  const allowExposedFallback = options?.allowExposedFallback ?? true;
  if (allowExposedFallback && best.status === 'exposed') {
    return best;
  }
  return null;
}
