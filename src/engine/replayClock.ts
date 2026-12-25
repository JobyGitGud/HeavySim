const speeds = [0.25, 0.5, 1, 2, 4] as const;
const speedScale = 4;
const unitsPerTick = 1_000_000n * BigInt(speedScale);

export type ReplaySpeed = (typeof speeds)[number];
export type ReplayStep = (tick: number, stepSeconds: number) => void;

export interface ReplayClockOptions {
  tickCount: number;
  tickRate: number;
  maxTicksPerAdvance: number;
}

function requireInteger(name: string, value: number, minimum: number): void {
  if (!Number.isSafeInteger(value) || value < minimum) {
    throw new RangeError(`${name} must be a safe integer >= ${minimum}`);
  }
}

export class ReplayClock {
  private readonly tickRate: bigint;
  private readonly stepSeconds: number;
  private readonly maxTicksPerAdvance: number;
  private readonly endUnits: bigint;
  private elapsedUnits = 0n;
  private cursor = 0;
  private speed: ReplaySpeed = 1;
  private paused = false;
  private advancing = false;

  constructor({ tickCount, tickRate, maxTicksPerAdvance }: ReplayClockOptions) {
    requireInteger('tickCount', tickCount, 0);
    requireInteger('tickRate', tickRate, 1);
    requireInteger('maxTicksPerAdvance', maxTicksPerAdvance, 1);
    this.tickRate = BigInt(tickRate);
    this.stepSeconds = 1 / tickRate;
    this.maxTicksPerAdvance = maxTicksPerAdvance;
    this.endUnits = BigInt(tickCount) * unitsPerTick;
  }

  get nextTick(): number {
    return this.cursor;
  }

  get pendingTicks(): number {
    return Number(this.elapsedUnits / unitsPerTick) - this.cursor;
  }

  get finished(): boolean {
    return this.elapsedUnits === this.endUnits && this.pendingTicks === 0;
  }

  setSpeed(speed: ReplaySpeed): void {
    if (!speeds.includes(speed)) throw new RangeError('Invalid replay speed');
    this.speed = speed;
  }

  pause(): void {
    this.paused = true;
  }

  resume(): void {
    this.paused = false;
  }

  restart(): void {
    if (this.advancing) throw new Error('Cannot restart during a replay step');
    this.cursor = 0;
    this.elapsedUnits = 0n;
    this.paused = false;
  }

  advance(elapsedUs: number, step: ReplayStep): number {
    requireInteger('elapsedUs', elapsedUs, 0);
    if (typeof step !== 'function') throw new TypeError('Expected a replay step function');
    if (this.advancing) throw new Error('Cannot advance during a replay step');
    if (this.paused || this.finished) return 0;

    this.elapsedUnits += BigInt(elapsedUs) * this.tickRate * BigInt(this.speed * speedScale);
    if (this.elapsedUnits > this.endUnits) this.elapsedUnits = this.endUnits;

    const start = this.cursor;
    const stop = start + Math.min(this.pendingTicks, this.maxTicksPerAdvance);
    this.advancing = true;
    try {
      while (this.cursor < stop && !this.paused) {
        step(this.cursor++, this.stepSeconds);
      }
    } finally {
      this.advancing = false;
    }
    return this.cursor - start;
  }
}
