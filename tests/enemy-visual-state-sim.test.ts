import * as fc from 'fast-check';
import { describe, expect, test } from 'vitest';
import { TF2 } from '../src/constants/tf2';
import {
  CONTACT_SHADOW_MAX_HEIGHT,
  DEATH_DURATION,
  FEET_TURN_IN_PLACE_RAD,
  STUCK_CHECK_INTERVAL_SEC,
  STUCK_HOP_VELOCITY,
  computeContactShadowParams,
  lerpAngleShortestArc,
  projectVelocityToFeetLocal,
  stepDyingEnemySim,
  stepEnemyStuckDetector,
  stepEnemyYawAndFeetTracking,
  wrapAngleRad,
  type DyingEnemyState,
  type EnemyStuckDetectorState,
} from '../src/enemies/enemyVisualStateSim';

const FC_OPTIONS = { numRuns: 200, seed: 20261227 };

describe('enemyVisualStateSim constants', () => {
  test('match enemyManager constants', () => {
    expect(DEATH_DURATION).toBe(0.65);
    expect(CONTACT_SHADOW_MAX_HEIGHT).toBe(180);
    expect(FEET_TURN_IN_PLACE_RAD).toBe(0.84);
    expect(STUCK_CHECK_INTERVAL_SEC).toBe(0.45);
    expect(STUCK_HOP_VELOCITY).toBe(265);
  });
});

describe('wrapAngleRad and lerpAngleShortestArc', () => {
  test('handles exact PI boundaries, zero normalization, and giant angles', () => {
    expect(wrapAngleRad(0)).toBe(0);
    expect(Object.is(wrapAngleRad(-0), 0)).toBe(true);
    expect(wrapAngleRad(Math.PI)).toBe(Math.PI);
    expect(wrapAngleRad(-Math.PI)).toBe(Math.PI);
    expect(wrapAngleRad(3 * Math.PI)).toBeCloseTo(Math.PI, 12);
    expect(wrapAngleRad(-3 * Math.PI)).toBeCloseTo(Math.PI, 12);
    expect(wrapAngleRad(2 * Math.PI)).toBeCloseTo(0, 12);

    const posHuge = wrapAngleRad(1e6);
    const negHuge = wrapAngleRad(-1e6);
    expect(posHuge).toBeGreaterThan(-Math.PI);
    expect(posHuge).toBeLessThanOrEqual(Math.PI);
    expect(negHuge).toBeGreaterThan(-Math.PI);
    expect(negHuge).toBeLessThanOrEqual(Math.PI);
    expect(Math.sin(posHuge)).toBeCloseTo(Math.sin(1e6), 9);
    expect(Math.cos(posHuge)).toBeCloseTo(Math.cos(1e6), 9);
    expect(Math.sin(negHuge)).toBeCloseTo(Math.sin(-1e6), 9);
    expect(Math.cos(negHuge)).toBeCloseTo(Math.cos(-1e6), 9);
  });

  test('interpolates across the -PI/PI seam via shortest arc and clamps alpha', () => {
    const a = Math.PI - 0.1;
    const b = -Math.PI + 0.1;
    expect(lerpAngleShortestArc(a, b, 0.5)).toBeCloseTo(Math.PI, 12);
    expect(lerpAngleShortestArc(b, a, 0.5)).toBeCloseTo(Math.PI, 12);
    expect(lerpAngleShortestArc(a, b, 0.25)).toBeCloseTo(Math.PI - 0.05, 12);
    expect(lerpAngleShortestArc(a, b, 0.75)).toBeCloseTo(-Math.PI + 0.05, 12);
    expect(lerpAngleShortestArc(a, b, -2)).toBeCloseTo(a, 12);
    expect(lerpAngleShortestArc(a, b, 3)).toBeCloseTo(b, 12);
  });

  test('fast-check range, idempotence, and shortest-arc midpoint across giant angles', () => {
    const giantAngle = fc.double({ min: -1e6, max: 1e6, noNaN: true });
    const alphaArb = fc.double({ min: -2, max: 3, noNaN: true });

    fc.assert(
      fc.property(giantAngle, (rad) => {
        const wrapped = wrapAngleRad(rad);
        expect(Number.isFinite(wrapped)).toBe(true);
        expect(wrapped).toBeGreaterThan(-Math.PI);
        expect(wrapped).toBeLessThanOrEqual(Math.PI);
        expect(wrapAngleRad(wrapped)).toBe(wrapped);
        expect(Math.sin(wrapped)).toBeCloseTo(Math.sin(rad), 8);
        expect(Math.cos(wrapped)).toBeCloseTo(Math.cos(rad), 8);
      }),
      FC_OPTIONS
    );

    fc.assert(
      fc.property(giantAngle, giantAngle, alphaArb, (fromYaw, toYaw, alpha) => {
        const result = lerpAngleShortestArc(fromYaw, toYaw, alpha);
        expect(Number.isFinite(result)).toBe(true);
        expect(result).toBeGreaterThan(-Math.PI);
        expect(result).toBeLessThanOrEqual(Math.PI);

        const mid = lerpAngleShortestArc(fromYaw, toYaw, 0.5);
        expect(mid).toBeGreaterThan(-Math.PI);
        expect(mid).toBeLessThanOrEqual(Math.PI);

        const dFrom = Math.abs(wrapAngleRad(mid - fromYaw));
        const dTo = Math.abs(wrapAngleRad(toYaw - mid));
        expect(dFrom).toBeLessThanOrEqual(Math.PI / 2 + 1e-9);
        expect(dTo).toBeLessThanOrEqual(Math.PI / 2 + 1e-9);
        expect(Math.abs(dFrom - dTo)).toBeLessThan(1e-7);
      }),
      FC_OPTIONS
    );
  });
});

