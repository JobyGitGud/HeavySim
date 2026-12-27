import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import type { MinigunState } from '../src/types';
import {
  MUZZLE_WORLD_DISTANCE_HU,
  SHELL_GRAVITY,
  SHELL_POOL_SIZE,
  VIEWMODEL_DEFAULT_EJECT_ORIGIN,
  VIEWMODEL_HEAT_EMISSIVE_SCALE,
  VIEWMODEL_MAX_DT,
  VIEWMODEL_REST,
  createViewmodelSimState,
  restoreViewmodelSimState,
  snapshotViewmodelSimState,
  stepViewmodelSim,
  type ViewmodelStepInput,
} from '../src/weapons/viewmodelSim';

const PROPERTY_OPTIONS = { seed: 20261227, numRuns: 150 };
const REFRESH_RATES = [60, 120, 144, 240, 360] as const;
const MINIGUN_STATES: readonly MinigunState[] = [
  'idle',
  'spinning_up',
  'spun_up',
  'firing',
  'spinning_down',
];

function createSeededPrng(seed: number): { next: () => number; clone: () => { next: () => number } } {
  let state = seed >>> 0;
  const step = (value: number): [number, number] => {
    const nextState = (value + 0x6d2b79f5) >>> 0;
    let t = Math.imul(nextState ^ (nextState >>> 15), 1 | nextState);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return [nextState, ((t ^ (t >>> 14)) >>> 0) / 4294967296];
  };
  return {
    next() {
      const [nextState, out] = step(state);
      state = nextState;
      return out;
    },
    clone() {
      let clonedState = state;
      return {
        next() {
          const [nextState, out] = step(clonedState);
          clonedState = nextState;
          return out;
        },
      };
    },
  };
}

function makeInput(overrides: Partial<ViewmodelStepInput> = {}): ViewmodelStepInput {
  return {
    dt: 1 / 60,
    minigunState: 'idle',
    spinProgress: 0,
    barrelAngle: 0,
    muzzleFlashAlpha: 0,
    moveSpeedRatio: 0,
    isGrounded: true,
    didFireVolley: false,
    ...overrides,
  };
}

