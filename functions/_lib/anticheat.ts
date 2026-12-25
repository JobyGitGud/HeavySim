import { TF2 } from '../../src/constants/tf2';
import { sha256Hex } from './crypto';
import { analyzeInputKinematics } from './inputKinematics';
import type { RunSubmissionPayload, WaveCheckpoint } from './types';

export const CURRENT_SIM_VERSION = 'sim-2026-12-v1';
export const CURRENT_MAP_VERSION = 'arena-v1';
const MAX_WAVE = 250;

export function generateRunSeed(): number {
  const buf = new Uint32Array(1);
  crypto.getRandomValues(buf);
  return buf[0] >>> 0;
}

export interface AntiCheatVerdict {
  trustStatus: 'verified' | 'flagged';
  flagReasons: string[];
  riskScore: number;
  signals: Record<string, number>;
  normalized: {
    wave: number;
    kills: number;
    score: number;
    totalDamage: number;
    shotsFired: number;
    shotsHit: number;
    accuracyPct: number;
    bestStreak: number;
    durationSec: number;
    avgDps: number;
    checkpoints: WaveCheckpoint[];
  };
}

export function waveEnemyCount(wave: number): number {
  if (wave <= 1) return 6;
  if (wave === 2) return 8;
  if (wave === 3) return 10;
  if (wave === 4) return 12;
  return Math.round(11 + (wave - 3) * 2.2);
}

export function cumulativeWaveEnemies(upToWave: number): number {
  let total = 0;
  for (let w = 1; w <= upToWave; w++) {
    total += waveEnemyCount(w);
  }
  return total;
}

export async function computeRunDigest(
  nonce: string,
  stats: {
    wave: number;
    kills: number;
    score: number;
    totalDamage: number;
    shotsFired: number;
    shotsHit: number;
    bestStreak: number;
    durationSec: number;
    checkpoints: WaveCheckpoint[];
  }
): Promise<string> {
  const cpStr = stats.checkpoints
    .map(
      (c) =>
        `${c.wave}:${Math.round(c.elapsedSec * 10)}:${c.kills}:${Math.round(c.damage)}:${c.shotsFired}:${c.shotsHit}`
    )
    .join('|');
  const canonical = [
    'hs_v1',
    nonce,
    stats.wave,
    stats.kills,
    stats.score,
    Math.round(stats.totalDamage),
    stats.shotsFired,
    stats.shotsHit,
    stats.bestStreak,
    Math.round(stats.durationSec * 10),
    cpStr,
  ].join('#');
  return sha256Hex(canonical);
}

function boundedNumber(value: unknown, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return min;
  return Math.max(min, Math.min(max, value));
}

function toBoundedInt(value: unknown, min: number, max: number): number {
  return Math.round(boundedNumber(value, min, max));
}

function sanitizeCheckpoints(raw: unknown): WaveCheckpoint[] {
  if (!Array.isArray(raw)) return [];
  const list: WaveCheckpoint[] = [];
  for (let i = 0; i < Math.min(raw.length, MAX_WAVE); i++) {
    const item = raw[i] as WaveCheckpoint | null;
    if (!item || typeof item !== 'object') continue;
    if (
      !Number.isSafeInteger(item.wave) ||
      item.elapsedSec !== boundedNumber(item.elapsedSec, 0, 86400) ||
      item.kills !== toBoundedInt(item.kills, 0, 50000) ||
      item.damage !== boundedNumber(item.damage, 0, 50000000) ||
      item.shotsFired !== toBoundedInt(item.shotsFired, 0, 5000000) ||
      item.shotsHit !== toBoundedInt(item.shotsHit, 0, 5000000)
    ) continue;
    list.push({
      wave: item.wave,
      elapsedSec: Math.round(item.elapsedSec * 10) / 10,
      kills: item.kills,
      damage: Math.round(item.damage),
      shotsFired: item.shotsFired,
      shotsHit: item.shotsHit,
    });
  }
  return list;
}

function matchesVersion(value: unknown, expected?: string | null): boolean {
  if (value === undefined) return true;
  return typeof value === 'string' && value.length <= 64 && value.trim().length > 0 &&
    (expected == null || value === expected);
}