describe('stepEnemyYawAndFeetTracking', () => {
  test('holds feetYaw steady when standing within FEET_TURN_IN_PLACE_RAD', () => {
    const res = stepEnemyYawAndFeetTracking(0.6, 0, 0.84, 0, true, 0.05);
    expect(res.feetYaw).toBe(0);
    expect(res.yaw).toBeGreaterThan(0.6);
    expect(res.yaw).toBeLessThanOrEqual(0.84);
    expect(res.aimYawDelta).toBeCloseTo(res.yaw, 12);

    const exactEdge = stepEnemyYawAndFeetTracking(FEET_TURN_IN_PLACE_RAD, 0, FEET_TURN_IN_PLACE_RAD, 20, true, 0.1);
    expect(exactEdge.feetYaw).toBe(0);
    expect(exactEdge.aimYawDelta).toBeCloseTo(FEET_TURN_IN_PLACE_RAD, 12);
  });

  test('rotates feetYaw when exceeding threshold, moving, or airborne', () => {
    const turnInPlace = stepEnemyYawAndFeetTracking(1.2, 0, 1.2, 0, true, 0.1);
    const expectedTurn = 1.2 * (1 - Math.exp(-8.5 * 0.1));
    expect(turnInPlace.feetYaw).toBeCloseTo(expectedTurn, 12);
    expect(turnInPlace.aimYawDelta).toBeCloseTo(1.2 - expectedTurn, 12);

    const running = stepEnemyYawAndFeetTracking(0.4, 0, 0.4, 21, true, 0.1);
    const expectedRun = 0.4 * (1 - Math.exp(-12 * 0.1));
    expect(running.feetYaw).toBeCloseTo(expectedRun, 12);
    expect(running.aimYawDelta).toBeCloseTo(0.4 - expectedRun, 12);

    const airborne = stepEnemyYawAndFeetTracking(0.4, 0, 0.4, 0, false, 0.1);
    expect(airborne.feetYaw).toBeCloseTo(expectedRun, 12);
  });

  test('tracks smoothly across the +-PI seam without long-way spin', () => {
    let yaw = Math.PI - 0.15;
    let feetYaw = Math.PI - 0.15;
    const desired = -Math.PI + 0.15;
    for (let i = 0; i < 60; i++) {
      const next = stepEnemyYawAndFeetTracking(yaw, feetYaw, desired, 200, true, 1 / 60);
      expect(Math.abs(wrapAngleRad(next.yaw - desired))).toBeLessThanOrEqual(
        Math.abs(wrapAngleRad(yaw - desired)) + 1e-12
      );
      yaw = next.yaw;
      feetYaw = next.feetYaw;
    }
    expect(Math.abs(wrapAngleRad(yaw - desired))).toBeLessThan(1e-3);
    expect(Math.abs(wrapAngleRad(feetYaw - desired))).toBeLessThan(1e-3);
  });

  test('fast-check invariants for upper/lower split tracking', () => {
    const angleArb = fc.double({ min: -Math.PI + 1e-6, max: Math.PI, noNaN: true });
    const speedArb = fc.double({ min: 0, max: 500, noNaN: true });
    const dtArb = fc.double({ min: 0, max: 0.25, noNaN: true });

    fc.assert(
      fc.property(angleArb, angleArb, angleArb, speedArb, fc.boolean(), dtArb, (yaw, feetYaw, desiredYaw, horizSpeed, grounded, dt) => {
        const res = stepEnemyYawAndFeetTracking(yaw, feetYaw, desiredYaw, horizSpeed, grounded, dt);
        expect(Number.isFinite(res.yaw)).toBe(true);
        expect(Number.isFinite(res.feetYaw)).toBe(true);
        expect(Number.isFinite(res.aimYawDelta)).toBe(true);
        expect(res.yaw).toBeGreaterThan(-Math.PI);
        expect(res.yaw).toBeLessThanOrEqual(Math.PI);
        expect(res.feetYaw).toBeGreaterThan(-Math.PI);
        expect(res.feetYaw).toBeLessThanOrEqual(Math.PI);
        expect(res.aimYawDelta).toBeCloseTo(wrapAngleRad(res.yaw - res.feetYaw), 12);

        const gapAfterYaw = wrapAngleRad(res.yaw - feetYaw);
        if (grounded && horizSpeed <= 20 && Math.abs(gapAfterYaw) <= FEET_TURN_IN_PLACE_RAD) {
          expect(res.feetYaw).toBe(wrapAngleRad(feetYaw));
        } else {
          expect(Math.abs(res.aimYawDelta)).toBeLessThanOrEqual(Math.abs(gapAfterYaw) + 1e-11);
        }
      }),
      FC_OPTIONS
    );
  });
});

