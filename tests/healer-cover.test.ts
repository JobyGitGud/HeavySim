import { readFileSync } from 'node:fs';
import * as fc from 'fast-check';
import { describe, expect, it, vi } from 'vitest';
import { TF2 } from '../src/constants/tf2';
import {
  DEFAULT_ARENA_HALF_SIZE,
  DEFAULT_HEALER_HEIGHT,
  DEFAULT_HEALER_RADIUS,
  evaluateHealerCoverCandidate,
  rankHealerCoverCandidates,
  selectBestHealerCoverCandidate,
  type HealerCoverQuery,
  type HealerCoverRankQuery,
  type HealerPoint,
} from '../src/enemies/healerCover';
import type { AABBCollider, MapCollider, RampCollider } from '../src/types';

const FC_OPTIONS = { numRuns: 150, seed: 20261226 };

const BASE_MEDIC: HealerPoint = { x: 260, y: 0, z: 0 };
const BASE_PLAYER_EYE: HealerPoint = { x: 0, y: 68, z: 0 };
const BASE_CANDIDATE: HealerPoint = { x: 200, y: 0, z: 0 };

function box(
  minX: number,
  maxX: number,
  minY: number,
  maxY: number,
  minZ: number,
  maxZ: number
): AABBCollider {
  return { kind: 'box', minX, maxX, minY, maxY, minZ, maxZ };
}

function ramp(
  minX: number,
  maxX: number,
  minZ: number,
  maxZ: number,
  baseY: number,
  lowY: number,
  highY: number,
  uphillDir: RampCollider['uphillDir']
): RampCollider {
  return { kind: 'ramp', minX, maxX, minZ, maxZ, baseY, lowY, highY, uphillDir };
}

function baseQuery(overrides: Partial<HealerCoverQuery> = {}): HealerCoverQuery {
  return {
    candidate: BASE_CANDIDATE,
    medicPos: BASE_MEDIC,
    playerEyePos: BASE_PLAYER_EYE,
    colliders: [],
    ...overrides,
  };
}

