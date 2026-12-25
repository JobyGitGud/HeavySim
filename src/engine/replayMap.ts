import type { ArenaMap, MapCollider, MedkitPad, SpawnPoint } from '../types';
import { validateDemoVersion } from './demoFormat';

export const REPLAY_MAP_SCHEMA_VERSION = 1;

type ReplayMedkit = Pick<MedkitPad, 'id' | 'x' | 'y' | 'z'>;

interface ReplayMapGeometry extends Pick<ArenaMap, 'colliders' | 'playerSpawn' | 'enemySpawns'> {
  medkits: ReplayMedkit[];
}

export interface ReplayMapSnapshot extends ReplayMapGeometry {
  schemaVersion: typeof REPLAY_MAP_SCHEMA_VERSION;
  mapVersion: string;
}

function record(value: unknown, path: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new TypeError(`Expected an object at ${path}`);
  }
  return value as Record<string, unknown>;
}

function list<T>(value: unknown, path: string, read: (item: unknown, path: string) => T): T[] {
  if (!Array.isArray(value)) throw new TypeError(`Expected an array at ${path}`);
  return Array.from(value, (item, index) => read(item, `${path}[${index}]`));
}

function identifier(value: unknown, path: string): string {
  if (typeof value !== 'string' || !value.trim()) throw new TypeError(`Invalid ${path}`);
  return value;
}

function finite(value: unknown, path: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new TypeError(`Expected a finite number at ${path}`);
  }
  return value === 0 ? 0 : value;
}

function validSpan(min: number, max: number): boolean {
  return min < max && Number.isFinite(max - min);
}

function position(point: Record<string, unknown>, path: string) {
  return {
    x: finite(point.x, `${path}.x`),
    y: finite(point.y, `${path}.y`),
    z: finite(point.z, `${path}.z`),
  };
}

function readSpawn(value: unknown, path: string): SpawnPoint {
  const point = record(value, path);
  return { ...position(point, path), facingYaw: finite(point.facingYaw, `${path}.facingYaw`) };
}

function readCollider(value: unknown, path: string): MapCollider {
  const collider = record(value, path);
  const { kind, tag } = collider;
  if (tag !== undefined && typeof tag !== 'string') throw new TypeError(`Invalid ${path}.tag`);
  const bounds = {
    minX: finite(collider.minX, `${path}.minX`),
    maxX: finite(collider.maxX, `${path}.maxX`),
    minZ: finite(collider.minZ, `${path}.minZ`),
    maxZ: finite(collider.maxZ, `${path}.maxZ`),
    ...(tag === undefined ? {} : { tag }),
  };
  if (!validSpan(bounds.minX, bounds.maxX) || !validSpan(bounds.minZ, bounds.maxZ)) {
    throw new RangeError(`Invalid horizontal bounds at ${path}`);
  }
  if (kind === 'box') {
    const minY = finite(collider.minY, `${path}.minY`);
    const maxY = finite(collider.maxY, `${path}.maxY`);
    if (!validSpan(minY, maxY)) throw new RangeError(`Invalid box height at ${path}`);
    return { kind, ...bounds, minY, maxY };
  }
  if (kind === 'ramp') {
    const { uphillDir } = collider;
    if (uphillDir !== '+x' && uphillDir !== '-x' && uphillDir !== '+z' && uphillDir !== '-z') {
      throw new TypeError(`Invalid ${path}.uphillDir`);
    }
    const baseY = finite(collider.baseY, `${path}.baseY`);
    const lowY = finite(collider.lowY, `${path}.lowY`);
    const highY = finite(collider.highY, `${path}.highY`);
    if (baseY > lowY || !validSpan(lowY, highY)) throw new RangeError(`Invalid ramp heights at ${path}`);
    return { kind, ...bounds, baseY, lowY, highY, uphillDir };
  }
  throw new TypeError(`Invalid ${path}.kind`);
}

export function restoreReplayMap(value: unknown): ReplayMapSnapshot {
  const map = record(value, 'replay map');
  if (map.schemaVersion !== REPLAY_MAP_SCHEMA_VERSION) {
    throw new RangeError('Unsupported replay map schemaVersion');
  }
  const ids = new Set<string>();
  return {
    schemaVersion: REPLAY_MAP_SCHEMA_VERSION,
    mapVersion: validateDemoVersion(map.mapVersion, 'mapVersion'),
    colliders: list(map.colliders, 'colliders', readCollider),
    playerSpawn: readSpawn(map.playerSpawn, 'playerSpawn'),
    enemySpawns: list(map.enemySpawns, 'enemySpawns', readSpawn),
    medkits: list(map.medkits, 'medkits', (item, path) => {
      const pad = record(item, path);
      const id = identifier(pad.id, `${path}.id`);
      if (ids.has(id)) throw new RangeError(`Duplicate medkit id at ${path}`);
      ids.add(id);
      return { id, ...position(pad, path) };
    }),
  };
}

export function captureReplayMap(mapVersion: string, map: ReplayMapGeometry): ReplayMapSnapshot {
  return restoreReplayMap({
    schemaVersion: REPLAY_MAP_SCHEMA_VERSION,
    mapVersion,
    colliders: map.colliders,
    playerSpawn: map.playerSpawn,
    enemySpawns: map.enemySpawns,
    medkits: map.medkits,
  });
}

export function createReplayMapLookup(snapshots: readonly unknown[]): (mapVersion: string) => ReplayMapSnapshot {
  const versions = new Map<string, ReplayMapSnapshot>();
  for (const input of snapshots) {
    const snapshot = restoreReplayMap(input);
    const previous = versions.get(snapshot.mapVersion);
    if (previous && JSON.stringify(previous) !== JSON.stringify(snapshot)) {
      throw new RangeError(`Conflicting replay map version: ${snapshot.mapVersion}`);
    }
    versions.set(snapshot.mapVersion, snapshot);
  }
  return (mapVersion) => {
    const snapshot = versions.get(mapVersion);
    if (!snapshot) throw new RangeError(`Unknown replay map version: ${mapVersion}`);
    return restoreReplayMap(snapshot);
  };
}
