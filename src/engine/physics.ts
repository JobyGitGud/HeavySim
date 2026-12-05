import * as THREE from 'three';
import { TF2 } from '../constants/tf2';
import type { AABBCollider, MapCollider, RampCollider, SpawnPoint } from '../types';
import type { InputState } from './input';

export type PlayerMoveInput = Pick<
  InputState,
  'forward' | 'right' | 'jumpHeld' | 'jumpPressed' | 'crouch'
> & { walk?: boolean };

export interface PhysicsStepEvents {
  jumped: boolean;
  landed: boolean;
  landSpeed: number;
}

const EPS = 0.01;
const MAX_SUBSTEP_DT = 1 / 120;
const MAX_FRAME_DT = 0.05;
const GROUND_PROBE_DIST = 0.5;
const EYE_INTERP_RATE = 18;
const COYOTE_TIME_SEC = 0.08;
const JUMP_BUFFER_SEC = 0.1;

/**
 * Exact TF2 Heavy Source Engine movement and collision solver in Hammer Units (Y-up).
 * `pos` represents the player's feet position.
 */
export class PlayerPhysics {
  public readonly pos = new THREE.Vector3();
  public readonly vel = new THREE.Vector3();
  public isGrounded = false;
  public isCrouching = false;
  public eyeHeight: number = TF2.PLAYER_EYE_STAND;
  private coyoteTimer = 0;
  private jumpBufferTimer = 0;

  public reset(spawn: SpawnPoint): void {
    this.pos.set(spawn.x, spawn.y, spawn.z);
    this.vel.set(0, 0, 0);
    this.isGrounded = false;
    this.isCrouching = false;
    this.eyeHeight = TF2.PLAYER_EYE_STAND;
    this.coyoteTimer = 0;
    this.jumpBufferTimer = 0;
  }

  public getEyePosition(out?: THREE.Vector3): THREE.Vector3 {
    const target = out ?? new THREE.Vector3();
    return target.set(this.pos.x, this.pos.y + this.eyeHeight, this.pos.z);
  }

  public getHorizontalSpeed(): number {
    return Math.hypot(this.vel.x, this.vel.z);
  }

  public applyImpulse(v: THREE.Vector3): void {
    this.vel.add(v);
    if (v.y > 10) {
      this.isGrounded = false;
    }
  }

  public update(
    dt: number,
    move: PlayerMoveInput,
    yaw: number,
    isRevved: boolean,
    colliders: MapCollider[],
    canJump: boolean = !isRevved
  ): PhysicsStepEvents {
    const clampedDt = Math.min(Math.max(dt, 0), MAX_FRAME_DT);
    const events: PhysicsStepEvents = { jumped: false, landed: false, landSpeed: 0 };

    if (clampedDt <= 0) {
      return events;
    }

    const substeps = Math.max(1, Math.ceil(clampedDt / MAX_SUBSTEP_DT));
    const stepDt = clampedDt / substeps;

    if (!canJump) {
      this.jumpBufferTimer = 0;
    } else if (move.jumpPressed) {
      this.jumpBufferTimer = JUMP_BUFFER_SEC;
    }

    for (let i = 0; i < substeps; i++) {
      this.stepOnce(stepDt, move, yaw, isRevved, canJump, colliders, events);
    }

    const targetEye = this.isCrouching ? TF2.PLAYER_EYE_CROUCH : TF2.PLAYER_EYE_STAND;
    const eyeAlpha = 1 - Math.exp(-EYE_INTERP_RATE * clampedDt);
    this.eyeHeight += (targetEye - this.eyeHeight) * eyeAlpha;
    if (Math.abs(targetEye - this.eyeHeight) < 0.02) {
      this.eyeHeight = targetEye;
    }

    return events;
  }

