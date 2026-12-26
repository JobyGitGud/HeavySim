import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import * as fc from 'fast-check';
import { describe, expect, test, vi } from 'vitest';
import {
  PIPE_BOUNCE_OFFSET,
  PIPE_BOUNCE_RESTITUTION_FACTOR,
  PIPE_BOUNCE_SPEED_DAMPING,
  PLAYER_CENTER_Y_OFFSET,
  PLAYER_PROJECTILE_HULL_HEIGHT,
  PLAYER_PROJECTILE_HULL_RADIUS,
  STICKY_PROXIMITY_SQ_SCALE,
  STICKY_SURFACE_OFFSET,
  captureProjectileSnapshot,
  computeSplashDamage,
  raycastPlayerCylinder,
  restoreProjectileSnapshot,
  stepProjectilesSim,
  type ProjectileDamageEvent,
  type ProjectileExplosionEvent,
  type ProjectileKind,
  type SimProjectile,
  type SimVec3,
} from '../src/enemies/projectileSim';
import type { MapCollider } from '../src/types';

const DT_200HZ = 1 / 200;
const FC_OPTIONS = { numRuns: 100, seed: 20261226 };

const ARENA_COLLIDERS: MapCollider[] = [
  { kind: 'box', minX: 120, maxX: 140, minY: 0, maxY: 160, minZ: -120, maxZ: 120 },
  {
    kind: 'ramp',
    minX: -180,
    maxX: -60,
    minZ: -80,
    maxZ: 80,
    baseY: -4,
    lowY: 0,
    highY: 60,
    uphillDir: '+x',
  },
];

function makeProjectile(overrides: Partial<SimProjectile> = {}): SimProjectile {
  return {
    kind: 'rocket',
    pos: { x: 0, y: 40, z: 0 },
    vel: { x: 1100, y: 0, z: 0 },
    age: 0,
    maxAge: 3.6,
    gravity: 0,
    splashRadius: 146,
    directDamage: 44,
    splashDamage: 38,
    bouncesLeft: 0,
    stuck: false,
    armTime: 0,
    attackerName: 'Soldier',
    radius: 5.5,
    ...overrides,
  };
}

interface TrajectoryTrace {
  surviving: SimProjectile[];
  damageEvents: Array<{ tick: number; event: ProjectileDamageEvent }>;
  explosionEvents: Array<{ tick: number; event: ProjectileExplosionEvent }>;
}

function runTicks(
  stepFn: typeof stepProjectilesSim,
  initial: readonly SimProjectile[],
  ticks: number,
  playerAtTick: (tick: number) => SimVec3,
  colliders: MapCollider[],
  startTick = 0
): TrajectoryTrace {
  let active: SimProjectile[] = initial.map((p) => ({
    ...p,
    pos: { ...p.pos },
    vel: { ...p.vel },
  }));
  const damageEvents: Array<{ tick: number; event: ProjectileDamageEvent }> = [];
  const explosionEvents: Array<{ tick: number; event: ProjectileExplosionEvent }> = [];

  for (let i = 0; i < ticks; i++) {
    const tick = startTick + i;
    const out = stepFn(active, DT_200HZ, playerAtTick(tick), colliders);
    active = out.surviving;
    for (const event of out.damageEvents) {
      damageEvents.push({ tick, event });
    }
    for (const event of out.explosionEvents) {
      explosionEvents.push({ tick, event });
    }
  }

  return { surviving: active, damageEvents, explosionEvents };
}

