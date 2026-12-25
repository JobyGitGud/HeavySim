import type {
  DemoArchive,
  DemoCheckpoint,
  DemoHeader,
} from '../types';
import { FNV1A_OFFSET_BASIS, FNV1A_PRIME, fnv1aMixUint32 as fnv1aUpdateUint32, isUint32 } from './prng';

export { FNV1A_OFFSET_BASIS, FNV1A_PRIME, fnv1aUpdateUint32 };

export const DEMO_FORMAT_VERSION = 1;
export const CURRENT_SIM_VERSION = 'sim-2026-12-v1';
export const CURRENT_MAP_VERSION = 'arena-v1';
export const DEMO_TICK_RATE = 200;
export type DemoPlaybackHeader = DemoHeader & { tickRate: typeof DEMO_TICK_RATE };

const magic = new Uint8Array([0x48, 0x53, 0x44, 0x4d]);
export const DEMO_MAGIC = magic.slice();
export const ANGLE_MICRO_RAD_SCALE = 1_000_000;
export const CHECKPOINT_POS_SCALE = 64;
export const CHECKPOINT_HP_SCALE = 64;

export const DEMO_LIMITS = Object.freeze({
  MAX_BINARY_BYTES: 8 * 1024 * 1024,
  MAX_TICKS: DEMO_TICK_RATE * 60 * 60,
  MAX_CHECKPOINTS: 16_384,
  MAX_STRING_BYTES: 128,
  MIN_TICK_RATE: 1,
  MAX_TICK_RATE: 1000,
});

export const DEMO_BUTTON = Object.freeze({
  FORWARD: 1 << 0,
  BACK: 1 << 1,
  LEFT: 1 << 2,
  RIGHT: 1 << 3,
  JUMP: 1 << 4,
  CROUCH: 1 << 5,
  WALK: 1 << 6,
  FIRE: 1 << 7,
  ALT_FIRE: 1 << 8,
} as const);

export const DEMO_BUTTON_MASK = Object.values(DEMO_BUTTON).reduce((mask, bit) => mask | bit, 0);

export interface DemoButtonState {
  forward: boolean;
  back: boolean;
  left: boolean;
  right: boolean;
  jump: boolean;
  crouch: boolean;
  walk: boolean;
  fire: boolean;
  altFire: boolean;
}

export type DemoDecodeErrorCode =
  | 'INVALID_TYPE'
  | 'TOO_SMALL'
  | 'TOO_LARGE'
  | 'INVALID_MAGIC'
  | 'UNSUPPORTED_FORMAT_VERSION'
  | 'INVALID_TICK_RATE'
  | 'INVALID_TIMESTAMP'
  | 'INVALID_STRING'
  | 'TICK_COUNT_EXCEEDS_LIMIT'
  | 'CHECKPOINT_COUNT_EXCEEDS_LIMIT'
  | 'TRUNCATED_DATA'
  | 'INVALID_VARINT'
  | 'INVALID_OPCODE'
  | 'INVALID_BUTTON_MASK'
  | 'ANGLE_OUT_OF_RANGE'
  | 'TICK_STREAM_OVERFLOW'
  | 'TICK_STREAM_UNDERFLOW'
  | 'INVALID_CHECKPOINT'
  | 'TRAILING_DATA'
  | 'CHECKSUM_MISMATCH'
  | 'ROLLING_HASH_MISMATCH'
  | 'INVALID_BASE64URL';

export type DemoDecodeResult =
  | { ok: true; archive: DemoArchive }
  | { ok: false; code: DemoDecodeErrorCode; message: string };

const TWO_PI = Math.PI * 2;
const HALF_PI = Math.PI / 2;
const PI_MICRO_RAD = Math.round(Math.PI * ANGLE_MICRO_RAD_SCALE);
const MAX_PITCH_MICRO_RAD = Math.round(HALF_PI * ANGLE_MICRO_RAD_SCALE);
const MIN_BINARY_BYTES = 42;
const MIN_CHECKPOINT_WIRE_BYTES = 11;
const MIN_DELTA_WIRE_BYTES = 2;
const INT32_MIN = -2147483648;
const INT32_MAX = 2147483647;
const UINT32_MOD = 0x100000000;

const OP_RLE_FLAG = 0x80;
const OP_RLE_COUNT_MASK = 0x7f;
const OP_HAS_BUTTONS = 0x01;
const OP_HAS_YAW_DELTA = 0x02;
const OP_HAS_PITCH_DELTA = 0x04;
const OP_RESERVED_MASK = 0x78;

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

const textScratch = new Uint8Array(3 * DEMO_LIMITS.MAX_STRING_BYTES);

function validateHeaderString(value: unknown, field: string): string {
  if (typeof value !== 'string' || value.length > DEMO_LIMITS.MAX_STRING_BYTES ||
      /[\ud800-\udfff]/u.test(value) || (value.length * 3 > DEMO_LIMITS.MAX_STRING_BYTES &&
        textEncoder.encodeInto(value, textScratch).written > DEMO_LIMITS.MAX_STRING_BYTES)) {
    throw new TypeError(`Invalid UTF-8 or excessive length for ${field}`);
  }
  return value;
}

export function validateDemoVersion(value: unknown, field: 'simVersion' | 'mapVersion'): string {
  const version = validateHeaderString(value, field);
  if (!version.trim()) throw new TypeError(`${field} must be nonblank`);
  return version;
}

const scratchFloatBuf = new ArrayBuffer(8);
const scratchFloatView = new DataView(scratchFloatBuf);

const BASE64URL_ALPHABET = textEncoder.encode('ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_');
const BASE64URL_DECODE_TABLE = new Int8Array(128).fill(-1);
for (let i = 0; i < BASE64URL_ALPHABET.length; i++) {
  BASE64URL_DECODE_TABLE[BASE64URL_ALPHABET[i]] = i;
}

