import { tf2DesiredFovToVerticalFov } from '../constants/tf2';
import type { GraphicsQuality } from '../types';

export const SIM_TICK_RATE = 200;
export const SIM_FIXED_DT = 1 / SIM_TICK_RATE;
export const MAX_SIM_TICKS_PER_FRAME = 10;
export const MIN_FRAME_DT = 0.0005;
export const MAX_FRAME_DT = 0.05;
export const SHAKE_PITCH_AMP = 0.026;
export const SHAKE_YAW_AMP = 0.018;
export const SHAKE_ROLL_AMP = 0.03;
export const SHAKE_FREQ_HZ = 24;
export const SHAKE_TRAUMA_THRESHOLD = 0.001;

export interface EyePosition3D {
  x: number;
  y: number;
  z: number;
}

export interface TraumaShakeOffsets {
  pitch: number;
  yaw: number;
  roll: number;
}

export interface FixedStepAccumulatorStep {
  clampedDt: number;
  ticksToRun: number;
  nextAccumulatorSec: number;
  alpha: number;
  hitTickCap: boolean;
}

function assertFinite(value: number, name: string): void {
  if (!Number.isFinite(value)) {
    throw new RangeError(`${name} must be a finite number`);
  }
}

function hash1DCore(n: number): number {
  let x = (n | 0) * 374761393;
  x = (x ^ (x >> 13)) * 1274126177;
  return (((x ^ (x >> 16)) >>> 0) / 2147483648) - 1;
}

function lerpScalar(a: number, b: number, t: number): number {
  if (t <= 0) return a;
  if (t >= 1) return b;
  if (a === b) return a;
  if ((a <= 0 && b >= 0) || (a >= 0 && b <= 0)) {
    return t * b + (1 - t) * a;
  }
  return a + (b - a) * t;
}

export function hash1D(n: number): number {
  assertFinite(n, 'n');
  return hash1DCore(n);
}

export function smoothNoise1D(t: number, seed: number): number {
  assertFinite(t, 't');
  assertFinite(seed, 'seed');
  const i = Math.floor(t);
  const f = t - i;
  const u = f * f * (3 - 2 * f);
  const a = hash1DCore(i + seed * 1013);
  const b = hash1DCore(i + 1 + seed * 1013);
  return a + (b - a) * u;
}

export function computeTraumaShakeOffsets(
  trauma: number,
  elapsedSec: number,
  enabled: boolean
): TraumaShakeOffsets {
  assertFinite(trauma, 'trauma');
  assertFinite(elapsedSec, 'elapsedSec');
  const clampedTrauma = Math.max(0, Math.min(1, trauma));
  if (!enabled || clampedTrauma <= SHAKE_TRAUMA_THRESHOLD) {
    return { pitch: 0, yaw: 0, roll: 0 };
  }
  const shake = clampedTrauma * clampedTrauma;
  const t = elapsedSec * SHAKE_FREQ_HZ;
  assertFinite(t, 'elapsedSec');
  return {
    pitch: smoothNoise1D(t, 1) * SHAKE_PITCH_AMP * shake,
    yaw: smoothNoise1D(t, 2) * SHAKE_YAW_AMP * shake,
    roll: smoothNoise1D(t, 3) * SHAKE_ROLL_AMP * shake,
  };
}

export function advanceFixedStepAccumulator(
  accumulatorSec: number,
  rawFrameDtSec: number,
  isPlaying = true
): FixedStepAccumulatorStep {
  assertFinite(accumulatorSec, 'accumulatorSec');
  assertFinite(rawFrameDtSec, 'rawFrameDtSec');
  const clampedDt = Math.min(Math.max(rawFrameDtSec, MIN_FRAME_DT), MAX_FRAME_DT);
  if (!isPlaying) {
    return {
      clampedDt,
      ticksToRun: 0,
      nextAccumulatorSec: 0,
      alpha: 1,
      hitTickCap: false,
    };
  }
  const maxAccumulator = SIM_FIXED_DT * MAX_SIM_TICKS_PER_FRAME;
  const uncappedAccumulator = Math.max(0, accumulatorSec) + clampedDt;
  let nextAccumulatorSec = Math.min(uncappedAccumulator, maxAccumulator);
  let ticksToRun = 0;
  while (nextAccumulatorSec >= SIM_FIXED_DT && ticksToRun < MAX_SIM_TICKS_PER_FRAME) {
    nextAccumulatorSec -= SIM_FIXED_DT;
    ticksToRun++;
  }
  const hitTickCap =
    ticksToRun >= MAX_SIM_TICKS_PER_FRAME || uncappedAccumulator > maxAccumulator;
  const alpha = Math.max(0, Math.min(1, nextAccumulatorSec / SIM_FIXED_DT));
  return {
    clampedDt,
    ticksToRun,
    nextAccumulatorSec,
    alpha,
    hitTickCap,
  };
}

export function interpolateEyePosition(
  prev: EyePosition3D,
  curr: EyePosition3D,
  alpha: number
): EyePosition3D {
  assertFinite(prev.x, 'prev.x');
  assertFinite(prev.y, 'prev.y');
  assertFinite(prev.z, 'prev.z');
  assertFinite(curr.x, 'curr.x');
  assertFinite(curr.y, 'curr.y');
  assertFinite(curr.z, 'curr.z');
  assertFinite(alpha, 'alpha');
  const t = Math.max(0, Math.min(1, alpha));
  return {
    x: lerpScalar(prev.x, curr.x, t),
    y: lerpScalar(prev.y, curr.y, t),
    z: lerpScalar(prev.z, curr.z, t),
  };
}

export function computeQualityPixelRatio(
  quality: GraphicsQuality,
  devicePixelRatio: number
): number {
  assertFinite(devicePixelRatio, 'devicePixelRatio');
  const dpr = devicePixelRatio > 0 ? devicePixelRatio : 1;
  if (quality === 'fast') return 1;
  if (quality === 'balanced') return Math.min(dpr, 1.25);
  return Math.min(dpr, 1.5);
}

export function computeHorizontalFovDeg(fovDesired: number, aspect: number): number {
  assertFinite(fovDesired, 'fovDesired');
  assertFinite(aspect, 'aspect');
  if (fovDesired <= 0 || fovDesired >= 180) {
    throw new RangeError('fovDesired must be strictly between 0 and 180');
  }
  if (aspect <= 0) {
    throw new RangeError('aspect must be greater than 0');
  }
  const verticalFovDeg = tf2DesiredFovToVerticalFov(fovDesired);
  const halfVerticalRad = (verticalFovDeg * Math.PI) / 360;
  return (2 * Math.atan(Math.tan(halfVerticalRad) * aspect) * 180) / Math.PI;
}
