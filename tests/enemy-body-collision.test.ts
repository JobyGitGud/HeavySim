import * as fc from 'fast-check';
import { describe, expect, test } from 'vitest';
import { TF2 } from '../src/constants/tf2';
import {
  AERIAL_BOMB_COLLISION_DAMPING,
  ENEMY_CROUCH_HEIGHT_REDUCTION,
  ENEMY_MIN_CROUCH_HEIGHT,
  ENEMY_PUSH_EPSILON,
  HEAD_LAND_MARGIN,
  HEAD_LAND_SLIDE_SPEED,
  PLAYER_PUSH_EPSILON,
  getEffectiveEnemyHullHeight,
  isHorizontalHullBlocked,
  resolveEnemyAgainstPlayer,
  resolvePlayerAgainstEnemies,
  type EnemyAerialMode,
  type EnemyBodyCollider,
  type PlayerBodyState,
} from '../src/enemies/enemyBodyCollision';
import type { MapCollider } from '../src/types';

const FC_OPTIONS = { numRuns: 200, seed: 20261226 };

function makePlayer(overrides: Partial<PlayerBodyState> = {}): PlayerBodyState {
  return {
    x: 0,
    y: 0,
    z: 0,
    vx: 0,
    vy: 0,
    vz: 0,
    hullHeight: TF2.PLAYER_STAND_HEIGHT,
    ...overrides,
  };
}

function makeEnemy(overrides: Partial<EnemyBodyCollider> = {}): EnemyBodyCollider {
  return {
    x: 20,
    y: 0,
    z: 0,
    vx: 0,
    vy: 0,
    vz: 0,
    radius: 20,
    height: 82,
    yaw: 0,
    grounded: true,
    crouchTucked: false,
    aerialMode: 'none',
    alive: true,
    ...overrides,
  };
}

describe('enemy body collision constants and effective height', () => {
  test('exports exact simulation constants', () => {
    expect(ENEMY_CROUCH_HEIGHT_REDUCTION).toBe(18);
    expect(ENEMY_MIN_CROUCH_HEIGHT).toBe(44);
    expect(PLAYER_PUSH_EPSILON).toBe(0.25);
    expect(ENEMY_PUSH_EPSILON).toBe(0.5);
    expect(HEAD_LAND_MARGIN).toBe(16);
    expect(HEAD_LAND_SLIDE_SPEED).toBe(130);
    expect(AERIAL_BOMB_COLLISION_DAMPING).toBe(0.65);
  });

  test('computes standing and crouch-tucked effective enemy hull heights with 44 HU floor', () => {
    expect(getEffectiveEnemyHullHeight(82, false)).toBe(82);
    expect(getEffectiveEnemyHullHeight(82, true)).toBe(64);
    expect(getEffectiveEnemyHullHeight(72, true)).toBe(54);
    expect(getEffectiveEnemyHullHeight(62, true)).toBe(44);
    expect(getEffectiveEnemyHullHeight(60, true)).toBe(44);
    expect(getEffectiveEnemyHullHeight(44, true)).toBe(44);
    expect(getEffectiveEnemyHullHeight(20, true)).toBe(44);
    expect(getEffectiveEnemyHullHeight(20, false)).toBe(20);
  });
});

