import type { InputSampleEntry, KinematicsSummary } from './types';

export const SIM_TICK_RATE_HZ = 200;
export const BUTTON_FIRE = 1;
export const BUTTON_ALT = 2;
export const BUTTON_JUMP = 4;

const RAD_TO_DEG = 180 / Math.PI;
const MAX_INPUT_SAMPLES = 24000;
const MAX_SUMMARY_ARRAY = 2000;

const SNAP_MIN_DEG = 12;
const SNAP_FLANK_TICKS = 3;
const SNAP_FLANK_MAX_DEG = 1.2;
const SNAP_FLANK_MAX_RATIO = 0.08;
const SNAP_BACK_MIN_DOT = -0.88;
const SNAP_BACK_MAG_TOLERANCE_DEG = 2.5;
const SNAP_FLAG_MIN_COUNT = 3;

const REACTION_FLOOR_MS = 95;
const REACTION_MIN_SAMPLES = 5;
const REACTION_MIN_SUBFLOOR_COUNT = 4;
const REACTION_MIN_SUBFLOOR_RATIO = 0.6;
const REACTION_SEARCH_TICKS = 80;
const REACTION_PRE_TICKS = 4;

const AIM_WINDOW_STEPS = 25;
const AIM_MIN_WINDOW_SPEED_DPS = 25;
const AIM_CONST_VEL_MAX_CV = 0.018;
const AIM_CONST_VEL_MAX_HEADING_DEG = 0.3;
const AIM_SMOOTH_LOCK_MAX_CV = 0.08;
const AIM_SMOOTH_LOCK_MAX_NORM_JERK = 0.015;
const AIM_SMOOTH_LOCK_MAX_HEADING_DEG = 2.0;
const AIM_ROBOTIC_MIN_WINDOWS = 3;
const AIM_ROBOTIC_MIN_RATIO = 0.25;
const AIM_ROBOTIC_ABS_WINDOWS = 5;

const CADENCE_WINDOW_LEN = 8;
const CADENCE_MACRO_MAX_STD_MS = 3.5;
const CADENCE_MACRO_MAX_CV = 0.025;
const CADENCE_RAPID_MAX_MEAN_MS = 35;
const CADENCE_RAPID_MAX_STD_MS = 5.0;
const MICRO_FIRE_PULSE_MAX_MS = 10;
const MICRO_FIRE_PULSE_MIN_COUNT = 6;

const TIME_DILATION_MAX_WALL_RATIO = 1.12;
const TIME_DILATION_WALL_SLACK_SEC = 4;
const TIME_DILATION_MIN_SIM_SEC = 5;
const TIME_DILATION_DURATION_REL_TOL = 0.15;
const TIME_DILATION_DURATION_ABS_TOL = 4;
const TIME_DILATION_ACTIVE_SLOW_RATIO = 0.72;
const TIME_DILATION_MIN_TICK_HZ = 180;
const TIME_DILATION_MAX_TICK_HZ = 220;

export interface InputKinematicsAnalysis {
  flags: string[];
  riskScore: number;
  signals: Record<string, number>;
}

export interface KinematicsAnalysisContext {
  serverElapsedSec?: number;
  durationSec?: number;
}

interface SanitizedSample {
  tick: number;
  yaw: number;
  pitch: number;
  buttons: number;
  targetEvent: boolean;
  reactionMs: number | null;
}

interface AngularStep {
  tick: number;
  dtTicks: number;
  dyawEffDeg: number;
  dpitchDeg: number;
  stepDeg: number;
}

function round3(value: number): number {
  return Math.round(value * 1000) / 1000;
}

function wrapAngleRad(deltaRad: number): number {
  let d = deltaRad;
  while (d > Math.PI) d -= Math.PI * 2;
  while (d < -Math.PI) d += Math.PI * 2;
  return d;
}