describe('viewmodelSim constants and initial state', () => {
  it('exports exact constants matching MinigunViewmodel', () => {
    expect(SHELL_POOL_SIZE).toBe(24);
    expect(SHELL_GRAVITY).toBe(6.8);
    expect(MUZZLE_WORLD_DISTANCE_HU).toBe(36);
    expect(VIEWMODEL_MAX_DT).toBe(0.1);
    expect(VIEWMODEL_HEAT_EMISSIVE_SCALE).toBe(0.55);
    expect(VIEWMODEL_REST).toEqual({
      x: 0.135,
      y: -0.292,
      z: -0.44,
      pitch: 0.012,
      yaw: 0.145,
      roll: -0.015,
    });
    expect(VIEWMODEL_DEFAULT_EJECT_ORIGIN).toEqual([0.13, -0.01, -0.02]);
  });

  it('initializes zeroed motion scalars and 24 inactive shell slots', () => {
    const state = createViewmodelSimState();
    expect(state.bobPhase).toBe(0);
    expect(state.bobStrength).toBe(0);
    expect(state.fireHeat).toBe(0);
    expect(state.kickOffsetZ).toBe(0);
    expect(state.kickPitch).toBe(0);
    expect(state.rumbleTime).toBe(0);
    expect(state.rumbleAmt).toBe(0);
    expect(state.idleTime).toBe(0);
    expect(state.flashRoll).toBe(0);
    expect(state.flashScale).toBe(1);
    expect(state.flashTongueScale).toBe(1);
    expect(state.shellCursor).toBe(0);
    expect(state.shellsDirty).toBe(false);
    expect(state.shells).toHaveLength(SHELL_POOL_SIZE);
    for (const slot of state.shells) {
      expect(slot).toEqual({
        active: false,
        position: [0, 0, 0],
        velocity: [0, 0, 0],
        rotation: [0, 0, 0],
        angularVelocity: [0, 0, 0],
        age: 0,
        maxAge: 0,
      });
    }
  });

  it('produces exact rest pose at dt=0 and smoothstepped spin offset at full spin', () => {
    const idleState = createViewmodelSimState();
    const idlePose = stepViewmodelSim(idleState, makeInput({ dt: 0 }));
    expect(idlePose.position).toEqual([VIEWMODEL_REST.x, VIEWMODEL_REST.y, VIEWMODEL_REST.z]);
    expect(idlePose.rotation).toEqual([
      VIEWMODEL_REST.pitch,
      VIEWMODEL_REST.yaw,
      VIEWMODEL_REST.roll,
    ]);
    expect(idlePose.spinSmooth).toBe(0);
    expect(idlePose.sustainedPush).toBe(0);
    expect(idlePose.heatEmissiveIntensity).toBe(0);
    expect(idlePose.activeShellCount).toBe(0);
    expect(idlePose.shellsUpdated).toBe(false);

    const revState = createViewmodelSimState();
    const revPose = stepViewmodelSim(
      revState,
      makeInput({ dt: 0, minigunState: 'spun_up', spinProgress: 1, barrelAngle: 1.75 })
    );
    expect(revPose.spinSmooth).toBe(1);
    expect(revPose.barrelAngle).toBe(1.75);
    expect(revPose.position[0]).toBeCloseTo(VIEWMODEL_REST.x - 0.018, 12);
    expect(revPose.position[1]).toBeCloseTo(VIEWMODEL_REST.y + 0.022, 12);
    expect(revPose.position[2]).toBeCloseTo(VIEWMODEL_REST.z - 0.015, 12);
    expect(revPose.rotation[0]).toBeCloseTo(VIEWMODEL_REST.pitch - 0.02, 12);
    expect(revPose.rotation[1]).toBeCloseTo(VIEWMODEL_REST.yaw - 0.018, 12);
    expect(revPose.rotation[2]).toBeCloseTo(VIEWMODEL_REST.roll + 0.015, 12);
  });

  it('clamps dt to [0, VIEWMODEL_MAX_DT] and disables bob when airborne', () => {
    const negState = createViewmodelSimState();
    stepViewmodelSim(
      negState,
      makeInput({ dt: -0.5, minigunState: 'firing', spinProgress: 2, moveSpeedRatio: 2 })
    );
    expect(negState.idleTime).toBe(0);
    expect(negState.fireHeat).toBe(0);
    expect(negState.bobStrength).toBe(0);

    const clampedState = createViewmodelSimState();
    const exactMaxState = createViewmodelSimState();
    const prngA = createSeededPrng(11);
    const prngB = createSeededPrng(11);
    const poseClamped = stepViewmodelSim(
      clampedState,
      makeInput({ dt: 0.75, minigunState: 'firing', spinProgress: 1.5, moveSpeedRatio: 0.8, isGrounded: false }),
      prngA.next
    );
    const poseMax = stepViewmodelSim(
      exactMaxState,
      makeInput({ dt: VIEWMODEL_MAX_DT, minigunState: 'firing', spinProgress: 1, moveSpeedRatio: 0.8, isGrounded: false }),
      prngB.next
    );
    expect(poseClamped).toEqual(poseMax);
    expect(clampedState).toEqual(exactMaxState);
    expect(clampedState.bobStrength).toBe(0);
  });
});

