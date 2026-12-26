import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { TF2 } from '../src/constants/tf2';
import {
  MEDKIT_PICKUP_MAX_DY,
  MEDKIT_PICKUP_RADIUS,
  captureMedkitSnapshot,
  resetMedkitPads,
  restoreMedkitSnapshot,
  stepMedkitCooldowns,
  tryPickupMedkit,
  type MedkitPickupResult,
  type MedkitSimPad,
  type MedkitSimSnapshot,
} from '../src/map/medkitSim';
import type { MedkitPad } from '../src/types';

const SIM_DT = 1 / 200;
const RESPAWN_TICKS = TF2.MEDKIT_RESPAWN_SEC * 200;

function makePad(
  id: string,
  x: number,
  y: number,
  z: number,
  available = true,
  cooldownRemaining = 0
): MedkitSimPad {
  return { id, x, y, z, available, cooldownRemaining };
}

function makeArenaPads(): MedkitSimPad[] {
  return [
    makePad('medkit-east', 620, 0, 0),
    makePad('medkit-west', -620, 0, 0),
  ];
}

function clonePadStates(pads: readonly MedkitSimPad[]): MedkitSimSnapshot {
  return pads.map((pad) => ({
    id: pad.id,
    available: pad.available,
    cooldownRemaining: pad.cooldownRemaining,
  }));
}

function assertBitIdenticalPads(actual: readonly MedkitSimPad[], expected: readonly MedkitSimPad[]): void {
  if (actual.length !== expected.length) {
    throw new Error(`pad count mismatch: ${actual.length} !== ${expected.length}`);
  }
  for (let i = 0; i < actual.length; i++) {
    if (
      actual[i].id !== expected[i].id ||
      actual[i].available !== expected[i].available ||
      !Object.is(actual[i].cooldownRemaining, expected[i].cooldownRemaining)
    ) {
      throw new Error(
        `pad[${i}] mismatch: ${JSON.stringify(actual[i])} !== ${JSON.stringify(expected[i])}`
      );
    }
  }
}

function assertBitIdenticalPickup(actual: MedkitPickupResult, expected: MedkitPickupResult): void {
  if (expected === null) {
    if (actual !== null) {
      throw new Error(`expected null pickup, got ${JSON.stringify(actual)}`);
    }
    return;
  }
  if (
    actual === null ||
    actual.pickedId !== expected.pickedId ||
    !Object.is(actual.healedAmount, expected.healedAmount) ||
    !Object.is(actual.nextHp, expected.nextHp)
  ) {
    throw new Error(`pickup mismatch: ${JSON.stringify(actual)} !== ${JSON.stringify(expected)}`);
  }
}

