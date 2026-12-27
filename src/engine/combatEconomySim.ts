import { TF2, computeMinigunBulletDamage } from '../constants/tf2';
import type { EnemyClassId } from '../types';

export const ENEMY_KILL_SCORES: Readonly<Record<EnemyClassId, number>> = Object.freeze({
  scout: 100,
  soldier: 175,
  pyro: 150,
  demoman: 160,
  heavy: 260,
  medic: 185,
});

export const DPS_WINDOW_SEC = 2.5;
export const TRAUMA_DECAY_PER_SEC = 1.85;
export const WAVE_CLEAR_HEAL_TARGET = TF2.MAX_HP;

const LANDING_TRAUMA_DIVISOR = 1200;
const LANDING_TRAUMA_CAP = 0.24;
const FIRING_TRAUMA_FLOOR = 0.14;
const DAMAGE_TRAUMA_BASE = 0.16;
const DAMAGE_TRAUMA_DIVISOR = 90;
const DAMAGE_TRAUMA_CAP = 0.62;

export interface DamageSample {
  time: number;
  amount: number;
}

export interface WaveCheckpointRecord {
  wave: number;
  elapsedSec: number;
  kills: number;
  damage: number;
  shotsFired: number;
  shotsHit: number;
}

export interface CombatEconomyState {
  hp: number;
  alive: boolean;
  cameraTrauma: number;
  runDurationSec: number;
  kills: number;
  killstreak: number;
  bestStreak: number;
  score: number;
  totalDamage: number;
  shotsFired: number;
  shotsHit: number;
  recentDamageSamples: DamageSample[];
  waveCheckpoints: WaveCheckpointRecord[];
}

export interface CombatEconomySnapshot {
  hp: number;
  alive: boolean;
  cameraTrauma: number;
  runDurationSec: number;
  kills: number;
  killstreak: number;
  bestStreak: number;
  score: number;
  totalDamage: number;
  shotsFired: number;
  shotsHit: number;
  recentDamageSamples: DamageSample[];
  waveCheckpoints: WaveCheckpointRecord[];
}

export interface BulletOutcomeInput {
  hit: boolean;
  damage?: number;
  distanceHU?: number;
  fireRampFraction?: number;
  killed?: boolean;
  enemyClass?: EnemyClassId;
}

export interface HealResult {
  state: CombatEconomyState;
  healed: number;
}

export interface DamageTakenResult {
  state: CombatEconomyState;
  damageApplied: number;
  died: boolean;
  traumaAdded: number;
}

export interface BulletOutcomeResult {
  state: CombatEconomyState;
  damage: number;
  healed: number;
  scoreAdded: number;
}

export interface WaveClearResult {
  state: CombatEconomyState;
  checkpoint: WaveCheckpointRecord;
  healed: number;
}

function assertFiniteRange(value: number, name: string, min: number, max = Infinity): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max) {
    throw new RangeError(`${name} must be a finite number in [${min}, ${max}]`);
  }
  return value === 0 ? 0 : value;
}

function assertNonNegativeInteger(value: number, name: string, min = 0): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < min) {
    throw new RangeError(`${name} must be an integer >= ${min}`);
  }
  return value;
}

function assertBoolean(value: unknown, name: string): boolean {
  if (typeof value !== 'boolean') {
    throw new RangeError(`${name} must be a boolean`);
  }
  return value;
}

function isEnemyClassId(value: unknown): value is EnemyClassId {
  return typeof value === 'string' && Object.prototype.hasOwnProperty.call(ENEMY_KILL_SCORES, value);
}

function roundTenth(value: number): number {
  return Math.round(value * 10) / 10;
}

function cloneAndValidateSamples(
  rawSamples: unknown,
  runDurationSec: number
): DamageSample[] {
  if (!Array.isArray(rawSamples)) {
    throw new RangeError('recentDamageSamples must be an array');
  }
  const cloned: DamageSample[] = [];
  let prevTime = 0;
  for (let i = 0; i < rawSamples.length; i++) {
    const entry = rawSamples[i] as Record<string, unknown> | null;
    if (!entry || typeof entry !== 'object') {
      throw new RangeError(`recentDamageSamples[${i}] must be an object`);
    }
    const time = assertFiniteRange(entry.time as number, `recentDamageSamples[${i}].time`, 0, runDurationSec);
    if (time < prevTime) {
      throw new RangeError(`recentDamageSamples[${i}].time must be non-decreasing`);
    }
    const amount = assertFiniteRange(entry.amount as number, `recentDamageSamples[${i}].amount`, 0);
    prevTime = time;
    cloned.push({ time, amount });
  }
  return cloned;
}