  private stepOnce(
    dt: number,
    move: PlayerMoveInput,
    yaw: number,
    isRevved: boolean,
    canJump: boolean,
    colliders: MapCollider[],
    events: PhysicsStepEvents
  ): void {
    const hw = TF2.PLAYER_HALF_WIDTH;
    const crouchHeightDelta = TF2.PLAYER_STAND_HEIGHT - TF2.PLAYER_CROUCH_HEIGHT;

    if (this.isGrounded) {
      this.coyoteTimer = COYOTE_TIME_SEC;
    } else if (this.coyoteTimer > 0) {
      this.coyoteTimer = Math.max(0, this.coyoteTimer - dt);
    }

    let jumpedThisStep = false;
    if (canJump && this.jumpBufferTimer > 0 && (this.isGrounded || this.coyoteTimer > 0)) {
      this.vel.y = TF2.JUMP_SPEED;
      this.isGrounded = false;
      this.coyoteTimer = 0;
      this.jumpBufferTimer = 0;
      jumpedThisStep = true;
      events.jumped = true;
    } else if (this.jumpBufferTimer > 0) {
      this.jumpBufferTimer = Math.max(0, this.jumpBufferTimer - dt);
    }

    if (move.crouch) {
      if (!this.isCrouching) {
        if (!this.isGrounded) {
          this.pos.y += crouchHeightDelta;
          this.eyeHeight = TF2.PLAYER_EYE_CROUCH;
        }
        this.isCrouching = true;
      }
    } else if (this.isCrouching) {
      if (!this.isGrounded) {
        const floorBelow = this.findHighestFloorBelow(
          this.pos.x,
          this.pos.y + 0.1,
          this.pos.y - crouchHeightDelta,
          this.pos.z,
          hw,
          colliders
        );
        const drop = floorBelow !== null ? Math.max(0, this.pos.y - floorBelow) : crouchHeightDelta;
        const nextY = this.pos.y - drop;
        if (this.canStandAt(this.pos.x, nextY, this.pos.z, hw, colliders)) {
          this.pos.y = nextY;
          this.eyeHeight = Math.min(TF2.PLAYER_EYE_STAND, this.eyeHeight + drop);
          this.isCrouching = false;
        }
      } else if (this.canStandAt(this.pos.x, this.pos.y, this.pos.z, hw, colliders)) {
        this.isCrouching = false;
      }
    }

    const hullHeight = this.isCrouching ? TF2.PLAYER_CROUCH_HEIGHT : TF2.PLAYER_STAND_HEIGHT;

    const sinY = Math.sin(yaw);
    const cosY = Math.cos(yaw);
    const fwdX = -sinY;
    const fwdZ = -cosY;
    const rightX = cosY;
    const rightZ = -sinY;

    let wishX = fwdX * move.forward + rightX * move.right;
    let wishZ = fwdZ * move.forward + rightZ * move.right;
    const wishLen = Math.hypot(wishX, wishZ);
    if (wishLen > 1e-5) {
      wishX /= wishLen;
      wishZ /= wishLen;
    } else {
      wishX = 0;
      wishZ = 0;
    }

    let maxSpeed: number = TF2.SPEED_WALK;
    if (this.isCrouching) {
      maxSpeed = TF2.SPEED_CROUCH;
    } else if (isRevved && !canJump) {
      maxSpeed = move.walk ? TF2.SPEED_REVVED * 0.65 : TF2.SPEED_REVVED;
    } else if (move.walk) {
      maxSpeed = TF2.SPEED_SLOW_WALK;
    }

    if (move.forward < 0) {
      maxSpeed *= TF2.BACKWARD_MULTIPLIER;
    }

    const wishSpeed = wishLen > 1e-5 ? maxSpeed : 0;
    const airWishSpeed = wishLen > 1e-5 ? TF2.SPEED_WALK : 0;

    const wasGrounded = this.isGrounded;
    if (this.isGrounded) {
      this.applyFriction(dt);
      this.accelerate(wishX, wishZ, wishSpeed, TF2.ACCELERATE, dt);
      this.vel.y = 0;
    } else {
      this.airAccelerate(wishX, wishZ, airWishSpeed, TF2.AIR_ACCELERATE, dt);
      this.vel.y -= 0.5 * TF2.GRAVITY * dt;
    }

    // 5. Horizontal movement with smooth wall sliding, 18 HU step-up, and ramp climbing
    this.moveHorizontalWithStep(dt, hw, hullHeight, wasGrounded, colliders);

    // 6. Vertical movement and floor/ceiling resolution
    const prevY = this.pos.y;
    const preLandVelY = this.vel.y;
    this.pos.y += this.vel.y * dt;

    let hitFloor = false;
    if (this.vel.y <= 0) {
      const floorY = this.resolveFloorCollision(this.pos.x, prevY, this.pos.y, this.pos.z, hw, hullHeight, colliders);
      if (floorY !== null) {
        this.pos.y = floorY;
        this.vel.y = 0;
        hitFloor = true;
      }
    } else {
      const ceilY = this.resolveCeilingCollision(this.pos.x, prevY, this.pos.y, this.pos.z, hw, hullHeight, colliders);
      if (ceilY !== null) {
        this.pos.y = ceilY - hullHeight;
        this.vel.y = 0;
      }
    }

    // 7. Ground sticking for smooth downhill ramp/stair descent
    if (!hitFloor && !jumpedThisStep && this.vel.y <= 0) {
      const probeDist = wasGrounded ? TF2.STEP_HEIGHT : GROUND_PROBE_DIST;
      const supportY = this.findHighestFloorBelow(
        this.pos.x,
        this.pos.y + 0.1,
        this.pos.y - probeDist,
        this.pos.z,
        hw,
        colliders
      );
      if (supportY !== null) {
        this.pos.y = supportY;
        this.vel.y = 0;
        hitFloor = true;
      }
    }

    // Update grounded state and landing event
    if (hitFloor) {
      if (!wasGrounded && preLandVelY < -120) {
        events.landed = true;
        events.landSpeed = Math.max(events.landSpeed, Math.abs(preLandVelY));
      }
      this.isGrounded = true;
    } else {
      this.isGrounded = false;
      // Second half of gravity (Source FinishGravity)
      this.vel.y -= 0.5 * TF2.GRAVITY * dt;
    }

    // Emergency floor guard against falling into the void
    if (this.pos.y < -512) {
      this.pos.y = 0;
      this.vel.y = 0;
      this.isGrounded = true;
    }
  }

