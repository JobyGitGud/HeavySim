import * as fc from 'fast-check';
import { describe, expect, test } from 'vitest';
import { TF2, computeMinigunBulletDamage } from '../src/constants/tf2';
import {
  DPS_WINDOW_SEC,
  ENEMY_KILL_SCORES,
  TRAUMA_DECAY_PER_SEC,
  WAVE_CLEAR_HEAL_TARGET,
  applyPlayerBulletOutcome,
  applyPlayerDamageTaken,
  applyPlayerHeal,
  captureCombatEconomySnapshot,
  computeAccuracyPct,
  computeRollingDps,
  createInitialCombatEconomyState,
  recordWaveClearCheckpoint,
  restoreCombatEconomySnapshot,
  stepCombatEconomyTick,
  type CombatEconomySnapshot,
  type CombatEconomyState,
} from '../src/engine/combatEconomySim';
import type { EnemyClassId } from '../src/types';

const FIXED_DT = 1 / 200;
const ENEMY_CLASSES: readonly EnemyClassId[] = [
  'scout',
  'soldier',
  'pyro',
  'demoman',
  'heavy',
  'medic',
];

describe('combatEconomySim constants and scoring', () => {
  test('matches exact TF2 class kill scores, accuracy, rolling 2.5s DPS pruning, and minigun ramp/falloff integration', () => {
    expect(DPS_WINDOW_SEC).toBe(2.5);
    expect(TRAUMA_DECAY_PER_SEC).toBe(1.85);
    expect(WAVE_CLEAR_HEAL_TARGET).toBe(TF2.MAX_HP);
    expect(ENEMY_KILL_SCORES).toEqual({
      scout: 100,
      soldier: 175,
      pyro: 150,
      demoman: 160,
      heavy: 260,
      medic: 185,
    });

    let state = createInitialCombatEconomyState();
    expect(computeAccuracyPct(state)).toBe(0);
    expect(computeRollingDps(state)).toBe(0);

    let expectedScore = 0;
    let expectedDamage = 0;
    for (const enemyClass of ENEMY_CLASSES) {
      const result = applyPlayerBulletOutcome(state, {
        hit: true,
        distanceHU: TF2.MINIGUN_MID_DIST,
        fireRampFraction: 1,
        killed: true,
        enemyClass,
      });
      state = result.state;
      expectedScore += ENEMY_KILL_SCORES[enemyClass];
      expectedDamage += computeMinigunBulletDamage(TF2.MINIGUN_MID_DIST, 1);
      expect(result.scoreAdded).toBe(ENEMY_KILL_SCORES[enemyClass]);
      expect(result.damage).toBe(9);
    }

    expect(state.kills).toBe(6);
    expect(state.killstreak).toBe(6);
    expect(state.bestStreak).toBe(6);
    expect(state.score).toBe(expectedScore);
    expect(state.score).toBe(1030);
    expect(state.shotsFired).toBe(6);
    expect(state.shotsHit).toBe(6);
    expect(computeAccuracyPct(state)).toBe(100);
    expect(state.totalDamage).toBeCloseTo(expectedDamage, 12);

    const missResult = applyPlayerBulletOutcome(state, { hit: false });
    state = missResult.state;
    expect(missResult.damage).toBe(0);
    expect(missResult.healed).toBe(0);
    expect(missResult.scoreAdded).toBe(0);
    expect(state.shotsFired).toBe(7);
    expect(state.shotsHit).toBe(6);
    expect(computeAccuracyPct(state)).toBeCloseTo((6 / 7) * 100, 12);

    const pointBlankFullRamp = applyPlayerBulletOutcome(state, {
      hit: true,
      distanceHU: 0,
      fireRampFraction: 1,
    });
    expect(pointBlankFullRamp.damage).toBeCloseTo(13.5, 12);
    state = pointBlankFullRamp.state;

    const farZeroRamp = applyPlayerBulletOutcome(state, {
      hit: true,
      distanceHU: TF2.MINIGUN_MAX_DIST,
      fireRampFraction: 0,
    });
    expect(farZeroRamp.damage).toBeCloseTo(computeMinigunBulletDamage(TF2.MINIGUN_MAX_DIST, 0), 12);
    expect(farZeroRamp.damage).toBeCloseTo(9 * 0.5 * 0.55, 12);
    state = farZeroRamp.state;

    const totalInitialWindowDamage = expectedDamage + 13.5 + 9 * 0.5 * 0.55;
    expect(computeRollingDps(state)).toBeCloseTo(totalInitialWindowDamage / DPS_WINDOW_SEC, 12);

    state = stepCombatEconomyTick(state, 1.5, false, 0);
    expect(state.recentDamageSamples.length).toBe(8);
    expect(computeRollingDps(state)).toBeCloseTo(totalInitialWindowDamage / DPS_WINDOW_SEC, 12);

    const lateHit = applyPlayerBulletOutcome(state, { hit: true, damage: 25 });
    state = lateHit.state;
    expect(computeRollingDps(state)).toBeCloseTo((totalInitialWindowDamage + 25) / DPS_WINDOW_SEC, 12);

    state = stepCombatEconomyTick(state, 1.1, false, 0);
    expect(state.runDurationSec).toBeCloseTo(2.6, 12);
    expect(state.recentDamageSamples).toEqual([{ time: 1.5, amount: 25 }]);
    expect(computeRollingDps(state)).toBeCloseTo(25 / DPS_WINDOW_SEC, 12);

    state = stepCombatEconomyTick(state, 2.5, false, 0);
    expect(state.recentDamageSamples).toEqual([]);
    expect(computeRollingDps(state)).toBe(0);
  });
});