export function packDemoButtons(state: DemoButtonState): number {
  let mask = 0;
  if (state.forward) mask |= DEMO_BUTTON.FORWARD;
  if (state.back) mask |= DEMO_BUTTON.BACK;
  if (state.left) mask |= DEMO_BUTTON.LEFT;
  if (state.right) mask |= DEMO_BUTTON.RIGHT;
  if (state.jump) mask |= DEMO_BUTTON.JUMP;
  if (state.crouch) mask |= DEMO_BUTTON.CROUCH;
  if (state.walk) mask |= DEMO_BUTTON.WALK;
  if (state.fire) mask |= DEMO_BUTTON.FIRE;
  if (state.altFire) mask |= DEMO_BUTTON.ALT_FIRE;
  return mask;
}

function validateButtons(mask: number): void {
  if (!Number.isInteger(mask) || mask < 0 || mask > DEMO_BUTTON_MASK) {
    throw new RangeError('Demo buttons contain reserved bits');
  }
}

export function unpackDemoButtons(mask: number, out?: DemoButtonState): DemoButtonState {
  validateButtons(mask);
  const target: DemoButtonState = out ?? {
    forward: false,
    back: false,
    left: false,
    right: false,
    jump: false,
    crouch: false,
    walk: false,
    fire: false,
    altFire: false,
  };
  target.forward = (mask & DEMO_BUTTON.FORWARD) !== 0;
  target.back = (mask & DEMO_BUTTON.BACK) !== 0;
  target.left = (mask & DEMO_BUTTON.LEFT) !== 0;
  target.right = (mask & DEMO_BUTTON.RIGHT) !== 0;
  target.jump = (mask & DEMO_BUTTON.JUMP) !== 0;
  target.crouch = (mask & DEMO_BUTTON.CROUCH) !== 0;
  target.walk = (mask & DEMO_BUTTON.WALK) !== 0;
  target.fire = (mask & DEMO_BUTTON.FIRE) !== 0;
  target.altFire = (mask & DEMO_BUTTON.ALT_FIRE) !== 0;
  return target;
}

export function wrapYawRadians(yaw: number): number {
  if (!Number.isFinite(yaw)) throw new RangeError('Yaw must be finite');
  const wrapped = yaw % TWO_PI;
  if (wrapped >= Math.PI) return wrapped - TWO_PI;
  if (wrapped < -Math.PI) return wrapped + TWO_PI;
  return wrapped === 0 ? 0 : wrapped;
}

export function clampPitchRadians(pitch: number): number {
  if (!Number.isFinite(pitch)) throw new RangeError('Pitch must be finite');
  if (pitch > HALF_PI) return HALF_PI;
  if (pitch < -HALF_PI) return -HALF_PI;
  return pitch === 0 ? 0 : pitch;
}

export function quantizeYawMicroRad(yawRad: number): number {
  if (yawRad === PI_MICRO_RAD / ANGLE_MICRO_RAD_SCALE) return PI_MICRO_RAD;
  if (yawRad === -PI_MICRO_RAD / ANGLE_MICRO_RAD_SCALE) return -PI_MICRO_RAD;
  return quantizeFixedInt32(wrapYawRadians(yawRad), ANGLE_MICRO_RAD_SCALE);
}

export function quantizePitchMicroRad(pitchRad: number): number {
  return quantizeFixedInt32(clampPitchRadians(pitchRad), ANGLE_MICRO_RAD_SCALE);
}

export function dequantizeMicroRad(microRad: number): number {
  return dequantizeFixedInt32(microRad, ANGLE_MICRO_RAD_SCALE);
}

function checkInt32(value: number): number {
  if (!Number.isInteger(value) || value < INT32_MIN || value > INT32_MAX) {
    throw new RangeError('Fixed point value exceeds signed int32');
  }
  return value === 0 ? 0 : value;
}

function checkScale(scale: number): void {
  if (!Number.isFinite(scale) || scale <= 0) throw new RangeError('Scale must be positive and finite');
}

export function quantizeFixedInt32(value: number, scale: number): number {
  checkScale(scale);
  if (!Number.isFinite(value)) throw new RangeError('Fixed point input must be finite');
  return checkInt32(Math.round(value * scale));
}

export function dequantizeFixedInt32(quantized: number, scale: number): number {
  checkScale(scale);
  const result = checkInt32(quantized) / scale;
  if (!Number.isFinite(result)) throw new RangeError('Fixed point result exceeds float64');
  return result;
}

export function fnv1aUpdateByte(hash: number, byte: number): number {
  return Math.imul((hash >>> 0) ^ (byte & 0xff), FNV1A_PRIME) >>> 0;
}

export function fnv1aUpdateInt32(hash: number, value: number): number {
  return fnv1aUpdateUint32(hash, (value | 0) >>> 0);
}

export function fnv1aUpdateFloat64(hash: number, value: number): number {
  if (!Number.isFinite(value)) throw new RangeError('Hash input must be finite');
  const normalized = value === 0 ? 0 : value;
  scratchFloatView.setFloat64(0, normalized, true);
  let h = fnv1aUpdateUint32(hash, scratchFloatView.getUint32(0, true));
  h = fnv1aUpdateUint32(h, scratchFloatView.getUint32(4, true));
  return h;
}

export function fnv1aUpdateBytes(
  bytes: Uint8Array,
  initialHash: number = FNV1A_OFFSET_BASIS
): number {
  let h = initialHash >>> 0;
  for (let i = 0; i < bytes.length; i++) {
    h = Math.imul(h ^ bytes[i], FNV1A_PRIME) >>> 0;
  }
  return h;
}

