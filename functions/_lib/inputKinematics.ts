import type { InputSample, InputSampleEntry, KinematicsSummary } from './types';

export const SIM_TICK_RATE_HZ = 200;
export const BUTTON_FIRE = 1;
export const BUTTON_ALT = 2;
export const BUTTON_JUMP = 4;

const MS_PER_TICK = 1000 / SIM_TICK_RATE_HZ;
const RAD_TO_DEG = 180 / Math.PI;
const MAX_INPUT_SAMPLES = 24000;
const MAX_SUMMARY_ARRAY = 2000;

const SNAP_MIN_DEG = 12;
const SNAP_FLANK_TICKS = 3;
const MAX_FRAME_TICKS = 10;
const SNAP_FLANK_MAX_DEG = 1.2;
const SNAP_FLANK_MAX_RATIO = 0.08;
const SNAP_BACK_MIN_DOT = -0.88;
const SNAP_BACK_MAG_TOLERANCE_DEG = 2.5;
const SNAP_FLAG_MIN_COUNT = 3;

const REACTION_FLOOR_MS = 95;
const REACTION_TIMEOUT_MS = 2000;
const REACTION_MIN_SAMPLES = 5;
const REACTION_MIN_SUBFLOOR_COUNT = 4;
const REACTION_MIN_SUBFLOOR_RATIO = 0.6;
const REACTION_SEARCH_TICKS = 80;
const REACTION_PRE_TICKS = MAX_FRAME_TICKS;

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

interface AngularStep {
  dtTicks: number;
  dyawEffDeg: number;
  dpitchDeg: number;
  stepDeg: number;
}

function round3(value: number): number {
  return Math.round(value * 1000) / 1000;
}

function wrapAngleRad(deltaRad: number): number {
  const d = deltaRad % (2 * Math.PI);
  if (d > Math.PI) return d - 2 * Math.PI;
  if (d < -Math.PI) return d + 2 * Math.PI;
  return d;
}

function validCount(n: number): boolean {
  return Number.isSafeInteger(n) && n >= 0;
}

function validInterval(ms: number): boolean {
  return Number.isFinite(ms) && ms >= 0 && ms <= Number.MAX_SAFE_INTEGER;
}

function validSeries(values: number[] | undefined): boolean {
  if (values === undefined) return true;
  if (!Array.isArray(values) || values.length > MAX_SUMMARY_ARRAY) return false;
  for (const n of values) {
    if (!validInterval(n)) return false;
  }
  return true;
}

function validSummary(summary: KinematicsSummary): boolean {
  if (!summary || typeof summary !== 'object' || Array.isArray(summary)) return false;
  const { tickRateHz, totalTicks, snapCount, zeroJitterWindows, activeWallSec } = summary;
  return (
    (tickRateHz === undefined || Number.isFinite(tickRateHz)) &&
    (totalTicks === undefined || validCount(totalTicks)) &&
    (snapCount === undefined || validCount(snapCount)) &&
    (zeroJitterWindows === undefined || validCount(zeroJitterWindows)) &&
    (activeWallSec === undefined || (Number.isFinite(activeWallSec) && activeWallSec >= 0)) &&
    validSeries(summary.reactionSamplesMs) &&
    validSeries(summary.fireIntervalsMs) &&
    validSeries(summary.jumpIntervalsMs)
  );
}

function readSamples(raw: InputSampleEntry[]): InputSample[] | null {
  if (!Array.isArray(raw) || raw.length > MAX_INPUT_SAMPLES) return null;
  const samples: InputSample[] = [];
  let lastTick = -1;
  for (const item of raw) {
    if (!item || typeof item !== 'object') return null;
    let sample: InputSample;
    if (Array.isArray(item)) {
      if (item.length !== 4) return null;
      const [tick, yaw, pitch, buttons] = item;
      sample = { tick, yaw, pitch, buttons };
    } else {
      sample = item;
    }
    const { tick, yaw, pitch, buttons, targetEvent, reactionMs } = sample;
    if (
      !validCount(tick) || tick <= lastTick ||
      !Number.isFinite(yaw) || Math.abs(yaw) > Number.MAX_SAFE_INTEGER ||
      !Number.isFinite(pitch) || Math.abs(pitch) > Math.PI / 2 ||
      !validCount(buttons) || buttons > 0xffff ||
      (targetEvent !== undefined && typeof targetEvent !== 'boolean') ||
      (reactionMs !== undefined && !validInterval(reactionMs))
    ) return null;
    samples.push(sample);
    lastTick = tick;
  }
  return samples;
}

