import type {
  DemoArchive,
  DemoCheckpoint,
  DemoHeader,
  DemoTickInput,
} from '../types';
import {
  CHECKPOINT_HP_SCALE,
  CHECKPOINT_POS_SCALE,
  CURRENT_MAP_VERSION,
  CURRENT_SIM_VERSION,
  DEMO_BUTTON_MASK,
  DEMO_FORMAT_VERSION,
  DEMO_LIMITS,
  DEMO_TICK_RATE,
  FNV1A_OFFSET_BASIS,
  computeHeaderRollingHash,
  dequantizeFixedInt32,
  dequantizeMicroRad,
  quantizeFixedInt32,
  quantizePitchMicroRad,
  quantizeYawMicroRad,
  updateDemoRollingHash,
} from './demoFormat';

export interface DemoStartOptions {
  seed: number;
  demoFormat?: number;
  simVersion?: string;
  mapVersion?: string;
  tickRate?: number;
  createdAtMs?: number;
  runId?: string;
  playerName?: string;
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

function normalizeHeader(options: DemoStartOptions): DemoHeader {
  const demoFormat = options.demoFormat ?? DEMO_FORMAT_VERSION;
  if (demoFormat !== DEMO_FORMAT_VERSION) {
    throw new RangeError(`Unsupported demo format version: ${demoFormat}`);
  }
  const tickRate = options.tickRate ?? DEMO_TICK_RATE;
  if (
    !Number.isInteger(tickRate) ||
    tickRate < DEMO_LIMITS.MIN_TICK_RATE ||
    tickRate > DEMO_LIMITS.MAX_TICK_RATE
  ) {
    throw new RangeError(`Demo tickRate out of bounds: ${tickRate}`);
  }
  const simVersion = options.simVersion ?? CURRENT_SIM_VERSION;
  const mapVersion = options.mapVersion ?? CURRENT_MAP_VERSION;
  if (!simVersion || !mapVersion) {
    throw new RangeError('simVersion and mapVersion must be non-empty strings');
  }
  const seed = Number.isFinite(options.seed) ? Math.trunc(options.seed) >>> 0 : 0;
  const createdAtMs =
    options.createdAtMs !== undefined && Number.isFinite(options.createdAtMs)
      ? Math.max(0, Math.trunc(options.createdAtMs))
      : Date.now();

  const header: DemoHeader = {
    demoFormat,
    simVersion,
    mapVersion,
    seed,
    tickRate,
    createdAtMs,
  };
  if (options.runId) {
    header.runId = options.runId;
  }
  if (options.playerName) {
    header.playerName = options.playerName;
  }
  return header;
}

function cloneHeader(header: DemoHeader): DemoHeader {
  const copy: DemoHeader = {
    demoFormat: header.demoFormat,
    simVersion: header.simVersion,
    mapVersion: header.mapVersion,
    seed: header.seed >>> 0,
    tickRate: header.tickRate,
    createdAtMs: header.createdAtMs,
  };
  if (header.runId !== undefined) {
    copy.runId = header.runId;
  }
  if (header.playerName !== undefined) {
    copy.playerName = header.playerName;
  }
  return copy;
}

export class DemoRecorder {
  private buttonsBuf: Uint16Array;
  private yawBuf: Int32Array;
  private pitchBuf: Int32Array;
  private checkpoints: DemoCheckpoint[] = [];
  private header: DemoHeader | null = null;
  private tickCount = 0;
  private rollingHash = FNV1A_OFFSET_BASIS;
  private recording = false;

  constructor(initialCapacity: number = DEFAULT_INITIAL_CAPACITY) {
    const cap = Math.max(
      64,
      Math.min(DEMO_LIMITS.MAX_TICKS, Math.floor(initialCapacity))
    );
    this.buttonsBuf = new Uint16Array(cap);
    this.yawBuf = new Int32Array(cap);
    this.pitchBuf = new Int32Array(cap);
  }

  public start(header: DemoStartOptions): void {
    const normalized = normalizeHeader(header);
    this.header = normalized;
    this.tickCount = 0;
    this.checkpoints.length = 0;
    this.rollingHash = computeHeaderRollingHash(normalized);
    this.recording = true;
  }

  public isRecording(): boolean {
    return this.recording;
  }

  public getTickCount(): number {
    return this.tickCount;
  }

  public getRollingHash(): number {
    return this.rollingHash;
  }

  public recordTick(input: DemoTickInput): void {
    const buttons = input.buttons & DEMO_BUTTON_MASK;
    const yawMicroRad = quantizeYawMicroRad(input.yaw);
    const pitchMicroRad = quantizePitchMicroRad(input.pitch);
    this.recordTickQuantized(buttons, yawMicroRad, pitchMicroRad);
  }

  public recordTickQuantized(
    buttons: number,
    yawMicroRad: number,
    pitchMicroRad: number
  ): void {
    if (!this.recording) {
      throw new Error('DemoRecorder is not active; call start() before recording ticks');
    }
    if (this.tickCount >= DEMO_LIMITS.MAX_TICKS) {
      throw new RangeError('DemoRecorder exceeded maximum tick limit');
    }
    if (this.tickCount === this.buttonsBuf.length) {
      this.growBuffers();
    }

    const maskedButtons = buttons & DEMO_BUTTON_MASK;
    const quantizedYaw = yawMicroRad | 0;
    const quantizedPitch = pitchMicroRad | 0;

    const index = this.tickCount;
    this.buttonsBuf[index] = maskedButtons;
    this.yawBuf[index] = quantizedYaw;
    this.pitchBuf[index] = quantizedPitch;
    this.rollingHash = updateDemoRollingHash(
      this.rollingHash,
      maskedButtons,
      quantizedYaw,
      quantizedPitch
    );
    this.tickCount = index + 1;
  }

