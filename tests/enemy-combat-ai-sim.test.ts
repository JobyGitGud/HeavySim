import * as fc from 'fast-check';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { TF2 } from '../src/constants/tf2';
import {
  CLASS_PRIMARY_CLIP,
  ROCKET_BOMB_INTERVAL_SEC,
  SOLDIER_ROCKET_INTERVAL_SEC,
  captureEnemyCombatSnapshot,
  computeBallisticLaunchVelocity,
  restoreEnemyCombatSnapshot,
  stepEnemyReloadTimers,
  stepHeavyCombatSim,
  stepStandardEnemyCombatSim,
  type CombatAerialMode,
  type EnemyCombatInput,
  type EnemyCombatSnapshot,
  type EnemyCombatState,
  type EnemyCombatStepResult,
  type Vec3,
} from '../src/enemies/enemyCombatAiSim';
import type { EnemyClassId } from '../src/types';

const ALL_CLASSES: readonly EnemyClassId[] = [
  'scout',
  'soldier',
  'pyro',
  'demoman',
  'heavy',
  'medic',
];

const FC_OPTIONS = { numRuns: 100, seed: 20261226 };

interface SeededMulberry32 {
  next(): number;
  getState(): number;
}

function createMulberry32(initialSeed: number): SeededMulberry32 {
  let state = initialSeed >>> 0;
  return {
    next(): number {
      state = (state + 0x6d2b79f5) >>> 0;
      let t = Math.imul(state ^ (state >>> 15), 1 | state);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    },
    getState(): number {
      return state;
    },
  };
}

function createSequenceRng(values: readonly number[], fallback = 0.5): () => number {
  let idx = 0;
  return () => {
    if (idx < values.length) {
      return values[idx++];
    }
    return fallback;
  };
}

function makeState(
  classId: EnemyClassId,
  overrides: Partial<EnemyCombatState> = {}
): EnemyCombatState {
  return {
    classId,
    activeSlot: 'primary',
    primaryClip: CLASS_PRIMARY_CLIP[classId],
    reloadTimer: 0,
    weaponKick: 0,
    meleeSwingTimer: 0,
    meleeCooldown: 5,
    attackCooldown: 0,
    bombShotsLeft: 0,
    bombShotCooldown: 0,
    heavyPhase: 'idle',
    heavyPhaseTimer: 0,
    heavyShotTimer: 0,
    ...overrides,
  };
}

