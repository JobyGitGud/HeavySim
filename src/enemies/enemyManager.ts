import * as THREE from 'three';
import { TF2 } from '../constants/tf2';
import type {
  AABBCollider,
  BulletHitResult,
  EnemyClassId,
  EnemyClassSpec,
  MapCollider,
  PlayerDamageEvent,
  RampCollider,
  SpawnPoint,
} from '../types';
import { createEnemyModel, ENEMY_SPECS, type EnemyModelRig } from './models';

export interface EnemyManagerCallbacks {
  onPlayerDamage: (ev: PlayerDamageEvent) => void;
  onWaveStart: (wave: number) => void;
  onWaveClear: (wave: number) => void;
  onExplosion: (pos: THREE.Vector3, radius: number, distToPlayer: number) => void;
  /** Fired whenever an enemy launches a rocket/pipe/pellets/flame/flare/heavy bullet. */
  onEnemyFire?: (classId: EnemyClassId, distToPlayer: number) => void;
}

export interface WaveInfo {
  wave: number;
  waveState: 'active' | 'intermission';
  waveIntermissionSec: number;
  enemiesRemaining: number;
  enemiesAlive: number;
}

type ProjectileKind = 'rocket' | 'pipe' | 'flare' | 'flame' | 'pellet' | 'bullet';

interface EnemyEntity {
  id: number;
  classId: EnemyClassId;
  spec: EnemyClassSpec;
  rig: EnemyModelRig;
  hp: number;
  maxHp: number;
  state: 'alive' | 'dying';
  pos: THREE.Vector3;
  vel: THREE.Vector3;
  yaw: number;
  grounded: boolean;
  age: number;
  walkPhase: number;
  hitFlashTimer: number;
  deathTimer: number;
  deathSpinAxis: THREE.Vector3;

  // AI steering & behavior timers
  strafeDir: number;
  strafeTimer: number;
  avoidDir: number;
  avoidTimer: number;
  stuckTimer: number;
  lastCheckPos: THREE.Vector3;

  // Class-specific action timers
  attackCooldown: number;
  jumpCooldown: number;
  doubleJumpPending: boolean;
  doubleJumpDelay: number;

  // Heavy spin-up & burst state
  heavyPhase: 'idle' | 'spinup' | 'firing';
  heavyPhaseTimer: number;
  heavyShotTimer: number;
}

interface EnemyProjectile {
  kind: ProjectileKind;
  mesh: THREE.Object3D;
  pos: THREE.Vector3;
  vel: THREE.Vector3;
  age: number;
  maxAge: number;
  gravity: number;
  splashRadius: number;
  directDamage: number;
  splashDamage: number;
  bouncesLeft: number;
  attackerName: string;
  radius: number;
}

interface ColliderHit {
  dist: number;
  point: THREE.Vector3;
  normal: THREE.Vector3;
}

const WAVE_INTERMISSION_SEC = 3.5;
const MIN_SPAWN_DIST_FROM_PLAYER = 380;
const HIT_FLASH_DURATION = 0.08;
const DEATH_DURATION = 0.65;

// Shared projectile geometries & materials
const ROCKET_BODY_GEO = new THREE.CylinderGeometry(2.6, 2.2, 16, 8);
ROCKET_BODY_GEO.rotateX(Math.PI * 0.5);
const ROCKET_GLOW_GEO = new THREE.SphereGeometry(4.4, 8, 6);
const PIPE_GEO = new THREE.CylinderGeometry(3.4, 3.4, 9.5, 8);
PIPE_GEO.rotateX(Math.PI * 0.5);
const PIPE_STRIPE_GEO = new THREE.CylinderGeometry(3.7, 3.7, 2.6, 8);
PIPE_STRIPE_GEO.rotateX(Math.PI * 0.5);
const FLARE_GEO = new THREE.SphereGeometry(3.6, 8, 6);
const FLAME_GEO = new THREE.DodecahedronGeometry(6.5, 0);
const BOLT_GEO = new THREE.CylinderGeometry(0.9, 0.9, 18, 5);
BOLT_GEO.rotateX(Math.PI * 0.5);

const ROCKET_BODY_MAT = new THREE.MeshStandardMaterial({
  color: 0x3b6dc4,
  roughness: 0.4,
  metalness: 0.5,
  emissive: 0x1a386e,
  emissiveIntensity: 0.6,
});
const ROCKET_GLOW_MAT = new THREE.MeshBasicMaterial({
  color: 0xff9f38,
  transparent: true,
  opacity: 0.9,
});
const PIPE_BODY_MAT = new THREE.MeshStandardMaterial({
  color: 0x2f3b4a,
  roughness: 0.45,
  metalness: 0.45,
});
const PIPE_STRIPE_MAT = new THREE.MeshBasicMaterial({
  color: 0x5ab0ff,
});
const FLARE_MAT = new THREE.MeshBasicMaterial({
  color: 0xff8c2b,
});
const FLAME_BASE_MAT = new THREE.MeshBasicMaterial({
  color: 0xff7b24,
  transparent: true,
  opacity: 0.78,
  depthWrite: false,
});
const PELLET_MAT = new THREE.MeshBasicMaterial({
  color: 0xffe49c,
});
const BULLET_MAT = new THREE.MeshBasicMaterial({
  color: 0x99d1ff,
});

// Scratch vectors to avoid per-frame allocations
const _vA = new THREE.Vector3();
const _vB = new THREE.Vector3();
const _vC = new THREE.Vector3();
const _vD = new THREE.Vector3();
const _vE = new THREE.Vector3();
const _rayDir = new THREE.Vector3();

// Shared (non-allocating) raycast result scratch. Consumers must use immediately.
const _boxHit = { t: 0, nx: 0, ny: 0, nz: 0 };
const _colHit: ColliderHit = {
  dist: 0,
  point: new THREE.Vector3(),
  normal: new THREE.Vector3(),
};
// Shared bullet result (consumed immediately by game.ts each shot)
const _bulletHit: BulletHitResult = {
  enemyId: 0,
  enemyClass: 'scout',
  enemyName: '',
  point: new THREE.Vector3(),
  distance: 0,
  damage: 0,
  killed: false,
  enemyHeadPos: new THREE.Vector3(),
};

// Ramp convex-clipping state (module-level so no closure is allocated per ray)
let _cpMin = 0;
let _cpMax = 0;
let _cpNx = 0;
let _cpNy = 0;
let _cpNz = 0;
let _cpOx = 0;
let _cpOy = 0;
let _cpOz = 0;
let _cpDx = 0;
let _cpDy = 0;
let _cpDz = 0;

function clipPlane(nx: number, ny: number, nz: number, d: number): boolean {
  const denom = nx * _cpDx + ny * _cpDy + nz * _cpDz;
  const dist = d - (nx * _cpOx + ny * _cpOy + nz * _cpOz);
  if (Math.abs(denom) < 1e-8) {
    return dist >= 0;
  }
  const t = dist / denom;
  if (denom < 0) {
    // Entering half-space
    if (t > _cpMin) {
      _cpMin = t;
      _cpNx = nx;
      _cpNy = ny;
      _cpNz = nz;
    }
  } else if (t < _cpMax) {
    // Leaving half-space
    _cpMax = t;
  }
  return _cpMin <= _cpMax;
}
const _flashColor = new THREE.Color(0xfff4d6);
const _zeroColor = new THREE.Color(0x000000);

function getRampSurfaceY(ramp: RampCollider, x: number, z: number): number {
  let t = 0;
  if (ramp.uphillDir === '+x') {
    const span = Math.max(0.001, ramp.maxX - ramp.minX);
    t = (x - ramp.minX) / span;
  } else if (ramp.uphillDir === '-x') {
    const span = Math.max(0.001, ramp.maxX - ramp.minX);
    t = (ramp.maxX - x) / span;
  } else if (ramp.uphillDir === '+z') {
    const span = Math.max(0.001, ramp.maxZ - ramp.minZ);
    t = (z - ramp.minZ) / span;
  } else {
    const span = Math.max(0.001, ramp.maxZ - ramp.minZ);
    t = (ramp.maxZ - z) / span;
  }
  const clamped = t < 0 ? 0 : t > 1 ? 1 : t;
  return ramp.lowY + clamped * (ramp.highY - ramp.lowY);
}

function raycastBox(
  ox: number,
  oy: number,
  oz: number,
  dx: number,
  dy: number,
  dz: number,
  maxDist: number,
  box: AABBCollider
): { t: number; nx: number; ny: number; nz: number } | null {
  let tMin = 0;
  let tMax = maxDist;
  let hitNx = 0;
  let hitNy = 0;
  let hitNz = 0;

  // X slab
  if (Math.abs(dx) < 1e-8) {
    if (ox < box.minX || ox > box.maxX) return null;
  } else {
    const inv = 1 / dx;
    let t1 = (box.minX - ox) * inv;
    let t2 = (box.maxX - ox) * inv;
    let nx = -1;
    if (t1 > t2) {
      const tmp = t1;
      t1 = t2;
      t2 = tmp;
      nx = 1;
    }
    if (t1 > tMin) {
      tMin = t1;
      hitNx = nx;
      hitNy = 0;
      hitNz = 0;
    }
    if (t2 < tMax) tMax = t2;
    if (tMin > tMax) return null;
  }

  // Y slab
  if (Math.abs(dy) < 1e-8) {
    if (oy < box.minY || oy > box.maxY) return null;
  } else {
    const inv = 1 / dy;
    let t1 = (box.minY - oy) * inv;
    let t2 = (box.maxY - oy) * inv;
    let ny = -1;
    if (t1 > t2) {
      const tmp = t1;
      t1 = t2;
      t2 = tmp;
      ny = 1;
    }
    if (t1 > tMin) {
      tMin = t1;
      hitNx = 0;
      hitNy = ny;
      hitNz = 0;
    }
    if (t2 < tMax) tMax = t2;
    if (tMin > tMax) return null;
  }

  // Z slab
  if (Math.abs(dz) < 1e-8) {
    if (oz < box.minZ || oz > box.maxZ) return null;
  } else {
    const inv = 1 / dz;
    let t1 = (box.minZ - oz) * inv;
    let t2 = (box.maxZ - oz) * inv;
    let nz = -1;
    if (t1 > t2) {
      const tmp = t1;
      t1 = t2;
      t2 = tmp;
      nz = 1;
    }
    if (t1 > tMin) {
      tMin = t1;
      hitNx = 0;
      hitNy = 0;
      hitNz = nz;
    }
    if (t2 < tMax) tMax = t2;
    if (tMin > tMax) return null;
  }

  if (tMin < 0 || tMin > maxDist) return null;
  _boxHit.t = tMin;
  _boxHit.nx = hitNx;
  _boxHit.ny = hitNy;
  _boxHit.nz = hitNz;
  return _boxHit;
}