describe('evaluateHealerCoverCandidate', () => {
  it('classifies clear sightline as exposed with zero occlusion', () => {
    const result = evaluateHealerCoverCandidate(baseQuery());
    expect(result.status).toBe('exposed');
    expect(result.candidate).toEqual(BASE_CANDIDATE);
    expect(result.occlusionFraction).toBe(0);
    expect(result.travelDistance).toBeCloseTo(60, 10);
    expect(result.playerDistance).toBeCloseTo(200, 10);
    expect(Number.isFinite(result.score)).toBe(true);
  });

  it('classifies full box wall occlusion as covered', () => {
    const wall = box(90, 110, 0, 110, -80, 80);
    const result = evaluateHealerCoverCandidate(baseQuery({ colliders: [wall] }));
    expect(result.status).toBe('covered');
    expect(result.occlusionFraction).toBe(1);
    expect(result.candidate).toEqual(BASE_CANDIDATE);
  });

  it('classifies low half-wall exposing head probe as exposed with half occlusion', () => {
    const halfWall = box(90, 110, 0, 60, -80, 80);
    const result = evaluateHealerCoverCandidate(baseQuery({ colliders: [halfWall] }));
    expect(result.status).toBe('exposed');
    expect(result.occlusionFraction).toBe(0.5);
  });

  it('classifies overhead cover blocking head but exposing chest as exposed with half occlusion', () => {
    const overhang = box(90, 110, 62, 120, -80, 80);
    const result = evaluateHealerCoverCandidate(baseQuery({ colliders: [overhang] }));
    expect(result.status).toBe('exposed');
    expect(result.occlusionFraction).toBe(0.5);
  });

  it('does not count barriers behind or touching the back of the candidate as cover', () => {
    const behindWall = box(225, 250, 0, 120, -80, 80);
    const resultBehind = evaluateHealerCoverCandidate(baseQuery({ colliders: [behindWall] }));
    expect(resultBehind.status).toBe('exposed');
    expect(resultBehind.occlusionFraction).toBe(0);

    const floorOnly = box(-500, 500, -32, 0, -500, 500);
    const resultFloor = evaluateHealerCoverCandidate(baseQuery({ colliders: [floorOnly] }));
    expect(resultFloor.status).toBe('exposed');
    expect(resultFloor.occlusionFraction).toBe(0);
  });

  it('evaluates ramp occlusion across all four uphill directions', () => {
    const cases: Array<{
      dir: RampCollider['uphillDir'];
      playerEyePos: HealerPoint;
      candidate: HealerPoint;
      collider: RampCollider;
    }> = [
      {
        dir: '+x',
        playerEyePos: { x: 0, y: 68, z: 0 },
        candidate: { x: 240, y: 0, z: 0 },
        collider: ramp(60, 180, -60, 60, 0, 0, 110, '+x'),
      },
      {
        dir: '-x',
        playerEyePos: { x: 0, y: 68, z: 0 },
        candidate: { x: -240, y: 0, z: 0 },
        collider: ramp(-180, -60, -60, 60, 0, 0, 110, '-x'),
      },
      {
        dir: '+z',
        playerEyePos: { x: 0, y: 68, z: 0 },
        candidate: { x: 0, y: 0, z: 240 },
        collider: ramp(-60, 60, 60, 180, 0, 0, 110, '+z'),
      },
      {
        dir: '-z',
        playerEyePos: { x: 0, y: 68, z: 0 },
        candidate: { x: 0, y: 0, z: -240 },
        collider: ramp(-60, 60, -180, -60, 0, 0, 110, '-z'),
      },
    ];

    for (const fixture of cases) {
      const covered = evaluateHealerCoverCandidate({
        candidate: fixture.candidate,
        medicPos: fixture.candidate,
        playerEyePos: fixture.playerEyePos,
        colliders: [fixture.collider],
      });
      expect(covered.status, fixture.dir).toBe('covered');
      expect(covered.occlusionFraction, fixture.dir).toBe(1);

      const lowRamp: RampCollider = { ...fixture.collider, highY: 30 };
      const exposed = evaluateHealerCoverCandidate({
        candidate: fixture.candidate,
        medicPos: fixture.candidate,
        playerEyePos: fixture.playerEyePos,
        colliders: [lowRamp],
      });
      expect(exposed.status, `${fixture.dir} low`).toBe('exposed');
      expect(exposed.occlusionFraction, `${fixture.dir} low`).toBe(0);
    }
  });

  it('rejects box hull overlaps and embedded candidates while honoring cylinder clearance and vertical bounds', () => {
    const pillar = box(180, 220, 0, 100, -40, 40);

    expect(
      evaluateHealerCoverCandidate(baseQuery({ candidate: { x: 200, y: 0, z: 0 }, colliders: [pillar] })).status
    ).toBe('hull_blocked');

    expect(
      evaluateHealerCoverCandidate(baseQuery({ candidate: { x: 161, y: 0, z: 0 }, colliders: [pillar] })).status
    ).toBe('hull_blocked');

    expect(
      evaluateHealerCoverCandidate(
        baseQuery({ candidate: { x: 180 - DEFAULT_HEALER_RADIUS, y: 0, z: 0 }, colliders: [pillar] })
      ).status
    ).toBe('exposed');

    expect(
      evaluateHealerCoverCandidate(baseQuery({ candidate: { x: 166, y: 0, z: -54 }, colliders: [pillar] })).status
    ).toBe('exposed');

    expect(
      evaluateHealerCoverCandidate(baseQuery({ candidate: { x: 167, y: 0, z: -53 }, colliders: [pillar] })).status
    ).toBe('hull_blocked');

    expect(
      evaluateHealerCoverCandidate(baseQuery({ candidate: { x: 200, y: 100, z: 0 }, colliders: [pillar] })).status
    ).toBe('exposed');

    const ceiling = box(180, 220, DEFAULT_HEALER_HEIGHT, 160, -40, 40);
    expect(
      evaluateHealerCoverCandidate(baseQuery({ candidate: { x: 200, y: 0, z: 0 }, colliders: [ceiling] })).status
    ).toBe('exposed');

    const lowCeiling = box(180, 220, DEFAULT_HEALER_HEIGHT - 1, 160, -40, 40);
    expect(
      evaluateHealerCoverCandidate(baseQuery({ candidate: { x: 200, y: 0, z: 0 }, colliders: [lowCeiling] })).status
    ).toBe('hull_blocked');
  });

  it('rejects candidates embedded inside a ramp while allowing standing on top or underneath', () => {
    const slope = ramp(100, 220, -60, 60, 0, 0, 120, '+x');
    expect(
      evaluateHealerCoverCandidate(baseQuery({ candidate: { x: 160, y: 0, z: 0 }, colliders: [slope] })).status
    ).toBe('hull_blocked');
    expect(
      evaluateHealerCoverCandidate(baseQuery({ candidate: { x: 160, y: 60, z: 0 }, colliders: [slope] })).status
    ).toBe('exposed');

    const elevatedRamp = ramp(100, 220, -60, 60, 100, 100, 180, '+x');
    expect(
      evaluateHealerCoverCandidate(baseQuery({ candidate: { x: 160, y: 0, z: 0 }, colliders: [elevatedRamp] })).status
    ).toBe('exposed');
  });

  it('clamps horizontal arena bounds using arenaHalfSize minus radius', () => {
    const edge = DEFAULT_ARENA_HALF_SIZE - DEFAULT_HEALER_RADIUS;
    expect(edge).toBe(TF2.ARENA_HALF_SIZE - 19.5);

    expect(
      evaluateHealerCoverCandidate(baseQuery({ candidate: { x: edge, y: 0, z: -edge } })).status
    ).toBe('exposed');
    expect(
      evaluateHealerCoverCandidate(baseQuery({ candidate: { x: edge + 0.01, y: 0, z: 0 } })).status
    ).toBe('out_of_bounds');
    expect(
      evaluateHealerCoverCandidate(baseQuery({ candidate: { x: 0, y: 0, z: -edge - 0.01 } })).status
    ).toBe('out_of_bounds');

    expect(
      evaluateHealerCoverCandidate(
        baseQuery({ candidate: { x: 280, y: 0, z: 0 }, arenaHalfSize: 300, radius: 20 })
      ).status
    ).toBe('exposed');
    expect(
      evaluateHealerCoverCandidate(
        baseQuery({ candidate: { x: 280.1, y: 0, z: 0 }, arenaHalfSize: 300, radius: 20 })
      ).status
    ).toBe('out_of_bounds');
  });

  it('enforces minPlayerDist stand-off including directly beneath player eye height', () => {
    expect(
      evaluateHealerCoverCandidate(baseQuery({ candidate: { x: 200, y: 0, z: 0 }, minPlayerDist: 200 })).status
    ).toBe('exposed');
    expect(
      evaluateHealerCoverCandidate(baseQuery({ candidate: { x: 199.9, y: 0, z: 0 }, minPlayerDist: 200 })).status
    ).toBe('too_close');

    const underfoot = evaluateHealerCoverCandidate(
      baseQuery({ candidate: { x: 0, y: 0, z: 0 }, minPlayerDist: 50 })
    );
    expect(underfoot.status).toBe('too_close');
    expect(underfoot.playerDistance).toBe(0);
  });

  it('supports composable hasAllyLink predicate in deterministic check order', () => {
    const predicate = vi.fn((c: HealerPoint) => {
      const ok = c.z >= 0;
      c.x = -9999;
      return ok;
    });

    const wall = box(90, 110, 0, 110, -200, 200);
    const rejected = evaluateHealerCoverCandidate(
      baseQuery({
        candidate: { x: 200, y: 0, z: -20 },
        colliders: [wall],
        hasAllyLink: predicate,
      })
    );
    expect(rejected.status).toBe('no_ally_link');
    expect(rejected.candidate).toEqual({ x: 200, y: 0, z: -20 });
    expect(predicate).toHaveBeenCalledTimes(1);

    const accepted = evaluateHealerCoverCandidate(
      baseQuery({
        candidate: { x: 200, y: 0, z: 20 },
        colliders: [wall],
        hasAllyLink: predicate,
      })
    );
    expect(accepted.status).toBe('covered');
    expect(accepted.candidate).toEqual({ x: 200, y: 0, z: 20 });

    const skippedPredicate = vi.fn(() => true);
    expect(
      evaluateHealerCoverCandidate(
        baseQuery({
          candidate: { x: 900, y: 0, z: 0 },
          hasAllyLink: skippedPredicate,
        })
      ).status
    ).toBe('out_of_bounds');
    expect(
      evaluateHealerCoverCandidate(
        baseQuery({
          candidate: { x: 100, y: 0, z: 0 },
          colliders: [box(80, 120, 0, 90, -40, 40)],
          minPlayerDist: 500,
          hasAllyLink: skippedPredicate,
        })
      ).status
    ).toBe('hull_blocked');
    expect(
      evaluateHealerCoverCandidate(
        baseQuery({
          candidate: { x: 100, y: 0, z: 0 },
          minPlayerDist: 150,
          hasAllyLink: skippedPredicate,
        })
      ).status
    ).toBe('too_close');
    expect(skippedPredicate).not.toHaveBeenCalled();
  });

  it('rejects NaN, non-finite, and malformed inputs as invalid without invoking predicate', () => {
    const predicate = vi.fn(() => true);
    const invalidInputs: unknown[] = [
      null,
      undefined,
      {},
      baseQuery({ candidate: { x: Number.NaN, y: 0, z: 0 }, hasAllyLink: predicate }),
      baseQuery({ candidate: { x: 0, y: Number.POSITIVE_INFINITY, z: 0 }, hasAllyLink: predicate }),
      baseQuery({ medicPos: { x: 0, y: 0, z: Number.NEGATIVE_INFINITY }, hasAllyLink: predicate }),
      baseQuery({ playerEyePos: { x: Number.NaN, y: 68, z: 0 }, hasAllyLink: predicate }),
      baseQuery({ radius: 0, hasAllyLink: predicate }),
      baseQuery({ radius: -5, hasAllyLink: predicate }),
      baseQuery({ radius: Number.NaN, hasAllyLink: predicate }),
      baseQuery({ height: 0, hasAllyLink: predicate }),
      baseQuery({ height: Number.POSITIVE_INFINITY, hasAllyLink: predicate }),
      baseQuery({ minPlayerDist: -1, hasAllyLink: predicate }),
      baseQuery({ minPlayerDist: Number.NaN, hasAllyLink: predicate }),
      baseQuery({ arenaHalfSize: 0, hasAllyLink: predicate }),
      baseQuery({ arenaHalfSize: Number.POSITIVE_INFINITY, hasAllyLink: predicate }),
      baseQuery({ colliders: [box(10, 5, 0, 10, 0, 10)], hasAllyLink: predicate }),
      baseQuery({ colliders: [box(0, 10, 0, Number.NaN, 0, 10)], hasAllyLink: predicate }),
      baseQuery({ colliders: [ramp(0, 10, 0, 10, 5, 2, 10, '+x')], hasAllyLink: predicate }),
      baseQuery({ colliders: [ramp(0, 10, 0, 10, 0, 12, 10, '+x')], hasAllyLink: predicate }),
      { ...baseQuery(), colliders: null },
      { ...baseQuery(), colliders: [null] },
      { ...baseQuery(), hasAllyLink: 'not-a-fn' },
    ];

    for (const input of invalidInputs) {
      const result = evaluateHealerCoverCandidate(input as HealerCoverQuery);
      expect(result.status).toBe('invalid');
      expect(result.candidate).toBeNull();
      expect(result.occlusionFraction).toBe(0);
      expect(result.score).toBe(Number.NEGATIVE_INFINITY);
      expect(Number.isNaN(result.travelDistance)).toBe(true);
      expect(Number.isNaN(result.playerDistance)).toBe(true);
    }
    expect(predicate).not.toHaveBeenCalled();
  });

  it('detaches returned candidate coordinates and handles coincident player eye probes safely', () => {
    const mutableCandidate = { x: 200, y: 0, z: 0 };
    const result = evaluateHealerCoverCandidate(baseQuery({ candidate: mutableCandidate }));
    mutableCandidate.x = -500;
    expect(result.candidate).toEqual({ x: 200, y: 0, z: 0 });

    const coincident = evaluateHealerCoverCandidate(
      baseQuery({
        candidate: { x: 0, y: 0, z: 0 },
        playerEyePos: { x: 0, y: DEFAULT_HEALER_HEIGHT * 0.56, z: 0 },
        minPlayerDist: 0,
      })
    );
    expect(coincident.status).toBe('exposed');
    expect(Number.isFinite(coincident.score)).toBe(true);
  });
});