function cloneAndValidateCheckpoints(
  rawCheckpoints: unknown,
  stateKills: number,
  stateTotalDamage: number,
  stateShotsFired: number,
  stateShotsHit: number,
  runDurationSec: number
): WaveCheckpointRecord[] {
  if (!Array.isArray(rawCheckpoints)) {
    throw new RangeError('waveCheckpoints must be an array');
  }
  const maxElapsed = roundTenth(runDurationSec);
  const maxDamage = Math.round(stateTotalDamage);
  const cloned: WaveCheckpointRecord[] = [];
  let prevWave = 0;
  let prevElapsed = 0;
  let prevKills = 0;
  let prevDamage = 0;
  let prevShotsFired = 0;
  let prevShotsHit = 0;

  for (let i = 0; i < rawCheckpoints.length; i++) {
    const entry = rawCheckpoints[i] as Record<string, unknown> | null;
    if (!entry || typeof entry !== 'object') {
      throw new RangeError(`waveCheckpoints[${i}] must be an object`);
    }
    const wave = assertNonNegativeInteger(entry.wave as number, `waveCheckpoints[${i}].wave`, 1);
    if (wave <= prevWave) {
      throw new RangeError(`waveCheckpoints[${i}].wave must strictly increase`);
    }
    const elapsedSec = assertFiniteRange(
      entry.elapsedSec as number,
      `waveCheckpoints[${i}].elapsedSec`,
      prevElapsed,
      maxElapsed
    );
    const kills = assertNonNegativeInteger(entry.kills as number, `waveCheckpoints[${i}].kills`, prevKills);
    if (kills > stateKills) {
      throw new RangeError(`waveCheckpoints[${i}].kills exceeds total kills`);
    }
    const damage = assertNonNegativeInteger(entry.damage as number, `waveCheckpoints[${i}].damage`, prevDamage);
    if (damage > maxDamage) {
      throw new RangeError(`waveCheckpoints[${i}].damage exceeds total damage`);
    }
    const shotsFired = assertNonNegativeInteger(
      entry.shotsFired as number,
      `waveCheckpoints[${i}].shotsFired`,
      prevShotsFired
    );
    if (shotsFired > stateShotsFired) {
      throw new RangeError(`waveCheckpoints[${i}].shotsFired exceeds total shotsFired`);
    }
    const shotsHit = assertNonNegativeInteger(
      entry.shotsHit as number,
      `waveCheckpoints[${i}].shotsHit`,
      prevShotsHit
    );
    if (shotsHit > shotsFired || shotsHit > stateShotsHit) {
      throw new RangeError(`waveCheckpoints[${i}].shotsHit exceeds shotsFired or total shotsHit`);
    }

    prevWave = wave;
    prevElapsed = elapsedSec;
    prevKills = kills;
    prevDamage = damage;
    prevShotsFired = shotsFired;
    prevShotsHit = shotsHit;
    cloned.push({ wave, elapsedSec, kills, damage, shotsFired, shotsHit });
  }
  return cloned;
}

function validateAndCloneState(raw: CombatEconomyState | CombatEconomySnapshot): CombatEconomyState {
  if (!raw || typeof raw !== 'object') {
    throw new RangeError('CombatEconomyState must be an object');
  }
  const hp = assertFiniteRange(raw.hp, 'hp', 0, TF2.MAX_OVERHEAL_HP);
  const alive = assertBoolean(raw.alive, 'alive');
  if (alive !== (hp > 0)) {
    throw new RangeError('alive must match hp > 0');
  }
  const cameraTrauma = assertFiniteRange(raw.cameraTrauma, 'cameraTrauma', 0, 1);
  const runDurationSec = assertFiniteRange(raw.runDurationSec, 'runDurationSec', 0);
  const kills = assertNonNegativeInteger(raw.kills, 'kills');
  const killstreak = assertNonNegativeInteger(raw.killstreak, 'killstreak');
  const bestStreak = assertNonNegativeInteger(raw.bestStreak, 'bestStreak');
  if (killstreak > kills) {
    throw new RangeError('killstreak cannot exceed kills');
  }
  if (bestStreak < killstreak || bestStreak > kills) {
    throw new RangeError('bestStreak must be between killstreak and kills');
  }
  const score = assertNonNegativeInteger(raw.score, 'score');
  const totalDamage = assertFiniteRange(raw.totalDamage, 'totalDamage', 0);
  const shotsFired = assertNonNegativeInteger(raw.shotsFired, 'shotsFired');
  const shotsHit = assertNonNegativeInteger(raw.shotsHit, 'shotsHit');
  if (shotsHit > shotsFired) {
    throw new RangeError('shotsHit cannot exceed shotsFired');
  }
  const recentDamageSamples = cloneAndValidateSamples(raw.recentDamageSamples, runDurationSec);
  const waveCheckpoints = cloneAndValidateCheckpoints(
    raw.waveCheckpoints,
    kills,
    totalDamage,
    shotsFired,
    shotsHit,
    runDurationSec
  );

  return {
    hp,
    alive,
    cameraTrauma,
    runDurationSec,
    kills,
    killstreak,
    bestStreak,
    score,
    totalDamage,
    shotsFired,
    shotsHit,
    recentDamageSamples,
    waveCheckpoints,
  };
}