describe('medkitSim', () => {
  it('exports exact pickup constants and remains free of Three.js and DOM imports', () => {
    expect(MEDKIT_PICKUP_RADIUS).toBe(52);
    expect(MEDKIT_PICKUP_MAX_DY).toBe(64);

    const source = readFileSync(resolve(process.cwd(), 'src/map/medkitSim.ts'), 'utf8');
    const importLines = source
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => line.startsWith('import '));
    expect(importLines).toEqual([
      "import { TF2 } from '../constants/tf2';",
      "import type { MedkitPad } from '../types';",
    ]);

    const typedCheck: {
      reset: (pads: MedkitPad[]) => void;
      step: (pads: MedkitPad[], dt: number) => void;
      pickup: (
        pads: MedkitPad[],
        pos: { x: number; y: number; z: number },
        hp: number,
        maxHp?: number,
        healAmount?: number,
        respawnSec?: number
      ) => MedkitPickupResult;
      capture: (pads: readonly MedkitPad[]) => MedkitSimSnapshot;
      restore: (pads: MedkitPad[], snapshot: MedkitSimSnapshot) => void;
    } = {
      reset: resetMedkitPads,
      step: stepMedkitCooldowns,
      pickup: tryPickupMedkit,
      capture: captureMedkitSnapshot,
      restore: restoreMedkitSnapshot,
    };
    expect(typedCheck).toBeDefined();
  });

  describe('pickup boundaries, HP rules, and single-pad consumption', () => {
    it('accepts exact radius 52 and height 64 boundaries and rejects just outside', () => {
      const insideOffsets: Array<[number, number, number]> = [
        [0, 0, 0],
        [52, 0, 0],
        [-52, 0, 0],
        [0, 0, 52],
        [0, 0, -52],
        [31.2, 0, 41.6],
        [-31.2, 64, -41.6],
        [52, 64, 0],
        [52, -64, 0],
        [0, 64, -52],
        [0, -64, 52],
      ];

      for (const [dx, dy, dz] of insideOffsets) {
        const pads = [makePad('pad-1', 100, 32, -200)];
        const result = tryPickupMedkit(pads, { x: 100 + dx, y: 32 + dy, z: -200 + dz }, 100);
        expect(result).toEqual({
          pickedId: 'pad-1',
          healedAmount: TF2.MEDKIT_HEAL,
          nextHp: 100 + TF2.MEDKIT_HEAL,
        });
        expect(pads[0].available).toBe(false);
        expect(pads[0].cooldownRemaining).toBe(TF2.MEDKIT_RESPAWN_SEC);
      }

      const outsideOffsets: Array<[number, number, number]> = [
        [52 + 1e-6, 0, 0],
        [-(52 + 1e-6), 0, 0],
        [0, 0, 52 + 1e-6],
        [0, 0, -(52 + 1e-6)],
        [37, 0, 37],
        [0, 64 + 1e-6, 0],
        [0, -(64 + 1e-6), 0],
        [52, 64 + 1e-6, 0],
        [52 + 1e-6, 64, 0],
      ];

      for (const [dx, dy, dz] of outsideOffsets) {
        const pads = [makePad('pad-1', 100, 32, -200)];
        const result = tryPickupMedkit(pads, { x: 100 + dx, y: 32 + dy, z: -200 + dz }, 100);
        expect(result).toBeNull();
        expect(pads[0].available).toBe(true);
        expect(pads[0].cooldownRemaining).toBe(0);
      }
    });

    it('skips pickup at full or overhealed HP and caps partial HP at maxHp', () => {
      for (const fullHp of [TF2.MAX_HP, TF2.MAX_HP + 1, TF2.MAX_OVERHEAL_HP]) {
        const pads = makeArenaPads();
        const result = tryPickupMedkit(pads, { x: 620, y: 0, z: 0 }, fullHp);
        expect(result).toBeNull();
        expect(pads[0].available).toBe(true);
        expect(pads[0].cooldownRemaining).toBe(0);
      }

      const padsCap = makeArenaPads();
      expect(tryPickupMedkit(padsCap, { x: 620, y: 0, z: 0 }, 225)).toEqual({
        pickedId: 'medkit-east',
        healedAmount: 75,
        nextHp: TF2.MAX_HP,
      });

      const padsZero = makeArenaPads();
      expect(tryPickupMedkit(padsZero, { x: -620, y: 0, z: 0 }, 0)).toEqual({
        pickedId: 'medkit-west',
        healedAmount: TF2.MEDKIT_HEAL,
        nextHp: TF2.MEDKIT_HEAL,
      });

      const padsCustom = [makePad('custom', 10, 20, 30)];
      expect(tryPickupMedkit(padsCustom, { x: 10, y: 20, z: 30 }, 180, 200, 50, 7.5)).toEqual({
        pickedId: 'custom',
        healedAmount: 20,
        nextHp: 200,
      });
      expect(padsCustom[0].available).toBe(false);
      expect(padsCustom[0].cooldownRemaining).toBe(7.5);
    });

    it('consumes at most one overlapping pad per tick in deterministic array order', () => {
      const pads = [
        makePad('pad-first', 0, 0, 0),
        makePad('pad-second', 10, 0, 0),
        makePad('pad-third', -10, 0, 0),
      ];

      const first = tryPickupMedkit(pads, { x: 0, y: 0, z: 0 }, 50);
      expect(first).toEqual({ pickedId: 'pad-first', healedAmount: 150, nextHp: 200 });
      expect(pads.map((p) => p.available)).toEqual([false, true, true]);
      expect(pads.map((p) => p.cooldownRemaining)).toEqual([TF2.MEDKIT_RESPAWN_SEC, 0, 0]);

      const second = tryPickupMedkit(pads, { x: 0, y: 0, z: 0 }, 50);
      expect(second).toEqual({ pickedId: 'pad-second', healedAmount: 150, nextHp: 200 });
      expect(pads.map((p) => p.available)).toEqual([false, false, true]);

      const third = tryPickupMedkit(pads, { x: 0, y: 0, z: 0 }, 50);
      expect(third).toEqual({ pickedId: 'pad-third', healedAmount: 150, nextHp: 200 });
      expect(pads.map((p) => p.available)).toEqual([false, false, false]);

      const fourth = tryPickupMedkit(pads, { x: 0, y: 0, z: 0 }, 50);
      expect(fourth).toBeNull();
    });

    it('validates player coordinates, HP, and optional parameters without mutating pads', () => {
      const invalidPositions: Array<{ x: number; y: number; z: number }> = [
        { x: Number.NaN, y: 0, z: 0 },
        { x: 0, y: Number.POSITIVE_INFINITY, z: 0 },
        { x: 0, y: 0, z: Number.NEGATIVE_INFINITY },
      ];

      for (const pos of invalidPositions) {
        const pads = makeArenaPads();
        expect(() => tryPickupMedkit(pads, pos, 100)).toThrow(RangeError);
        expect(() => tryPickupMedkit(pads, pos, TF2.MAX_HP)).toThrow(RangeError);
        expect(pads[0].available).toBe(true);
      }

      for (const badHp of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
        const pads = makeArenaPads();
        expect(() => tryPickupMedkit(pads, { x: 620, y: 0, z: 0 }, badHp)).toThrow(RangeError);
        expect(pads[0].available).toBe(true);
      }

      const pads = makeArenaPads();
      expect(() => tryPickupMedkit(pads, { x: 620, y: 0, z: 0 }, 100, 0)).toThrow(RangeError);
      expect(() => tryPickupMedkit(pads, { x: 620, y: 0, z: 0 }, 100, Number.NaN)).toThrow(RangeError);
      expect(() => tryPickupMedkit(pads, { x: 620, y: 0, z: 0 }, 100, 300, -1)).toThrow(RangeError);
      expect(() => tryPickupMedkit(pads, { x: 620, y: 0, z: 0 }, 100, 300, 150, 0)).toThrow(RangeError);
      expect(() => tryPickupMedkit(pads, { x: 620, y: 0, z: 0 }, 100, 300, 150, -5)).toThrow(RangeError);
      expect(pads[0].available).toBe(true);
      expect(pads[0].cooldownRemaining).toBe(0);
    });

    it('obeys exact geometric bounds and single-pad consumption under randomized probes', () => {
      fc.assert(
        fc.property(
          fc.double({ min: -120, max: 120, noNaN: true }),
          fc.double({ min: -120, max: 120, noNaN: true }),
          fc.double({ min: -120, max: 120, noNaN: true }),
          fc.double({ min: 0, max: TF2.MAX_OVERHEAL_HP, noNaN: true }),
          (x, y, z, hp) => {
            const pads = [
              makePad('a', 0, 0, 0),
              makePad('b', 0, 0, 0),
            ];
            const result = tryPickupMedkit(pads, { x, y, z }, hp);
            const inRange =
              x * x + z * z <= MEDKIT_PICKUP_RADIUS * MEDKIT_PICKUP_RADIUS &&
              Math.abs(y) <= MEDKIT_PICKUP_MAX_DY;
            const shouldPick = hp < TF2.MAX_HP && inRange;

            if (!shouldPick) {
              expect(result).toBeNull();
              expect(pads[0].available).toBe(true);
              expect(pads[1].available).toBe(true);
            } else {
              const expectedNextHp = Math.min(TF2.MAX_HP, hp + TF2.MEDKIT_HEAL);
              expect(result).toEqual({
                pickedId: 'a',
                healedAmount: expectedNextHp - hp,
                nextHp: expectedNextHp,
              });
              expect(pads[0].available).toBe(false);
              expect(pads[0].cooldownRemaining).toBe(TF2.MEDKIT_RESPAWN_SEC);
              expect(pads[1].available).toBe(true);
              expect(pads[1].cooldownRemaining).toBe(0);
            }
          }
        ),
        { seed: 202612261, numRuns: 200 }
      );
    });
  });

  describe('cooldown stepping at 200 Hz and reset', () => {
    it('respawns on the exact 3000th tick at 200 Hz for TF2.MEDKIT_RESPAWN_SEC', () => {
      const pads = makeArenaPads();
      const firstPickup = tryPickupMedkit(pads, { x: 620, y: 0, z: 0 }, 100);
      expect(firstPickup?.pickedId).toBe('medkit-east');

      for (let tick = 1; tick < RESPAWN_TICKS; tick++) {
        stepMedkitCooldowns(pads, SIM_DT);
        expect(pads[0].available).toBe(false);
        expect(pads[0].cooldownRemaining).toBeGreaterThan(0);
        expect(tryPickupMedkit(pads, { x: 620, y: 0, z: 0 }, 100)).toBeNull();
      }

      stepMedkitCooldowns(pads, SIM_DT);
      expect(pads[0].available).toBe(true);
      expect(Object.is(pads[0].cooldownRemaining, 0)).toBe(true);

      const secondPickup = tryPickupMedkit(pads, { x: 620, y: 0, z: 0 }, 120);
      expect(secondPickup).toEqual({
        pickedId: 'medkit-east',
        healedAmount: TF2.MEDKIT_HEAL,
        nextHp: 270,
      });
    });

    it('accepts dt = 0, rejects invalid dt atomically, and resets all pads cleanly', () => {
      const pads = makeArenaPads();
      tryPickupMedkit(pads, { x: 620, y: 0, z: 0 }, 100);
      stepMedkitCooldowns(pads, 1.5);
      const beforeCooldown = pads[0].cooldownRemaining;

      stepMedkitCooldowns(pads, 0);
      expect(pads[0].available).toBe(false);
      expect(Object.is(pads[0].cooldownRemaining, beforeCooldown)).toBe(true);

      for (const badDt of [-SIM_DT, -1, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
        expect(() => stepMedkitCooldowns(pads, badDt)).toThrow(RangeError);
        expect(pads[0].available).toBe(false);
        expect(Object.is(pads[0].cooldownRemaining, beforeCooldown)).toBe(true);
      }

      resetMedkitPads(pads);
      for (const pad of pads) {
        expect(pad.available).toBe(true);
        expect(Object.is(pad.cooldownRemaining, 0)).toBe(true);
      }
    });
  });

  describe('200 Hz snapshot and resume bit-identical parity', () => {
    it('preserves exact parity across immediate, mid-cooldown, and pre-respawn restores', () => {
      const checkpoints = [1, 1500, RESPAWN_TICKS - 1, RESPAWN_TICKS];
      const totalTicks = RESPAWN_TICKS + 40;

      for (const splitTick of checkpoints) {
        const continuous = makeArenaPads();
        const resumed = makeArenaPads();

        let hpContinuous = 120;
        let hpResumed = 120;
        let savedSnapshot: MedkitSimSnapshot | null = null;
        let savedHp = 0;

        for (let tick = 0; tick < totalTicks; tick++) {
          const pos = { x: 620, y: 0, z: 0 };
          if (tick === RESPAWN_TICKS) {
            hpContinuous = 100;
            hpResumed = 100;
          }

          stepMedkitCooldowns(continuous, SIM_DT);
          const pickContinuous = tryPickupMedkit(continuous, pos, hpContinuous);
          if (pickContinuous) hpContinuous = pickContinuous.nextHp;

          stepMedkitCooldowns(resumed, SIM_DT);
          const pickResumed = tryPickupMedkit(resumed, pos, hpResumed);
          if (pickResumed) hpResumed = pickResumed.nextHp;

          assertBitIdenticalPickup(pickResumed, pickContinuous);
          expect(Object.is(hpResumed, hpContinuous)).toBe(true);
          assertBitIdenticalPads(resumed, continuous);

          if (tick === splitTick) {
            savedSnapshot = captureMedkitSnapshot(resumed);
            savedHp = hpResumed;
            resetMedkitPads(resumed);
            resumed[1].available = false;
            resumed[1].cooldownRemaining = 9.25;
            restoreMedkitSnapshot(resumed, savedSnapshot);
            hpResumed = savedHp;
            assertBitIdenticalPads(resumed, continuous);
          }
        }
      }
    });

    it('matches uninterrupted 200 Hz simulation bit-for-bit across fast-check trajectories and damage events', () => {
      const anchorArbitrary = fc.constantFrom(
        { x: 620, y: 0, z: 0 },
        { x: -620, y: 0, z: 0 },
        { x: 0, y: 0, z: 0 }
      );

      const segmentArbitrary = fc.record({
        anchor: anchorArbitrary,
        dx: fc.integer({ min: -70, max: 70 }),
        dy: fc.integer({ min: -75, max: 75 }),
        dz: fc.integer({ min: -70, max: 70 }),
        damage: fc.integer({ min: 0, max: 180 }),
        repeatTicks: fc.integer({ min: 1, max: 240 }),
      });

      fc.assert(
        fc.property(
          fc.array(segmentArbitrary, { minLength: 8, maxLength: 32 }),
          fc.array(fc.double({ min: 0, max: 1, noNaN: true }), { minLength: 1, maxLength: 5 }),
          (segments, checkpointFractions) => {
            const totalTicks = segments.reduce((sum, seg) => sum + seg.repeatTicks, 0);
            const restoreTicks = new Set<number>(
              checkpointFractions.map((frac) =>
                Math.min(totalTicks - 1, Math.floor(frac * totalTicks))
              )
            );

            const makePads = (): MedkitSimPad[] => [
              makePad('medkit-east', 620, 0, 0),
              makePad('medkit-west', -620, 0, 0),
              makePad('medkit-center-a', 0, 0, 0),
              makePad('medkit-center-b', 12, 0, -8),
            ];

            const uninterrupted = makePads();
            let resumed = makePads();

            let hpUninterrupted: number = TF2.MAX_HP;
            let hpResumed: number = TF2.MAX_HP;
            let tick = 0;

            for (const seg of segments) {
              const pos = {
                x: seg.anchor.x + seg.dx,
                y: seg.anchor.y + seg.dy,
                z: seg.anchor.z + seg.dz,
              };

              for (let r = 0; r < seg.repeatTicks; r++) {
                if (r === 0 && seg.damage > 0) {
                  hpUninterrupted = Math.max(1, hpUninterrupted - seg.damage);
                  hpResumed = Math.max(1, hpResumed - seg.damage);
                }

                stepMedkitCooldowns(uninterrupted, SIM_DT);
                const pickA = tryPickupMedkit(uninterrupted, pos, hpUninterrupted);
                if (pickA) hpUninterrupted = pickA.nextHp;

                stepMedkitCooldowns(resumed, SIM_DT);
                const pickB = tryPickupMedkit(resumed, pos, hpResumed);
                if (pickB) hpResumed = pickB.nextHp;

                assertBitIdenticalPickup(pickB, pickA);
                if (!Object.is(hpResumed, hpUninterrupted)) {
                  throw new Error(`hp mismatch at tick ${tick}: ${hpResumed} !== ${hpUninterrupted}`);
                }
                assertBitIdenticalPads(resumed, uninterrupted);

                if (restoreTicks.has(tick)) {
                  const snapshot = captureMedkitSnapshot(resumed);
                  const freshPads = makePads();
                  freshPads[0].available = false;
                  freshPads[0].cooldownRemaining = 12.345;
                  restoreMedkitSnapshot(freshPads, snapshot);
                  resumed = freshPads;
                  assertBitIdenticalPads(resumed, uninterrupted);
                }

                tick++;
              }
            }
          }
        ),
        { seed: 202612262, numRuns: 100 }
      );
    });
  });

  describe('detached snapshot immutability and atomic validation', () => {
    it('detaches snapshots from pad state in both directions', () => {
      const pads = makeArenaPads();
      tryPickupMedkit(pads, { x: 620, y: 0, z: 0 }, 100);
      stepMedkitCooldowns(pads, 2.5);

      const snapshot = captureMedkitSnapshot(pads);
      expect(snapshot).toEqual([
        { id: 'medkit-east', available: false, cooldownRemaining: 12.5 },
        { id: 'medkit-west', available: true, cooldownRemaining: 0 },
      ]);

      snapshot[0].available = true;
      snapshot[0].cooldownRemaining = 0;
      snapshot[0].id = 'mutated';
      snapshot.push({ id: 'extra', available: true, cooldownRemaining: 0 });

      expect(pads[0].id).toBe('medkit-east');
      expect(pads[0].available).toBe(false);
      expect(pads[0].cooldownRemaining).toBe(12.5);

      const cleanSnapshot = captureMedkitSnapshot(pads);
      stepMedkitCooldowns(pads, 5);
      expect(cleanSnapshot[0].cooldownRemaining).toBe(12.5);

      const restoredPads = makeArenaPads();
      restoreMedkitSnapshot(restoredPads, cleanSnapshot);
      cleanSnapshot[0].cooldownRemaining = 1;
      expect(restoredPads[0].cooldownRemaining).toBe(12.5);
    });

    it('rejects malformed or inconsistent snapshots with RangeError without mutating any pad', () => {
      const makePartiallyUsedPads = (): MedkitSimPad[] => {
        const pads = makeArenaPads();
        tryPickupMedkit(pads, { x: 620, y: 0, z: 0 }, 100);
        stepMedkitCooldowns(pads, 3.25);
        return pads;
      };

      const invalidSnapshots: unknown[] = [
        null,
        undefined,
        {},
        [],
        [{ id: 'medkit-east', available: true, cooldownRemaining: 0 }],
        [
          { id: 'medkit-east', available: true, cooldownRemaining: 0 },
          { id: 'medkit-west', available: true, cooldownRemaining: 0 },
          { id: 'medkit-extra', available: true, cooldownRemaining: 0 },
        ],
        [
          { id: 'medkit-east', available: true, cooldownRemaining: 0 },
          { id: 'wrong-id', available: true, cooldownRemaining: 0 },
        ],
        [
          { id: 'medkit-west', available: true, cooldownRemaining: 0 },
          { id: 'medkit-east', available: true, cooldownRemaining: 0 },
        ],
        [
          { id: 'medkit-east', available: true, cooldownRemaining: 0 },
          null,
        ],
        [
          { id: 'medkit-east', available: true, cooldownRemaining: 0 },
          { id: 'medkit-west', available: 1, cooldownRemaining: 0 },
        ],
        [
          { id: 'medkit-east', available: true, cooldownRemaining: 0 },
          { id: 'medkit-west', available: false, cooldownRemaining: -1 },
        ],
        [
          { id: 'medkit-east', available: true, cooldownRemaining: 0 },
          { id: 'medkit-west', available: false, cooldownRemaining: Number.NaN },
        ],
        [
          { id: 'medkit-east', available: true, cooldownRemaining: 0 },
          { id: 'medkit-west', available: false, cooldownRemaining: Number.POSITIVE_INFINITY },
        ],
        [
          { id: 'medkit-east', available: true, cooldownRemaining: 0 },
          { id: 'medkit-west', available: false, cooldownRemaining: '5' },
        ],
        [
          { id: 'medkit-east', available: true, cooldownRemaining: 0 },
          { id: 'medkit-west', available: true, cooldownRemaining: 0.005 },
        ],
        [
          { id: 'medkit-east', available: true, cooldownRemaining: 0 },
          { id: 'medkit-west', available: false, cooldownRemaining: 0 },
        ],
        [
          { id: 'medkit-east', available: true, cooldownRemaining: 0 },
          { id: 'medkit-west', available: false, cooldownRemaining: -0 },
        ],
      ];

      for (const badSnapshot of invalidSnapshots) {
        const pads = makePartiallyUsedPads();
        const before = clonePadStates(pads);
        expect(() =>
          restoreMedkitSnapshot(pads, badSnapshot as MedkitSimSnapshot)
        ).toThrow(RangeError);
        expect(clonePadStates(pads)).toStrictEqual(before);
      }
    });

    it('atomically rejects any randomized corrupted snapshot without partial mutation', () => {
      const badEntryArb = fc.oneof(
        fc.record({
          id: fc.constant('medkit-west'),
          available: fc.constant(true),
          cooldownRemaining: fc.double({ min: 1e-9, max: 100, noNaN: true }),
        }),
        fc.record({
          id: fc.constant('medkit-west'),
          available: fc.constant(false),
          cooldownRemaining: fc.constantFrom(0, -0, -0.005, -15, Number.NaN, Number.POSITIVE_INFINITY),
        }),
        fc.record({
          id: fc.string().filter((s) => s !== 'medkit-west'),
          available: fc.constant(true),
          cooldownRemaining: fc.constant(0),
        })
      );

      fc.assert(
        fc.property(badEntryArb, (badSecond) => {
          const pads = makeArenaPads();
          tryPickupMedkit(pads, { x: 620, y: 0, z: 0 }, 100);
          stepMedkitCooldowns(pads, 4.5);
          const before = clonePadStates(pads);

          const mixedSnapshot: MedkitSimSnapshot = [
            { id: 'medkit-east', available: true, cooldownRemaining: 0 },
            badSecond,
          ];

          expect(() => restoreMedkitSnapshot(pads, mixedSnapshot)).toThrow(RangeError);
          expect(clonePadStates(pads)).toStrictEqual(before);
        }),
        { seed: 202612263, numRuns: 150 }
      );
    });
  });
});