function raycastRamp(
  ox: number,
  oy: number,
  oz: number,
  dx: number,
  dy: number,
  dz: number,
  maxDist: number,
  ramp: RampCollider
): { t: number; nx: number; ny: number; nz: number } | null {
  // Convex 6-plane intersection for the ramp prism (module-level clip state, no closures)
  _cpMin = 0;
  _cpMax = maxDist;
  _cpNx = 0;
  _cpNy = 1;
  _cpNz = 0;
  _cpOx = ox;
  _cpOy = oy;
  _cpOz = oz;
  _cpDx = dx;
  _cpDy = dy;
  _cpDz = dz;

  // Axis-aligned side walls & base
  if (!clipPlane(-1, 0, 0, -ramp.minX)) return null;
  if (!clipPlane(1, 0, 0, ramp.maxX)) return null;
  if (!clipPlane(0, 0, -1, -ramp.minZ)) return null;
  if (!clipPlane(0, 0, 1, ramp.maxZ)) return null;
  if (!clipPlane(0, -1, 0, -ramp.baseY)) return null;

  // Sloped top plane: n . p <= d
  const rise = ramp.highY - ramp.lowY;
  let snx = 0;
  const sny = 1;
  let snz = 0;
  let sd = 0;

  if (ramp.uphillDir === '+x') {
    const run = Math.max(0.001, ramp.maxX - ramp.minX);
    const slope = rise / run;
    const invLen = 1 / Math.hypot(slope, 1);
    snx = -slope * invLen;
    const ny = sny * invLen;
    sd = snx * ramp.minX + ny * ramp.lowY;
    if (!clipPlane(snx, ny, 0, sd)) return null;
  } else if (ramp.uphillDir === '-x') {
    const run = Math.max(0.001, ramp.maxX - ramp.minX);
    const slope = rise / run;
    const invLen = 1 / Math.hypot(slope, 1);
    snx = slope * invLen;
    const ny = sny * invLen;
    sd = snx * ramp.maxX + ny * ramp.lowY;
    if (!clipPlane(snx, ny, 0, sd)) return null;
  } else if (ramp.uphillDir === '+z') {
    const run = Math.max(0.001, ramp.maxZ - ramp.minZ);
    const slope = rise / run;
    const invLen = 1 / Math.hypot(slope, 1);
    snz = -slope * invLen;
    const ny = sny * invLen;
    sd = snz * ramp.minZ + ny * ramp.lowY;
    if (!clipPlane(0, ny, snz, sd)) return null;
  } else {
    const run = Math.max(0.001, ramp.maxZ - ramp.minZ);
    const slope = rise / run;
    const invLen = 1 / Math.hypot(slope, 1);
    snz = slope * invLen;
    const ny = sny * invLen;
    sd = snz * ramp.maxZ + ny * ramp.lowY;
    if (!clipPlane(0, ny, snz, sd)) return null;
  }

  if (_cpMin < 0 || _cpMin > maxDist) return null;
  _boxHit.t = _cpMin;
  _boxHit.nx = _cpNx;
  _boxHit.ny = _cpNy;
  _boxHit.nz = _cpNz;
  return _boxHit;
}

function raycastColliders(
  origin: THREE.Vector3,
  dir: THREE.Vector3,
  maxDist: number,
  colliders: MapCollider[]
): ColliderHit | null {
  let bestT = maxDist;
  let found = false;
  let bnx = 0;
  let bny = 0;
  let bnz = 0;

  const ox = origin.x;
  const oy = origin.y;
  const oz = origin.z;
  const dx = dir.x;
  const dy = dir.y;
  const dz = dir.z;

  for (let i = 0; i < colliders.length; i++) {
    const c = colliders[i];
    const hit =
      c.kind === 'box'
        ? raycastBox(ox, oy, oz, dx, dy, dz, bestT, c)
        : raycastRamp(ox, oy, oz, dx, dy, dz, bestT, c);
    if (hit && hit.t < bestT) {
      bestT = hit.t;
      bnx = hit.nx;
      bny = hit.ny;
      bnz = hit.nz;
      found = true;
    }
  }

  // Also check floor plane y = 0 if pointing downward
  if (dy < -1e-6 && oy > 0) {
    const tFloor = -oy / dy;
    if (tFloor >= 0 && tFloor < bestT) {
      bestT = tFloor;
      bnx = 0;
      bny = 1;
      bnz = 0;
      found = true;
    }
  }

  if (!found) return null;
  _colHit.dist = bestT;
  _colHit.point.set(ox + dx * bestT, oy + dy * bestT, oz + dz * bestT);
  _colHit.normal.set(bnx, bny, bnz);
  return _colHit;
}
function shuffleInPlace<T>(arr: T[]): void {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    const tmp = arr[i];
    arr[i] = arr[j];
    arr[j] = tmp;
  }
}

export class EnemyManager {
  private readonly scene: THREE.Scene;
  private readonly enemyRoot = new THREE.Group();
  private readonly projectileRoot = new THREE.Group();

  private enemies: EnemyEntity[] = [];
  private projectiles: EnemyProjectile[] = [];
  private nextEnemyId = 1;

  // Wave director state
  private wave = 1;
  private waveState: 'active' | 'intermission' = 'active';
  private waveIntermissionSec = 0;
  private spawnQueue: EnemyClassId[] = [];
  private maxConcurrent = 6;
  private spawnTimer = 0.25;
  private waveStartPending = true;
  private readonly waveInfo: WaveInfo = {
    wave: 1,
    waveState: 'active',
    waveIntermissionSec: 0,
    enemiesRemaining: 0,
    enemiesAlive: 0,
  };

  // Object pools (avoid mesh/rig construction + GC during combat)
  private readonly projectilePool = new Map<ProjectileKind, EnemyProjectile[]>();
  private readonly rigPool = new Map<EnemyClassId, EnemyModelRig[]>();
  private readonly rigTorsoRestY = new WeakMap<EnemyModelRig, number>();

  constructor(scene: THREE.Scene) {
    this.scene = scene;
    this.scene.add(this.enemyRoot);
    this.scene.add(this.projectileRoot);
    this.prepareWave(1);
  }

  reset(): void {
    for (const enemy of this.enemies) {
      this.cleanupEnemyModel(enemy);
    }
    this.enemies.length = 0;

    for (const proj of this.projectiles) {
      this.cleanupProjectile(proj);
    }
    this.projectiles.length = 0;

    this.nextEnemyId = 1;
    this.wave = 1;
    this.waveState = 'active';
    this.waveIntermissionSec = 0;
    this.waveStartPending = true;
    this.prepareWave(1);
  }

  dispose(): void {
    this.reset();
    this.scene.remove(this.enemyRoot);
    this.scene.remove(this.projectileRoot);
    for (const rigs of this.rigPool.values()) {
      for (const rig of rigs) this.disposeRig(rig);
      rigs.length = 0;
    }
    for (const projs of this.projectilePool.values()) {
      for (const p of projs) {
        if (p.kind === 'flame') ((p.mesh as THREE.Mesh).material as THREE.Material).dispose();
      }
      projs.length = 0;
    }
  }

  getActiveCount(): number {
    let alive = 0;
    for (let i = 0; i < this.enemies.length; i++) {
      if (this.enemies[i].state === 'alive') alive++;
    }
    return alive;
  }

  getWaveInfo(): WaveInfo {
    const alive = this.getActiveCount();
    const info = this.waveInfo;
    info.wave = this.wave;
    info.waveState = this.waveState;
    info.waveIntermissionSec = this.waveIntermissionSec;
    info.enemiesRemaining = this.waveState === 'active' ? this.spawnQueue.length + alive : 0;
    info.enemiesAlive = alive;
    return info;
  }

  update(
    dt: number,
    playerFeetPos: THREE.Vector3,
    playerEyePos: THREE.Vector3,
    colliders: MapCollider[],
    spawnPoints: SpawnPoint[],
    callbacks: EnemyManagerCallbacks
  ): void {
    const clampedDt = Math.min(dt, 0.05);

    if (this.waveStartPending) {
      this.waveStartPending = false;
      callbacks.onWaveStart(this.wave);
    }

    // 1. Wave Director & Spawning
    this.updateWaveDirector(clampedDt, playerFeetPos, spawnPoints, callbacks);

    // 2. Update Enemies (AI, Physics, Collision, Animations, Dying tumble)
    for (let i = this.enemies.length - 1; i >= 0; i--) {
      const enemy = this.enemies[i];
      if (enemy.state === 'dying') {
        this.updateDyingEnemy(enemy, clampedDt, colliders);
        if (enemy.deathTimer <= 0) {
          this.cleanupEnemyModel(enemy);
          this.enemies.splice(i, 1);
        }
        continue;
      }

      this.updateLivingEnemy(
        enemy,
        clampedDt,
        playerFeetPos,
        playerEyePos,
        colliders,
        callbacks
      );
    }

    // 3. Update Enemy Projectiles
    this.updateProjectiles(clampedDt, playerFeetPos, playerEyePos, colliders, callbacks);
  }