describe('combatEconomySim HP, overheal, trauma, wave clears, and death latch', () => {
  test('enforces 450 overheal cap, 200 Hz decay invariance, 300 floor, wave-clear preservation, and lethal death latch', () => {
    let state = createInitialCombatEconomyState();

    const overhealResult = applyPlayerHeal(state, 500, TF2.MAX_OVERHEAL_HP);
    expect(overhealResult.state.hp).toBe(450);
    expect(overhealResult.healed).toBe(150);

    const cappedAgain = applyPlayerHeal(overhealResult.state, 50, TF2.MAX_OVERHEAL_HP);
    expect(cappedAgain.state.hp).toBe(450);
    expect(cappedAgain.healed).toBe(0);

    let stepped200Hz = overhealResult.state;
    for (let i = 0; i < 200; i++) {
      stepped200Hz = stepCombatEconomyTick(stepped200Hz, FIXED_DT, false, 0);
    }
    const stepped1Sec = stepCombatEconomyTick(overhealResult.state, 1.0, false, 0);
    expect(Math.abs(stepped200Hz.hp - stepped1Sec.hp)).toBeLessThan(1e-9);
    expect(stepped200Hz.hp).toBeCloseTo(440, 9);

    const decayedToFloor = stepCombatEconomyTick(overhealResult.state, 20, false, 0);
    expect(decayedToFloor.hp).toBe(TF2.MAX_HP);

    const waveOverheal = recordWaveClearCheckpoint(stepped1Sec, 1);
    expect(waveOverheal.healed).toBe(0);
    expect(waveOverheal.state.hp).toBe(440);
    expect(waveOverheal.checkpoint).toEqual({
      wave: 1,
      elapsedSec: 1,
      kills: 0,
      damage: 0,
      shotsFired: 0,
      shotsHit: 0,
    });

    const damaged = applyPlayerDamageTaken(createInitialCombatEconomyState(), 140);
    expect(damaged.damageApplied).toBe(140);
    expect(damaged.died).toBe(false);
    expect(damaged.state.alive).toBe(true);
    expect(damaged.state.hp).toBe(160);
    expect(damaged.state.cameraTrauma).toBeCloseTo(Math.min(0.62, 0.16 + 140 / 90), 12);

    const waveRestore = recordWaveClearCheckpoint(damaged.state, 1);
    expect(waveRestore.healed).toBe(140);
    expect(waveRestore.state.hp).toBe(TF2.MAX_HP);

    const hitOnInjured = applyPlayerBulletOutcome(damaged.state, { hit: true, damage: 10 });
    expect(hitOnInjured.healed).toBe(TF2.HEAL_ON_HIT_PER_BULLET);
    expect(hitOnInjured.state.hp).toBeCloseTo(161.25, 12);

    const killOnInjured = applyPlayerBulletOutcome(damaged.state, {
      hit: true,
      damage: 10,
      killed: true,
      enemyClass: 'scout',
    });
    expect(killOnInjured.healed).toBeCloseTo(TF2.HEAL_ON_HIT_PER_BULLET + TF2.HEAL_ON_KILL, 12);
    expect(killOnInjured.state.hp).toBeCloseTo(185.25, 12);

    const lethal = applyPlayerDamageTaken(damaged.state, 500);
    expect(lethal.damageApplied).toBe(160);
    expect(lethal.died).toBe(true);
    expect(lethal.state.alive).toBe(false);
    expect(lethal.state.hp).toBe(0);

    const damageAfterDeath = applyPlayerDamageTaken(lethal.state, 50);
    expect(damageAfterDeath.damageApplied).toBe(0);
    expect(damageAfterDeath.died).toBe(false);
    expect(damageAfterDeath.traumaAdded).toBe(0);
    expect(damageAfterDeath.state.alive).toBe(false);
    expect(damageAfterDeath.state.hp).toBe(0);

    const healAfterDeath = applyPlayerHeal(lethal.state, 150, TF2.MAX_OVERHEAL_HP);
    expect(healAfterDeath.healed).toBe(0);
    expect(healAfterDeath.state.hp).toBe(0);
    expect(healAfterDeath.state.alive).toBe(false);

    const waveAfterDeath = recordWaveClearCheckpoint(lethal.state, 1);
    expect(waveAfterDeath.healed).toBe(0);
    expect(waveAfterDeath.state.hp).toBe(0);
    expect(waveAfterDeath.state.alive).toBe(false);

    const bulletAfterDeath = applyPlayerBulletOutcome(lethal.state, {
      hit: true,
      damage: 9,
      killed: true,
      enemyClass: 'heavy',
    });
    expect(bulletAfterDeath.damage).toBe(0);
    expect(bulletAfterDeath.healed).toBe(0);
    expect(bulletAfterDeath.scoreAdded).toBe(0);
    expect(bulletAfterDeath.state.shotsFired).toBe(0);
  });

  test('applies landing trauma, firing trauma floor, and linear trauma decay accurately', () => {
    const initial = createInitialCombatEconomyState();

    const landed = stepCombatEconomyTick(initial, 0, false, 600);
    expect(landed.cameraTrauma).toBeCloseTo(Math.min(0.24, 600 / 1200), 12);

    const hardLanded = stepCombatEconomyTick(initial, 0, false, 2000);
    expect(hardLanded.cameraTrauma).toBeCloseTo(0.24, 12);

    const firingFloor = stepCombatEconomyTick(initial, 0, true, 0);
    expect(firingFloor.cameraTrauma).toBeCloseTo(0.14, 12);

    const firingDecayed = stepCombatEconomyTick(initial, 0.05, true, 0);
    expect(firingDecayed.cameraTrauma).toBeCloseTo(Math.max(0, 0.14 - TRAUMA_DECAY_PER_SEC * 0.05), 12);

    const fullyDecayed = stepCombatEconomyTick(hardLanded, 1, false, 0);
    expect(fullyDecayed.cameraTrauma).toBe(0);
  });
});