function sanitizeSamples(raw: InputSampleEntry[] | undefined): SanitizedSample[] {
  if (!Array.isArray(raw) || raw.length === 0) return [];
  const cap = Math.min(raw.length, MAX_INPUT_SAMPLES);
  const out: SanitizedSample[] = [];
  for (let i = 0; i < cap; i++) {
    const item = raw[i];
    if (!item || typeof item !== 'object') continue;
    let tick: number;
    let yaw: number;
    let pitch: number;
    let buttons: number;
    let targetEvent = false;
    let rawReaction = NaN;

    if (Array.isArray(item)) {
      if (item.length < 4) continue;
      tick = Number(item[0]);
      yaw = Number(item[1]);
      pitch = Number(item[2]);
      buttons = Number(item[3]);
    } else {
      tick = Number(item.tick);
      yaw = Number(item.yaw);
      pitch = Number(item.pitch);
      buttons = Number(item.buttons);
      targetEvent = Boolean(item.targetEvent);
      rawReaction = item.reactionMs !== undefined ? Number(item.reactionMs) : NaN;
    }

    if (
      !Number.isFinite(tick) ||
      !Number.isFinite(yaw) ||
      !Number.isFinite(pitch) ||
      !Number.isFinite(buttons)
    ) {
      continue;
    }
    const reactionMs =
      Number.isFinite(rawReaction) && rawReaction >= 0 && rawReaction <= 2000 ? rawReaction : null;
    out.push({
      tick: Math.round(tick),
      yaw,
      pitch: Math.max(-Math.PI / 2, Math.min(Math.PI / 2, pitch)),
      buttons: Math.trunc(buttons) & 0xffff,
      targetEvent,
      reactionMs,
    });
  }
  let sorted = true;
  for (let i = 1; i < out.length; i++) {
    if (out[i].tick < out[i - 1].tick) {
      sorted = false;
      break;
    }
  }
  if (!sorted) {
    out.sort((a, b) => a.tick - b.tick);
  }
  const deduped: SanitizedSample[] = [];
  for (let i = 0; i < out.length; i++) {
    if (deduped.length > 0 && out[i].tick === deduped[deduped.length - 1].tick) {
      deduped[deduped.length - 1] = out[i];
    } else {
      deduped.push(out[i]);
    }
  }
  return deduped;
}

function sanitizeNumberArray(raw: unknown, min: number, max: number): number[] {
  if (!Array.isArray(raw) || raw.length === 0) return [];
  const cap = Math.min(raw.length, MAX_SUMMARY_ARRAY);
  const out: number[] = [];
  for (let i = 0; i < cap; i++) {
    const n = Number(raw[i]);
    if (Number.isFinite(n) && n >= min && n <= max) {
      out.push(n);
    }
  }
  return out;
}

function buildAngularSteps(samples: SanitizedSample[]): AngularStep[] {
  const steps: AngularStep[] = [];
  for (let i = 1; i < samples.length; i++) {
    const prev = samples[i - 1];
    const curr = samples[i];
    const dtTicks = curr.tick - prev.tick;
    if (dtTicks <= 0) continue;
    const dyawRad = wrapAngleRad(curr.yaw - prev.yaw);
    const dpitchRad = curr.pitch - prev.pitch;
    const cosPitch = Math.max(0.1, Math.cos((prev.pitch + curr.pitch) * 0.5));
    const dyawEffDeg = dyawRad * RAD_TO_DEG * cosPitch;
    const dpitchDeg = dpitchRad * RAD_TO_DEG;
    const stepDeg = Math.hypot(dyawEffDeg, dpitchDeg);
    steps.push({
      tick: curr.tick,
      dtTicks,
      dyawEffDeg,
      dpitchDeg,
      stepDeg,
    });
  }
  return steps;
}