  raycastBullet(
    origin: THREE.Vector3,
    dir: THREE.Vector3,
    maxDist: number,
    damage: number | ((distanceHU: number) => number),
    knockbackStrength: number
  ): BulletHitResult | null {
    let bestT = maxDist;
    let bestEnemy: EnemyEntity | null = null;

    const ox = origin.x;
    const oy = origin.y;
    const oz = origin.z;
    const dx = dir.x;
    const dy = dir.y;
    const dz = dir.z;

    for (let i = 0; i < this.enemies.length; i++) {
      const enemy = this.enemies[i];
      if (enemy.state !== 'alive') continue;

      const hitR = enemy.spec.radius + 2; // Generous-authentic TF2 hit volume
      const minY = enemy.pos.y;
      const maxY = enemy.pos.y + enemy.spec.height;

      // Analytical ray vs vertical capped cylinder
      const rx = ox - enemy.pos.x;
      const rz = oz - enemy.pos.z;
      const a = dx * dx + dz * dz;
      const b = 2 * (rx * dx + rz * dz);
      const c = rx * rx + rz * rz - hitR * hitR;

      let tCylMin = -Infinity;
      let tCylMax = Infinity;

      if (a > 1e-8) {
        const disc = b * b - 4 * a * c;
        if (disc < 0) continue;
        const sqrtDisc = Math.sqrt(disc);
        const inv2a = 0.5 / a;
        tCylMin = (-b - sqrtDisc) * inv2a;
        tCylMax = (-b + sqrtDisc) * inv2a;
      } else {
        if (c > 0) continue;
      }

      // Y slab intersection
      let tYMin = -Infinity;
      let tYMax = Infinity;
      if (Math.abs(dy) > 1e-8) {
        let ty1 = (minY - oy) / dy;
        let ty2 = (maxY - oy) / dy;
        if (ty1 > ty2) {
          const tmp = ty1;
          ty1 = ty2;
          ty2 = tmp;
        }
        tYMin = ty1;
        tYMax = ty2;
      } else {
        if (oy < minY || oy > maxY) continue;
      }

      const tEnter = Math.max(tCylMin, tYMin);
      const tExit = Math.min(tCylMax, tYMax);
      if (tEnter > tExit || tExit < 0) continue;

      const tHit = tEnter >= 0 ? tEnter : 0;
      if (tHit < bestT) {
        bestT = tHit;
        bestEnemy = enemy;
      }
    }

    if (!bestEnemy) return null;


    const resolvedDamage = typeof damage === 'function' ? damage(bestT) : damage;

    // Apply damage
    bestEnemy.hp -= resolvedDamage;
    bestEnemy.hitFlashTimer = HIT_FLASH_DURATION;
    this.setEnemyHitFlash(bestEnemy, 1.0);

    // Apply subtle TF2 minigun knockback (extra punchy for airborne juggling!)
    const massScale =
      bestEnemy.classId === 'heavy'
        ? 0.42
        : bestEnemy.classId === 'scout'
          ? 1.15
          : bestEnemy.classId === 'soldier'
            ? 0.95
            : 1.0;

    const airMult = bestEnemy.grounded ? 1.0 : 1.48;
    const kb = knockbackStrength * massScale * airMult;
    bestEnemy.vel.x += dx * kb;
    bestEnemy.vel.z += dz * kb;
    if (!bestEnemy.grounded) {
      bestEnemy.vel.y += Math.max(0, dy * kb * 0.55) + kb * 0.22;
      // Cap vertical juggle speed so enemies stay nicely trackable
      bestEnemy.vel.y = Math.min(bestEnemy.vel.y, 460);
    }

    const killed = bestEnemy.hp <= 0;
    if (killed) {
      bestEnemy.hp = 0;
      bestEnemy.state = 'dying';
      bestEnemy.deathTimer = DEATH_DURATION;
      bestEnemy.rig.healthBarGroup.visible = false;
      if (bestEnemy.rig.animParts.muzzleGlow) {
        (bestEnemy.rig.animParts.muzzleGlow.material as THREE.MeshBasicMaterial).opacity = 0;
      }
      // Snappy TF2 ragdoll-like tumble impulse
      bestEnemy.vel.x += dx * (150 + Math.random() * 60);
      bestEnemy.vel.z += dz * (150 + Math.random() * 60);
      bestEnemy.vel.y = Math.max(bestEnemy.vel.y, 130 + Math.random() * 65);
      bestEnemy.deathSpinAxis
        .set(Math.random() - 0.5, (Math.random() - 0.5) * 0.4, Math.random() - 0.5)
        .normalize();
    } else {
      this.updateHealthBarVisual(bestEnemy);
    }

    // Reused result object (consumed immediately by caller; zero allocations per bullet)
    _bulletHit.enemyId = bestEnemy.id;
    _bulletHit.enemyClass = bestEnemy.classId;
    _bulletHit.enemyName = bestEnemy.spec.displayName;
    _bulletHit.point.set(ox + dx * bestT, oy + dy * bestT, oz + dz * bestT);
    _bulletHit.distance = bestT;
    _bulletHit.damage = resolvedDamage;
    _bulletHit.killed = killed;
    _bulletHit.enemyHeadPos.set(
      bestEnemy.pos.x,
      bestEnemy.pos.y + bestEnemy.spec.height + 10,
      bestEnemy.pos.z
    );
    return _bulletHit;
  }

  private prepareWave(waveNum: number): void {
    this.wave = waveNum;
    this.waveState = 'active';
    this.waveIntermissionSec = 0;
    this.spawnQueue.length = 0;

    if (waveNum === 1) {
      // Wave 1: 8 enemies (Scouts + Soldiers for instant crisp tracking!)
      this.maxConcurrent = 6;
      const tail: EnemyClassId[] = ['scout', 'scout', 'soldier', 'scout', 'soldier', 'scout'];
      shuffleInPlace(tail);
      this.spawnQueue.push('scout', 'soldier', ...tail);
    } else if (waveNum === 2) {
      // Wave 2: 12 enemies (Scouts, Soldiers, Pyros)
      this.maxConcurrent = 7;
      const list: EnemyClassId[] = [
        'scout',
        'scout',
        'scout',
        'scout',
        'scout',
        'soldier',
        'soldier',
        'soldier',
        'soldier',
        'pyro',
        'pyro',
        'pyro',
      ];
      shuffleInPlace(list);
      this.spawnQueue.push(...list);
    } else if (waveNum === 3) {
      // Wave 3: 15 enemies (introduces Demomen + 1 Heavy!)
      this.maxConcurrent = 8;
      const list: EnemyClassId[] = [
        'scout',
        'scout',
        'scout',
        'scout',
        'scout',
        'soldier',
        'soldier',
        'soldier',
        'pyro',
        'pyro',
        'pyro',
        'demoman',
        'demoman',
        'demoman',
      ];
      shuffleInPlace(list);
      // Insert the first Heavy cleanly mid-wave
      list.splice(Math.floor(list.length * 0.45), 0, 'heavy');
      this.spawnQueue.push(...list);
    } else {
      // Wave 4+: endless smooth scaling
      const totalCount = Math.round(12 + waveNum * 3.5);
      this.maxConcurrent = Math.min(13, 6 + Math.floor((waveNum - 1) * 0.9));

      const heavyCount = Math.max(1, Math.min(Math.floor(totalCount * 0.16), 2 + Math.floor((waveNum - 3) * 0.6)));
      const remaining = totalCount - heavyCount;

      const list: EnemyClassId[] = [];
      for (let i = 0; i < heavyCount; i++) list.push('heavy');

      for (let i = 0; i < remaining; i++) {
        const r = Math.random();
        if (r < 0.32) list.push('scout');
        else if (r < 0.56) list.push('soldier');
        else if (r < 0.78) list.push('pyro');
        else list.push('demoman');
      }
      shuffleInPlace(list);
      this.spawnQueue.push(...list);
    }

    // Immediate quick trickle at wave start
    this.spawnTimer = 0.15;
  }

  private updateWaveDirector(
    dt: number,
    playerFeetPos: THREE.Vector3,
    spawnPoints: SpawnPoint[],
    callbacks: EnemyManagerCallbacks
  ): void {
    if (this.waveState === 'intermission') {
      this.waveIntermissionSec -= dt;
      if (this.waveIntermissionSec <= 0) {
        this.prepareWave(this.wave + 1);
        callbacks.onWaveStart(this.wave);
      }
      return;
    }

    const alive = this.getActiveCount();

    if (this.spawnQueue.length > 0 && alive < this.maxConcurrent) {
      this.spawnTimer -= dt;
      if (this.spawnTimer <= 0) {
        const nextClass = this.spawnQueue.shift()!;
        const sp = this.pickSafeSpawnPoint(playerFeetPos, spawnPoints);
        this.spawnEnemy(nextClass, sp);
        // Fast initial wave fill, then steady cadence
        this.spawnTimer = alive < 3 ? 0.32 : 0.62 + Math.random() * 0.35;
      }
    }

    if (this.spawnQueue.length === 0 && alive === 0) {
      callbacks.onWaveClear(this.wave);
      this.waveState = 'intermission';
      this.waveIntermissionSec = WAVE_INTERMISSION_SEC;
    }
  }