describe('vertical clearance boundaries for standing vs crouch-tucked hulls', () => {
  test('crouch-tucked enemy clears under airborne player when standing enemy collides', () => {
    const player = makePlayer({ x: 0, y: 65, z: 0, vx: 100 });
    const standingEnemy = makeEnemy({ x: 10, y: 0, z: 0, height: 82, crouchTucked: false });
    const tuckedEnemy = makeEnemy({ x: 10, y: 0, z: 0, height: 82, crouchTucked: true });

    const playerVsStanding = resolvePlayerAgainstEnemies(player, [standingEnemy], []);
    const playerVsTucked = resolvePlayerAgainstEnemies(player, [tuckedEnemy], []);
    expect(playerVsStanding.x).toBeLessThan(player.x);
    expect(playerVsTucked).toEqual(player);

    const standingRes = resolveEnemyAgainstPlayer(standingEnemy, player, []);
    const tuckedRes = resolveEnemyAgainstPlayer(tuckedEnemy, player, []);
    expect(standingRes.collided).toBe(true);
    expect(tuckedRes.collided).toBe(false);
    expect(tuckedRes.headLanded).toBe(false);
    expect(tuckedRes.enemy).toEqual(tuckedEnemy);
    expect(tuckedRes.player).toEqual(player);
  });

  test('crouch-tucked enemy passes over player head when raised by crouch tuck offset', () => {
    const player = makePlayer({ x: 0, y: 0, z: 0, hullHeight: TF2.PLAYER_STAND_HEIGHT });
    const standingEnemy = makeEnemy({ x: 8, y: 64, z: 0, height: 82, crouchTucked: false });
    const tuckedEnemy = makeEnemy({ x: 8, y: 82, z: 0, height: 82, crouchTucked: true });

    expect(resolveEnemyAgainstPlayer(standingEnemy, player, []).collided).toBe(true);
    expect(resolveEnemyAgainstPlayer(tuckedEnemy, player, []).collided).toBe(false);
    expect(resolvePlayerAgainstEnemies(player, [tuckedEnemy], [])).toEqual(player);
  });

  test('enforces exact upper and lower vertical clearance boundaries including 44 HU tuck floor', () => {
    const player = makePlayer({ x: 0, y: 44, z: 0, hullHeight: 62 });
    const flooredClear = makeEnemy({ x: 5, y: 0, z: 0, height: 50, crouchTucked: true });
    const flooredTouch = makeEnemy({ x: 5, y: 0.01, z: 0, height: 50, crouchTucked: true });

    expect(resolveEnemyAgainstPlayer(flooredClear, player, []).collided).toBe(false);
    expect(resolveEnemyAgainstPlayer(flooredTouch, player, []).collided).toBe(true);
    expect(resolvePlayerAgainstEnemies(player, [flooredClear], [])).toEqual(player);
    expect(resolvePlayerAgainstEnemies(player, [flooredTouch], []).x).toBeLessThan(player.x);

    const exactTop = makeEnemy({ x: 5, y: player.y + player.hullHeight, z: 0 });
    const barelyBelowTop = makeEnemy({ x: 5, y: player.y + player.hullHeight - 0.01, z: 0 });
    expect(resolveEnemyAgainstPlayer(exactTop, player, []).collided).toBe(false);
    expect(resolveEnemyAgainstPlayer(barelyBelowTop, player, []).collided).toBe(true);
  });

  test('isHorizontalHullBlocked ignores ramps, applies step height and 0.5 HU vertical margins, and respects crouch height', () => {
    const colliders: MapCollider[] = [
      {
        kind: 'ramp',
        minX: -100,
        maxX: 100,
        minZ: -100,
        maxZ: 100,
        baseY: 0,
        lowY: 0,
        highY: 64,
        uphillDir: '+x',
      },
      {
        kind: 'box',
        minX: 50,
        maxX: 100,
        minY: 64,
        maxY: 120,
        minZ: -40,
        maxZ: 40,
      },
      {
        kind: 'box',
        minX: -100,
        maxX: -50,
        minY: 0,
        maxY: 9.5,
        minZ: -40,
        maxZ: 40,
      },
    ];

    expect(isHorizontalHullBlocked(0, 0, 0, 20, 82, colliders)).toBe(false);
    expect(isHorizontalHullBlocked(40, 0, 0, 20, getEffectiveEnemyHullHeight(82, false), colliders)).toBe(true);
    expect(isHorizontalHullBlocked(40, 0, 0, 20, getEffectiveEnemyHullHeight(82, true), colliders)).toBe(false);
    expect(isHorizontalHullBlocked(40, 0, 0, 20, 64.5, colliders)).toBe(false);
    expect(isHorizontalHullBlocked(40, 0, 0, 20, 64.51, colliders)).toBe(true);
    expect(isHorizontalHullBlocked(-40, 0, 0, 20, 82, colliders)).toBe(false);
    expect(isHorizontalHullBlocked(-40, -0.02, 0, 20, 82, colliders)).toBe(true);
    expect(isHorizontalHullBlocked(30, 0, 0, 20, 82, colliders)).toBe(false);
    expect(isHorizontalHullBlocked(30.01, 0, 0, 20, 82, colliders)).toBe(true);
  });
});