function buildAngularSteps(samples: InputSample[]): AngularStep[] {
  const steps: AngularStep[] = [];
  for (let i = 1; i < samples.length; i++) {
    const prev = samples[i - 1];
    const curr = samples[i];
    const dtTicks = curr.tick - prev.tick;
    const dyawRad = wrapAngleRad(curr.yaw - prev.yaw);
    const dpitchRad = curr.pitch - prev.pitch;
    const cosPitch = Math.max(0.1, Math.cos((prev.pitch + curr.pitch) * 0.5));
    const dyawEffDeg = dyawRad * RAD_TO_DEG * cosPitch;
    const dpitchDeg = dpitchRad * RAD_TO_DEG;
    const stepDeg = Math.hypot(dyawEffDeg, dpitchDeg);
    steps.push({ dtTicks, dyawEffDeg, dpitchDeg, stepDeg });
  }
  return steps;
}

function quietFlank(steps: AngularStep[], index: number, direction: -1 | 1, limit: number): boolean {
  for (let k = 1; k <= SNAP_FLANK_TICKS; k++) {
    const step = steps[index + direction * k];
    if (!step || step.dtTicks !== 1 || step.stepDeg > limit) return false;
  }
  return true;
}

function continuesBatchedMotion(steps: AngularStep[], index: number, direction: -1 | 1, limit: number) {
  const anchor = steps[index];
  for (let k = 1; k <= MAX_FRAME_TICKS; k++) {
    const step = steps[index + direction * k];
    if (!step || step.dtTicks !== 1) break;
    if (step.stepDeg === 0) continue;
    const dot = anchor.dyawEffDeg * step.dyawEffDeg + anchor.dpitchDeg * step.dpitchDeg;
    return step.stepDeg > limit && dot > 0;
  }
  return false;
}