describe('projectVelocityToFeetLocal', () => {
  test('projects forward +Z and strafe +-X relative to feetYaw', () => {
    const fwdZero = projectVelocityToFeetLocal(0, 240, 0, 240, 0, 82, 0, 68, 200, 0, 0);
    expect(fwdZero.localMoveX).toBeCloseTo(0, 12);
    expect(fwdZero.localMoveZ).toBeCloseTo(1, 12);
    expect(fwdZero.horizSpeed).toBeCloseTo(240, 12);
    expect(fwdZero.runTimeScale).toBeCloseTo(1, 12);

    const strafeZero = projectVelocityToFeetLocal(240, 0, 0, 240, 0, 82, 0, 68, 200, 0, 0);
    expect(strafeZero.localMoveX).toBeCloseTo(1, 12);
    expect(strafeZero.localMoveZ).toBeCloseTo(0, 12);

    const yaw90 = Math.PI / 2;
    const fwd90 = projectVelocityToFeetLocal(240, 0, yaw90, 240, 0, 82, 200, 68, 0, 0, 0);
    expect(fwd90.localMoveX).toBeCloseTo(0, 12);
    expect(fwd90.localMoveZ).toBeCloseTo(1, 12);

    const strafe90 = projectVelocityToFeetLocal(0, -240, yaw90, 240, 0, 82, 200, 68, 0, 0, 0);
    expect(strafe90.localMoveX).toBeCloseTo(1, 12);
    expect(strafe90.localMoveZ).toBeCloseTo(0, 12);
  });

  test('clamps runTimeScale and computes finite aimPitch with horizDist floor', () => {
    const slow = projectVelocityToFeetLocal(10, 0, 0, 300, 0, 82, 0, 55.76, 0, 0, 0);
    expect(slow.runTimeScale).toBe(0.75);
    expect(slow.aimPitch).toBeCloseTo(0, 12);

    const fast = projectVelocityToFeetLocal(1000, 0, 0, 100, 0, 82, 0, 155.76, 0, 0, 0);
    expect(fast.runTimeScale).toBe(1.6);
    expect(fast.aimPitch).toBeCloseTo(Math.atan2(100, 24), 12);
  });

  test('fast-check rotation norm preservation, runTimeScale clamp, and aimPitch bounds', () => {
    const coord = fc.double({ min: -1000, max: 1000, noNaN: true });
    const speed = fc.double({ min: 0, max: 600, noNaN: true });
    const yawArb = fc.double({ min: -Math.PI, max: Math.PI, noNaN: true });

    fc.assert(
      fc.property(
        speed,
        yawArb,
        fc.double({ min: 0, max: 500, noNaN: true }),
        coord,
        fc.double({ min: 40, max: 120, noNaN: true }),
        coord,
        coord,
        coord,
        coord,
        coord,
        (vMag, feetYaw, moveSpeed, enemyPosY, enemyHeight, px, py, pz, ex, ez) => {
          const vxFwd = Math.sin(feetYaw) * vMag;
          const vzFwd = Math.cos(feetYaw) * vMag;
          const fwdRes = projectVelocityToFeetLocal(
            vxFwd,
            vzFwd,
            feetYaw,
            moveSpeed,
            enemyPosY,
            enemyHeight,
            px,
            py,
            pz,
            ex,
            ez
          );
          const maxSpeed = Math.max(120, moveSpeed);
          expect(fwdRes.localMoveX).toBeCloseTo(0, 9);
          expect(fwdRes.localMoveZ).toBeCloseTo(vMag / maxSpeed, 9);
          expect(Math.hypot(fwdRes.localMoveX, fwdRes.localMoveZ)).toBeCloseTo(fwdRes.horizSpeed / maxSpeed, 9);
          expect(fwdRes.runTimeScale).toBeGreaterThanOrEqual(0.75);
          expect(fwdRes.runTimeScale).toBeLessThanOrEqual(1.6);
          expect(Number.isFinite(fwdRes.aimPitch)).toBe(true);
          expect(fwdRes.aimPitch).toBeGreaterThan(-Math.PI / 2);
          expect(fwdRes.aimPitch).toBeLessThan(Math.PI / 2);

          const vxRight = Math.cos(feetYaw) * vMag;
          const vzRight = -Math.sin(feetYaw) * vMag;
          const rightRes = projectVelocityToFeetLocal(
            vxRight,
            vzRight,
            feetYaw,
            moveSpeed,
            enemyPosY,
            enemyHeight,
            px,
            py,
            pz,
            ex,
            ez
          );
          expect(rightRes.localMoveX).toBeCloseTo(vMag / maxSpeed, 9);
          expect(rightRes.localMoveZ).toBeCloseTo(0, 9);
        }
      ),
      FC_OPTIONS
    );
  });
});