  private pickSafeSpawnPoint(
    playerFeetPos: THREE.Vector3,
    spawnPoints: SpawnPoint[]
  ): SpawnPoint {
    const candidates =
      spawnPoints.length > 0
        ? spawnPoints
        : [
            { x: -560, y: 0, z: -560, facingYaw: 0 },
            { x: 560, y: 0, z: -560, facingYaw: 0 },
            { x: -560, y: 0, z: 560, facingYaw: Math.PI },
            { x: 560, y: 0, z: 560, facingYaw: Math.PI },
          ];

    const farEnough: SpawnPoint[] = [];
    const farAndClear: SpawnPoint[] = [];
    let farthest = candidates[0];
    let farthestDistSq = -1;

    for (let i = 0; i < candidates.length; i++) {
      const sp = candidates[i];
      const dx = sp.x - playerFeetPos.x;
      const dz = sp.z - playerFeetPos.z;
      const distSq = dx * dx + dz * dz;

      if (distSq > farthestDistSq) {
        farthestDistSq = distSq;
        farthest = sp;
      }

      if (distSq >= MIN_SPAWN_DIST_FROM_PLAYER * MIN_SPAWN_DIST_FROM_PLAYER) {
        farEnough.push(sp);

        let occupied = false;
        for (let j = 0; j < this.enemies.length; j++) {
          const e = this.enemies[j];
          if (e.state !== 'alive') continue;
          const ex = e.pos.x - sp.x;
          const ez = e.pos.z - sp.z;
          if (ex * ex + ez * ez < 75 * 75) {
            occupied = true;
            break;
          }
        }
        if (!occupied) {
          farAndClear.push(sp);
        }
      }
    }

    if (farAndClear.length > 0) {
      return farAndClear[Math.floor(Math.random() * farAndClear.length)];
    }
    if (farEnough.length > 0) {
      return farEnough[Math.floor(Math.random() * farEnough.length)];
    }
    return farthest;
  }

  private spawnEnemy(classId: EnemyClassId, sp: SpawnPoint): void {
    const spec = ENEMY_SPECS[classId];
    const rig = this.acquireRig(classId);
    rig.group.position.set(sp.x, sp.y, sp.z);
    rig.group.rotation.y = sp.facingYaw;
    this.enemyRoot.add(rig.group);

    const enemy: EnemyEntity = {
      id: this.nextEnemyId++,
      classId,
      spec,
      rig,
      hp: spec.maxHp,
      maxHp: spec.maxHp,
      state: 'alive',
      pos: new THREE.Vector3(sp.x, sp.y, sp.z),
      vel: new THREE.Vector3(),
      yaw: sp.facingYaw,
      grounded: true,
      age: 0,
      walkPhase: Math.random() * Math.PI * 2,
      hitFlashTimer: 0,
      deathTimer: 0,
      deathSpinAxis: new THREE.Vector3(1, 0, 0),

      strafeDir: Math.random() < 0.5 ? -1 : 1,
      strafeTimer: 0.9 + Math.random() * 1.4,
      avoidDir: Math.random() < 0.5 ? -1 : 1,
      avoidTimer: 0,
      stuckTimer: 0,
      lastCheckPos: new THREE.Vector3(sp.x, sp.y, sp.z),

      attackCooldown: 0.75 + Math.random() * 0.8,
      jumpCooldown:
        classId === 'scout'
          ? 1.4 + Math.random() * 1.8
          : classId === 'soldier'
            ? 3.8 + Math.random() * 3.5
            : 99,
      doubleJumpPending: false,
      doubleJumpDelay: 0,

      heavyPhase: 'idle',
      heavyPhaseTimer: 0.9 + Math.random() * 0.6,
      heavyShotTimer: 0,
    };

    this.enemies.push(enemy);
  }

  private updateLivingEnemy(
    enemy: EnemyEntity,
    dt: number,
    playerFeetPos: THREE.Vector3,
    playerEyePos: THREE.Vector3,
    colliders: MapCollider[],
    callbacks: EnemyManagerCallbacks
  ): void {
    enemy.age += dt;

    // Hit flash decay
    if (enemy.hitFlashTimer > 0) {
      enemy.hitFlashTimer -= dt;
      if (enemy.hitFlashTimer <= 0) {
        enemy.hitFlashTimer = 0;
        this.setEnemyHitFlash(enemy, 0);
      } else {
        this.setEnemyHitFlash(enemy, enemy.hitFlashTimer / HIT_FLASH_DURATION);
      }
    }

    // Vector toward player in XZ plane
    const toPlayerX = playerFeetPos.x - enemy.pos.x;
    const toPlayerZ = playerFeetPos.z - enemy.pos.z;
    const horizDist = Math.hypot(toPlayerX, toPlayerZ);
    const invDist = horizDist > 1e-4 ? 1 / horizDist : 0;
    const dirToX = toPlayerX * invDist;
    const dirToZ = toPlayerZ * invDist;

    // Perpendicular strafe vector
    const rightX = -dirToZ;
    const rightZ = dirToX;

    // Update strafe timer
    enemy.strafeTimer -= dt;
    if (enemy.strafeTimer <= 0) {
      enemy.strafeDir *= -1;
      enemy.strafeTimer =
        enemy.classId === 'scout'
          ? 0.65 + Math.random() * 0.85
          : enemy.classId === 'pyro'
            ? 0.55 + Math.random() * 0.65
            : 1.2 + Math.random() * 1.4;
    }

    // Desired movement direction by class
    let moveForward = 0;
    let moveStrafe = 0;
    let speedMult = 1.0;

    if (enemy.classId === 'scout') {
      // Fast weaver that loves mid-close range horizontal strafing
      if (horizDist > 360) moveForward = 0.85;
      else if (horizDist < 170) moveForward = -0.55;
      else moveForward = Math.sin(enemy.age * 2.4) * 0.25;
      moveStrafe = enemy.strafeDir * 1.0;
    } else if (enemy.classId === 'soldier') {
      // Mid-range strafer
      if (horizDist > 580) moveForward = 0.8;
      else if (horizDist < 240) moveForward = -0.45;
      else moveForward = 0.1;
      moveStrafe = enemy.strafeDir * 0.78;
    } else if (enemy.classId === 'pyro') {
      // Aggressive zig-zag flanker closing to flame range
      const zigZag = Math.sin(enemy.age * 4.8 + enemy.id) * 0.9;
      if (horizDist > 210) {
        moveForward = 0.95;
        moveStrafe = zigZag;
      } else if (horizDist < 110) {
        moveForward = -0.25;
        moveStrafe = enemy.strafeDir * 1.0;
      } else {
        moveForward = 0.25;
        moveStrafe = enemy.strafeDir * 0.95;
      }
    } else if (enemy.classId === 'demoman') {
      // Mid-range arc specialist
      if (horizDist > 540) moveForward = 0.75;
      else if (horizDist < 240) moveForward = -0.5;
      else moveForward = 0.08;
      moveStrafe = enemy.strafeDir * 0.82;
    } else {
      // Heavy: steady advance, slower while revved
      const isRevved = enemy.heavyPhase === 'spinup' || enemy.heavyPhase === 'firing';
      speedMult = isRevved ? 0.58 : 1.0;
      if (horizDist > 480) moveForward = 0.9;
      else if (horizDist < 220) moveForward = -0.2;
      else moveForward = 0.3;
      moveStrafe = enemy.strafeDir * 0.42;
    }

    // Apply obstacle avoidance steering if active
    let wishX = dirToX * moveForward + rightX * moveStrafe;
    let wishZ = dirToZ * moveForward + rightZ * moveStrafe;
    if (enemy.avoidTimer > 0) {
      enemy.avoidTimer -= dt;
      wishX += rightX * enemy.avoidDir * 1.35 + dirToX * 0.35;
      wishZ += rightZ * enemy.avoidDir * 1.35 + dirToZ * 0.35;
    }

    // Soft enemy-enemy separation so silhouettes stay crisp & readable
    let sepX = 0;
    let sepZ = 0;
    for (let j = 0; j < this.enemies.length; j++) {
      const other = this.enemies[j];
      if (other === enemy || other.state !== 'alive') continue;
      const dx = enemy.pos.x - other.pos.x;
      const dz = enemy.pos.z - other.pos.z;
      const minSep = enemy.spec.radius + other.spec.radius + 22;
      const dSq = dx * dx + dz * dz;
      if (dSq > 1e-4 && dSq < minSep * minSep) {
        const d = Math.sqrt(dSq);
        const push = (minSep - d) / minSep;
        sepX += (dx / d) * push * 1.4;
        sepZ += (dz / d) * push * 1.4;
      }
    }
    wishX += sepX;
    wishZ += sepZ;

    const wishLen = Math.hypot(wishX, wishZ);
    if (wishLen > 1e-4) {
      wishX /= wishLen;
      wishZ /= wishLen;
    }

    const targetSpeed = enemy.spec.moveSpeed * speedMult;
    const accel = enemy.grounded ? 9.5 : 2.8;
    const blend = Math.min(1, accel * dt);
    enemy.vel.x += (wishX * targetSpeed - enemy.vel.x) * blend;
    enemy.vel.z += (wishZ * targetSpeed - enemy.vel.z) * blend;

    // Class special movement: Scout double-jump & Soldier parabolic rocket-jump
    if (enemy.classId === 'scout') {
      enemy.jumpCooldown -= dt;
      if (enemy.grounded && enemy.jumpCooldown <= 0 && horizDist < 720) {
        enemy.vel.y = 295;
        enemy.grounded = false;
        enemy.doubleJumpPending = true;
        enemy.doubleJumpDelay = 0.26 + Math.random() * 0.14;
        enemy.jumpCooldown = 2.1 + Math.random() * 1.9;
      } else if (!enemy.grounded && enemy.doubleJumpPending) {
        enemy.doubleJumpDelay -= dt;
        if (enemy.doubleJumpDelay <= 0) {
          enemy.doubleJumpPending = false;
          enemy.vel.y = 280;
          // Crisp TF2 Scout air direction change!
          enemy.strafeDir *= -1;
          enemy.vel.x = (rightX * enemy.strafeDir * 0.85 + dirToX * 0.25) * enemy.spec.moveSpeed;
          enemy.vel.z = (rightZ * enemy.strafeDir * 0.85 + dirToZ * 0.25) * enemy.spec.moveSpeed;
        }
      }
    } else if (enemy.classId === 'soldier') {
      enemy.jumpCooldown -= dt;
      if (enemy.grounded && enemy.jumpCooldown <= 0 && horizDist > 260 && horizDist < 820) {
        // Parabolic rocket-jump arc for awesome air-tracking!
        enemy.vel.y = 435;
        enemy.grounded = false;
        enemy.vel.x = (dirToX * 0.55 + rightX * enemy.strafeDir * 0.8) * 320;
        enemy.vel.z = (dirToZ * 0.55 + rightZ * enemy.strafeDir * 0.8) * 320;
        enemy.jumpCooldown = 5.5 + Math.random() * 3.2;

        // Visual mini rocket-jump blast at feet
        const blastPos = _vE.set(enemy.pos.x, enemy.pos.y + 8, enemy.pos.z);
        const distToPlayer = blastPos.distanceTo(playerEyePos);
        callbacks.onExplosion(blastPos, 72, distToPlayer);
      }
    }

    // Gravity & map collision
    const hitWall = this.moveAndCollideEnemy(enemy, dt, colliders);

    // Unstuck detection & avoidance
    if (hitWall && enemy.avoidTimer <= 0) {
      enemy.avoidDir = -enemy.strafeDir;
      enemy.avoidTimer = 0.65;
      enemy.strafeDir *= -1;
    }

    enemy.stuckTimer += dt;
    if (enemy.stuckTimer >= 0.45) {
      const movedDist = Math.hypot(
        enemy.pos.x - enemy.lastCheckPos.x,
        enemy.pos.z - enemy.lastCheckPos.z
      );
      enemy.lastCheckPos.copy(enemy.pos);
      enemy.stuckTimer = 0;

      if (movedDist < targetSpeed * 0.12 && horizDist > 160) {
        enemy.avoidDir *= -1;
        enemy.avoidTimer = 0.85;
        enemy.strafeDir *= -1;
        if (enemy.grounded) {
          enemy.vel.y = 265;
          enemy.grounded = false;
        }
      }
    }

    // Face smoothly toward player
    const desiredYaw = Math.atan2(toPlayerX, toPlayerZ);
    let yawDiff = desiredYaw - enemy.yaw;
    while (yawDiff > Math.PI) yawDiff -= Math.PI * 2;
    while (yawDiff < -Math.PI) yawDiff += Math.PI * 2;
    enemy.yaw += yawDiff * Math.min(1, 10 * dt);

    // Sync mesh transform & procedural walk/idle animation
    enemy.rig.group.position.copy(enemy.pos);
    enemy.rig.group.rotation.set(0, enemy.yaw, 0);
    this.animateEnemyRig(enemy, dt);

    // Billboard health bar toward player eye if visible
    if (enemy.rig.healthBarGroup.visible) {
      enemy.rig.healthBarGroup.lookAt(playerEyePos);
    }

    // Class attack logic (always respects Line-of-Sight against colliders!)
    this.updateEnemyCombat(enemy, dt, playerFeetPos, playerEyePos, horizDist, colliders, callbacks);
  }