describe('multi-refresh-rate convergence (60-360 Hz)', () => {
  function runSteadyScenario(
    hz: number,
    durationSec: number,
    baseInput: Omit<ViewmodelStepInput, 'dt'>,
    fireFirstTick = false
  ) {
    const state = createViewmodelSimState();
    const steps = Math.round(hz * durationSec);
    const dt = durationSec / steps;
    const prng = createSeededPrng(4242);
    let lastPose = stepViewmodelSim(
      state,
      { ...baseInput, dt, didFireVolley: fireFirstTick || baseInput.didFireVolley },
      prng.next
    );
    for (let i = 1; i < steps; i++) {
      lastPose = stepViewmodelSim(state, { ...baseInput, dt }, prng.next);
    }
    return { state, lastPose };
  }

  it('converges steady firing, heat, rumble, and kick decay across 60, 120, 144, 240, and 360 Hz', () => {
    const firingBase: Omit<ViewmodelStepInput, 'dt'> = {
      minigunState: 'firing',
      spinProgress: 1,
      barrelAngle: 0.5,
      muzzleFlashAlpha: 0.8,
      moveSpeedRatio: 0.35,
      isGrounded: true,
      didFireVolley: false,
    };

    const oneSecRuns = REFRESH_RATES.map((hz) => runSteadyScenario(hz, 1.0, firingBase, true));
    const expectedBob1s = 0.35 * (1 - Math.exp(-10 * 1.0));
    const expectedRumble1s = 1 - Math.exp(-14 * 1.0);
    const expectedHeat1s = 0.45;
    const expectedKickZ1s = 0.011 * Math.exp(-24 * 1.0);
    const expectedKickPitch1s = 0.008 * Math.exp(-24 * 1.0);

    for (const run of oneSecRuns) {
      expect(run.state.bobStrength).toBeCloseTo(expectedBob1s, 10);
      expect(run.state.rumbleAmt).toBeCloseTo(expectedRumble1s, 10);
      expect(run.state.fireHeat).toBeCloseTo(expectedHeat1s, 10);
      expect(run.lastPose.heatEmissiveIntensity).toBeCloseTo(
        expectedHeat1s * VIEWMODEL_HEAT_EMISSIVE_SCALE,
        10
      );
      expect(run.state.kickOffsetZ).toBeCloseTo(expectedKickZ1s, 12);
      expect(run.state.kickPitch).toBeCloseTo(expectedKickPitch1s, 12);
    }

    const shortRuns = REFRESH_RATES.map((hz) => runSteadyScenario(hz, 0.1, firingBase, true));
    const expectedKickZShort = 0.011 * Math.exp(-24 * 0.1);
    const expectedKickPitchShort = 0.008 * Math.exp(-24 * 0.1);
    for (const run of shortRuns) {
      expect(run.state.kickOffsetZ).toBeCloseTo(expectedKickZShort, 12);
      expect(run.state.kickPitch).toBeCloseTo(expectedKickPitchShort, 12);
      expect(Math.abs(run.state.kickOffsetZ - shortRuns[0].state.kickOffsetZ)).toBeLessThan(1e-12);
      expect(Math.abs(run.state.kickPitch - shortRuns[0].state.kickPitch)).toBeLessThan(1e-12);
    }
  });

  it('converges rev-up, spun-up, cooling, and walk-bob states across 60-360 Hz for 1.0s', () => {
    const revUpBase: Omit<ViewmodelStepInput, 'dt'> = {
      minigunState: 'spinning_up',
      spinProgress: 0.6,
      barrelAngle: 0,
      muzzleFlashAlpha: 0,
      moveSpeedRatio: 0.9,
      isGrounded: true,
      didFireVolley: false,
    };
    const revRuns = REFRESH_RATES.map((hz) => runSteadyScenario(hz, 1.0, revUpBase));
    const expectedRevRumble = 0.6 * 0.14 * (1 - Math.exp(-14 * 1.0));
    const expectedWalkBob = 0.9 * (1 - Math.exp(-10 * 1.0));
    for (const run of revRuns) {
      expect(run.state.rumbleAmt).toBeCloseTo(expectedRevRumble, 10);
      expect(run.state.bobStrength).toBeCloseTo(expectedWalkBob, 10);
      expect(run.state.fireHeat).toBe(0);
      expect(Math.abs(run.state.rumbleAmt - revRuns[0].state.rumbleAmt)).toBeLessThan(1e-11);
      expect(Math.abs(run.state.bobStrength - revRuns[0].state.bobStrength)).toBeLessThan(1e-11);
    }

    const spunUpBase: Omit<ViewmodelStepInput, 'dt'> = {
      minigunState: 'spun_up',
      spinProgress: 1,
      barrelAngle: 0,
      muzzleFlashAlpha: 0,
      moveSpeedRatio: 0.4,
      isGrounded: true,
      didFireVolley: false,
    };
    const spunRuns = REFRESH_RATES.map((hz) => runSteadyScenario(hz, 1.0, spunUpBase));
    const expectedSpunRumble = 0.28 * (1 - Math.exp(-14 * 1.0));
    for (const run of spunRuns) {
      expect(run.state.rumbleAmt).toBeCloseTo(expectedSpunRumble, 10);
      expect(Math.abs(run.state.rumbleAmt - spunRuns[0].state.rumbleAmt)).toBeLessThan(1e-11);
    }

    const coolRuns = REFRESH_RATES.map((hz) => {
      const state = createViewmodelSimState();
      state.fireHeat = 1;
      const dt = 1 / hz;
      for (let i = 0; i < hz; i++) {
        stepViewmodelSim(state, makeInput({ dt, minigunState: 'idle' }));
      }
      return state.fireHeat;
    });
    for (const heat of coolRuns) {
      expect(heat).toBeCloseTo(0.4, 10);
    }
  });
});