export function fnv1aUpdateString(
  text: string,
  initialHash: number = FNV1A_OFFSET_BASIS
): number {
  if (text.length > DEMO_LIMITS.MAX_STRING_BYTES) {
    const encoded = textEncoder.encode(text);
    return fnv1aUpdateBytes(encoded, fnv1aUpdateUint32(initialHash, encoded.length));
  }
  const { written } = textEncoder.encodeInto(text, textScratch);
  let h = fnv1aUpdateUint32(initialHash, written);
  for (let i = 0; i < written; i++) h = fnv1aUpdateByte(h, textScratch[i]);
  return h;
}

export function hashDemoState(
  values: ArrayLike<number>,
  initialHash: number = FNV1A_OFFSET_BASIS
): number {
  if (!Number.isSafeInteger(values.length) || values.length < 0) throw new RangeError('Invalid state length');
  let h = initialHash >>> 0;
  for (let i = 0; i < values.length; i++) {
    h = fnv1aUpdateFloat64(h, values[i]);
  }
  return h;
}

function validTickRate(rate: number): boolean {
  return Number.isInteger(rate) && rate >= DEMO_LIMITS.MIN_TICK_RATE && rate <= DEMO_LIMITS.MAX_TICK_RATE;
}

export function normalizeDemoHeader({
  demoFormat, tickRate, simVersion, mapVersion, seed, createdAtMs, runId, playerName,
}: DemoHeader): DemoHeader {
  const header: DemoHeader = {
    demoFormat, tickRate, simVersion, mapVersion,
    seed: seed === 0 ? 0 : seed,
    createdAtMs: createdAtMs === 0 ? 0 : createdAtMs,
  };
  if (runId !== undefined && runId !== '') header.runId = runId;
  if (playerName !== undefined && playerName !== '') header.playerName = playerName;
  return header;
}

export function computeHeaderRollingHash(header: DemoHeader): number {
  if (header.demoFormat !== DEMO_FORMAT_VERSION) throw new RangeError('Unsupported demo format version');
  if (!validTickRate(header.tickRate)) throw new RangeError('Demo tickRate out of bounds');
  if (!isUint32(header.seed)) throw new RangeError('Demo seed must be a uint32');
  if (!Number.isSafeInteger(header.createdAtMs) || header.createdAtMs < 0) {
    throw new RangeError('Demo timestamp must be a nonnegative safe integer');
  }
  validateDemoVersion(header.simVersion, 'simVersion');
  validateDemoVersion(header.mapVersion, 'mapVersion');
  if (header.runId !== undefined) validateHeaderString(header.runId, 'runId');
  if (header.playerName !== undefined) validateHeaderString(header.playerName, 'playerName');
  let h = FNV1A_OFFSET_BASIS;
  h = fnv1aUpdateUint32(h, header.demoFormat >>> 0);
  h = fnv1aUpdateUint32(h, header.tickRate >>> 0);
  h = fnv1aUpdateUint32(h, header.seed >>> 0);
  h = fnv1aUpdateString(header.simVersion, h);
  h = fnv1aUpdateString(header.mapVersion, h);
  return h;
}

export function updateDemoRollingHash(
  hash: number,
  buttons: number,
  yawMicroRad: number,
  pitchMicroRad: number
): number {
  validateButtons(buttons);
  if (!Number.isInteger(yawMicroRad) || Math.abs(yawMicroRad) > PI_MICRO_RAD) {
    throw new RangeError('Demo yawMicroRad out of range');
  }
  if (!Number.isInteger(pitchMicroRad) || Math.abs(pitchMicroRad) > MAX_PITCH_MICRO_RAD) {
    throw new RangeError('Demo pitchMicroRad out of range');
  }
  return mixTickHash(hash, buttons, yawMicroRad, pitchMicroRad);
}

function mixTickHash(hash: number, buttons: number, yawMicroRad: number, pitchMicroRad: number): number {
  const h = fnv1aUpdateUint32(hash, buttons);
  return fnv1aUpdateInt32(fnv1aUpdateInt32(h, yawMicroRad), pitchMicroRad);
}

function validateTickBuffers(
  tickCount: number, buttons: Uint16Array, yawMicroRad: Int32Array, pitchMicroRad: Int32Array
): void {
  if (!Number.isInteger(tickCount) || tickCount < 0 || tickCount > DEMO_LIMITS.MAX_TICKS) {
    throw new RangeError('Demo tickCount out of bounds');
  }
  if (!(buttons instanceof Uint16Array) || !(yawMicroRad instanceof Int32Array) ||
      !(pitchMicroRad instanceof Int32Array) || buttons.length < tickCount ||
      yawMicroRad.length < tickCount || pitchMicroRad.length < tickCount) {
    throw new RangeError('Invalid demo tick buffers');
  }
}

export function computeDemoRollingHash(
  header: DemoHeader,
  tickCount: number,
  buttons: Uint16Array,
  yawMicroRad: Int32Array,
  pitchMicroRad: Int32Array
): number {
  validateTickBuffers(tickCount, buttons, yawMicroRad, pitchMicroRad);
  let h = computeHeaderRollingHash(header);
  for (let i = 0; i < tickCount; i++) {
    h = updateDemoRollingHash(h, buttons[i], yawMicroRad[i], pitchMicroRad[i]);
  }
  return h;
}

function zigzagEncodeInt32(value: number): number {
  const v = value | 0;
  return ((v << 1) ^ (v >> 31)) >>> 0;
}

function zigzagDecodeInt32(value: number): number {
  const u = value >>> 0;
  return ((u >>> 1) ^ -(u & 1)) | 0;
}

function varUint32Bytes(value: number): number {
  return Math.max(1, Math.ceil((32 - Math.clz32(value)) / 7));
}

class BinaryWriter {
  private buffer: Uint8Array;
  private offset = 0;

  constructor(initialCapacity: number) {
    this.buffer = new Uint8Array(Math.max(64, initialCapacity));
  }