  private moveAndCollideEnemy(
    enemy: EnemyEntity,
    dt: number,
    colliders: MapCollider[]
  ): boolean {
    const r = enemy.spec.radius;
    const h = enemy.spec.height;
    const prevY = enemy.pos.y;
    const wasGrounded = enemy.grounded;
    let hitWall = false;

    // Gravity
    enemy.vel.y -= TF2.GRAVITY * dt;

    // --- X movement ---
    const nextX = enemy.pos.x + enemy.vel.x * dt;
    enemy.pos.x = nextX;
    for (let i = 0; i < colliders.length; i++) {
      const c = colliders[i];
      if (c.kind === 'box') {
        if (prevY + h <= c.minY + 1 || c.maxY <= prevY + TF2.STEP_HEIGHT) continue;
        if (enemy.pos.z + r <= c.minZ || enemy.pos.z - r >= c.maxZ) continue;
        if (enemy.pos.x + r > c.minX && enemy.pos.x - r < c.maxX) {
          if (enemy.vel.x > 0) {
            enemy.pos.x = c.minX - r;
          } else if (enemy.vel.x < 0) {
            enemy.pos.x = c.maxX + r;
          } else {
            const penLeft = enemy.pos.x + r - c.minX;
            const penRight = c.maxX - (enemy.pos.x - r);
            enemy.pos.x = penLeft < penRight ? c.minX - r : c.maxX + r;
          }
          enemy.vel.x = 0;
          hitWall = true;
        }
      } else {
        // Ramp side-wall check: only block if ramp surface at new position is too steep to step onto
        if (enemy.pos.z + r <= c.minZ || enemy.pos.z - r >= c.maxZ) continue;
        if (enemy.pos.x + r > c.minX && enemy.pos.x - r < c.maxX) {
          const clampX = Math.max(c.minX, Math.min(c.maxX, enemy.pos.x));
          const clampZ = Math.max(c.minZ, Math.min(c.maxZ, enemy.pos.z));
          const rampY = getRampSurfaceY(c, clampX, clampZ);
          if (rampY > prevY + TF2.STEP_HEIGHT + 4 && prevY < c.highY) {
            if (enemy.vel.x > 0) enemy.pos.x = c.minX - r;
            else if (enemy.vel.x < 0) enemy.pos.x = c.maxX + r;
            enemy.vel.x = 0;
            hitWall = true;
          }
        }
      }
    }

    // --- Z movement ---
    const nextZ = enemy.pos.z + enemy.vel.z * dt;
    enemy.pos.z = nextZ;
    for (let i = 0; i < colliders.length; i++) {
      const c = colliders[i];
      if (c.kind === 'box') {
        if (prevY + h <= c.minY + 1 || c.maxY <= prevY + TF2.STEP_HEIGHT) continue;
        if (enemy.pos.x + r <= c.minX || enemy.pos.x - r >= c.maxX) continue;
        if (enemy.pos.z + r > c.minZ && enemy.pos.z - r < c.maxZ) {
          if (enemy.vel.z > 0) {
            enemy.pos.z = c.minZ - r;
          } else if (enemy.vel.z < 0) {
            enemy.pos.z = c.maxZ + r;
          } else {
            const penBack = enemy.pos.z + r - c.minZ;
            const penFront = c.maxZ - (enemy.pos.z - r);
            enemy.pos.z = penBack < penFront ? c.minZ - r : c.maxZ + r;
          }
          enemy.vel.z = 0;
          hitWall = true;
        }
      } else {
        if (enemy.pos.x + r <= c.minX || enemy.pos.x - r >= c.maxX) continue;
        if (enemy.pos.z + r > c.minZ && enemy.pos.z - r < c.maxZ) {
          const clampX = Math.max(c.minX, Math.min(c.maxX, enemy.pos.x));
          const clampZ = Math.max(c.minZ, Math.min(c.maxZ, enemy.pos.z));
          const rampY = getRampSurfaceY(c, clampX, clampZ);
          if (rampY > prevY + TF2.STEP_HEIGHT + 4 && prevY < c.highY) {
            if (enemy.vel.z > 0) enemy.pos.z = c.minZ - r;
            else if (enemy.vel.z < 0) enemy.pos.z = c.maxZ + r;
            enemy.vel.z = 0;
            hitWall = true;
          }
        }
      }
    }

    // Clamp cleanly inside arena bounds
    const maxCoord = TF2.ARENA_HALF_SIZE - r - 8;
    if (enemy.pos.x > maxCoord) {
      enemy.pos.x = maxCoord;
      enemy.vel.x = 0;
      hitWall = true;
    } else if (enemy.pos.x < -maxCoord) {
      enemy.pos.x = -maxCoord;
      enemy.vel.x = 0;
      hitWall = true;
    }
    if (enemy.pos.z > maxCoord) {
      enemy.pos.z = maxCoord;
      enemy.vel.z = 0;
      hitWall = true;
    } else if (enemy.pos.z < -maxCoord) {
      enemy.pos.z = -maxCoord;
      enemy.vel.z = 0;
      hitWall = true;
    }

    // --- Y movement, step-up, ramp snapping & ceiling ---
    let newY = prevY + enemy.vel.y * dt;
    let supportY = 0; // Base arena floor
    let foundSupport = newY <= 0;

    for (let i = 0; i < colliders.length; i++) {
      const c = colliders[i];
      if (c.kind === 'box') {
        if (
          enemy.pos.x + r <= c.minX + 1 ||
          enemy.pos.x - r >= c.maxX - 1 ||
          enemy.pos.z + r <= c.minZ + 1 ||
          enemy.pos.z - r >= c.maxZ - 1
        ) {
          continue;
        }
        // Standing / stepping onto top of box
        if (c.maxY <= prevY + TF2.STEP_HEIGHT + 2 && newY <= c.maxY + (wasGrounded && enemy.vel.y <= 0 ? 4 : 0)) {
          if (c.maxY >= supportY) {
            supportY = c.maxY;
            foundSupport = true;
          }
        } else if (enemy.vel.y > 0 && prevY + h <= c.minY + 4 && newY + h > c.minY) {
          // Ceiling bump
          newY = c.minY - h;
          enemy.vel.y = 0;
        }
      } else {
        const rr = r * 0.75;
        if (
          enemy.pos.x + rr <= c.minX ||
          enemy.pos.x - rr >= c.maxX ||
          enemy.pos.z + rr <= c.minZ ||
          enemy.pos.z - rr >= c.maxZ
        ) {
          continue;
        }
        const sx = Math.max(c.minX, Math.min(c.maxX, enemy.pos.x));
        const sz = Math.max(c.minZ, Math.min(c.maxZ, enemy.pos.z));
        const rampY = getRampSurfaceY(c, sx, sz);
        const snapDown = wasGrounded && enemy.vel.y <= 0 ? 14 : 2;
        if (prevY >= rampY - TF2.STEP_HEIGHT - 4 && newY <= rampY + snapDown) {
          if (rampY >= supportY) {
            supportY = rampY;
            foundSupport = true;
          }
        }
      }
    }

    if (foundSupport && enemy.vel.y <= 0) {
      enemy.pos.y = supportY;
      enemy.vel.y = 0;
      enemy.grounded = true;
      enemy.doubleJumpPending = false;
    } else if (newY <= 0) {
      enemy.pos.y = 0;
      enemy.vel.y = 0;
      enemy.grounded = true;
      enemy.doubleJumpPending = false;
    } else {
      enemy.pos.y = newY;
      enemy.grounded = false;
    }

    return hitWall;
  }