describe('rankHealerCoverCandidates and selectBestHealerCoverCandidate', () => {
  it('orders covered before partial exposed, full exposed, and rejected statuses with deterministic tie-breaking', () => {
    const colliders: MapCollider[] = [
      box(90, 110, 0, 120, -40, 40),
      box(90, 110, 0, 58, 60, 120),
      box(300, 340, 0, 100, -20, 20),
    ];
    const query: HealerCoverRankQuery = {
      medicPos: { x: 220, y: 0, z: 0 },
      playerEyePos: { x: 0, y: 68, z: 0 },
      colliders,
      minPlayerDist: 140,
      hasAllyLink: (c) => c.z > -250,
    };

    const candidates: HealerPoint[] = [
      { x: 900, y: 0, z: 0 },
      { x: Number.NaN, y: 0, z: 0 },
      { x: 320, y: 0, z: 0 },
      { x: 50, y: 0, z: 0 },
      { x: 200, y: 0, z: -300 },
      { x: 200, y: 0, z: 320 },
      { x: 200, y: 0, z: 160 },
      { x: 200, y: 0, z: 0 },
      { x: 260, y: 0, z: 0 },
    ];

    const ranked = rankHealerCoverCandidates(candidates, query);
    expect(ranked.map((r) => r.status)).toEqual([
      'covered',
      'covered',
      'exposed',
      'exposed',
      'no_ally_link',
      'too_close',
      'hull_blocked',
      'out_of_bounds',
      'invalid',
    ]);
    expect(ranked[0].index).toBe(8);
    expect(ranked[1].index).toBe(7);
    expect(ranked[2].index).toBe(6);
    expect(ranked[2].occlusionFraction).toBe(0.5);
    expect(ranked[3].index).toBe(5);
    expect(ranked[3].occlusionFraction).toBe(0);

    for (let i = 0; i < ranked.length - 1; i++) {
      expect(ranked[i].score).toBeGreaterThanOrEqual(ranked[i + 1].score);
    }

    const best = selectBestHealerCoverCandidate(candidates, query);
    expect(best).toEqual(ranked[0]);
  });

  it('prefers safer player stand-off at equal travel, shorter travel at equal stand-off, and lower index on exact ties', () => {
    const wall = box(-500, 500, 0, 120, 90, 110);
    const query: HealerCoverRankQuery = {
      medicPos: { x: 0, y: 0, z: 250 },
      playerEyePos: { x: 0, y: 68, z: 0 },
      colliders: [wall],
    };

    const standOffRanked = rankHealerCoverCandidates(
      [
        { x: 0, y: 0, z: 200 },
        { x: 0, y: 0, z: 300 },
      ],
      query
    );
    expect(standOffRanked.map((r) => r.index)).toEqual([1, 0]);
    expect(standOffRanked[0].travelDistance).toBeCloseTo(standOffRanked[1].travelDistance, 10);
    expect(standOffRanked[0].playerDistance).toBeGreaterThan(standOffRanked[1].playerDistance);

    const travelQuery: HealerCoverRankQuery = {
      medicPos: { x: 100, y: 0, z: 200 },
      playerEyePos: { x: 0, y: 68, z: 0 },
      colliders: [wall],
    };
    const travelRanked = rankHealerCoverCandidates(
      [
        { x: -100, y: 0, z: 200 },
        { x: 100, y: 0, z: 200 },
      ],
      travelQuery
    );
    expect(travelRanked.map((r) => r.index)).toEqual([1, 0]);
    expect(travelRanked[0].playerDistance).toBeCloseTo(travelRanked[1].playerDistance, 10);
    expect(travelRanked[0].travelDistance).toBeLessThan(travelRanked[1].travelDistance);

    const tieQuery: HealerCoverRankQuery = {
      medicPos: { x: 0, y: 0, z: 200 },
      playerEyePos: { x: 0, y: 68, z: 0 },
      colliders: [wall],
    };
    const symmetric: HealerPoint[] = [
      { x: 100, y: 0, z: 200 },
      { x: -100, y: 0, z: 200 },
      { x: 100, y: 0, z: 200 },
    ];
    const tieRanked = rankHealerCoverCandidates(symmetric, tieQuery);
    expect(tieRanked.map((r) => r.index)).toEqual([0, 1, 2]);
  });

  it('handles selectBestHealerCoverCandidate fallback and empty or all-rejected sets', () => {
    const query: HealerCoverRankQuery = {
      medicPos: { x: 200, y: 0, z: 0 },
      playerEyePos: { x: 0, y: 68, z: 0 },
      colliders: [],
      minPlayerDist: 150,
    };

    expect(selectBestHealerCoverCandidate([], query)).toBeNull();
    expect(
      selectBestHealerCoverCandidate(
        [
          { x: 50, y: 0, z: 0 },
          { x: 900, y: 0, z: 0 },
        ],
        query
      )
    ).toBeNull();

    const exposedOnly: HealerPoint[] = [
      { x: 200, y: 0, z: 0 },
      { x: 350, y: 0, z: 0 },
    ];
    const withFallback = selectBestHealerCoverCandidate(exposedOnly, query);
    expect(withFallback?.status).toBe('exposed');
    expect(withFallback?.index).toBe(1);
    expect(
      selectBestHealerCoverCandidate(exposedOnly, query, { allowExposedFallback: false })
    ).toBeNull();
  });

  it('produces permutation-invariant deterministic ordering across shuffled property-generated candidates', () => {
    const colliders: MapCollider[] = [
      box(80, 120, 0, 120, -100, 100),
      box(-140, -100, 0, 58, -100, 100),
      ramp(-60, 60, 100, 220, 0, 0, 110, '+z'),
    ];
    const query: HealerCoverRankQuery = {
      medicPos: { x: 180, y: 0, z: 40 },
      playerEyePos: { x: 0, y: 68, z: 0 },
      colliders,
      minPlayerDist: 120,
    };

    const pointArb = fc.record({
      x: fc.integer({ min: -900, max: 900 }),
      y: fc.constantFrom(0, 20),
      z: fc.integer({ min: -900, max: 900 }),
    });

    fc.assert(
      fc.property(
        fc.uniqueArray(pointArb, {
          minLength: 2,
          maxLength: 20,
          selector: (p) => `${p.x}:${p.y}:${p.z}`,
        }),
        fc.integer({ min: 1, max: 10_000 }),
        (candidates, permSeed) => {
          const snapshot = candidates.map((c) => ({ ...c }));
          const rankedA = rankHealerCoverCandidates(candidates, query);
          expect(candidates).toEqual(snapshot);
          expect(rankedA).toHaveLength(candidates.length);
          expect([...rankedA.map((r) => r.index)].sort((a, b) => a - b)).toEqual(
            candidates.map((_, i) => i)
          );

          for (let i = 0; i < rankedA.length - 1; i++) {
            const a = rankedA[i];
            const b = rankedA[i + 1];
            expect(a.score).toBeGreaterThanOrEqual(b.score);
            if (a.status === 'covered' && b.status === 'exposed') {
              expect(a.occlusionFraction).toBe(1);
            }
            if (a.status === b.status && a.status !== 'invalid') {
              expect(a.occlusionFraction).toBeGreaterThanOrEqual(b.occlusionFraction);
            }
          }

          const shuffled = [...candidates];
          let s = permSeed >>> 0;
          for (let i = shuffled.length - 1; i > 0; i--) {
            s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
            const j = s % (i + 1);
            const tmp = shuffled[i];
            shuffled[i] = shuffled[j];
            shuffled[j] = tmp;
          }

          const rankedB = rankHealerCoverCandidates(shuffled, query);
          const keyOf = (r: (typeof rankedA)[number]) =>
            `${r.status}:${r.occlusionFraction}:${r.score}:${r.playerDistance}:${r.travelDistance}`;
          expect(rankedB.map(keyOf)).toEqual(rankedA.map(keyOf));
        }
      ),
      FC_OPTIONS
    );
  });
});