describe('shell casing ring buffer saturation, gravity, and expiry', () => {
  it('wraps shellCursor modulo 24 over 40 volleys, caps active shells at 24, applies gravity, and retires all after 0.65s', () => {
    const state = createViewmodelSimState();
    const prng = createSeededPrng(9001);
    const customOrigin: readonly [number, number, number] = [0.25, -0.05, -0.1];
    const dt = 1 / 120;

    for (let volley = 0; volley < 40; volley++) {
      const pose = stepViewmodelSim(
        state,
        makeInput({
          dt,
          minigunState: 'firing',
          spinProgress: 1,
          muzzleFlashAlpha: 1,
          didFireVolley: true,
          ejectOrigin: customOrigin,
        }),
        prng.next
      );
      expect(state.shellCursor).toBe((volley + 1) % SHELL_POOL_SIZE);
      expect(pose.activeShellCount).toBeLessThanOrEqual(SHELL_POOL_SIZE);
      expect(pose.activeShellCount).toBe(Math.min(volley + 1, SHELL_POOL_SIZE));
      expect(pose.shellsUpdated).toBe(true);
    }

    expect(state.shellCursor).toBe(40 % SHELL_POOL_SIZE);
    expect(state.shells.filter((s) => s.active)).toHaveLength(SHELL_POOL_SIZE);

    const trackedSlotIndex = (state.shellCursor + SHELL_POOL_SIZE - 1) % SHELL_POOL_SIZE;
    const beforeY = state.shells[trackedSlotIndex].position[1];
    const beforeVy = state.shells[trackedSlotIndex].velocity[1];
    stepViewmodelSim(
      state,
      makeInput({ dt, minigunState: 'spun_up', spinProgress: 1 }),
      prng.next
    );
    expect(state.shells[trackedSlotIndex].velocity[1]).toBeCloseTo(
      beforeVy - SHELL_GRAVITY * dt,
      12
    );
    expect(state.shells[trackedSlotIndex].position[1]).toBeCloseTo(
      beforeY + state.shells[trackedSlotIndex].velocity[1] * dt,
      12
    );

    const cooldownSteps = Math.ceil(0.65 / dt);
    let finalPose = stepViewmodelSim(state, makeInput({ dt, minigunState: 'idle' }), prng.next);
    for (let i = 1; i < cooldownSteps; i++) {
      finalPose = stepViewmodelSim(state, makeInput({ dt, minigunState: 'idle' }), prng.next);
    }

    expect(finalPose.activeShellCount).toBe(0);
    expect(state.shellsDirty).toBe(false);
    expect(state.shells.every((slot) => !slot.active)).toBe(true);

    const idleAfterExpiry = stepViewmodelSim(state, makeInput({ dt }), prng.next);
    expect(idleAfterExpiry.activeShellCount).toBe(0);
    expect(idleAfterExpiry.shellsUpdated).toBe(false);
  });

  it('spawns at default eject origin and curves downward under SHELL_GRAVITY', () => {
    const state = createViewmodelSimState();
    const constantZero = () => 0;
    const dt = 0.05;

    stepViewmodelSim(
      state,
      makeInput({ dt: 0, minigunState: 'firing', spinProgress: 1, didFireVolley: true }),
      constantZero
    );
    const slot = state.shells[0];
    expect(slot.active).toBe(true);
    expect(slot.position).toEqual([...VIEWMODEL_DEFAULT_EJECT_ORIGIN]);
    expect(slot.velocity).toEqual([0.95, 0.65, -0.2]);
    expect(slot.maxAge).toBeCloseTo(0.42, 12);

    let peakY = slot.position[1];
    for (let step = 0; step < 8; step++) {
      stepViewmodelSim(state, makeInput({ dt, minigunState: 'idle' }), constantZero);
      if (slot.position[1] > peakY) peakY = slot.position[1];
    }
    expect(slot.active).toBe(true);
    expect(slot.velocity[1]).toBeLessThan(0);
    expect(slot.position[1]).toBeLessThan(peakY);
    expect(slot.position[1]).toBeLessThan(VIEWMODEL_DEFAULT_EJECT_ORIGIN[1]);
  });
});