describe('computeContactShadowParams', () => {
  test('covers floor contact, mid-air fade, max height cutoff, and downward normal', () => {
    const onFloor = computeContactShadowParams(0, 0, 1, 20);
    expect(onFloor.visible).toBe(true);
    expect(onFloor.height).toBe(0);
    expect(onFloor.fade).toBe(1);
    expect(onFloor.opacity).toBeCloseTo(0.62, 12);
    expect(onFloor.radiusX).toBeCloseTo(20 * 1.1, 12);
    expect(onFloor.radiusZ).toBeCloseTo(20 * 1.1 * 0.78, 12);

    const belowFloor = computeContactShadowParams(-5, 0, 1, 20);
    expect(belowFloor).toEqual(onFloor);

    const midAir = computeContactShadowParams(90, 0, 1, 20);
    expect(midAir.visible).toBe(true);
    expect(midAir.height).toBe(90);
    expect(midAir.fade).toBeCloseTo(0.5, 12);
    expect(midAir.opacity).toBeCloseTo(0.62 * 0.25, 12);
    expect(midAir.radiusX).toBeCloseTo(20 * 1.225, 12);
    expect(midAir.radiusZ).toBeCloseTo(midAir.radiusX * 0.78, 12);

    const atCutoff = computeContactShadowParams(CONTACT_SHADOW_MAX_HEIGHT, 0, 1, 20);
    expect(atCutoff).toEqual({
      visible: false,
      height: CONTACT_SHADOW_MAX_HEIGHT,
      fade: 0,
      opacity: 0,
      radiusX: 0,
      radiusZ: 0,
    });

    const aboveCutoff = computeContactShadowParams(260, 10, 1, 20);
    expect(aboveCutoff.visible).toBe(false);
    expect(aboveCutoff.opacity).toBe(0);

    const flatNormal = computeContactShadowParams(10, 0, 0, 20);
    expect(flatNormal.visible).toBe(false);

    const downwardNormal = computeContactShadowParams(10, 0, -0.5, 20);
    expect(downwardNormal.visible).toBe(false);
  });

  test('fast-check contact shadow monotonicity and bounds', () => {
    const heightArb = fc.double({ min: 0, max: CONTACT_SHADOW_MAX_HEIGHT - 1e-4, noNaN: true });
    const floorArb = fc.double({ min: -200, max: 200, noNaN: true });
    const radiusArb = fc.double({ min: 1, max: 80, noNaN: true });

    fc.assert(
      fc.property(heightArb, heightArb, floorArb, radiusArb, (h1, h2, floorY, radius) => {
        const lowH = Math.min(h1, h2);
        const highH = Math.max(h1, h2);
        const low = computeContactShadowParams(floorY + lowH, floorY, 1, radius);
        const high = computeContactShadowParams(floorY + highH, floorY, 1, radius);

        expect(low.visible).toBe(true);
        expect(high.visible).toBe(true);
        expect(low.fade).toBeGreaterThanOrEqual(high.fade);
        expect(low.opacity).toBeGreaterThanOrEqual(high.opacity);
        expect(low.opacity).toBeGreaterThan(0);
        expect(low.opacity).toBeLessThanOrEqual(0.62);
        expect(high.radiusX).toBeGreaterThanOrEqual(low.radiusX);
        expect(low.radiusZ).toBeCloseTo(low.radiusX * 0.78, 12);
        expect(high.radiusZ).toBeCloseTo(high.radiusX * 0.78, 12);
      }),
      FC_OPTIONS
    );
  });
});