describe('head-landing step-off vs upward jump non-trigger', () => {
  test('triggers head-landing slide-off at exact margin and when descending', () => {
    const player = makePlayer({ x: 0, y: 10, z: 0, hullHeight: TF2.PLAYER_STAND_HEIGHT });
    const playerTop = player.y + player.hullHeight;
    const atMargin = makeEnemy({
      x: 12,
      y: playerTop - HEAD_LAND_MARGIN,
      z: 0,
      vx: 25,
      vy: 0,
      vz: -10,
      grounded: false,
    });

    const resMargin = resolveEnemyAgainstPlayer(atMargin, player, []);
    expect(resMargin.collided).toBe(true);
    expect(resMargin.headLanded).toBe(true);
    expect(resMargin.enemy.x).toBe(12);
    expect(resMargin.enemy.y).toBe(playerTop);
    expect(resMargin.enemy.z).toBe(0);
    expect(resMargin.enemy.vx).toBeCloseTo(25 + HEAD_LAND_SLIDE_SPEED, 10);
    expect(resMargin.enemy.vy).toBe(0);
    expect(resMargin.enemy.vz).toBeCloseTo(-10, 10);
    expect(resMargin.player).toEqual(player);

    const descending = makeEnemy({
      x: 0,
      y: playerTop - 5,
      z: -15,
      vx: 0,
      vy: -240,
      vz: 10,
      grounded: false,
    });
    const resDesc = resolveEnemyAgainstPlayer(descending, player, []);
    expect(resDesc.collided).toBe(true);
    expect(resDesc.headLanded).toBe(true);
    expect(resDesc.enemy.y).toBe(playerTop);
    expect(resDesc.enemy.vy).toBe(0);
    expect(resDesc.enemy.vz).toBeCloseTo(10 - HEAD_LAND_SLIDE_SPEED, 10);
  });

  test('does not trigger head-landing when jumping upward or below the 16 HU margin', () => {
    const player = makePlayer({ x: 0, y: 0, z: 0, hullHeight: TF2.PLAYER_STAND_HEIGHT });
    const playerTop = player.y + player.hullHeight;
    const rising = makeEnemy({
      x: 10,
      y: playerTop - 4,
      z: 0,
      vx: -50,
      vy: 1,
      vz: 0,
      grounded: false,
    });
    const resRising = resolveEnemyAgainstPlayer(rising, player, []);
    expect(resRising.collided).toBe(true);
    expect(resRising.headLanded).toBe(false);
    expect(resRising.enemy.y).toBe(playerTop - 4);
    expect(resRising.enemy.vy).toBe(1);
    expect(resRising.enemy.x).toBeCloseTo(TF2.PLAYER_HALF_WIDTH + rising.radius + ENEMY_PUSH_EPSILON, 10);
    expect(resRising.enemy.vx).toBeCloseTo(0, 10);

    const belowMargin = makeEnemy({
      x: 10,
      y: playerTop - HEAD_LAND_MARGIN - 0.01,
      z: 0,
      vx: -40,
      vy: -120,
      vz: 0,
      grounded: false,
    });
    const resBelow = resolveEnemyAgainstPlayer(belowMargin, player, []);
    expect(resBelow.collided).toBe(true);
    expect(resBelow.headLanded).toBe(false);
    expect(resBelow.enemy.y).toBe(belowMargin.y);
    expect(resBelow.enemy.vy).toBe(-120);
    expect(resBelow.enemy.x).toBeCloseTo(TF2.PLAYER_HALF_WIDTH + belowMargin.radius + ENEMY_PUSH_EPSILON, 10);
  });
});