  private applyFriction(dt: number): void {
    const speed = Math.hypot(this.vel.x, this.vel.z);
    if (speed < 0.1) {
      this.vel.x = 0;
      this.vel.z = 0;
      return;
    }

    const control = speed < TF2.STOP_SPEED ? TF2.STOP_SPEED : speed;
    const drop = control * TF2.FRICTION * dt;
    let newSpeed = speed - drop;
    if (newSpeed < 0) newSpeed = 0;

    const scale = newSpeed / speed;
    this.vel.x *= scale;
    this.vel.z *= scale;
  }

  private accelerate(
    wishDirX: number,
    wishDirZ: number,
    wishSpeed: number,
    accel: number,
    dt: number
  ): void {
    if (wishSpeed <= 0) return;
    const currentSpeed = this.vel.x * wishDirX + this.vel.z * wishDirZ;
    const addSpeed = wishSpeed - currentSpeed;
    if (addSpeed <= 0) return;

    let accelSpeed = accel * wishSpeed * dt;
    if (accelSpeed > addSpeed) accelSpeed = addSpeed;

    this.vel.x += accelSpeed * wishDirX;
    this.vel.z += accelSpeed * wishDirZ;
  }

  private airAccelerate(
    wishDirX: number,
    wishDirZ: number,
    wishSpeed: number,
    accel: number,
    dt: number
  ): void {
    if (wishSpeed <= 0) return;
    const cappedWish = Math.min(wishSpeed, TF2.AIR_WISH_CAP);
    const currentSpeed = this.vel.x * wishDirX + this.vel.z * wishDirZ;
    const addSpeed = cappedWish - currentSpeed;
    if (addSpeed <= 0) return;

    let accelSpeed = accel * wishSpeed * dt;
    if (accelSpeed > addSpeed) accelSpeed = addSpeed;

    this.vel.x += accelSpeed * wishDirX;
    this.vel.z += accelSpeed * wishDirZ;
  }

