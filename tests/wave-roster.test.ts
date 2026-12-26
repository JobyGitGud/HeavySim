import * as fc from 'fast-check';
import { describe, expect, it, vi } from 'vitest';
import {
  buildWavePlan,
  computeNextSpawnDelaySec,
  DEFAULT_FALLBACK_SPAWN_POINTS,
  INITIAL_WAVE_SPAWN_DELAY_SEC,
  MIN_SPAWN_DIST_FROM_PLAYER,
  pickSafeSpawnPoint,
  shuffleWithRng,
  SPAWN_OCCUPIED_RADIUS,
  WAVE_INTERMISSION_SEC,
  type PlanarPosition,
  type RandomSource,
} from '../src/enemies/waveRoster';
import type { EnemyClassId, SpawnPoint } from '../src/types';

const propertyOptions = { seed: 91247, numRuns: 200 };

function createMulberry32(seed: number): RandomSource {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function createSequenceRng(values: readonly number[], fallback = 0): RandomSource {
  let idx = 0;
  return () => (idx < values.length ? values[idx++] : fallback);
}

function countByClass(queue: readonly EnemyClassId[]): Record<EnemyClassId, number> {
  const counts: Record<EnemyClassId, number> = {
    scout: 0,
    soldier: 0,
    pyro: 0,
    demoman: 0,
    heavy: 0,
    medic: 0,
  };
  for (const id of queue) {
    counts[id]++;
  }
  return counts;
}

function distSq2D(a: PlanarPosition, b: PlanarPosition): number {
  const dx = a.x - b.x;
  const dz = a.z - b.z;
  return dx * dx + dz * dz;
}

describe('waveRoster constants', () => {
  it('exports EnemyManager timing, distance, and fallback corner constants', () => {
    expect(WAVE_INTERMISSION_SEC).toBe(4.2);
    expect(MIN_SPAWN_DIST_FROM_PLAYER).toBe(380);
    expect(SPAWN_OCCUPIED_RADIUS).toBe(75);
    expect(INITIAL_WAVE_SPAWN_DELAY_SEC).toBe(0.45);
    expect(DEFAULT_FALLBACK_SPAWN_POINTS).toEqual([
      { x: -560, y: 0, z: -560, facingYaw: 0 },
      { x: 560, y: 0, z: -560, facingYaw: 0 },
      { x: -560, y: 0, z: 560, facingYaw: Math.PI },
      { x: 560, y: 0, z: 560, facingYaw: Math.PI },
    ]);
    expect(Object.isFrozen(DEFAULT_FALLBACK_SPAWN_POINTS)).toBe(true);
    for (const sp of DEFAULT_FALLBACK_SPAWN_POINTS) {
      expect(Object.isFrozen(sp)).toBe(true);
    }
  });
});

describe('shuffleWithRng', () => {
  it('returns a detached permutation without mutating input or calling Math.random', () => {
    const spy = vi.spyOn(Math, 'random').mockImplementation(() => {
      throw new Error('Math.random must not be called when RNG is injected');
    });
    try {
      const input = [1, 2, 3, 4, 5, 6];
      const snapshot = [...input];
      const first = shuffleWithRng(input, createMulberry32(42));
      const second = shuffleWithRng(input, createMulberry32(42));
      expect(first).toEqual(second);
      expect(first).not.toBe(input);
      expect(input).toEqual(snapshot);
      expect([...first].sort((a, b) => a - b)).toEqual(snapshot);
      expect(shuffleWithRng([], createMulberry32(1))).toEqual([]);
      expect(shuffleWithRng(['solo'], createMulberry32(1))).toEqual(['solo']);
    } finally {
      spy.mockRestore();
    }
  });

  it.each([0, 0.999999999999, NaN, -1, 2, -Infinity, Infinity])(
    'clamps boundary RNG output %s into valid swap indices',
    (sample) => {
      const input = ['a', 'b', 'c', 'd', 'e'];
      const shuffled = shuffleWithRng(input, () => sample);
      expect(shuffled).toHaveLength(input.length);
      expect([...shuffled].sort()).toEqual(input);
    }
  );

  it('preserves multiset and input immutability across arbitrary inputs and RNG outputs', () => {
    fc.assert(
      fc.property(
        fc.array(fc.integer({ min: -50, max: 50 }), { maxLength: 30 }),
        fc.array(fc.double(), { minLength: 1, maxLength: 40 }),
        (items, samples) => {
          const snapshot = [...items];
          let idx = 0;
          const rng = () => samples[idx++ % samples.length];
          const shuffled = shuffleWithRng(items, rng);
          expect(items).toEqual(snapshot);
          expect(shuffled).toHaveLength(snapshot.length);
          expect([...shuffled].sort((a, b) => a - b)).toEqual([...snapshot].sort((a, b) => a - b));
        }
      ),
      propertyOptions
    );
  });
});

describe('buildWavePlan', () => {
  it('matches EnemyManager exact wave 1 through wave 4 rules', () => {
    const spy = vi.spyOn(Math, 'random').mockImplementation(() => {
      throw new Error('Math.random must not be called when RNG is injected');
    });
    try {
      const wave1 = buildWavePlan(1, createMulberry32(101));
      expect(wave1.wave).toBe(1);
      expect(wave1.maxConcurrent).toBe(3);
      expect(wave1.initialSpawnDelaySec).toBe(0.45);
      expect(wave1.spawnQueue).toHaveLength(6);
      expect(wave1.spawnQueue.slice(0, 2)).toEqual(['scout', 'soldier']);
      expect(countByClass(wave1.spawnQueue)).toEqual({
        scout: 3,
        soldier: 3,
        pyro: 0,
        demoman: 0,
        heavy: 0,
        medic: 0,
      });

      const wave2 = buildWavePlan(2, createMulberry32(202));
      expect(wave2.wave).toBe(2);
      expect(wave2.maxConcurrent).toBe(4);
      expect(wave2.initialSpawnDelaySec).toBe(0.45);
      expect(wave2.spawnQueue).toHaveLength(8);
      expect(countByClass(wave2.spawnQueue)).toEqual({
        scout: 3,
        soldier: 3,
        pyro: 2,
        demoman: 0,
        heavy: 0,
        medic: 0,
      });

      const wave3 = buildWavePlan(3, createMulberry32(303));
      expect(wave3.wave).toBe(3);
      expect(wave3.maxConcurrent).toBe(5);
      expect(wave3.initialSpawnDelaySec).toBe(0.45);
      expect(wave3.spawnQueue).toHaveLength(10);
      expect(wave3.spawnQueue[Math.floor(9 * 0.45)]).toBe('medic');
      expect(countByClass(wave3.spawnQueue)).toEqual({
        scout: 3,
        soldier: 2,
        pyro: 2,
        demoman: 2,
        heavy: 0,
        medic: 1,
      });

      const wave4 = buildWavePlan(4, createMulberry32(404));
      expect(wave4.wave).toBe(4);
      expect(wave4.maxConcurrent).toBe(6);
      expect(wave4.initialSpawnDelaySec).toBe(0.45);
      expect(wave4.spawnQueue).toHaveLength(12);
      expect(wave4.spawnQueue[Math.floor(10 * 0.4)]).toBe('medic');
      expect(wave4.spawnQueue[Math.floor(11 * 0.55)]).toBe('heavy');
      expect(countByClass(wave4.spawnQueue)).toEqual({
        scout: 3,
        soldier: 3,
        pyro: 2,
        demoman: 2,
        heavy: 1,
        medic: 1,
      });
    } finally {
      spy.mockRestore();
    }
  });

  it('matches EnemyManager exact wave 5+ counts, concurrent caps, and weighted thresholds', () => {
    const thresholdSamples = [
      0,
      0.319999999,
      0.32,
      0.559999999,
      0.56,
      0.779999999,
      0.78,
      0.999999999999,
      NaN,
      -1,
      2,
      0.1,
      0.9,
    ];
    const wave5 = buildWavePlan(5, createSequenceRng(thresholdSamples, 0.5));
    expect(wave5.wave).toBe(5);
    expect(wave5.maxConcurrent).toBe(6);
    expect(wave5.initialSpawnDelaySec).toBe(0.45);
    expect(wave5.spawnQueue).toHaveLength(15);
    expect(countByClass(wave5.spawnQueue)).toEqual({
      heavy: 1,
      medic: 1,
      scout: 5,
      soldier: 2,
      pyro: 2,
      demoman: 4,
    });

    for (let waveNum = 5; waveNum <= 25; waveNum++) {
      const plan = buildWavePlan(waveNum, createMulberry32(waveNum * 7919));
      const expectedTotal = Math.round(11 + (waveNum - 3) * 2.2);
      const expectedMaxConcurrent = Math.min(11, 5 + Math.floor((waveNum - 2) * 0.65));
      const expectedHeavy = Math.max(
        1,
        Math.min(Math.floor(expectedTotal * 0.14), 1 + Math.floor((waveNum - 4) * 0.45))
      );
      const expectedMedic = Math.max(1, Math.min(3, 1 + Math.floor((waveNum - 4) * 0.35)));
      const expectedRemaining = Math.max(1, expectedTotal - expectedHeavy - expectedMedic);
      const counts = countByClass(plan.spawnQueue);

      expect(plan.wave).toBe(waveNum);
      expect(plan.maxConcurrent).toBe(expectedMaxConcurrent);
      expect(plan.initialSpawnDelaySec).toBe(INITIAL_WAVE_SPAWN_DELAY_SEC);
      expect(counts.heavy).toBe(expectedHeavy);
      expect(counts.medic).toBe(expectedMedic);
      expect(counts.scout + counts.soldier + counts.pyro + counts.demoman).toBe(expectedRemaining);
      expect(plan.spawnQueue).toHaveLength(expectedHeavy + expectedMedic + expectedRemaining);
    }
  });

  it('produces bit-identical wave plans for identical seeds across waves 1 to 30', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 30 }),
        fc.integer({ min: 0, max: 0xffffffff }),
        (waveNum, seed) => {
          const a = buildWavePlan(waveNum, createMulberry32(seed));
          const b = buildWavePlan(waveNum, createMulberry32(seed));
          expect(a).toEqual(b);
          expect(a.spawnQueue).not.toBe(b.spawnQueue);
          if (waveNum === 1) {
            expect(a.spawnQueue[0]).toBe('scout');
            expect(a.spawnQueue[1]).toBe('soldier');
          }
          if (waveNum === 3) {
            expect(a.spawnQueue[4]).toBe('medic');
          }
          if (waveNum === 4) {
            expect(a.spawnQueue[4]).toBe('medic');
            expect(a.spawnQueue[6]).toBe('heavy');
          }
        }
      ),
      propertyOptions
    );
  });

  it.each([0, -1, -10, 1.5, NaN, Infinity, -Infinity, Number.MAX_SAFE_INTEGER + 1])(
    'rejects invalid waveNum %s with RangeError',
    (invalidWave) => {
      expect(() => buildWavePlan(invalidWave, createMulberry32(1))).toThrow(RangeError);
    }
  );
});