describe('JS vs shipped WASM raycast parity', () => {
  const parityFixtures: Array<{
    name: string;
    playerEyePos: HealerPoint;
    candidate: HealerPoint;
    colliders: MapCollider[];
    expectedStatus: 'covered' | 'exposed';
    expectedOcclusion: number;
  }> = [
    {
      name: 'empty arena clear sightline',
      playerEyePos: { x: 0, y: 68, z: 0 },
      candidate: { x: 240, y: 0, z: 0 },
      colliders: [],
      expectedStatus: 'exposed',
      expectedOcclusion: 0,
    },
    {
      name: 'full box wall cover',
      playerEyePos: { x: 0, y: 68, z: 0 },
      candidate: { x: 240, y: 0, z: 0 },
      colliders: [box(100, 130, 0, 120, -80, 80)],
      expectedStatus: 'covered',
      expectedOcclusion: 1,
    },
    {
      name: 'low half-wall exposes head probe',
      playerEyePos: { x: 0, y: 68, z: 0 },
      candidate: { x: 240, y: 0, z: 0 },
      colliders: [box(100, 130, 0, 60, -80, 80)],
      expectedStatus: 'exposed',
      expectedOcclusion: 0.5,
    },
    {
      name: 'overhang blocks head probe only',
      playerEyePos: { x: 0, y: 68, z: 0 },
      candidate: { x: 240, y: 0, z: 0 },
      colliders: [box(100, 130, 62, 130, -80, 80)],
      expectedStatus: 'exposed',
      expectedOcclusion: 0.5,
    },
    {
      name: 'wall behind candidate is not cover',
      playerEyePos: { x: 0, y: 68, z: 0 },
      candidate: { x: 240, y: 0, z: 0 },
      colliders: [box(270, 310, 0, 140, -80, 80)],
      expectedStatus: 'exposed',
      expectedOcclusion: 0,
    },
    {
      name: 'tall +x ramp occludes candidate',
      playerEyePos: { x: 0, y: 68, z: 0 },
      candidate: { x: 260, y: 0, z: 0 },
      colliders: [ramp(70, 190, -70, 70, 0, 0, 115, '+x')],
      expectedStatus: 'covered',
      expectedOcclusion: 1,
    },
    {
      name: 'tall -x ramp occludes candidate',
      playerEyePos: { x: 0, y: 68, z: 0 },
      candidate: { x: -260, y: 0, z: 0 },
      colliders: [ramp(-190, -70, -70, 70, 0, 0, 115, '-x')],
      expectedStatus: 'covered',
      expectedOcclusion: 1,
    },
    {
      name: 'tall +z ramp occludes candidate',
      playerEyePos: { x: 0, y: 68, z: 0 },
      candidate: { x: 0, y: 0, z: 260 },
      colliders: [ramp(-70, 70, 70, 190, 0, 0, 115, '+z')],
      expectedStatus: 'covered',
      expectedOcclusion: 1,
    },
    {
      name: 'tall -z ramp occludes candidate',
      playerEyePos: { x: 0, y: 68, z: 0 },
      candidate: { x: 0, y: 0, z: -260 },
      colliders: [ramp(-70, 70, -190, -70, 0, 0, 115, '-z')],
      expectedStatus: 'covered',
      expectedOcclusion: 1,
    },
    {
      name: 'low ramp leaves candidate exposed',
      playerEyePos: { x: 0, y: 68, z: 0 },
      candidate: { x: 260, y: 0, z: 0 },
      colliders: [ramp(70, 190, -70, 70, 0, 0, 35, '+x')],
      expectedStatus: 'exposed',
      expectedOcclusion: 0,
    },
    {
      name: 'mixed box and ramp scene covers oblique angle',
      playerEyePos: { x: -120, y: 68, z: -120 },
      candidate: { x: 240, y: 0, z: 240 },
      colliders: [
        box(20, 80, 0, 62, 20, 80),
        ramp(100, 180, 100, 180, 0, 0, 120, '+x'),
      ],
      expectedStatus: 'covered',
      expectedOcclusion: 1,
    },
  ];

  async function loadBackend(useWasm: boolean) {
    vi.resetModules();
    const sim = await import('../src/engine/simWasm');
    const cover = await import('../src/enemies/healerCover');
    expect(sim.isSimWasmActive()).toBe(false);
    if (useWasm) {
      const wasmBytes = readFileSync(
        new URL('../public/wasm/heavysim_sim.wasm', import.meta.url)
      );
      expect(await sim.initSimWasmFromBytes(Uint8Array.from(wasmBytes))).toBe(true);
    }
    return { sim, cover };
  }

  async function runFixtures(useWasm: boolean) {
    const { sim, cover } = await loadBackend(useWasm);
    const castSpy = vi.spyOn(sim, 'raycastWorldSim');
    try {
      const evaluated = parityFixtures.map((fixture) => {
        sim.syncWorldColliders(fixture.colliders);
        expect(sim.isSimWasmActive()).toBe(useWasm);
        castSpy.mockClear();

        const result = cover.evaluateHealerCoverCandidate({
          candidate: fixture.candidate,
          medicPos: { x: 300, y: 0, z: 0 },
          playerEyePos: fixture.playerEyePos,
          colliders: fixture.colliders,
        });

        expect(result.status, fixture.name).toBe(fixture.expectedStatus);
        expect(result.occlusionFraction, fixture.name).toBe(fixture.expectedOcclusion);
        expect(castSpy, fixture.name).toHaveBeenCalledTimes(2);
        for (const call of castSpy.mock.calls) {
          expect(Math.hypot(call[3], call[4], call[5]), fixture.name).toBeCloseTo(1, 10);
          expect(call[7], fixture.name).toBe(fixture.colliders);
          expect(call[8], fixture.name).toBe(false);
        }
        return result;
      });

      const rankingColliders: MapCollider[] = [
        box(90, 120, 0, 120, -60, 60),
        box(90, 120, 0, 58, 55, 110),
        ramp(-60, 60, 90, 210, 0, 0, 115, '+z'),
      ];
      sim.syncWorldColliders(rankingColliders);
      expect(sim.isSimWasmActive()).toBe(useWasm);
      const ranked = cover.rankHealerCoverCandidates(
        [
          { x: 240, y: 0, z: 320 },
          { x: 240, y: 0, z: 170 },
          { x: 240, y: 0, z: 0 },
          { x: 0, y: 0, z: 270 },
        ],
        {
          medicPos: { x: 200, y: 0, z: 100 },
          playerEyePos: { x: 0, y: 68, z: 0 },
          colliders: rankingColliders,
        }
      );
      expect(ranked.map((r) => [r.status, r.occlusionFraction])).toEqual([
        ['covered', 1],
        ['covered', 1],
        ['exposed', 0.5],
        ['exposed', 0],
      ]);
      return { evaluated, ranked };
    } finally {
      castSpy.mockRestore();
      vi.resetModules();
    }
  }

  it('produces identical classifications and rankings across isolated JS and shipped WASM paths', async () => {
    const jsResult = await runFixtures(false);
    const wasmResult = await runFixtures(true);
    expect(wasmResult).toEqual(jsResult);
  });

  it('matches JS and WASM classifications across generated unambiguous box and ramp scenes', async () => {
    const generated = fc.sample(
      fc.record({
        wallHeight: fc.constantFrom(30, 58, 115),
        wallMinX: fc.integer({ min: 70, max: 130 }),
        rampHighY: fc.constantFrom(30, 115),
        candidateX: fc.integer({ min: 220, max: 420 }),
        candidateZ: fc.integer({ min: -160, max: 160 }),
        playerZ: fc.integer({ min: -100, max: 100 }),
      }),
      { numRuns: 40, seed: 99123 }
    );

    const runBatch = async (useWasm: boolean) => {
      const { sim, cover } = await loadBackend(useWasm);
      try {
        return generated.map((g) => {
          const colliders: MapCollider[] = [
            box(g.wallMinX, g.wallMinX + 24, 0, g.wallHeight, -55, 55),
            ramp(g.wallMinX, g.wallMinX + 60, 75, 165, 0, 0, g.rampHighY, '+x'),
          ];
          sim.syncWorldColliders(colliders);
          expect(sim.isSimWasmActive()).toBe(useWasm);
          const res = cover.evaluateHealerCoverCandidate({
            candidate: { x: g.candidateX, y: 0, z: g.candidateZ },
            medicPos: { x: 300, y: 0, z: 0 },
            playerEyePos: { x: 0, y: 68, z: g.playerZ },
            colliders,
          });
          return { status: res.status, occlusionFraction: res.occlusionFraction };
        });
      } finally {
        vi.resetModules();
      }
    };

    const jsBatch = await runBatch(false);
    const wasmBatch = await runBatch(true);
    expect(wasmBatch).toEqual(jsBatch);
  });
});
