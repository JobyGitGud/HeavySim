import { effectiveRefreshCapHz, type RefreshRateSetting } from './refreshRate';

export const DEFAULT_FRAME_PACING_WINDOW_SIZE = 240;
export const MIN_FRAME_PACING_WINDOW_SIZE = 2;
export const MAX_FRAME_PACING_WINDOW_SIZE = 4096;
export const DEFAULT_HITCH_MULTIPLIER = 2.0;
export const DEFAULT_MISS_TOLERANCE_RATIO = 0.15;
export const MIN_DETECTED_REFRESH_HZ = 24;
export const MAX_DETECTED_REFRESH_HZ = 540;
export const FALLBACK_DETECTED_REFRESH_HZ = 60;

export interface FramePacingSample {
  frameMs: number;
  simTicks: number;
  clampedAccumulator?: boolean;
}

export interface FramePacingSummaryOptions {
  hitchMultiplier?: number;
  missToleranceRatio?: number;
}

export interface FramePacingConfig extends FramePacingSummaryOptions {
  setting: RefreshRateSetting;
  detectedHz: number;
  windowSize?: number;
}

export interface FramePacingReport {
  sampleCount: number;
  targetCapHz: number;
  targetFrameMs: number;
  p50Ms: number;
  p95Ms: number;
  p99Ms: number;
  maxMs: number;
  avgMs: number;
  avgFps: number;
  onePercentLowFps: number;
  missedVsyncCount: number;
  missedVsyncRatio: number;
  hitchCount: number;
  simClampCount: number;
  avgSimTicksPerFrame: number;
}

export interface FramePacingGateThresholds {
  minSampleCount: number;
  maxP95BudgetMultiplier: number;
  maxMissedVsyncRatio: number;
  maxHitchCount: number;
  maxSimClampCount: number;
}

export interface FramePacingVerdict {
  pass: boolean;
  reasons: string[];
}

export const DEFAULT_FRAME_PACING_GATE_THRESHOLDS: Readonly<FramePacingGateThresholds> = {
  minSampleCount: 60,
  maxP95BudgetMultiplier: 1.25,
  maxMissedVsyncRatio: 0.05,
  maxHitchCount: 0,
  maxSimClampCount: 0,
};

function normalizeWindowSize(windowSize?: number): number {
  if (windowSize === undefined || !Number.isFinite(windowSize)) {
    return DEFAULT_FRAME_PACING_WINDOW_SIZE;
  }
  const integer = Math.trunc(windowSize);
  return Math.max(MIN_FRAME_PACING_WINDOW_SIZE, Math.min(MAX_FRAME_PACING_WINDOW_SIZE, integer));
}

function normalizeMissToleranceRatio(
  ratio?: number,
  fallback = DEFAULT_MISS_TOLERANCE_RATIO
): number {
  return ratio !== undefined && Number.isFinite(ratio) && ratio >= 0 ? ratio : fallback;
}

function normalizeHitchMultiplier(
  multiplier?: number,
  fallback = DEFAULT_HITCH_MULTIPLIER
): number {
  return multiplier !== undefined && Number.isFinite(multiplier) && multiplier > 0
    ? multiplier
    : fallback;
}

function resolveTargetCapHz(setting: RefreshRateSetting, detectedHz: number): number {
  const clampedDetectedHz = Number.isFinite(detectedHz)
    ? Math.max(MIN_DETECTED_REFRESH_HZ, Math.min(MAX_DETECTED_REFRESH_HZ, detectedHz))
    : FALLBACK_DETECTED_REFRESH_HZ;
  return effectiveRefreshCapHz(setting, clampedDetectedHz);
}

function nearestRankPercentile(sorted: Float64Array, count: number, fraction: number): number {
  const index = Math.min(count - 1, Math.max(0, Math.ceil(count * fraction) - 1));
  return sorted[index];
}

function computeOnePercentLowFps(sorted: Float64Array, count: number): number {
  const tailCount = Math.max(1, Math.ceil(count * 0.01));
  let tailSumMs = 0;
  for (let i = count - tailCount; i < count; i++) {
    tailSumMs += sorted[i];
  }
  return 1000 / (tailSumMs / tailCount);
}