function maxContiguousFlankDeg(
  steps: AngularStep[],
  anchorIndex: number,
  direction: -1 | 1,
  count: number
): number | null {
  let maxDeg = 0;
  let checked = 0;
  let prevTick = steps[anchorIndex].tick;
  for (let offset = 1; offset <= count; offset++) {
    const idx = anchorIndex + direction * offset;
    if (idx < 0 || idx >= steps.length) return null;
    const s = steps[idx];
    const expectedTick = prevTick + direction;
    if (s.dtTicks !== 1 || s.tick !== expectedTick) return null;
    if (s.stepDeg > maxDeg) maxDeg = s.stepDeg;
    prevTick = s.tick;
    checked++;
  }
  return checked === count ? maxDeg : null;
}

function detectBallisticSnaps(steps: AngularStep[]): { snapCount: number; maxSnapDeg: number } {
  let snapCount = 0;
  let maxSnapDeg = 0;
  let skipUntil = -1;

  for (let i = 0; i < steps.length; i++) {
    if (i <= skipUntil) continue;
    const curr = steps[i];
    if (curr.dtTicks !== 1 || curr.stepDeg < SNAP_MIN_DEG) continue;

    const preMax = maxContiguousFlankDeg(steps, i, -1, SNAP_FLANK_TICKS);
    if (preMax === null) continue;
    const flankThreshold = Math.max(SNAP_FLANK_MAX_DEG, curr.stepDeg * SNAP_FLANK_MAX_RATIO);
    if (preMax > flankThreshold) continue;

    const postMax = maxContiguousFlankDeg(steps, i, 1, SNAP_FLANK_TICKS);
    if (postMax !== null && postMax <= flankThreshold) {
      snapCount++;
      if (curr.stepDeg > maxSnapDeg) maxSnapDeg = curr.stepDeg;
      skipUntil = i + SNAP_FLANK_TICKS;
      continue;
    }

    if (i + 1 < steps.length) {
      const next = steps[i + 1];
      if (next.dtTicks === 1 && next.tick === curr.tick + 1 && next.stepDeg >= SNAP_MIN_DEG) {
        const dot =
          (curr.dyawEffDeg * next.dyawEffDeg + curr.dpitchDeg * next.dpitchDeg) /
          (curr.stepDeg * next.stepDeg);
        const magDiff = Math.abs(curr.stepDeg - next.stepDeg);
        const postPairMax = maxContiguousFlankDeg(steps, i + 1, 1, SNAP_FLANK_TICKS);
        if (
          dot <= SNAP_BACK_MIN_DOT &&
          magDiff <= SNAP_BACK_MAG_TOLERANCE_DEG &&
          postPairMax !== null &&
          postPairMax <= flankThreshold
        ) {
          snapCount++;
          const peak = Math.max(curr.stepDeg, next.stepDeg);
          if (peak > maxSnapDeg) maxSnapDeg = peak;
          skipUntil = i + 1 + SNAP_FLANK_TICKS;
        }
      }
    }
  }

  return { snapCount, maxSnapDeg };
}

