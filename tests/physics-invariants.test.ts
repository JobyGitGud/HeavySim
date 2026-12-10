import * as fc from 'fast-check';
import { Vector3 } from 'three';
import { assert, expect, test } from 'vitest';
import { TF2 } from '../src/constants/tf2';
import { PlayerPhysics, type PlayerMoveInput } from '../src/engine/physics';
import type { MapCollider } from '../src/types';
import { MinigunController } from '../src/weapons/minigun';

const options = { numRuns: 150, seed: 141821 };
const dt = 1 / 200;
const hw = TF2.PLAYER_HALF_WIDTH;
const still: PlayerMoveInput = { forward: 0, right: 0, crouch: false, jumpHeld: false, jumpPressed: false };
const jump = { ...still, jumpHeld: true, jumpPressed: true };
const arena: MapCollider[] = [
  { kind: 'box', minX: -2000, maxX: 2000, minY: -64, maxY: 0, minZ: -2000, maxZ: 2000 },
  { kind: 'ramp', minX: 40, maxX: 168, baseY: -2, lowY: 0, highY: 48, minZ: -80, maxZ: 80, uphillDir: '+x' },
  { kind: 'box', minX: 200, maxX: 220, minY: 0, maxY: 256, minZ: -120, maxZ: 120 },
];

function playerAt(x = 0, y = 0, z = 0) {
  const player = new PlayerPhysics();
  player.reset({ x, y, z, facingYaw: 0 });
  player.update(dt, still, 0, false, arena);
  return player;
}

function rampHeight(x: number, z: number) {
  return x + hw > 40.01 && x - hw < 167.99 && Math.abs(z) - hw < 79.99
    ? Math.min(128, x + hw - 40) * (48 / 128)
    : 0;
}

test('revved movement climbs the ramp and adheres to its surface', () => {
  fc.assert(fc.property(fc.integer({ min: -10, max: 10 }), fc.integer({ min: -45, max: 45 }),
    fc.integer({ min: -10, max: 10 }), (x, z, heading) => {
      const player = playerAt(x, 0, z);
      const yaw = -Math.PI / 2 + heading / 100;
      const climb = { ...still, forward: 1 };
      for (let i = 0; i < 300; i++) {
        player.update(dt, climb, yaw, true, arena);
        assert(player.isGrounded, 'Revved player lost ramp contact');
        assert(Math.abs(player.pos.y - rampHeight(player.pos.x, player.pos.z)) < 1e-7, 'Feet left the ramp surface');
      }
      expect(player.pos.y).toBe(48);
    }), options);
});

test('full rev blocks grounded jumps while a fresh rev keeps jump-rev available', () => {
  fc.assert(fc.property(fc.integer({ min: 0, max: 12 }), fc.integer({ min: 1, max: 35 }),
    (freshTicks, airTicks) => {
      const gun = new MinigunController();
      const player = playerAt();
      const move = (input: PlayerMoveInput) =>
        player.update(dt, input, 0, gun.isRevved(), arena, gun.canStartJumpRev());
      for (let i = 0; i < freshTicks; i++) gun.update(dt, false, true);
      expect(move(jump).jumped).toBe(true);
      for (let i = 0; i < airTicks; i++) {
        gun.update(dt, false, true);
        expect(move(jump).jumped).toBe(false);
        expect(player.isGrounded).toBe(false);
        expect(player.pos.y).toBeGreaterThan(0);
      }
      for (let i = 0; i < 200; i++) {
        gun.update(dt, false, true);
        move(still);
      }
      expect(gun.spinProgress).toBe(1);
      expect(player.isGrounded).toBe(true);
      expect(move(jump).jumped).toBe(false);
      expect(player.isGrounded).toBe(true);
    }), options);
});