describe('constants and pure math helpers', () => {
  test('exported simulation constants match enemyManager parity values', () => {
    expect(PLAYER_PROJECTILE_HULL_RADIUS).toBe(22);
    expect(PLAYER_PROJECTILE_HULL_HEIGHT).toBe(78);
    expect(PLAYER_CENTER_Y_OFFSET).toBe(40);
    expect(PIPE_BOUNCE_OFFSET).toBe(4.5);
    expect(PIPE_BOUNCE_RESTITUTION_FACTOR).toBe(1.55);
    expect(PIPE_BOUNCE_SPEED_DAMPING).toBe(0.76);
    expect(STICKY_SURFACE_OFFSET).toBe(4.2);
    expect(STICKY_PROXIMITY_SQ_SCALE).toBe(0.85);
  });

  test('raycastPlayerCylinder handles horizontal hits, vertical rays, origin inside, and finite guards', () => {
    const feet: SimVec3 = { x: 100, y: 10, z: 0 };
    const r = 27.5;
    const h = PLAYER_PROJECTILE_HULL_HEIGHT;

    const horizontalHit = raycastPlayerCylinder(
      { x: 0, y: 50, z: 0 },
      { x: 1, y: 0, z: 0 },
      100,
      feet,
      r,
      h
    );
    expect(horizontalHit).toBeCloseTo(100 - r, 9);

    expect(
      raycastPlayerCylinder({ x: 0, y: 50, z: 0 }, { x: 1, y: 0, z: 0 }, 50, feet, r, h)
    ).toBeNull();

    expect(
      raycastPlayerCylinder({ x: 0, y: 5, z: 0 }, { x: 1, y: 0, z: 0 }, 150, feet, r, h)
    ).toBeNull();

    const verticalDown = raycastPlayerCylinder(
      { x: 105, y: 120, z: -5 },
      { x: 0, y: -1, z: 0 },
      60,
      feet,
      r,
      h
    );
    expect(verticalDown).toBeCloseTo(120 - (feet.y + h), 9);

    const verticalUp = raycastPlayerCylinder(
      { x: 100, y: 0, z: 0 },
      { x: 0, y: 1, z: 0 },
      30,
      feet,
      r,
      h
    );
    expect(verticalUp).toBeCloseTo(10, 9);

    expect(
      raycastPlayerCylinder({ x: 140, y: 120, z: 0 }, { x: 0, y: -1, z: 0 }, 200, feet, r, h)
    ).toBeNull();

    expect(
      raycastPlayerCylinder({ x: 100, y: 40, z: 0 }, { x: 1, y: 0, z: 0 }, 10, feet, r, h)
    ).toBe(0);
    expect(
      raycastPlayerCylinder({ x: 100, y: 40, z: 0 }, { x: 0, y: -1, z: 0 }, 10, feet, r, h)
    ).toBe(0);
    expect(
      raycastPlayerCylinder({ x: 100, y: 40, z: 0 }, { x: 0, y: 0, z: 0 }, 0, feet, r, h)
    ).toBe(0);

    expect(
      raycastPlayerCylinder({ x: Number.NaN, y: 40, z: 0 }, { x: 1, y: 0, z: 0 }, 100, feet, r, h)
    ).toBeNull();
    expect(
      raycastPlayerCylinder({ x: 0, y: 40, z: 0 }, { x: Number.POSITIVE_INFINITY, y: 0, z: 0 }, 100, feet, r, h)
    ).toBeNull();
    expect(
      raycastPlayerCylinder({ x: 0, y: 40, z: 0 }, { x: 1, y: 0, z: 0 }, -1, feet, r, h)
    ).toBeNull();
    expect(
      raycastPlayerCylinder({ x: 0, y: 40, z: 0 }, { x: 1, y: 0, z: 0 }, 100, feet, -5, h)
    ).toBeNull();
    expect(
      raycastPlayerCylinder({ x: 0, y: 40, z: 0 }, { x: 1, y: 0, z: 0 }, 100, feet, r, -1)
    ).toBeNull();
  });

  test('computeSplashDamage matches exact falloff formula and boundaries', () => {
    expect(computeSplashDamage(38, 0, 146)).toBe(38);
    expect(computeSplashDamage(38, 73, 146)).toBe(Math.round(38 * (0.45 + 0.55 * 0.5)));
    expect(computeSplashDamage(38, 146 - 1e-6, 146)).toBe(Math.round(38 * 0.45));
    expect(computeSplashDamage(38, 146, 146)).toBe(0);
    expect(computeSplashDamage(38, 200, 146)).toBe(0);
    expect(computeSplashDamage(38, 10, 0)).toBe(0);
    expect(computeSplashDamage(38, 10, -20)).toBe(0);
    expect(computeSplashDamage(0, 10, 146)).toBe(0);
    expect(computeSplashDamage(38, -1, 146)).toBe(0);
    expect(computeSplashDamage(Number.NaN, 10, 146)).toBe(0);
    expect(computeSplashDamage(38, Number.POSITIVE_INFINITY, 146)).toBe(0);
  });
});