function extractReactionSamples(
  samples: SanitizedSample[],
  summary: KinematicsSummary | undefined,
  tickRateHz: number
): number[] {
  const reactions: number[] = [];
  const msPerTick = 1000 / tickRateHz;

  for (let i = 0; i < samples.length; i++) {
    const s = samples[i];
    if (s.reactionMs !== null) {
      reactions.push(s.reactionMs);
    }
    if (!s.targetEvent) continue;

    let preDx = 0;
    let preDy = 0;
    let preTicks = 0;
    for (let k = i; k > 0 && s.tick - samples[k - 1].tick <= REACTION_PRE_TICKS; k--) {
      const dt = samples[k].tick - samples[k - 1].tick;
      if (dt <= 0) continue;
      const cosP = Math.max(0.1, Math.cos((samples[k].pitch + samples[k - 1].pitch) * 0.5));
      preDx += wrapAngleRad(samples[k].yaw - samples[k - 1].yaw) * RAD_TO_DEG * cosP;
      preDy += (samples[k].pitch - samples[k - 1].pitch) * RAD_TO_DEG;
      preTicks += dt;
    }
    const preVx = preTicks > 0 ? preDx / preTicks : 0;
    const preVy = preTicks > 0 ? preDy / preTicks : 0;
    const preSpeed = Math.hypot(preVx, preVy);

    for (let j = i + 2; j < samples.length; j++) {
      const elapsedTicks = samples[j].tick - s.tick;
      if (elapsedTicks > REACTION_SEARCH_TICKS) break;
      const dt2 = samples[j].tick - samples[j - 2].tick;
      if (dt2 <= 0 || dt2 > 4) continue;
      const cosP = Math.max(0.1, Math.cos((samples[j].pitch + samples[j - 2].pitch) * 0.5));
      const vx = (wrapAngleRad(samples[j].yaw - samples[j - 2].yaw) * RAD_TO_DEG * cosP) / dt2;
      const vy = ((samples[j].pitch - samples[j - 2].pitch) * RAD_TO_DEG) / dt2;
      const speed = Math.hypot(vx, vy);

      let reversed = false;
      if (preSpeed >= 0.06) {
        if (speed >= 0.06) {
          const cosAngle = (vx * preVx + vy * preVy) / (speed * preSpeed);
          if (cosAngle <= 0.2) {
            reversed = true;
          }
        }
      } else if (speed >= 0.12) {
        reversed = true;
      }

      if (reversed) {
        reactions.push(elapsedTicks * msPerTick);
        break;
      }
    }
  }

  if (summary?.reactionSamplesMs) {
    const extra = sanitizeNumberArray(summary.reactionSamplesMs, 0, 2000);
    for (let i = 0; i < extra.length; i++) {
      reactions.push(extra[i]);
    }
  }

  return reactions;
}

function computeMedian(values: number[]): number {
  const sorted = values.slice().sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) return sorted[mid];
  return (sorted[mid - 1] + sorted[mid]) * 0.5;
}

function computeMeanAndStd(values: number[], start: number, len: number): { mean: number; std: number } {
  let sum = 0;
  for (let i = start; i < start + len; i++) {
    sum += values[i];
  }
  const mean = sum / len;
  let sq = 0;
  for (let i = start; i < start + len; i++) {
    const diff = values[i] - mean;
    sq += diff * diff;
  }
  return { mean, std: Math.sqrt(sq / len) };
}