  private ensure(extraBytes: number): void {
    const needed = this.offset + extraBytes;
    if (needed <= this.buffer.length) {
      return;
    }
    if (needed > DEMO_LIMITS.MAX_BINARY_BYTES) {
      throw new RangeError('Encoded demo exceeds maximum binary byte limit');
    }
    const nextCapacity = Math.min(DEMO_LIMITS.MAX_BINARY_BYTES, Math.max(needed, this.buffer.length * 2));
    const next = new Uint8Array(nextCapacity);
    next.set(this.buffer.subarray(0, this.offset));
    this.buffer = next;
  }

  public writeUint8(value: number): void {
    this.ensure(1);
    this.buffer[this.offset++] = value & 0xff;
  }

  public writeUint16LE(value: number): void {
    this.ensure(2);
    const v = value & 0xffff;
    this.buffer[this.offset++] = v & 0xff;
    this.buffer[this.offset++] = (v >>> 8) & 0xff;
  }

  public writeUint32LE(value: number): void {
    this.ensure(4);
    const v = value >>> 0;
    this.buffer[this.offset++] = v & 0xff;
    this.buffer[this.offset++] = (v >>> 8) & 0xff;
    this.buffer[this.offset++] = (v >>> 16) & 0xff;
    this.buffer[this.offset++] = (v >>> 24) & 0xff;
  }

  public writeUint64MsLE(value: number): void {
    const lo = value >>> 0;
    const hi = Math.floor(value / UINT32_MOD);
    this.writeUint32LE(lo);
    this.writeUint32LE(hi);
  }

  public writeBytes(bytes: Uint8Array): void {
    this.ensure(bytes.length);
    this.buffer.set(bytes, this.offset);
    this.offset += bytes.length;
  }

  public writeVarUint32(value: number): void {
    if (this.offset + 5 > this.buffer.length) this.ensure(varUint32Bytes(value));
    let v = value;
    while (v >= 0x80) {
      this.buffer[this.offset++] = (v & 0x7f) | 0x80;
      v >>>= 7;
    }
    this.buffer[this.offset++] = v;
  }

  public writeString(text: string): void {
    const encoded = textEncoder.encode(text);
    this.writeVarUint32(encoded.length);
    this.writeBytes(encoded);
  }

  public getWrittenSlice(): Uint8Array {
    return this.buffer.subarray(0, this.offset);
  }

  public finish(): Uint8Array {
    return this.buffer.slice(0, this.offset);
  }
}

class BinaryReader {
  private readonly bytes: Uint8Array;
  private readonly end: number;
  private offset = 0;

  constructor(bytes: Uint8Array, end: number) {
    this.bytes = bytes;
    this.end = end;
  }

  public fork(): BinaryReader {
    const reader = new BinaryReader(this.bytes, this.end);
    reader.offset = this.offset;
    return reader;
  }

  public remaining(): number {
    return this.end - this.offset;
  }

  public readUint8(): number | null {
    if (this.offset + 1 > this.end) {
      return null;
    }
    return this.bytes[this.offset++];
  }

  public readUint16LE(): number | null {
    if (this.offset + 2 > this.end) {
      return null;
    }
    const lo = this.bytes[this.offset++];
    const hi = this.bytes[this.offset++];
    return lo | (hi << 8);
  }

  public readUint32LE(): number | null {
    if (this.offset + 4 > this.end) {
      return null;
    }
    const b0 = this.bytes[this.offset++];
    const b1 = this.bytes[this.offset++];
    const b2 = this.bytes[this.offset++];
    const b3 = this.bytes[this.offset++];
    return (b0 | (b1 << 8) | (b2 << 16) | (b3 << 24)) >>> 0;
  }

  public readUint64MsLE(): number | null {
    const lo = this.readUint32LE();
    const hi = this.readUint32LE();
    if (lo === null || hi === null) {
      return null;
    }
    return hi * UINT32_MOD + lo;
  }

  public readVarUint32(): number | null {
    let result = 0;
    let shift = 0;
    for (let i = 0; i < 5; i++) {
      if (this.offset >= this.end) {
        return null;
      }
      const byte = this.bytes[this.offset++];
      if ((i === 4 && byte > 0x0f) || (i > 0 && byte === 0)) {
        return null;
      }
      result = (result | ((byte & 0x7f) << shift)) >>> 0;
      if ((byte & 0x80) === 0) {
        return result;
      }
      shift += 7;
    }
    return null;
  }

  public readString(required: boolean): string | null {
    const length = this.readVarUint32();
    if (length === null || length > DEMO_LIMITS.MAX_STRING_BYTES) {
      return null;
    }
    if (required && length === 0) {
      return null;
    }
    if (this.offset + length > this.end) {
      return null;
    }
    const slice = this.bytes.subarray(this.offset, this.offset + length);
    this.offset += length;
    if (length === 0) {
      return '';
    }
    try {
      const value = textDecoder.decode(slice);
      return required && !value.trim() ? null : value;
    } catch {
      return null;
    }
  }
}

type DecodeFailure = Extract<DemoDecodeResult, { ok: false }>;

function failDecode(code: DemoDecodeErrorCode, message: string): DecodeFailure {
  return { ok: false, code, message };
}

export function normalizeDemoCheckpoint(
  checkpoint: DemoCheckpoint, tickCount: number, previousTick: number
): DemoCheckpoint {
  const { tick, stateHash, wave, kills, hp, posX, posY, posZ } = checkpoint;
  if (!Number.isInteger(tick) || tick < previousTick || tick > tickCount) {
    throw new RangeError('Demo checkpoints must be within tick range and non-decreasing');
  }
  if (!isUint32(stateHash) || !isUint32(wave) || !isUint32(kills)) {
    throw new RangeError('Checkpoint hash and counters must be uint32');
  }
  return {
    tick: tick >>> 0, stateHash: stateHash >>> 0, wave: wave >>> 0, kills: kills >>> 0,
    hp: quantizeFixedInt32(hp, CHECKPOINT_HP_SCALE) / CHECKPOINT_HP_SCALE,
    posX: quantizeFixedInt32(posX, CHECKPOINT_POS_SCALE) / CHECKPOINT_POS_SCALE,
    posY: quantizeFixedInt32(posY, CHECKPOINT_POS_SCALE) / CHECKPOINT_POS_SCALE,
    posZ: quantizeFixedInt32(posZ, CHECKPOINT_POS_SCALE) / CHECKPOINT_POS_SCALE,
  };
}