describe('projectile behaviors and edge cases', () => {
  test('direct rocket and pellet hits vs wall occlusion ahead of player', () => {
    const playerFeet: SimVec3 = { x: 160, y: 0, z: 0 };
    const wallAhead: MapCollider[] = [
      { kind: 'box', minX: 120, maxX: 130, minY: 0, maxY: 160, minZ: -80, maxZ: 80 },
    ];

    const rocket = makeProjectile({
      kind: 'rocket',
      pos: { x: 115, y: 40, z: 0 },
      vel: { x: 10000, y: 0, z: 0 },
      directDamage: 44,
      splashDamage: 38,
      splashRadius: 146,
      radius: 5.5,
    });

    const directOut = stepProjectilesSim([rocket], DT_200HZ, playerFeet, []);
    expect(directOut.surviving).toHaveLength(0);
    expect(directOut.explosionEvents).toHaveLength(1);
    expect(directOut.damageEvents).toHaveLength(1);
    expect(directOut.damageEvents[0].direct).toBe(true);
    expect(directOut.damageEvents[0].amount).toBe(44);
    expect(directOut.damageEvents[0].sourcePos.x).toBeCloseTo(
      playerFeet.x - (PLAYER_PROJECTILE_HULL_RADIUS + 5.5),
      6
    );

    const occludedRocketOut = stepProjectilesSim([rocket], DT_200HZ, playerFeet, wallAhead);
    expect(occludedRocketOut.surviving).toHaveLength(0);
    expect(occludedRocketOut.explosionEvents).toHaveLength(1);
    expect(occludedRocketOut.explosionEvents[0].pos.x).toBeCloseTo(120, 6);
    expect(occludedRocketOut.explosionEvents[0].distToPlayer).toBeCloseTo(40, 6);
    expect(occludedRocketOut.damageEvents).toHaveLength(1);
    expect(occludedRocketOut.damageEvents[0].direct).toBe(false);
    expect(occludedRocketOut.damageEvents[0].amount).toBe(computeSplashDamage(38, 40, 146));

    const pellet = makeProjectile({
      kind: 'pellet',
      pos: { x: 115, y: 40, z: 0 },
      vel: { x: 10000, y: 0, z: 0 },
      maxAge: 0.7,
      splashRadius: 0,
      directDamage: 12,
      splashDamage: 0,
      radius: 3.5,
      attackerName: 'Scout',
    });

    const directPelletOut = stepProjectilesSim([pellet], DT_200HZ, playerFeet, []);
    expect(directPelletOut.surviving).toHaveLength(0);
    expect(directPelletOut.explosionEvents).toHaveLength(0);
    expect(directPelletOut.damageEvents).toHaveLength(1);
    expect(directPelletOut.damageEvents[0]).toMatchObject({
      amount: 12,
      attackerName: 'Scout',
      direct: true,
      kind: 'pellet',
    });

    const occludedPelletOut = stepProjectilesSim([pellet], DT_200HZ, playerFeet, wallAhead);
    expect(occludedPelletOut.surviving).toHaveLength(0);
    expect(occludedPelletOut.explosionEvents).toHaveLength(0);
    expect(occludedPelletOut.damageEvents).toHaveLength(0);
  });

  test('splash falloff boundaries on world detonation', () => {
    const wall: MapCollider[] = [
      { kind: 'box', minX: 100, maxX: 110, minY: 0, maxY: 160, minZ: -80, maxZ: 80 },
    ];
    const rocket = makeProjectile({
      pos: { x: 95, y: 40, z: 0 },
      vel: { x: 2000, y: 0, z: 0 },
      splashRadius: 100,
      splashDamage: 40,
    });

    const insideOut = stepProjectilesSim([rocket], DT_200HZ, { x: 100, y: 0, z: 99 }, wall);
    expect(insideOut.explosionEvents).toHaveLength(1);
    expect(insideOut.damageEvents).toHaveLength(1);
    expect(insideOut.damageEvents[0].amount).toBe(computeSplashDamage(40, 99, 100));

    const boundaryOut = stepProjectilesSim([rocket], DT_200HZ, { x: 100, y: 0, z: 100 }, wall);
    expect(boundaryOut.explosionEvents).toHaveLength(1);
    expect(boundaryOut.damageEvents).toHaveLength(0);

    const outsideOut = stepProjectilesSim([rocket], DT_200HZ, { x: 100, y: 0, z: 150 }, wall);
    expect(outsideOut.explosionEvents).toHaveLength(1);
    expect(outsideOut.damageEvents).toHaveLength(0);
  });

  test('pipe bounces with exact offset, reflection, damping, and detonates on second hit or expiry', () => {
    const wall: MapCollider[] = [
      { kind: 'box', minX: 100, maxX: 120, minY: 0, maxY: 200, minZ: -100, maxZ: 100 },
    ];
    const pipe = makeProjectile({
      kind: 'pipe',
      pos: { x: 96, y: 60, z: 0 },
      vel: { x: 1000, y: 200, z: 400 },
      gravity: 800,
      maxAge: 1.7,
      splashRadius: 135,
      directDamage: 40,
      splashDamage: 34,
      bouncesLeft: 1,
      radius: 5,
      attackerName: 'Demoman',
    });

    const farPlayer: SimVec3 = { x: -500, y: 0, z: 0 };
    const bounceOut = stepProjectilesSim([pipe], DT_200HZ, farPlayer, wall);
    expect(bounceOut.surviving).toHaveLength(1);
    expect(bounceOut.explosionEvents).toHaveLength(0);
    expect(bounceOut.damageEvents).toHaveLength(0);

    const bounced = bounceOut.surviving[0];
    const preVy = 200 - 800 * DT_200HZ;
    const preSpeed = Math.sqrt(1000 * 1000 + preVy * preVy + 400 * 400);
    const hitDist = (100 - 96) / (1000 / preSpeed);
    const expectedHitY = 60 + (preVy / preSpeed) * hitDist;
    const expectedHitZ = (400 / preSpeed) * hitDist;

    expect(bounced.bouncesLeft).toBe(0);
    expect(bounced.pos.x).toBeCloseTo(100 - PIPE_BOUNCE_OFFSET, 6);
    expect(bounced.pos.y).toBeCloseTo(expectedHitY, 6);
    expect(bounced.pos.z).toBeCloseTo(expectedHitZ, 6);
    expect(bounced.vel.x).toBeCloseTo(
      (1000 - PIPE_BOUNCE_RESTITUTION_FACTOR * 1000) * PIPE_BOUNCE_SPEED_DAMPING,
      6
    );
    expect(bounced.vel.y).toBeCloseTo(preVy * PIPE_BOUNCE_SPEED_DAMPING, 6);
    expect(bounced.vel.z).toBeCloseTo(400 * PIPE_BOUNCE_SPEED_DAMPING, 6);

    const expiringPipe = makeProjectile({
      ...bounced,
      age: 1.7 - DT_200HZ * 0.5,
      pos: { x: 40, y: 40, z: 0 },
    });
    const expiryOut = stepProjectilesSim([expiringPipe], DT_200HZ, { x: 90, y: 0, z: 0 }, []);
    expect(expiryOut.surviving).toHaveLength(0);
    expect(expiryOut.explosionEvents).toHaveLength(1);
    expect(expiryOut.explosionEvents[0].kind).toBe('pipe');
    expect(expiryOut.damageEvents).toHaveLength(1);
    expect(expiryOut.damageEvents[0].direct).toBe(false);
    expect(expiryOut.damageEvents[0].amount).toBe(computeSplashDamage(34, 50, 135));

    const noBouncePipe = makeProjectile({
      ...pipe,
      bouncesLeft: 0,
    });
    const secondHitOut = stepProjectilesSim([noBouncePipe], DT_200HZ, farPlayer, wall);
    expect(secondHitOut.surviving).toHaveLength(0);
    expect(secondHitOut.explosionEvents).toHaveLength(1);
    expect(secondHitOut.explosionEvents[0].pos.x).toBeCloseTo(100, 6);
  });

  test('sticky attaches to wall, waits while unarmed, and detonates on armed proximity or maxAge', () => {
    const wall: MapCollider[] = [
      { kind: 'box', minX: 100, maxX: 120, minY: 0, maxY: 200, minZ: -100, maxZ: 100 },
    ];
    const sticky = makeProjectile({
      kind: 'sticky',
      pos: { x: 96, y: 40, z: 0 },
      vel: { x: 1000, y: 0, z: 0 },
      gravity: 0,
      maxAge: 3.4,
      splashRadius: 145,
      directDamage: 36,
      splashDamage: 36,
      bouncesLeft: 0,
      stuck: false,
      armTime: 0.7,
      radius: 5,
      attackerName: 'Demoman',
    });

    const nearPlayer: SimVec3 = { x: 80, y: 0, z: 0 };
    const stickOut = stepProjectilesSim([sticky], DT_200HZ, { x: -400, y: 0, z: 0 }, wall);
    expect(stickOut.surviving).toHaveLength(1);
    expect(stickOut.explosionEvents).toHaveLength(0);
    const stuck = stickOut.surviving[0];
    expect(stuck.stuck).toBe(true);
    expect(stuck.vel).toEqual({ x: 0, y: 0, z: 0 });
    expect(stuck.pos.x).toBeCloseTo(100 - STICKY_SURFACE_OFFSET, 6);
    expect(stuck.pos.y).toBeCloseTo(40, 6);

    const unarmedTicks = Math.floor(0.7 / DT_200HZ) - 2;
    let current = [stuck];
    for (let i = 0; i < unarmedTicks; i++) {
      const out = stepProjectilesSim(current, DT_200HZ, nearPlayer, wall);
      expect(out.surviving).toHaveLength(1);
      expect(out.explosionEvents).toHaveLength(0);
      expect(out.damageEvents).toHaveLength(0);
      current = out.surviving;
    }

    const armedOutsideDist = Math.sqrt(145 * 145 * STICKY_PROXIMITY_SQ_SCALE) + 2;
    const outsidePlayer: SimVec3 = { x: stuck.pos.x - armedOutsideDist, y: 0, z: 0 };
    for (let i = 0; i < 5; i++) {
      const out = stepProjectilesSim(current, DT_200HZ, outsidePlayer, wall);
      expect(out.surviving).toHaveLength(1);
      expect(out.explosionEvents).toHaveLength(0);
      current = out.surviving;
    }
    expect(current[0].age).toBeGreaterThanOrEqual(0.7);

    const detonateOut = stepProjectilesSim(current, DT_200HZ, nearPlayer, wall);
    expect(detonateOut.surviving).toHaveLength(0);
    expect(detonateOut.explosionEvents).toHaveLength(1);
    expect(detonateOut.explosionEvents[0].kind).toBe('sticky');
    expect(detonateOut.damageEvents).toHaveLength(1);
    expect(detonateOut.damageEvents[0].direct).toBe(false);
    const expectedDist = Math.abs(nearPlayer.x - stuck.pos.x);
    expect(detonateOut.damageEvents[0].amount).toBe(computeSplashDamage(36, expectedDist, 145));

    const expiringSticky = makeProjectile({
      ...stuck,
      age: 3.4 - DT_200HZ * 0.5,
    });
    const expiryOut = stepProjectilesSim([expiringSticky], DT_200HZ, outsidePlayer, wall);
    expect(expiryOut.surviving).toHaveLength(0);
    expect(expiryOut.explosionEvents).toHaveLength(1);
    expect(expiryOut.damageEvents).toHaveLength(1);
  });

  test('maxAge expiry removes non-explosives and rockets without detonation', () => {
    const kinds: ProjectileKind[] = ['flame', 'pellet', 'bullet', 'pistol', 'syringe', 'rocket'];
    const projectiles = kinds.map((kind) =>
      makeProjectile({
        kind,
        age: 0.999,
        maxAge: 1.0,
        pos: { x: 0, y: 40, z: 0 },
        vel: { x: 500, y: 0, z: 0 },
        splashRadius: kind === 'rocket' ? 146 : 0,
        splashDamage: kind === 'rocket' ? 38 : 0,
      })
    );

    const out = stepProjectilesSim(projectiles, DT_200HZ, { x: 0, y: 0, z: 0 }, []);
    expect(out.surviving).toHaveLength(0);
    expect(out.explosionEvents).toHaveLength(0);
    expect(out.damageEvents).toHaveLength(0);
  });

  test('handles floor bounce, zero-dt, stationary stepDist guard, rising flame, and surviving order', () => {
    const floorPipe = makeProjectile({
      kind: 'pipe',
      pos: { x: 0, y: 2, z: 0 },
      vel: { x: 200, y: -600, z: 0 },
      gravity: 800,
      bouncesLeft: 1,
      radius: 5,
      splashRadius: 135,
      splashDamage: 34,
    });
    const floorOut = stepProjectilesSim([floorPipe], DT_200HZ, { x: -400, y: 0, z: 0 }, []);
    expect(floorOut.surviving).toHaveLength(1);
    expect(floorOut.surviving[0].bouncesLeft).toBe(0);
    expect(floorOut.surviving[0].pos.y).toBeCloseTo(PIPE_BOUNCE_OFFSET, 6);
    expect(floorOut.surviving[0].vel.y).toBeGreaterThan(0);

    const stationary = makeProjectile({
      kind: 'bullet',
      pos: { x: 10, y: 40, z: 0 },
      vel: { x: 0, y: 0, z: 0 },
      splashRadius: 0,
      directDamage: 8,
    });
    const zeroDtOut = stepProjectilesSim([stationary], 0, { x: 10, y: 0, z: 0 }, []);
    expect(zeroDtOut.surviving).toHaveLength(1);
    expect(zeroDtOut.surviving[0].pos).toEqual({ x: 10, y: 40, z: 0 });
    expect(zeroDtOut.damageEvents).toHaveLength(0);

    const risingFlame = makeProjectile({
      kind: 'flame',
      pos: { x: 0, y: 40, z: 0 },
      vel: { x: 620, y: 0, z: 0 },
      gravity: -35,
      maxAge: 0.44,
      splashRadius: 0,
      directDamage: 7,
      radius: 12,
      attackerName: 'Pyro',
    });
    const middleExpired = makeProjectile({
      kind: 'pistol',
      age: 0.749,
      maxAge: 0.75,
      pos: { x: -50, y: 40, z: 0 },
      vel: { x: 1000, y: 0, z: 0 },
      splashRadius: 0,
      directDamage: 10,
      attackerName: 'Scout',
    });
    const trailingSyringe = makeProjectile({
      kind: 'syringe',
      pos: { x: -100, y: 40, z: 0 },
      vel: { x: 900, y: 0, z: 0 },
      gravity: 300,
      maxAge: 1.3,
      splashRadius: 0,
      directDamage: 9,
      radius: 3.2,
      attackerName: 'Medic',
    });
    const orderOut = stepProjectilesSim(
      [risingFlame, middleExpired, trailingSyringe],
      DT_200HZ,
      { x: 500, y: 0, z: 0 },
      []
    );
    expect(orderOut.surviving.map((p) => p.kind)).toEqual(['flame', 'syringe']);
    expect(orderOut.surviving[0].vel.y).toBeCloseTo(35 * DT_200HZ, 9);
    expect(orderOut.surviving[1].vel.y).toBeCloseTo(-300 * DT_200HZ, 9);
  });

  test('does not mutate inputs and validates dt, playerFeetPos, and snapshots with RangeError', () => {
    const original = makeProjectile({
      pos: { x: 10, y: 40, z: 5 },
      vel: { x: 400, y: 20, z: -100 },
      gravity: 800,
    });
    const frozenCopy = JSON.parse(JSON.stringify(original));
    const list = [original];
    const out = stepProjectilesSim(list, DT_200HZ, { x: 500, y: 0, z: 0 }, []);
    expect(list).toHaveLength(1);
    expect(original).toEqual(frozenCopy);
    expect(out.surviving[0]).not.toBe(original);
    expect(out.surviving[0].pos).not.toBe(original.pos);
    expect(out.surviving[0].vel).not.toBe(original.vel);

    expect(() => stepProjectilesSim(list, -0.001, { x: 0, y: 0, z: 0 }, [])).toThrow(RangeError);
    expect(() => stepProjectilesSim(list, Number.NaN, { x: 0, y: 0, z: 0 }, [])).toThrow(RangeError);
    expect(() => stepProjectilesSim(list, Number.POSITIVE_INFINITY, { x: 0, y: 0, z: 0 }, [])).toThrow(
      RangeError
    );
    expect(() =>
      stepProjectilesSim(list, DT_200HZ, { x: Number.NaN, y: 0, z: 0 }, [])
    ).toThrow(RangeError);

    const snap = captureProjectileSnapshot(list);
    snap[0].pos.x = 9999;
    expect(original.pos.x).toBe(10);
    const restored = restoreProjectileSnapshot(captureProjectileSnapshot(list));
    expect(restored).toEqual(list);
    expect(restored[0]).not.toBe(list[0]);

    const invalidCases: unknown[] = [
      [{ ...original, pos: { x: Number.NaN, y: 0, z: 0 } }],
      [{ ...original, vel: { x: 0, y: Number.POSITIVE_INFINITY, z: 0 } }],
      [{ ...original, age: -0.1 }],
      [{ ...original, maxAge: 0 }],
      [{ ...original, maxAge: Number.NaN }],
      [{ ...original, radius: -1 }],
      [{ ...original, splashRadius: -5 }],
      [{ ...original, bouncesLeft: -1 }],
      [{ ...original, bouncesLeft: 1.5 }],
      [{ ...original, armTime: -0.2 }],
      [{ ...original, directDamage: -10 }],
      [{ ...original, splashDamage: Number.NaN }],
      [{ ...original, gravity: Number.NEGATIVE_INFINITY }],
      [{ ...original, kind: 'laser' }],
      [{ ...original, stuck: 'yes' }],
      [{ ...original, attackerName: 42 }],
    ];

    for (const bad of invalidCases) {
      expect(() => captureProjectileSnapshot(bad as SimProjectile[])).toThrow(RangeError);
      expect(() => restoreProjectileSnapshot(bad as SimProjectile[])).toThrow(RangeError);
    }
  });
});