  private animateEnemyRig(enemy: EnemyEntity, dt: number): void {
    const horizSpeed = Math.hypot(enemy.vel.x, enemy.vel.z);
    const { leftLeg, rightLeg, leftArm, rightArm, torso, weaponPivot } = enemy.rig.animParts;

    if (enemy.grounded && horizSpeed > 20) {
      const freq = 0.045 * horizSpeed;
      enemy.walkPhase += freq * dt;
      const swing = Math.sin(enemy.walkPhase) * Math.min(0.68, horizSpeed / 360);
      leftLeg.rotation.x = swing;
      rightLeg.rotation.x = -swing;
      leftArm.rotation.x = -swing * 0.35;
      rightArm.rotation.x = swing * 0.25;
      torso.position.y =
        (enemy.classId === 'heavy' ? 28 : enemy.classId === 'pyro' ? 29 : 30) +
        Math.abs(Math.sin(enemy.walkPhase)) * 1.8;
    } else if (!enemy.grounded) {
      // Airborne athletic pose
      leftLeg.rotation.x = 0.42;
      rightLeg.rotation.x = -0.32;
      leftArm.rotation.x = -0.25;
      rightArm.rotation.x = -0.25;
    } else {
      // Smooth return to idle stance
      const damp = Math.min(1, 10 * dt);
      leftLeg.rotation.x *= 1 - damp;
      rightLeg.rotation.x *= 1 - damp;
      leftArm.rotation.x *= 1 - damp;
      rightArm.rotation.x *= 1 - damp;
    }

    // Subtle weapon sway / spin vibration for Heavy
    if (enemy.classId === 'heavy' && enemy.heavyPhase !== 'idle') {
      const vib = enemy.heavyPhase === 'firing' ? 0.8 : 0.35;
      weaponPivot.rotation.z = Math.sin(enemy.age * 45) * 0.06 * vib;
    } else {
      weaponPivot.rotation.z = 0;
    }
  }

  private updateEnemyCombat(
    enemy: EnemyEntity,
    dt: number,
    playerFeetPos: THREE.Vector3,
    playerEyePos: THREE.Vector3,
    horizDist: number,
    colliders: MapCollider[],
    callbacks: EnemyManagerCallbacks
  ): void {
    const muzzlePos = _vA.set(
      enemy.pos.x + Math.sin(enemy.yaw) * (enemy.spec.radius + 8),
      enemy.pos.y + enemy.spec.height * 0.66,
      enemy.pos.z + Math.cos(enemy.yaw) * (enemy.spec.radius + 8)
    );
    const targetPos = _vB.set(
      playerFeetPos.x,
      playerFeetPos.y + 44,
      playerFeetPos.z
    );

    // Special Heavy spin-up & burst state machine
    if (enemy.classId === 'heavy') {
      this.updateHeavyCombat(enemy, dt, muzzlePos, targetPos, horizDist, colliders, callbacks, playerEyePos);
      return;
    }

    // Fade Soldier rocket telegraph glow when idle
    if (enemy.classId === 'soldier' && enemy.rig.animParts.muzzleGlow) {
      const glowMat = enemy.rig.animParts.muzzleGlow.material as THREE.MeshBasicMaterial;
      if (enemy.attackCooldown < 0.35 && enemy.attackCooldown > 0) {
        glowMat.opacity = (1 - enemy.attackCooldown / 0.35) * 0.85;
      } else {
        glowMat.opacity = 0;
      }
    }

    enemy.attackCooldown -= dt;
    if (enemy.attackCooldown > 0) return;

    // Check Line-of-Sight before firing
    if (!this.hasLineOfSight(muzzlePos, targetPos, colliders)) {
      enemy.attackCooldown = 0.25;
      return;
    }

    if (enemy.classId === 'scout') {
      if (horizDist > 560) {
        enemy.attackCooldown = 0.25;
        return;
      }
      // Scattergun visible pellet burst (2 fast visible tracer bolts)
      const baseDmg = horizDist < 240 ? 9 : horizDist < 420 ? 6 : 4;
      for (let p = 0; p < 2; p++) {
        _rayDir.subVectors(targetPos, muzzlePos).normalize();
        _rayDir.x += (Math.random() - 0.5) * 0.09;
        _rayDir.y += (Math.random() - 0.5) * 0.06;
        _rayDir.z += (Math.random() - 0.5) * 0.09;
        _rayDir.normalize();
        this.spawnProjectile(
          'pellet',
          muzzlePos,
          _vD.copy(_rayDir).multiplyScalar(1900),
          0,
          0,
          baseDmg,
          0,
          0,
          enemy.spec.displayName
        );
      }
      callbacks.onEnemyFire?.(enemy.classId, muzzlePos.distanceTo(playerEyePos));
      enemy.attackCooldown = 1.0 + Math.random() * 0.35;
    } else if (enemy.classId === 'soldier') {
      if (horizDist > 1150) {
        enemy.attackCooldown = 0.3;
        return;
      }
      // Aim slightly toward player feet/lower body for classic TF2 splash feel
      const aimPos = _vC.set(playerFeetPos.x, playerFeetPos.y + 26, playerFeetPos.z);
      _rayDir.subVectors(aimPos, muzzlePos).normalize();
      _rayDir.x += (Math.random() - 0.5) * 0.025;
      _rayDir.y += (Math.random() - 0.5) * 0.02;
      _rayDir.z += (Math.random() - 0.5) * 0.025;
      _rayDir.normalize();

      this.spawnProjectile(
        'rocket',
        muzzlePos,
        _vD.copy(_rayDir).multiplyScalar(950),
        0,
        140,
        40,
        36,
        0,
        enemy.spec.displayName
      );
      callbacks.onEnemyFire?.(enemy.classId, muzzlePos.distanceTo(playerEyePos));
      enemy.attackCooldown = 1.65 + Math.random() * 0.45;
    } else if (enemy.classId === 'pyro') {
      if (horizDist <= 265) {
        // Close-range flame puffs
        _rayDir.subVectors(targetPos, muzzlePos).normalize();
        _rayDir.x += (Math.random() - 0.5) * 0.14;
        _rayDir.y += (Math.random() - 0.5) * 0.08;
        _rayDir.z += (Math.random() - 0.5) * 0.14;
        _rayDir.normalize();

        this.spawnProjectile(
          'flame',
          muzzlePos,
          _vD.copy(_rayDir).multiplyScalar(620),
          -35,
          0,
          7,
          0,
          0,
          enemy.spec.displayName
        );
        callbacks.onEnemyFire?.(enemy.classId, muzzlePos.distanceTo(playerEyePos));
        enemy.attackCooldown = 0.22;
      } else if (horizDist <= 980) {
        // Mid/long range glowing flare
        const flightTime = horizDist / 1250;
        const aimY = targetPos.y + 0.5 * 180 * flightTime * flightTime;
        _rayDir.set(targetPos.x - muzzlePos.x, aimY - muzzlePos.y, targetPos.z - muzzlePos.z).normalize();
        _rayDir.x += (Math.random() - 0.5) * 0.03;
        _rayDir.z += (Math.random() - 0.5) * 0.03;
        _rayDir.normalize();

        this.spawnProjectile(
          'flare',
          muzzlePos,
          _vD.copy(_rayDir).multiplyScalar(1250),
          180,
          0,
          19,
          0,
          0,
          enemy.spec.displayName
        );
        callbacks.onEnemyFire?.(enemy.classId, muzzlePos.distanceTo(playerEyePos));
        enemy.attackCooldown = 1.85 + Math.random() * 0.45;
      } else {
        enemy.attackCooldown = 0.3;
      }
    } else if (enemy.classId === 'demoman') {
      if (horizDist > 980) {
        enemy.attackCooldown = 0.3;
        return;
      }
      // Ballistic arc calculation for glowing blue pipe (1100 HU/s)
      const pipeSpeed = 1100;
      const pipeGravity = TF2.GRAVITY * 0.82;
      const flightTime = Math.min(1.15, horizDist / pipeSpeed);
      const vx = (targetPos.x - muzzlePos.x) / Math.max(0.15, flightTime);
      const vz = (targetPos.z - muzzlePos.z) / Math.max(0.15, flightTime);
      const vy =
        (targetPos.y - muzzlePos.y + 0.5 * pipeGravity * flightTime * flightTime) /
        Math.max(0.15, flightTime);

      const vel = _vD.set(vx, vy, vz);
      if (vel.length() > pipeSpeed) {
        vel.setLength(pipeSpeed);
      }
      vel.x += (Math.random() - 0.5) * 45;
      vel.z += (Math.random() - 0.5) * 45;

      this.spawnProjectile(
        'pipe',
        muzzlePos,
        vel,
        pipeGravity,
        135,
        38,
        34,
        1,
        enemy.spec.displayName
      );
      callbacks.onEnemyFire?.(enemy.classId, muzzlePos.distanceTo(playerEyePos));
      enemy.attackCooldown = 1.55 + Math.random() * 0.5;
    }
  }