export function snapshotDemoArchive(source: DemoArchive): DemoArchive {
  const { tickCount, buttons, yawMicroRad, pitchMicroRad, checkpoints, rollingHash } = source;
  validateTickBuffers(tickCount, buttons, yawMicroRad, pitchMicroRad);
  if (!Array.isArray(checkpoints)) throw new TypeError('Demo checkpoints must be an array');
  const count = checkpoints.length;
  if (count > DEMO_LIMITS.MAX_CHECKPOINTS) {
    throw new RangeError('Invalid demo checkpoint list');
  }
  const header = normalizeDemoHeader(source.header);
  const normalized: DemoCheckpoint[] = [];
  for (let i = 0; i < count; i++) {
    normalized.push(normalizeDemoCheckpoint(checkpoints[i], tickCount, normalized.at(-1)?.tick ?? 0));
  }
  const ticks = {
    buttons: buttons.slice(0, tickCount),
    yawMicroRad: yawMicroRad.slice(0, tickCount),
    pitchMicroRad: pitchMicroRad.slice(0, tickCount),
  };
  const hash = computeDemoRollingHash(header, tickCount, ticks.buttons, ticks.yawMicroRad, ticks.pitchMicroRad);
  if (rollingHash !== hash) throw new RangeError('Demo rolling hash mismatch');
  return { header, tickCount: tickCount >>> 0, rollingHash: hash, checkpoints: normalized, ...ticks };
}

export function encodeDemoBinary(archive: DemoArchive): Uint8Array {
  const { header, tickCount, buttons, yawMicroRad, pitchMicroRad, rollingHash, checkpoints } =
    snapshotDemoArchive(archive);
  const estimatedSize = Math.min(
    DEMO_LIMITS.MAX_BINARY_BYTES,
    128 + tickCount * 4 + checkpoints.length * 24
  );
  const writer = new BinaryWriter(estimatedSize);

  writer.writeBytes(magic);
  writer.writeUint16LE(header.demoFormat);
  writer.writeUint16LE(header.tickRate);
  writer.writeUint32LE(header.seed >>> 0);
  writer.writeUint64MsLE(header.createdAtMs);
  writer.writeString(header.simVersion);
  writer.writeString(header.mapVersion);
  writer.writeString(header.runId ?? '');
  writer.writeString(header.playerName ?? '');
  writer.writeUint32LE(tickCount);
  writer.writeUint32LE(checkpoints.length);
  writer.writeUint32LE(rollingHash);

  let prevButtons = 0;
  let prevYaw = 0;
  let prevPitch = 0;
  let runLength = 0;

  const flushRun = (): void => {
    if (runLength === 0) {
      return;
    }
    if (runLength <= OP_RLE_COUNT_MASK) {
      writer.writeUint8(OP_RLE_FLAG | runLength);
    } else {
      writer.writeUint8(OP_RLE_FLAG);
      writer.writeVarUint32(runLength);
    }
    runLength = 0;
  };

  for (let i = 0; i < tickCount; i++) {
    const curButtons = buttons[i];
    const curYaw = yawMicroRad[i];
    const curPitch = pitchMicroRad[i];

    if (curButtons === prevButtons && curYaw === prevYaw && curPitch === prevPitch) {
      runLength++;
      continue;
    }

    flushRun();

    const buttonsChanged = curButtons !== prevButtons;
    const dyaw = curYaw - prevYaw;
    const dpitch = curPitch - prevPitch;

    let op = 0;
    if (buttonsChanged) op |= OP_HAS_BUTTONS;
    if (dyaw !== 0) op |= OP_HAS_YAW_DELTA;
    if (dpitch !== 0) op |= OP_HAS_PITCH_DELTA;

    writer.writeUint8(op);
    if (buttonsChanged) {
      writer.writeVarUint32(curButtons);
    }
    if (dyaw !== 0) {
      writer.writeVarUint32(zigzagEncodeInt32(dyaw));
    }
    if (dpitch !== 0) {
      writer.writeVarUint32(zigzagEncodeInt32(dpitch));
    }

    prevButtons = curButtons;
    prevYaw = curYaw;
    prevPitch = curPitch;
  }

  flushRun();

  for (const cp of checkpoints) {
    writer.writeVarUint32(cp.tick);
    writer.writeUint32LE(cp.stateHash);
    writer.writeVarUint32(cp.wave);
    writer.writeVarUint32(cp.kills);
    writer.writeVarUint32(zigzagEncodeInt32(cp.hp * CHECKPOINT_HP_SCALE));
    writer.writeVarUint32(zigzagEncodeInt32(cp.posX * CHECKPOINT_POS_SCALE));
    writer.writeVarUint32(zigzagEncodeInt32(cp.posY * CHECKPOINT_POS_SCALE));
    writer.writeVarUint32(zigzagEncodeInt32(cp.posZ * CHECKPOINT_POS_SCALE));
  }

  const checksum = fnv1aUpdateBytes(writer.getWrittenSlice());
  writer.writeUint32LE(checksum);

  return writer.finish();
}

type TickBuffers = Pick<DemoArchive, 'buttons' | 'yawMicroRad' | 'pitchMicroRad'>;