describe('wall fallback, corner stability, degenerate normals, clamping, velocity, and bomb damping', () => {
  test('wall-pinned enemy falls back to pushing the player', () => {
    const wall: MapCollider = {
      kind: 'box',
      minX: 40,
      maxX: 120,
      minY: 0,
      maxY: 200,
      minZ: -100,
      maxZ: 100,
    };
    const player = makePlayer({ x: 0, y: 0, z: 0 });
    const enemy = makeEnemy({ x: 20, y: 0, z: 0, radius: 20 });
    const res = resolveEnemyAgainstPlayer(enemy, player, [wall]);

    expect(res.collided).toBe(true);
    expect(res.headLanded).toBe(false);
    expect(res.enemy.x).toBe(20);
    expect(res.player.x).toBeCloseTo(-(24 + ENEMY_PUSH_EPSILON), 10);
    expect(res.player.z).toBe(0);
  });

  test('double-blocked corner keeps both positions stable while still cancelling inward velocity', () => {
    const walls: MapCollider[] = [
      { kind: 'box', minX: 40, maxX: 120, minY: 0, maxY: 200, minZ: -100, maxZ: 100 },
      { kind: 'box', minX: -120, maxX: -40, minY: 0, maxY: 200, minZ: -100, maxZ: 100 },
    ];
    const player = makePlayer({ x: 0, y: 0, z: 0, vx: 60, vz: 30 });
    const enemy = makeEnemy({ x: 20, y: 0, z: 0, radius: 20, vx: -80, vz: 45 });

    const enemyRes = resolveEnemyAgainstPlayer(enemy, player, walls);
    expect(enemyRes.collided).toBe(true);
    expect(enemyRes.headLanded).toBe(false);
    expect(enemyRes.enemy.x).toBe(enemy.x);
    expect(enemyRes.player.x).toBe(player.x);
    expect(enemyRes.enemy.vx).toBeCloseTo(60, 10);
    expect(enemyRes.enemy.vz).toBeCloseTo(45, 10);

    const playerRes = resolvePlayerAgainstEnemies(player, [enemy], walls);
    expect(playerRes.x).toBe(player.x);
    expect(playerRes.z).toBe(player.z);
    expect(playerRes.vx).toBeCloseTo(0, 10);
    expect(playerRes.vz).toBeCloseTo(30, 10);
  });

  test('resolves zero-distance degenerate normals via velocity fallback and yaw or +X fallback', () => {
    const playerMoving = makePlayer({ x: 10, y: 0, z: -5, vx: 0, vz: 200 });
    const overlappingEnemy = makeEnemy({ x: 10, y: 0, z: -5, radius: 20 });
    const movedPlayer = resolvePlayerAgainstEnemies(playerMoving, [overlappingEnemy], []);
    expect(movedPlayer.x).toBeCloseTo(10, 10);
    expect(movedPlayer.z).toBeCloseTo(-5 - (TF2.PLAYER_HALF_WIDTH + 20 + PLAYER_PUSH_EPSILON), 10);
    expect(movedPlayer.vz).toBeCloseTo(0, 10);

    const playerStill = makePlayer({ x: 10, y: 0, z: -5, vx: 0, vz: 0 });
    const stillPlayerRes = resolvePlayerAgainstEnemies(playerStill, [overlappingEnemy], []);
    expect(stillPlayerRes.x).toBeCloseTo(10 + TF2.PLAYER_HALF_WIDTH + 20 + PLAYER_PUSH_EPSILON, 10);
    expect(stillPlayerRes.z).toBeCloseTo(-5, 10);

    const enemyMoving = makeEnemy({ x: 10, y: 0, z: -5, radius: 20, vx: 300, vz: 400, yaw: 1.2 });
    const enemyVelRes = resolveEnemyAgainstPlayer(enemyMoving, playerStill, []);
    const expectedPush = TF2.PLAYER_HALF_WIDTH + 20 + ENEMY_PUSH_EPSILON;
    expect(enemyVelRes.enemy.x).toBeCloseTo(10 - 0.6 * expectedPush, 10);
    expect(enemyVelRes.enemy.z).toBeCloseTo(-5 - 0.8 * expectedPush, 10);
    expect(enemyVelRes.enemy.vx).toBeCloseTo(0, 10);
    expect(enemyVelRes.enemy.vz).toBeCloseTo(0, 10);

    const yaw = Math.PI / 3;
    const enemyYaw = makeEnemy({ x: 10, y: 0, z: -5, radius: 20, vx: 0, vz: 0, yaw });
    const enemyYawRes = resolveEnemyAgainstPlayer(enemyYaw, playerStill, []);
    expect(enemyYawRes.enemy.x).toBeCloseTo(10 + Math.sin(yaw) * expectedPush, 10);
    expect(enemyYawRes.enemy.z).toBeCloseTo(-5 + Math.cos(yaw) * expectedPush, 10);

    const headLandYaw = makeEnemy({
      x: 10,
      y: playerStill.y + playerStill.hullHeight - 4,
      z: -5,
      vx: 0,
      vy: -20,
      vz: 0,
      yaw,
    });
    const headLandYawRes = resolveEnemyAgainstPlayer(headLandYaw, playerStill, []);
    expect(headLandYawRes.headLanded).toBe(true);
    expect(headLandYawRes.enemy.vx).toBeCloseTo(Math.sin(yaw) * HEAD_LAND_SLIDE_SPEED, 10);
    expect(headLandYawRes.enemy.vz).toBeCloseTo(Math.cos(yaw) * HEAD_LAND_SLIDE_SPEED, 10);
  });

  test('clamps separation positions to TF2.ARENA_HALF_SIZE - radius', () => {
    const playerLimit = TF2.ARENA_HALF_SIZE - TF2.PLAYER_HALF_WIDTH;
    const playerAtEdge = makePlayer({ x: playerLimit - 1, y: 0, z: 0 });
    const innerEnemy = makeEnemy({ x: playerLimit - 15, y: 0, z: 0, radius: 20 });
    const clampedPlayer = resolvePlayerAgainstEnemies(playerAtEdge, [innerEnemy], []);
    expect(clampedPlayer.x).toBe(playerLimit);

    const enemyRadius = 22;
    const enemyLimit = TF2.ARENA_HALF_SIZE - enemyRadius;
    const enemyAtEdge = makeEnemy({ x: enemyLimit - 2, y: 0, z: 0, radius: enemyRadius });
    const innerPlayer = makePlayer({ x: enemyLimit - 20, y: 0, z: 0 });
    const clampedEnemyRes = resolveEnemyAgainstPlayer(enemyAtEdge, innerPlayer, []);
    expect(clampedEnemyRes.enemy.x).toBe(enemyLimit);

    const wallBlockingEnemy: MapCollider = {
      kind: 'box',
      minX: -playerLimit + 40,
      maxX: -playerLimit + 120,
      minY: 0,
      maxY: 200,
      minZ: -100,
      maxZ: 100,
    };
    const playerNearNegEdge = makePlayer({ x: -playerLimit + 5, y: 0, z: 0 });
    const pinnedEnemy = makeEnemy({ x: -playerLimit + 20, y: 0, z: 0, radius: 20 });
    const fallbackClampRes = resolveEnemyAgainstPlayer(pinnedEnemy, playerNearNegEdge, [wallBlockingEnemy]);
    expect(fallbackClampRes.enemy.x).toBe(pinnedEnemy.x);
    expect(fallbackClampRes.player.x).toBe(-playerLimit);
  });

  test('cancels inward velocity only while preserving outward and tangential motion', () => {
    const enemy = makeEnemy({ x: 20, y: 0, z: 0, radius: 20 });

    const playerToward = makePlayer({ x: 0, y: 0, z: 0, vx: 150, vz: -75 });
    const resToward = resolvePlayerAgainstEnemies(playerToward, [enemy], []);
    expect(resToward.vx).toBeCloseTo(0, 10);
    expect(resToward.vz).toBeCloseTo(-75, 10);

    const playerAway = makePlayer({ x: 0, y: 0, z: 0, vx: -150, vz: -75 });
    const resAway = resolvePlayerAgainstEnemies(playerAway, [enemy], []);
    expect(resAway.vx).toBeCloseTo(-150, 10);
    expect(resAway.vz).toBeCloseTo(-75, 10);

    const fleeingPlayer = makePlayer({ x: 0, y: 0, z: 0, vx: -200, vz: 0 });
    const chasingEnemy = makeEnemy({ x: 20, y: 0, z: 0, vx: -100, vz: 50 });
    const resOutwardRel = resolveEnemyAgainstPlayer(chasingEnemy, fleeingPlayer, []);
    expect(resOutwardRel.enemy.vx).toBeCloseTo(-100, 10);
    expect(resOutwardRel.enemy.vz).toBeCloseTo(50, 10);

    const chargingPlayer = makePlayer({ x: 0, y: 0, z: 0, vx: 200, vz: 0 });
    const slowerEnemy = makeEnemy({ x: 20, y: 0, z: 0, vx: 50, vz: 60 });
    const resInwardRel = resolveEnemyAgainstPlayer(slowerEnemy, chargingPlayer, []);
    expect(resInwardRel.enemy.vx).toBeCloseTo(200, 10);
    expect(resInwardRel.enemy.vz).toBeCloseTo(60, 10);
  });

  test('applies 0.65 damping only to airborne rj_bomb and sticky_jump enemies with inward relative velocity', () => {
    const player = makePlayer({ x: 0, y: 0, z: 0, vx: 40, vz: 0 });
    const modes: EnemyAerialMode[] = ['rj_bomb', 'sticky_jump', 'scout_air', 'none'];

    for (const aerialMode of modes) {
      const airborneInward = makeEnemy({
        x: 20,
        y: 10,
        z: 0,
        vx: -100,
        vz: 120,
        grounded: false,
        aerialMode,
      });
      const res = resolveEnemyAgainstPlayer(airborneInward, player, []);
      const shouldDamp = aerialMode === 'rj_bomb' || aerialMode === 'sticky_jump';
      const factor = shouldDamp ? AERIAL_BOMB_COLLISION_DAMPING : 1;
      expect(res.enemy.vx).toBeCloseTo(40 * factor, 10);
      expect(res.enemy.vz).toBeCloseTo(120 * factor, 10);
    }

    const groundedBomb = makeEnemy({
      x: 20,
      y: 0,
      z: 0,
      vx: -100,
      vz: 120,
      grounded: true,
      aerialMode: 'rj_bomb',
    });
    const resGrounded = resolveEnemyAgainstPlayer(groundedBomb, player, []);
    expect(resGrounded.enemy.vx).toBeCloseTo(40, 10);
    expect(resGrounded.enemy.vz).toBeCloseTo(120, 10);

    const airborneOutward = makeEnemy({
      x: 20,
      y: 10,
      z: 0,
      vx: 100,
      vz: 120,
      grounded: false,
      aerialMode: 'sticky_jump',
    });
    const resOutward = resolveEnemyAgainstPlayer(airborneOutward, player, []);
    expect(resOutward.enemy.vx).toBeCloseTo(100, 10);
    expect(resOutward.enemy.vz).toBeCloseTo(120, 10);
  });

  test('skips inactive enemies and resolves multiple living enemies deterministically', () => {
    const player = makePlayer({ x: 0, y: 0, z: 0 });
    const deadEnemy = makeEnemy({ x: 5, y: 0, z: 0, alive: false });
    const livingEnemy = makeEnemy({ x: -20, y: 0, z: 0, radius: 20, alive: true });

    expect(resolveEnemyAgainstPlayer(deadEnemy, player, [])).toEqual({
      enemy: deadEnemy,
      player,
      collided: false,
      headLanded: false,
    });

    const nextPlayer = resolvePlayerAgainstEnemies(player, [deadEnemy, livingEnemy], []);
    expect(nextPlayer.x).toBeCloseTo(-20 + TF2.PLAYER_HALF_WIDTH + 20 + PLAYER_PUSH_EPSILON, 10);
  });

  test('rejects non-finite and non-positive dimension inputs with RangeError', () => {
    const validPlayer = makePlayer();
    const validEnemy = makeEnemy();
    const badBox: MapCollider = {
      kind: 'box',
      minX: Number.NaN,
      maxX: 10,
      minY: 0,
      maxY: 10,
      minZ: 0,
      maxZ: 10,
    };

    expect(() => getEffectiveEnemyHullHeight(Number.NaN, false)).toThrow(RangeError);
    expect(() => getEffectiveEnemyHullHeight(0, true)).toThrow(RangeError);
    expect(() => getEffectiveEnemyHullHeight(-10, true)).toThrow(RangeError);
    expect(() => isHorizontalHullBlocked(Number.POSITIVE_INFINITY, 0, 0, 20, 80, [])).toThrow(RangeError);
    expect(() => isHorizontalHullBlocked(0, 0, 0, 0, 80, [])).toThrow(RangeError);
    expect(() => isHorizontalHullBlocked(0, 0, 0, 20, 80, [badBox])).toThrow(RangeError);
    expect(() => resolvePlayerAgainstEnemies(makePlayer({ vx: Number.NaN }), [validEnemy], [])).toThrow(RangeError);
    expect(() => resolvePlayerAgainstEnemies(makePlayer({ hullHeight: 0 }), [validEnemy], [])).toThrow(RangeError);
    expect(() => resolvePlayerAgainstEnemies(validPlayer, [makeEnemy({ radius: -1 })], [])).toThrow(RangeError);
    expect(() => resolvePlayerAgainstEnemies(validPlayer, [validEnemy], [badBox])).toThrow(RangeError);
    expect(() => resolveEnemyAgainstPlayer(makeEnemy({ yaw: Number.NEGATIVE_INFINITY }), validPlayer, [])).toThrow(RangeError);
    expect(() => resolveEnemyAgainstPlayer(validEnemy, makePlayer({ y: Number.NaN }), [])).toThrow(RangeError);
    expect(() => resolveEnemyAgainstPlayer(validEnemy, validPlayer, [badBox])).toThrow(RangeError);
  });
});

