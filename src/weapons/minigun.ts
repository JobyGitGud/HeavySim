import * as THREE from 'three';
import { TF2 } from '../constants/tf2';
import type { MinigunState } from '../types';

export type FireVolleyCallback = (spreadRatio: number, rampProgress: number) => void;

const BARREL_MAX_SPIN_RAD_PER_SEC = 23;
const BARREL_FIRE_BOOST_RAD_PER_SEC = 6;
const MUZZLE_FLASH_DECAY_RATE = 18;
const MAX_VOLLEYS_PER_FRAME = 2;
const JUMP_REV_GRACE_SPIN = 0.09;
const FRESH_REV_SPIN_THRESHOLD = 0.15;

export function sampleSpreadDirection(
  forward: THREE.Vector3,
  right: THREE.Vector3,
  up: THREE.Vector3,
  spreadRatio: number,
  out?: THREE.Vector3
): THREE.Vector3 {
  const r = Math.sqrt(Math.random()) * spreadRatio;
  const theta = Math.random() * Math.PI * 2;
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