  private moveHorizontalWithStep(
    dt: number,
    hw: number,
    hullHeight: number,
    wasGrounded: boolean,
    colliders: MapCollider[]
  ): void {
    const startX = this.pos.x;
    const startY = this.pos.y;
    const startZ = this.pos.z;
    const dx = this.vel.x * dt;
    const dz = this.vel.z * dt;

    if (Math.abs(dx) < 1e-6 && Math.abs(dz) < 1e-6) {
      return;
    }

    // Candidate 1: normal horizontal slide at current Y
    const normal = this.slideHorizontal(startX, startY, startZ, dx, dz, this.vel.x, this.vel.z, hw, hullHeight, colliders);

    // Candidate 2: Source StepMove (when grounded, or gently grazing a ramp while falling)
    const allowStep = wasGrounded || this.vel.y <= 0;
    if (allowStep && normal.blocked) {
      const maxStep = wasGrounded ? TF2.STEP_HEIGHT : 8;
      // Raise up by maxStep, stopping at any ceiling
      let steppedY = startY + maxStep;
      const ceilY = this.resolveCeilingCollision(startX, startY, steppedY, startZ, hw, hullHeight, colliders);
      if (ceilY !== null) {
        steppedY = Math.max(startY, ceilY - hullHeight - EPS);
      }

      if (steppedY > startY + 0.05) {
        const stepped = this.slideHorizontal(
          startX,
          steppedY,
          startZ,
          dx,
          dz,
          this.vel.x,
          this.vel.z,
          hw,
          hullHeight,
          colliders
        );

        const normalProgress = (normal.x - startX) * dx + (normal.z - startZ) * dz;
        const steppedProgress = (stepped.x - startX) * dx + (stepped.z - startZ) * dz;
        const steppedImproves =
          steppedProgress > normalProgress + 1e-9 ||
          (!stepped.blocked && normal.blocked && steppedProgress >= normalProgress);

        if (steppedImproves) {
          const floorY = this.findHighestFloorBelow(
            stepped.x,
            steppedY + 0.05,
            startY - 0.1,
            stepped.z,
            hw,
            colliders
          );

          const landedY = floorY !== null ? floorY : startY;
          if (
            landedY <= startY + maxStep + 0.05 &&
            !this.overlapsAny(stepped.x, landedY, stepped.z, hw, hullHeight, colliders)
          ) {
            this.pos.x = stepped.x;
            this.pos.y = landedY;
            this.pos.z = stepped.z;
            this.vel.x = stepped.vx;
            this.vel.z = stepped.vz;
            return;
          }
        }
      }
    }

    this.pos.x = normal.x;
    this.pos.z = normal.z;
    this.vel.x = normal.vx;
    this.vel.z = normal.vz;
  }

  private slideHorizontal(
    x: number,
    y: number,
    z: number,
    dx: number,
    dz: number,
    vx: number,
    vz: number,
    hw: number,
    hullHeight: number,
    colliders: MapCollider[]
  ): { x: number; z: number; vx: number; vz: number; blocked: boolean } {
    // Resolve larger displacement axis first to avoid snagging on outer corners
    if (Math.abs(dx) >= Math.abs(dz)) {
      const rx = this.resolveAxisX(x, y, z, dx, vx, hw, hullHeight, colliders);
      const rz = this.resolveAxisZ(rx.x, y, z, dz, vz, hw, hullHeight, colliders);
      return { x: rx.x, z: rz.z, vx: rx.vx, vz: rz.vz, blocked: rx.blocked || rz.blocked };
    } else {
      const rz = this.resolveAxisZ(x, y, z, dz, vz, hw, hullHeight, colliders);
      const rx = this.resolveAxisX(x, y, rz.z, dx, vx, hw, hullHeight, colliders);
      return { x: rx.x, z: rz.z, vx: rx.vx, vz: rz.vz, blocked: rx.blocked || rz.blocked };
    }
  }