describe('combatEconomySim snapshot validation and defensive isolation', () => {
  test('isolates caller mutations on snapshot arrays and records', () => {
    let state = createInitialCombatEconomyState();
    state = stepCombatEconomyTick(state, 0.25, true, 120);
    state = applyPlayerBulletOutcome(state, {
      hit: true,
      damage: 11.5,
      killed: true,
      enemyClass: 'soldier',
    }).state;
    state = recordWaveClearCheckpoint(state, 1).state;

    const snapshot = captureCombatEconomySnapshot(state);
    const restored = restoreCombatEconomySnapshot(snapshot);
    expect(restored).toEqual(state);

    snapshot.recentDamageSamples[0].amount = 9999;
    snapshot.recentDamageSamples.push({ time: 0.25, amount: 500 });
    snapshot.waveCheckpoints[0].kills = 999;
    snapshot.waveCheckpoints.push({
      wave: 2,
      elapsedSec: 0.3,
      kills: 2,
      damage: 20,
      shotsFired: 2,
      shotsHit: 2,
    });

    expect(state.recentDamageSamples).toEqual([{ time: 0.25, amount: 11.5 }]);
    expect(state.waveCheckpoints).toHaveLength(1);
    expect(state.waveCheckpoints[0].kills).toBe(1);
    expect(restored.recentDamageSamples).toEqual([{ time: 0.25, amount: 11.5 }]);
    expect(restored.waveCheckpoints).toHaveLength(1);
    expect(restored.waveCheckpoints[0].kills).toBe(1);
  });

  test('rejects corrupt, non-finite, or invariant-violating snapshots and inputs with RangeError', () => {
    const valid = captureCombatEconomySnapshot(createInitialCombatEconomyState());

    const invalidSnapshots: CombatEconomySnapshot[] = [
      { ...valid, hp: Number.NaN },
      { ...valid, hp: -1 },
      { ...valid, hp: TF2.MAX_OVERHEAL_HP + 1 },
      { ...valid, hp: 0, alive: true },
      { ...valid, hp: 100, alive: false },
      { ...valid, cameraTrauma: Number.POSITIVE_INFINITY },
      { ...valid, cameraTrauma: -0.01 },
      { ...valid, cameraTrauma: 1.01 },
      { ...valid, runDurationSec: -0.1 },
      { ...valid, kills: -1 },
      { ...valid, killstreak: -1 },
      { ...valid, kills: 2, killstreak: 2, bestStreak: 1 },
      { ...valid, kills: 1, killstreak: 2, bestStreak: 2 },
      { ...valid, score: -10 },
      { ...valid, totalDamage: Number.NaN },
      { ...valid, shotsFired: 5, shotsHit: 6 },
      { ...valid, runDurationSec: 1, recentDamageSamples: [{ time: 2, amount: 10 }] },
      { ...valid, runDurationSec: 2, recentDamageSamples: [{ time: 1.5, amount: 10 }, { time: 1.0, amount: 10 }] },
      { ...valid, runDurationSec: 1, recentDamageSamples: [{ time: 0.5, amount: -1 }] },
      {
        ...valid,
        runDurationSec: 1,
        waveCheckpoints: [{ wave: 0, elapsedSec: 1, kills: 0, damage: 0, shotsFired: 0, shotsHit: 0 }],
      },
      {
        ...valid,
        runDurationSec: 1,
        shotsFired: 2,
        shotsHit: 2,
        waveCheckpoints: [{ wave: 1, elapsedSec: 1, kills: 0, damage: 0, shotsFired: 1, shotsHit: 2 }],
      },
      {
        ...valid,
        runDurationSec: 2,
        waveCheckpoints: [
          { wave: 2, elapsedSec: 1, kills: 0, damage: 0, shotsFired: 0, shotsHit: 0 },
          { wave: 2, elapsedSec: 2, kills: 0, damage: 0, shotsFired: 0, shotsHit: 0 },
        ],
      },
    ];

    for (const corrupt of invalidSnapshots) {
      expect(() => restoreCombatEconomySnapshot(corrupt)).toThrow(RangeError);
    }

    expect(() =>
      restoreCombatEconomySnapshot({
        ...valid,
        recentDamageSamples: null as unknown as CombatEconomySnapshot['recentDamageSamples'],
      })
    ).toThrow(RangeError);
    expect(() =>
      restoreCombatEconomySnapshot({
        ...valid,
        waveCheckpoints: null as unknown as CombatEconomySnapshot['waveCheckpoints'],
      })
    ).toThrow(RangeError);
    expect(() =>
      restoreCombatEconomySnapshot({
        ...valid,
        recentDamageSamples: [null as unknown as CombatEconomySnapshot['recentDamageSamples'][number]],
      })
    ).toThrow(RangeError);

    const base = createInitialCombatEconomyState();
    expect(() => applyPlayerHeal(base, -5, TF2.MAX_HP)).toThrow(RangeError);
    expect(() => applyPlayerHeal(base, 5, TF2.MAX_OVERHEAL_HP + 1)).toThrow(RangeError);
    expect(() => applyPlayerDamageTaken(base, Number.NaN)).toThrow(RangeError);
    expect(() => applyPlayerDamageTaken(base, -1)).toThrow(RangeError);
    expect(() => stepCombatEconomyTick(base, -FIXED_DT, false, 0)).toThrow(RangeError);
    expect(() => stepCombatEconomyTick(base, FIXED_DT, false, -10)).toThrow(RangeError);
    expect(() => applyPlayerBulletOutcome(base, { hit: false, killed: true, enemyClass: 'scout' })).toThrow(RangeError);
    expect(() => applyPlayerBulletOutcome(base, { hit: true })).toThrow(RangeError);
    expect(() => applyPlayerBulletOutcome(base, { hit: true, damage: 10, killed: true })).toThrow(RangeError);
    expect(() => recordWaveClearCheckpoint(base, 0)).toThrow(RangeError);
    const afterWave1 = recordWaveClearCheckpoint(base, 1).state;
    expect(() => recordWaveClearCheckpoint(afterWave1, 1)).toThrow(RangeError);
  });
});