describe('200 Hz continuous vs snapshot-restore parity', () => {
  const kindArb = fc.constantFrom<ProjectileKind>(
    'rocket',
    'pipe',
    'sticky',
    'flame',
    'pellet',
    'bullet',
    'pistol',
    'syringe'
  );

  const projectileArb = fc
    .record({
      kind: kindArb,
      x: fc.integer({ min: -260, max: 110 }),
      y: fc.integer({ min: 15, max: 140 }),
      z: fc.integer({ min: -100, max: 100 }),
      vx: fc.integer({ min: -900, max: 1200 }),
      vy: fc.integer({ min: -400, max: 500 }),
      vz: fc.integer({ min: -600, max: 600 }),
      ageTicks: fc.integer({ min: 0, max: 30 }),
    })
    .map((r): SimProjectile => {
      const isPipe = r.kind === 'pipe';
      const isSticky = r.kind === 'sticky';
      const isRocket = r.kind === 'rocket';
      const isFlame = r.kind === 'flame';
      const isSyringe = r.kind === 'syringe';
      return {
        kind: r.kind,
        pos: { x: r.x, y: r.y, z: r.z },
        vel: { x: r.vx, y: r.vy, z: r.vz },
        age: r.ageTicks * DT_200HZ,
        maxAge: isFlame ? 0.44 : isPipe ? 1.7 : isSticky ? 3.4 : isRocket ? 3.6 : 0.85,
        gravity: isPipe || isSticky ? 800 : isSyringe ? 320 : isFlame ? -35 : 0,
        splashRadius: isRocket ? 146 : isPipe ? 135 : isSticky ? 145 : 0,
        directDamage: isRocket ? 42 : isPipe ? 38 : isSticky ? 36 : isFlame ? 7 : 12,
        splashDamage: isRocket ? 36 : isPipe ? 34 : isSticky ? 36 : 0,
        bouncesLeft: isPipe ? 1 : 0,
        stuck: false,
        armTime: isSticky ? 0.7 : 0,
        attackerName: `Bot-${r.kind}`,
        radius: isFlame ? 12 : isRocket ? 5.5 : isPipe || isSticky ? 5 : 3.5,
      };
    });

  test('fast-check randomized multi-projectile trajectories match across mid-flight snapshot restore', () => {
    fc.assert(
      fc.property(
        fc.array(projectileArb, { minLength: 1, maxLength: 6 }),
        fc.integer({ min: 20, max: 160 }),
        fc.integer({ min: 1, max: 159 }),
        fc.integer({ min: -160, max: 220 }),
        fc.integer({ min: -90, max: 90 }),
        (projectiles, totalTicks, rawSplit, playerX, playerZ) => {
          const splitTick = (rawSplit % (totalTicks - 1)) + 1;
          const playerAtTick = (tick: number): SimVec3 => ({
            x: playerX + Math.sin(tick * 0.05) * 35,
            y: 0,
            z: playerZ + Math.cos(tick * 0.04) * 25,
          });

          const continuous = runTicks(
            stepProjectilesSim,
            projectiles,
            totalTicks,
            playerAtTick,
            ARENA_COLLIDERS
          );

          const firstHalf = runTicks(
            stepProjectilesSim,
            projectiles,
            splitTick,
            playerAtTick,
            ARENA_COLLIDERS
          );
          const serialized = JSON.stringify(captureProjectileSnapshot(firstHalf.surviving));
          const restored = restoreProjectileSnapshot(JSON.parse(serialized));
          const secondHalf = runTicks(
            stepProjectilesSim,
            restored,
            totalTicks - splitTick,
            playerAtTick,
            ARENA_COLLIDERS,
            splitTick
          );

          expect(secondHalf.surviving).toEqual(continuous.surviving);
          expect([...firstHalf.damageEvents, ...secondHalf.damageEvents]).toEqual(
            continuous.damageEvents
          );
          expect([...firstHalf.explosionEvents, ...secondHalf.explosionEvents]).toEqual(
            continuous.explosionEvents
          );
        }
      ),
      FC_OPTIONS
    );
  });

  test('fast-check mid-bounce pipe and mid-sticky snapshot restores match continuous stepping', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 55, max: 105 }),
        fc.integer({ min: 25, max: 110 }),
        fc.integer({ min: 500, max: 1100 }),
        fc.integer({ min: -150, max: 250 }),
        fc.integer({ min: 5, max: 140 }),
        (startX, startY, vx, vy, splitOffset) => {
          const pipe = makeProjectile({
            kind: 'pipe',
            pos: { x: startX, y: startY, z: 0 },
            vel: { x: vx, y: vy, z: 60 },
            gravity: 800,
            maxAge: 1.7,
            splashRadius: 135,
            directDamage: 40,
            splashDamage: 34,
            bouncesLeft: 1,
            radius: 5,
            attackerName: 'Demoman',
          });
          const sticky = makeProjectile({
            kind: 'sticky',
            pos: { x: startX, y: startY, z: -20 },
            vel: { x: vx, y: vy * 0.5, z: 0 },
            gravity: 800,
            maxAge: 3.4,
            splashRadius: 145,
            directDamage: 36,
            splashDamage: 36,
            bouncesLeft: 0,
            stuck: false,
            armTime: 0.7,
            radius: 5,
            attackerName: 'Demoman',
          });

          const totalTicks = 220;
          const splitTick = Math.min(totalTicks - 1, splitOffset);
          const playerAtTick = (tick: number): SimVec3 => ({
            x: tick < 150 ? -250 : 60,
            y: 0,
            z: -20,
          });

          const continuous = runTicks(
            stepProjectilesSim,
            [pipe, sticky],
            totalTicks,
            playerAtTick,
            ARENA_COLLIDERS
          );
          const firstHalf = runTicks(
            stepProjectilesSim,
            [pipe, sticky],
            splitTick,
            playerAtTick,
            ARENA_COLLIDERS
          );
          const restored = restoreProjectileSnapshot(
            JSON.parse(JSON.stringify(captureProjectileSnapshot(firstHalf.surviving)))
          );
          const secondHalf = runTicks(
            stepProjectilesSim,
            restored,
            totalTicks - splitTick,
            playerAtTick,
            ARENA_COLLIDERS,
            splitTick
          );

          expect(secondHalf.surviving).toEqual(continuous.surviving);
          expect([...firstHalf.damageEvents, ...secondHalf.damageEvents]).toEqual(
            continuous.damageEvents
          );
          expect([...firstHalf.explosionEvents, ...secondHalf.explosionEvents]).toEqual(
            continuous.explosionEvents
          );
        }
      ),
      FC_OPTIONS
    );
  });
});