  private resolveAxisX(
    x: number,
    y: number,
    z: number,
    dx: number,
    vx: number,
    hw: number,
    hullHeight: number,
    colliders: MapCollider[]
  ): { x: number; vx: number; blocked: boolean } {
    let nextX = x + dx;
    let nextVx = vx;
    let blocked = false;

    if (Math.abs(dx) < 1e-7) {
      return { x: nextX, vx: nextVx, blocked: false };
    }

    for (let i = 0; i < colliders.length; i++) {
      const c = colliders[i];
      if (c.kind === 'box') {
        if (
          z + hw <= c.minZ + EPS ||
          z - hw >= c.maxZ - EPS ||
          y + hullHeight <= c.minY + EPS ||
          y >= c.maxY - EPS
        ) {
          continue;
        }
        if (nextX + hw > c.minX && nextX - hw < c.maxX) {
          if (dx > 0 && x + hw <= c.minX + 1.0) {
            nextX = c.minX - hw;
            if (nextVx > 0) nextVx = 0;
            blocked = true;
          } else if (dx < 0 && x - hw >= c.maxX - 1.0) {
            nextX = c.maxX + hw;
            if (nextVx < 0) nextVx = 0;
            blocked = true;
          } else {
            // Already embedded slightly — push out toward nearest face
            const pushLeft = c.minX - hw;
            const pushRight = c.maxX + hw;
            if (Math.abs(x - pushLeft) < Math.abs(x - pushRight)) {
              nextX = Math.min(nextX, pushLeft);
              if (nextVx > 0) nextVx = 0;
            } else {
              nextX = Math.max(nextX, pushRight);
              if (nextVx < 0) nextVx = 0;
            }
            blocked = true;
          }
        }
      } else {
        // RampCollider horizontal X resolution at height y
        if (
          z + hw <= c.minZ + EPS ||
          z - hw >= c.maxZ - EPS ||
          y + hullHeight <= c.baseY + EPS ||
          y >= c.highY - EPS
        ) {
          continue;
        }
        const [effMinX, effMaxX] = PlayerPhysics.rampEffectiveXBounds(c, y, z, hw);
        if (effMinX >= effMaxX - EPS) continue;

        if (nextX + hw > effMinX && nextX - hw < effMaxX) {
          if (dx > 0 && x + hw <= effMinX + 2.0) {
            nextX = effMinX - hw;
            if (nextVx > 0) nextVx = 0;
            blocked = true;
          } else if (dx < 0 && x - hw >= effMaxX - 2.0) {
            nextX = effMaxX + hw;
            if (nextVx < 0) nextVx = 0;
            blocked = true;
          }
        }
      }
    }

    return { x: nextX, vx: nextVx, blocked };
  }

  private resolveAxisZ(
    x: number,
    y: number,
    z: number,
    dz: number,
    vz: number,
    hw: number,
    hullHeight: number,
    colliders: MapCollider[]
  ): { z: number; vz: number; blocked: boolean } {
    let nextZ = z + dz;
    let nextVz = vz;
    let blocked = false;

    if (Math.abs(dz) < 1e-7) {
      return { z: nextZ, vz: nextVz, blocked: false };
    }

    for (let i = 0; i < colliders.length; i++) {
      const c = colliders[i];
      if (c.kind === 'box') {
        if (
          x + hw <= c.minX + EPS ||
          x - hw >= c.maxX - EPS ||
          y + hullHeight <= c.minY + EPS ||
          y >= c.maxY - EPS
        ) {
          continue;
        }
        if (nextZ + hw > c.minZ && nextZ - hw < c.maxZ) {
          if (dz > 0 && z + hw <= c.minZ + 1.0) {
            nextZ = c.minZ - hw;
            if (nextVz > 0) nextVz = 0;
            blocked = true;
          } else if (dz < 0 && z - hw >= c.maxZ - 1.0) {
            nextZ = c.maxZ + hw;
            if (nextVz < 0) nextVz = 0;
            blocked = true;
          } else {
            const pushBack = c.minZ - hw;
            const pushFront = c.maxZ + hw;
            if (Math.abs(z - pushBack) < Math.abs(z - pushFront)) {
              nextZ = Math.min(nextZ, pushBack);
              if (nextVz > 0) nextVz = 0;
            } else {
              nextZ = Math.max(nextZ, pushFront);
              if (nextVz < 0) nextVz = 0;
            }
            blocked = true;
          }
        }
      } else {
        // RampCollider horizontal Z resolution at height y
        if (
          x + hw <= c.minX + EPS ||
          x - hw >= c.maxX - EPS ||
          y + hullHeight <= c.baseY + EPS ||
          y >= c.highY - EPS
        ) {
          continue;
        }
        const [effMinZ, effMaxZ] = PlayerPhysics.rampEffectiveZBounds(c, y, x, hw);
        if (effMinZ >= effMaxZ - EPS) continue;

        if (nextZ + hw > effMinZ && nextZ - hw < effMaxZ) {
          if (dz > 0 && z + hw <= effMinZ + 2.0) {
            nextZ = effMinZ - hw;
            if (nextVz > 0) nextVz = 0;
            blocked = true;
          } else if (dz < 0 && z - hw >= effMaxZ - 2.0) {
            nextZ = effMaxZ + hw;
            if (nextVz < 0) nextVz = 0;
            blocked = true;
          }
        }
      }
    }

    return { z: nextZ, vz: nextVz, blocked };
  }