function allocateTicks(tickCount: number): TickBuffers {
  return {
    buttons: new Uint16Array(tickCount),
    yawMicroRad: new Int32Array(tickCount),
    pitchMicroRad: new Int32Array(tickCount),
  };
}

function writeRun(ticks: TickBuffers, start: number, count: number, mask: number, yaw: number, pitch: number): void {
  if (count === 1) {
    ticks.buttons[start] = mask;
    ticks.yawMicroRad[start] = yaw;
    ticks.pitchMicroRad[start] = pitch;
  } else {
    ticks.buttons.fill(mask, start, start + count);
    ticks.yawMicroRad.fill(yaw, start, start + count);
    ticks.pitchMicroRad.fill(pitch, start, start + count);
  }
}

function readTickStream(
  reader: BinaryReader,
  tickCount: number,
  consume: (start: number, count: number, buttons: number, yaw: number, pitch: number) => void
): DecodeFailure | null {
  let prevButtons = 0;
  let prevYaw = 0;
  let prevPitch = 0;
  let decodedTicks = 0;
  let previousWasRun = false;

  while (decodedTicks < tickCount) {
    const op = reader.readUint8();
    if (op === null) {
      return failDecode('TICK_STREAM_UNDERFLOW', 'Unexpected end of tick stream');
    }

    if ((op & OP_RLE_FLAG) !== 0) {
      if (previousWasRun) return failDecode('INVALID_OPCODE', 'Consecutive runs must be combined');
      let runLength = op & OP_RLE_COUNT_MASK;
      if (runLength === 0) {
        const ext = reader.readVarUint32();
        if (ext === null || ext <= OP_RLE_COUNT_MASK) {
          return failDecode('INVALID_VARINT', 'Invalid extended RLE tick count');
        }
        runLength = ext;
      }
      if (runLength > tickCount - decodedTicks) {
        return failDecode('TICK_STREAM_OVERFLOW', 'RLE run exceeds declared tick count');
      }
      consume(decodedTicks, runLength, prevButtons, prevYaw, prevPitch);
      decodedTicks += runLength;
      previousWasRun = true;
      continue;
    }

    if (op === 0 || (op & OP_RESERVED_MASK) !== 0) {
      return failDecode('INVALID_OPCODE', `Invalid tick stream opcode: ${op}`);
    }

    let curButtons = prevButtons;
    let curYaw = prevYaw;
    let curPitch = prevPitch;

    if ((op & OP_HAS_BUTTONS) !== 0) {
      const nextButtons = reader.readVarUint32();
      if (nextButtons === null) {
        return failDecode('INVALID_VARINT', 'Invalid button bitmask varint');
      }
      if (nextButtons > DEMO_BUTTON_MASK) {
        return failDecode('INVALID_BUTTON_MASK', 'Button bitmask contains reserved bits');
      }
      if (nextButtons === prevButtons) return failDecode('INVALID_OPCODE', 'Redundant button update');
      curButtons = nextButtons;
    }

    if ((op & OP_HAS_YAW_DELTA) !== 0) {
      const encodedDelta = reader.readVarUint32();
      if (encodedDelta === null) {
        return failDecode('INVALID_VARINT', 'Invalid yaw delta varint');
      }
      if (encodedDelta === 0) return failDecode('INVALID_OPCODE', 'Redundant yaw update');
      const nextYaw = prevYaw + zigzagDecodeInt32(encodedDelta);
      if (nextYaw < -PI_MICRO_RAD || nextYaw > PI_MICRO_RAD) {
        return failDecode('ANGLE_OUT_OF_RANGE', 'Decoded yaw exceeds valid radian range');
      }
      curYaw = nextYaw | 0;
    }

    if ((op & OP_HAS_PITCH_DELTA) !== 0) {
      const encodedDelta = reader.readVarUint32();
      if (encodedDelta === null) {
        return failDecode('INVALID_VARINT', 'Invalid pitch delta varint');
      }
      if (encodedDelta === 0) return failDecode('INVALID_OPCODE', 'Redundant pitch update');
      const nextPitch = prevPitch + zigzagDecodeInt32(encodedDelta);
      if (nextPitch < -MAX_PITCH_MICRO_RAD || nextPitch > MAX_PITCH_MICRO_RAD) {
        return failDecode('ANGLE_OUT_OF_RANGE', 'Decoded pitch exceeds valid radian range');
      }
      curPitch = nextPitch | 0;
    }

    consume(decodedTicks, 1, curButtons, curYaw, curPitch);
    decodedTicks++;
    previousWasRun = false;
    prevButtons = curButtons;
    prevYaw = curYaw;
    prevPitch = curPitch;
  }

  return null;
}

