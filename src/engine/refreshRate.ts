export const SELECTABLE_REFRESH_RATES = [60, 75, 120, 144, 165, 240, 360] as const;
export const STANDARD_REFRESH_RATES = [60, 75, 90, 100, 120, 144, 165, 180, 240, 300, 360, 480] as const;
export type RefreshRateSetting = 'auto' | (typeof SELECTABLE_REFRESH_RATES)[number];

export function snapDetectedRefreshRate(rawHz: number): number {
  if (!Number.isFinite(rawHz) || rawHz <= 0) return 60;
  const hz = Math.max(24, Math.min(540, rawHz));
  let nearest: number = STANDARD_REFRESH_RATES[0];
  for (const standard of STANDARD_REFRESH_RATES) {
    if (Math.abs(standard - hz) < Math.abs(nearest - hz)) nearest = standard;
  }
  const tolerance = Math.max(4, nearest * 0.06);
  return hz >= nearest - tolerance && hz <= nearest + tolerance ? nearest : Math.round(hz);
}

export class RefreshRateDetector {
  private readonly intervals = new Float64Array(30).fill(Infinity);
  private readonly sorted = new Float64Array(this.intervals.length);
  private count = 0;
  private cursor = 0;
  private detectedHz = 60;

  sample(deltaMs: number): number {
    if (!(deltaMs > 1.5 && deltaMs <= 100)) return this.detectedHz;
    this.intervals[this.cursor] = deltaMs;
    this.cursor = (this.cursor + 1) % this.intervals.length;
    this.count = Math.min(this.count + 1, this.intervals.length);
    if (this.hasDetection()) {
      this.sorted.set(this.intervals);
      this.sorted.sort();
      const middle = Math.floor(this.count / 2);
      const median = (this.sorted[middle] + this.sorted[Math.floor((this.count - 1) / 2)]) / 2;
      this.detectedHz = snapDetectedRefreshRate(1000 / median);
    }
    return this.detectedHz;
  }

  getDetectedHz(): number {
    return this.detectedHz;
  }

  hasDetection(): boolean {
    return this.count >= 12;
  }

  reset(): void {
    this.intervals.fill(Infinity);
    this.count = 0;
    this.cursor = 0;
    this.detectedHz = 60;
  }
}

export class FramePacer {
  private nextDueMs: number | null = null;

  shouldRender(nowMs: number, target: RefreshRateSetting): boolean {
    if (target === 'auto') {
      this.reset();
      return true;
    }
    const intervalMs = 1000 / target;
    const due = this.nextDueMs ?? nowMs;
    if (nowMs + Math.min(1.5, intervalMs * 0.12) < due) return false;
    this.nextDueMs = due + intervalMs;
    if (this.nextDueMs <= nowMs) this.nextDueMs = nowMs + intervalMs;
    return true;
  }

  reset(): void {
    this.nextDueMs = null;
  }
}

export function computeFpsStatusLevel(fps: number, targetHz: number): 0 | 1 | 2 {
  if (fps <= 0) return 0;
  if (fps < Math.min(30, targetHz * 0.5)) return 2;
  return fps < Math.min(55, targetHz * 0.9) ? 1 : 0;
}

export function effectiveRefreshCapHz(setting: RefreshRateSetting, detectedHz: number): number {
  return setting === 'auto' ? detectedHz : Math.min(setting, detectedHz);
}