function resolveThreshold(value: number | undefined, fallback: number): number {
  return value !== undefined && Number.isFinite(value) && value >= 0 ? value : fallback;
}

export class FramePacingTracker {
  private readonly windowSize: number;
  private readonly defaultSetting: RefreshRateSetting;
  private readonly defaultDetectedHz: number;
  private readonly defaultHitchMultiplier: number;
  private readonly defaultMissToleranceRatio: number;
  private readonly frameMsBuffer: Float64Array;
  private readonly simTicksBuffer: Float64Array;
  private readonly clampedBuffer: Uint8Array;
  private readonly scratchFrameMs: Float64Array;
  private cursor = 0;
  private count = 0;

  constructor(windowSizeOrConfig?: number | Partial<FramePacingConfig>) {
    const config =
      typeof windowSizeOrConfig === 'number'
        ? { windowSize: windowSizeOrConfig }
        : windowSizeOrConfig;
    this.windowSize = normalizeWindowSize(config?.windowSize);
    this.defaultSetting = config?.setting ?? 'auto';
    this.defaultDetectedHz = config?.detectedHz ?? FALLBACK_DETECTED_REFRESH_HZ;
    this.defaultHitchMultiplier = normalizeHitchMultiplier(config?.hitchMultiplier);
    this.defaultMissToleranceRatio = normalizeMissToleranceRatio(config?.missToleranceRatio);
    this.frameMsBuffer = new Float64Array(this.windowSize);
    this.simTicksBuffer = new Float64Array(this.windowSize);
    this.clampedBuffer = new Uint8Array(this.windowSize);
    this.scratchFrameMs = new Float64Array(this.windowSize);
  }

  getWindowSize(): number {
    return this.windowSize;
  }

  getSampleCount(): number {
    return this.count;
  }

  reset(): void {
    this.cursor = 0;
    this.count = 0;
    this.frameMsBuffer.fill(0);
    this.simTicksBuffer.fill(0);
    this.clampedBuffer.fill(0);
  }

  recordFrame(sample: FramePacingSample): boolean {
    if (
      !Number.isFinite(sample.frameMs) ||
      sample.frameMs <= 0 ||
      !Number.isFinite(sample.simTicks) ||
      sample.simTicks < 0
    ) {
      return false;
    }
    this.frameMsBuffer[this.cursor] = sample.frameMs;
    this.simTicksBuffer[this.cursor] = sample.simTicks;
    this.clampedBuffer[this.cursor] = sample.clampedAccumulator ? 1 : 0;
    this.cursor = (this.cursor + 1) % this.windowSize;
    if (this.count < this.windowSize) {
      this.count++;
    }
    return true;
  }

  summarize(
    setting: RefreshRateSetting = this.defaultSetting,
    detectedHz: number = this.defaultDetectedHz,
    options?: FramePacingSummaryOptions
  ): FramePacingReport {
    const targetCapHz = resolveTargetCapHz(setting, detectedHz);
    const targetFrameMs = 1000 / targetCapHz;
    const count = this.count;

    if (count === 0) {
      return {
        sampleCount: 0,
        targetCapHz,
        targetFrameMs,
        p50Ms: 0,
        p95Ms: 0,
        p99Ms: 0,
        maxMs: 0,
        avgMs: 0,
        avgFps: 0,
        onePercentLowFps: 0,
        missedVsyncCount: 0,
        missedVsyncRatio: 0,
        hitchCount: 0,
        simClampCount: 0,
        avgSimTicksPerFrame: 0,
      };
    }

    const missToleranceRatio = normalizeMissToleranceRatio(
      options?.missToleranceRatio,
      this.defaultMissToleranceRatio
    );
    const hitchMultiplier = normalizeHitchMultiplier(
      options?.hitchMultiplier,
      this.defaultHitchMultiplier
    );
    const missThresholdMs = targetFrameMs * (1 + missToleranceRatio);
    const hitchThresholdMs = targetFrameMs * hitchMultiplier;

    let totalFrameMs = 0;
    let totalSimTicks = 0;
    let missedVsyncCount = 0;
    let hitchCount = 0;
    let simClampCount = 0;

    for (let i = 0; i < count; i++) {
      const frameMs = this.frameMsBuffer[i];
      this.scratchFrameMs[i] = frameMs;
      totalFrameMs += frameMs;
      totalSimTicks += this.simTicksBuffer[i];
      if (frameMs > missThresholdMs) missedVsyncCount++;
      if (frameMs > hitchThresholdMs) hitchCount++;
      simClampCount += this.clampedBuffer[i];
    }

    const activeSorted =
      count === this.windowSize ? this.scratchFrameMs : this.scratchFrameMs.subarray(0, count);
    activeSorted.sort();

    const avgMs = totalFrameMs / count;
    return {
      sampleCount: count,
      targetCapHz,
      targetFrameMs,
      p50Ms: nearestRankPercentile(activeSorted, count, 0.5),
      p95Ms: nearestRankPercentile(activeSorted, count, 0.95),
      p99Ms: nearestRankPercentile(activeSorted, count, 0.99),
      maxMs: activeSorted[count - 1],
      avgMs,
      avgFps: 1000 / avgMs,
      onePercentLowFps: computeOnePercentLowFps(activeSorted, count),
      missedVsyncCount,
      missedVsyncRatio: missedVsyncCount / count,
      hitchCount,
      simClampCount,
      avgSimTicksPerFrame: totalSimTicks / count,
    };
  }
}