export function decodeDemoBinary(bytes: Uint8Array): DemoDecodeResult {
  if (!(bytes instanceof Uint8Array)) {
    return failDecode('INVALID_TYPE', 'Demo input must be a Uint8Array');
  }
  if (bytes.byteLength < MIN_BINARY_BYTES) {
    return failDecode('TOO_SMALL', 'Demo payload is shorter than minimum container size');
  }
  if (bytes.byteLength > DEMO_LIMITS.MAX_BINARY_BYTES) {
    return failDecode('TOO_LARGE', 'Demo payload exceeds maximum allowed size');
  }

  if (!(bytes.buffer instanceof ArrayBuffer)) bytes = new Uint8Array(bytes);
  for (let i = 0; i < magic.length; i++) {
    if (bytes[i] !== magic[i]) {
      return failDecode('INVALID_MAGIC', 'Demo payload has invalid magic header');
    }
  }

  const payloadEnd = bytes.byteLength - 4;
  const expectedChecksum =
    (bytes[payloadEnd] |
      (bytes[payloadEnd + 1] << 8) |
      (bytes[payloadEnd + 2] << 16) |
      (bytes[payloadEnd + 3] << 24)) >>>
    0;
  const actualChecksum = fnv1aUpdateBytes(bytes.subarray(0, payloadEnd));
  if (actualChecksum !== expectedChecksum) {
    return failDecode('CHECKSUM_MISMATCH', 'Demo payload integrity checksum mismatch');
  }

  const reader = new BinaryReader(bytes, payloadEnd);
  reader.readUint32LE();

  const demoFormat = reader.readUint16LE();
  if (demoFormat === null) {
    return failDecode('TRUNCATED_DATA', 'Truncated demo format version');
  }
  if (demoFormat !== DEMO_FORMAT_VERSION) {
    return failDecode(
      'UNSUPPORTED_FORMAT_VERSION',
      `Unsupported demo format version: ${demoFormat}`
    );
  }

  const tickRate = reader.readUint16LE();
  if (tickRate === null || !validTickRate(tickRate)) {
    return failDecode('INVALID_TICK_RATE', 'Demo tick rate is missing or out of bounds');
  }

  const seed = reader.readUint32LE();
  const createdAtMs = reader.readUint64MsLE();
  if (seed === null || createdAtMs === null) {
    return failDecode('TRUNCATED_DATA', 'Truncated demo header fields');
  }

  if (!Number.isSafeInteger(createdAtMs)) {
    return failDecode('INVALID_TIMESTAMP', 'Demo timestamp exceeds safe integer precision');
  }

  const simVersion = reader.readString(true);
  if (simVersion === null) {
    return failDecode('INVALID_STRING', 'Invalid or missing simVersion string');
  }
  const mapVersion = reader.readString(true);
  if (mapVersion === null) {
    return failDecode('INVALID_STRING', 'Invalid or missing mapVersion string');
  }
  const runIdRaw = reader.readString(false);
  if (runIdRaw === null) {
    return failDecode('INVALID_STRING', 'Invalid runId string');
  }
  const playerNameRaw = reader.readString(false);
  if (playerNameRaw === null) {
    return failDecode('INVALID_STRING', 'Invalid playerName string');
  }

  const tickCount = reader.readUint32LE();
  const checkpointCount = reader.readUint32LE();
  const storedRollingHash = reader.readUint32LE();
  if (tickCount === null || checkpointCount === null || storedRollingHash === null) {
    return failDecode('TRUNCATED_DATA', 'Truncated demo stream counts');
  }

  if (tickCount > DEMO_LIMITS.MAX_TICKS) {
    return failDecode('TICK_COUNT_EXCEEDS_LIMIT', 'Demo tick count exceeds maximum limit');
  }
  if (checkpointCount > DEMO_LIMITS.MAX_CHECKPOINTS) {
    return failDecode(
      'CHECKPOINT_COUNT_EXCEEDS_LIMIT',
      'Demo checkpoint count exceeds maximum limit'
    );
  }
  const tickByteBudget = reader.remaining() - checkpointCount * MIN_CHECKPOINT_WIRE_BYTES;
  const minTickBytes = tickCount > OP_RLE_COUNT_MASK ? 1 + varUint32Bytes(tickCount) : Math.min(1, tickCount);
  if (tickByteBudget < minTickBytes) {
    return failDecode('TRUNCATED_DATA', 'Insufficient payload bytes for declared ticks and checkpoints');
  }

  const header: DemoHeader = {
    demoFormat,
    simVersion,
    mapVersion,
    seed,
    tickRate,
    createdAtMs,
  };
  if (runIdRaw.length > 0) {
    header.runId = runIdRaw;
  }
  if (playerNameRaw.length > 0) {
    header.playerName = playerNameRaw;
  }

  const stream = reader.fork();
  const dense = tickByteBudget >= tickCount * MIN_DELTA_WIRE_BYTES ? allocateTicks(tickCount) : null;
  let rollingHash = computeHeaderRollingHash(header);
  const invalid = readTickStream(reader, tickCount, (start, count, buttons, yaw, pitch) => {
    if (dense) writeRun(dense, start, count, buttons, yaw, pitch);
    for (let i = 0; i < count; i++) rollingHash = mixTickHash(rollingHash, buttons, yaw, pitch);
  });
  if (invalid) return invalid;
  if (rollingHash !== storedRollingHash) {
    return failDecode('ROLLING_HASH_MISMATCH', 'Decoded tick rolling hash mismatch');
  }

  const checkpoints: DemoCheckpoint[] = new Array(checkpointCount);
  let prevCheckpointTick = 0;
  for (let i = 0; i < checkpointCount; i++) {
    const tick = reader.readVarUint32();
    const stateHash = reader.readUint32LE();
    const wave = reader.readVarUint32();
    const kills = reader.readVarUint32();
    const hpRaw = reader.readVarUint32();
    const posXRaw = reader.readVarUint32();
    const posYRaw = reader.readVarUint32();
    const posZRaw = reader.readVarUint32();

    if (
      tick === null ||
      stateHash === null ||
      wave === null ||
      kills === null ||
      hpRaw === null ||
      posXRaw === null ||
      posYRaw === null ||
      posZRaw === null
    ) {
      return failDecode('TRUNCATED_DATA', 'Truncated checkpoint record');
    }
    if (tick > tickCount || (i > 0 && tick < prevCheckpointTick)) {
      return failDecode('INVALID_CHECKPOINT', 'Checkpoint tick out of bounds or non-monotonic');
    }
    prevCheckpointTick = tick;

    checkpoints[i] = {
      tick,
      stateHash,
      wave,
      kills,
      hp: dequantizeFixedInt32(zigzagDecodeInt32(hpRaw), CHECKPOINT_HP_SCALE),
      posX: dequantizeFixedInt32(zigzagDecodeInt32(posXRaw), CHECKPOINT_POS_SCALE),
      posY: dequantizeFixedInt32(zigzagDecodeInt32(posYRaw), CHECKPOINT_POS_SCALE),
      posZ: dequantizeFixedInt32(zigzagDecodeInt32(posZRaw), CHECKPOINT_POS_SCALE),
    };
  }

  if (reader.remaining() !== 0) {
    return failDecode('TRAILING_DATA', 'Unexpected trailing bytes after checkpoints');
  }

  const ticks = dense ?? allocateTicks(tickCount);
  if (!dense) {
    const failure = readTickStream(stream, tickCount, (start, count, mask, yaw, pitch) => {
      writeRun(ticks, start, count, mask, yaw, pitch);
    });
    if (failure) return failure;
  }
  return { ok: true, archive: { header, tickCount, ...ticks, checkpoints, rollingHash } };
}

