import { readFileSync } from 'node:fs';
import * as fc from 'fast-check';
import { Vector3 } from 'three';
import { describe, expect, it, vi } from 'vitest';
import { queryHealLink, type HealLinkQuery } from '../src/enemies/healLink';
import { raycastWorldSim } from '../src/engine/simWasm';
import type { AABBCollider, MapCollider, RampCollider } from '../src/types';

const candidate = { feet: { x: 0, y: 0, z: 0 }, height: 70, yaw: 0 };
const ally = { feet: { x: 0, y: 0, z: 200 }, height: 75 };
const start = { x: 0, y: 39.2, z: 20 };
const end = { x: 0, y: 43.5, z: 200 };
const link: HealLinkQuery = { candidate, ally, colliders: [] };
const options = { numRuns: 200, seed: 250490 };

function wall(minZ: number, maxZ: number): AABBCollider {
  return { kind: 'box', minX: -10, maxX: 10, minY: 0, maxY: 90, minZ, maxZ };
}

function ramp(highY: number): RampCollider {
  return {
    kind: 'ramp', minX: -20, maxX: 20, minZ: 70, maxZ: 150,
    baseY: 0, lowY: 0, highY, uphillDir: '+z',
  };
}

describe('queryHealLink', () => {
  it('returns the combat beam endpoints even when cover blocks the link', () => {
    expect(queryHealLink(link)).toEqual({ status: 'clear', start, end });
    expect(queryHealLink({ ...link, colliders: [wall(80, 90)] })).toEqual({
      status: 'blocked', start, end,
    });
  });

  it('rotates the offset in world space and uses both feet elevations', () => {
    const result = queryHealLink({
      candidate: { ...candidate, feet: { x: -5, y: 5, z: 12 }, yaw: Math.PI / 2 },
      ally: { ...ally, feet: { x: 200, y: 90, z: 12 } },
      colliders: [wall(40, 50)],
    });
    expect(result.status).toBe('clear');
    expect(result.start?.x).toBeCloseTo(15);
    expect(result.start?.y).toBeCloseTo(44.2);
    expect(result.start?.z).toBeCloseTo(12);
    expect(result.end).toEqual({ x: 200, y: 133.5, z: 12 });
  });

  it('casts from the supplied rig position and detaches both endpoints', () => {
    const rig = { x: 60, y: 40, z: 20 };
    const feet = { ...ally.feet };
    const input = { ...link, start: rig, ally: { ...ally, feet }, colliders: [wall(80, 90)] };
    const result = queryHealLink(input);
    expect(result).toEqual({ status: 'clear', start: rig, end });
    rig.x = 0;
    feet.y = 1;
    expect(queryHealLink(input).status).toBe('blocked');
    expect(result.start?.x).toBe(60);
    expect(result.end).toEqual(end);
  });

  it('clears low cover when the ally is elevated', () => {
    const colliders = [{ ...wall(100, 110), maxY: 60 }];
    expect(queryHealLink({ ...link, colliders }).status).toBe('blocked');
    const elevated = { ...ally, feet: { ...ally.feet, y: 90 } };
    expect(queryHealLink({ ...link, ally: elevated, colliders }).status).toBe('clear');
  });

  it('crosses y=0 unless the map provides a solid floor', () => {
    const below = { ...link, ally: { ...ally, feet: { ...ally.feet, y: -100 } } };
    expect(queryHealLink(below).status).toBe('clear');
    const floor = { ...wall(0, 200), minY: -1, maxY: 0 };
    expect(queryHealLink({ ...below, colliders: [floor] }).status).toBe('blocked');
  });

  it('rejects distant feet even when the rig is close to the ally', () => {
    const distant = { ...ally, feet: { x: 491, y: 0, z: 0 } };
    const rig = { x: 490, y: 0, z: 0 };
    expect(queryHealLink({ ...link, ally: distant, start: rig }).status).toBe('out-of-range');
  });

  it.each([
    [0, 490, 490, 'clear'],
    [0, 490.001, 490, 'out-of-range'],
    [294, 392, 490, 'clear'],
    [294.001, 392, 490, 'out-of-range'],
    [60, 80, 100, 'clear'],
    [60, 80, 99.999, 'out-of-range'],
  ])('checks feet at y=%s z=%s against %s', (y, z, limit, status) => {
    const result = queryHealLink({
      ...link,
      ally: { ...ally, feet: { x: 0, y, z } },
      maxRange: limit === 490 ? undefined : limit,
      start: { x: 0, y: 0, z: -50 },
    });
    expect(result).toEqual({ status, start: { x: 0, y: 0, z: -50 }, end: { x: 0, y: y + 43.5, z } });
  });

  it('includes the exact combat distance for arbitrary three-dimensional offsets', () => {
    const axis = fc.integer({ min: -250, max: 250 });
    fc.assert(fc.property(axis, axis, fc.integer({ min: 1, max: 250 }), (x, y, z) => {
      const feet = new Vector3(x, y, z);
      const distance = feet.distanceTo(new Vector3());
      const query = { ...link, ally: { ...ally, feet } };
      expect(queryHealLink({ ...query, maxRange: distance }).status).toBe('clear');
      expect(queryHealLink({ ...query, maxRange: distance - 0.0001 }).status).toBe('out-of-range');
    }), options);
  });

  it('rejects missing poses, rig points and collider records without throwing', () => {
    const invalid: unknown[] = [
      null, {}, { ...link, candidate: null }, { ...link, ally: { height: 50 } },
      { ...link, start: null }, { ...link, colliders: {} }, { ...link, colliders: [null] },
    ];
    for (const query of invalid) {
      expect(queryHealLink(query as HealLinkQuery)).toEqual({ status: 'invalid', start: null, end: null });
    }
  });

  it('rejects invalid inputs before raycasting', () => {
    const invalid: Partial<HealLinkQuery>[] = [
      { candidate: { ...candidate, yaw: NaN }, start },
      { candidate: { ...candidate, height: 0 } },
      { ally: { ...ally, height: -1 } },
      { ally: { ...ally, feet: { ...ally.feet, x: Infinity } } },
      { start: { ...start, z: NaN } },
      { maxRange: NaN }, { maxRange: 0 }, { maxRange: -1 }, { maxRange: 491 },
      { colliders: [wall(100, 90)] }, { colliders: [ramp(Infinity)] },
    ];
    for (const override of invalid) {
      expect(queryHealLink({ ...link, ...override })).toEqual({
        status: 'invalid', start: null, end: null,
      });
    }
  });

  it('rejects coincident and sub-tolerance endpoints', () => {
    for (const z of [200, 199.9999]) {
      const origin = { ...end, z };
      expect(queryHealLink({ ...link, start: origin })).toEqual({
        status: 'degenerate', start: origin, end,
      });
    }
  });

  it('leaves a link open around a corner hiding the candidate from a third point', () => {
    const corner = [{ ...wall(-40, 60), minX: 20, maxX: 40 }];
    const hit = { dist: 0, nx: 0, ny: 0, nz: 0 };
    expect(raycastWorldSim(100, 39.2, 0, -1, 0, 0, 100, corner, false, hit)).toBe(true);
    expect(hit.dist).toBe(60);
    expect(queryHealLink({ ...link, colliders: corner }).status).toBe('clear');
  });
});