describe('deterministic replay and tick-boundary snapshot/restore parity', () => {
  const stepInputArb = fc.record({
    dt: fc.double({ min: 0, max: 0.15, noNaN: true, noDefaultInfinity: true }),
    minigunState: fc.constantFrom(...MINIGUN_STATES),
    spinProgress: fc.double({ min: -0.2, max: 1.2, noNaN: true, noDefaultInfinity: true }),
    barrelAngle: fc.double({ min: -20, max: 20, noNaN: true, noDefaultInfinity: true }),
    muzzleFlashAlpha: fc.double({ min: -0.2, max: 1.4, noNaN: true, noDefaultInfinity: true }),
    moveSpeedRatio: fc.double({ min: -0.2, max: 1.5, noNaN: true, noDefaultInfinity: true }),
    isGrounded: fc.boolean(),
    didFireVolley: fc.boolean(),
    ejectOrigin: fc.option(
      fc.tuple(
        fc.double({ min: -2, max: 2, noNaN: true, noDefaultInfinity: true }),
        fc.double({ min: -2, max: 2, noNaN: true, noDefaultInfinity: true }),
        fc.double({ min: -2, max: 2, noNaN: true, noDefaultInfinity: true })
      ),
      { nil: undefined }
    ),
  });

  it('produces zero state or pose drift across randomized sequences and mid-stream snapshot restore', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 0x7fffffff }),
        fc.array(stepInputArb, { minLength: 2, maxLength: 60 }),
        fc.double({ min: 0, max: 0.999999, noNaN: true, noDefaultInfinity: true }),
        (seed, inputs, splitFraction) => {
          const splitIndex = Math.max(1, Math.min(inputs.length - 1, Math.floor(splitFraction * inputs.length)));

          const stateA = createViewmodelSimState();
          const prngA = createSeededPrng(seed);
          const posesA = [];
          let snapshotAtSplit = snapshotViewmodelSimState(stateA);
          let prngAtSplit = prngA.clone();

          for (let i = 0; i < inputs.length; i++) {
            posesA.push(stepViewmodelSim(stateA, inputs[i], prngA.next));
            if (i === splitIndex - 1) {
              snapshotAtSplit = snapshotViewmodelSimState(stateA);
              prngAtSplit = prngA.clone();
            }
          }

          const stateReplay = createViewmodelSimState();
          const prngReplay = createSeededPrng(seed);
          const posesReplay = inputs.map((input) => stepViewmodelSim(stateReplay, input, prngReplay.next));
          expect(posesReplay).toEqual(posesA);
          expect(stateReplay).toEqual(stateA);

          const restoredState = restoreViewmodelSimState(snapshotAtSplit);
          for (let i = splitIndex; i < inputs.length; i++) {
            const resumedPose = stepViewmodelSim(restoredState, inputs[i], prngAtSplit.next);
            expect(resumedPose).toEqual(posesA[i]);
          }
          expect(restoredState).toEqual(stateA);
        }
      ),
      PROPERTY_OPTIONS
    );
  });

  it('deep-copies snapshot and restore structures with zero shared references', () => {
    const state = createViewmodelSimState();
    const prng = createSeededPrng(77);
    stepViewmodelSim(
      state,
      makeInput({ dt: 1 / 60, minigunState: 'firing', spinProgress: 1, didFireVolley: true }),
      prng.next
    );

    const snap = snapshotViewmodelSimState(state);
    expect(snap.shells).not.toBe(state.shells);
    expect(snap.shells[0]).not.toBe(state.shells[0]);
    expect(snap.shells[0].position).not.toBe(state.shells[0].position);
    expect(snap.shells[0].velocity).not.toBe(state.shells[0].velocity);
    expect(snap.shells[0].rotation).not.toBe(state.shells[0].rotation);
    expect(snap.shells[0].angularVelocity).not.toBe(state.shells[0].angularVelocity);

    const restored = restoreViewmodelSimState(snap);
    expect(restored.shells).not.toBe(snap.shells);
    expect(restored.shells[0]).not.toBe(snap.shells[0]);
    expect(restored.shells[0].position).not.toBe(snap.shells[0].position);

    state.bobPhase = 999;
    state.shells[0].position[0] = 999;
    snap.shells[0].velocity[1] = -999;

    expect(snap.bobPhase).not.toBe(999);
    expect(snap.shells[0].position[0]).not.toBe(999);
    expect(restored.shells[0].velocity[1]).not.toBe(-999);
  });
});