describe('stepEnemyStuckDetector', () => {
  test('escalates through 3 stages and resets cleanly on movement or close range', () => {
    const initial: EnemyStuckDetectorState = {
      stuckTimer: 0,
      stuckStreak: 0,
      lastCheckX: 100,
      lastCheckZ: 100,
    };

    const preWindow = stepEnemyStuckDetector(initial, 100, 100, 240, 300, 0.2, 64, true);
    expect(preWindow.checked).toBe(false);
    expect(preWindow.needsWaypoint).toBe(false);
    expect(preWindow.state.stuckTimer).toBeCloseTo(0.2, 12);
    expect(initial.stuckTimer).toBe(0);

    const stage1 = stepEnemyStuckDetector(preWindow.state, 102, 100, 240, 300, 0.25, 64, true);
    expect(stage1.checked).toBe(true);
    expect(stage1.state.stuckTimer).toBe(0);
    expect(stage1.state.stuckStreak).toBe(1);
    expect(stage1.needsWaypoint).toBe(true);
    expect(stage1.shouldHop).toBe(true);
    expect(stage1.hopVelocityY).toBe(STUCK_HOP_VELOCITY);
    expect(stage1.flipAvoidAndStrafe).toBe(false);
    expect(stage1.forceHub).toBe(false);

    const stage2 = stepEnemyStuckDetector(stage1.state, 104, 100, 240, 300, STUCK_CHECK_INTERVAL_SEC, 64, true);
    expect(stage2.checked).toBe(true);
    expect(stage2.state.stuckStreak).toBe(2);
    expect(stage2.needsWaypoint).toBe(true);
    expect(stage2.shouldHop).toBe(false);
    expect(stage2.hopVelocityY).toBe(0);
    expect(stage2.flipAvoidAndStrafe).toBe(true);
    expect(stage2.forceHub).toBe(false);

    const stage3 = stepEnemyStuckDetector(stage2.state, 105, 100, 240, 300, STUCK_CHECK_INTERVAL_SEC, 64, true);
    expect(stage3.checked).toBe(true);
    expect(stage3.state.stuckStreak).toBe(3);
    expect(stage3.needsWaypoint).toBe(true);
    expect(stage3.shouldHop).toBe(false);
    expect(stage3.flipAvoidAndStrafe).toBe(true);
    expect(stage3.forceHub).toBe(true);

    const resetByMove = stepEnemyStuckDetector(stage3.state, 200, 100, 240, 300, STUCK_CHECK_INTERVAL_SEC, 64, true);
    expect(resetByMove.checked).toBe(true);
    expect(resetByMove.state.stuckStreak).toBe(0);
    expect(resetByMove.needsWaypoint).toBe(false);
    expect(resetByMove.flipAvoidAndStrafe).toBe(false);
    expect(resetByMove.forceHub).toBe(false);
    expect(resetByMove.shouldHop).toBe(false);

    const noHopLowClear = stepEnemyStuckDetector(initial, 100, 100, 240, 300, STUCK_CHECK_INTERVAL_SEC, 57.9, true);
    expect(noHopLowClear.state.stuckStreak).toBe(1);
    expect(noHopLowClear.shouldHop).toBe(false);

    const noHopAirborne = stepEnemyStuckDetector(initial, 100, 100, 240, 300, STUCK_CHECK_INTERVAL_SEC, 64, false);
    expect(noHopAirborne.state.stuckStreak).toBe(1);
    expect(noHopAirborne.shouldHop).toBe(false);

    const resetByCloseRange = stepEnemyStuckDetector(stage2.state, 104, 100, 240, 140, STUCK_CHECK_INTERVAL_SEC, 64, true);
    expect(resetByCloseRange.state.stuckStreak).toBe(0);
    expect(resetByCloseRange.needsWaypoint).toBe(false);
  });

  test('fast-check stuck detector sequence invariants', () => {
    const stepArb = fc.record({
      dx: fc.double({ min: -120, max: 120, noNaN: true }),
      dz: fc.double({ min: -120, max: 120, noNaN: true }),
      targetSpeed: fc.double({ min: 100, max: 400, noNaN: true }),
      horizDist: fc.double({ min: 0, max: 800, noNaN: true }),
      dt: fc.double({ min: 0.01, max: 0.5, noNaN: true }),
      lowClearDist: fc.double({ min: 0, max: 80, noNaN: true }),
      grounded: fc.boolean(),
    });

    fc.assert(
      fc.property(fc.array(stepArb, { minLength: 1, maxLength: 30 }), (steps) => {
        let state: EnemyStuckDetectorState = {
          stuckTimer: 0,
          stuckStreak: 0,
          lastCheckX: 0,
          lastCheckZ: 0,
        };
        let x = 0;
        let z = 0;
        for (const s of steps) {
          x += s.dx;
          z += s.dz;
          const prevStreak = state.stuckStreak;
          const res = stepEnemyStuckDetector(
            state,
            x,
            z,
            s.targetSpeed,
            s.horizDist,
            s.dt,
            s.lowClearDist,
            s.grounded
          );
          if (!res.checked) {
            expect(res.state.stuckTimer).toBeLessThan(STUCK_CHECK_INTERVAL_SEC);
            expect(res.state.stuckStreak).toBe(prevStreak);
            expect(res.needsWaypoint).toBe(false);
            expect(res.shouldHop).toBe(false);
            expect(res.flipAvoidAndStrafe).toBe(false);
            expect(res.forceHub).toBe(false);
          } else {
            expect(res.state.stuckTimer).toBe(0);
            expect(res.state.lastCheckX).toBe(x);
            expect(res.state.lastCheckZ).toBe(z);
            if (res.needsWaypoint) {
              expect(res.state.stuckStreak).toBe(prevStreak + 1);
              expect(res.forceHub).toBe(res.state.stuckStreak >= 3);
              expect(res.flipAvoidAndStrafe).toBe(res.state.stuckStreak >= 2);
              expect(res.shouldHop).toBe(s.grounded && s.lowClearDist >= 58 && res.state.stuckStreak === 1);
              expect(res.hopVelocityY).toBe(res.shouldHop ? STUCK_HOP_VELOCITY : 0);
            } else {
              expect(res.state.stuckStreak).toBe(0);
              expect(res.forceHub).toBe(false);
              expect(res.flipAvoidAndStrafe).toBe(false);
              expect(res.shouldHop).toBe(false);
              expect(res.hopVelocityY).toBe(0);
            }
          }
          state = res.state;
        }
      }),
      FC_OPTIONS
    );
  });
});

