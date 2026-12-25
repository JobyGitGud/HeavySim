import type { DemoArchive, DemoCheckpoint, DemoHeader, DemoTickInput } from '../types';
import {
  CURRENT_MAP_VERSION,
  CURRENT_SIM_VERSION,
  DEMO_FORMAT_VERSION,
  DEMO_LIMITS,
  DEMO_TICK_RATE,
  type DemoPlaybackHeader,
  FNV1A_OFFSET_BASIS,
  computeHeaderRollingHash,
  dequantizeMicroRad,
  normalizeDemoCheckpoint,
  normalizeDemoHeader,
  quantizePitchMicroRad,
  quantizeYawMicroRad,
  updateDemoRollingHash,
  snapshotDemoArchive,
} from './demoFormat';

export interface DemoStartOptions extends Partial<DemoHeader> {
  seed: number;
}

export interface DemoCompatibilityInfo {
  demoFormat: number;
  currentDemoFormat: number;
  simVersion: string;
  currentSimVersion: string;
  mapVersion: string;
  currentMapVersion: string;
  tickRate: number;
  currentTickRate: number;
  formatSupported: boolean;
  simSupported: boolean;
  mapSupported: boolean;
  matchesCurrentSim: boolean;
  matchesCurrentMap: boolean;
  matchesCurrentTickRate: boolean;
  canSimulate: boolean;
  isFullyCurrent: boolean;
}

const DEFAULT_INITIAL_CAPACITY = 16_384;
const DEFAULT_SUPPORTED_SIM_VERSIONS: readonly string[] = [CURRENT_SIM_VERSION];
const DEFAULT_SUPPORTED_MAP_VERSIONS: readonly string[] = [CURRENT_MAP_VERSION];

function startHeader({
  seed, demoFormat = DEMO_FORMAT_VERSION, tickRate = DEMO_TICK_RATE,
  simVersion = CURRENT_SIM_VERSION, mapVersion = CURRENT_MAP_VERSION,
  createdAtMs = Date.now(), runId, playerName,
}: DemoStartOptions): DemoHeader {
  return normalizeDemoHeader({
    demoFormat, tickRate, simVersion, mapVersion, seed, createdAtMs, runId, playerName,
  });
}

function writeTick(out: DemoTickInput, buttons: number, yaw: number, pitch: number): DemoTickInput {
  out.buttons = buttons === 0 ? 0 : buttons;
  out.yaw = dequantizeMicroRad(yaw);
  out.pitch = dequantizeMicroRad(pitch);
  return out;
}

export class DemoRecorder {
  private buttonsBuf: Uint16Array;
  private yawBuf: Int32Array;
  private pitchBuf: Int32Array;
  private checkpoints: DemoCheckpoint[] = [];
  private header: DemoHeader | null = null;
  private tickCount = 0;
  private rollingHash = FNV1A_OFFSET_BASIS;

  constructor(initialCapacity: number = DEFAULT_INITIAL_CAPACITY) {
    if (!Number.isSafeInteger(initialCapacity) || initialCapacity < 0) {
      throw new RangeError('DemoRecorder capacity must be a nonnegative safe integer');
    }
    const cap = Math.max(64, Math.min(DEMO_LIMITS.MAX_TICKS, initialCapacity));
    this.buttonsBuf = new Uint16Array(cap);
    this.yawBuf = new Int32Array(cap);
    this.pitchBuf = new Int32Array(cap);
  }

  public start(options: DemoStartOptions): void {
    const header = startHeader(options);
    if (header.tickRate !== DEMO_TICK_RATE) throw new RangeError(`Recording requires ${DEMO_TICK_RATE} Hz`);
    const hash = computeHeaderRollingHash(header);
    this.header = header;
    this.tickCount = 0;
    this.checkpoints = [];
    this.rollingHash = hash;
  }

  public isRecording(): boolean {
    return this.header !== null;
  }

  public getTickCount(): number {
    return this.tickCount;
  }

  public getRollingHash(): number {
    return this.rollingHash;
  }

  public recordTick(input: DemoTickInput, canonicalInput?: DemoTickInput): void {
    this.recordTickQuantized(
      input.buttons, quantizeYawMicroRad(input.yaw), quantizePitchMicroRad(input.pitch), canonicalInput
    );
  }

  public recordTickQuantized(
    buttons: number, yawMicroRad: number, pitchMicroRad: number, canonicalInput?: DemoTickInput
  ): void {
    if (!this.header) throw new Error('DemoRecorder is not active');
    if (this.tickCount >= DEMO_LIMITS.MAX_TICKS) {
      throw new RangeError('DemoRecorder exceeded maximum tick limit');
    }
    const hash = updateDemoRollingHash(this.rollingHash, buttons, yawMicroRad, pitchMicroRad);
    if (this.tickCount === this.buttonsBuf.length) this.growBuffers();
    if (canonicalInput) writeTick(canonicalInput, buttons, yawMicroRad, pitchMicroRad);
    const index = this.tickCount;
    this.buttonsBuf[index] = buttons;
    this.yawBuf[index] = yawMicroRad;
    this.pitchBuf[index] = pitchMicroRad;
    this.rollingHash = hash;
    this.tickCount++;
  }

  public recordCheckpoint(checkpoint: DemoCheckpoint): void {
    if (!this.header) throw new Error('DemoRecorder is not active');
    if (this.checkpoints.length >= DEMO_LIMITS.MAX_CHECKPOINTS) {
      throw new RangeError('DemoRecorder exceeded maximum checkpoint limit');
    }
    const previousTick = this.checkpoints.at(-1)?.tick ?? 0;
    this.checkpoints.push(normalizeDemoCheckpoint(checkpoint, this.tickCount, previousTick));
  }