describe('muzzle flash thresholds and RangeError guards', () => {
  it('hides muzzle flash at or below 0.01 and clamps opacity and light intensity above 0.01', () => {
    const state = createViewmodelSimState();
    const prng = createSeededPrng(5150);

    for (const alpha of [-0.5, 0, 0.005, 0.01]) {
      const pose = stepViewmodelSim(
        state,
        makeInput({ dt: 1 / 60, muzzleFlashAlpha: alpha }),
        prng.next
      );
      expect(pose.muzzleFlash.visible).toBe(false);
      expect(pose.muzzleFlash.alpha).toBe(0);
      expect(pose.muzzleFlash.starOpacity).toBe(0);
      expect(pose.muzzleFlash.coreOpacity).toBe(0);
      expect(pose.muzzleFlash.tongueOpacity).toBe(0);
      expect(pose.muzzleFlash.lightIntensity).toBe(0);
    }

    const firedPose = stepViewmodelSim(
      state,
      makeInput({
        dt: 1 / 60,
        minigunState: 'firing',
        spinProgress: 1,
        muzzleFlashAlpha: 0.6,
        didFireVolley: true,
      }),
      prng.next
    );
    expect(firedPose.muzzleFlash.visible).toBe(true);
    expect(firedPose.muzzleFlash.alpha).toBeCloseTo(0.6, 12);
    expect(firedPose.muzzleFlash.starOpacity).toBeCloseTo(0.6 * 0.95, 12);
    expect(firedPose.muzzleFlash.coreOpacity).toBeCloseTo(0.6, 12);
    expect(firedPose.muzzleFlash.tongueOpacity).toBeCloseTo(0.6 * 0.85, 12);
    expect(firedPose.muzzleFlash.lightIntensity).toBeCloseTo(0.6 * 0.55, 12);
    expect(firedPose.muzzleFlash.roll).toBeGreaterThanOrEqual(0);
    expect(firedPose.muzzleFlash.roll).toBeLessThan(Math.PI * 2);
    expect(firedPose.muzzleFlash.scale).toBeGreaterThanOrEqual(0.85);
    expect(firedPose.muzzleFlash.scale).toBeLessThan(0.85 + 0.32);
    expect(firedPose.muzzleFlash.tongueScale).toBeGreaterThanOrEqual(0.7);
    expect(firedPose.muzzleFlash.tongueScale).toBeLessThan(0.7 + 0.55);

    const clampedPose = stepViewmodelSim(
      state,
      makeInput({ dt: 1 / 60, muzzleFlashAlpha: 2.75 }),
      prng.next
    );
    expect(clampedPose.muzzleFlash.visible).toBe(true);
    expect(clampedPose.muzzleFlash.alpha).toBe(1);
    expect(clampedPose.muzzleFlash.starOpacity).toBeCloseTo(0.95, 12);
    expect(clampedPose.muzzleFlash.coreOpacity).toBe(1);
    expect(clampedPose.muzzleFlash.tongueOpacity).toBeCloseTo(0.85, 12);
    expect(clampedPose.muzzleFlash.lightIntensity).toBeCloseTo(0.55, 12);
    expect(clampedPose.muzzleFlash.roll).toBe(firedPose.muzzleFlash.roll);
    expect(clampedPose.muzzleFlash.scale).toBe(firedPose.muzzleFlash.scale);
    expect(clampedPose.muzzleFlash.tongueScale).toBe(firedPose.muzzleFlash.tongueScale);
  });

  it('throws RangeError without mutating state on non-finite numeric inputs', () => {
    const nonFiniteValues = [NaN, Infinity, -Infinity];
    const scalarFields = [
      'dt',
      'spinProgress',
      'barrelAngle',
      'muzzleFlashAlpha',
      'moveSpeedRatio',
    ] as const;

    for (const field of scalarFields) {
      for (const badValue of nonFiniteValues) {
        const state = createViewmodelSimState();
        const before = snapshotViewmodelSimState(state);
        expect(() =>
          stepViewmodelSim(state, makeInput({ [field]: badValue }))
        ).toThrow(RangeError);
        expect(state).toEqual(before);
      }
    }

    for (const badOrigin of [
      [NaN, 0, 0],
      [0, Infinity, 0],
      [0, 0, -Infinity],
    ] as const) {
      const state = createViewmodelSimState();
      const before = snapshotViewmodelSimState(state);
      expect(() =>
        stepViewmodelSim(state, makeInput({ didFireVolley: true, ejectOrigin: badOrigin }))
      ).toThrow(RangeError);
      expect(state).toEqual(before);
    }
  });

  it('throws RangeError on corrupted snapshots in restoreViewmodelSimState', () => {
    const base = snapshotViewmodelSimState(createViewmodelSimState());

    expect(() => restoreViewmodelSimState({ ...base, fireHeat: NaN })).toThrow(RangeError);
    expect(() => restoreViewmodelSimState({ ...base, shellCursor: -1 })).toThrow(RangeError);
    expect(() => restoreViewmodelSimState({ ...base, shellCursor: SHELL_POOL_SIZE })).toThrow(RangeError);
    expect(() => restoreViewmodelSimState({ ...base, shellCursor: 1.5 })).toThrow(RangeError);
    expect(() =>
      restoreViewmodelSimState({ ...base, shells: base.shells.slice(0, SHELL_POOL_SIZE - 1) })
    ).toThrow(RangeError);

    const badSlotSnap = snapshotViewmodelSimState(createViewmodelSimState());
    badSlotSnap.shells[0].position[2] = Infinity;
    expect(() => restoreViewmodelSimState(badSlotSnap)).toThrow(RangeError);
  });
});