type SimAction =
  | { kind: 'tick'; isFiring: boolean; landedSpeed: number }
  | { kind: 'miss' }
  | { kind: 'hit'; distanceHU: number; fireRampFraction: number; killed: boolean; enemyClass: EnemyClassId }
  | { kind: 'heal'; amount: number; useOverhealCap: boolean }
  | { kind: 'damage'; amount: number }
  | { kind: 'waveClear' };

function executeAction(
  state: CombatEconomyState,
  action: SimAction,
  nextWave: { value: number }
): CombatEconomyState {
  switch (action.kind) {
    case 'tick':
      return stepCombatEconomyTick(state, FIXED_DT, action.isFiring, action.landedSpeed);
    case 'miss':
      return applyPlayerBulletOutcome(state, { hit: false }).state;
    case 'hit':
      return applyPlayerBulletOutcome(state, {
        hit: true,
        distanceHU: action.distanceHU,
        fireRampFraction: action.fireRampFraction,
        killed: action.killed,
        enemyClass: action.killed ? action.enemyClass : undefined,
      }).state;
    case 'heal':
      return applyPlayerHeal(
        state,
        action.amount,
        action.useOverhealCap ? TF2.MAX_OVERHEAL_HP : TF2.MAX_HP
      ).state;
    case 'damage':
      return applyPlayerDamageTaken(state, action.amount).state;
    case 'waveClear': {
      const wave = nextWave.value;
      nextWave.value += 1;
      return recordWaveClearCheckpoint(state, wave).state;
    }
  }
}