export function evaluateFramePacingVerdict(
  report: FramePacingReport,
  thresholds?: Partial<FramePacingGateThresholds>
): FramePacingVerdict {
  const minSampleCount = resolveThreshold(
    thresholds?.minSampleCount,
    DEFAULT_FRAME_PACING_GATE_THRESHOLDS.minSampleCount
  );
  const maxP95BudgetMultiplier = resolveThreshold(
    thresholds?.maxP95BudgetMultiplier,
    DEFAULT_FRAME_PACING_GATE_THRESHOLDS.maxP95BudgetMultiplier
  );
  const maxMissedVsyncRatio = resolveThreshold(
    thresholds?.maxMissedVsyncRatio,
    DEFAULT_FRAME_PACING_GATE_THRESHOLDS.maxMissedVsyncRatio
  );
  const maxHitchCount = resolveThreshold(
    thresholds?.maxHitchCount,
    DEFAULT_FRAME_PACING_GATE_THRESHOLDS.maxHitchCount
  );
  const maxSimClampCount = resolveThreshold(
    thresholds?.maxSimClampCount,
    DEFAULT_FRAME_PACING_GATE_THRESHOLDS.maxSimClampCount
  );

  const reasons: string[] = [];

  if (!Number.isFinite(report.sampleCount) || report.sampleCount < minSampleCount) {
    reasons.push(`sampleCount ${report.sampleCount} below minimum ${minSampleCount}`);
  }

  if (!Number.isFinite(report.targetFrameMs) || report.targetFrameMs <= 0) {
    reasons.push(`invalid targetFrameMs ${report.targetFrameMs}`);
  } else {
    const maxAllowedP95Ms = report.targetFrameMs * maxP95BudgetMultiplier;
    if (!Number.isFinite(report.p95Ms) || report.p95Ms > maxAllowedP95Ms) {
      reasons.push(
        `p95Ms ${report.p95Ms.toFixed(2)}ms exceeds ${maxAllowedP95Ms.toFixed(2)}ms (${maxP95BudgetMultiplier}x target)`
      );
    }
  }

  if (!Number.isFinite(report.missedVsyncRatio) || report.missedVsyncRatio > maxMissedVsyncRatio) {
    reasons.push(
      `missedVsyncRatio ${report.missedVsyncRatio.toFixed(4)} exceeds ${maxMissedVsyncRatio}`
    );
  }

  if (!Number.isFinite(report.hitchCount) || report.hitchCount > maxHitchCount) {
    reasons.push(`hitchCount ${report.hitchCount} exceeds ${maxHitchCount}`);
  }

  if (!Number.isFinite(report.simClampCount) || report.simClampCount > maxSimClampCount) {
    reasons.push(`simClampCount ${report.simClampCount} exceeds ${maxSimClampCount}`);
  }

  return {
    pass: reasons.length === 0,
    reasons,
  };
}