function resolveBulletDamage(outcome: BulletOutcomeInput): number {
  if (outcome.damage !== undefined) {
    return assertFiniteRange(outcome.damage, 'outcome.damage', 0);
  }
  if (outcome.distanceHU === undefined || outcome.fireRampFraction === undefined) {
    throw new RangeError('Hit outcome requires either damage or both distanceHU and fireRampFraction');
  }
  const distanceHU = assertFiniteRange(outcome.distanceHU, 'outcome.distanceHU', 0);
  const fireRampFraction = assertFiniteRange(outcome.fireRampFraction, 'outcome.fireRampFraction', 0, 1);
  return computeMinigunBulletDamage(distanceHU, fireRampFraction);
}

export function createInitialCombatEconomyState(): CombatEconomyState {
  return {
    hp: TF2.MAX_HP,
    alive: true,
    cameraTrauma: 0,
    runDurationSec: 0,
    kills: 0,
    killstreak: 0,
    bestStreak: 0,
    score: 0,
    totalDamage: 0,
    shotsFired: 0,
    shotsHit: 0,
    recentDamageSamples: [],
    waveCheckpoints: [],
  };
}

export function applyPlayerHeal(
  state: CombatEconomyState,
  amount: number,
  cap: number
): HealResult {
  const next = validateAndCloneState(state);
  const normalizedAmount = assertFiniteRange(amount, 'amount', 0);
  const normalizedCap = assertFiniteRange(cap, 'cap', 0, TF2.MAX_OVERHEAL_HP);

  if (!next.alive || next.hp <= 0 || normalizedAmount === 0 || next.hp >= normalizedCap) {
    return { state: next, healed: 0 };
  }

  const nextHp = Math.min(normalizedCap, next.hp + normalizedAmount);
  const healed = nextHp - next.hp;
  next.hp = nextHp;
  return { state: next, healed };
}

export function applyPlayerDamageTaken(
  state: CombatEconomyState,
  amount: number
): DamageTakenResult {
  const next = validateAndCloneState(state);
  const normalizedAmount = assertFiniteRange(amount, 'amount', 0);

  if (!next.alive || next.hp <= 0 || normalizedAmount === 0) {
    return { state: next, damageApplied: 0, died: false, traumaAdded: 0 };
  }

  const nextHp = Math.max(0, next.hp - normalizedAmount);
  const damageApplied = next.hp - nextHp;
  const died = nextHp === 0;
  const traumaDelta = Math.min(
    DAMAGE_TRAUMA_CAP,
    DAMAGE_TRAUMA_BASE + normalizedAmount / DAMAGE_TRAUMA_DIVISOR
  );
  const nextTrauma = Math.min(1, next.cameraTrauma + traumaDelta);
  const traumaAdded = nextTrauma - next.cameraTrauma;

  next.hp = nextHp;
  next.alive = !died;
  next.cameraTrauma = nextTrauma;

  return { state: next, damageApplied, died, traumaAdded };
}

export function applyPlayerBulletOutcome(
  state: CombatEconomyState,
  outcome: BulletOutcomeInput
): BulletOutcomeResult {
  const next = validateAndCloneState(state);
  if (!outcome || typeof outcome !== 'object') {
    throw new RangeError('outcome must be an object');
  }
  const hit = assertBoolean(outcome.hit, 'outcome.hit');
  const killed = outcome.killed === undefined ? false : assertBoolean(outcome.killed, 'outcome.killed');

  if (!hit) {
    if (killed) {
      throw new RangeError('outcome.killed cannot be true when outcome.hit is false');
    }
    if (!next.alive) {
      return { state: next, damage: 0, healed: 0, scoreAdded: 0 };
    }
    next.shotsFired += 1;
    return { state: next, damage: 0, healed: 0, scoreAdded: 0 };
  }

  const damage = resolveBulletDamage(outcome);
  if (killed && !isEnemyClassId(outcome.enemyClass)) {
    throw new RangeError('outcome.enemyClass must be a valid EnemyClassId when outcome.killed is true');
  }

  if (!next.alive) {
    return { state: next, damage: 0, healed: 0, scoreAdded: 0 };
  }

  next.shotsFired += 1;
  next.shotsHit += 1;
  next.totalDamage += damage;
  next.recentDamageSamples.push({ time: next.runDurationSec, amount: damage });

  let healedTotal = 0;
  const hitHeal = applyPlayerHeal(next, TF2.HEAL_ON_HIT_PER_BULLET, TF2.MAX_OVERHEAL_HP);
  next.hp = hitHeal.state.hp;
  healedTotal += hitHeal.healed;

  let scoreAdded = 0;
  if (killed && outcome.enemyClass) {
    next.kills += 1;
    next.killstreak += 1;
    if (next.killstreak > next.bestStreak) {
      next.bestStreak = next.killstreak;
    }
    scoreAdded = ENEMY_KILL_SCORES[outcome.enemyClass];
    next.score += scoreAdded;

    const killHeal = applyPlayerHeal(next, TF2.HEAL_ON_KILL, TF2.MAX_OVERHEAL_HP);
    next.hp = killHeal.state.hp;
    healedTotal += killHeal.healed;
  }

  return { state: next, damage, healed: healedTotal, scoreAdded };
}