describe('computeNextSpawnDelaySec', () => {
  it('matches EnemyManager cadence floor, low-alive acceleration, and RNG short-circuit', () => {
    const spy = vi.spyOn(Math, 'random').mockImplementation(() => {
      throw new Error('Math.random must not be called when RNG is injected');
    });
    try {
      let rngCalls = 0;
      const countingRng = () => {
        rngCalls++;
        return 0.5;
      };

      expect(computeNextSpawnDelaySec(1, 0, countingRng)).toBeCloseTo(1.15 * 0.72, 12);
      expect(computeNextSpawnDelaySec(1, 1, countingRng)).toBeCloseTo(1.15 * 0.72, 12);
      expect(rngCalls).toBe(0);

      expect(computeNextSpawnDelaySec(1, 2, countingRng)).toBeCloseTo(1.15 + 0.2, 12);
      expect(rngCalls).toBe(1);

      expect(computeNextSpawnDelaySec(6, 0, countingRng)).toBeCloseTo(0.65 * 0.72, 12);
      expect(computeNextSpawnDelaySec(7, 0, countingRng)).toBeCloseTo(0.58 * 0.72, 12);
      expect(computeNextSpawnDelaySec(15, 3, () => 0)).toBeCloseTo(0.58, 12);
      expect(computeNextSpawnDelaySec(15, 3, () => 0.999999999999)).toBeLessThan(0.98);
      expect(computeNextSpawnDelaySec(15, 3, () => 0.999999999999)).toBeGreaterThan(0.979999);
    } finally {
      spy.mockRestore();
    }
  });

  it('handles boundary RNG values and invalid inputs safely', () => {
    for (const sample of [0, 0.999999999999, NaN, -1, 2, -Infinity, Infinity]) {
      const delay = computeNextSpawnDelaySec(3, 4, () => sample);
      expect(Number.isFinite(delay)).toBe(true);
      expect(delay).toBeGreaterThanOrEqual(0.95);
      expect(delay).toBeLessThanOrEqual(0.95 + 0.4);
    }

    for (const invalidWave of [0, -1, 2.5, NaN, Infinity]) {
      expect(() => computeNextSpawnDelaySec(invalidWave, 2, () => 0.5)).toThrow(RangeError);
    }
    for (const invalidAlive of [-1, 1.5, NaN, Infinity, -Infinity]) {
      expect(() => computeNextSpawnDelaySec(1, invalidAlive, () => 0.5)).toThrow(RangeError);
    }

    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 50 }),
        fc.integer({ min: 0, max: 20 }),
        fc.double(),
        (waveNum, aliveCount, rawSample) => {
          const base = Math.max(0.58, 1.15 - (waveNum - 1) * 0.1);
          const delay = computeNextSpawnDelaySec(waveNum, aliveCount, () => rawSample);
          expect(Number.isFinite(delay)).toBe(true);
          if (aliveCount < 2) {
            expect(delay).toBe(base * 0.72);
          } else {
            expect(delay).toBeGreaterThanOrEqual(base);
            expect(delay).toBeLessThanOrEqual(base + 0.4);
          }
        }
      ),
      propertyOptions
    );
  });
});

