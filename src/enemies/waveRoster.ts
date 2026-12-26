import type { EnemyClassId, SpawnPoint } from '../types';

export type RandomSource = () => number;

export interface PlanarPosition {
  readonly x: number;
  readonly z: number;
}

export interface WavePlan {
  wave: number;
  maxConcurrent: number;
  spawnQueue: EnemyClassId[];
  initialSpawnDelaySec: number;
}

export const WAVE_INTERMISSION_SEC = 4.2;
export const MIN_SPAWN_DIST_FROM_PLAYER = 380;
export const SPAWN_OCCUPIED_RADIUS = 75;
export const INITIAL_WAVE_SPAWN_DELAY_SEC = 0.45;

export const DEFAULT_FALLBACK_SPAWN_POINTS: readonly Readonly<SpawnPoint>[] = Object.freeze([
  Object.freeze({ x: -560, y: 0, z: -560, facingYaw: 0 }),
  Object.freeze({ x: 560, y: 0, z: -560, facingYaw: 0 }),
  Object.freeze({ x: -560, y: 0, z: 560, facingYaw: Math.PI }),
  Object.freeze({ x: 560, y: 0, z: 560, facingYaw: Math.PI }),
]);

const MAX_UNIT_SAMPLE = 1 - Number.EPSILON / 2;
const MIN_SPAWN_DIST_SQ = MIN_SPAWN_DIST_FROM_PLAYER * MIN_SPAWN_DIST_FROM_PLAYER;
const SPAWN_OCCUPIED_RADIUS_SQ = SPAWN_OCCUPIED_RADIUS * SPAWN_OCCUPIED_RADIUS;

const WAVE_1_TAIL: readonly EnemyClassId[] = ['scout', 'soldier', 'scout', 'soldier'];
const WAVE_2_ROSTER: readonly EnemyClassId[] = [
  'scout',
  'scout',
  'scout',
  'soldier',
  'soldier',
  'soldier',
  'pyro',
  'pyro',
];
const WAVE_3_BASE_ROSTER: readonly EnemyClassId[] = [
  'scout',
  'scout',
  'scout',
  'soldier',
  'soldier',
  'pyro',
  'pyro',
  'demoman',
  'demoman',
];
const WAVE_4_BASE_ROSTER: readonly EnemyClassId[] = [
  'scout',
  'scout',
  'scout',
  'soldier',
  'soldier',
  'soldier',
  'pyro',
  'pyro',
  'demoman',
  'demoman',
];

function sampleUnitInterval(nextRandom: RandomSource): number {
  const value = nextRandom();
  if (!Number.isFinite(value) || value <= 0) {
    return 0;
  }
  if (value >= 1) {
    return MAX_UNIT_SAMPLE;
  }
  return value;
}

function randomIndex(length: number, nextRandom: RandomSource): number {
  const index = Math.floor(sampleUnitInterval(nextRandom) * length);
  return index < length ? index : length - 1;
}

function assertPositiveWaveNumber(waveNum: number): void {
  if (!Number.isSafeInteger(waveNum) || waveNum < 1) {
    throw new RangeError(`Expected waveNum to be a positive integer, received ${String(waveNum)}`);
  }
}

function assertNonNegativeAliveCount(aliveCount: number): void {
  if (!Number.isSafeInteger(aliveCount) || aliveCount < 0) {
    throw new RangeError(
      `Expected aliveCount to be a non-negative integer, received ${String(aliveCount)}`
    );
  }
}

function assertFinitePlanarPosition(pos: PlanarPosition, label: string): void {
  if (!Number.isFinite(pos.x) || !Number.isFinite(pos.z)) {
    throw new RangeError(
      `Expected ${label} coordinates to be finite numbers, received (${String(pos.x)}, ${String(pos.z)})`
    );
  }
}

function cloneSpawnPoint(sp: SpawnPoint): SpawnPoint {
  return {
    x: sp.x,
    y: sp.y,
    z: sp.z,
    facingYaw: sp.facingYaw,
  };
}

export function shuffleWithRng<T>(
  items: readonly T[],
  nextRandom: RandomSource = Math.random
): T[] {
  const result = items.slice();
  for (let i = result.length - 1; i > 0; i--) {
    const j = randomIndex(i + 1, nextRandom);
    const tmp = result[i];
    result[i] = result[j];
    result[j] = tmp;
  }
  return result;
}