  public recordCheckpoint(checkpoint: DemoCheckpoint): void {
    if (!this.recording) {
      throw new Error('DemoRecorder is not active; call start() before recording checkpoints');
    }
    if (this.checkpoints.length >= DEMO_LIMITS.MAX_CHECKPOINTS) {
      throw new RangeError('DemoRecorder exceeded maximum checkpoint limit');
    }
    const tick = Math.trunc(checkpoint.tick);
    if (!Number.isFinite(checkpoint.tick) || tick < 0 || tick > this.tickCount) {
      throw new RangeError('Checkpoint tick must be within [0, tickCount]');
    }
    if (this.checkpoints.length > 0) {
      const prevTick = this.checkpoints[this.checkpoints.length - 1].tick;
      if (tick < prevTick) {
        throw new RangeError('Checkpoint ticks must be monotonically non-decreasing');
      }
    }

    this.checkpoints.push({
      tick: tick >>> 0,
      stateHash: checkpoint.stateHash >>> 0,
      wave: Math.max(0, Math.trunc(checkpoint.wave)) >>> 0,
      kills: Math.max(0, Math.trunc(checkpoint.kills)) >>> 0,
      hp: dequantizeFixedInt32(
        quantizeFixedInt32(checkpoint.hp, CHECKPOINT_HP_SCALE),
        CHECKPOINT_HP_SCALE
      ),
      posX: dequantizeFixedInt32(
        quantizeFixedInt32(checkpoint.posX, CHECKPOINT_POS_SCALE),
        CHECKPOINT_POS_SCALE
      ),
      posY: dequantizeFixedInt32(
        quantizeFixedInt32(checkpoint.posY, CHECKPOINT_POS_SCALE),
        CHECKPOINT_POS_SCALE
      ),
      posZ: dequantizeFixedInt32(
        quantizeFixedInt32(checkpoint.posZ, CHECKPOINT_POS_SCALE),
        CHECKPOINT_POS_SCALE
      ),
    });
  }

  public finalize(): DemoArchive {
    if (!this.recording || this.header === null) {
      throw new Error('DemoRecorder is not active; call start() before finalize()');
    }
    this.recording = false;

    const count = this.tickCount;
    const checkpointsCopy: DemoCheckpoint[] = new Array(this.checkpoints.length);
    for (let i = 0; i < this.checkpoints.length; i++) {
      const cp = this.checkpoints[i];
      checkpointsCopy[i] = {
        tick: cp.tick,
        stateHash: cp.stateHash,
        wave: cp.wave,
        kills: cp.kills,
        hp: cp.hp,
        posX: cp.posX,
        posY: cp.posY,
        posZ: cp.posZ,
      };
    }

    return {
      header: cloneHeader(this.header),
      tickCount: count,
      buttons: this.buttonsBuf.slice(0, count),
      yawMicroRad: this.yawBuf.slice(0, count),
      pitchMicroRad: this.pitchBuf.slice(0, count),
      checkpoints: checkpointsCopy,
      rollingHash: this.rollingHash,
    };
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
    if (
      archive.tickCount < 0 ||
      archive.buttons.length < archive.tickCount ||
      archive.yawMicroRad.length < archive.tickCount ||
      archive.pitchMicroRad.length < archive.tickCount
    ) {
      throw new RangeError('Invalid DemoArchive: tick buffers shorter than tickCount');
    }
    this.archive = archive;
  }

  public getHeader(): DemoHeader {
    return cloneHeader(this.archive.header);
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
    this.cursor = tick;
  }

  public readNextTick(out?: DemoTickInput): DemoTickInput | null {
    if (this.cursor >= this.archive.tickCount) {
      return null;
    }
    const idx = this.cursor;
    this.cursor = idx + 1;
    return this.populateTick(idx, out);
  }

  public readTickAt(tick: number, out?: DemoTickInput): DemoTickInput | null {
    if (!Number.isInteger(tick) || tick < 0 || tick >= this.archive.tickCount) {
      return null;
    }
    return this.populateTick(tick, out);
  }

  public getCheckpoints(): readonly DemoCheckpoint[] {
    return this.archive.checkpoints;
  }

  public getCheckpointAtTick(tick: number): DemoCheckpoint | null {
    const cps = this.archive.checkpoints;
    let lo = 0;
    let hi = cps.length - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >>> 1;
      const midTick = cps[mid].tick;
      if (midTick === tick) {
        return cps[mid];
      }
      if (midTick < tick) {
        lo = mid + 1;
      } else {
        hi = mid - 1;
      }
    }
    return null;
  }

  public findNearestCheckpointAtOrBefore(tick: number): DemoCheckpoint | null {
    const cps = this.archive.checkpoints;
    let lo = 0;
    let hi = cps.length - 1;
    let found: DemoCheckpoint | null = null;
    while (lo <= hi) {
      const mid = (lo + hi) >>> 1;
      if (cps[mid].tick <= tick) {
        found = cps[mid];
        lo = mid + 1;
      } else {
        hi = mid - 1;
      }
    }
    return found;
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
    const canSimulate = formatSupported && simSupported && mapSupported;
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

  private populateTick(index: number, out?: DemoTickInput): DemoTickInput {
    const target: DemoTickInput = out ?? { buttons: 0, yaw: 0, pitch: 0 };
    target.buttons = this.archive.buttons[index];
    target.yaw = dequantizeMicroRad(this.archive.yawMicroRad[index]);
    target.pitch = dequantizeMicroRad(this.archive.pitchMicroRad[index]);
    return target;
  }
}