  private resolveFloorCollision(
    x: number,
    prevY: number,
    nextY: number,
    z: number,
    hw: number,
    hullHeight: number,
    colliders: MapCollider[]
  ): number | null {
    let bestTop: number | null = null;

    for (let i = 0; i < colliders.length; i++) {
      const c = colliders[i];
      if (!PlayerPhysics.overlapsXZ(c, x, z, hw)) continue;

      let topY: number;
      let bottomY: number;
      if (c.kind === 'box') {
        topY = c.maxY;
        bottomY = c.minY;
      } else {
        topY = PlayerPhysics.rampSurfaceYAtOverlap(c, x, z, hw);
        bottomY = c.baseY;
      }

      if (nextY + hullHeight <= bottomY + EPS) continue;

      if (nextY <= topY && prevY >= topY - 4.0) {
        if (bestTop === null || topY > bestTop) {
          bestTop = topY;
        }
      }
    }

    return bestTop;
  }

  private resolveCeilingCollision(
    x: number,
    prevY: number,
    nextY: number,
    z: number,
    hw: number,
    hullHeight: number,
    colliders: MapCollider[]
  ): number | null {
    let lowestCeil: number | null = null;
    const prevTop = prevY + hullHeight;
    const nextTop = nextY + hullHeight;

    for (let i = 0; i < colliders.length; i++) {
      const c = colliders[i];
      if (!PlayerPhysics.overlapsXZ(c, x, z, hw)) continue;

      const bottomY = c.kind === 'box' ? c.minY : c.baseY;
      const topY = c.kind === 'box' ? c.maxY : PlayerPhysics.rampSurfaceYAtOverlap(c, x, z, hw);

      if (nextY >= topY - EPS) continue;

      if (nextTop > bottomY && prevTop <= bottomY + 4.0) {
        if (lowestCeil === null || bottomY < lowestCeil) {
          lowestCeil = bottomY;
        }
      }
    }

    return lowestCeil;
  }

  private findHighestFloorBelow(
    x: number,
    maxY: number,
    minY: number,
    z: number,
    hw: number,
    colliders: MapCollider[]
  ): number | null {
    let bestY: number | null = null;

    for (let i = 0; i < colliders.length; i++) {
      const c = colliders[i];
      if (!PlayerPhysics.overlapsXZ(c, x, z, hw)) continue;

      const topY = c.kind === 'box' ? c.maxY : PlayerPhysics.rampSurfaceYAtOverlap(c, x, z, hw);
      if (topY <= maxY && topY >= minY) {
        if (bestY === null || topY > bestY) {
          bestY = topY;
        }
      }
    }

    return bestY;
  }

  private canStandAt(
    x: number,
    y: number,
    z: number,
    hw: number,
    colliders: MapCollider[]
  ): boolean {
    const standTop = y + TF2.PLAYER_STAND_HEIGHT;
    const crouchTop = y + TF2.PLAYER_CROUCH_HEIGHT;

    for (let i = 0; i < colliders.length; i++) {
      const c = colliders[i];
      if (!PlayerPhysics.overlapsXZ(c, x, z, hw)) continue;

      const bottomY = c.kind === 'box' ? c.minY : c.baseY;
      const topY = c.kind === 'box' ? c.maxY : PlayerPhysics.rampSurfaceYAtOverlap(c, x, z, hw);

      // Ignore floors below our feet
      if (topY <= y + 0.5) continue;

      // Any solid intruding into the upper standing volume blocks uncrouching
      if (bottomY < standTop - EPS && topY > crouchTop - 1.0) {
        return false;
      }
    }

    return true;
  }