describe('isolated JS vs shipped WASM raycast parity', () => {
  function assertTraceParity(jsTrace: TrajectoryTrace, wasmTrace: TrajectoryTrace): void {
    expect(wasmTrace.surviving).toHaveLength(jsTrace.surviving.length);
    for (let i = 0; i < jsTrace.surviving.length; i++) {
      const a = jsTrace.surviving[i];
      const b = wasmTrace.surviving[i];
      expect(b.kind).toBe(a.kind);
      expect(b.stuck).toBe(a.stuck);
      expect(b.bouncesLeft).toBe(a.bouncesLeft);
      expect(b.age).toBeCloseTo(a.age, 9);
      expect(b.pos.x).toBeCloseTo(a.pos.x, 3);
      expect(b.pos.y).toBeCloseTo(a.pos.y, 3);
      expect(b.pos.z).toBeCloseTo(a.pos.z, 3);
      expect(b.vel.x).toBeCloseTo(a.vel.x, 3);
      expect(b.vel.y).toBeCloseTo(a.vel.y, 3);
      expect(b.vel.z).toBeCloseTo(a.vel.z, 3);
    }

    expect(wasmTrace.explosionEvents).toHaveLength(jsTrace.explosionEvents.length);
    for (let i = 0; i < jsTrace.explosionEvents.length; i++) {
      const a = jsTrace.explosionEvents[i];
      const b = wasmTrace.explosionEvents[i];
      expect(b.tick).toBe(a.tick);
      expect(b.event.kind).toBe(a.event.kind);
      expect(b.event.attackerName).toBe(a.event.attackerName);
      expect(b.event.radius).toBe(a.event.radius);
      expect(b.event.pos.x).toBeCloseTo(a.event.pos.x, 3);
      expect(b.event.pos.y).toBeCloseTo(a.event.pos.y, 3);
      expect(b.event.pos.z).toBeCloseTo(a.event.pos.z, 3);
      expect(b.event.distToPlayer).toBeCloseTo(a.event.distToPlayer, 3);
    }

    expect(wasmTrace.damageEvents).toHaveLength(jsTrace.damageEvents.length);
    for (let i = 0; i < jsTrace.damageEvents.length; i++) {
      const a = jsTrace.damageEvents[i];
      const b = wasmTrace.damageEvents[i];
      expect(b.tick).toBe(a.tick);
      expect(b.event.kind).toBe(a.event.kind);
      expect(b.event.direct).toBe(a.event.direct);
      expect(b.event.attackerName).toBe(a.event.attackerName);
      expect(b.event.amount).toBe(a.event.amount);
      expect(b.event.sourcePos.x).toBeCloseTo(a.event.sourcePos.x, 3);
      expect(b.event.sourcePos.y).toBeCloseTo(a.event.sourcePos.y, 3);
      expect(b.event.sourcePos.z).toBeCloseTo(a.event.sourcePos.z, 3);
    }
  }

  test('matches between pure JS (!isSimWasmActive) and shipped heavysim_sim.wasm on world-impact, pipe-bounce, and sticky-stick fixtures', async () => {
    const wasmBytes = readFileSync(resolve(process.cwd(), 'public/wasm/heavysim_sim.wasm'));
    const parityColliders: MapCollider[] = [
      { kind: 'box', minX: 120, maxX: 140, minY: 0, maxY: 160, minZ: -120, maxZ: 120 },
      {
        kind: 'ramp',
        minX: -180,
        maxX: -60,
        minZ: -80,
        maxZ: 80,
        baseY: -4,
        lowY: 0,
        highY: 60,
        uphillDir: '+x',
      },
    ];

    const worldImpactFixture: SimProjectile[] = [
      makeProjectile({
        kind: 'rocket',
        pos: { x: 40, y: 40, z: 0 },
        vel: { x: 1100, y: 0, z: 0 },
        splashRadius: 146,
        directDamage: 44,
        splashDamage: 38,
      }),
      makeProjectile({
        kind: 'rocket',
        pos: { x: -130, y: 90, z: 0 },
        vel: { x: 0, y: -900, z: 0 },
        splashRadius: 146,
        directDamage: 44,
        splashDamage: 38,
      }),
    ];

    const pipeBounceFixture: SimProjectile[] = [
      makeProjectile({
        kind: 'pipe',
        pos: { x: 60, y: 70, z: 10 },
        vel: { x: 900, y: 120, z: 80 },
        gravity: 800,
        maxAge: 1.7,
        splashRadius: 135,
        directDamage: 40,
        splashDamage: 34,
        bouncesLeft: 1,
        radius: 5,
        attackerName: 'Demoman',
      }),
      makeProjectile({
        kind: 'pipe',
        pos: { x: -120, y: 100, z: 0 },
        vel: { x: 80, y: -500, z: 40 },
        gravity: 800,
        maxAge: 1.7,
        splashRadius: 135,
        directDamage: 40,
        splashDamage: 34,
        bouncesLeft: 1,
        radius: 5,
        attackerName: 'Demoman',
      }),
      makeProjectile({
        kind: 'pipe',
        pos: { x: 0, y: 30, z: -40 },
        vel: { x: 180, y: -400, z: 0 },
        gravity: 800,
        maxAge: 1.7,
        splashRadius: 135,
        directDamage: 40,
        splashDamage: 34,
        bouncesLeft: 1,
        radius: 5,
        attackerName: 'Demoman',
      }),
    ];

    const stickyStickFixture: SimProjectile[] = [
      makeProjectile({
        kind: 'sticky',
        pos: { x: 70, y: 45, z: 0 },
        vel: { x: 850, y: 60, z: 0 },
        gravity: 800,
        maxAge: 3.4,
        splashRadius: 145,
        directDamage: 36,
        splashDamage: 36,
        bouncesLeft: 0,
        stuck: false,
        armTime: 0.7,
        radius: 5,
        attackerName: 'Demoman',
      }),
      makeProjectile({
        kind: 'sticky',
        pos: { x: -115, y: 80, z: 10 },
        vel: { x: 0, y: -650, z: 0 },
        gravity: 800,
        maxAge: 3.4,
        splashRadius: 145,
        directDamage: 36,
        splashDamage: 36,
        bouncesLeft: 0,
        stuck: false,
        armTime: 0.7,
        radius: 5,
        attackerName: 'Demoman',
      }),
    ];

    const impactPlayer = (): SimVec3 => ({ x: 90, y: 0, z: 0 });
    const bouncePlayer = (): SimVec3 => ({ x: 20, y: 0, z: 10 });
    const stickyPlayer = (tick: number): SimVec3 =>
      tick < 155 ? { x: -400, y: 0, z: 0 } : { x: 85, y: 0, z: 0 };

    vi.resetModules();
    const jsWasmMod = await import('../src/engine/simWasm');
    const jsSimMod = await import('../src/enemies/projectileSim');
    expect(jsWasmMod.isSimWasmActive()).toBe(false);

    const jsImpact = runTicks(
      jsSimMod.stepProjectilesSim,
      worldImpactFixture,
      40,
      impactPlayer,
      parityColliders
    );
    const jsBounce = runTicks(
      jsSimMod.stepProjectilesSim,
      pipeBounceFixture,
      360,
      bouncePlayer,
      parityColliders
    );
    const jsSticky = runTicks(
      jsSimMod.stepProjectilesSim,
      stickyStickFixture,
      180,
      stickyPlayer,
      parityColliders
    );

    expect(jsImpact.explosionEvents.length).toBe(2);
    expect(jsImpact.damageEvents.length).toBe(1);
    expect(jsBounce.explosionEvents.length).toBe(3);
    expect(jsSticky.explosionEvents.length).toBe(1);
    expect(jsSticky.surviving).toHaveLength(1);
    expect(jsSticky.surviving[0].stuck).toBe(true);

    vi.resetModules();
    const wasmMod = await import('../src/engine/simWasm');
    const wasmSimMod = await import('../src/enemies/projectileSim');
    expect(wasmMod.isSimWasmActive()).toBe(false);

    const initialized = await wasmMod.initSimWasmFromBytes(wasmBytes);
    expect(initialized).toBe(true);

    const probeBox: MapCollider = {
      kind: 'box',
      minX: 20,
      maxX: 30,
      minY: 0,
      maxY: 100,
      minZ: -50,
      maxZ: 50,
    };
    const probeColliders: MapCollider[] = [probeBox];
    wasmMod.syncWorldColliders(probeColliders);
    expect(wasmMod.isSimWasmActive()).toBe(true);

    probeBox.minX = 500;
    probeBox.maxX = 510;
    const probeRocket = makeProjectile({
      pos: { x: 15, y: 40, z: 0 },
      vel: { x: 2000, y: 0, z: 0 },
      splashRadius: 100,
    });
    const wasmProbeHit = wasmSimMod.stepProjectilesSim(
      [probeRocket],
      DT_200HZ,
      { x: -300, y: 0, z: 0 },
      probeColliders
    );
    const jsFallbackMiss = wasmSimMod.stepProjectilesSim(
      [probeRocket],
      DT_200HZ,
      { x: -300, y: 0, z: 0 },
      [...probeColliders]
    );
    expect(wasmProbeHit.explosionEvents).toHaveLength(1);
    expect(wasmProbeHit.explosionEvents[0].pos.x).toBeCloseTo(20, 4);
    expect(jsFallbackMiss.explosionEvents).toHaveLength(0);
    expect(jsFallbackMiss.surviving).toHaveLength(1);

    wasmMod.syncWorldColliders(parityColliders);
    expect(wasmMod.isSimWasmActive()).toBe(true);

    const wasmImpact = runTicks(
      wasmSimMod.stepProjectilesSim,
      worldImpactFixture,
      40,
      impactPlayer,
      parityColliders
    );
    const wasmBounce = runTicks(
      wasmSimMod.stepProjectilesSim,
      pipeBounceFixture,
      360,
      bouncePlayer,
      parityColliders
    );
    const wasmSticky = runTicks(
      wasmSimMod.stepProjectilesSim,
      stickyStickFixture,
      180,
      stickyPlayer,
      parityColliders
    );

    assertTraceParity(jsImpact, wasmImpact);
    assertTraceParity(jsBounce, wasmBounce);
    assertTraceParity(jsSticky, wasmSticky);
  });
});