export async function evaluateRunAntiCheat(
  payload: RunSubmissionPayload,
  sessionContext: {
    nonce: string;
    serverElapsedSec: number;
    runSeed?: number | null;
    simVersion?: string | null;
    mapVersion?: string | null;
  }
): Promise<AntiCheatVerdict> {
  const flags: string[] = [];
  const signals: Record<string, number> = {};

  const wave = toBoundedInt(payload.wave, 1, 500);
  const kills = toBoundedInt(payload.kills, 0, 50000);
  const score = toBoundedInt(payload.score, 0, 20000000);
  const totalDamage = toBoundedInt(payload.totalDamage, 0, 50000000);
  const shotsFired = toBoundedInt(payload.shotsFired, 0, 5000000);
  const shotsHit = toBoundedInt(payload.shotsHit, 0, 5000000);
  const bestStreak = toBoundedInt(payload.bestStreak, 0, 50000);
  const durationSec = Math.round(boundedNumber(payload.durationSec, 0, 86400) * 10) / 10;
  const checkpoints = sanitizeCheckpoints(payload.checkpoints);

  const accuracyPct =
    shotsFired > 0 ? Math.round((Math.min(shotsHit, shotsFired) / shotsFired) * 1000) / 10 : 0;
  const avgDps = durationSec > 0.5 ? Math.round((totalDamage / durationSec) * 10) / 10 : 0;

  if (!Number.isSafeInteger(payload.wave) || payload.wave < 1) {
    flags.push('wave_out_of_range');
  }

  if (wave > MAX_WAVE) {
    flags.push('wave_exceeds_ceiling');
  }

  if (
    payload.kills !== kills ||
    payload.score !== score ||
    payload.totalDamage !== boundedNumber(payload.totalDamage, 0, 50000000) ||
    payload.shotsFired !== shotsFired ||
    payload.shotsHit !== shotsHit ||
    payload.bestStreak !== bestStreak
  ) {
    flags.push('run_stats_invalid');
  }

  if (!Array.isArray(payload.checkpoints) || checkpoints.length !== payload.checkpoints.length) {
    flags.push('checkpoint_invalid');
  }

  if (payload.durationSec !== boundedNumber(payload.durationSec, 0, 86400)) {
    flags.push('duration_invalid');
  }

  if (shotsHit > shotsFired) {
    flags.push('hits_exceed_shots');
  }

  if (bestStreak > kills) {
    flags.push('streak_exceeds_kills');
  }

  const prevWaveEnemies = wave > 1 ? cumulativeWaveEnemies(wave - 1) : 0;
  const maxWaveEnemies = cumulativeWaveEnemies(wave);
  const minRequiredKills = wave > 1 ? Math.floor(prevWaveEnemies * 0.9) : 0;

  if (kills < minRequiredKills) {
    flags.push('kills_below_wave_minimum');
  }

  if (kills > maxWaveEnemies + 2) {
    flags.push('kills_exceed_wave_maximum');
  }

  if (score > kills * 260) {
    flags.push('score_exceeds_kill_maximum');
  }

  const maxAllowedDamage = Math.ceil(shotsHit * 14.5 + 30);
  if (totalDamage > maxAllowedDamage) {
    flags.push('damage_per_hit_exceeded');
  }

  const maxVolleys = 1 + Math.ceil((durationSec + 0.05) / TF2.MINIGUN_FIRE_INTERVAL);
  const maxDamagePerVolley = TF2.MINIGUN_BULLETS_PER_SHOT * TF2.MINIGUN_BASE_DAMAGE * TF2.MINIGUN_MAX_RAMPUP;
  if (totalDamage > Math.round(maxVolleys * maxDamagePerVolley)) {
    flags.push('damage_rate_exceeded');
  }

  if (kills > 0 && totalDamage < kills * 75) {
    flags.push('damage_below_kills_minimum');
  }

  const maxAllowedShots = Math.ceil((durationSec + 2.5) * 46);
  if (shotsFired > maxAllowedShots) {
    flags.push('fire_rate_exceeded');
  }

  const minWaveDuration = (wave - 1) * 3.8 + kills * 0.22;
  if (durationSec < minWaveDuration) {
    flags.push('duration_too_short_for_wave');
  }

  if (durationSec > sessionContext.serverElapsedSec + 10) {
    flags.push('client_duration_exceeds_server_clock');
  }

  if (wave > 1 && sessionContext.serverElapsedSec < (wave - 1) * 3.6) {
    flags.push('server_clock_too_short_for_wave');
  }

  if (sessionContext.serverElapsedSec > 6 * 60 * 60) {
    flags.push('run_session_expired');
  }

  if (wave > 1 && checkpoints.length < wave - 1) {
    flags.push('missing_wave_checkpoints');
  }

  let prevElapsed = 0;
  let prevKills = 0;
  let prevDamage = 0;
  let prevShots = 0;
  let prevHits = 0;
  for (let i = 0; i < checkpoints.length; i++) {
    const cp = checkpoints[i];
    if (cp.wave !== i + 1 || cp.wave > wave) {
      flags.push('checkpoint_wave_mismatch');
      break;
    }
    if (
      cp.elapsedSec < prevElapsed ||
      cp.kills < prevKills ||
      cp.damage < prevDamage ||
      cp.shotsFired < prevShots ||
      cp.shotsHit < prevHits ||
      cp.shotsHit - prevHits > cp.shotsFired - prevShots
    ) {
      flags.push('checkpoint_order_invalid');
      break;
    }
    const waveDeltaKills = cp.kills - prevKills;
    const waveDeltaHits = cp.shotsHit - prevHits;
    const waveDeltaDmg = cp.damage - prevDamage;
    const waveDeltaTime = cp.elapsedSec - prevElapsed;
    const expectedWaveEnemies = waveEnemyCount(cp.wave);
    if (waveDeltaKills !== expectedWaveEnemies) {
      flags.push('checkpoint_wave_kills_mismatch');
      break;
    }
    if (waveDeltaDmg > Math.ceil(waveDeltaHits * 14.5 + 35)) {
      flags.push('checkpoint_damage_per_hit_exceeded');
      break;
    }
    if (cp.wave > 1 && waveDeltaTime < 1.5) {
      flags.push('checkpoint_wave_duration_too_short');
      break;
    }
    prevElapsed = cp.elapsedSec;
    prevKills = cp.kills;
    prevDamage = cp.damage;
    prevShots = cp.shotsFired;
    prevHits = cp.shotsHit;
  }

  if (checkpoints.length > 0) {
    const lastCp = checkpoints[checkpoints.length - 1];
    if (
      lastCp.kills > kills ||
      lastCp.damage > totalDamage + 5 ||
      lastCp.elapsedSec > durationSec + 1 ||
      lastCp.shotsFired > shotsFired ||
      lastCp.shotsHit > shotsHit ||
      shotsHit - lastCp.shotsHit > shotsFired - lastCp.shotsFired
    ) {
      flags.push('checkpoint_exceeds_final_stats');
    }
  }

  if (!payload.digest || typeof payload.digest !== 'string') {
    flags.push('missing_telemetry_digest');
  } else {
    const expectedDigest = await computeRunDigest(sessionContext.nonce, {
      wave,
      kills,
      score,
      totalDamage,
      shotsFired,
      shotsHit,
      bestStreak,
      durationSec,
      checkpoints,
    });
    if (payload.digest !== expectedDigest) {
      flags.push('telemetry_digest_mismatch');
    }
  }

  if (payload.runSeed !== undefined) {
    const seed = payload.runSeed;
    const valid = Number.isInteger(seed) && seed >= 0 && seed <= 0xffffffff;
    if (!valid || (sessionContext.runSeed != null && seed !== sessionContext.runSeed)) {
      flags.push('run_seed_mismatch');
      signals.seedMatched = 0;
    } else if (sessionContext.runSeed != null) {
      signals.seedMatched = 1;
    }
  }
  if (!matchesVersion(payload.simVersion, sessionContext.simVersion)) flags.push('sim_version_mismatch');
  if (!matchesVersion(payload.mapVersion, sessionContext.mapVersion)) flags.push('map_version_mismatch');

  const kinematics = analyzeInputKinematics(payload, {
    serverElapsedSec: sessionContext.serverElapsedSec,
    durationSec,
  });
  Object.assign(signals, kinematics.signals);
  flags.push(...kinematics.flags);
  const riskScore = Math.min(100, kinematics.riskScore + (signals.seedMatched === 0 ? 50 : 0));

  return {
    trustStatus: flags.length === 0 ? 'verified' : 'flagged',
    flagReasons: flags,
    riskScore,
    signals,
    normalized: {
      wave,
      kills,
      score,
      totalDamage,
      shotsFired,
      shotsHit,
      accuracyPct,
      bestStreak,
      durationSec,
      avgDps,
      checkpoints,
    },
  };
}