describe('pickSafeSpawnPoint', () => {
  const sampleSpawns: readonly SpawnPoint[] = [
    { x: 100, y: 0, z: 0, facingYaw: 0.1 },
    { x: 380, y: 8, z: 0, facingYaw: 0.2 },
    { x: -420, y: 16, z: 0, facingYaw: 0.3 },
    { x: 0, y: 24, z: 500, facingYaw: 0.4 },
  ];

  it('follows the 3-tier fallback (farAndClear -> farEnough -> farthest) and exact distance thresholds', () => {
    const spy = vi.spyOn(Math, 'random').mockImplementation(() => {
      throw new Error('Math.random must not be called when RNG is injected');
    });
    try {
      const origin = { x: 0, z: 0 };

      const tier1Alive: PlanarPosition[] = [
        { x: 380, z: 74.999 },
        { x: -420, z: 75 },
        { x: 0, z: 500 },
      ];
      const tier1Pick = pickSafeSpawnPoint(origin, sampleSpawns, tier1Alive, () => 0);
      expect(tier1Pick).toEqual(sampleSpawns[2]);

      const tier2Alive: PlanarPosition[] = [
        { x: 380, z: 0 },
        { x: -420, z: 0 },
        { x: 0, z: 500 },
      ];
      expect(pickSafeSpawnPoint(origin, sampleSpawns, tier2Alive, () => 0)).toEqual(sampleSpawns[1]);
      expect(pickSafeSpawnPoint(origin, sampleSpawns, tier2Alive, () => 0.999999999999)).toEqual(
        sampleSpawns[3]
      );

      const closeSpawns: SpawnPoint[] = [
        { x: 120, y: 0, z: 0, facingYaw: 0 },
        { x: -379.999, y: 4, z: 0, facingYaw: 1 },
        { x: 379.999, y: 8, z: 0, facingYaw: 2 },
      ];
      let rngCalled = 0;
      const tier3Pick = pickSafeSpawnPoint(origin, closeSpawns, [], () => {
        rngCalled++;
        return 0.5;
      });
      expect(tier3Pick).toEqual(closeSpawns[1]);
      expect(rngCalled).toBe(0);
    } finally {
      spy.mockRestore();
    }
  });

  it('falls back to DEFAULT_FALLBACK_SPAWN_POINTS when spawnPoints is empty and returns detached copies', () => {
    const picked = pickSafeSpawnPoint({ x: 0, z: 0 }, [], [], () => 0);
    expect(picked).toEqual(DEFAULT_FALLBACK_SPAWN_POINTS[0]);
    expect(picked).not.toBe(DEFAULT_FALLBACK_SPAWN_POINTS[0]);

    picked.x = 9999;
    picked.facingYaw = 123;
    expect(DEFAULT_FALLBACK_SPAWN_POINTS[0]).toEqual({ x: -560, y: 0, z: -560, facingYaw: 0 });

    const mutableSpawns: SpawnPoint[] = [{ x: 450, y: 12, z: 0, facingYaw: 1.5 }];
    const detached = pickSafeSpawnPoint({ x: 0, z: 0 }, mutableSpawns, [], () => 0);
    expect(detached).toEqual(mutableSpawns[0]);
    expect(detached).not.toBe(mutableSpawns[0]);
    detached.x = -1;
    expect(mutableSpawns[0].x).toBe(450);
  });

  it.each([0, 0.999999999999, NaN, -1, 2, -Infinity, Infinity])(
    'handles boundary RNG value %s safely during spawn selection',
    (sample) => {
      const picked = pickSafeSpawnPoint({ x: 0, z: 0 }, sampleSpawns, [], () => sample);
      expect(sampleSpawns.slice(1)).toContainEqual(picked);
    }
  );

  it('rejects non-finite player coordinates with RangeError', () => {
    const invalidPositions: PlanarPosition[] = [
      { x: NaN, z: 0 },
      { x: 0, z: NaN },
      { x: Infinity, z: 0 },
      { x: 0, z: -Infinity },
      { x: NaN, z: Infinity },
    ];
    for (const pos of invalidPositions) {
      expect(() => pickSafeSpawnPoint(pos, sampleSpawns, [], () => 0.5)).toThrow(RangeError);
    }
  });

  it('enforces tier invariants, determinism, and immutability across random scenarios', () => {
    const coord = fc.double({ min: -1200, max: 1200, noNaN: true, noDefaultInfinity: true });
    const spawnArb = fc.record({
      x: coord,
      y: coord,
      z: coord,
      facingYaw: coord,
    });
    const posArb = fc.record({ x: coord, z: coord });

    fc.assert(
      fc.property(
        posArb,
        fc.array(spawnArb, { maxLength: 12 }),
        fc.array(posArb, { maxLength: 10 }),
        fc.integer({ min: 0, max: 0xffffffff }),
        (playerPos, spawns, alive, seed) => {
          const spawnsSnapshot = spawns.map((sp) => ({ ...sp }));
          const aliveSnapshot = alive.map((p) => ({ ...p }));

          const pickA = pickSafeSpawnPoint(playerPos, spawns, alive, createMulberry32(seed));
          const pickB = pickSafeSpawnPoint(playerPos, spawns, alive, createMulberry32(seed));
          expect(pickA).toEqual(pickB);
          expect(pickA).not.toBe(pickB);
          expect(spawns).toEqual(spawnsSnapshot);
          expect(alive).toEqual(aliveSnapshot);

          const candidates = spawns.length > 0 ? spawns : DEFAULT_FALLBACK_SPAWN_POINTS;
          expect(candidates).toContainEqual(pickA);

          const minDistSq = MIN_SPAWN_DIST_FROM_PLAYER * MIN_SPAWN_DIST_FROM_PLAYER;
          const occDistSq = SPAWN_OCCUPIED_RADIUS * SPAWN_OCCUPIED_RADIUS;
          const farEnough = candidates.filter((sp) => distSq2D(sp, playerPos) >= minDistSq);
          const farAndClear = farEnough.filter((sp) =>
            alive.every((e) => distSq2D(e, sp) >= occDistSq)
          );

          if (farAndClear.length > 0) {
            expect(farAndClear).toContainEqual(pickA);
          } else if (farEnough.length > 0) {
            expect(farEnough).toContainEqual(pickA);
          } else {
            let expectedFarthest = candidates[0];
            let bestDistSq = -1;
            for (const sp of candidates) {
              const d = distSq2D(sp, playerPos);
              if (d > bestDistSq) {
                bestDistSq = d;
                expectedFarthest = sp;
              }
            }
            expect(pickA).toEqual(expectedFarthest);
          }
        }
      ),
      propertyOptions
    );
  });
});