  private updateHeavyCombat(
    enemy: EnemyEntity,
    dt: number,
    muzzlePos: THREE.Vector3,
    targetPos: THREE.Vector3,
    horizDist: number,
    colliders: MapCollider[],
    callbacks: EnemyManagerCallbacks,
    playerEyePos: THREE.Vector3
  ): void {
    const glowMat = enemy.rig.animParts.muzzleGlow
      ? (enemy.rig.animParts.muzzleGlow.material as THREE.MeshBasicMaterial)
      : null;

    enemy.heavyPhaseTimer -= dt;

    if (enemy.heavyPhase === 'idle') {
      if (glowMat) glowMat.opacity = 0;
      if (enemy.heavyPhaseTimer <= 0 && horizDist < 900) {
        if (this.hasLineOfSight(muzzlePos, targetPos, colliders)) {
          enemy.heavyPhase = 'spinup';
          enemy.heavyPhaseTimer = 0.65; // Clear spin-up telegraph!
        } else {
          enemy.heavyPhaseTimer = 0.3;
        }
      }
    } else if (enemy.heavyPhase === 'spinup') {
      if (glowMat) {
        const p = 1 - Math.max(0, enemy.heavyPhaseTimer / 0.65);
        glowMat.color.setHex(0xffbb33);
        glowMat.opacity = 0.25 + p * 0.65;
      }
      if (enemy.heavyPhaseTimer <= 0) {
        enemy.heavyPhase = 'firing';
        enemy.heavyPhaseTimer = 1.45;
        enemy.heavyShotTimer = 0.05;
      }
    } else {
      // Firing telegraphed low-spread sustained burst
      if (glowMat) {
        glowMat.color.setHex(0xffe066);
        glowMat.opacity = 0.55 + Math.sin(enemy.age * 55) * 0.35;
      }
      enemy.heavyShotTimer -= dt;
      if (enemy.heavyShotTimer <= 0) {
        enemy.heavyShotTimer = 0.14;
        if (this.hasLineOfSight(muzzlePos, targetPos, colliders)) {
          const dmg = horizDist < 340 ? 10 : horizDist < 650 ? 8 : 6;
          _rayDir.subVectors(targetPos, muzzlePos).normalize();
          _rayDir.x += (Math.random() - 0.5) * 0.05;
          _rayDir.y += (Math.random() - 0.5) * 0.04;
          _rayDir.z += (Math.random() - 0.5) * 0.05;
          _rayDir.normalize();

          this.spawnProjectile(
            'bullet',
            muzzlePos,
            _vD.copy(_rayDir).multiplyScalar(2100),
            0,
            0,
            dmg,
            0,
            0,
            enemy.spec.displayName
          );
          callbacks.onEnemyFire?.(enemy.classId, muzzlePos.distanceTo(playerEyePos));
        }
      }
      if (enemy.heavyPhaseTimer <= 0) {
        enemy.heavyPhase = 'idle';
        enemy.heavyPhaseTimer = 1.15 + Math.random() * 0.45;
        if (glowMat) glowMat.opacity = 0;
      }
    }
  }

  private hasLineOfSight(
    from: THREE.Vector3,
    to: THREE.Vector3,
    colliders: MapCollider[]
  ): boolean {
    _rayDir.subVectors(to, from);
    const dist = _rayDir.length();
    if (dist < 4) return true;
    _rayDir.multiplyScalar(1 / dist);
    const hit = raycastColliders(from, _rayDir, dist - 6, colliders);
    return hit === null;
  }

  private spawnProjectile(
    kind: ProjectileKind,
    pos: THREE.Vector3,
    vel: THREE.Vector3,
    gravity: number,
    splashRadius: number,
    directDamage: number,
    splashDamage: number,
    bouncesLeft: number,
    attackerName: string
  ): void {
    let p = this.projectilePool.get(kind)?.pop();
    if (!p) p = this.createProjectile(kind);

    p.age = 0;
    p.gravity = gravity;
    p.splashRadius = splashRadius;
    p.directDamage = directDamage;
    p.splashDamage = splashDamage;
    p.bouncesLeft = bouncesLeft;
    p.attackerName = attackerName;
    p.pos.copy(pos);
    p.vel.copy(vel);

    const mesh = p.mesh;
    mesh.position.copy(pos);
    mesh.scale.setScalar(kind === 'flame' ? 0.65 : 1);
    if (kind === 'flame') {
      ((mesh as THREE.Mesh).material as THREE.MeshBasicMaterial).opacity = 0.78;
    }
    if (vel.lengthSq() > 1) {
      mesh.lookAt(pos.x + vel.x, pos.y + vel.y, pos.z + vel.z);
    }
    this.projectileRoot.add(mesh);
    this.projectiles.push(p);
  }

  /** Builds a brand-new projectile (only called when the per-kind pool is empty). */
  private createProjectile(kind: ProjectileKind): EnemyProjectile {
    let mesh: THREE.Object3D;
    let maxAge = 3.2;
    let radius = 4;

    if (kind === 'rocket') {
      const grp = new THREE.Group();
      const body = new THREE.Mesh(ROCKET_BODY_GEO, ROCKET_BODY_MAT);
      const glow = new THREE.Mesh(ROCKET_GLOW_GEO, ROCKET_GLOW_MAT);
      glow.position.z = -9;
      grp.add(body, glow);
      mesh = grp;
      maxAge = 3.6;
      radius = 5.5;
    } else if (kind === 'pipe') {
      const grp = new THREE.Group();
      const body = new THREE.Mesh(PIPE_GEO, PIPE_BODY_MAT);
      const stripe = new THREE.Mesh(PIPE_STRIPE_GEO, PIPE_STRIPE_MAT);
      grp.add(body, stripe);
      mesh = grp;
      maxAge = 1.7;
      radius = 5;
    } else if (kind === 'flare') {
      mesh = new THREE.Mesh(FLARE_GEO, FLARE_MAT);
      maxAge = 2.6;
      radius = 4.5;
    } else if (kind === 'flame') {
      mesh = new THREE.Mesh(FLAME_GEO, FLAME_BASE_MAT.clone());
      maxAge = 0.44;
      radius = 12;
    } else if (kind === 'pellet') {
      mesh = new THREE.Mesh(BOLT_GEO, PELLET_MAT);
      maxAge = 0.7;
      radius = 3.5;
    } else {
      mesh = new THREE.Mesh(BOLT_GEO, BULLET_MAT);
      maxAge = 0.8;
      radius = 3.5;
    }
    mesh.matrixAutoUpdate = true;

    return {
      kind,
      mesh,
      pos: new THREE.Vector3(),
      vel: new THREE.Vector3(),
      age: 0,
      maxAge,
      gravity: 0,
      splashRadius: 0,
      directDamage: 0,
      splashDamage: 0,
      bouncesLeft: 0,
      attackerName: '',
      radius,
    };
  }
  private updateProjectiles(
    dt: number,
    playerFeetPos: THREE.Vector3,
    playerEyePos: THREE.Vector3,
    colliders: MapCollider[],
    callbacks: EnemyManagerCallbacks
  ): void {
    const playerCenterY = playerFeetPos.y + 40;

    for (let i = this.projectiles.length - 1; i >= 0; i--) {
      const p = this.projectiles[i];
      p.age += dt;

      if (p.age >= p.maxAge) {
        if (p.kind === 'pipe') {
          this.detonateProjectile(p, p.pos, playerFeetPos, playerCenterY, false, callbacks);
        }
        this.cleanupProjectile(p);
        this.projectiles.splice(i, 1);
        continue;
      }

      if (p.gravity !== 0) {
        p.vel.y -= p.gravity * dt;
      }

      const speed = p.vel.length();
      const stepDist = speed * dt;
      if (stepDist < 1e-4) continue;
      _rayDir.copy(p.vel).multiplyScalar(1 / speed);

      // 1. Check direct hit against player hull cylinder (radius 22 + projectile radius)
      const hitPlayerT = this.raycastPlayerCylinder(
        p.pos,
        _rayDir,
        stepDist,
        playerFeetPos,
        22 + p.radius,
        78
      );

      // 2. Check map collider hit along swept step
      const worldHit = raycastColliders(p.pos, _rayDir, stepDist + p.radius * 0.5, colliders);

      if (hitPlayerT !== null && (!worldHit || hitPlayerT <= worldHit.dist)) {
        const hitPos = _vE.copy(p.pos).addScaledVector(_rayDir, hitPlayerT);
        if (p.splashRadius > 0) {
          this.detonateProjectile(p, hitPos, playerFeetPos, playerCenterY, true, callbacks);
        } else {
          callbacks.onPlayerDamage({
            amount: p.directDamage,
            sourcePos: hitPos,
            attackerName: p.attackerName,
          });
        }
        this.cleanupProjectile(p);
        this.projectiles.splice(i, 1);
        continue;
      }

      if (worldHit) {
        if (p.kind === 'pipe' && p.bouncesLeft > 0) {
          // Bounce once cleanly off wall/floor/ramp!
          p.bouncesLeft--;
          p.pos.copy(worldHit.point).addScaledVector(worldHit.normal, 4.5);
          const vn = p.vel.dot(worldHit.normal);
          p.vel.addScaledVector(worldHit.normal, -1.55 * vn);
          p.vel.multiplyScalar(0.76);
          p.mesh.position.copy(p.pos);
          continue;
        }

        if (p.splashRadius > 0) {
          this.detonateProjectile(p, worldHit.point, playerFeetPos, playerCenterY, false, callbacks);
        }
        this.cleanupProjectile(p);
        this.projectiles.splice(i, 1);
        continue;
      }

      // Advance freely
      p.pos.addScaledVector(p.vel, dt);
      p.mesh.position.copy(p.pos);

      if (p.kind === 'pipe') {
        p.mesh.rotation.x += 12 * dt;
        p.mesh.rotation.z += 7 * dt;
      } else if (p.kind === 'flame') {
        const t = p.age / p.maxAge;
        const scale = 0.65 + t * 1.6;
        p.mesh.scale.setScalar(scale);
        const mat = (p.mesh as THREE.Mesh).material as THREE.MeshBasicMaterial;
        mat.opacity = 0.78 * (1 - t);
      } else if (p.kind === 'rocket' || p.kind === 'pellet' || p.kind === 'bullet') {
        p.mesh.lookAt(p.pos.x + p.vel.x, p.pos.y + p.vel.y, p.pos.z + p.vel.z);
      }
    }
  }