  private overlapsAny(
    x: number,
    y: number,
    z: number,
    hw: number,
    hullHeight: number,
    colliders: MapCollider[]
  ): boolean {
    for (let i = 0; i < colliders.length; i++) {
      const c = colliders[i];
      if (!PlayerPhysics.overlapsXZ(c, x, z, hw)) continue;

      if (c.kind === 'box') {
        if (y + hullHeight > c.minY + EPS && y < c.maxY - EPS) {
          return true;
        }
      } else {
        const surfY = PlayerPhysics.rampSurfaceYAtOverlap(c, x, z, hw);
        if (y + hullHeight > c.baseY + EPS && y < surfY - EPS) {
          return true;
        }
      }
    }
    return false;
  }

  private static overlapsXZ(
    c: AABBCollider | RampCollider,
    x: number,
    z: number,
    hw: number
  ): boolean {
    return (
      x + hw > c.minX + EPS &&
      x - hw < c.maxX - EPS &&
      z + hw > c.minZ + EPS &&
      z - hw < c.maxZ - EPS
    );
  }

  /**
   * Computes the highest point of a ramp's sloped surface inside the player's XZ footprint overlap.
   */
  private static rampSurfaceYAtOverlap(
    r: RampCollider,
    x: number,
    z: number,
    hw: number
  ): number {
    let t = 0;
    switch (r.uphillDir) {
      case '+x': {
        const sampleX = Math.min(x + hw, r.maxX);
        t = (sampleX - r.minX) / Math.max(1e-5, r.maxX - r.minX);
        break;
      }
      case '-x': {
        const sampleX = Math.max(x - hw, r.minX);
        t = (r.maxX - sampleX) / Math.max(1e-5, r.maxX - r.minX);
        break;
      }
      case '+z': {
        const sampleZ = Math.min(z + hw, r.maxZ);
        t = (sampleZ - r.minZ) / Math.max(1e-5, r.maxZ - r.minZ);
        break;
      }
      case '-z': {
        const sampleZ = Math.max(z - hw, r.minZ);
        t = (r.maxZ - sampleZ) / Math.max(1e-5, r.maxZ - r.minZ);
        break;
      }
    }
    const clampedT = Math.max(0, Math.min(1, t));
    return r.lowY + (r.highY - r.lowY) * clampedT;
  }

  /**
   * Effective solid X interval of a ramp prism at player feet height `y`.
   */
  private static rampEffectiveXBounds(
    r: RampCollider,
    y: number,
    z: number,
    hw: number
  ): [number, number] {
    if (r.uphillDir === '+x' || r.uphillDir === '-x') {
      const spanY = Math.max(1e-5, r.highY - r.lowY);
      const t = Math.max(0, Math.min(1, (y - r.lowY) / spanY));
      if (r.uphillDir === '+x') {
        const slopeX = r.minX + t * (r.maxX - r.minX);
        return [slopeX, r.maxX];
      } else {
        const slopeX = r.maxX - t * (r.maxX - r.minX);
        return [r.minX, slopeX];
      }
    } else {
      // Ramp slopes along Z: check if the ramp surface over our Z overlap rises above y
      const surfY = PlayerPhysics.rampSurfaceYAtOverlap(r, (r.minX + r.maxX) * 0.5, z, hw);
      if (y >= surfY - EPS) return [0, 0];
      return [r.minX, r.maxX];
    }
  }

  /**
   * Effective solid Z interval of a ramp prism at player feet height `y`.
   */
  private static rampEffectiveZBounds(
    r: RampCollider,
    y: number,
    x: number,
    hw: number
  ): [number, number] {
    if (r.uphillDir === '+z' || r.uphillDir === '-z') {
      const spanY = Math.max(1e-5, r.highY - r.lowY);
      const t = Math.max(0, Math.min(1, (y - r.lowY) / spanY));
      if (r.uphillDir === '+z') {
        const slopeZ = r.minZ + t * (r.maxZ - r.minZ);
        return [slopeZ, r.maxZ];
      } else {
        const slopeZ = r.maxZ - t * (r.maxZ - r.minZ);
        return [r.minZ, slopeZ];
      }
    } else {
      // Ramp slopes along X: check if the ramp surface over our X overlap rises above y
      const surfY = PlayerPhysics.rampSurfaceYAtOverlap(r, x, (r.minZ + r.maxZ) * 0.5, hw);
      if (y >= surfY - EPS) return [0, 0];
      return [r.minZ, r.maxZ];
    }
  }
}