describe('combatEconomySim 200 Hz snapshot/restore parity', () => {
  test('continuous 200 Hz sequences match split snapshot-restore runs identically', () => {
    const enemyClassArb = fc.constantFrom<EnemyClassId>(...ENEMY_CLASSES);
    const actionArb: fc.Arbitrary<SimAction> = fc.oneof(
      {
        weight: 6,
        arbitrary: fc.record({
          kind: fc.constant<'tick'>('tick'),
          isFiring: fc.boolean(),
          landedSpeed: fc.oneof(fc.constant(0), fc.double({ min: 0, max: 1500, noNaN: true })),
        }),
      },
      {
        weight: 2,
        arbitrary: fc.constant<SimAction>({ kind: 'miss' }),
      },
      {
        weight: 4,
        arbitrary: fc.record({
          kind: fc.constant<'hit'>('hit'),
          distanceHU: fc.double({ min: 0, max: TF2.MINIGUN_MAX_RANGE, noNaN: true }),
          fireRampFraction: fc.double({ min: 0, max: 1, noNaN: true }),
          killed: fc.boolean(),
          enemyClass: enemyClassArb,
        }),
      },
      {
        weight: 2,
        arbitrary: fc.record({
          kind: fc.constant<'heal'>('heal'),
          amount: fc.double({ min: 0, max: 200, noNaN: true }),
          useOverhealCap: fc.boolean(),
        }),
      },
      {
        weight: 2,
        arbitrary: fc.record({
          kind: fc.constant<'damage'>('damage'),
          amount: fc.double({ min: 0, max: 80, noNaN: true }),
        }),
      },
      {
        weight: 1,
        arbitrary: fc.constant<SimAction>({ kind: 'waveClear' }),
      }
    );

    fc.assert(
      fc.property(
        fc.array(actionArb, { minLength: 10, maxLength: 140 }),
        fc.double({ min: 0, max: 1, noNaN: true }),
        (actions, splitRatio) => {
          const splitIndex = Math.floor(splitRatio * actions.length);

          let continuous = createInitialCombatEconomyState();
          const continuousWave = { value: 1 };
          for (let i = 0; i < actions.length; i++) {
            continuous = executeAction(continuous, actions[i], continuousWave);
          }

          let splitState = createInitialCombatEconomyState();
          const splitWave = { value: 1 };
          for (let i = 0; i < splitIndex; i++) {
            splitState = executeAction(splitState, actions[i], splitWave);
          }

          const serialized = JSON.stringify(captureCombatEconomySnapshot(splitState));
          splitState = restoreCombatEconomySnapshot(JSON.parse(serialized) as CombatEconomySnapshot);

          for (let i = splitIndex; i < actions.length; i++) {
            splitState = executeAction(splitState, actions[i], splitWave);
          }

          expect(splitState).toEqual(continuous);
          expect(computeRollingDps(splitState)).toBe(computeRollingDps(continuous));
          expect(computeAccuracyPct(splitState)).toBe(computeAccuracyPct(continuous));
          expect(splitState.hp).toBeGreaterThanOrEqual(0);
          expect(splitState.hp).toBeLessThanOrEqual(TF2.MAX_OVERHEAL_HP);
          expect(splitState.alive).toBe(splitState.hp > 0);
          expect(splitState.shotsHit).toBeLessThanOrEqual(splitState.shotsFired);
          expect(splitState.bestStreak).toBeGreaterThanOrEqual(splitState.killstreak);
        }
      ),
      { numRuns: 150, seed: 20261226 }
    );
  });
});