describe('stepDyingEnemySim', () => {
  test('handles launch bounce, ground drag, wall bounce, shrink thresholds, and completion', () => {
    const launched: DyingEnemyState = {
      posX: TF2.ARENA_HALF_SIZE - 26,
      posY: 1,
      posZ: 0,
      velX: 300,
      velY: -200,
      velZ: 100,
      deathTimer: DEATH_DURATION,
      deathIsLaunch: true,
      hasSkelAnim: true,
    };
    const r1 = stepDyingEnemySim(launched, 0.05);
    const lim = TF2.ARENA_HALF_SIZE - 24;
    expect(r1.state.posY).toBe(0);
    expect(r1.state.velY).toBeCloseTo((-200 - TF2.GRAVITY * 0.05) * -0.25, 12);
    expect(r1.state.posX).toBe(lim);
    expect(r1.state.velX).toBeCloseTo(300 * 0.65 * -0.35, 12);
    expect(r1.state.velZ).toBeCloseTo(100 * 0.65, 12);
    expect(r1.scale).toBe(1);
    expect(r1.finished).toBe(false);

    const skelGrounded: DyingEnemyState = {
      posX: 0,
      posY: 0.4,
      posZ: 0,
      velX: 100,
      velY: 0,
      velZ: 0,
      deathTimer: DEATH_DURATION,
      deathIsLaunch: false,
      hasSkelAnim: true,
    };
    const r2 = stepDyingEnemySim(skelGrounded, 0.05);
    expect(r2.state.velY).toBe(0);
    expect(r2.state.posY).toBeCloseTo(0.4, 12);

    const skelLate = stepDyingEnemySim(
      { ...skelGrounded, deathTimer: DEATH_DURATION * 0.1 },
      0
    );
    expect(skelLate.scale).toBeCloseTo(0.5, 12);

    const legacyMid = stepDyingEnemySim(
      { ...skelGrounded, hasSkelAnim: false, deathTimer: DEATH_DURATION * 0.2 },
      0
    );
    expect(legacyMid.scale).toBeCloseTo(1 - (0.8 - 0.68) / 0.32, 12);

    const finished = stepDyingEnemySim({ ...skelGrounded, deathTimer: 0.05 }, 0.05);
    expect(finished.finished).toBe(true);
    expect(finished.scale).toBe(0.02);
  });

  test('fast-check bounds, scale range, completion after 0.65s, and replay determinism', () => {
    const initialArb = fc.record({
      posX: fc.double({ min: -1200, max: 1200, noNaN: true }),
      posY: fc.double({ min: 0, max: 400, noNaN: true }),
      posZ: fc.double({ min: -1200, max: 1200, noNaN: true }),
      velX: fc.double({ min: -800, max: 800, noNaN: true }),
      velY: fc.double({ min: -400, max: 600, noNaN: true }),
      velZ: fc.double({ min: -800, max: 800, noNaN: true }),
      deathIsLaunch: fc.boolean(),
      hasSkelAnim: fc.boolean(),
    });
    const arenaArb = fc.double({ min: 100, max: 1500, noNaN: true });
    const stepDtArb = fc.double({ min: 0.005, max: 0.05, noNaN: true });

    fc.assert(
      fc.property(initialArb, arenaArb, stepDtArb, (init, arenaHalfSize, dt) => {
        const lim = arenaHalfSize - 24;
        const startState: DyingEnemyState = {
          ...init,
          deathTimer: DEATH_DURATION,
        };

        let aState = startState;
        let bState = startState;
        let elapsed = 0;
        let finished = false;
        let prevScale = 1;

        for (let i = 0; i < 200; i++) {
          const resA = stepDyingEnemySim(aState, dt, arenaHalfSize);
          const resB = stepDyingEnemySim(bState, dt, arenaHalfSize);
          expect(resA).toEqual(resB);

          expect(resA.state.posY).toBeGreaterThanOrEqual(0);
          expect(Math.abs(resA.state.posX)).toBeLessThanOrEqual(lim + 1e-12);
          expect(Math.abs(resA.state.posZ)).toBeLessThanOrEqual(lim + 1e-12);
          expect(resA.scale).toBeGreaterThanOrEqual(0.02);
          expect(resA.scale).toBeLessThanOrEqual(1);
          expect(resA.scale).toBeLessThanOrEqual(prevScale + 1e-12);
          expect(
            [
              resA.state.posX,
              resA.state.posY,
              resA.state.posZ,
              resA.state.velX,
              resA.state.velY,
              resA.state.velZ,
              resA.state.deathTimer,
              resA.scale,
            ].every(Number.isFinite)
          ).toBe(true);

          prevScale = resA.scale;
          aState = resA.state;
          bState = resB.state;
          elapsed += dt;

          if (elapsed >= DEATH_DURATION + 1e-9) {
            expect(resA.finished).toBe(true);
            expect(resA.scale).toBe(0.02);
            finished = true;
            break;
          }
        }
        expect(finished).toBe(true);
      }),
      FC_OPTIONS
    );
  });
});

