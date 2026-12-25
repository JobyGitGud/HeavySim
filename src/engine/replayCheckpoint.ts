import type { DemoCheckpoint } from '../types';
import {
  CHECKPOINT_HP_SCALE, CHECKPOINT_POS_SCALE, DEMO_TICK_RATE, type DemoPlaybackHeader, fnv1aUpdateFloat64,
  fnv1aUpdateInt32, fnv1aUpdateString, fnv1aUpdateUint32, quantizeFixedInt32, validateDemoVersion,
} from './demoFormat';
import { isUint32 } from './prng';

interface Motion {
  readonly pos: Vector3;
  readonly vel: Vector3;
}

interface Vector3 {
  readonly x: number;
  readonly y: number;
  readonly z: number;
}

export interface ReplayActor extends Motion {
  readonly id: number;
  readonly classId: string;
  readonly hp: number;
}

type ReplayMetadata = Pick<DemoPlaybackHeader, 'simVersion' | 'mapVersion' | 'seed' | 'tickRate'>;

export interface ReplayCheckpointSample extends Readonly<ReplayMetadata> {
  readonly completedTicks: number;
  readonly wave: number;
  readonly kills: number;
  readonly rngState: number;
  readonly hp: number;
  readonly player: Motion;
  readonly actors: readonly ReplayActor[];
}

export type ReplayCheckpoint = Readonly<DemoCheckpoint>;

const schemaHash = fnv1aUpdateString('HeavySim/replay-state/v1');

class ReplayStateHash {
  private hash = schemaHash;

  uint32(field: string, value: number): number {
    if (!isUint32(value)) throw new RangeError(`${field} must be a uint32`);
    this.hash = fnv1aUpdateUint32(this.hash, value);
    return value >>> 0;
  }

  text(value: string): void {
    this.hash = fnv1aUpdateString(value, this.hash);
  }

  fixed(value: number, scale: number): number {
    const units = quantizeFixedInt32(value, scale);
    this.hash = fnv1aUpdateInt32(this.hash, units);
    return units / scale;
  }

  float64(value: number): void {
    this.hash = fnv1aUpdateFloat64(this.hash, value);
  }

  vector(value: Vector3): void {
    this.float64(value.x);
    this.float64(value.y);
    this.float64(value.z);
  }

  digest(): number {
    return this.hash;
  }
}

export function buildReplayCheckpoint(sample: ReplayCheckpointSample): ReplayCheckpoint {
  if (sample.tickRate !== DEMO_TICK_RATE) throw new RangeError(`tickRate must be ${DEMO_TICK_RATE}`);
  if (!Array.isArray(sample.actors)) throw new TypeError('actors must be an array');

  const hash = new ReplayStateHash();
  hash.text(validateDemoVersion(sample.simVersion, 'simVersion'));
  hash.text(validateDemoVersion(sample.mapVersion, 'mapVersion'));
  hash.uint32('seed', sample.seed);
  hash.uint32('tickRate', sample.tickRate);
  const tick = hash.uint32('completedTicks', sample.completedTicks);
  const wave = hash.uint32('wave', sample.wave);
  const kills = hash.uint32('kills', sample.kills);
  hash.uint32('rngState', sample.rngState);

  const hp = hash.fixed(sample.hp, CHECKPOINT_HP_SCALE);
  const posX = hash.fixed(sample.player.pos.x, CHECKPOINT_POS_SCALE);
  const posY = hash.fixed(sample.player.pos.y, CHECKPOINT_POS_SCALE);
  const posZ = hash.fixed(sample.player.pos.z, CHECKPOINT_POS_SCALE);
  hash.vector(sample.player.vel);

  const actors: ReplayActor[] = [];
  for (const actor of sample.actors) {
    if (!isUint32(actor.id)) throw new RangeError('actor.id must be a uint32');
    actors.push(actor);
  }
  actors.sort((a, b) => a.id - b.id);
  hash.uint32('actor count', actors.length);
  let previousId: number | undefined;
  for (const actor of actors) {
    const id = hash.uint32('actor.id', actor.id);
    if (id === previousId) throw new RangeError(`Duplicate actor ID ${id}`);
    previousId = id;
    if (typeof actor.classId !== 'string' || !actor.classId.trim() || /[\ud800-\udfff]/u.test(actor.classId)) {
      throw new TypeError('actor.classId must be a nonempty Unicode string');
    }
    hash.text(actor.classId);
    hash.vector(actor.pos);
    hash.vector(actor.vel);
    hash.float64(actor.hp);
  }

  return { tick, stateHash: hash.digest(), wave, kills, hp, posX, posY, posZ };
}