const scenes: [string, MapCollider[], 'clear' | 'blocked'][] = [
  ['empty', [], 'clear'],
  ['wall', [wall(80, 90)], 'blocked'],
  ['thin cover', [wall(113, 113.001)], 'blocked'],
  ['start inside', [wall(19, 21)], 'blocked'],
  ['end inside', [wall(199, 201)], 'blocked'],
  ['end just inside', [wall(199.9995, 201)], 'blocked'],
  ['end touching', [wall(200, 201)], 'clear'],
  ['beyond ally', [wall(201, 210)], 'clear'],
  ['ramp below', [ramp(25)], 'clear'],
  ['ramp across', [ramp(80)], 'blocked'],
  ['start inside ramp', [{ ...ramp(100), minZ: 0, maxZ: 30 }], 'blocked'],
  ['end inside ramp', [{ ...ramp(100), minZ: 199.9995, maxZ: 220, uphillDir: '-z' }], 'blocked'],
  ['end above ramp', [{ ...ramp(60), minZ: 190, maxZ: 210, uphillDir: '-x' }], 'clear'],
];

async function loadBackend(useWasm: boolean) {
  vi.resetModules();
  const sim = await import('../src/engine/simWasm');
  const { queryHealLink } = await import('../src/enemies/healLink');
  expect(sim.isSimWasmActive()).toBe(false);
  if (useWasm) {
    const bytes = readFileSync(new URL('../public/wasm/heavysim_sim.wasm', import.meta.url));
    expect(await sim.initSimWasmFromBytes(Uint8Array.from(bytes))).toBe(true);
  }
  const status = (query: HealLinkQuery) => {
    sim.syncWorldColliders(query.colliders);
    expect(sim.isSimWasmActive()).toBe(useWasm);
    return queryHealLink(query).status;
  };
  return { sim, queryHealLink, status };
}