function analyzeAimEntropy(
  steps: AngularStep[],
  tickRateHz: number
): {
  activeAimWindows: number;
  roboticAimWindows: number;
  minWindowSpeedCv: number | null;
} {
  let activeAimWindows = 0;
  let roboticAimWindows = 0;
  let minWindowSpeedCv: number | null = null;

  let i = 0;
  while (i + AIM_WINDOW_STEPS <= steps.length) {
    let contiguous = true;
    let allMoving = true;
    let sumStep = 0;

    for (let k = 0; k < AIM_WINDOW_STEPS; k++) {
      const s = steps[i + k];
      if (s.dtTicks !== 1 || (k > 0 && s.tick !== steps[i + k - 1].tick + 1)) {
        contiguous = false;
        i = i + k + 1;
        break;
      }
      if (s.stepDeg <= 1e-6) {
        allMoving = false;
      }
      sumStep += s.stepDeg;
    }

    if (!contiguous) continue;

    const meanStep = sumStep / AIM_WINDOW_STEPS;
    const meanSpeedDps = meanStep * tickRateHz;
    if (allMoving && meanSpeedDps >= AIM_MIN_WINDOW_SPEED_DPS) {
      activeAimWindows++;
      let sqStep = 0;
      let headingSum = 0;
      let headingCount = 0;
      let jerkSqSum = 0;
      let jerkCount = 0;

      for (let k = 0; k < AIM_WINDOW_STEPS; k++) {
        const s = steps[i + k];
        const diff = s.stepDeg - meanStep;
        sqStep += diff * diff;

        if (k >= 1) {
          const prev = steps[i + k - 1];
          const dot =
            (prev.dyawEffDeg * s.dyawEffDeg + prev.dpitchDeg * s.dpitchDeg) /
            (prev.stepDeg * s.stepDeg);
          const clampedDot = Math.max(-1, Math.min(1, dot));
          headingSum += Math.acos(clampedDot) * RAD_TO_DEG;
          headingCount++;
        }

        if (k >= 2) {
          const s0 = steps[i + k - 2];
          const s1 = steps[i + k - 1];
          const jx = s.dyawEffDeg - 2 * s1.dyawEffDeg + s0.dyawEffDeg;
          const jy = s.dpitchDeg - 2 * s1.dpitchDeg + s0.dpitchDeg;
          jerkSqSum += jx * jx + jy * jy;
          jerkCount++;
        }
      }

      const speedCv = Math.sqrt(sqStep / AIM_WINDOW_STEPS) / meanStep;
      const meanHeadingDeg = headingCount > 0 ? headingSum / headingCount : 0;
      const normJerk = jerkCount > 0 ? Math.sqrt(jerkSqSum / jerkCount) / meanStep : 0;

      if (minWindowSpeedCv === null || speedCv < minWindowSpeedCv) {
        minWindowSpeedCv = speedCv;
      }

      const isConstantVelLock =
        speedCv < AIM_CONST_VEL_MAX_CV && meanHeadingDeg < AIM_CONST_VEL_MAX_HEADING_DEG;
      const isNoiselessSmoothLock =
        speedCv < AIM_SMOOTH_LOCK_MAX_CV &&
        normJerk < AIM_SMOOTH_LOCK_MAX_NORM_JERK &&
        meanHeadingDeg < AIM_SMOOTH_LOCK_MAX_HEADING_DEG;

      if (isConstantVelLock || isNoiselessSmoothLock) {
        roboticAimWindows++;
      }
    }

    i += AIM_WINDOW_STEPS;
  }

  return { activeAimWindows, roboticAimWindows, minWindowSpeedCv };
}

function analyzeIntervalSeries(intervalsMs: number[]): {
  count: number;
  minWindowStdMs: number | null;
  minWindowCv: number | null;
  macroDetected: boolean;
} {
  const count = intervalsMs.length;
  if (count < CADENCE_WINDOW_LEN) {
    if (count >= 2) {
      const { mean, std } = computeMeanAndStd(intervalsMs, 0, count);
      return {
        count,
        minWindowStdMs: std,
        minWindowCv: mean > 0 ? std / mean : null,
        macroDetected: false,
      };
    }
    return { count, minWindowStdMs: null, minWindowCv: null, macroDetected: false };
  }

  let minWindowStdMs = Infinity;
  let minWindowCv = Infinity;
  let macroDetected = false;

  for (let i = 0; i <= count - CADENCE_WINDOW_LEN; i++) {
    const { mean, std } = computeMeanAndStd(intervalsMs, i, CADENCE_WINDOW_LEN);
    const cv = mean > 0 ? std / mean : Infinity;
    if (std < minWindowStdMs) minWindowStdMs = std;
    if (cv < minWindowCv) minWindowCv = cv;

    if (
      (std <= CADENCE_MACRO_MAX_STD_MS && cv <= CADENCE_MACRO_MAX_CV) ||
      (mean <= CADENCE_RAPID_MAX_MEAN_MS && std <= CADENCE_RAPID_MAX_STD_MS)
    ) {
      macroDetected = true;
    }
  }

  return {
    count,
    minWindowStdMs: Number.isFinite(minWindowStdMs) ? minWindowStdMs : null,
    minWindowCv: Number.isFinite(minWindowCv) ? minWindowCv : null,
    macroDetected,
  };
}