describe('fast-check invariants', () => {
  const finiteCoord = fc.double({ min: -780, max: 780, noNaN: true, noDefaultInfinity: true });
  const finiteHeightY = fc.double({ min: -50, max: 250, noNaN: true, noDefaultInfinity: true });
  const finiteVel = fc.double({ min: -1200, max: 1200, noNaN: true, noDefaultInfinity: true });
  const aerialModeArb = fc.constantFrom<EnemyAerialMode>('none', 'rj_bomb', 'sticky_jump', 'scout_air');

  const playerArb: fc.Arbitrary<PlayerBodyState> = fc.record({
    x: finiteCoord,
    y: finiteHeightY,
    z: finiteCoord,
    vx: finiteVel,
    vy: finiteVel,
    vz: finiteVel,
    hullHeight: fc.constantFrom(TF2.PLAYER_CROUCH_HEIGHT, TF2.PLAYER_STAND_HEIGHT),
  });

  const enemyArb: fc.Arbitrary<EnemyBodyCollider> = fc.record({
    x: finiteCoord,
    y: finiteHeightY,
    z: finiteCoord,
    vx: finiteVel,
    vy: finiteVel,
    vz: finiteVel,
    radius: fc.double({ min: 12, max: 32, noNaN: true, noDefaultInfinity: true }),
    height: fc.double({ min: 44, max: 96, noNaN: true, noDefaultInfinity: true }),
    yaw: fc.double({ min: -Math.PI, max: Math.PI, noNaN: true, noDefaultInfinity: true }),
    grounded: fc.boolean(),
    crouchTucked: fc.boolean(),
    aerialMode: aerialModeArb,
    alive: fc.boolean(),
  });

  const boxColliderArb: fc.Arbitrary<MapCollider> = fc
    .record({
      x: fc.double({ min: -600, max: 600, noNaN: true, noDefaultInfinity: true }),
      y: fc.double({ min: -20, max: 120, noNaN: true, noDefaultInfinity: true }),
      z: fc.double({ min: -600, max: 600, noNaN: true, noDefaultInfinity: true }),
      w: fc.double({ min: 10, max: 120, noNaN: true, noDefaultInfinity: true }),
      h: fc.double({ min: 10, max: 180, noNaN: true, noDefaultInfinity: true }),
      d: fc.double({ min: 10, max: 120, noNaN: true, noDefaultInfinity: true }),
    })
    .map(({ x, y, z, w, h, d }) => ({
      kind: 'box',
      minX: x,
      maxX: x + w,
      minY: y,
      maxY: y + h,
      minZ: z,
      maxZ: z + d,
    }));

  test('preserves finiteness, arena-bounds containment, and detached non-mutation', () => {
    fc.assert(
      fc.property(
        playerArb,
        fc.array(enemyArb, { minLength: 1, maxLength: 6 }),
        fc.array(boxColliderArb, { maxLength: 4 }),
        (player, enemies, colliders) => {
          const playerSnap = structuredClone(player);
          const enemiesSnap = structuredClone(enemies);
          const collidersSnap = structuredClone(colliders);

          const nextPlayer = resolvePlayerAgainstEnemies(player, enemies, colliders);
          expect(nextPlayer).not.toBe(player);
          expect(player).toEqual(playerSnap);
          expect(enemies).toEqual(enemiesSnap);
          expect(colliders).toEqual(collidersSnap);

          const playerLimit = TF2.ARENA_HALF_SIZE - TF2.PLAYER_HALF_WIDTH;
          expect(
            [
              nextPlayer.x,
              nextPlayer.y,
              nextPlayer.z,
              nextPlayer.vx,
              nextPlayer.vy,
              nextPlayer.vz,
              nextPlayer.hullHeight,
            ].every(Number.isFinite)
          ).toBe(true);
          expect(Math.abs(nextPlayer.x)).toBeLessThanOrEqual(playerLimit);
          expect(Math.abs(nextPlayer.z)).toBeLessThanOrEqual(playerLimit);

          const primaryEnemy = enemies[0];
          const primarySnap = structuredClone(primaryEnemy);
          const res = resolveEnemyAgainstPlayer(primaryEnemy, player, colliders);
          expect(res.enemy).not.toBe(primaryEnemy);
          expect(res.player).not.toBe(player);
          expect(primaryEnemy).toEqual(primarySnap);
          expect(player).toEqual(playerSnap);
          expect(colliders).toEqual(collidersSnap);

          const enemyLimit = TF2.ARENA_HALF_SIZE - primaryEnemy.radius;
          expect(
            [
              res.enemy.x,
              res.enemy.y,
              res.enemy.z,
              res.enemy.vx,
              res.enemy.vy,
              res.enemy.vz,
              res.player.x,
              res.player.y,
              res.player.z,
              res.player.vx,
              res.player.vy,
              res.player.vz,
            ].every(Number.isFinite)
          ).toBe(true);
          expect(Math.abs(res.enemy.x)).toBeLessThanOrEqual(enemyLimit);
          expect(Math.abs(res.enemy.z)).toBeLessThanOrEqual(enemyLimit);
          expect(Math.abs(res.player.x)).toBeLessThanOrEqual(playerLimit);
          expect(Math.abs(res.player.z)).toBeLessThanOrEqual(playerLimit);

          const repeat = resolveEnemyAgainstPlayer(primaryEnemy, player, colliders);
          expect(repeat).toEqual(res);
        }
      ),
      FC_OPTIONS
    );
  });

  test('produces non-penetrating idempotent separation in open space', () => {
    const centerCoord = fc.double({ min: -500, max: 500, noNaN: true, noDefaultInfinity: true });
    const smallOffset = fc.double({ min: -60, max: 60, noNaN: true, noDefaultInfinity: true });

    fc.assert(
      fc.property(
        centerCoord,
        centerCoord,
        smallOffset,
        smallOffset,
        finiteHeightY,
        fc.double({ min: -100, max: 100, noNaN: true, noDefaultInfinity: true }),
        finiteVel,
        finiteVel,
        finiteVel,
        finiteVel,
        finiteVel,
        finiteVel,
        fc.double({ min: 14, max: 28, noNaN: true, noDefaultInfinity: true }),
        fc.double({ min: 44, max: 88, noNaN: true, noDefaultInfinity: true }),
        fc.double({ min: -Math.PI, max: Math.PI, noNaN: true, noDefaultInfinity: true }),
        fc.boolean(),
        fc.boolean(),
        aerialModeArb,
        fc.constantFrom(TF2.PLAYER_CROUCH_HEIGHT, TF2.PLAYER_STAND_HEIGHT),
        (
          px,
          pz,
          dx,
          dz,
          py,
          dy,
          pvx,
          pvy,
          pvz,
          evx,
          evy,
          evz,
          radius,
          height,
          yaw,
          grounded,
          crouchTucked,
          aerialMode,
          hullHeight
        ) => {
          const player: PlayerBodyState = {
            x: px,
            y: py,
            z: pz,
            vx: pvx,
            vy: pvy,
            vz: pvz,
            hullHeight,
          };
          const enemy: EnemyBodyCollider = {
            x: px + dx,
            y: py + dy,
            z: pz + dz,
            vx: evx,
            vy: evy,
            vz: evz,
            radius,
            height,
            yaw,
            grounded,
            crouchTucked,
            aerialMode,
            alive: true,
          };

          const minDist = TF2.PLAYER_HALF_WIDTH + radius;
          const enemyHeight = getEffectiveEnemyHullHeight(height, crouchTucked);
          const verticalOverlap = enemy.y < player.y + hullHeight && enemy.y + enemyHeight > player.y;

          const p1 = resolvePlayerAgainstEnemies(player, [enemy], []);
          const p2 = resolvePlayerAgainstEnemies(p1, [enemy], []);
          expect(p2).toEqual(p1);
          if (verticalOverlap) {
            expect(Math.hypot(p1.x - enemy.x, p1.z - enemy.z)).toBeGreaterThanOrEqual(minDist - 1e-9);
          }

          const e1 = resolveEnemyAgainstPlayer(enemy, player, []);
          const e2 = resolveEnemyAgainstPlayer(e1.enemy, e1.player, []);
          expect(e2.collided).toBe(false);
          expect(e2.headLanded).toBe(false);
          expect(e2.enemy).toEqual(e1.enemy);
          expect(e2.player).toEqual(e1.player);

          if (e1.headLanded) {
            expect(e1.enemy.y).toBe(player.y + hullHeight);
          } else if (verticalOverlap) {
            expect(Math.hypot(e1.enemy.x - e1.player.x, e1.enemy.z - e1.player.z)).toBeGreaterThanOrEqual(
              minDist - 1e-9
            );
          }
        }
      ),
      FC_OPTIONS
    );
  });
});