function detectBallisticSnaps(steps: AngularStep[]): { snapCount: number; maxSnapDeg: number } {
  let snapCount = 0;
  let maxSnapDeg = 0;
  let skipUntil = -1;

  for (let i = 0; i < steps.length; i++) {
    if (i <= skipUntil) continue;
    const curr = steps[i];
    if (curr.dtTicks !== 1 || curr.stepDeg < SNAP_MIN_DEG) continue;

    const flankThreshold = Math.max(SNAP_FLANK_MAX_DEG, curr.stepDeg * SNAP_FLANK_MAX_RATIO);
    if (!quietFlank(steps, i, -1, flankThreshold)) continue;

    if (quietFlank(steps, i, 1, flankThreshold)) {
      if (continuesBatchedMotion(steps, i, -1, flankThreshold) ||
          continuesBatchedMotion(steps, i, 1, flankThreshold)) continue;
      snapCount++;
      if (curr.stepDeg > maxSnapDeg) maxSnapDeg = curr.stepDeg;
      skipUntil = i + SNAP_FLANK_TICKS;
      continue;
    }

    if (i + 1 < steps.length) {
      const next = steps[i + 1];
      if (next.dtTicks === 1 && next.stepDeg >= SNAP_MIN_DEG) {
        const dot =
          (curr.dyawEffDeg * next.dyawEffDeg + curr.dpitchDeg * next.dpitchDeg) /
          (curr.stepDeg * next.stepDeg);
        const magDiff = Math.abs(curr.stepDeg - next.stepDeg);
        if (
          dot <= SNAP_BACK_MIN_DOT &&
          magDiff <= SNAP_BACK_MAG_TOLERANCE_DEG &&
          quietFlank(steps, i + 1, 1, flankThreshold)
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

function measureReversals(samples: InputSample[], steps: AngularStep[]): number[] {
  const reactions: number[] = [];
  let lastResponse = -1;
  for (let i = REACTION_PRE_TICKS; i < samples.length; i++) {
    if (!samples[i].targetEvent || samples[i - 1].targetEvent || i <= lastResponse) continue;
    if (samples[i].tick - samples[i - REACTION_PRE_TICKS].tick !== REACTION_PRE_TICKS) continue;
    let preVx = 0;
    let preVy = 0;
    for (let k = i - REACTION_PRE_TICKS; k < i; k++) {
      preVx += steps[k].dyawEffDeg / REACTION_PRE_TICKS;
      preVy += steps[k].dpitchDeg / REACTION_PRE_TICKS;
    }
    const preSpeed = Math.hypot(preVx, preVy);
    for (let j = i + 1; j < steps.length && j < i + REACTION_SEARCH_TICKS; j++) {
      const a = steps[j - 1], b = steps[j];
      if (a.dtTicks !== 1 || b.dtTicks !== 1) break;
      const vx = (a.dyawEffDeg + b.dyawEffDeg) / 2;
      const vy = (a.dpitchDeg + b.dpitchDeg) / 2;
      const speed = Math.hypot(vx, vy);
      const reversed = preSpeed >= 0.06
        ? speed >= 0.06 && vx * preVx + vy * preVy <= 0.2 * speed * preSpeed
        : speed >= 0.12;
      if (reversed) {
        lastResponse = j + 1;
        reactions.push((lastResponse - i) * MS_PER_TICK);
        break;
      }
    }
  }
  return reactions;
}

function reactionEvidence(values: number[]) {
  const sorted = values.filter((ms) => ms <= REACTION_TIMEOUT_MS).sort((a, b) => a - b);
  const count = sorted.length;
  if (!count) return { count, subFloor: 0, median: 0, flagged: false, risk: 0 };
  const median = (sorted[Math.floor((count - 1) / 2)] + sorted[Math.floor(count / 2)]) / 2;
  let subFloor = 0;
  while (subFloor < count && sorted[subFloor] < REACTION_FLOOR_MS) subFloor++;
  const ratio = subFloor / count;
  const flagged = count >= REACTION_MIN_SAMPLES && (
    (subFloor >= REACTION_MIN_SUBFLOOR_COUNT && ratio >= REACTION_MIN_SUBFLOOR_RATIO) ||
    (subFloor >= REACTION_MIN_SAMPLES && median < REACTION_FLOOR_MS)
  );
  const risk = flagged ? 40 : subFloor >= 2 && ratio >= 0.4 ? 12 : 0;
  return { count, subFloor, median, flagged, risk };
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

function measureAimWindow(steps: AngularStep[], start: number, meanStep: number) {
  let squaredDeviation = 0;
  let headingSum = 0;
  let squaredJerk = 0;
  for (let i = start; i < start + AIM_WINDOW_STEPS; i++) {
    const step = steps[i];
    squaredDeviation += (step.stepDeg - meanStep) ** 2;
    if (i === start) continue;
    const prev = steps[i - 1];
    const dot = (prev.dyawEffDeg * step.dyawEffDeg + prev.dpitchDeg * step.dpitchDeg) /
      (prev.stepDeg * step.stepDeg);
    headingSum += Math.acos(Math.max(-1, Math.min(1, dot))) * RAD_TO_DEG;
    if (i === start + 1) continue;
    const jx = step.dyawEffDeg - 2 * prev.dyawEffDeg + steps[i - 2].dyawEffDeg;
    const jy = step.dpitchDeg - 2 * prev.dpitchDeg + steps[i - 2].dpitchDeg;
    squaredJerk += jx * jx + jy * jy;
  }
  const speedCv = Math.sqrt(squaredDeviation / AIM_WINDOW_STEPS) / meanStep;
  const meanHeadingDeg = headingSum / (AIM_WINDOW_STEPS - 1);
  const normJerk = Math.sqrt(squaredJerk / (AIM_WINDOW_STEPS - 2)) / meanStep;
  const constantVelocity =
    speedCv < AIM_CONST_VEL_MAX_CV && meanHeadingDeg < AIM_CONST_VEL_MAX_HEADING_DEG;
  const noiselessCurve =
    speedCv < AIM_SMOOTH_LOCK_MAX_CV &&
    normJerk < AIM_SMOOTH_LOCK_MAX_NORM_JERK &&
    meanHeadingDeg < AIM_SMOOTH_LOCK_MAX_HEADING_DEG;
  return { speedCv, robotic: constantVelocity || noiselessCurve };
}

function analyzeAimEntropy(steps: AngularStep[]) {
  let activeAimWindows = 0;
  let roboticAimWindows = 0;
  let minWindowSpeedCv = Infinity;
  let moving = 0;
  let sum = 0;
  for (let i = 0; i < steps.length; i++) {
    const step = steps[i];
    if (step.dtTicks !== 1 || step.stepDeg <= 1e-6) {
      moving = 0;
      sum = 0;
      continue;
    }
    sum += step.stepDeg;
    moving++;
    if (moving < AIM_WINDOW_STEPS) continue;
    const meanStep = sum / AIM_WINDOW_STEPS;
    moving = 0;
    sum = 0;
    if (meanStep * SIM_TICK_RATE_HZ < AIM_MIN_WINDOW_SPEED_DPS) continue;
    const window = measureAimWindow(steps, i + 1 - AIM_WINDOW_STEPS, meanStep);
    activeAimWindows++;
    if (window.robotic) roboticAimWindows++;
    minWindowSpeedCv = Math.min(minWindowSpeedCv, window.speedCv);
  }
  return { activeAimWindows, roboticAimWindows, minWindowSpeedCv };
}

function analyzeIntervalSeries(intervals: number[]) {
  let count = 0;
  let consecutive = 0;
  let minWindowStdMs = Infinity;
  let macroDetected = false;
  for (let i = 0; i < intervals.length; i++) {
    if (intervals[i] < 2 * MS_PER_TICK || intervals[i] > 1500) {
      consecutive = 0;
      continue;
    }
    count++;
    consecutive++;
    if (consecutive < CADENCE_WINDOW_LEN) continue;
    const { mean, std } = computeMeanAndStd(intervals, i + 1 - CADENCE_WINDOW_LEN, CADENCE_WINDOW_LEN);
    minWindowStdMs = Math.min(minWindowStdMs, std);
    if (
      (std <= CADENCE_MACRO_MAX_STD_MS && std / mean <= CADENCE_MACRO_MAX_CV) ||
      (mean <= CADENCE_RAPID_MAX_MEAN_MS && std <= CADENCE_RAPID_MAX_STD_MS)
    ) {
      macroDetected = true;
    }
  }
  return { count, minWindowStdMs, macroDetected };
}

function cadenceEvidence(measured: number[], reported: number[] = []) {
  const raw = analyzeIntervalSeries(measured);
  const summary = analyzeIntervalSeries(reported);
  if (raw.macroDetected !== summary.macroDetected) return raw.macroDetected ? raw : summary;
  return raw.count >= summary.count ? raw : summary;
}

function extractCadenceMetrics(samples: InputSample[], summary: KinematicsSummary) {
  const fire: number[] = [];
  const jump: number[] = [];
  let microFirePulseCount = 0;
  let lastFire: number | undefined;
  let lastJump: number | undefined;
  let prevButtons = 0;
  for (const { tick, buttons } of samples) {
    const pressed = buttons & ~prevButtons;
    const released = prevButtons & ~buttons;
    if (pressed & BUTTON_FIRE) {
      if (lastFire !== undefined) fire.push((tick - lastFire) * MS_PER_TICK);
      lastFire = tick;
    }
    if (released & BUTTON_FIRE && lastFire !== undefined &&
        (tick - lastFire) * MS_PER_TICK <= MICRO_FIRE_PULSE_MAX_MS) {
      microFirePulseCount++;
    }
    if (pressed & BUTTON_JUMP) {
      if (lastJump !== undefined) jump.push((tick - lastJump) * MS_PER_TICK);
      lastJump = tick;
    }
    prevButtons = buttons;
  }
  return {
    fire: cadenceEvidence(fire, summary.fireIntervalsMs),
    jump: cadenceEvidence(jump, summary.jumpIntervalsMs),
    microFirePulseCount,
  };
}

function exceedsWallClock(simulatedSec: number, wallSec: number) {
  return simulatedSec >= TIME_DILATION_MIN_SIM_SEC &&
    simulatedSec > wallSec + TIME_DILATION_WALL_SLACK_SEC &&
    simulatedSec > wallSec * TIME_DILATION_MAX_WALL_RATIO;
}

function checkTiming(
  samples: InputSample[],
  summary: KinematicsSummary,
  { serverElapsedSec, durationSec }: KinematicsAnalysisContext,
  signals: Record<string, number>
) {
  const { totalTicks, activeWallSec, tickRateHz = SIM_TICK_RATE_HZ } = summary;
  if (tickRateHz !== SIM_TICK_RATE_HZ) signals.reportedTickRateHz = tickRateHz;
  let mismatch = tickRateHz < TIME_DILATION_MIN_TICK_HZ || tickRateHz > TIME_DILATION_MAX_TICK_HZ;
  if (totalTicks === undefined && samples.length === 0) return mismatch;
  const span = samples.length ? samples[samples.length - 1].tick - samples[0].tick + 1 : 0;
  if (totalTicks !== undefined && totalTicks < span) mismatch = true;
  const simulatedSec = Math.max(totalTicks ?? 0, span) / SIM_TICK_RATE_HZ;
  signals.simulatedSec = round3(simulatedSec);

  if (serverElapsedSec !== undefined && Number.isFinite(serverElapsedSec)) {
    signals.tickWallRatio = round3(simulatedSec / Math.max(serverElapsedSec, 0.001));
    if (exceedsWallClock(simulatedSec, serverElapsedSec)) mismatch = true;
  }

  if (durationSec !== undefined && Number.isFinite(durationSec)) {
    const tolerance = Math.max(TIME_DILATION_DURATION_ABS_TOL, durationSec * TIME_DILATION_DURATION_REL_TOL);
    if (simulatedSec > durationSec + tolerance ||
        (totalTicks !== undefined && simulatedSec < durationSec - tolerance)) mismatch = true;
  }

  if (activeWallSec !== undefined) {
    signals.activeWallRatio = round3(simulatedSec / Math.max(activeWallSec, 0.001));
    if (exceedsWallClock(simulatedSec, activeWallSec)) mismatch = true;
    if (totalTicks !== undefined && activeWallSec >= 15 &&
        simulatedSec < activeWallSec * TIME_DILATION_ACTIVE_SLOW_RATIO) mismatch = true;
  }
  return mismatch;
}

export function analyzeInputKinematics(
  input: { inputSamples?: InputSampleEntry[]; kinematicsSummary?: KinematicsSummary },
  context: KinematicsAnalysisContext = {}
): InputKinematicsAnalysis {
  const { inputSamples = [], kinematicsSummary: summary = {} } = input;
  const samples = readSamples(inputSamples);
  if (!samples || !validSummary(summary)) {
    return { flags: ['kinematics_invalid'], riskScore: 45, signals: {} };
  }
  if (samples.length === 0 && !input.kinematicsSummary) {
    return { flags: [], riskScore: 0, signals: {} };
  }

  const flags: string[] = [];
  const signals: Record<string, number> = { sampleCount: samples.length, tickRateHz: SIM_TICK_RATE_HZ };
  let riskScore = 0;
  const steps = buildAngularSteps(samples);
  const snaps = detectBallisticSnaps(steps);
  signals.snapCount = Math.max(snaps.snapCount, summary.snapCount ?? 0);
  if (snaps.maxSnapDeg > 0) signals.maxSnapDeg = round3(snaps.maxSnapDeg);
  if (signals.snapCount >= SNAP_FLAG_MIN_COUNT) {
    flags.push('kinematics_ballistic_snap');
    riskScore += 45;
  } else {
    riskScore += signals.snapCount * 8;
  }

  const direct: number[] = [];
  for (const sample of samples) {
    if (sample.reactionMs !== undefined) direct.push(sample.reactionMs);
  }
  const reactions = [measureReversals(samples, steps), direct, summary.reactionSamplesMs ?? []]
    .map(reactionEvidence)
    .sort((a, b) => b.risk - a.risk || b.count - a.count)[0];
  signals.reactionSampleCount = reactions.count;
  if (reactions.count > 0) {
    signals.sub95ReactionCount = reactions.subFloor;
    signals.medianReactionMs = round3(reactions.median);
    if (reactions.flagged) flags.push('kinematics_inhuman_reaction');
    riskScore += reactions.risk;
  }

  const aim = analyzeAimEntropy(steps);
  const measured = aim.roboticAimWindows;
  const reported = summary.zeroJitterWindows ?? 0;
  signals.activeAimWindows = aim.activeAimWindows;
  signals.roboticAimWindows = Math.max(measured, reported);
  if (Number.isFinite(aim.minWindowSpeedCv)) signals.minWindowSpeedCv = round3(aim.minWindowSpeedCv);
  if (
    reported >= AIM_ROBOTIC_MIN_WINDOWS ||
    measured >= AIM_ROBOTIC_ABS_WINDOWS ||
    (measured >= AIM_ROBOTIC_MIN_WINDOWS && measured >= aim.activeAimWindows * AIM_ROBOTIC_MIN_RATIO)
  ) {
    flags.push('kinematics_robotic_aim');
    riskScore += 35;
  } else {
    riskScore += signals.roboticAimWindows * 7;
  }

  const { fire, jump, microFirePulseCount } = extractCadenceMetrics(samples, summary);
  signals.fireBurstCount = fire.count;
  signals.jumpBurstCount = jump.count;
  signals.microFirePulseCount = microFirePulseCount;
  if (Number.isFinite(fire.minWindowStdMs)) signals.fireIntervalStdMs = round3(fire.minWindowStdMs);
  if (Number.isFinite(jump.minWindowStdMs)) signals.jumpIntervalStdMs = round3(jump.minWindowStdMs);
  if (fire.macroDetected || jump.macroDetected || microFirePulseCount >= MICRO_FIRE_PULSE_MIN_COUNT) {
    flags.push('kinematics_macro_cadence');
    riskScore += 35;
  } else if (microFirePulseCount >= 3) {
    riskScore += 10;
  }

  if (checkTiming(samples, summary, context, signals)) {
    flags.push('kinematics_time_dilation');
    riskScore += 45;
  }

  return { flags, riskScore: Math.min(100, riskScore), signals };
}