export function buildWavePlan(
  waveNum: number,
  nextRandom: RandomSource = Math.random
): WavePlan {
  assertPositiveWaveNumber(waveNum);

  if (waveNum === 1) {
    const tail = shuffleWithRng(WAVE_1_TAIL, nextRandom);
    return {
      wave: waveNum,
      maxConcurrent: 3,
      spawnQueue: ['scout', 'soldier', ...tail],
      initialSpawnDelaySec: INITIAL_WAVE_SPAWN_DELAY_SEC,
    };
  }

  if (waveNum === 2) {
    return {
      wave: waveNum,
      maxConcurrent: 4,
      spawnQueue: shuffleWithRng(WAVE_2_ROSTER, nextRandom),
      initialSpawnDelaySec: INITIAL_WAVE_SPAWN_DELAY_SEC,
    };
  }

  if (waveNum === 3) {
    const list = shuffleWithRng(WAVE_3_BASE_ROSTER, nextRandom);
    list.splice(Math.floor(list.length * 0.45), 0, 'medic');
    return {
      wave: waveNum,
      maxConcurrent: 5,
      spawnQueue: list,
      initialSpawnDelaySec: INITIAL_WAVE_SPAWN_DELAY_SEC,
    };
  }

  if (waveNum === 4) {
    const list = shuffleWithRng(WAVE_4_BASE_ROSTER, nextRandom);
    list.splice(Math.floor(list.length * 0.4), 0, 'medic');
    list.splice(Math.floor(list.length * 0.55), 0, 'heavy');
    return {
      wave: waveNum,
      maxConcurrent: 6,
      spawnQueue: list,
      initialSpawnDelaySec: INITIAL_WAVE_SPAWN_DELAY_SEC,
    };
  }

  const totalCount = Math.round(11 + (waveNum - 3) * 2.2);
  const maxConcurrent = Math.min(11, 5 + Math.floor((waveNum - 2) * 0.65));
  const heavyCount = Math.max(
    1,
    Math.min(Math.floor(totalCount * 0.14), 1 + Math.floor((waveNum - 4) * 0.45))
  );
  const medicCount = Math.max(1, Math.min(3, 1 + Math.floor((waveNum - 4) * 0.35)));
  const remaining = Math.max(1, totalCount - heavyCount - medicCount);

  const list: EnemyClassId[] = [];
  for (let i = 0; i < heavyCount; i++) list.push('heavy');
  for (let i = 0; i < medicCount; i++) list.push('medic');

  for (let i = 0; i < remaining; i++) {
    const r = sampleUnitInterval(nextRandom);
    if (r < 0.32) list.push('scout');
    else if (r < 0.56) list.push('soldier');
    else if (r < 0.78) list.push('pyro');
    else list.push('demoman');
  }

  return {
    wave: waveNum,
    maxConcurrent,
    spawnQueue: shuffleWithRng(list, nextRandom),
    initialSpawnDelaySec: INITIAL_WAVE_SPAWN_DELAY_SEC,
  };
}

export function computeNextSpawnDelaySec(
  waveNum: number,
  aliveCount: number,
  nextRandom: RandomSource = Math.random
): number {
  assertPositiveWaveNumber(waveNum);
  assertNonNegativeAliveCount(aliveCount);

  const baseCadence = Math.max(0.58, 1.15 - (waveNum - 1) * 0.1);
  if (aliveCount < 2) {
    return baseCadence * 0.72;
  }
  return baseCadence + sampleUnitInterval(nextRandom) * 0.4;
}

export function pickSafeSpawnPoint(
  playerFeetPos: PlanarPosition,
  spawnPoints: readonly SpawnPoint[],
  alivePositions: readonly PlanarPosition[],
  nextRandom: RandomSource = Math.random
): SpawnPoint {
  assertFinitePlanarPosition(playerFeetPos, 'playerFeetPos');

  const candidates = spawnPoints.length > 0 ? spawnPoints : DEFAULT_FALLBACK_SPAWN_POINTS;
  const farEnough: SpawnPoint[] = [];
  const farAndClear: SpawnPoint[] = [];
  let farthest = candidates[0];
  let farthestDistSq = -1;

  for (let i = 0; i < candidates.length; i++) {
    const sp = candidates[i];
    const dx = sp.x - playerFeetPos.x;
    const dz = sp.z - playerFeetPos.z;
    const distSq = dx * dx + dz * dz;

    if (distSq > farthestDistSq) {
      farthestDistSq = distSq;
      farthest = sp;
    }

    if (distSq >= MIN_SPAWN_DIST_SQ) {
      farEnough.push(sp);

      let occupied = false;
      for (let j = 0; j < alivePositions.length; j++) {
        const alive = alivePositions[j];
        const ex = alive.x - sp.x;
        const ez = alive.z - sp.z;
        if (ex * ex + ez * ez < SPAWN_OCCUPIED_RADIUS_SQ) {
          occupied = true;
          break;
        }
      }

      if (!occupied) {
        farAndClear.push(sp);
      }
    }
  }

  if (farAndClear.length > 0) {
    return cloneSpawnPoint(farAndClear[randomIndex(farAndClear.length, nextRandom)]);
  }
  if (farEnough.length > 0) {
    return cloneSpawnPoint(farEnough[randomIndex(farEnough.length, nextRandom)]);
  }
  return cloneSpawnPoint(farthest);
}