function extractCadenceMetrics(
  samples: SanitizedSample[],
  summary: KinematicsSummary | undefined,
  tickRateHz: number
): {
  fireIntervalsMs: number[];
  jumpIntervalsMs: number[];
  microFirePulseCount: number;
} {
  const msPerTick = 1000 / tickRateHz;
  const sampleFireIntervals: number[] = [];
  const sampleJumpIntervals: number[] = [];
  let microFirePulseCount = 0;

  let lastFireRiseTick: number | null = null;
  let firePressStartTick: number | null = null;
  let lastJumpRiseTick: number | null = null;

  for (let i = 0; i < samples.length; i++) {
    const curr = samples[i];
    const prevButtons = i > 0 ? samples[i - 1].buttons : 0;
    const prevGap = i > 0 ? curr.tick - samples[i - 1].tick : 1;

    if (prevGap > 400) {
      lastFireRiseTick = null;
      firePressStartTick = null;
      lastJumpRiseTick = null;
    }

    const prevFire = (prevButtons & BUTTON_FIRE) !== 0;
    const currFire = (curr.buttons & BUTTON_FIRE) !== 0;
    if (!prevFire && currFire) {
      if (lastFireRiseTick !== null) {
        const intervalMs = (curr.tick - lastFireRiseTick) * msPerTick;
        if (intervalMs >= 10 && intervalMs <= 1500) {
          sampleFireIntervals.push(intervalMs);
        }
      }
      lastFireRiseTick = curr.tick;
      firePressStartTick = curr.tick;
    } else if (prevFire && !currFire) {
      if (firePressStartTick !== null) {
        const holdMs = (curr.tick - firePressStartTick) * msPerTick;
        if (holdMs > 0 && holdMs <= MICRO_FIRE_PULSE_MAX_MS) {
          microFirePulseCount++;
        }
        firePressStartTick = null;
      }
    }

    const prevJump = (prevButtons & BUTTON_JUMP) !== 0;
    const currJump = (curr.buttons & BUTTON_JUMP) !== 0;
    if (!prevJump && currJump) {
      if (lastJumpRiseTick !== null) {
        const intervalMs = (curr.tick - lastJumpRiseTick) * msPerTick;
        if (intervalMs >= 50 && intervalMs <= 1500) {
          sampleJumpIntervals.push(intervalMs);
        }
      }
      lastJumpRiseTick = curr.tick;
    }
  }

  const summaryFire = sanitizeNumberArray(summary?.fireIntervalsMs, 10, 1500);
  const summaryJump = sanitizeNumberArray(summary?.jumpIntervalsMs, 50, 1500);

  return {
    fireIntervalsMs: sampleFireIntervals.length >= summaryFire.length ? sampleFireIntervals : summaryFire,
    jumpIntervalsMs: sampleJumpIntervals.length >= summaryJump.length ? sampleJumpIntervals : summaryJump,
    microFirePulseCount,
  };
}