function makeInput(overrides: Partial<EnemyCombatInput> = {}): EnemyCombatInput {
  const horizDist = overrides.horizDist ?? 300;
  const enemyPos: Vec3 = overrides.enemyPos ?? { x: 0, y: 0, z: 0 };
  const muzzlePos: Vec3 = overrides.muzzlePos ?? {
    x: enemyPos.x,
    y: enemyPos.y + 52,
    z: enemyPos.z + 24,
  };
  const playerFeetPos: Vec3 = overrides.playerFeetPos ?? {
    x: enemyPos.x,
    y: enemyPos.y,
    z: enemyPos.z + horizDist,
  };
  const targetPos: Vec3 = overrides.targetPos ?? {
    x: playerFeetPos.x,
    y: playerFeetPos.y + 44,
    z: playerFeetPos.z,
  };
  const playerEyePos: Vec3 = overrides.playerEyePos ?? {
    x: playerFeetPos.x,
    y: playerFeetPos.y + 68,
    z: playerFeetPos.z,
  };

  return {
    dt: 0.005,
    muzzlePos,
    targetPos,
    playerFeetPos,
    enemyPos,
    playerEyePos,
    horizDist,
    hasLos: true,
    attackerName: 'BLU Bot',
    grounded: true,
    aerialMode: 'none',
    ...overrides,
  };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('computeBallisticLaunchVelocity', () => {
  test('hits target within 1e-5 HU under unclamped parabolic flight', () => {
    const coord = fc.double({ min: -500, max: 500, noNaN: true, noDefaultInfinity: true });
    const height = fc.double({ min: -80, max: 120, noNaN: true, noDefaultInfinity: true });
    const gravity = fc.double({ min: 0, max: 900, noNaN: true, noDefaultInfinity: true });

    fc.assert(
      fc.property(
        coord,
        height,
        coord,
        coord,
        height,
        coord,
        gravity,
        (mx, my, mz, tx, ty, tz, g) => {
          const muzzle: Vec3 = { x: mx, y: my, z: mz };
          const target: Vec3 = { x: tx, y: ty, z: tz };
          const maxSpeed = 3000;
          const minFlightSec = 0.15;
          const maxFlightSec = 1.25;

          const vel = computeBallisticLaunchVelocity(
            muzzle,
            target,
            maxSpeed,
            g,
            minFlightSec,
            maxFlightSec
          );
          const speed = Math.hypot(vel.x, vel.y, vel.z);
          fc.pre(speed < maxSpeed - 1e-6);

          const horizDist = Math.hypot(tx - mx, tz - mz);
          const t = Math.max(minFlightSec, Math.min(maxFlightSec, horizDist / maxSpeed));
          const hitX = muzzle.x + vel.x * t;
          const hitY = muzzle.y + vel.y * t - 0.5 * g * t * t;
          const hitZ = muzzle.z + vel.z * t;

          expect(Math.abs(hitX - target.x)).toBeLessThan(1e-5);
          expect(Math.abs(hitY - target.y)).toBeLessThan(1e-5);
          expect(Math.abs(hitZ - target.z)).toBeLessThan(1e-5);
        }
      ),
      FC_OPTIONS
    );
  });

  test('clamps output speed to maxSpeed when target is far', () => {
    const muzzle: Vec3 = { x: 0, y: 50, z: 0 };
    const target: Vec3 = { x: 0, y: 200, z: 2400 };
    const maxSpeed = 1100;
    const vel = computeBallisticLaunchVelocity(muzzle, target, maxSpeed, TF2.GRAVITY * 0.82, 0.15, 1.15);

    expect(Math.hypot(vel.x, vel.y, vel.z)).toBeCloseTo(maxSpeed, 9);
    expect(vel.z).toBeGreaterThan(0);
    expect(vel.y).toBeGreaterThan(0);
  });

  test('throws RangeError on invalid arguments', () => {
    const origin: Vec3 = { x: 0, y: 0, z: 0 };
    const target: Vec3 = { x: 100, y: 0, z: 0 };

    expect(() => computeBallisticLaunchVelocity(origin, target, 0, 800, 0.15, 1.0)).toThrow(RangeError);
    expect(() => computeBallisticLaunchVelocity(origin, target, -100, 800, 0.15, 1.0)).toThrow(RangeError);
    expect(() => computeBallisticLaunchVelocity(origin, target, Number.NaN, 800, 0.15, 1.0)).toThrow(RangeError);
    expect(() => computeBallisticLaunchVelocity(origin, target, Number.POSITIVE_INFINITY, 800, 0.15, 1.0)).toThrow(RangeError);
    expect(() => computeBallisticLaunchVelocity(origin, target, 1100, Number.NaN, 0.15, 1.0)).toThrow(RangeError);
    expect(() => computeBallisticLaunchVelocity(origin, target, 1100, 800, 0, 1.0)).toThrow(RangeError);
    expect(() => computeBallisticLaunchVelocity(origin, target, 1100, 800, -0.1, 1.0)).toThrow(RangeError);
    expect(() => computeBallisticLaunchVelocity(origin, target, 1100, 800, Number.NaN, 1.0)).toThrow(RangeError);
    expect(() => computeBallisticLaunchVelocity(origin, target, 1100, 800, 1.2, 1.0)).toThrow(RangeError);
    expect(() => computeBallisticLaunchVelocity({ x: Number.NaN, y: 0, z: 0 }, target, 1100, 800, 0.15, 1.0)).toThrow(RangeError);
    expect(() => computeBallisticLaunchVelocity(origin, { x: 0, y: Number.POSITIVE_INFINITY, z: 0 }, 1100, 800, 0.15, 1.0)).toThrow(RangeError);
  });
});

describe('stepEnemyReloadTimers and snapshot validation', () => {
  test('advances melee timers, weapon kick, and refills primary clip per class', () => {
    for (const classId of ALL_CLASSES) {
      const initial = makeState(classId, {
        primaryClip: 0,
        reloadTimer: 0.2,
        meleeCooldown: 0.5,
        meleeSwingTimer: 0.15,
        weaponKick: 1.0,
      });

      const mid = stepEnemyReloadTimers(initial, 0.1);
      expect(initial.primaryClip).toBe(0);
      expect(mid.primaryClip).toBe(0);
      expect(mid.reloadTimer).toBeCloseTo(0.1, 10);
      expect(mid.meleeCooldown).toBeCloseTo(0.4, 10);
      expect(mid.meleeSwingTimer).toBeCloseTo(0.05, 10);
      expect(mid.weaponKick).toBeCloseTo(0.35, 10);

      const done = stepEnemyReloadTimers(mid, 0.1);
      expect(done.reloadTimer).toBe(0);
      expect(done.primaryClip).toBe(CLASS_PRIMARY_CLIP[classId]);
      expect(done.meleeCooldown).toBeCloseTo(0.3, 10);
      expect(done.meleeSwingTimer).toBe(0);
      expect(done.weaponKick).toBe(0);
    }

    expect(CLASS_PRIMARY_CLIP).toEqual({
      scout: 6,
      soldier: 4,
      pyro: 20,
      demoman: 4,
      heavy: 40,
      medic: 16,
    });
    expect(ROCKET_BOMB_INTERVAL_SEC).toBe(0.8);
    expect(SOLDIER_ROCKET_INTERVAL_SEC).toBe(0.8);
  });

  test('captureEnemyCombatSnapshot and restoreEnemyCombatSnapshot enforce strict validation', () => {
    const valid = makeState('soldier', {
      activeSlot: 'secondary',
      primaryClip: 2,
      reloadTimer: 1.4,
      weaponKick: 0.3,
      meleeSwingTimer: 0.1,
      meleeCooldown: 2.2,
      attackCooldown: -0.05,
      bombShotsLeft: 1,
      bombShotCooldown: -0.02,
      heavyPhase: 'idle',
      heavyPhaseTimer: -0.1,
      heavyShotTimer: 0.04,
    });

    const snap = captureEnemyCombatSnapshot(valid);
    expect(snap.version).toBe(1);
    expect(restoreEnemyCombatSnapshot(snap)).toEqual(valid);

    expect(() => restoreEnemyCombatSnapshot({ ...snap, version: 2 } as unknown as EnemyCombatSnapshot)).toThrow(RangeError);
    expect(() => restoreEnemyCombatSnapshot({ ...snap, classId: 'spy' } as unknown as EnemyCombatSnapshot)).toThrow(RangeError);
    expect(() => restoreEnemyCombatSnapshot({ ...snap, activeSlot: 'pda' } as unknown as EnemyCombatSnapshot)).toThrow(RangeError);
    expect(() => restoreEnemyCombatSnapshot({ ...snap, heavyPhase: 'revving' } as unknown as EnemyCombatSnapshot)).toThrow(RangeError);
    expect(() => restoreEnemyCombatSnapshot({ ...snap, primaryClip: -1 })).toThrow(RangeError);
    expect(() => restoreEnemyCombatSnapshot({ ...snap, primaryClip: 5 })).toThrow(RangeError);
    expect(() => restoreEnemyCombatSnapshot({ ...snap, primaryClip: 1.5 })).toThrow(RangeError);
    expect(() => restoreEnemyCombatSnapshot({ ...snap, reloadTimer: -0.01 })).toThrow(RangeError);
    expect(() => restoreEnemyCombatSnapshot({ ...snap, weaponKick: Number.NaN })).toThrow(RangeError);
    expect(() => restoreEnemyCombatSnapshot({ ...snap, meleeSwingTimer: -1 })).toThrow(RangeError);
    expect(() => restoreEnemyCombatSnapshot({ ...snap, meleeCooldown: Number.POSITIVE_INFINITY })).toThrow(RangeError);
    expect(() => restoreEnemyCombatSnapshot({ ...snap, attackCooldown: Number.NaN })).toThrow(RangeError);
    expect(() => restoreEnemyCombatSnapshot({ ...snap, bombShotsLeft: -1 })).toThrow(RangeError);
    expect(() => restoreEnemyCombatSnapshot({ ...snap, bombShotsLeft: 0.5 })).toThrow(RangeError);
    expect(() => restoreEnemyCombatSnapshot({ ...snap, heavyShotTimer: -0.01 })).toThrow(RangeError);
    expect(() => captureEnemyCombatSnapshot({ ...valid, reloadTimer: -1 })).toThrow(RangeError);
  });
});

describe('stepHeavyCombatSim', () => {
  test('transitions idle -> spinup -> firing -> extended firing -> idle with exact timers', () => {
    const mathRandomSpy = vi.spyOn(Math, 'random').mockImplementation(() => {
      throw new Error('Math.random must not be called');
    });

    const state = makeState('heavy', { heavyPhase: 'idle', heavyPhaseTimer: 0.01 });
    const startSpin = stepHeavyCombatSim(state, makeInput({ dt: 0.02, horizDist: 500, hasLos: true }), createSequenceRng([]));
    expect(startSpin.state.heavyPhase).toBe('spinup');
    expect(startSpin.state.heavyPhaseTimer).toBeCloseTo(0.72, 10);
    expect(startSpin.projectiles).toHaveLength(0);

    const midSpin = stepHeavyCombatSim(startSpin.state, makeInput({ dt: 0.5, horizDist: 500, hasLos: true }), createSequenceRng([]));
    expect(midSpin.state.heavyPhase).toBe('spinup');
    expect(midSpin.state.heavyPhaseTimer).toBeCloseTo(0.22, 10);
    expect(midSpin.projectiles).toHaveLength(0);

    const enterFiring = stepHeavyCombatSim(midSpin.state, makeInput({ dt: 0.25, horizDist: 500, hasLos: true }), createSequenceRng([0.5]));
    expect(enterFiring.state.heavyPhase).toBe('firing');
    expect(enterFiring.state.heavyPhaseTimer).toBeCloseTo(3.2, 10);
    expect(enterFiring.state.heavyShotTimer).toBeCloseTo(0.04, 10);
    expect(enterFiring.projectiles).toHaveLength(0);

    const firstShot = stepHeavyCombatSim(
      enterFiring.state,
      makeInput({ dt: 0.04, horizDist: 500, hasLos: true }),
      createSequenceRng([0.5, 0.5, 0.5])
    );
    expect(firstShot.state.heavyShotTimer).toBeCloseTo(0.11, 10);
    expect(firstShot.projectiles).toHaveLength(1);
    expect(firstShot.projectiles[0].kind).toBe('bullet');
    expect(firstShot.projectiles[0].directDamage).toBe(7);
    expect(Math.hypot(firstShot.projectiles[0].vel.x, firstShot.projectiles[0].vel.y, firstShot.projectiles[0].vel.z)).toBeCloseTo(2100, 6);
    expect(firstShot.fireEvent?.slot).toBe('primary');

    const extendFiring = stepHeavyCombatSim(
      makeState('heavy', { heavyPhase: 'firing', heavyPhaseTimer: 0.01, heavyShotTimer: 0.09 }),
      makeInput({ dt: 0.02, horizDist: 919, hasLos: true }),
      createSequenceRng([0.5])
    );
    expect(extendFiring.state.heavyPhase).toBe('firing');
    expect(extendFiring.state.heavyPhaseTimer).toBeCloseTo(1.9, 10);

    const returnIdle = stepHeavyCombatSim(
      makeState('heavy', { heavyPhase: 'firing', heavyPhaseTimer: 0.01, heavyShotTimer: 0.09 }),
      makeInput({ dt: 0.02, horizDist: 920, hasLos: true }),
      createSequenceRng([0.5])
    );
    expect(returnIdle.state.heavyPhase).toBe('idle');
    expect(returnIdle.state.heavyPhaseTimer).toBeCloseTo(0.7, 10);

    expect(mathRandomSpy).not.toHaveBeenCalled();
  });

  test('enforces all 3 damage distance bands and LOS truncation with zero blocked shots', () => {
    const cases: Array<[number, number]> = [
      [120, 9],
      [339.9, 9],
      [340, 7],
      [649.9, 7],
      [650, 5],
      [1000, 5],
    ];

    for (const [horizDist, expectedDamage] of cases) {
      const res = stepHeavyCombatSim(
        makeState('heavy', { heavyPhase: 'firing', heavyPhaseTimer: 2.0, heavyShotTimer: 0.01 }),
        makeInput({ dt: 0.02, horizDist, hasLos: true }),
        createSequenceRng([0.25, 0.75, 0.5])
      );
      expect(res.projectiles).toHaveLength(1);
      expect(res.projectiles[0].directDamage).toBe(expectedDamage);
    }

    const idleNoLos = stepHeavyCombatSim(
      makeState('heavy', { heavyPhase: 'idle', heavyPhaseTimer: 0.005 }),
      makeInput({ dt: 0.01, horizDist: 400, hasLos: false }),
      createSequenceRng([])
    );
    expect(idleNoLos.state.heavyPhase).toBe('idle');
    expect(idleNoLos.state.heavyPhaseTimer).toBeCloseTo(0.22, 10);
    expect(idleNoLos.projectiles).toHaveLength(0);

    const firingNoLos = stepHeavyCombatSim(
      makeState('heavy', { heavyPhase: 'firing', heavyPhaseTimer: 2.4, heavyShotTimer: 0.01 }),
      makeInput({ dt: 0.02, horizDist: 400, hasLos: false }),
      createSequenceRng([])
    );
    expect(firingNoLos.projectiles).toHaveLength(0);
    expect(firingNoLos.fireEvent).toBeNull();
    expect(firingNoLos.state.heavyPhaseTimer).toBeCloseTo(0.35, 10);

    const alreadyShortNoLos = stepHeavyCombatSim(
      makeState('heavy', { heavyPhase: 'firing', heavyPhaseTimer: 0.2, heavyShotTimer: 0.01 }),
      makeInput({ dt: 0.02, horizDist: 400, hasLos: false }),
      createSequenceRng([])
    );
    expect(alreadyShortNoLos.projectiles).toHaveLength(0);
    expect(alreadyShortNoLos.state.heavyPhaseTimer).toBeCloseTo(0.18, 10);

    expect(() =>
      stepHeavyCombatSim(makeState('scout'), makeInput(), createSequenceRng([]))
    ).toThrow(RangeError);
  });
});

describe('stepStandardEnemyCombatSim class weapons and rare melee', () => {
  test('Scout chooses scattergun at close range and pistol past 420 HU or empty clip', () => {
    const scatter = stepStandardEnemyCombatSim(
      makeState('scout', { primaryClip: 1 }),
      makeInput({ horizDist: 200 }),
      createSequenceRng([0.5, 0.5, 0.5, 0.5, 0.5, 0.5, 0.5])
    );
    expect(scatter.state.activeSlot).toBe('primary');
    expect(scatter.state.primaryClip).toBe(0);
    expect(scatter.state.reloadTimer).toBeCloseTo(2.0, 10);
    expect(scatter.state.attackCooldown).toBeCloseTo(1.07, 10);
    expect(scatter.projectiles).toHaveLength(2);
    expect(scatter.projectiles.every((p) => p.kind === 'pellet' && p.directDamage === 9)).toBe(true);

    const midScatter = stepStandardEnemyCombatSim(
      makeState('scout', { primaryClip: 3 }),
      makeInput({ horizDist: 350 }),
      createSequenceRng([0.5, 0.5, 0.5, 0.5, 0.5, 0.5, 0.0])
    );
    expect(midScatter.projectiles.every((p) => p.directDamage === 6)).toBe(true);

    const pistolByRange = stepStandardEnemyCombatSim(
      makeState('scout', { primaryClip: 6 }),
      makeInput({ horizDist: 500 }),
      createSequenceRng([0.5, 0.5, 0.5, 0.5])
    );
    expect(pistolByRange.state.activeSlot).toBe('secondary');
    expect(pistolByRange.state.primaryClip).toBe(6);
    expect(pistolByRange.projectiles).toHaveLength(1);
    expect(pistolByRange.projectiles[0].kind).toBe('pistol');
    expect(pistolByRange.projectiles[0].directDamage).toBe(8);
    expect(pistolByRange.state.attackCooldown).toBeCloseTo(0.28, 10);

    const pistolByEmptyClip = stepStandardEnemyCombatSim(
      makeState('scout', { primaryClip: 0, reloadTimer: 0 }),
      makeInput({ horizDist: 250 }),
      createSequenceRng([0.5, 0.5, 0.5, 0.5])
    );
    expect(pistolByEmptyClip.state.activeSlot).toBe('secondary');
    expect(pistolByEmptyClip.state.reloadTimer).toBeCloseTo(1.8, 10);
    expect(pistolByEmptyClip.projectiles[0].kind).toBe('pistol');
    expect(pistolByEmptyClip.projectiles[0].directDamage).toBe(12);

    const outOfRange = stepStandardEnemyCombatSim(
      makeState('scout', { primaryClip: 6 }),
      makeInput({ horizDist: 950 }),
      createSequenceRng([])
    );
    expect(outOfRange.projectiles).toHaveLength(0);
    expect(outOfRange.state.attackCooldown).toBeCloseTo(0.25, 10);
  });

  test('Soldier handles standard rocket, stock shotgun fallback, and aerial rj_bomb', () => {
    const rocket = stepStandardEnemyCombatSim(
      makeState('soldier', { primaryClip: 1 }),
      makeInput({ horizDist: 450 }),
      createSequenceRng([0.5, 0.5, 0.5, 0.5])
    );
    expect(rocket.state.activeSlot).toBe('primary');
    expect(rocket.state.primaryClip).toBe(0);
    expect(rocket.state.reloadTimer).toBeCloseTo(2.6, 10);
    expect(rocket.state.attackCooldown).toBeCloseTo(1.75, 10);
    expect(rocket.projectiles).toHaveLength(1);
    expect(rocket.projectiles[0]).toMatchObject({
      kind: 'rocket',
      splashRadius: 146,
      directDamage: 40,
      splashDamage: 36,
      bouncesLeft: 0,
    });

    const closeShotgun = stepStandardEnemyCombatSim(
      makeState('soldier', { primaryClip: 4 }),
      makeInput({ horizDist: 180 }),
      createSequenceRng([0.2, 0.5, 0.5, 0.5, 0.5, 0.5, 0.5, 0.5])
    );
    expect(closeShotgun.state.activeSlot).toBe('secondary');
    expect(closeShotgun.state.primaryClip).toBe(4);
    expect(closeShotgun.projectiles).toHaveLength(2);
    expect(closeShotgun.projectiles.every((p) => p.kind === 'pellet' && p.directDamage === 8)).toBe(true);
    expect(closeShotgun.state.attackCooldown).toBeCloseTo(0.93, 10);

    const emptyShotgun = stepStandardEnemyCombatSim(
      makeState('soldier', { primaryClip: 0, reloadTimer: 0 }),
      makeInput({ horizDist: 600 }),
      createSequenceRng([0.5, 0.5, 0.5, 0.5, 0.5, 0.5, 0.5])
    );
    expect(emptyShotgun.state.reloadTimer).toBeCloseTo(2.4, 10);
    expect(emptyShotgun.projectiles.every((p) => p.directDamage === 3)).toBe(true);

    const aerialBomb = stepStandardEnemyCombatSim(
      makeState('soldier', { primaryClip: 1, bombShotsLeft: 2, bombShotCooldown: 0.005 }),
      makeInput({ dt: 0.01, horizDist: 420, grounded: false, aerialMode: 'rj_bomb' }),
      createSequenceRng([0.5, 0.5, 0.5])
    );
    expect(aerialBomb.state.primaryClip).toBe(0);
    expect(aerialBomb.state.bombShotsLeft).toBe(1);
    expect(aerialBomb.state.bombShotCooldown).toBe(ROCKET_BOMB_INTERVAL_SEC);
    expect(aerialBomb.state.attackCooldown).toBe(SOLDIER_ROCKET_INTERVAL_SEC);
    expect(aerialBomb.state.reloadTimer).toBeCloseTo(2.6, 10);
    expect(aerialBomb.projectiles).toHaveLength(1);
    expect(aerialBomb.projectiles[0]).toMatchObject({
      kind: 'rocket',
      directDamage: 44,
      splashDamage: 38,
      splashRadius: 146,
    });
  });

  test('Pyro switches between flame (<= 270 HU), stock shotgun (<= 880 HU), and idle cooldown', () => {
    const flame = stepStandardEnemyCombatSim(
      makeState('pyro'),
      makeInput({ horizDist: 270 }),
      createSequenceRng([0.5, 0.5, 0.5])
    );
    expect(flame.state.activeSlot).toBe('primary');
    expect(flame.state.attackCooldown).toBeCloseTo(0.22, 10);
    expect(flame.projectiles).toHaveLength(1);
    expect(flame.projectiles[0]).toMatchObject({
      kind: 'flame',
      gravity: -35,
      directDamage: 7,
    });
    expect(Math.hypot(flame.projectiles[0].vel.x, flame.projectiles[0].vel.y, flame.projectiles[0].vel.z)).toBeCloseTo(620, 6);

    const shotgun = stepStandardEnemyCombatSim(
      makeState('pyro'),
      makeInput({ horizDist: 400 }),
      createSequenceRng([0.5, 0.5, 0.5, 0.5, 0.5, 0.5, 0.5])
    );
    expect(shotgun.state.activeSlot).toBe('secondary');
    expect(shotgun.state.attackCooldown).toBeCloseTo(1.005, 10);
    expect(shotgun.projectiles).toHaveLength(2);
    expect(shotgun.projectiles.every((p) => p.kind === 'pellet' && p.directDamage === 5)).toBe(true);

    const tooFar = stepStandardEnemyCombatSim(
      makeState('pyro'),
      makeInput({ horizDist: 881 }),
      createSequenceRng([])
    );
    expect(tooFar.projectiles).toHaveLength(0);
    expect(tooFar.state.attackCooldown).toBeCloseTo(0.3, 10);
  });

  test('Demoman fires pipe, sticky, and aerial sticky_jump volley with ballistic lead', () => {
    const pipe = stepStandardEnemyCombatSim(
      makeState('demoman', { primaryClip: 1 }),
      makeInput({ horizDist: 300 }),
      createSequenceRng([0.5, 0.5, 0.5])
    );
    expect(pipe.state.activeSlot).toBe('primary');
    expect(pipe.state.primaryClip).toBe(0);
    expect(pipe.state.reloadTimer).toBeCloseTo(2.4, 10);
    expect(pipe.state.attackCooldown).toBeCloseTo(1.675, 10);
    expect(pipe.projectiles).toHaveLength(1);
    expect(pipe.projectiles[0]).toMatchObject({
      kind: 'pipe',
      gravity: TF2.GRAVITY * 0.82,
      splashRadius: 135,
      directDamage: 38,
      splashDamage: 34,
      bouncesLeft: 1,
    });

    const sticky = stepStandardEnemyCombatSim(
      makeState('demoman', { primaryClip: 4 }),
      makeInput({ horizDist: 500 }),
      createSequenceRng([0.1, 0.5, 0.5, 0.5])
    );
    expect(sticky.state.activeSlot).toBe('secondary');
    expect(sticky.state.primaryClip).toBe(4);
    expect(sticky.state.attackCooldown).toBeCloseTo(1.375, 10);
    expect(sticky.projectiles).toHaveLength(1);
    expect(sticky.projectiles[0]).toMatchObject({
      kind: 'sticky',
      gravity: TF2.GRAVITY * 0.78,
      splashRadius: 145,
      directDamage: 36,
      splashDamage: 36,
      bouncesLeft: 0,
    });

    const aerialPipe = stepStandardEnemyCombatSim(
      makeState('demoman', { primaryClip: 1, bombShotsLeft: 2, bombShotCooldown: 0.005 }),
      makeInput({ dt: 0.01, horizDist: 450, grounded: false, aerialMode: 'sticky_jump' }),
      createSequenceRng([])
    );
    expect(aerialPipe.state.primaryClip).toBe(0);
    expect(aerialPipe.state.bombShotsLeft).toBe(1);
    expect(aerialPipe.state.bombShotCooldown).toBeCloseTo(0.7, 10);
    expect(aerialPipe.state.attackCooldown).toBeCloseTo(0.9, 10);
    expect(aerialPipe.state.reloadTimer).toBeCloseTo(2.4, 10);
    expect(aerialPipe.projectiles).toHaveLength(1);
    expect(aerialPipe.projectiles[0]).toMatchObject({
      kind: 'pipe',
      directDamage: 40,
      splashDamage: 34,
      bouncesLeft: 1,
    });
  });

  test('Medic fires syringe fallback when within 760 HU and with LOS', () => {
    const shot = stepStandardEnemyCombatSim(
      makeState('medic', { attackCooldown: 0.005 }),
      makeInput({ dt: 0.01, horizDist: 420, hasLos: true }),
      createSequenceRng([0.5, 0.5, 0.5])
    );
    expect(shot.state.activeSlot).toBe('primary');
    expect(shot.state.weaponKick).toBeCloseTo(0.55, 10);
    expect(shot.state.attackCooldown).toBeCloseTo(0.18, 10);
    expect(shot.projectiles).toHaveLength(1);
    expect(shot.projectiles[0]).toMatchObject({
      kind: 'syringe',
      gravity: 260,
      directDamage: 9,
      splashRadius: 0,
    });
    expect(Math.hypot(shot.projectiles[0].vel.x, shot.projectiles[0].vel.y, shot.projectiles[0].vel.z)).toBeCloseTo(990, 6);

    const outOfRange = stepStandardEnemyCombatSim(
      makeState('medic', { attackCooldown: 0 }),
      makeInput({ dt: 0.01, horizDist: 761, hasLos: true }),
      createSequenceRng([])
    );
    expect(outOfRange.projectiles).toHaveLength(0);

    const blocked = stepStandardEnemyCombatSim(
      makeState('medic', { attackCooldown: 0 }),
      makeInput({ dt: 0.01, horizDist: 300, hasLos: false }),
      createSequenceRng([])
    );
    expect(blocked.projectiles).toHaveLength(0);
    expect(blocked.state.attackCooldown).toBeCloseTo(0.25, 10);
  });

  test('enforces rare melee range, cooldown, 7% roll, and class damage bounds', () => {
    const scoutHit = stepStandardEnemyCombatSim(
      makeState('scout', { meleeCooldown: 0 }),
      makeInput({ horizDist: 84 }),
      createSequenceRng([0.5, 0.07, 0.5])
    );
    expect(scoutHit.meleeDamage?.amount).toBe(35);
    expect(scoutHit.fireEvent?.slot).toBe('melee');
    expect(scoutHit.state.activeSlot).toBe('melee');
    expect(scoutHit.state.meleeSwingTimer).toBeCloseTo(0.34, 10);
    expect(scoutHit.state.attackCooldown).toBeCloseTo(0.72, 10);
    expect(scoutHit.state.meleeCooldown).toBeCloseTo(8.75, 10);
    expect(scoutHit.projectiles).toHaveLength(0);

    const heavyHit = stepHeavyCombatSim(
      makeState('heavy', { heavyPhase: 'idle', meleeCooldown: 0 }),
      makeInput({ horizDist: 80 }),
      createSequenceRng([0.0, 0.05, 0.0])
    );
    expect(heavyHit.meleeDamage?.amount).toBe(65);
    expect(heavyHit.state.meleeCooldown).toBeCloseTo(6.5, 10);

    const meleeMissSetsCooldown = stepStandardEnemyCombatSim(
      makeState('medic', { meleeCooldown: 0, attackCooldown: 0.5 }),
      makeInput({ horizDist: 70 }),
      createSequenceRng([0.5, 0.08])
    );
    expect(meleeMissSetsCooldown.meleeDamage).toBeNull();
    expect(meleeMissSetsCooldown.state.meleeCooldown).toBeCloseTo(3.8, 10);

    const outOfMeleeRange = stepStandardEnemyCombatSim(
      makeState('medic', { meleeCooldown: 0, attackCooldown: 0.5 }),
      makeInput({ horizDist: 84.1 }),
      createSequenceRng([0.0, 0.01])
    );
    expect(outOfMeleeRange.meleeDamage).toBeNull();
    expect(outOfMeleeRange.state.meleeCooldown).toBe(0);
  });
});

describe('200 Hz seeded determinism and tick-boundary snapshot parity', () => {
  interface TickTrace {
    state: EnemyCombatState;
    result: EnemyCombatStepResult;
  }

  function buildTickInput(classId: EnemyClassId, tick: number, seed: number): EnemyCombatInput {
    const phase = (tick + (seed % 97)) * 0.035;
    const horizDist = 60 + Math.abs(Math.sin(phase)) * 960;
    const hasLos = ((tick + seed) % 83) < 62;
    const grounded = ((tick + seed) % 61) > 18;
    const aerialMode: CombatAerialMode = grounded
      ? 'none'
      : classId === 'soldier'
        ? 'rj_bomb'
        : classId === 'demoman'
          ? 'sticky_jump'
          : classId === 'scout'
            ? 'scout_air'
            : 'none';
    const enemyPos: Vec3 = {
      x: Math.cos(phase * 0.5) * 200,
      y: grounded ? 0 : 95,
      z: Math.sin(phase * 0.5) * 200,
    };
    const playerFeetPos: Vec3 = {
      x: enemyPos.x + horizDist * 0.6,
      y: 0,
      z: enemyPos.z + horizDist * 0.8,
    };
    return {
      dt: 1 / 200,
      muzzlePos: { x: enemyPos.x, y: enemyPos.y + 52, z: enemyPos.z + 20 },
      targetPos: { x: playerFeetPos.x, y: playerFeetPos.y + 44, z: playerFeetPos.z },
      playerFeetPos,
      enemyPos,
      playerEyePos: { x: playerFeetPos.x, y: playerFeetPos.y + 68, z: playerFeetPos.z },
      horizDist,
      hasLos,
      attackerName: `BLU ${classId}`,
      grounded,
      aerialMode,
    };
  }

  function stepOneTick(
    state: EnemyCombatState,
    input: EnemyCombatInput,
    rng: () => number
  ): TickTrace {
    const reloaded = stepEnemyReloadTimers(state, input.dt);
    const result =
      reloaded.classId === 'heavy'
        ? stepHeavyCombatSim(reloaded, input, rng)
        : stepStandardEnemyCombatSim(reloaded, input, rng);
    return { state: result.state, result };
  }

  test('continuous 200 Hz run matches split-and-resume snapshot run bit-for-bit across all classes', () => {
    const mathRandomSpy = vi.spyOn(Math, 'random').mockImplementation(() => {
      throw new Error('Math.random must not be called');
    });

    const classArb = fc.constantFrom<EnemyClassId>(...ALL_CLASSES);
    const seedArb = fc.integer({ min: 1, max: 0x7fffffff });
    const totalTicksArb = fc.integer({ min: 400, max: 600 });

    fc.assert(
      fc.property(classArb, seedArb, totalTicksArb, fc.double({ min: 0.1, max: 0.9, noNaN: true }), (classId, seed, totalTicks, splitFrac) => {
        const splitTick = Math.max(1, Math.min(totalTicks - 1, Math.floor(totalTicks * splitFrac)));
        const initial = makeState(classId, {
          meleeCooldown: 0.2,
          attackCooldown: 0.05,
          bombShotsLeft: classId === 'soldier' || classId === 'demoman' ? 3 : 0,
          bombShotCooldown: 0.05,
          heavyPhaseTimer: 0.05,
        });

        const rngA = createMulberry32(seed);
        let stateA = initial;
        const traceA: TickTrace[] = [];
        for (let tick = 0; tick < totalTicks; tick++) {
          const step = stepOneTick(stateA, buildTickInput(classId, tick, seed), () => rngA.next());
          stateA = step.state;
          traceA.push(step);
        }

        const rngB1 = createMulberry32(seed);
        let stateB = initial;
        const traceB: TickTrace[] = [];
        for (let tick = 0; tick < splitTick; tick++) {
          const step = stepOneTick(stateB, buildTickInput(classId, tick, seed), () => rngB1.next());
          stateB = step.state;
          traceB.push(step);
        }

        const snapshot = captureEnemyCombatSnapshot(stateB);
        const savedRngState = rngB1.getState();

        let resumedState = restoreEnemyCombatSnapshot(JSON.parse(JSON.stringify(snapshot)) as EnemyCombatSnapshot);
        const rngB2 = createMulberry32(savedRngState);
        for (let tick = splitTick; tick < totalTicks; tick++) {
          const step = stepOneTick(resumedState, buildTickInput(classId, tick, seed), () => rngB2.next());
          resumedState = step.state;
          traceB.push(step);
        }

        expect(traceB).toEqual(traceA);
        expect(resumedState).toEqual(stateA);
        expect(rngB2.getState()).toBe(rngA.getState());
      }),
      { numRuns: 36, seed: 90210 }
    );

    expect(mathRandomSpy).not.toHaveBeenCalled();
  });
});