export function encodeBase64Url(bytes: Uint8Array): string {
  if (!(bytes instanceof Uint8Array) || bytes.length > DEMO_LIMITS.MAX_BINARY_BYTES) {
    throw new RangeError('Invalid base64url input or byte count');
  }
  const chars = new Uint8Array(Math.ceil(bytes.length * 4 / 3));
  let at = 0;
  for (let i = 0; i < bytes.length; i += 3) {
    const n = (bytes[i] << 16) | ((bytes[i + 1] ?? 0) << 8) | (bytes[i + 2] ?? 0);
    chars[at++] = BASE64URL_ALPHABET[n >>> 18];
    chars[at++] = BASE64URL_ALPHABET[(n >>> 12) & 63];
    if (i + 1 < bytes.length) chars[at++] = BASE64URL_ALPHABET[(n >>> 6) & 63];
    if (i + 2 < bytes.length) chars[at++] = BASE64URL_ALPHABET[n & 63];
  }
  return textDecoder.decode(chars);
}

export function decodeBase64Url(
  encoded: string,
  maxBytes: number = DEMO_LIMITS.MAX_BINARY_BYTES
): Uint8Array | null {
  if (typeof encoded !== 'string' || !Number.isSafeInteger(maxBytes) || maxBytes < 0) {
    return null;
  }
  const len = encoded.length;
  if (len === 0) {
    return new Uint8Array(0);
  }
  const rem = len % 4;
  if (rem === 1) {
    return null;
  }
  const fullQuads = Math.floor(len / 4);
  const outLen = fullQuads * 3 + (rem === 2 ? 1 : rem === 3 ? 2 : 0);
  if (outLen > Math.min(maxBytes, DEMO_LIMITS.MAX_BINARY_BYTES)) {
    return null;
  }

  const out = new Uint8Array(outLen);
  let outIdx = 0;
  let inIdx = 0;

  for (let q = 0; q < fullQuads; q++) {
    const c0 = encoded.charCodeAt(inIdx++);
    const c1 = encoded.charCodeAt(inIdx++);
    const c2 = encoded.charCodeAt(inIdx++);
    const c3 = encoded.charCodeAt(inIdx++);
    if (c0 >= 128 || c1 >= 128 || c2 >= 128 || c3 >= 128) {
      return null;
    }
    const v0 = BASE64URL_DECODE_TABLE[c0];
    const v1 = BASE64URL_DECODE_TABLE[c1];
    const v2 = BASE64URL_DECODE_TABLE[c2];
    const v3 = BASE64URL_DECODE_TABLE[c3];
    if ((v0 | v1 | v2 | v3) < 0) {
      return null;
    }
    const n = (v0 << 18) | (v1 << 12) | (v2 << 6) | v3;
    out[outIdx++] = (n >>> 16) & 0xff;
    out[outIdx++] = (n >>> 8) & 0xff;
    out[outIdx++] = n & 0xff;
  }

  if (rem === 2) {
    const c0 = encoded.charCodeAt(inIdx++);
    const c1 = encoded.charCodeAt(inIdx++);
    if (c0 >= 128 || c1 >= 128) {
      return null;
    }
    const v0 = BASE64URL_DECODE_TABLE[c0];
    const v1 = BASE64URL_DECODE_TABLE[c1];
    if ((v0 | v1) < 0 || (v1 & 0x0f) !== 0) {
      return null;
    }
    out[outIdx++] = ((v0 << 2) | (v1 >>> 4)) & 0xff;
  } else if (rem === 3) {
    const c0 = encoded.charCodeAt(inIdx++);
    const c1 = encoded.charCodeAt(inIdx++);
    const c2 = encoded.charCodeAt(inIdx++);
    if (c0 >= 128 || c1 >= 128 || c2 >= 128) {
      return null;
    }
    const v0 = BASE64URL_DECODE_TABLE[c0];
    const v1 = BASE64URL_DECODE_TABLE[c1];
    const v2 = BASE64URL_DECODE_TABLE[c2];
    if ((v0 | v1 | v2) < 0 || (v2 & 0x03) !== 0) {
      return null;
    }
    const n = (v0 << 10) | (v1 << 4) | (v2 >>> 2);
    out[outIdx++] = (n >>> 8) & 0xff;
    out[outIdx++] = n & 0xff;
  }

  return out;
}

export function encodeDemoBase64Url(archive: DemoArchive): string {
  return encodeBase64Url(encodeDemoBinary(archive));
}

export function decodeDemoBase64Url(encoded: string): DemoDecodeResult {
  if (typeof encoded !== 'string') {
    return failDecode('INVALID_BASE64URL', 'Encoded demo must be a base64url string');
  }
  const maxEncodedChars = Math.ceil((DEMO_LIMITS.MAX_BINARY_BYTES * 4) / 3);
  if (encoded.length > maxEncodedChars) {
    return failDecode('TOO_LARGE', 'Encoded demo base64url string exceeds maximum size');
  }
  const bytes = decodeBase64Url(encoded, DEMO_LIMITS.MAX_BINARY_BYTES);
  if (bytes === null) {
    return failDecode('INVALID_BASE64URL', 'Invalid base64url encoding');
  }
  return decodeDemoBinary(bytes);
}