describe('RangeError validation on non-finite inputs and negative dt', () => {
  const nonFinite = [NaN, Infinity, -Infinity];
  const validStuck: EnemyStuckDetectorState = {
    stuckTimer: 0,
    stuckStreak: 0,
    lastCheckX: 0,
    lastCheckZ: 0,
  };
  const validDying: DyingEnemyState = {
    posX: 0,
    posY: 10,
    posZ: 0,
    velX: 0,
    velY: 0,
    velZ: 0,
    deathTimer: DEATH_DURATION,
    deathIsLaunch: false,
    hasSkelAnim: true,
  };

  test.each(nonFinite)('rejects %s across all exported helpers', (bad) => {
    expect(() => wrapAngleRad(bad)).toThrow(RangeError);
    expect(() => lerpAngleShortestArc(bad, 0, 0.5)).toThrow(RangeError);
    expect(() => lerpAngleShortestArc(0, bad, 0.5)).toThrow(RangeError);
    expect(() => lerpAngleShortestArc(0, 0, bad)).toThrow(RangeError);

    expect(() => stepEnemyYawAndFeetTracking(bad, 0, 0, 0, true, 0.01)).toThrow(RangeError);
    expect(() => stepEnemyYawAndFeetTracking(0, bad, 0, 0, true, 0.01)).toThrow(RangeError);
    expect(() => stepEnemyYawAndFeetTracking(0, 0, bad, 0, true, 0.01)).toThrow(RangeError);
    expect(() => stepEnemyYawAndFeetTracking(0, 0, 0, bad, true, 0.01)).toThrow(RangeError);
    expect(() => stepEnemyYawAndFeetTracking(0, 0, 0, 0, true, bad)).toThrow(RangeError);

    expect(() => projectVelocityToFeetLocal(bad, 0, 0, 200, 0, 82, 0, 68, 100, 0, 0)).toThrow(RangeError);
    expect(() => projectVelocityToFeetLocal(0, 0, bad, 200, 0, 82, 0, 68, 100, 0, 0)).toThrow(RangeError);
    expect(() => projectVelocityToFeetLocal(0, 0, 0, 200, 0, 82, 0, 68, 100, 0, bad)).toThrow(RangeError);

    expect(() => computeContactShadowParams(bad, 0, 1, 20)).toThrow(RangeError);
    expect(() => computeContactShadowParams(0, bad, 1, 20)).toThrow(RangeError);
    expect(() => computeContactShadowParams(0, 0, bad, 20)).toThrow(RangeError);
    expect(() => computeContactShadowParams(0, 0, 1, bad)).toThrow(RangeError);

    expect(() => stepEnemyStuckDetector({ ...validStuck, stuckTimer: bad }, 0, 0, 200, 300, 0.1, 64, true)).toThrow(
      RangeError
    );
    expect(() => stepEnemyStuckDetector(validStuck, bad, 0, 200, 300, 0.1, 64, true)).toThrow(RangeError);
    expect(() => stepEnemyStuckDetector(validStuck, 0, 0, 200, 300, bad, 64, true)).toThrow(RangeError);

    expect(() => stepDyingEnemySim({ ...validDying, posX: bad }, 0.01)).toThrow(RangeError);
    expect(() => stepDyingEnemySim(validDying, bad)).toThrow(RangeError);
    expect(() => stepDyingEnemySim(validDying, 0.01, bad)).toThrow(RangeError);
  });

  test('rejects negative dt, negative shadow radius, and invalid arenaHalfSize', () => {
    expect(() => stepEnemyYawAndFeetTracking(0, 0, 0, 0, true, -0.001)).toThrow(RangeError);
    expect(() => stepEnemyStuckDetector(validStuck, 0, 0, 200, 300, -0.001, 64, true)).toThrow(RangeError);
    expect(() => stepDyingEnemySim(validDying, -0.001)).toThrow(RangeError);
    expect(() => computeContactShadowParams(0, 0, 1, -1)).toThrow(RangeError);
    expect(() => stepDyingEnemySim(validDying, 0.01, 23)).toThrow(RangeError);
  });
});
