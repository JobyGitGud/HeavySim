import * as THREE from 'three';
import { TF2 } from '../constants/tf2';
import type { MinigunState } from '../types';

export type FireVolleyCallback = (spreadRatio: number, rampProgress: number) => void;

export interface MinigunSnapshot {
  state: MinigunState;
  spinProgress: number;
  rampProgress: number;
  barrelAngle: number;
  muzzleFlashAlpha: number;
  fireTimer: number;
  revInitiatedFromLowSpin: boolean;
}

const BARREL_MAX_SPIN_RAD_PER_SEC = 23;
const BARREL_FIRE_BOOST_RAD_PER_SEC = 6;
const MUZZLE_FLASH_DECAY_RATE = 18;
const MAX_VOLLEYS_PER_FRAME = 2;
const JUMP_REV_GRACE_SPIN = 0.09;
const FRESH_REV_SPIN_THRESHOLD = 0.15;
const MAX_UNIT_SAMPLE = 1 - Number.EPSILON / 2;
const VALID_MINIGUN_STATES: ReadonlySet<MinigunState> = new Set<MinigunState>([
  'idle',
  'spinning_up',
  'spun_up',
  'firing',
  'spinning_down',
]);

function sanitizeUnitSample(value: number): number {
  if (!Number.isFinite(value) || value <= 0) {
    return 0;
  }
  if (value >= 1) {
    return MAX_UNIT_SAMPLE;
  }
  return value;
}

export function sampleSpreadDirection(
  forward: THREE.Vector3,
  right: THREE.Vector3,
  up: THREE.Vector3,
  spreadRatio: number,
  out?: THREE.Vector3,
  nextRandom: () => number = Math.random
): THREE.Vector3 {
  const r = Math.sqrt(sanitizeUnitSample(nextRandom())) * spreadRatio;
  const theta = sanitizeUnitSample(nextRandom()) * Math.PI * 2;
  const offsetX = Math.cos(theta) * r;
  const offsetY = Math.sin(theta) * r;

  const target = out ?? new THREE.Vector3();
  return target
    .copy(forward)
    .addScaledVector(right, offsetX)
    .addScaledVector(up, offsetY)
    .normalize();
}

export class MinigunController {
  public state: MinigunState = 'idle';
  public spinProgress = 0;
  public rampProgress = 0;
  public barrelAngle = 0;
  public muzzleFlashAlpha = 0;

  private fireTimer = 0;
  private revInitiatedFromLowSpin = false;

  public reset(): void {
    this.state = 'idle';
    this.spinProgress = 0;
    this.rampProgress = 0;
    this.barrelAngle = 0;
    this.muzzleFlashAlpha = 0;
    this.fireTimer = 0;
    this.revInitiatedFromLowSpin = false;
  }

  public captureSnapshot(): MinigunSnapshot {
    return {
      state: this.state,
      spinProgress: this.spinProgress,
      rampProgress: this.rampProgress,
      barrelAngle: this.barrelAngle,
      muzzleFlashAlpha: this.muzzleFlashAlpha,
      fireTimer: this.fireTimer,
      revInitiatedFromLowSpin: this.revInitiatedFromLowSpin,
    };
  }

  public restoreSnapshot(snapshot: MinigunSnapshot): void {
    if (typeof snapshot !== 'object' || snapshot === null || Array.isArray(snapshot)) {
      throw new RangeError('Invalid minigun snapshot: expected an object');
    }

    const {
      state,
      spinProgress,
      rampProgress,
      barrelAngle,
      muzzleFlashAlpha,
      fireTimer,
      revInitiatedFromLowSpin,
    } = snapshot;

    if (typeof state !== 'string' || !VALID_MINIGUN_STATES.has(state)) {
      throw new RangeError(`Invalid minigun snapshot state: ${String(state)}`);
    }
    if (!Number.isFinite(spinProgress) || spinProgress < 0 || spinProgress > 1) {
      throw new RangeError(`Invalid minigun snapshot spinProgress: ${String(spinProgress)}`);
    }
    if (!Number.isFinite(rampProgress) || rampProgress < 0 || rampProgress > 1) {
      throw new RangeError(`Invalid minigun snapshot rampProgress: ${String(rampProgress)}`);
    }
    if (!Number.isFinite(barrelAngle)) {
      throw new RangeError(`Invalid minigun snapshot barrelAngle: ${String(barrelAngle)}`);
    }
    if (!Number.isFinite(muzzleFlashAlpha) || muzzleFlashAlpha < 0 || muzzleFlashAlpha > 1) {
      throw new RangeError(
        `Invalid minigun snapshot muzzleFlashAlpha: ${String(muzzleFlashAlpha)}`
      );
    }
    if (!Number.isFinite(fireTimer) || fireTimer < 0) {
      throw new RangeError(`Invalid minigun snapshot fireTimer: ${String(fireTimer)}`);
    }
    if (typeof revInitiatedFromLowSpin !== 'boolean') {
      throw new RangeError(
        `Invalid minigun snapshot revInitiatedFromLowSpin: ${String(revInitiatedFromLowSpin)}`
      );
    }

    this.state = state;
    this.spinProgress = spinProgress;
    this.rampProgress = rampProgress;
    this.barrelAngle = barrelAngle;
    this.muzzleFlashAlpha = muzzleFlashAlpha;
    this.fireTimer = fireTimer;
    this.revInitiatedFromLowSpin = revInitiatedFromLowSpin;
  }