export function stepCombatEconomyTick(
  state: CombatEconomyState,
  dt: number,
  isFiring = false,
  landedSpeed = 0
): CombatEconomyState {
  const next = validateAndCloneState(state);
  const normalizedDt = assertFiniteRange(dt, 'dt', 0);
  assertBoolean(isFiring, 'isFiring');
  const normalizedLandedSpeed = assertFiniteRange(landedSpeed, 'landedSpeed', 0);

  next.runDurationSec += normalizedDt;

  if (next.hp > TF2.MAX_HP) {
    next.hp = Math.max(TF2.MAX_HP, next.hp - TF2.OVERHEAL_DECAY_PER_SEC * normalizedDt);
  }

  if (normalizedLandedSpeed > 0) {
    const landingTrauma = Math.min(LANDING_TRAUMA_CAP, normalizedLandedSpeed / LANDING_TRAUMA_DIVISOR);
    next.cameraTrauma = Math.min(1, next.cameraTrauma + landingTrauma);
  }
  if (isFiring) {
    next.cameraTrauma = Math.max(next.cameraTrauma, FIRING_TRAUMA_FLOOR);
  }
  next.cameraTrauma = Math.max(0, next.cameraTrauma - TRAUMA_DECAY_PER_SEC * normalizedDt);

  const cutoff = next.runDurationSec - DPS_WINDOW_SEC;
  const retainedSamples: DamageSample[] = [];
  for (let i = 0; i < next.recentDamageSamples.length; i++) {
    const sample = next.recentDamageSamples[i];
    if (sample.time >= cutoff) {
      retainedSamples.push(sample);
    }
  }
  next.recentDamageSamples = retainedSamples;

  return next;
}

export function recordWaveClearCheckpoint(
  state: CombatEconomyState,
  wave: number
): WaveClearResult {
  const next = validateAndCloneState(state);
  assertNonNegativeInteger(wave, 'wave', 1);
  if (next.waveCheckpoints.length > 0) {
    const prevWave = next.waveCheckpoints[next.waveCheckpoints.length - 1].wave;
    if (wave <= prevWave) {
      throw new RangeError(`wave (${wave}) must be greater than previous checkpoint wave (${prevWave})`);
    }
  }

  const checkpoint: WaveCheckpointRecord = {
    wave,
    elapsedSec: roundTenth(next.runDurationSec),
    kills: next.kills,
    damage: Math.round(next.totalDamage),
    shotsFired: next.shotsFired,
    shotsHit: next.shotsHit,
  };
  next.waveCheckpoints.push(checkpoint);

  const healResult = applyPlayerHeal(next, WAVE_CLEAR_HEAL_TARGET, TF2.MAX_HP);
  return {
    state: healResult.state,
    checkpoint: { ...checkpoint },
    healed: healResult.healed,
  };
}

export function computeRollingDps(state: CombatEconomyState): number {
  const validated = validateAndCloneState(state);
  if (validated.recentDamageSamples.length === 0) {
    return 0;
  }
  const cutoff = validated.runDurationSec - DPS_WINDOW_SEC;
  let sum = 0;
  for (let i = 0; i < validated.recentDamageSamples.length; i++) {
    const sample = validated.recentDamageSamples[i];
    if (sample.time >= cutoff) {
      sum += sample.amount;
    }
  }
  return sum / DPS_WINDOW_SEC;
}

export function computeAccuracyPct(state: CombatEconomyState): number {
  const validated = validateAndCloneState(state);
  if (validated.shotsFired === 0) {
    return 0;
  }
  return (validated.shotsHit / validated.shotsFired) * 100;
}

export function captureCombatEconomySnapshot(state: CombatEconomyState): CombatEconomySnapshot {
  return validateAndCloneState(state);
}

export function restoreCombatEconomySnapshot(snapshot: CombatEconomySnapshot): CombatEconomyState {
  return validateAndCloneState(snapshot);
}