  private detonateProjectile(
    p: EnemyProjectile,
    pos: THREE.Vector3,
    playerFeetPos: THREE.Vector3,
    playerCenterY: number,
    isDirectHit: boolean,
    callbacks: EnemyManagerCallbacks
  ): void {
    const dx = playerFeetPos.x - pos.x;
    const dy = playerCenterY - pos.y;
    const dz = playerFeetPos.z - pos.z;
    const distToPlayer = Math.sqrt(dx * dx + dy * dy + dz * dz);

    callbacks.onExplosion(pos, p.splashRadius, distToPlayer);

    if (isDirectHit) {
      callbacks.onPlayerDamage({
        amount: p.directDamage,
        sourcePos: pos,
        attackerName: p.attackerName,
      });
    } else if (distToPlayer < p.splashRadius) {
      const falloff = 1 - distToPlayer / p.splashRadius;
      const dmg = Math.round(p.splashDamage * (0.45 + 0.55 * falloff));
      if (dmg > 0) {
        callbacks.onPlayerDamage({
          amount: dmg,
          sourcePos: pos,
          attackerName: p.attackerName,
        });
      }
    }
  }

  private raycastPlayerCylinder(
    origin: THREE.Vector3,
    dir: THREE.Vector3,
    maxDist: number,
    playerFeetPos: THREE.Vector3,
    radius: number,
    height: number
  ): number | null {
    const rx = origin.x - playerFeetPos.x;
    const rz = origin.z - playerFeetPos.z;
    const a = dir.x * dir.x + dir.z * dir.z;
    const b = 2 * (rx * dir.x + rz * dir.z);
    const c = rx * rx + rz * rz - radius * radius;

    let tCylMin = -Infinity;
    let tCylMax = Infinity;
    if (a > 1e-8) {
      const disc = b * b - 4 * a * c;
      if (disc < 0) return null;
      const s = Math.sqrt(disc);
      tCylMin = (-b - s) / (2 * a);
      tCylMax = (-b + s) / (2 * a);
    } else if (c > 0) {
      return null;
    }

    let tYMin = -Infinity;
    let tYMax = Infinity;
    const minY = playerFeetPos.y;
    const maxY = playerFeetPos.y + height;
    if (Math.abs(dir.y) > 1e-8) {
      let t1 = (minY - origin.y) / dir.y;
      let t2 = (maxY - origin.y) / dir.y;
      if (t1 > t2) {
        const tmp = t1;
        t1 = t2;
        t2 = tmp;
      }
      tYMin = t1;
      tYMax = t2;
    } else if (origin.y < minY || origin.y > maxY) {
      return null;
    }

    const tEnter = Math.max(tCylMin, tYMin);
    const tExit = Math.min(tCylMax, tYMax);
    if (tEnter > tExit || tExit < 0 || tEnter > maxDist) return null;
    return tEnter >= 0 ? tEnter : 0;
  }

  private updateDyingEnemy(
    enemy: EnemyEntity,
    dt: number,
    colliders: MapCollider[]
  ): void {
    enemy.deathTimer -= dt;
    const progress = 1 - Math.max(0, enemy.deathTimer / DEATH_DURATION);

    // Quick tumble & gravity
    enemy.vel.y -= TF2.GRAVITY * dt;
    enemy.pos.addScaledVector(enemy.vel, dt);
    if (enemy.pos.y < 0) {
      enemy.pos.y = 0;
      enemy.vel.y *= -0.25;
      enemy.vel.x *= 0.65;
      enemy.vel.z *= 0.65;
    }

    // Clamp inside arena walls
    const lim = TF2.ARENA_HALF_SIZE - 24;
    enemy.pos.x = Math.max(-lim, Math.min(lim, enemy.pos.x));
    enemy.pos.z = Math.max(-lim, Math.min(lim, enemy.pos.z));

    // Keep slight hit flash fade
    if (enemy.hitFlashTimer > 0) {
      enemy.hitFlashTimer -= dt;
      this.setEnemyHitFlash(enemy, Math.max(0, enemy.hitFlashTimer / HIT_FLASH_DURATION));
    }

    enemy.rig.group.position.copy(enemy.pos);
    enemy.rig.group.rotateOnAxis(enemy.deathSpinAxis, 6.2 * dt);

    // Smooth shrink at the very end of the 0.65s tumble
    if (progress > 0.68) {
      const shrinkT = (progress - 0.68) / 0.32;
      const s = Math.max(0.02, 1 - shrinkT);
      enemy.rig.group.scale.setScalar(s);
    }

    // Avoid unused param lint
    void colliders;
  }

  private setEnemyHitFlash(enemy: EnemyEntity, intensity: number): void {
    for (let i = 0; i < enemy.rig.hitFlashMeshes.length; i++) {
      const mat = enemy.rig.hitFlashMeshes[i].material as THREE.MeshStandardMaterial;
      if (intensity > 0.01) {
        mat.emissive.copy(_flashColor);
        mat.emissiveIntensity = intensity * 0.85;
      } else {
        mat.emissive.copy(_zeroColor);
        mat.emissiveIntensity = 0;
      }
    }
  }

  private updateHealthBarVisual(enemy: EnemyEntity): void {
    const ratio = Math.max(0.01, Math.min(1, enemy.hp / enemy.maxHp));
    enemy.rig.healthBarGroup.visible = ratio < 0.999 && enemy.hp > 0;
    enemy.rig.healthBarFill.scale.x = ratio;
    const mat = enemy.rig.healthBarFill.material as THREE.MeshBasicMaterial;
    if (ratio > 0.55) {
      mat.color.setHex(0x4be36d);
    } else if (ratio > 0.25) {
      mat.color.setHex(0xf2c14e);
    } else {
      mat.color.setHex(0xe84838);
    }
  }

  private cleanupEnemyModel(enemy: EnemyEntity): void {
    this.enemyRoot.remove(enemy.rig.group);
    let pool = this.rigPool.get(enemy.classId);
    if (!pool) {
      pool = [];
      this.rigPool.set(enemy.classId, pool);
    }
    pool.push(enemy.rig);
  }

  /** Pops a pooled rig (reset to pristine state) or builds one if the pool is empty. */
  private acquireRig(classId: EnemyClassId): EnemyModelRig {
    const pooled = this.rigPool.get(classId)?.pop();
    if (!pooled) {
      const rig = createEnemyModel(classId);
      this.rigTorsoRestY.set(rig, rig.animParts.torso.position.y);
      return rig;
    }
    const rig = pooled;
    rig.group.scale.setScalar(1);
    rig.group.quaternion.identity();
    rig.group.rotation.set(0, 0, 0);
    rig.healthBarGroup.visible = false;
    rig.healthBarFill.scale.x = 1;
    const parts = rig.animParts;
    parts.leftLeg.rotation.x = 0;
    parts.rightLeg.rotation.x = 0;
    parts.leftArm.rotation.x = 0;
    parts.rightArm.rotation.x = 0;
    parts.weaponPivot.rotation.z = 0;
    const restY = this.rigTorsoRestY.get(rig);
    if (restY !== undefined) parts.torso.position.y = restY;
    if (parts.muzzleGlow) {
      (parts.muzzleGlow.material as THREE.MeshBasicMaterial).opacity = 0;
    }
    for (let i = 0; i < rig.hitFlashMeshes.length; i++) {
      const mat = rig.hitFlashMeshes[i].material as THREE.MeshStandardMaterial;
      mat.emissive.copy(_zeroColor);
      mat.emissiveIntensity = 0;
    }
    return rig;
  }

  private disposeRig(rig: EnemyModelRig): void {
    const disposed = new Set<THREE.Material>();
    rig.group.traverse((obj) => {
      if (obj instanceof THREE.Mesh) {
        const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
        for (const m of mats) {
          if (m && !m.userData?.shared && !disposed.has(m)) {
            disposed.add(m);
            m.dispose();
          }
        }
      }
    });
  }

  /**
   * Pre-builds one rig + one projectile of every kind, makes them briefly visible and runs
   * renderer.compile so no shader/program/buffer upload happens mid-combat.
   */
  prewarm(renderer: THREE.WebGLRenderer, camera: THREE.Camera): void {
    const classes: EnemyClassId[] = ['scout', 'soldier', 'pyro', 'demoman', 'heavy'];
    const kinds: ProjectileKind[] = ['rocket', 'pipe', 'flare', 'flame', 'pellet', 'bullet'];
    const tmpRigs: EnemyModelRig[] = [];
    const tmpProjs: EnemyProjectile[] = [];

    for (const id of classes) {
      const rig = this.acquireRig(id);
      rig.group.position.set(0, -5000, 0);
      rig.healthBarGroup.visible = true;
      this.enemyRoot.add(rig.group);
      tmpRigs.push(rig);
    }
    for (const kind of kinds) {
      const p = this.createProjectile(kind);
      p.mesh.position.set(0, -5000, 0);
      this.projectileRoot.add(p.mesh);
      tmpProjs.push(p);
    }

    try {
      renderer.compile(this.scene, camera);
    } catch {
      // Warm-up is best effort only.
    }

    for (let i = 0; i < tmpRigs.length; i++) {
      const rig = tmpRigs[i];
      rig.healthBarGroup.visible = false;
      this.cleanupEnemyModel({ classId: classes[i], rig } as EnemyEntity);
    }
    for (const p of tmpProjs) {
      this.projectileRoot.remove(p.mesh);
      let pool = this.projectilePool.get(p.kind);
      if (!pool) {
        pool = [];
        this.projectilePool.set(p.kind, pool);
      }
      pool.push(p);
    }
  }

  private cleanupProjectile(proj: EnemyProjectile): void {
    this.projectileRoot.remove(proj.mesh);
    let pool = this.projectilePool.get(proj.kind);
    if (!pool) {
      pool = [];
      this.projectilePool.set(proj.kind, pool);
    }
    pool.push(proj);
  }
}