  public isRevved(): boolean {
    return (
      this.state === 'spinning_up' ||
      this.state === 'spun_up' ||
      this.state === 'firing'
    );
  }

  public canStartJumpRev(): boolean {
    if (!this.isRevved()) return true;
    return (
      this.state === 'spinning_up' &&
      this.revInitiatedFromLowSpin &&
      this.spinProgress <= JUMP_REV_GRACE_SPIN
    );
  }

  public getCurrentSpreadRatio(): number {
    const spreadMult =
      TF2.MINIGUN_INITIAL_SPREAD_MULT +
      (1.0 - TF2.MINIGUN_INITIAL_SPREAD_MULT) * this.rampProgress;
    return TF2.MINIGUN_SPREAD_RATIO * spreadMult;
  }

  public update(
    dt: number,
    fireHeld: boolean,
    altFireHeld: boolean,
    onFireVolley?: FireVolleyCallback
  ): boolean {
    const safeDt = Math.max(0, Math.min(dt, 0.1));
    const wantSpin = fireHeld || altFireHeld;
    const wantFire = fireHeld;
    const wasRevved = this.isRevved();

    if (wantSpin) {
      if (!wasRevved) {
        this.revInitiatedFromLowSpin = this.spinProgress <= FRESH_REV_SPIN_THRESHOLD;
      }
      if (this.spinProgress < 1) {
        this.state = 'spinning_up';
        this.spinProgress = Math.min(1, this.spinProgress + safeDt / TF2.MINIGUN_SPINUP_TIME);
        if (this.spinProgress >= 1) {
          this.spinProgress = 1;
          this.revInitiatedFromLowSpin = false;
          this.state = wantFire ? 'firing' : 'spun_up';
        }
      } else {
        this.revInitiatedFromLowSpin = false;
        this.state = wantFire ? 'firing' : 'spun_up';
      }
    } else {
      this.revInitiatedFromLowSpin = false;
      if (this.spinProgress > 0) {
        this.state = 'spinning_down';
        this.spinProgress = Math.max(0, this.spinProgress - safeDt / TF2.MINIGUN_SPINDOWN_TIME);
        if (this.spinProgress <= 0) {
          this.spinProgress = 0;
          this.state = 'idle';
        }
      } else {
        this.state = 'idle';
      }
    }

    if (this.state === 'spun_up' || this.state === 'firing') {
      this.rampProgress = Math.min(1, this.rampProgress + safeDt / TF2.MINIGUN_RAMPUP_DURATION);
    } else {
      this.rampProgress = Math.max(0, this.rampProgress - safeDt / TF2.MINIGUN_RAMPUP_DURATION);
    }

    let didFire = false;
    this.fireTimer = Math.max(0, this.fireTimer - safeDt);

    if (this.state === 'firing') {
      let volleys = 0;
      while (this.fireTimer <= 0 && volleys < MAX_VOLLEYS_PER_FRAME) {
        this.fireTimer += TF2.MINIGUN_FIRE_INTERVAL;
        this.muzzleFlashAlpha = 1.0;
        didFire = true;
        volleys++;
        if (onFireVolley) {
          onFireVolley(this.getCurrentSpreadRatio(), this.rampProgress);
        }
      }
      if (this.fireTimer < 0) {
        this.fireTimer = 0;
      }
    }

    if (!didFire && this.muzzleFlashAlpha > 0) {
      this.muzzleFlashAlpha = Math.max(0, this.muzzleFlashAlpha - safeDt * MUZZLE_FLASH_DECAY_RATE);
    }

    const spinCurve = this.spinProgress * (0.25 + 0.75 * this.spinProgress);
    const fireBoost = this.state === 'firing' ? BARREL_FIRE_BOOST_RAD_PER_SEC : 0;
    const angularSpeed = spinCurve * BARREL_MAX_SPIN_RAD_PER_SEC + fireBoost;
    this.barrelAngle = (this.barrelAngle + angularSpeed * safeDt) % (Math.PI * 2);

    return didFire;
  }
}