export function analyzeInputKinematics(
  input: {
    inputSamples?: InputSampleEntry[];
    kinematicsSummary?: KinematicsSummary;
  },
  context: KinematicsAnalysisContext = {}
): InputKinematicsAnalysis {
  const summary = input.kinematicsSummary;
  const samples = sanitizeSamples(input.inputSamples);

  if (samples.length === 0 && !summary) {
    return { flags: [], riskScore: 0, signals: {} };
  }

  const flags: string[] = [];
  const signals: Record<string, number> = {};
  let riskScore = 0;

  const rawTickRate = summary?.tickRateHz !== undefined ? Number(summary.tickRateHz) : SIM_TICK_RATE_HZ;
  const tickRateValid = Number.isFinite(rawTickRate) && rawTickRate > 0 && rawTickRate <= 2000;
  const tickRateHz = tickRateValid ? rawTickRate : SIM_TICK_RATE_HZ;

  signals.sampleCount = samples.length;
  signals.tickRateHz = round3(tickRateHz);

  const steps = buildAngularSteps(samples);

  const snapMetrics = detectBallisticSnaps(steps);
  const summarySnaps =
    summary?.snapCount !== undefined && Number.isFinite(Number(summary.snapCount))
      ? Math.max(0, Math.round(Number(summary.snapCount)))
      : 0;
  const effectiveSnapCount = samples.length >= SNAP_FLANK_TICKS * 2 + 2 ? snapMetrics.snapCount : summarySnaps;
  signals.snapCount = effectiveSnapCount;
  if (snapMetrics.maxSnapDeg > 0) {
    signals.maxSnapDeg = round3(snapMetrics.maxSnapDeg);
  }
  if (effectiveSnapCount >= SNAP_FLAG_MIN_COUNT) {
    flags.push('kinematics_ballistic_snap');
    riskScore += 45;
  } else if (effectiveSnapCount > 0) {
    riskScore += effectiveSnapCount * 8;
  }

  const reactions = extractReactionSamples(samples, summary, tickRateHz);
  signals.reactionSampleCount = reactions.length;
  if (reactions.length > 0) {
    let subFloorCount = 0;
    for (let i = 0; i < reactions.length; i++) {
      if (reactions[i] < REACTION_FLOOR_MS) {
        subFloorCount++;
      }
    }
    const medianReactionMs = computeMedian(reactions);
    const subFloorRatio = subFloorCount / reactions.length;
    signals.sub95ReactionCount = subFloorCount;
    signals.medianReactionMs = round3(medianReactionMs);

    if (
      reactions.length >= REACTION_MIN_SAMPLES &&
      ((subFloorCount >= REACTION_MIN_SUBFLOOR_COUNT && subFloorRatio >= REACTION_MIN_SUBFLOOR_RATIO) ||
        (subFloorCount >= REACTION_MIN_SAMPLES && medianReactionMs < REACTION_FLOOR_MS))
    ) {
      flags.push('kinematics_inhuman_reaction');
      riskScore += 40;
    } else if (subFloorCount >= 2 && subFloorRatio >= 0.4) {
      riskScore += 12;
    }
  }

  const aimEntropy = analyzeAimEntropy(steps, tickRateHz);
  const summaryRobotic =
    summary?.zeroJitterWindows !== undefined && Number.isFinite(Number(summary.zeroJitterWindows))
      ? Math.max(0, Math.round(Number(summary.zeroJitterWindows)))
      : 0;
  const roboticWindows =
    samples.length >= AIM_WINDOW_STEPS + 1 ? aimEntropy.roboticAimWindows : summaryRobotic;
  signals.activeAimWindows = aimEntropy.activeAimWindows;
  signals.roboticAimWindows = roboticWindows;
  if (aimEntropy.minWindowSpeedCv !== null) {
    signals.minWindowSpeedCv = round3(aimEntropy.minWindowSpeedCv);
  }
  const roboticRatio =
    aimEntropy.activeAimWindows > 0 ? roboticWindows / aimEntropy.activeAimWindows : 1;
  if (
    roboticWindows >= AIM_ROBOTIC_ABS_WINDOWS ||
    (roboticWindows >= AIM_ROBOTIC_MIN_WINDOWS && roboticRatio >= AIM_ROBOTIC_MIN_RATIO)
  ) {
    flags.push('kinematics_robotic_aim');
    riskScore += 35;
  } else if (roboticWindows > 0) {
    riskScore += roboticWindows * 7;
  }

  const cadence = extractCadenceMetrics(samples, summary, tickRateHz);
  const fireAnalysis = analyzeIntervalSeries(cadence.fireIntervalsMs);
  const jumpAnalysis = analyzeIntervalSeries(cadence.jumpIntervalsMs);

  signals.fireBurstCount = fireAnalysis.count;
  if (fireAnalysis.minWindowStdMs !== null) {
    signals.fireIntervalStdMs = round3(fireAnalysis.minWindowStdMs);
  }
  signals.microFirePulseCount = cadence.microFirePulseCount;
  signals.jumpBurstCount = jumpAnalysis.count;
  if (jumpAnalysis.minWindowStdMs !== null) {
    signals.jumpIntervalStdMs = round3(jumpAnalysis.minWindowStdMs);
  }

  if (
    fireAnalysis.macroDetected ||
    jumpAnalysis.macroDetected ||
    cadence.microFirePulseCount >= MICRO_FIRE_PULSE_MIN_COUNT
  ) {
    flags.push('kinematics_macro_cadence');
    riskScore += 35;
  } else if (cadence.microFirePulseCount >= 3) {
    riskScore += 10;
  }

  let timeDilationFlagged = false;
  if (
    summary?.tickRateHz !== undefined &&
    (!tickRateValid || tickRateHz < TIME_DILATION_MIN_TICK_HZ || tickRateHz > TIME_DILATION_MAX_TICK_HZ)
  ) {
    timeDilationFlagged = true;
  }

  const explicitTotalTicks =
    summary?.totalTicks !== undefined && Number.isFinite(Number(summary.totalTicks))
      ? Math.max(0, Math.round(Number(summary.totalTicks)))
      : null;
  const sampleSpanTicks =
    samples.length >= 2 ? Math.max(0, samples[samples.length - 1].tick - samples[0].tick + 1) : null;
  const effectiveTotalTicks = explicitTotalTicks !== null ? explicitTotalTicks : sampleSpanTicks;

  if (effectiveTotalTicks !== null && effectiveTotalTicks > 0) {
    const simulatedSec = effectiveTotalTicks / tickRateHz;
    signals.simulatedSec = round3(simulatedSec);

    if (context.serverElapsedSec !== undefined && Number.isFinite(context.serverElapsedSec)) {
      const serverSec = Math.max(0, context.serverElapsedSec);
      const wallRatio = simulatedSec / Math.max(serverSec, 0.001);
      signals.tickWallRatio = round3(wallRatio);

      if (
        simulatedSec >= TIME_DILATION_MIN_SIM_SEC &&
        simulatedSec > serverSec + TIME_DILATION_WALL_SLACK_SEC &&
        wallRatio > TIME_DILATION_MAX_WALL_RATIO
      ) {
        timeDilationFlagged = true;
      } else if (serverSec >= 30 && simulatedSec >= 10 && wallRatio < 0.65) {
        riskScore += 10;
      }
    }

    if (
      explicitTotalTicks !== null &&
      context.durationSec !== undefined &&
      Number.isFinite(context.durationSec) &&
      context.durationSec >= TIME_DILATION_MIN_SIM_SEC
    ) {
      const durDiff = Math.abs(simulatedSec - context.durationSec);
      const durTol = Math.max(
        TIME_DILATION_DURATION_ABS_TOL,
        context.durationSec * TIME_DILATION_DURATION_REL_TOL
      );
      if (durDiff > durTol) {
        timeDilationFlagged = true;
      }
    }

    if (
      summary?.activeWallSec !== undefined &&
      Number.isFinite(Number(summary.activeWallSec)) &&
      Number(summary.activeWallSec) >= 15 &&
      simulatedSec >= 10
    ) {
      const activeRatio = simulatedSec / Number(summary.activeWallSec);
      signals.activeWallRatio = round3(activeRatio);
      if (activeRatio < TIME_DILATION_ACTIVE_SLOW_RATIO) {
        timeDilationFlagged = true;
      }
    }
  }

  if (timeDilationFlagged) {
    flags.push('kinematics_time_dilation');
    riskScore += 45;
  }

  return {
    flags,
    riskScore: Math.max(0, Math.min(100, Math.round(riskScore))),
    signals,
  };
}