async function runScenes(useWasm: boolean) {
  const { sim, queryHealLink } = await loadBackend(useWasm);
  const cast = vi.spyOn(sim, 'raycastWorldSim');
  try {
    return scenes.map(([name, colliders, status]) => {
      sim.syncWorldColliders(colliders);
      expect(sim.isSimWasmActive()).toBe(useWasm);
      cast.mockClear();
      const result = queryHealLink({ ...link, colliders });
      expect(result.status, name).toBe(status);
      expect(cast, name).toHaveBeenCalledOnce();
      const args = cast.mock.calls[0];
      expect(args[7], name).toBe(colliders);
      expect(args[8], name).toBe(false);
      expect(Math.hypot(args[3], args[4], args[5])).toBeCloseTo(1, 10);
      return result;
    });
  } finally {
    cast.mockRestore();
    vi.resetModules();
  }
}

it('agrees across isolated JS and shipped WASM raycasts', async () => {
  const js = await runScenes(false);
  const wasm = await runScenes(true);
  expect(wasm).toEqual(js);
});

describe.each(['JS', 'WASM'])('%s beam occlusion', (backend) => {
  it('distinguishes touching a ramp from ending just below its surface in all four directions', async () => {
    const { status } = await loadBackend(backend === 'WASM');
    const direction = fc.constantFrom<RampCollider['uphillDir']>('+x', '-x', '+z', '-z');
    fc.assert(fc.property(direction, fc.integer({ min: 1, max: 239 }), (uphillDir, offset) => {
      const slope = { ...ramp(112), minX: -120, maxX: 120, minZ: -120, maxZ: 120, uphillDir };
      const along = uphillDir[0] === '+' ? offset - 120 : 120 - offset;
      const x = uphillDir[1] === 'x' ? along : 0;
      const z = uphillDir[1] === 'z' ? along : 0;
      const surface = 112 * (offset / 240);
      const query = { ...link, start: { x, y: surface + 50, z }, colliders: [slope] };
      const at = (y: number) => status({ ...query, ally: { ...ally, feet: { x, y, z } } });
      expect(at(surface - end.y)).toBe('clear');
      expect(at(surface - end.y - 0.0005)).toBe('blocked');
    }), options);
  });

  it('keeps shallow contact with the ally surface clear without ignoring intervening cover', async () => {
    const { status } = await loadBackend(backend === 'WASM');
    const floor = { ...wall(10, 220), maxY: end.y };
    for (const clearance of [0.1, 0.000001]) {
      const query = { ...link, start: { ...start, y: end.y + clearance } };
      expect(status({ ...query, colliders: [floor] })).toBe('clear');
      expect(status({ ...query, colliders: [floor, wall(100, 101)] })).toBe('blocked');
    }
  });

  it('blocks a vertical beam starting just inside a battlement ramp', async () => {
    const { status } = await loadBackend(backend === 'WASM');
    const slope: RampCollider = {
      ...ramp(112), minX: -450, maxX: -210, minZ: -50, maxZ: 50, uphillDir: '+x',
    };
    expect(status({
      candidate: { ...candidate, feet: { x: -324, y: 19.59999, z: -20 } },
      ally: { ...ally, feet: { x: -324, y: 80, z: 0 } },
      colliders: [slope],
    })).toBe('blocked');
  });

  it('checks the lowest beam height across a slab between arbitrary elevations', async () => {
    const { status } = await loadBackend(backend === 'WASM');
    const elevation = fc.integer({ min: -180, max: 180 });
    const slab = fc.integer({ min: 25, max: 175 });
    const lateral = fc.integer({ min: -240, max: 240 });
    fc.assert(fc.property(elevation, elevation, slab, lateral, (fromY, toY, minZ, x) => {
      const from = { ...candidate, feet: { ...candidate.feet, y: fromY } };
      const to = { ...ally, feet: { ...ally.feet, x, y: toY } };
      const maxZ = minZ + 15;
      const fraction = (z: number) => (z - start.z) / (end.z - start.z);
      const beamY = (z: number) => fromY + start.y + (toY + end.y - fromY - start.y) * fraction(z);
      const low = Math.min(beamY(minZ), beamY(maxZ));
      const right = Math.max(x * fraction(minZ), x * fraction(maxZ));
      const at = (maxY: number, minX = -250) => status({
        candidate: from, ally: to, colliders: [{ ...wall(minZ, maxZ), minX, maxX: 250, minY: -200, maxY }],
      });
      expect(at(low - 0.01)).toBe('clear');
      expect(at(low + 0.01)).toBe('blocked');
      expect(at(low + 0.01, right + 0.01)).toBe('clear');
    }), options);
  });
});
