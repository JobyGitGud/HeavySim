import * as THREE from 'three';
import { TF2 } from '../constants/tf2';
import type { MinigunState } from '../types';

export type FireVolleyCallback = (spreadRatio: number, rampProgress: number) => void;

const BARREL_MAX_SPIN_RAD_PER_SEC = 23;
const BARREL_FIRE_BOOST_RAD_PER_SEC = 6;
const MUZZLE_FLASH_DECAY_RATE = 18;
const MAX_VOLLEYS_PER_FRAME = 2;

/**
 * Uniform disk sampling inside a circular spread cone of radius `spreadRatio`
 * (e.g. 1/30 = 30:1 TF2 Stock Minigun cone).
 */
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

/**
 * Exact TF2 Stock Minigun ("Sasha") state machine, spin-up/down timing,
 * 1.0s Love & War accuracy/damage ramp-up, and 10 volleys/sec (40 bullets/sec) firing cadence.
 */
export class MinigunController {
  public state: MinigunState = 'idle';
  public spinProgress = 0; // 0..1
  public rampProgress = 0; // 0..1
  public barrelAngle = 0; // radians
  public muzzleFlashAlpha = 0; // 0..1

  private fireTimer = 0;

  public reset(): void {
    this.state = 'idle';
    this.spinProgress = 0;
    this.rampProgress = 0;
    this.barrelAngle = 0;
    this.muzzleFlashAlpha = 0;
    this.fireTimer = 0;
  }

  /**
   * True whenever Sasha is revving, spun up, firing, or spinning down
   * (used by PlayerPhysics for TF2 Heavy's grounded revved movement speed).
   */
  public isRevved(): boolean {
    return this.state !== 'idle';
  }

  /**
   * Current circular spread cone radius per unit distance, tightening from
   * 1.45x -> 1.0x over the 1.0s spin/fire ramp-up.
   */
  public getCurrentSpreadRatio(): number {
    const spreadMult =
      TF2.MINIGUN_INITIAL_SPREAD_MULT +
      (1.0 - TF2.MINIGUN_INITIAL_SPREAD_MULT) * this.rampProgress;
    return TF2.MINIGUN_SPREAD_RATIO * spreadMult;
  }

  /**
   * Advance Sasha state machine by `dt` seconds.
   * Returns `true` if at least one volley fired during this update.
   */
  public update(
    dt: number,
    fireHeld: boolean,
    altFireHeld: boolean,
    onFireVolley?: FireVolleyCallback
  ): boolean {
    const safeDt = Math.max(0, Math.min(dt, 0.1));
    const wantSpin = fireHeld || altFireHeld;
    const wantFire = fireHeld;

    // 1. State transitions & 0.87s spin-up / spin-down
    if (wantSpin) {
      if (this.spinProgress < 1) {
        this.state = 'spinning_up';
        this.spinProgress = Math.min(1, this.spinProgress + safeDt / TF2.MINIGUN_SPINUP_TIME);
        if (this.spinProgress >= 1) {
          this.spinProgress = 1;
          this.state = wantFire ? 'firing' : 'spun_up';
        }
      } else {
        this.state = wantFire ? 'firing' : 'spun_up';
      }
    } else {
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

    // 2. 1.0s accuracy & damage ramp-up while spun up / firing; decays over 1.0s when unrevved
    if (this.state === 'spun_up' || this.state === 'firing') {
      this.rampProgress = Math.min(1, this.rampProgress + safeDt / TF2.MINIGUN_RAMPUP_DURATION);
    } else {
      this.rampProgress = Math.max(0, this.rampProgress - safeDt / TF2.MINIGUN_RAMPUP_DURATION);
    }

    // 3. Firing cadence (0.1s interval = 10 volleys/sec, infinite ammo)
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
      // Prevent timer backlog on extreme hitches
      if (this.fireTimer < 0) {
        this.fireTimer = 0;
      }
    }

    // 4. Decay muzzle flash & advance barrel rotation for viewmodel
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