test('airborne tuck preserves eye position and standing clears the floor', () => {
  fc.assert(fc.property(fc.integer({ min: 1, max: 110 }), fc.integer({ min: -60, max: 60 }),
    (airTicks, z) => {
      const player = playerAt(-100, 0, z);
      player.update(dt, jump, 0, false, arena);
      for (let i = 0; i < airTicks; i++) player.update(dt, still, 0, false, arena);
      const feet = player.pos.y;
      const eye = player.getEyePosition().y;
      player.update(dt, { ...still, crouch: true }, 0, false, arena);
      expect(player.pos.y - feet).toBeGreaterThan(18);
      expect(Math.abs(player.getEyePosition().y - eye)).toBeLessThan(2);
      for (let i = 0; i < 40; i++) player.update(dt, { ...still, crouch: true }, 0, false, arena);
      player.update(dt, still, 0, false, arena);
      expect(player.isCrouching).toBe(false);
      expect(player.pos.y).toBeGreaterThanOrEqual(0);
      for (let i = 0; i < 120; i++) player.update(dt, still, 0, false, arena);
      expect(player.pos.y).toBe(0);
      expect(player.isGrounded).toBe(true);
    }), options);
});

test('player commands preserve finite motion, floor contact, eye bounds and speed', () => {
  type Model = { speedSquared: number };
  const steps = fc.record({
    forward: fc.integer({ min: -1, max: 1 }), right: fc.integer({ min: -1, max: 1 }),
    yaw: fc.integer({ min: -314, max: 314 }), revved: fc.boolean(), crouch: fc.boolean(),
    jumpPressed: fc.boolean(), jumpHeld: fc.boolean(), walk: fc.boolean(),
    ticks: fc.integer({ min: 1, max: 10 }),
    impulse: fc.option(fc.tuple(fc.integer({ min: -25, max: 25 }), fc.integer({ min: -120, max: 220 }),
      fc.integer({ min: -25, max: 25 })), { nil: undefined }),
  }).map((step): fc.Command<Model, PlayerPhysics> => ({
    check: () => true,
    run(model, player) {
      if (step.impulse) {
        const [x, y, z] = step.impulse;
        player.applyImpulse(new Vector3(x, y, z));
        model.speedSquared = (Math.sqrt(model.speedSquared) + Math.hypot(x, z)) ** 2;
      }
      const frame = { ...step };
      for (let i = 0; i < step.ticks; i++) {
        player.update(dt, frame, step.yaw / 100, step.revved, arena);
        frame.jumpPressed = false;
        model.speedSquared += 2 * TF2.SPEED_WALK * TF2.ACCELERATE * TF2.SPEED_WALK * dt;
        const { x, y, z } = player.pos;
        const onRamp = Math.abs(y - rampHeight(x, z)) <= 1e-7;
        const onWall = x + hw > 200.01 && x - hw < 219.99 && Math.abs(z) - hw < 119.99 && y === 256;
        assert([x, y, z, player.vel.x, player.vel.y, player.vel.z].every(Number.isFinite), 'Motion is non-finite');
        assert(y >= -0.05, 'Feet penetrated the arena floor');
        assert(player.eyeHeight >= TF2.PLAYER_EYE_CROUCH - 0.1 &&
          player.eyeHeight <= TF2.PLAYER_EYE_STAND + 0.1, 'Eye height left the movement hull bounds');
        assert(player.getHorizontalSpeed() <= Math.sqrt(model.speedSquared) + 1e-7, 'Exceeded the motion energy bound');
        assert(player.isGrounded === ((y === 0 || onRamp || onWall) && player.vel.y === 0), 'Grounded state disagrees with contact');
      }
    },
    toString: () => JSON.stringify(step),
  }));
  fc.assert(fc.property(fc.commands([steps], { maxCommands: 60, size: 'max' }), steps, (commands, tail) => {
    const prefix = [...commands];
    fc.modelRun(() => ({ model: { speedSquared: 0 }, real: playerAt() }),
      [...prefix, ...Array.from({ length: 60 - prefix.length }, () => tail)]);
  }), options);
});