  public finalize(): DemoArchive {
    if (!this.header) throw new Error('DemoRecorder is not active');
    const archive: DemoArchive = {
      header: this.header,
      tickCount: this.tickCount,
      buttons: this.buttonsBuf.slice(0, this.tickCount),
      yawMicroRad: this.yawBuf.slice(0, this.tickCount),
      pitchMicroRad: this.pitchBuf.slice(0, this.tickCount),
      checkpoints: this.checkpoints,
      rollingHash: this.rollingHash,
    };
    this.header = null;
    this.checkpoints = [];
    return archive;
  }

  private growBuffers(): void {
    const nextCapacity = Math.min(DEMO_LIMITS.MAX_TICKS, this.buttonsBuf.length * 2);
    const nextButtons = new Uint16Array(nextCapacity);
    const nextYaw = new Int32Array(nextCapacity);
    const nextPitch = new Int32Array(nextCapacity);
    nextButtons.set(this.buttonsBuf);
    nextYaw.set(this.yawBuf);
    nextPitch.set(this.pitchBuf);
    this.buttonsBuf = nextButtons;
    this.yawBuf = nextYaw;
    this.pitchBuf = nextPitch;
  }
}

export class DemoReader {
  private readonly archive: DemoArchive;
  private cursor = 0;

  constructor(archive: DemoArchive) {
    this.archive = snapshotDemoArchive(archive);
    for (const checkpoint of this.archive.checkpoints) Object.freeze(checkpoint);
    Object.freeze(this.archive.checkpoints);
  }

  public getHeader(): DemoHeader {
    return { ...this.archive.header };
  }

  public getPlaybackHeader(
    supportedSimVersions?: readonly string[], supportedMapVersions?: readonly string[]
  ): DemoPlaybackHeader {
    const { canSimulate } = this.getCompatibility(supportedSimVersions, supportedMapVersions);
    if (!canSimulate) throw new RangeError('Unsupported demo simulation, map or tick rate');
    return { ...this.archive.header, tickRate: DEMO_TICK_RATE };
  }

  public getTickCount(): number {
    return this.archive.tickCount;
  }

  public getRollingHash(): number {
    return this.archive.rollingHash;
  }

  public getCursor(): number {
    return this.cursor;
  }

  public hasMoreTicks(): boolean {
    return this.cursor < this.archive.tickCount;
  }

  public remainingTicks(): number {
    return this.archive.tickCount - this.cursor;
  }

  public reset(): void {
    this.cursor = 0;
  }

  public seekTick(tick: number): void {
    if (!Number.isInteger(tick) || tick < 0 || tick > this.archive.tickCount) {
      throw new RangeError(`Tick index out of bounds: ${tick}`);
    }
    this.cursor = tick >>> 0;
  }

  public readNextTick(out?: DemoTickInput): DemoTickInput | null {
    const input = this.readTickAt(this.cursor, out);
    if (input) this.cursor++;
    return input;
  }

  public readTickAt(tick: number, out?: DemoTickInput): DemoTickInput | null {
    if (!Number.isInteger(tick) || tick < 0 || tick >= this.archive.tickCount) return null;
    const { buttons, yawMicroRad, pitchMicroRad } = this.archive;
    return writeTick(out ?? { buttons: 0, yaw: 0, pitch: 0 }, buttons[tick], yawMicroRad[tick], pitchMicroRad[tick]);
  }

  public getCheckpoints(): readonly Readonly<DemoCheckpoint>[] {
    return this.archive.checkpoints;
  }

  public getCheckpointAtTick(tick: number): Readonly<DemoCheckpoint> | null {
    const closest = this.findNearestCheckpointAtOrBefore(tick);
    return closest?.tick === tick ? closest : null;
  }

  public findNearestCheckpointAtOrBefore(tick: number): Readonly<DemoCheckpoint> | null {
    if (!Number.isSafeInteger(tick) || tick < 0) return null;
    const cps = this.archive.checkpoints;
    let lo = 0;
    let hi = cps.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (cps[mid].tick <= tick) lo = mid + 1;
      else hi = mid;
    }
    return lo > 0 ? cps[lo - 1] : null;
  }

  public getCompatibility(
    supportedSimVersions: readonly string[] = DEFAULT_SUPPORTED_SIM_VERSIONS,
    supportedMapVersions: readonly string[] = DEFAULT_SUPPORTED_MAP_VERSIONS
  ): DemoCompatibilityInfo {
    const { header } = this.archive;
    const formatSupported = header.demoFormat === DEMO_FORMAT_VERSION;
    const simSupported = supportedSimVersions.includes(header.simVersion);
    const mapSupported = supportedMapVersions.includes(header.mapVersion);
    const matchesCurrentSim = header.simVersion === CURRENT_SIM_VERSION;
    const matchesCurrentMap = header.mapVersion === CURRENT_MAP_VERSION;
    const matchesCurrentTickRate = header.tickRate === DEMO_TICK_RATE;
    const canSimulate = formatSupported && simSupported && mapSupported && matchesCurrentTickRate;
    const isFullyCurrent =
      formatSupported && matchesCurrentSim && matchesCurrentMap && matchesCurrentTickRate;

    return {
      demoFormat: header.demoFormat,
      currentDemoFormat: DEMO_FORMAT_VERSION,
      simVersion: header.simVersion,
      currentSimVersion: CURRENT_SIM_VERSION,
      mapVersion: header.mapVersion,
      currentMapVersion: CURRENT_MAP_VERSION,
      tickRate: header.tickRate,
      currentTickRate: DEMO_TICK_RATE,
      formatSupported,
      simSupported,
      mapSupported,
      matchesCurrentSim,
      matchesCurrentMap,
      matchesCurrentTickRate,
      canSimulate,
      isFullyCurrent,
    };
  }
}
