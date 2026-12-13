type Uint32 = number;
type Float64 = number;
type Int32Over64 = number;

interface Motion {
  readonly pos: Vector3;
  readonly vel: Vector3;
}

interface Vector3 {
  readonly x: Float64;
  readonly y: Float64;
  readonly z: Float64;
}

export interface ReplayActor extends Motion {
  readonly id: Uint32;
  readonly classId: string;
  readonly hp: Float64;
}

export interface ReplayCheckpointSample {
  readonly simVersion: string;
  readonly mapVersion: string;
  readonly seed: Uint32;
  readonly tickRate: 200;
  readonly completedTicks: Uint32;
  readonly wave: Uint32;
  readonly kills: Uint32;
  readonly rngState: Uint32;
  readonly hp: Float64;
  readonly player: Motion;
  readonly actors: readonly ReplayActor[];
}

export interface ReplayCheckpoint {
  tick: Uint32;
  stateHash: Uint32;
  wave: Uint32;
  kills: Uint32;
  hp: Int32Over64;
  posX: Int32Over64;
  posY: Int32Over64;
  posZ: Int32Over64;
}

const schema = 'HeavySim/replay-state/v1';
const utf8 = new TextEncoder();
const littleEndian = true;

class Fnv1a32 {
  private hash = 0x811c9dc5;
  private readonly bytes = new Uint8Array(8);
  private readonly view = new DataView(this.bytes.buffer);

  private append(bytes: Uint8Array, length = bytes.length): void {
    for (let i = 0; i < length; i++) {
      this.hash = Math.imul(this.hash ^ bytes[i], 0x01000193);
    }
  }

  uint32(field: string, value: Uint32): Uint32 {
    if (!Number.isInteger(value) || value < 0 || value > 0xffffffff) {
      throw new RangeError(`${field} must be a uint32`);
    }
    this.view.setUint32(0, value, littleEndian);
    this.append(this.bytes, 4);
    return value >>> 0;
  }

  text(field: string, value: string): void {
    if (typeof value !== 'string' || !value.trim() || /[\ud800-\udfff]/u.test(value)) {
      throw new TypeError(`${field} must be a nonempty Unicode string`);
    }
    const bytes = utf8.encode(value);
    this.uint32(field, bytes.length);
    this.append(bytes);
  }

  int32Over64(field: string, value: Float64): Int32Over64 {
    if (!Number.isFinite(value)) throw new RangeError(`${field} must be finite`);
    const units = Math.round(value * 64);
    if (units < -0x80000000 || units > 0x7fffffff) {
      throw new RangeError(`${field} exceeds int32 at 1/64 precision`);
    }
    this.view.setInt32(0, units, littleEndian);
    this.append(this.bytes, 4);
    return units === 0 ? 0 : units / 64;
  }

  float64(field: string, value: Float64): void {
    if (!Number.isFinite(value)) throw new RangeError(`${field} must be finite`);
    this.view.setFloat64(0, value === 0 ? 0 : value, littleEndian);
    this.append(this.bytes);
  }

  vector(field: string, value: Vector3): void {
    this.float64(field, value.x);
    this.float64(field, value.y);
    this.float64(field, value.z);
  }

  digest(): Uint32 {
    return this.hash >>> 0;
  }
}

export function buildReplayCheckpoint(sample: ReplayCheckpointSample): ReplayCheckpoint {
  if (sample.tickRate !== 200) throw new RangeError('tickRate must be 200');
  if (!Array.isArray(sample.actors)) throw new TypeError('actors must be an array');

  const hash = new Fnv1a32();
  hash.text('schema', schema);
  hash.text('simVersion', sample.simVersion);
  hash.text('mapVersion', sample.mapVersion);
  hash.uint32('seed', sample.seed);
  hash.uint32('tickRate', sample.tickRate);
  const tick = hash.uint32('completedTicks', sample.completedTicks);
  const wave = hash.uint32('wave', sample.wave);
  const kills = hash.uint32('kills', sample.kills);
  hash.uint32('rngState', sample.rngState);

  const hp = hash.int32Over64('hp', sample.hp);
  const posX = hash.int32Over64('posX', sample.player.pos.x);
  const posY = hash.int32Over64('posY', sample.player.pos.y);
  const posZ = hash.int32Over64('posZ', sample.player.pos.z);
  hash.vector('player.vel', sample.player.vel);

  const actors: ReplayActor[] = [...sample.actors];
  actors.sort((a, b) => a.id - b.id);
  hash.uint32('actor count', actors.length);
  let previousId: Uint32 | undefined;
  for (const actor of actors) {
    const id = hash.uint32('actor.id', actor.id);
    if (id === previousId) throw new RangeError(`Duplicate actor ID ${id}`);
    previousId = id;
    hash.text('actor.classId', actor.classId);
    hash.vector('actor.pos', actor.pos);
    hash.vector('actor.vel', actor.vel);
    hash.float64('actor.hp', actor.hp);
  }

  return { tick, stateHash: hash.digest(), wave, kills, hp, posX, posY, posZ };
}
