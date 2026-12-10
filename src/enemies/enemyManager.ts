import * as THREE from 'three';
import { preloadEnemyGlbAsset } from './glbAssets';
import { TF2 } from '../constants/tf2';
import type {
  BulletHitResult,
  EnemyClassId,
  EnemyClassSpec,
  EnemyWeaponSlot,
  MapCollider,
  PlayerDamageEvent,
  RampCollider,
  SpawnPoint,
} from '../types';
import {
  ENEMY_CYL_STRIDE,
  ENEMY_STEP_STRIDE,
  getEnemyCylBuffer,
  getEnemyStepBuffer,
  raycastEnemiesWasm,
  raycastWorldSim,
  stepEnemiesBatchWasm,
  type SimRayHit,
} from '../engine/simWasm';
import {
  createEnemyModel,
  ENEMY_SPECS,
  hasEnemyGlbAsset,
  preloadEnemyGlbAssets,
  type EnemyModelRig,
  type EnemySkelAnimState,
} from './models';

export interface EnemyManagerCallbacks {
  onPlayerDamage: (ev: PlayerDamageEvent) => void;
  onWaveStart: (wave: number) => void;
  onWaveClear: (wave: number) => void;
  onExplosion: (pos: THREE.Vector3, radius: number, distToPlayer: number) => void;
  onEnemyFire?: (classId: EnemyClassId, distToPlayer: number, slot?: EnemyWeaponSlot) => void;
}

export interface WaveInfo {
  wave: number;
  waveState: 'active' | 'intermission';
  waveIntermissionSec: number;
  enemiesRemaining: number;
  enemiesAlive: number;
}

type ProjectileKind = 'rocket' | 'pipe' | 'sticky' | 'flame' | 'pellet' | 'bullet' | 'pistol' | 'syringe';
type AerialMode = 'none' | 'rj_bomb' | 'sticky_jump' | 'scout_air';

interface EnemyEntity {
  id: number;
  classId: EnemyClassId;
  spec: EnemyClassSpec;
  rig: EnemyModelRig;
  hp: number;
  maxHp: number;
  state: 'alive' | 'dying';
  pos: THREE.Vector3;
  prevPos: THREE.Vector3;
  vel: THREE.Vector3;
  yaw: number;
  prevYaw: number;
  feetYaw: number;
  prevFeetYaw: number;
  grounded: boolean;
  wasGrounded: boolean;
  age: number;
  walkPhase: number;
  hitFlashTimer: number;
  deathTimer: number;
  deathIsLaunch: boolean;
  deathSpinAxis: THREE.Vector3;

  strafeDir: number;
  strafeTimer: number;
  avoidDir: number;
  avoidTimer: number;
  stuckTimer: number;
  stuckStreak: number;
  noLosTimer: number;
  navWaypointX: number;
  navWaypointZ: number;
  navWaypointTimer: number;
  lastCheckPos: THREE.Vector3;

  attackCooldown: number;
  jumpCooldown: number;
  doubleJumpPending: boolean;
  doubleJumpDelay: number;
  aerialMode: AerialMode;
  airStrafeDir: number;
  airWishAngle: number;
  airTime: number;
  airSpeedCap: number;
  crouchTucked: boolean;
  bombShotsLeft: number;
  bombShotCooldown: number;
  recentHitTime: number;
  stickyJumpState: 'none' | 'arming';
  stickyJumpTimer: number;
  stickyJumpPos: THREE.Vector3;
  stickyJumpMesh: THREE.Mesh | null;

  activeSlot: EnemyWeaponSlot;
  primaryClip: number;
  reloadTimer: number;
  weaponKick: number;
  meleeSwingTimer: number;
  meleeCooldown: number;
  landBounce: number;

  healTargetId: number;
  beingHealed: boolean;
  healBeamMesh: THREE.Mesh | null;

  heavyPhase: 'idle' | 'spinup' | 'firing';
  heavyPhaseTimer: number;
  heavyShotTimer: number;
}

interface EnemyProjectile {
  kind: ProjectileKind;
  mesh: THREE.Object3D;
  pos: THREE.Vector3;
  prevPos: THREE.Vector3;
  vel: THREE.Vector3;
  age: number;
  maxAge: number;
  gravity: number;
  splashRadius: number;
  directDamage: number;
  splashDamage: number;
  bouncesLeft: number;
  stuck: boolean;
  armTime: number;
  attackerName: string;
  radius: number;
}

interface ColliderHit {
  dist: number;
  point: THREE.Vector3;
  normal: THREE.Vector3;
}

const WAVE_INTERMISSION_SEC = 4.2;
const MIN_SPAWN_DIST_FROM_PLAYER = 380;
const HIT_FLASH_DURATION = 0.08;
const DEATH_DURATION = 0.65;
const BOT_AIR_ACCEL = 10.0;
const BOT_AIR_WISH_CAP = 30.0;
const BOT_GROUND_JUMP_Z = 283.0;
const SCOUT_AIRDASH_Z = 268.328;
const SCOUT_AIRDASH_SPEED = 400.0;
const STICKY_JUMP_ARM_SEC = 0.7;
const ROCKET_BOMB_INTERVAL_SEC = 0.8;
const SOLDIER_ROCKET_INTERVAL_SEC = 0.8;

// Shared projectile geometries & materials
const ROCKET_BODY_GEO = new THREE.CylinderGeometry(2.6, 2.2, 16, 8);
ROCKET_BODY_GEO.rotateX(Math.PI * 0.5);
const ROCKET_GLOW_GEO = new THREE.SphereGeometry(4.4, 8, 6);
const PIPE_GEO = new THREE.CylinderGeometry(3.4, 3.4, 9.5, 8);
PIPE_GEO.rotateX(Math.PI * 0.5);
const PIPE_STRIPE_GEO = new THREE.CylinderGeometry(3.7, 3.7, 2.6, 8);
PIPE_STRIPE_GEO.rotateX(Math.PI * 0.5);
const STICKY_GEO = new THREE.IcosahedronGeometry(4.2, 0);
const FLAME_GEO = new THREE.DodecahedronGeometry(6.5, 0);
const BOLT_GEO = new THREE.CylinderGeometry(0.9, 0.9, 18, 5);
BOLT_GEO.rotateX(Math.PI * 0.5);
const SYRINGE_GEO = new THREE.CylinderGeometry(0.75, 0.75, 11, 5);
SYRINGE_GEO.rotateX(Math.PI * 0.5);
const HEAL_BEAM_GEO = new THREE.CylinderGeometry(1.75, 2.2, 1, 8, 1, true);
HEAL_BEAM_GEO.rotateX(Math.PI * 0.5);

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
const STICKY_MAT = new THREE.MeshStandardMaterial({
  color: 0x2c60c8,
  roughness: 0.35,
  metalness: 0.45,
  emissive: 0x4ca8ff,
  emissiveIntensity: 0.75,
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
const PISTOL_MAT = new THREE.MeshBasicMaterial({
  color: 0xfff0b8,
});
const BULLET_MAT = new THREE.MeshBasicMaterial({
  color: 0x99d1ff,
});
const SYRINGE_MAT = new THREE.MeshBasicMaterial({
  color: 0x7ae8ff,
});
const HEAL_BEAM_MAT = new THREE.MeshBasicMaterial({
  color: 0x56d8ff,
  transparent: true,
  opacity: 0.52,
  depthWrite: false,
  blending: THREE.AdditiveBlending,
  side: THREE.DoubleSide,
});

const CLASS_PRIMARY_CLIP: Record<EnemyClassId, number> = {
  scout: 6,
  soldier: 4,
  pyro: 20,
  demoman: 4,
  heavy: 40,
  medic: 16,
};

const MEDIC_HEAL_PRIORITY: Record<EnemyClassId, number> = {
  heavy: 5,
  soldier: 4,
  demoman: 3.5,
  pyro: 2.8,
  scout: 1.8,
  medic: 0,
};

// Scratch vectors to avoid per-frame allocations
const _vA = new THREE.Vector3();
const _vB = new THREE.Vector3();
const _vC = new THREE.Vector3();
const _vD = new THREE.Vector3();
const _vE = new THREE.Vector3();
const _rayDir = new THREE.Vector3();

const _colHit: ColliderHit = {
  dist: 0,
  point: new THREE.Vector3(),
  normal: new THREE.Vector3(),
};
const _simHit: SimRayHit = { dist: 0, nx: 0, ny: 0, nz: 0 };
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
const _flashColor = new THREE.Color(0xfff4d6);
const _zeroColor = new THREE.Color(0x000000);
const CONTACT_SHADOW_CAPACITY = 11;
const CONTACT_SHADOW_MAX_HEIGHT = 180;
const shadowDown = new THREE.Vector3(0, -1, 0);
const shadowUp = new THREE.Vector3(0, 1, 0);

function createContactShadows() {
  const geometry = new THREE.CircleGeometry(1, 16).rotateX(-Math.PI / 2);
  geometry.setAttribute('shadowOpacity', new THREE.InstancedBufferAttribute(
    new Float32Array(CONTACT_SHADOW_CAPACITY), 1
  ).setUsage(THREE.DynamicDrawUsage));
  const material = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    vertexShader: `
      attribute float shadowOpacity;
      varying float opacity;
      varying vec2 disc;
      void main() {
        opacity = shadowOpacity;
        disc = uv * 2.0 - 1.0;
        gl_Position = projectionMatrix * modelViewMatrix * instanceMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: `
      varying float opacity;
      varying vec2 disc;
      void main() {
        gl_FragColor = vec4(0.0, 0.0, 0.0, opacity * (1.0 - smoothstep(0.0, 1.0, length(disc))));
      }
    `,
  });
  return new THREE.InstancedMesh(geometry, material, CONTACT_SHADOW_CAPACITY);
}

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

function raycastColliders(
  origin: THREE.Vector3,
  dir: THREE.Vector3,
  maxDist: number,
  colliders: MapCollider[]
): ColliderHit | null {
  if (
    !raycastWorldSim(
      origin.x,
      origin.y,
      origin.z,
      dir.x,
      dir.y,
      dir.z,
      maxDist,
      colliders,
      true,
      _simHit
    )
  ) {
    return null;
  }
  _colHit.dist = _simHit.dist;
  _colHit.point.set(
    origin.x + dir.x * _simHit.dist,
    origin.y + dir.y * _simHit.dist,
    origin.z + dir.z * _simHit.dist
  );
  _colHit.normal.set(_simHit.nx, _simHit.ny, _simHit.nz);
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
  private readonly contactShadows = createContactShadows();
  private readonly shadowTransform = new THREE.Object3D();
  private readonly bolts = new THREE.InstancedMesh(BOLT_GEO, new THREE.MeshBasicMaterial(), 128);
  private readonly requestedAssets = new Set<EnemyClassId>();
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

  private readonly projectilePool = new Map<ProjectileKind, EnemyProjectile[]>();
  private readonly rigPool = new Map<EnemyClassId, EnemyModelRig[]>();
  private readonly rigTorsoRestY = new WeakMap<EnemyModelRig, number>();
  private readonly livingScratch: EnemyEntity[] = [];
  private readonly targetSpeedScratch: number[] = [];
  private readonly horizDistScratch: number[] = [];
  private readonly toPlayerXScratch: number[] = [];
  private readonly toPlayerZScratch: number[] = [];
  private readonly rayEnemyScratch: EnemyEntity[] = [];

  constructor(scene: THREE.Scene, private readonly colliders: MapCollider[]) {
    this.scene = scene;
    for (const mesh of [this.contactShadows, this.bolts]) {
      mesh.count = 0;
      mesh.frustumCulled = false;
      mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    }
    this.projectileRoot.add(this.bolts);
    this.scene.add(this.enemyRoot, this.contactShadows, this.projectileRoot);
    this.prepareWave(1);
  }

  private requestEnemyAsset(classId: EnemyClassId): void {
    if (hasEnemyGlbAsset(classId) || this.requestedAssets.has(classId)) return;
    this.requestedAssets.add(classId);
    void preloadEnemyGlbAsset(classId).then(loaded => {
      if (this.requestedAssets.delete(classId) && loaded) this.upgradeClassToGlb(classId);
    });
  }

  private upgradeClassToGlb(classId: EnemyClassId): void {
    const pool = this.rigPool.get(classId);
    if (pool && pool.length > 0) {
      const kept: EnemyModelRig[] = [];
      for (let i = 0; i < pool.length; i++) {
        if (pool[i].isGlb) {
          kept.push(pool[i]);
        } else {
          this.disposeRig(pool[i]);
        }
      }
      pool.length = 0;
      for (let i = 0; i < kept.length; i++) pool.push(kept[i]);
    }
    for (let i = 0; i < this.enemies.length; i++) {
      const e = this.enemies[i];
      if (e.classId !== classId || e.state !== 'alive' || e.rig.isGlb) continue;
      const oldRig = e.rig;
      this.enemyRoot.remove(oldRig.group);
      this.disposeRig(oldRig);
      const nextRig = this.acquireRig(classId);
      nextRig.group.position.copy(e.pos);
      nextRig.group.rotation.set(0, e.yaw, 0);
      nextRig.setWeaponSlot(e.activeSlot);
      this.enemyRoot.add(nextRig.group);
      e.rig = nextRig;
      this.updateHealthBarVisual(e);
    }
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
    this.bolts.count = 0;
    this.contactShadows.count = 0;

    this.nextEnemyId = 1;
    this.wave = 1;
    this.waveState = 'active';
    this.waveIntermissionSec = 0;
    this.waveStartPending = true;
    this.prepareWave(1);
  }

  dispose(): void {
    this.reset();
    this.requestedAssets.clear();
    this.scene.remove(this.enemyRoot, this.contactShadows, this.projectileRoot);
    this.contactShadows.geometry.dispose();
    this.contactShadows.material.dispose();
    this.contactShadows.dispose();
    this.bolts.material.dispose();
    this.bolts.dispose();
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

  private readonly benchPositions: THREE.Vector3[] = [];

  async arrangeBenchmark(count: 1 | 6 | 11, aspect: number): Promise<void> {
    const classes: EnemyClassId[] = ['scout', 'soldier', 'pyro', 'demoman', 'heavy', 'medic'];
    if (count > 1) await preloadEnemyGlbAssets();
    this.reset();
    this.wave = count === 11 ? 12 : 1;
    this.waveStartPending = false;
    this.spawnQueue.length = 0;
    this.benchPositions.length = 0;
    const columns = count === 11 && aspect < 1 ? 3 : 6;
    for (let i = 0; i < count; i++) {
      const id = classes[i % classes.length];
      if (!hasEnemyGlbAsset(id)) throw new Error('Missing benchmark GLB ' + id);
      const row = Math.floor(i / columns);
      const width = Math.min(columns, count - row * columns);
      const spacing = count === 6 ? 52 : 57;
      const x = (i % columns - (width - 1) / 2) * spacing + (row % 2) * 12;
      const depth = Math.max(count === 6 ? 170 : 215, (columns * spacing * 0.64) / aspect) + row * 85;
      const position = new THREE.Vector3(640 + x, 0, 405 - depth);
      this.spawnEnemy(id, { x: position.x, y: position.y, z: position.z, facingYaw: 0 });
      this.benchPositions.push(position);
    }
  }

  holdBenchmarkFormation(): void {
    for (const [i, position] of this.benchPositions.entries()) {
      const enemy = this.enemies[i];
      if (!enemy) break;
      enemy.hp = enemy.maxHp;
      enemy.pos.copy(position);
      enemy.prevPos.copy(position);
    }
  }

  benchmarkVisible(camera: THREE.Camera): number {
    const point = new THREE.Vector3();
    return this.enemies.filter(enemy => {
      point.copy(enemy.rig.group.position);
      point.y += enemy.spec.height * 0.5;
      point.project(camera);
      return enemy.rig.isGlb && Math.max(Math.abs(point.x), Math.abs(point.y), Math.abs(point.z)) < 1;
    }).length;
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

  public capturePrevTransforms(): void {
    for (let i = 0; i < this.enemies.length; i++) {
      const e = this.enemies[i];
      e.prevPos.copy(e.pos);
      e.prevYaw = e.yaw;
      e.prevFeetYaw = e.feetYaw;
    }
    for (let i = 0; i < this.projectiles.length; i++) {
      const p = this.projectiles[i];
      p.prevPos.copy(p.pos);
    }
  }

  public interpolateVisuals(alpha: number, renderDt: number, playerEyePos: THREE.Vector3): void {
    const opacity = this.contactShadows.geometry.getAttribute('shadowOpacity');
    let shadowCount = 0;
    const t = Math.max(0, Math.min(1, alpha));
    for (let i = 0; i < this.enemies.length; i++) {
      const e = this.enemies[i];
      if (e.state !== 'alive') continue;
      e.rig.group.position.set(
        e.prevPos.x + (e.pos.x - e.prevPos.x) * t,
        e.prevPos.y + (e.pos.y - e.prevPos.y) * t,
        e.prevPos.z + (e.pos.z - e.prevPos.z) * t
      );
      const targetYaw = e.rig.skelAnim ? e.feetYaw : e.yaw;
      const startYaw = e.rig.skelAnim ? e.prevFeetYaw : e.prevYaw;
      let yawDelta = targetYaw - startYaw;
      while (yawDelta > Math.PI) yawDelta -= Math.PI * 2;
      while (yawDelta < -Math.PI) yawDelta += Math.PI * 2;
      e.rig.group.rotation.set(0, startYaw + yawDelta * t, 0);
      this.animateEnemyRig(e, renderDt, playerEyePos);
      const position = e.rig.group.position;
      const floor = raycastColliders(
        _vA.copy(position).addScaledVector(shadowUp, 0.5),
        shadowDown, CONTACT_SHADOW_MAX_HEIGHT, this.colliders
      );
      if (floor && floor.normal.y > 0 && shadowCount < CONTACT_SHADOW_CAPACITY) {
        const height = Math.max(0, position.y - floor.point.y);
        const fade = 1 - height / CONTACT_SHADOW_MAX_HEIGHT;
        const radius = e.spec.radius * (1.35 - fade * 0.25);
        const transform = this.shadowTransform;
        transform.position.copy(floor.point).addScaledVector(floor.normal, 0.45);
        transform.quaternion.setFromUnitVectors(shadowUp, floor.normal);
        transform.scale.set(radius, 1, radius * 0.78);
        transform.updateMatrix();
        this.contactShadows.setMatrixAt(shadowCount, transform.matrix);
        opacity.setX(shadowCount++, 0.62 * fade * fade);
      }
      if (e.rig.healthBarGroup.visible) {
        e.rig.healthBarGroup.lookAt(playerEyePos);
      }
    }
    this.contactShadows.count = shadowCount;
    if (shadowCount > 0) {
      this.contactShadows.instanceMatrix.needsUpdate = true;
      opacity.needsUpdate = true;
    }

    let boltCount = 0;
    for (let i = 0; i < this.projectiles.length; i++) {
      const p = this.projectiles[i];
      p.mesh.position.set(
        p.prevPos.x + (p.pos.x - p.prevPos.x) * t,
        p.prevPos.y + (p.pos.y - p.prevPos.y) * t,
        p.prevPos.z + (p.pos.z - p.prevPos.z) * t
      );
      if (p.mesh instanceof THREE.Mesh && p.mesh.geometry === BOLT_GEO) {
        p.mesh.visible = boltCount >= this.bolts.instanceMatrix.count;
        if (!p.mesh.visible) {
          p.mesh.updateMatrix();
          this.bolts.setMatrixAt(boltCount, p.mesh.matrix);
          this.bolts.setColorAt(boltCount++, p.mesh.material.color);
        }
      }
    }
    this.bolts.count = boltCount;
    if (boltCount && this.bolts.instanceColor) {
      this.bolts.instanceMatrix.needsUpdate = true;
      this.bolts.instanceColor.needsUpdate = true;
    }
  }

  public resolvePlayerAgainstEnemies(
    playerPos: THREE.Vector3,
    playerVel: THREE.Vector3,
    playerHullHeight: number,
    colliders: MapCollider[]
  ): void {
    const arenaLimit = TF2.ARENA_HALF_SIZE - TF2.PLAYER_HALF_WIDTH;
    for (let i = 0; i < this.enemies.length; i++) {
      const enemy = this.enemies[i];
      if (enemy.state !== 'alive') continue;
      const enemyHeight = enemy.crouchTucked
        ? Math.max(44, enemy.spec.height - 18)
        : enemy.spec.height;
      if (
        enemy.pos.y >= playerPos.y + playerHullHeight ||
        enemy.pos.y + enemyHeight <= playerPos.y
      ) {
        continue;
      }
      const dx = playerPos.x - enemy.pos.x;
      const dz = playerPos.z - enemy.pos.z;
      const minDist = TF2.PLAYER_HALF_WIDTH + enemy.spec.radius;
      const distSq = dx * dx + dz * dz;
      if (distSq >= minDist * minDist) continue;

      let nx: number;
      let nz: number;
      const dist = Math.sqrt(distSq);
      if (dist > 1e-4) {
        nx = dx / dist;
        nz = dz / dist;
      } else {
        const vLen = Math.hypot(playerVel.x, playerVel.z);
        if (vLen > 1e-4) {
          nx = -playerVel.x / vLen;
          nz = -playerVel.z / vLen;
        } else {
          nx = 1;
          nz = 0;
        }
      }
      const pen = minDist - dist;
      const nextX = Math.max(-arenaLimit, Math.min(arenaLimit, playerPos.x + nx * (pen + 0.25)));
      const nextZ = Math.max(-arenaLimit, Math.min(arenaLimit, playerPos.z + nz * (pen + 0.25)));
      if (!this.isHorizontalHullBlocked(nextX, playerPos.y, nextZ, TF2.PLAYER_HALF_WIDTH, playerHullHeight, colliders)) {
        playerPos.x = nextX;
        playerPos.z = nextZ;
      }
      const vn = playerVel.x * nx + playerVel.z * nz;
      if (vn < 0) {
        playerVel.x -= vn * nx;
        playerVel.z -= vn * nz;
      }
    }
  }

  private isHorizontalHullBlocked(
    x: number,
    y: number,
    z: number,
    radius: number,
    height: number,
    colliders: MapCollider[]
  ): boolean {
    const minY = y + TF2.STEP_HEIGHT * 0.5;
    const maxY = y + height;
    for (let i = 0; i < colliders.length; i++) {
      const c = colliders[i];
      if (c.kind === 'ramp') continue;
      if (maxY <= c.minY + 0.5 || minY >= c.maxY - 0.5) continue;
      if (
        x + radius > c.minX &&
        x - radius < c.maxX &&
        z + radius > c.minZ &&
        z - radius < c.maxZ
      ) {
        return true;
      }
    }
    return false;
  }

  private resolveEnemyPlayerCollision(
    enemy: EnemyEntity,
    playerFeetPos: THREE.Vector3,
    playerHullHeight: number,
    playerVel: THREE.Vector3 | undefined,
    colliders: MapCollider[]
  ): void {
    const enemyHeight = enemy.crouchTucked
      ? Math.max(44, enemy.spec.height - 18)
      : enemy.spec.height;
    const playerTop = playerFeetPos.y + playerHullHeight;
    if (enemy.pos.y >= playerTop || enemy.pos.y + enemyHeight <= playerFeetPos.y) {
      return;
    }

    const dx = enemy.pos.x - playerFeetPos.x;
    const dz = enemy.pos.z - playerFeetPos.z;
    const minDist = TF2.PLAYER_HALF_WIDTH + enemy.spec.radius;
    const distSq = dx * dx + dz * dz;
    if (distSq >= minDist * minDist) {
      return;
    }

    let nx: number;
    let nz: number;
    const dist = Math.sqrt(distSq);
    if (dist > 1e-4) {
      nx = dx / dist;
      nz = dz / dist;
    } else {
      const vLen = Math.hypot(enemy.vel.x, enemy.vel.z);
      if (vLen > 1e-4) {
        nx = -enemy.vel.x / vLen;
        nz = -enemy.vel.z / vLen;
      } else {
        nx = Math.sin(enemy.yaw);
        nz = Math.cos(enemy.yaw);
      }
    }

    if (enemy.pos.y >= playerTop - 16 && enemy.vel.y <= 0) {
      enemy.pos.y = playerTop;
      enemy.vel.y = Math.max(0, enemy.vel.y);
      enemy.vel.x += nx * 130;
      enemy.vel.z += nz * 130;
      return;
    }

    const pen = minDist - dist;
    const arenaLimit = TF2.ARENA_HALF_SIZE - enemy.spec.radius;
    const targetX = Math.max(-arenaLimit, Math.min(arenaLimit, enemy.pos.x + nx * (pen + 0.5)));
    const targetZ = Math.max(-arenaLimit, Math.min(arenaLimit, enemy.pos.z + nz * (pen + 0.5)));

    if (!this.isHorizontalHullBlocked(targetX, enemy.pos.y, targetZ, enemy.spec.radius, enemyHeight, colliders)) {
      enemy.pos.x = targetX;
      enemy.pos.z = targetZ;
    } else {
      const playerLimit = TF2.ARENA_HALF_SIZE - TF2.PLAYER_HALF_WIDTH;
      const altPlayerX = Math.max(-playerLimit, Math.min(playerLimit, playerFeetPos.x - nx * (pen + 0.5)));
      const altPlayerZ = Math.max(-playerLimit, Math.min(playerLimit, playerFeetPos.z - nz * (pen + 0.5)));
      if (!this.isHorizontalHullBlocked(altPlayerX, playerFeetPos.y, altPlayerZ, TF2.PLAYER_HALF_WIDTH, playerHullHeight, colliders)) {
        playerFeetPos.x = altPlayerX;
        playerFeetPos.z = altPlayerZ;
      }
    }

    const pvx = playerVel ? playerVel.x : 0;
    const pvz = playerVel ? playerVel.z : 0;
    const relVx = enemy.vel.x - pvx;
    const relVz = enemy.vel.z - pvz;
    const vn = relVx * nx + relVz * nz;
    if (vn < 0) {
      enemy.vel.x -= vn * nx;
      enemy.vel.z -= vn * nz;
      if (!enemy.grounded && (enemy.aerialMode === 'rj_bomb' || enemy.aerialMode === 'sticky_jump')) {
        enemy.vel.x *= 0.65;
        enemy.vel.z *= 0.65;
      }
    }
  }

  update(
    dt: number,
    playerFeetPos: THREE.Vector3,
    playerEyePos: THREE.Vector3,
    colliders: MapCollider[],
    spawnPoints: SpawnPoint[],
    callbacks: EnemyManagerCallbacks,
    playerAimDir?: THREE.Vector3,
    playerHullHeight: number = TF2.PLAYER_STAND_HEIGHT,
    playerVel?: THREE.Vector3
  ): void {
    const clampedDt = Math.min(dt, 0.05);

    if (this.waveStartPending) {
      this.waveStartPending = false;
      callbacks.onWaveStart(this.wave);
    }

    this.updateWaveDirector(clampedDt, playerFeetPos, spawnPoints, callbacks);

    this.livingScratch.length = 0;
    this.targetSpeedScratch.length = 0;
    this.horizDistScratch.length = 0;
    this.toPlayerXScratch.length = 0;
    this.toPlayerZScratch.length = 0;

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
      this.livingScratch.push(enemy);
    }

    const livingCount = this.livingScratch.length;
    const stepBuf = getEnemyStepBuffer();
    const useWasmStep = stepBuf !== null && livingCount > 0;

    for (let i = 0; i < livingCount; i++) {
      const enemy = this.livingScratch[i];
      this.prepareLivingEnemyMotion(
        enemy,
        clampedDt,
        playerFeetPos,
        playerEyePos,
        colliders,
        callbacks,
        playerAimDir
      );
      if (useWasmStep) {
        const o = i * ENEMY_STEP_STRIDE;
        stepBuf[o] = enemy.pos.x;
        stepBuf[o + 1] = enemy.pos.y;
        stepBuf[o + 2] = enemy.pos.z;
        stepBuf[o + 3] = enemy.vel.x;
        stepBuf[o + 4] = enemy.vel.y;
        stepBuf[o + 5] = enemy.vel.z;
        stepBuf[o + 6] = enemy.spec.radius;
        stepBuf[o + 7] = enemy.spec.height;
        stepBuf[o + 8] = enemy.grounded ? 1 : 0;
        stepBuf[o + 9] = 0;
      }
    }

    if (useWasmStep) {
      stepEnemiesBatchWasm(livingCount, clampedDt, TF2.ARENA_HALF_SIZE, TF2.STEP_HEIGHT, TF2.GRAVITY);
    }

    for (let i = 0; i < livingCount; i++) {
      const enemy = this.livingScratch[i];
      let hitWall = false;
      if (useWasmStep) {
        const o = i * ENEMY_STEP_STRIDE;
        enemy.pos.set(stepBuf[o], stepBuf[o + 1], stepBuf[o + 2]);
        enemy.vel.set(stepBuf[o + 3], stepBuf[o + 4], stepBuf[o + 5]);
        enemy.grounded = stepBuf[o + 8] > 0.5;
        if (enemy.grounded) {
          enemy.doubleJumpPending = false;
        }
        hitWall = stepBuf[o + 9] > 0.5;
      } else {
        hitWall = this.moveAndCollideEnemy(enemy, clampedDt, colliders);
      }
      this.resolveEnemyPlayerCollision(
        enemy,
        playerFeetPos,
        playerHullHeight,
        playerVel,
        colliders
      );
      this.finishLivingEnemyUpdate(
        enemy,
        clampedDt,
        hitWall,
        this.targetSpeedScratch[i],
        this.horizDistScratch[i],
        this.toPlayerXScratch[i],
        this.toPlayerZScratch[i],
        playerFeetPos,
        playerEyePos,
        colliders,
        callbacks
      );
    }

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

    const cylBuf = getEnemyCylBuffer();
    if (cylBuf) {
      this.rayEnemyScratch.length = 0;
      let count = 0;
      for (let i = 0; i < this.enemies.length; i++) {
        const enemy = this.enemies[i];
        if (enemy.state !== 'alive') continue;
        const o = count * ENEMY_CYL_STRIDE;
        cylBuf[o] = enemy.pos.x;
        cylBuf[o + 1] = enemy.pos.y;
        cylBuf[o + 2] = enemy.pos.z;
        cylBuf[o + 3] = enemy.spec.radius + 2;
        cylBuf[o + 4] = enemy.spec.height;
        this.rayEnemyScratch.push(enemy);
        count++;
      }
      if (count > 0) {
        const hit = raycastEnemiesWasm(ox, oy, oz, dx, dy, dz, maxDist, count);
        if (hit) {
          bestT = hit.dist;
          bestEnemy = this.rayEnemyScratch[hit.index];
        }
      }
    } else {
      for (let i = 0; i < this.enemies.length; i++) {
        const enemy = this.enemies[i];
        if (enemy.state !== 'alive') continue;

        const hitR = enemy.spec.radius + 2;
        const minY = enemy.pos.y;
        const maxY = enemy.pos.y + enemy.spec.height;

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
    }

    if (!bestEnemy) return null;


    const resolvedDamage = typeof damage === 'function' ? damage(bestT) : damage;

    bestEnemy.hp -= resolvedDamage;
    bestEnemy.recentHitTime = bestEnemy.age;
    bestEnemy.hitFlashTimer = HIT_FLASH_DURATION;
    this.setEnemyHitFlash(bestEnemy, 1.0);

    const massScale =
      bestEnemy.classId === 'heavy'
        ? 0.42
        : bestEnemy.classId === 'scout'
          ? 1.15
          : bestEnemy.classId === 'soldier'
            ? 0.95
            : 1.0;

    const cosY = Math.cos(bestEnemy.feetYaw);
    const sinY = Math.sin(bestEnemy.feetYaw);
    const localHitX = dx * cosY - dz * sinY;
    const localHitZ = dx * sinY + dz * cosY;

    if (bestEnemy.rig.skelAnim) {
      const flinchStrength = Math.min(1.2, (0.38 + resolvedDamage / 55) * massScale);
      bestEnemy.rig.skelAnim.triggerHitFlinch(localHitX, localHitZ, flinchStrength);
    }

    const airMult = bestEnemy.grounded ? 1.0 : 1.12;
    const kb = knockbackStrength * massScale * airMult;
    bestEnemy.vel.x += dx * kb;
    bestEnemy.vel.z += dz * kb;
    if (!bestEnemy.grounded && dy > 0.15) {
      bestEnemy.vel.y += dy * kb * 0.24;
      bestEnemy.vel.y = Math.min(bestEnemy.vel.y, 320);
    }

    const killed = bestEnemy.hp <= 0;
    if (killed) {
      const isLaunch =
        !bestEnemy.grounded ||
        bestEnemy.pos.y > 18 ||
        bestEnemy.vel.y > 120 ||
        resolvedDamage >= 65;
      bestEnemy.hp = 0;
      bestEnemy.state = 'dying';
      bestEnemy.deathTimer = DEATH_DURATION;
      bestEnemy.deathIsLaunch = isLaunch;
      bestEnemy.rig.skelAnim?.triggerDeath(localHitX, localHitZ, isLaunch);
      bestEnemy.rig.healthBarGroup.visible = false;
      if (bestEnemy.healBeamMesh) {
        bestEnemy.healBeamMesh.visible = false;
      }
      this.clearStickyJumpVisual(bestEnemy);
      if (bestEnemy.rig.animParts.muzzleGlow) {
        bestEnemy.rig.animParts.muzzleGlow.visible = false;
        (bestEnemy.rig.animParts.muzzleGlow.material as THREE.MeshBasicMaterial).opacity = 0;
      }
      if (bestEnemy.rig.skelAnim && !isLaunch) {
        bestEnemy.vel.x += dx * (85 + Math.random() * 35);
        bestEnemy.vel.z += dz * (85 + Math.random() * 35);
        bestEnemy.vel.y = 0;
      } else {
        bestEnemy.vel.x += dx * (165 + Math.random() * 65);
        bestEnemy.vel.z += dz * (165 + Math.random() * 65);
        bestEnemy.vel.y = Math.max(bestEnemy.vel.y, 175 + Math.random() * 65);
      }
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
      this.maxConcurrent = 3;
      const tail: EnemyClassId[] = ['scout', 'soldier', 'scout', 'soldier'];
      shuffleInPlace(tail);
      this.spawnQueue.push('scout', 'soldier', ...tail);
    } else if (waveNum === 2) {
      this.maxConcurrent = 4;
      const list: EnemyClassId[] = [
        'scout',
        'scout',
        'scout',
        'soldier',
        'soldier',
        'soldier',
        'pyro',
        'pyro',
      ];
      shuffleInPlace(list);
      this.spawnQueue.push(...list);
    } else if (waveNum === 3) {
      this.maxConcurrent = 5;
      const list: EnemyClassId[] = [
        'scout',
        'scout',
        'scout',
        'soldier',
        'soldier',
        'pyro',
        'pyro',
        'demoman',
        'demoman',
      ];
      shuffleInPlace(list);
      list.splice(Math.floor(list.length * 0.45), 0, 'medic');
      this.spawnQueue.push(...list);
    } else if (waveNum === 4) {
      this.maxConcurrent = 6;
      const list: EnemyClassId[] = [
        'scout',
        'scout',
        'scout',
        'soldier',
        'soldier',
        'soldier',
        'pyro',
        'pyro',
        'demoman',
        'demoman',
      ];
      shuffleInPlace(list);
      list.splice(Math.floor(list.length * 0.4), 0, 'medic');
      list.splice(Math.floor(list.length * 0.55), 0, 'heavy');
      this.spawnQueue.push(...list);
    } else {
      const totalCount = Math.round(11 + (waveNum - 3) * 2.2);
      this.maxConcurrent = Math.min(11, 5 + Math.floor((waveNum - 2) * 0.65));

      const heavyCount = Math.max(1, Math.min(Math.floor(totalCount * 0.14), 1 + Math.floor((waveNum - 4) * 0.45)));
      const medicCount = Math.max(1, Math.min(3, 1 + Math.floor((waveNum - 4) * 0.35)));
      const remaining = Math.max(1, totalCount - heavyCount - medicCount);

      const list: EnemyClassId[] = [];
      for (let i = 0; i < heavyCount; i++) list.push('heavy');
      for (let i = 0; i < medicCount; i++) list.push('medic');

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

    this.spawnTimer = 0.45;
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
        const baseCadence = Math.max(0.58, 1.15 - (this.wave - 1) * 0.1);
        this.spawnTimer = alive < 2 ? baseCadence * 0.72 : baseCadence + Math.random() * 0.4;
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
    this.requestEnemyAsset(classId);
    const spec = ENEMY_SPECS[classId];
    const rig = this.acquireRig(classId);
    rig.group.position.set(sp.x, sp.y, sp.z);
    rig.group.rotation.y = sp.facingYaw;
    this.enemyRoot.add(rig.group);

    const initialSlot: EnemyWeaponSlot = classId === 'medic' ? 'secondary' : 'primary';
    rig.setWeaponSlot(initialSlot);
    let healBeamMesh: THREE.Mesh | null = null;
    if (classId === 'medic') {
      healBeamMesh = new THREE.Mesh(HEAL_BEAM_GEO, HEAL_BEAM_MAT);
      healBeamMesh.visible = false;
      healBeamMesh.frustumCulled = false;
      healBeamMesh.renderOrder = 6;
      this.projectileRoot.add(healBeamMesh);
    }

    const enemy: EnemyEntity = {
      id: this.nextEnemyId++,
      classId,
      spec,
      rig,
      hp: spec.maxHp,
      maxHp: spec.maxHp,
      state: 'alive',
      pos: new THREE.Vector3(sp.x, sp.y, sp.z),
      prevPos: new THREE.Vector3(sp.x, sp.y, sp.z),
      vel: new THREE.Vector3(),
      yaw: sp.facingYaw,
      prevYaw: sp.facingYaw,
      feetYaw: sp.facingYaw,
      prevFeetYaw: sp.facingYaw,
      grounded: true,
      wasGrounded: true,
      age: 0,
      walkPhase: Math.random() * Math.PI * 2,
      hitFlashTimer: 0,
      deathTimer: 0,
      deathIsLaunch: false,
      deathSpinAxis: new THREE.Vector3(1, 0, 0),

      strafeDir: Math.random() < 0.5 ? -1 : 1,
      strafeTimer: 0.9 + Math.random() * 1.4,
      avoidDir: Math.random() < 0.5 ? -1 : 1,
      avoidTimer: 0,
      stuckTimer: 0,
      stuckStreak: 0,
      noLosTimer: 0,
      navWaypointX: 0,
      navWaypointZ: 0,
      navWaypointTimer: 0,
      lastCheckPos: new THREE.Vector3(sp.x, sp.y, sp.z),

      attackCooldown: 0.75 + Math.random() * 0.8,
      jumpCooldown:
        classId === 'scout'
          ? 1.6 + Math.random() * 1.6
          : classId === 'soldier'
            ? 2.8 + Math.random() * 2.6
            : classId === 'demoman'
              ? 3.8 + Math.random() * 2.8
              : 99,
      doubleJumpPending: false,
      doubleJumpDelay: 0,
      aerialMode: 'none',
      airStrafeDir: Math.random() < 0.5 ? -1 : 1,
      airWishAngle: 0,
      airTime: 0,
      airSpeedCap: spec.moveSpeed,
      crouchTucked: false,
      bombShotsLeft: 0,
      bombShotCooldown: 0,
      recentHitTime: -10,
      stickyJumpState: 'none',
      stickyJumpTimer: 0,
      stickyJumpPos: new THREE.Vector3(),
      stickyJumpMesh: null,

      activeSlot: initialSlot,
      primaryClip: CLASS_PRIMARY_CLIP[classId],
      reloadTimer: 0,
      weaponKick: 0,
      meleeSwingTimer: 0,
      meleeCooldown: 3.0 + Math.random() * 3.0,
      landBounce: 0,

      healTargetId: 0,
      beingHealed: false,
      healBeamMesh,

      heavyPhase: 'idle',
      heavyPhaseTimer: 0.18 + Math.random() * 0.22,
      heavyShotTimer: 0,
    };

    this.enemies.push(enemy);
  }

  private clearStickyJumpVisual(enemy: EnemyEntity): void {
    if (enemy.stickyJumpMesh) {
      this.projectileRoot.remove(enemy.stickyJumpMesh);
      enemy.stickyJumpMesh = null;
    }
    enemy.stickyJumpState = 'none';
    enemy.stickyJumpTimer = 0;
  }

  private applySourceAirStrafe(
    enemy: EnemyEntity,
    strafeDir: number,
    wishSpeed: number,
    turnRateRadSec: number,
    dt: number
  ): void {
    const preHorizSpeed = Math.hypot(enemy.vel.x, enemy.vel.z);
    if (preHorizSpeed > 25) {
      enemy.airWishAngle += strafeDir * turnRateRadSec * dt;
      const wishX = Math.cos(enemy.airWishAngle);
      const wishZ = Math.sin(enemy.airWishAngle);

      const cappedWish = Math.min(wishSpeed, BOT_AIR_WISH_CAP);
      const currentSpeed = enemy.vel.x * wishX + enemy.vel.z * wishZ;
      const addSpeed = cappedWish - currentSpeed;
      if (addSpeed > 0) {
        const accelSpeed = Math.min(addSpeed, BOT_AIR_ACCEL * wishSpeed * dt);
        enemy.vel.x += accelSpeed * wishX;
        enemy.vel.z += accelSpeed * wishZ;
      }

      const postHorizSpeed = Math.hypot(enemy.vel.x, enemy.vel.z);
      const maxAllowed = Math.max(preHorizSpeed, enemy.airSpeedCap);
      if (postHorizSpeed > maxAllowed && postHorizSpeed > 1e-4) {
        const s = maxAllowed / postHorizSpeed;
        enemy.vel.x *= s;
        enemy.vel.z *= s;
      }
    }
  }

  private findNearbyWallNormal(
    enemy: EnemyEntity,
    colliders: MapCollider[],
    outNormal: THREE.Vector3
  ): boolean {
    const probe = 86;
    const px = enemy.pos.x;
    const py = enemy.pos.y + 32;
    const pz = enemy.pos.z;
    const limit = TF2.ARENA_HALF_SIZE - probe;

    if (px > limit) {
      outNormal.set(-1, 0, 0);
      return true;
    }
    if (px < -limit) {
      outNormal.set(1, 0, 0);
      return true;
    }
    if (pz > limit) {
      outNormal.set(0, 0, -1);
      return true;
    }
    if (pz < -limit) {
      outNormal.set(0, 0, 1);
      return true;
    }

    let bestDist = probe;
    let found = false;
    for (let i = 0; i < colliders.length; i++) {
      const c = colliders[i];
      if (c.kind !== 'box' || c.maxY < py + 24 || c.minY > py) continue;
      if (pz >= c.minZ - 24 && pz <= c.maxZ + 24) {
        const dLeft = c.minX - px;
        if (dLeft > 0 && dLeft < bestDist) {
          bestDist = dLeft;
          outNormal.set(-1, 0, 0);
          found = true;
        }
        const dRight = px - c.maxX;
        if (dRight > 0 && dRight < bestDist) {
          bestDist = dRight;
          outNormal.set(1, 0, 0);
          found = true;
        }
      }
      if (px >= c.minX - 24 && px <= c.maxX + 24) {
        const dFront = c.minZ - pz;
        if (dFront > 0 && dFront < bestDist) {
          bestDist = dFront;
          outNormal.set(0, 0, -1);
          found = true;
        }
        const dBack = pz - c.maxZ;
        if (dBack > 0 && dBack < bestDist) {
          bestDist = dBack;
          outNormal.set(0, 0, 1);
          found = true;
        }
      }
    }
    return found;
  }

  private applySelfBlastDamage(enemy: EnemyEntity, amount: number): void {
    const minRemaining = 25;
    if (enemy.hp <= minRemaining) return;
    enemy.hp = Math.max(minRemaining, enemy.hp - amount);
    this.updateHealthBarVisual(enemy);
  }

  private probeClearDistance(
    originX: number,
    originY: number,
    originZ: number,
    dirX: number,
    dirZ: number,
    maxDist: number,
    colliders: MapCollider[]
  ): number {
    _vA.set(originX, originY, originZ);
    _rayDir.set(dirX, 0, dirZ).normalize();
    const hit = raycastColliders(_vA, _rayDir, maxDist, colliders);
    return hit ? hit.dist : maxDist;
  }

  private pickClearNavWaypoint(
    enemy: EnemyEntity,
    playerFeetPos: THREE.Vector3,
    dirToX: number,
    dirToZ: number,
    colliders: MapCollider[],
    forceHub: boolean
  ): void {
    const px = enemy.pos.x;
    const pz = enemy.pos.z;

    if (enemy.pos.y < 48) {
      if (pz < -615 && Math.abs(px) < 480 && playerFeetPos.z > -540) {
        const side = px >= 0 ? 1 : -1;
        enemy.navWaypointX = side * 530;
        enemy.navWaypointZ = Math.abs(px) < 460 ? -695 : -440;
        enemy.navWaypointTimer = 2.4;
        return;
      }
      if (pz > 615 && Math.abs(px) < 480 && playerFeetPos.z < 540) {
        const side = px >= 0 ? 1 : -1;
        enemy.navWaypointX = side * 530;
        enemy.navWaypointZ = Math.abs(px) < 460 ? 695 : 440;
        enemy.navWaypointTimer = 2.4;
        return;
      }
    }

    if (forceHub) {
      const hubs: ReadonlyArray<[number, number]> = [
        [-540, -430],
        [540, -430],
        [-540, 430],
        [540, 430],
        [0, -390],
        [0, 390],
      ];
      let bestX = 0;
      let bestZ = 0;
      let bestScore = Infinity;
      for (let i = 0; i < hubs.length; i++) {
        const [hx, hz] = hubs[i];
        const dBot = Math.hypot(hx - px, hz - pz);
        if (dBot < 90) continue;
        const dPlayer = Math.hypot(hx - playerFeetPos.x, hz - playerFeetPos.z);
        const score = dBot + dPlayer * 0.45;
        if (score < bestScore) {
          bestScore = score;
          bestX = hx;
          bestZ = hz;
        }
      }
      enemy.navWaypointX = bestX;
      enemy.navWaypointZ = bestZ;
      enemy.navWaypointTimer = 2.6;
      return;
    }

    const probeY = enemy.pos.y + 34;
    const baseAngle = Math.atan2(dirToZ, dirToX);
    const angles = [0.95, -0.95, 1.5, -1.5, 2.25, -2.25];
    let bestDirX = -dirToZ * enemy.avoidDir;
    let bestDirZ = dirToX * enemy.avoidDir;
    let bestScore = -1;
    const lim = TF2.ARENA_HALF_SIZE - 85;

    for (let i = 0; i < angles.length; i++) {
      const a = baseAngle + angles[i];
      const cx = Math.cos(a);
      const cz = Math.sin(a);
      const clearDist = this.probeClearDistance(px, probeY, pz, cx, cz, 280, colliders);
      const endX = px + cx * clearDist;
      const endZ = pz + cz * clearDist;
      const wallPenalty = Math.abs(endX) > lim || Math.abs(endZ) > lim ? 0.55 : 1.0;
      const alignBonus = 1.0 + (cx * dirToX + cz * dirToZ) * 0.25;
      const score = clearDist * wallPenalty * alignBonus;
      if (score > bestScore) {
        bestScore = score;
        bestDirX = cx;
        bestDirZ = cz;
      }
    }

    const step = Math.max(150, Math.min(260, bestScore));
    enemy.navWaypointX = Math.max(-lim, Math.min(lim, px + bestDirX * step));
    enemy.navWaypointZ = Math.max(-lim, Math.min(lim, pz + bestDirZ * step));
    enemy.navWaypointTimer = 1.75;
  }

  private prepareLivingEnemyMotion(
    enemy: EnemyEntity,
    dt: number,
    playerFeetPos: THREE.Vector3,
    playerEyePos: THREE.Vector3,
    colliders: MapCollider[],
    callbacks: EnemyManagerCallbacks,
    playerAimDir?: THREE.Vector3
  ): void {
    enemy.age += dt;
    enemy.wasGrounded = enemy.grounded;
    if (enemy.meleeCooldown > 0) enemy.meleeCooldown = Math.max(0, enemy.meleeCooldown - dt);
    if (enemy.meleeSwingTimer > 0) enemy.meleeSwingTimer = Math.max(0, enemy.meleeSwingTimer - dt);
    if (enemy.weaponKick > 0) enemy.weaponKick = Math.max(0, enemy.weaponKick - dt * 6.5);
    if (enemy.landBounce > 0) enemy.landBounce = Math.max(0, enemy.landBounce - dt * 5.2);
    if (enemy.reloadTimer > 0) {
      enemy.reloadTimer -= dt;
      if (enemy.reloadTimer <= 0) {
        enemy.reloadTimer = 0;
        enemy.primaryClip = CLASS_PRIMARY_CLIP[enemy.classId];
      }
    }

    if (!enemy.beingHealed && enemy.hp > enemy.maxHp) {
      enemy.hp = Math.max(enemy.maxHp, enemy.hp - 6 * dt);
      this.updateHealthBarVisual(enemy);
    }
    enemy.beingHealed = false;

    if (enemy.hitFlashTimer > 0) {
      enemy.hitFlashTimer -= dt;
      if (enemy.hitFlashTimer <= 0) {
        enemy.hitFlashTimer = 0;
        this.setEnemyHitFlash(enemy, 0);
      } else {
        this.setEnemyHitFlash(enemy, enemy.hitFlashTimer / HIT_FLASH_DURATION);
      }
    }

    const toPlayerX = playerFeetPos.x - enemy.pos.x;
    const toPlayerZ = playerFeetPos.z - enemy.pos.z;
    const horizDist = Math.hypot(toPlayerX, toPlayerZ);
    const invDist = horizDist > 1e-4 ? 1 / horizDist : 0;
    const dirToX = toPlayerX * invDist;
    const dirToZ = toPlayerZ * invDist;

    const rightX = -dirToZ;
    const rightZ = dirToX;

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

    let moveForward = 0;
    let moveStrafe = 0;
    let speedMult = 1.0;

    if (enemy.classId === 'scout') {
      if (horizDist > 360) moveForward = 0.85;
      else if (horizDist < 170) moveForward = -0.55;
      else moveForward = Math.sin(enemy.age * 2.4) * 0.25;
      moveStrafe = enemy.strafeDir * 1.0;
    } else if (enemy.classId === 'soldier') {
      if (horizDist > 580) moveForward = 0.8;
      else if (horizDist < 240) moveForward = -0.45;
      else moveForward = 0.1;
      moveStrafe = enemy.strafeDir * 0.78;
    } else if (enemy.classId === 'pyro') {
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
      if (enemy.stickyJumpState === 'arming') {
        const sDx = enemy.stickyJumpPos.x - enemy.pos.x;
        const sDz = enemy.stickyJumpPos.z - enemy.pos.z;
        const sDist = Math.hypot(sDx, sDz);
        if (sDist > 36) {
          const sx = sDx / sDist;
          const sz = sDz / sDist;
          moveForward = sx * dirToX + sz * dirToZ;
          moveStrafe = sx * rightX + sz * rightZ;
        } else {
          moveForward = 0.85;
          moveStrafe = enemy.strafeDir * 0.25;
        }
        speedMult = 0.88;
      } else if (horizDist > 540) {
        moveForward = 0.75;
        moveStrafe = enemy.strafeDir * 0.82;
      } else if (horizDist < 240) {
        moveForward = -0.5;
        moveStrafe = enemy.strafeDir * 0.82;
      } else {
        moveForward = 0.08;
        moveStrafe = enemy.strafeDir * 0.82;
      }
    } else if (enemy.classId === 'medic') {
      const pocket = this.findMedicHealTarget(enemy);
      if (pocket) {
        enemy.healTargetId = pocket.id;
        const pToPlayerX = playerFeetPos.x - pocket.pos.x;
        const pToPlayerZ = playerFeetPos.z - pocket.pos.z;
        const pDist = Math.max(1, Math.hypot(pToPlayerX, pToPlayerZ));
        const desiredX = pocket.pos.x - (pToPlayerX / pDist) * 145 + rightX * enemy.strafeDir * 70;
        const desiredZ = pocket.pos.z - (pToPlayerZ / pDist) * 145 + rightZ * enemy.strafeDir * 70;
        const dX = desiredX - enemy.pos.x;
        const dZ = desiredZ - enemy.pos.z;
        const dLen = Math.hypot(dX, dZ);
        if (dLen > 32) {
          const nx = dX / dLen;
          const nz = dZ / dLen;
          moveForward = nx * dirToX + nz * dirToZ;
          moveStrafe = nx * rightX + nz * rightZ;
        } else {
          moveStrafe = enemy.strafeDir * 0.65;
        }
      } else {
        enemy.healTargetId = 0;
        if (horizDist > 420) moveForward = 0.55;
        else if (horizDist < 250) moveForward = -0.7;
        moveStrafe = enemy.strafeDir * 0.95;
      }
    } else {
      const isRevved = enemy.heavyPhase === 'spinup' || enemy.heavyPhase === 'firing';
      speedMult = isRevved ? TF2.SPEED_REVVED / TF2.SPEED_WALK : 1.0;
      if (horizDist > 480) moveForward = 0.9;
      else if (horizDist < 220) moveForward = -0.2;
      else moveForward = 0.3;
      moveStrafe = enemy.strafeDir * 0.42;
    }

    let wishX = dirToX * moveForward + rightX * moveStrafe;
    let wishZ = dirToZ * moveForward + rightZ * moveStrafe;

    if (enemy.grounded && enemy.pos.y < 48) {
      const behindNorthBattlement =
        enemy.pos.z < -615 && Math.abs(enemy.pos.x) < 475 && playerFeetPos.z > -540;
      const behindSouthBattlement =
        enemy.pos.z > 615 && Math.abs(enemy.pos.x) < 475 && playerFeetPos.z < 540;
      if ((behindNorthBattlement || behindSouthBattlement) && enemy.navWaypointTimer <= 0) {
        this.pickClearNavWaypoint(enemy, playerFeetPos, dirToX, dirToZ, colliders, false);
      }
    }

    if (enemy.navWaypointTimer > 0) {
      enemy.navWaypointTimer -= dt;
      const wx = enemy.navWaypointX - enemy.pos.x;
      const wz = enemy.navWaypointZ - enemy.pos.z;
      const wDist = Math.hypot(wx, wz);
      if (wDist < 68) {
        enemy.navWaypointTimer = 0;
      } else {
        wishX = wx / wDist;
        wishZ = wz / wDist;
      }
    } else if (enemy.avoidTimer > 0) {
      enemy.avoidTimer -= dt;
      wishX += rightX * enemy.avoidDir * 1.35 + dirToX * 0.35;
      wishZ += rightZ * enemy.avoidDir * 1.35 + dirToZ * 0.35;
    } else if (enemy.noLosTimer > 1.2 && horizDist > 160 && enemy.classId !== 'medic') {
      wishX = dirToX * 0.92 + rightX * enemy.strafeDir * 0.38;
      wishZ = dirToZ * 0.92 + rightZ * enemy.strafeDir * 0.38;
    }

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
    if (enemy.grounded) {
      const blend = 1 - Math.exp(-9.5 * dt);
      enemy.vel.x += (wishX * targetSpeed - enemy.vel.x) * blend;
      enemy.vel.z += (wishZ * targetSpeed - enemy.vel.z) * blend;
      enemy.airTime = 0;
    } else {
      enemy.airTime += dt;
      if (enemy.aerialMode === 'rj_bomb' || enemy.aerialMode === 'sticky_jump') {
        const crossToPlayer = enemy.vel.x * dirToZ - enemy.vel.z * dirToX;
        const steerSign = Math.abs(crossToPlayer) > 35 ? (crossToPlayer > 0 ? 1 : -1) : enemy.airStrafeDir;
        if (steerSign !== enemy.airStrafeDir) {
          enemy.airStrafeDir = steerSign;
          enemy.airWishAngle = Math.atan2(enemy.vel.z, enemy.vel.x) + steerSign * (Math.PI * 0.5);
        }
        this.applySourceAirStrafe(enemy, enemy.airStrafeDir, enemy.spec.moveSpeed, 1.35, dt);
      } else if (enemy.aerialMode === 'scout_air') {
        this.applySourceAirStrafe(enemy, enemy.airStrafeDir, SCOUT_AIRDASH_SPEED, 1.05, dt);
      } else {
        this.applySourceAirStrafe(enemy, enemy.strafeDir, targetSpeed, 0.85, dt);
      }
    }

    if (enemy.classId === 'scout') {
      if (enemy.grounded) {
        enemy.jumpCooldown -= dt;
      }
      if (enemy.grounded && enemy.jumpCooldown <= 0 && horizDist < 760) {
        const hSpd = Math.hypot(enemy.vel.x, enemy.vel.z);
        if (hSpd < SCOUT_AIRDASH_SPEED * 0.85) {
          enemy.vel.x = wishX * SCOUT_AIRDASH_SPEED;
          enemy.vel.z = wishZ * SCOUT_AIRDASH_SPEED;
        }
        enemy.vel.y = BOT_GROUND_JUMP_Z;
        enemy.grounded = false;
        enemy.aerialMode = 'scout_air';
        enemy.airStrafeDir = enemy.strafeDir;
        enemy.airWishAngle = Math.atan2(enemy.vel.z, enemy.vel.x) + enemy.airStrafeDir * (Math.PI * 0.5);
        enemy.airSpeedCap = SCOUT_AIRDASH_SPEED;
        enemy.airTime = 0;
        enemy.doubleJumpPending = true;
        enemy.doubleJumpDelay = 0.28 + Math.random() * 0.22;
        enemy.jumpCooldown = 2.0 + Math.random() * 1.8;
      } else if (!enemy.grounded && enemy.doubleJumpPending) {
        enemy.doubleJumpDelay -= dt;
        const wasRecentlyHit = enemy.age - enemy.recentHitTime < 0.2 && enemy.airTime > 0.08;
        let crosshairThreat = false;
        if (playerAimDir && enemy.airTime > 0.14 && horizDist < 680) {
          const sx = enemy.pos.x - playerEyePos.x;
          const sy = enemy.pos.y + enemy.spec.height * 0.55 - playerEyePos.y;
          const sz = enemy.pos.z - playerEyePos.z;
          const sLen = Math.hypot(sx, sy, sz);
          if (sLen > 1) {
            const aimDot = (sx * playerAimDir.x + sy * playerAimDir.y + sz * playerAimDir.z) / sLen;
            crosshairThreat = aimDot > 0.972;
          }
        }
        if (wasRecentlyHit || crosshairThreat || (enemy.doubleJumpDelay <= 0 && enemy.vel.y < -25)) {
          enemy.doubleJumpPending = false;
          const currentLat = enemy.vel.x * rightX + enemy.vel.z * rightZ;
          const escapeSign =
            Math.abs(currentLat) > 40 ? (currentLat > 0 ? -1 : 1) : -enemy.airStrafeDir;
          enemy.strafeDir = escapeSign;
          enemy.airStrafeDir = escapeSign;
          const fwdBias = horizDist > 360 ? 0.3 : horizDist < 190 ? -0.3 : 0.08;
          let dodgeX = rightX * escapeSign * 0.95 + dirToX * fwdBias;
          let dodgeZ = rightZ * escapeSign * 0.95 + dirToZ * fwdBias;
          const dLen = Math.hypot(dodgeX, dodgeZ);
          if (dLen > 1e-4) {
            dodgeX /= dLen;
            dodgeZ /= dLen;
          }
          enemy.vel.x = dodgeX * SCOUT_AIRDASH_SPEED;
          enemy.vel.z = dodgeZ * SCOUT_AIRDASH_SPEED;
          enemy.vel.y = SCOUT_AIRDASH_Z;
          enemy.airWishAngle = Math.atan2(enemy.vel.z, enemy.vel.x) + enemy.airStrafeDir * (Math.PI * 0.5);
          enemy.airSpeedCap = SCOUT_AIRDASH_SPEED;
        }
      }
    } else if (enemy.classId === 'soldier') {
      enemy.jumpCooldown -= dt;
      if (
        enemy.grounded &&
        enemy.jumpCooldown <= 0 &&
        enemy.attackCooldown <= 0 &&
        enemy.reloadTimer <= 0 &&
        enemy.hp > 75 &&
        enemy.primaryClip >= 2 &&
        horizDist > 250 &&
        horizDist < 960
      ) {
        const wallNormal = _vC;
        const nearWall = this.findNearbyWallNormal(enemy, colliders, wallNormal);
        const canWallSkip = nearWall && wallNormal.x * dirToX + wallNormal.z * dirToZ > -0.25;

        let launchX: number;
        let launchZ: number;
        let horizSpeed: number;
        let vertSpeed: number;
        const blastPos = _vE;

        if (canWallSkip) {
          launchX = wallNormal.x * 0.6 + dirToX * 0.55 + rightX * enemy.strafeDir * 0.35;
          launchZ = wallNormal.z * 0.6 + dirToZ * 0.55 + rightZ * enemy.strafeDir * 0.35;
          horizSpeed = 720 + Math.random() * 150;
          vertSpeed = 355 + Math.random() * 85;
          blastPos.set(
            enemy.pos.x - wallNormal.x * 26,
            enemy.pos.y + 26,
            enemy.pos.z - wallNormal.z * 26
          );
        } else {
          launchX = dirToX * 0.8 + rightX * enemy.strafeDir * 0.58;
          launchZ = dirToZ * 0.8 + rightZ * enemy.strafeDir * 0.58;
          horizSpeed = 590 + Math.random() * 160;
          vertSpeed = 485 + Math.random() * 110;
          blastPos.set(
            enemy.pos.x - launchX * 22,
            enemy.pos.y + 4,
            enemy.pos.z - launchZ * 22
          );
        }

        const lLen = Math.hypot(launchX, launchZ);
        if (lLen > 1e-4) {
          launchX /= lLen;
          launchZ /= lLen;
        }

        this.setEnemyWeaponSlot(enemy, 'primary');
        enemy.primaryClip = Math.max(0, enemy.primaryClip - 1);
        enemy.weaponKick = 1.0;
        this.applySelfBlastDamage(enemy, 34);

        enemy.vel.x = launchX * horizSpeed;
        enemy.vel.z = launchZ * horizSpeed;
        enemy.vel.y = vertSpeed;
        enemy.grounded = false;
        enemy.crouchTucked = true;
        enemy.aerialMode = 'rj_bomb';
        enemy.airStrafeDir = enemy.strafeDir;
        enemy.airWishAngle = Math.atan2(enemy.vel.z, enemy.vel.x) + enemy.airStrafeDir * (Math.PI * 0.5);
        enemy.airSpeedCap = horizSpeed + 40;
        enemy.airTime = 0;
        enemy.bombShotsLeft = Math.min(2, enemy.primaryClip);
        enemy.bombShotCooldown = SOLDIER_ROCKET_INTERVAL_SEC;
        enemy.attackCooldown = SOLDIER_ROCKET_INTERVAL_SEC;
        enemy.jumpCooldown = 5.2 + Math.random() * 3.2;

        const distToPlayer = blastPos.distanceTo(playerEyePos);
        callbacks.onExplosion(blastPos, 121, distToPlayer);
        callbacks.onEnemyFire?.('soldier', distToPlayer, 'primary');
      }
    } else if (enemy.classId === 'demoman') {
      enemy.jumpCooldown -= dt;
      if (enemy.stickyJumpState === 'arming') {
        enemy.stickyJumpTimer -= dt;
        const distToSticky = Math.hypot(
          enemy.pos.x - enemy.stickyJumpPos.x,
          enemy.pos.z - enemy.stickyJumpPos.z
        );
        if (enemy.stickyJumpMesh) {
          const armFrac = 1 - Math.max(0, enemy.stickyJumpTimer / STICKY_JUMP_ARM_SEC);
          const flashFreq = armFrac > 0.78 ? 42 : 16;
          enemy.stickyJumpMesh.scale.setScalar(1.0 + Math.sin(enemy.age * flashFreq) * 0.22);
        }
        if (distToSticky > 240 || enemy.hp <= 55) {
          this.clearStickyJumpVisual(enemy);
          enemy.jumpCooldown = 2.4;
        } else if (enemy.stickyJumpTimer <= 0) {
          const blastPos = _vE.copy(enemy.stickyJumpPos);
          this.clearStickyJumpVisual(enemy);

          let launchX = dirToX * 0.84 + rightX * enemy.strafeDir * 0.52;
          let launchZ = dirToZ * 0.84 + rightZ * enemy.strafeDir * 0.52;
          const lLen = Math.hypot(launchX, launchZ);
          if (lLen > 1e-4) {
            launchX /= lLen;
            launchZ /= lLen;
          }
          const horizSpeed = 740 + Math.random() * 170;
          const vertSpeed = 445 + Math.random() * 105;

          this.applySelfBlastDamage(enemy, 52);
          enemy.vel.x = launchX * horizSpeed;
          enemy.vel.z = launchZ * horizSpeed;
          enemy.vel.y = vertSpeed;
          enemy.grounded = false;
          enemy.crouchTucked = true;
          enemy.aerialMode = 'sticky_jump';
          enemy.airStrafeDir = enemy.strafeDir;
          enemy.airWishAngle = Math.atan2(enemy.vel.z, enemy.vel.x) + enemy.airStrafeDir * (Math.PI * 0.5);
          enemy.airSpeedCap = horizSpeed + 40;
          enemy.airTime = 0;
          enemy.bombShotsLeft = 1;
          enemy.bombShotCooldown = 0.36;
          enemy.attackCooldown = 0.42;
          enemy.jumpCooldown = 6.4 + Math.random() * 3.4;

          const distToPlayer = blastPos.distanceTo(playerEyePos);
          callbacks.onExplosion(blastPos, 146, distToPlayer);
        }
      } else if (
        enemy.grounded &&
        enemy.jumpCooldown <= 0 &&
        enemy.hp > 95 &&
        horizDist > 320 &&
        horizDist < 980
      ) {
        this.setEnemyWeaponSlot(enemy, 'secondary');
        enemy.weaponKick = 0.75;
        enemy.stickyJumpPos.set(
          enemy.pos.x + dirToX * 110,
          enemy.pos.y + 4.5,
          enemy.pos.z + dirToZ * 110
        );
        const stickyMesh = new THREE.Mesh(STICKY_GEO, STICKY_MAT);
        stickyMesh.position.copy(enemy.stickyJumpPos);
        this.projectileRoot.add(stickyMesh);
        enemy.stickyJumpMesh = stickyMesh;
        enemy.stickyJumpState = 'arming';
        enemy.stickyJumpTimer = STICKY_JUMP_ARM_SEC;
        enemy.attackCooldown = STICKY_JUMP_ARM_SEC + 0.25;
        callbacks.onEnemyFire?.('demoman', enemy.pos.distanceTo(playerEyePos), 'secondary');
      }
    }

    this.targetSpeedScratch.push(targetSpeed);
    this.horizDistScratch.push(horizDist);
    this.toPlayerXScratch.push(toPlayerX);
    this.toPlayerZScratch.push(toPlayerZ);
  }

  private finishLivingEnemyUpdate(
    enemy: EnemyEntity,
    dt: number,
    hitWall: boolean,
    targetSpeed: number,
    horizDist: number,
    toPlayerX: number,
    toPlayerZ: number,
    playerFeetPos: THREE.Vector3,
    playerEyePos: THREE.Vector3,
    colliders: MapCollider[],
    callbacks: EnemyManagerCallbacks
  ): void {
    if (enemy.grounded && !enemy.wasGrounded) {
      enemy.aerialMode = 'none';
      enemy.crouchTucked = false;
      enemy.bombShotsLeft = 0;
      enemy.bombShotCooldown = 0;
      enemy.landBounce = 1.0;
      enemy.rig.skelAnim?.triggerLanding(Math.min(1.2, Math.max(0.25, Math.abs(enemy.vel.y) / 380)));
    }

    const hasLos = this.hasLineOfSight(
      _vA.set(enemy.pos.x, enemy.pos.y + enemy.spec.height * 0.65, enemy.pos.z),
      _vB.set(playerFeetPos.x, playerFeetPos.y + 44, playerFeetPos.z),
      colliders
    );
    if (hasLos) {
      enemy.noLosTimer = 0;
    } else {
      enemy.noLosTimer += dt;
    }

    if (hitWall) {
      if (enemy.navWaypointTimer <= 0) {
        const invD = horizDist > 1e-4 ? 1 / horizDist : 0;
        this.pickClearNavWaypoint(enemy, playerFeetPos, toPlayerX * invD, toPlayerZ * invD, colliders, false);
      }
      if (enemy.avoidTimer <= 0) {
        enemy.avoidDir = -enemy.strafeDir;
        enemy.avoidTimer = 0.65;
        enemy.strafeDir *= -1;
        enemy.airStrafeDir *= -1;
      }
    }

    enemy.stuckTimer += dt;
    if (enemy.stuckTimer >= 0.45) {
      const movedDist = Math.hypot(
        enemy.pos.x - enemy.lastCheckPos.x,
        enemy.pos.z - enemy.lastCheckPos.z
      );
      enemy.lastCheckPos.copy(enemy.pos);
      enemy.stuckTimer = 0;

      if (movedDist < targetSpeed * 0.2 && horizDist > 140) {
        enemy.stuckStreak++;
        const invD = horizDist > 1e-4 ? 1 / horizDist : 0;
        this.pickClearNavWaypoint(
          enemy,
          playerFeetPos,
          toPlayerX * invD,
          toPlayerZ * invD,
          colliders,
          enemy.stuckStreak >= 3
        );
        if (enemy.stuckStreak >= 2) {
          enemy.avoidDir *= -1;
          enemy.strafeDir *= -1;
        }
        const lowClear = this.probeClearDistance(
          enemy.pos.x,
          enemy.pos.y + 52,
          enemy.pos.z,
          toPlayerX * invD,
          toPlayerZ * invD,
          64,
          colliders
        );
        if (enemy.grounded && lowClear >= 58 && enemy.stuckStreak === 1) {
          enemy.vel.y = 265;
          enemy.grounded = false;
        }
      } else {
        enemy.stuckStreak = 0;
      }
    }

    const desiredYaw = Math.atan2(toPlayerX, toPlayerZ);
    let yawDiff = desiredYaw - enemy.yaw;
    while (yawDiff > Math.PI) yawDiff -= Math.PI * 2;
    while (yawDiff < -Math.PI) yawDiff += Math.PI * 2;
    enemy.yaw += yawDiff * (1 - Math.exp(-10 * dt));

    enemy.rig.group.position.copy(enemy.pos);
    enemy.rig.group.rotation.set(0, enemy.yaw, 0);

    if (enemy.rig.healthBarGroup.visible) {
      enemy.rig.healthBarGroup.lookAt(playerEyePos);
    }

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

  private setEnemyWeaponSlot(enemy: EnemyEntity, slot: EnemyWeaponSlot): void {
    if (enemy.activeSlot === slot) return;
    enemy.activeSlot = slot;
    enemy.rig.setWeaponSlot(slot);
  }

  private findMedicHealTarget(medic: EnemyEntity): EnemyEntity | null {
    let best: EnemyEntity | null = null;
    let bestScore = -1;
    for (let i = 0; i < this.enemies.length; i++) {
      const e = this.enemies[i];
      if (e === medic || e.state !== 'alive' || e.classId === 'medic') continue;
      const dist = medic.pos.distanceTo(e.pos);
      if (dist > 560) continue;
      const missingRatio = Math.max(0, 1 - e.hp / e.maxHp);
      const overhealRoom = e.hp < e.maxHp * 1.48 ? 0.6 : 0;
      const score =
        MEDIC_HEAL_PRIORITY[e.classId] +
        missingRatio * 6.0 +
        overhealRoom +
        (e.id === medic.healTargetId ? 1.4 : 0) -
        dist / 520;
      if (score > bestScore) {
        bestScore = score;
        best = e;
      }
    }
    return best;
  }

  private animateEnemyRig(enemy: EnemyEntity, dt: number, playerEyePos: THREE.Vector3): void {
    const horizSpeed = Math.hypot(enemy.vel.x, enemy.vel.z);
    if (enemy.rig.skelAnim) {
      let yawGap = enemy.yaw - enemy.feetYaw;
      while (yawGap > Math.PI) yawGap -= Math.PI * 2;
      while (yawGap < -Math.PI) yawGap += Math.PI * 2;
      if (horizSpeed > 20 || !enemy.grounded) {
        enemy.feetYaw += yawGap * (1 - Math.exp(-12 * dt));
      } else if (Math.abs(yawGap) > 0.84) {
        enemy.feetYaw += yawGap * (1 - Math.exp(-8.5 * dt));
      }
      let aimYawDelta = enemy.yaw - enemy.feetYaw;
      while (aimYawDelta > Math.PI) aimYawDelta -= Math.PI * 2;
      while (aimYawDelta < -Math.PI) aimYawDelta += Math.PI * 2;

      const state: EnemySkelAnimState =
        !enemy.grounded && enemy.crouchTucked
          ? 'jump_tuck'
          : enemy.grounded && horizSpeed > 18
            ? 'run'
            : 'idle';
      const runTimeScale = Math.max(0.75, Math.min(1.6, horizSpeed / Math.max(120, enemy.spec.moveSpeed)));
      const chestY = enemy.pos.y + enemy.spec.height * 0.68;
      const toPlayerX = playerEyePos.x - enemy.pos.x;
      const toPlayerZ = playerEyePos.z - enemy.pos.z;
      const horizDist = Math.max(24, Math.hypot(toPlayerX, toPlayerZ));
      const aimPitch = Math.atan2(playerEyePos.y - chestY, horizDist);
      const maxSpeed = Math.max(120, enemy.spec.moveSpeed);
      const cosY = Math.cos(enemy.feetYaw);
      const sinY = Math.sin(enemy.feetYaw);
      const localMoveX = (enemy.vel.x * cosY - enemy.vel.z * sinY) / maxSpeed;
      const localMoveZ = (enemy.vel.x * sinY + enemy.vel.z * cosY) / maxSpeed;
      enemy.rig.skelAnim.update({
        state,
        dt,
        runTimeScale,
        fireKick: enemy.weaponKick,
        aimPitch,
        localMoveX,
        localMoveZ,
        aimYawDelta,
        horizSpeed,
      });
      if (enemy.rig.animParts.muzzleGlow) {
        const glowMat = enemy.rig.animParts.muzzleGlow.material as THREE.MeshBasicMaterial;
        enemy.rig.animParts.muzzleGlow.visible = enemy.weaponKick > 0.55;
        glowMat.opacity = enemy.weaponKick > 0.55 ? ((enemy.weaponKick - 0.55) / 0.45) * 0.92 : 0;
      }
      return;
    }

    const { leftLeg, rightLeg, leftArm, rightArm, torso, weaponPivot } = enemy.rig.animParts;
    const restY = this.rigTorsoRestY.get(enemy.rig) ?? 30;

    const fwdX = Math.sin(enemy.yaw);
    const fwdZ = Math.cos(enemy.yaw);
    const fwdSpeed = enemy.vel.x * fwdX + enemy.vel.z * fwdZ;
    const strafeSpeed = enemy.vel.x * fwdZ - enemy.vel.z * fwdX;
    const speedNorm = Math.min(1, horizSpeed / Math.max(120, enemy.spec.moveSpeed));

    const baseLean =
      enemy.classId === 'scout'
        ? 0.22
        : enemy.classId === 'pyro'
          ? 0.17
          : enemy.classId === 'medic'
            ? 0.14
            : enemy.classId === 'heavy'
              ? 0.07
              : 0.12;
    const targetLean = enemy.grounded
      ? baseLean * (fwdSpeed / Math.max(120, enemy.spec.moveSpeed))
      : -0.08;
    const targetBank = Math.max(-0.14, Math.min(0.14, (-strafeSpeed / Math.max(160, enemy.spec.moveSpeed)) * 0.12));

    if (enemy.grounded && horizSpeed > 18) {
      const strideRate =
        enemy.classId === 'scout'
          ? 0.044
          : enemy.classId === 'heavy'
            ? 0.036
            : 0.041;
      enemy.walkPhase += strideRate * horizSpeed * dt;
      const phaseSin = Math.sin(enemy.walkPhase);
      const strideAmp =
        (enemy.classId === 'scout' ? 0.78 : enemy.classId === 'heavy' ? 0.52 : 0.66) *
        Math.min(1, horizSpeed / Math.max(140, enemy.spec.moveSpeed * 0.85));
      leftLeg.rotation.x = phaseSin * strideAmp;
      rightLeg.rotation.x = -phaseSin * strideAmp;
      leftArm.rotation.x = -phaseSin * strideAmp * 0.42;
      rightArm.rotation.x = phaseSin * strideAmp * 0.3;

      const bobAmp = enemy.classId === 'scout' ? 2.5 : enemy.classId === 'heavy' ? 1.5 : 2.0;
      const leanBlend = 1 - Math.exp(-10 * dt);
      torso.position.y = restY + Math.abs(phaseSin) * bobAmp * speedNorm - enemy.landBounce * 2.2;
      torso.rotation.x += (targetLean - torso.rotation.x) * leanBlend;
      torso.rotation.y = -phaseSin * (enemy.classId === 'heavy' ? 0.14 : 0.1) * speedNorm;
      const weightRoll = enemy.classId === 'heavy' ? phaseSin * 0.065 * speedNorm : 0;
      torso.rotation.z += (targetBank + weightRoll - torso.rotation.z) * leanBlend;
    } else if (!enemy.grounded) {
      const airBlend = 1 - Math.exp(-10 * dt);
      const airDamp = Math.exp(-8 * dt);
      if (enemy.crouchTucked) {
        leftLeg.rotation.x = -0.94;
        rightLeg.rotation.x = -0.84;
        leftArm.rotation.x = -0.32;
        rightArm.rotation.x = -0.36;
        torso.position.y = restY - 4.2;
        const airBank = enemy.airStrafeDir * 0.22;
        torso.rotation.x += (0.24 - torso.rotation.x) * airBlend;
        torso.rotation.y *= airDamp;
        torso.rotation.z += (airBank - torso.rotation.z) * airBlend;
      } else if (enemy.classId === 'scout') {
        const kickSign = enemy.doubleJumpPending ? 1 : -1;
        leftLeg.rotation.x = 0.74 * kickSign;
        rightLeg.rotation.x = -0.52 * kickSign;
        leftArm.rotation.x = -0.38;
        rightArm.rotation.x = -0.28;
        torso.position.y = restY + 1.4;
        const scoutBank = enemy.airStrafeDir * 0.18;
        torso.rotation.x += (0.14 - torso.rotation.x) * airBlend;
        torso.rotation.y *= airDamp;
        torso.rotation.z += (scoutBank - torso.rotation.z) * airBlend;
      } else {
        const softBlend = 1 - airDamp;
        leftLeg.rotation.x = 0.42;
        rightLeg.rotation.x = -0.32;
        leftArm.rotation.x = -0.25;
        rightArm.rotation.x = -0.25;
        torso.position.y = restY + 1.2;
        torso.rotation.x += (targetLean - torso.rotation.x) * softBlend;
        torso.rotation.y *= airDamp;
        torso.rotation.z += (targetBank - torso.rotation.z) * softBlend;
      }
    } else {
      const retain = Math.exp(-10 * dt);
      leftLeg.rotation.x *= retain;
      rightLeg.rotation.x *= retain;
      leftArm.rotation.x *= retain;
      rightArm.rotation.x *= retain;
      torso.position.y = restY + Math.sin(enemy.age * 2.6 + enemy.id) * 0.45 - enemy.landBounce * 2.4;
      torso.rotation.x *= retain;
      torso.rotation.y *= retain;
      torso.rotation.z *= retain;
    }

    if (enemy.meleeSwingTimer > 0) {
      const swingT = 1 - enemy.meleeSwingTimer / 0.34;
      const swingArc = Math.sin(swingT * Math.PI);
      rightArm.rotation.x -= swingArc * 1.15;
      if (enemy.classId === 'heavy') {
        leftArm.rotation.x -= swingArc * 0.95;
      }
      weaponPivot.rotation.x = -swingArc * 1.1;
      weaponPivot.rotation.z = swingArc * 0.45;
    } else {
      const bombPitch = enemy.crouchTucked ? 0.26 : 0;
      weaponPivot.rotation.x = bombPitch - enemy.weaponKick * 0.24;
      if (enemy.classId === 'heavy' && enemy.activeSlot === 'primary' && enemy.heavyPhase !== 'idle') {
        const vib = enemy.heavyPhase === 'firing' ? 0.8 : 0.35;
        weaponPivot.rotation.z = Math.sin(enemy.age * 45) * 0.06 * vib;
      } else {
        weaponPivot.rotation.z = 0;
      }
    }
  }

  private tryRareMeleeAttack(
    enemy: EnemyEntity,
    horizDist: number,
    playerEyePos: THREE.Vector3,
    callbacks: EnemyManagerCallbacks
  ): boolean {
    if (horizDist > 84 || enemy.meleeCooldown > 0) return false;
    enemy.meleeCooldown = 2.6 + Math.random() * 2.4;
    if (Math.random() > 0.07) return false;

    this.setEnemyWeaponSlot(enemy, 'melee');
    enemy.meleeSwingTimer = 0.34;
    enemy.meleeCooldown = 6.5 + Math.random() * 4.5;
    enemy.attackCooldown = 0.72;
    const dmg = enemy.classId === 'scout' ? 35 : 65;
    callbacks.onEnemyFire?.(enemy.classId, enemy.pos.distanceTo(playerEyePos), 'melee');
    callbacks.onPlayerDamage({
      amount: dmg,
      sourcePos: enemy.pos,
      attackerName: enemy.spec.displayName,
    });
    return true;
  }

  private fireStockShotgun(
    enemy: EnemyEntity,
    muzzlePos: THREE.Vector3,
    targetPos: THREE.Vector3,
    horizDist: number,
    playerEyePos: THREE.Vector3,
    callbacks: EnemyManagerCallbacks
  ): void {
    this.setEnemyWeaponSlot(enemy, 'secondary');
    enemy.weaponKick = 1.0;
    const baseDmg = horizDist < 260 ? 8 : horizDist < 520 ? 5 : 3;
    for (let p = 0; p < 2; p++) {
      _rayDir.subVectors(targetPos, muzzlePos).normalize();
      _rayDir.x += (Math.random() - 0.5) * 0.085;
      _rayDir.y += (Math.random() - 0.5) * 0.06;
      _rayDir.z += (Math.random() - 0.5) * 0.085;
      _rayDir.normalize();
      this.spawnProjectile(
        'pellet',
        muzzlePos,
        _vD.copy(_rayDir).multiplyScalar(1950),
        0,
        0,
        baseDmg,
        0,
        0,
        enemy.spec.displayName
      );
    }
    callbacks.onEnemyFire?.(enemy.classId, muzzlePos.distanceTo(playerEyePos), 'secondary');
  }

  private updateMedicCombat(
    enemy: EnemyEntity,
    dt: number,
    muzzlePos: THREE.Vector3,
    targetPos: THREE.Vector3,
    horizDist: number,
    colliders: MapCollider[],
    callbacks: EnemyManagerCallbacks,
    playerEyePos: THREE.Vector3
  ): void {
    const beam = enemy.healBeamMesh;
    const glowMat = enemy.rig.animParts.muzzleGlow
      ? (enemy.rig.animParts.muzzleGlow.material as THREE.MeshBasicMaterial)
      : null;

    if (this.tryRareMeleeAttack(enemy, horizDist, playerEyePos, callbacks)) {
      if (beam) beam.visible = false;
      if (glowMat) glowMat.opacity = 0;
      return;
    }

    const pocket = this.enemies.find((e) => e.id === enemy.healTargetId && e.state === 'alive');
    if (pocket && enemy.pos.distanceTo(pocket.pos) <= 490 && horizDist > 130) {
      this.setEnemyWeaponSlot(enemy, 'secondary');
      const maxOverheal = Math.round(pocket.maxHp * 1.5);
      pocket.beingHealed = true;
      if (pocket.hp < maxOverheal) {
        pocket.hp = Math.min(maxOverheal, pocket.hp + 24 * dt);
        this.updateHealthBarVisual(pocket);
      }
      if (glowMat) {
        glowMat.opacity = 0.65 + Math.sin(enemy.age * 16) * 0.2;
      }
      if (beam) {
        const startX = enemy.pos.x + Math.sin(enemy.yaw) * 20;
        const startY = enemy.pos.y + enemy.spec.height * 0.56;
        const startZ = enemy.pos.z + Math.cos(enemy.yaw) * 20;
        const endX = pocket.pos.x;
        const endY = pocket.pos.y + pocket.spec.height * 0.58;
        const endZ = pocket.pos.z;
        const dx = endX - startX;
        const dy = endY - startY;
        const dz = endZ - startZ;
        const len = Math.max(1, Math.sqrt(dx * dx + dy * dy + dz * dz));
        beam.position.set((startX + endX) * 0.5, (startY + endY) * 0.5, (startZ + endZ) * 0.5);
        beam.scale.set(1 + Math.sin(enemy.age * 18) * 0.14, 1 + Math.sin(enemy.age * 18) * 0.14, len);
        beam.lookAt(endX, endY, endZ);
        beam.visible = true;
      }
      return;
    }

    if (beam) beam.visible = false;
    if (glowMat) glowMat.opacity = 0;
    this.setEnemyWeaponSlot(enemy, 'primary');

    enemy.attackCooldown -= dt;
    if (enemy.attackCooldown > 0 || horizDist > 760) return;
    if (!this.hasLineOfSight(muzzlePos, targetPos, colliders)) {
      enemy.attackCooldown = 0.25;
      return;
    }

    const syringeSpeed = 990;
    const syringeGrav = 260;
    const flight = Math.min(0.9, horizDist / syringeSpeed);
    const aimY = targetPos.y + 0.5 * syringeGrav * flight * flight;
    _rayDir.set(targetPos.x - muzzlePos.x, aimY - muzzlePos.y, targetPos.z - muzzlePos.z).normalize();
    _rayDir.x += (Math.random() - 0.5) * 0.055;
    _rayDir.y += (Math.random() - 0.5) * 0.035;
    _rayDir.z += (Math.random() - 0.5) * 0.055;
    _rayDir.normalize();

    enemy.weaponKick = 0.55;
    this.spawnProjectile(
      'syringe',
      muzzlePos,
      _vD.copy(_rayDir).multiplyScalar(syringeSpeed),
      syringeGrav,
      0,
      9,
      0,
      0,
      enemy.spec.displayName
    );
    callbacks.onEnemyFire?.(enemy.classId, muzzlePos.distanceTo(playerEyePos), 'primary');
    enemy.attackCooldown = 0.18;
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

    if (enemy.classId === 'medic') {
      this.updateMedicCombat(enemy, dt, muzzlePos, targetPos, horizDist, colliders, callbacks, playerEyePos);
      return;
    }

    if (enemy.classId === 'heavy') {
      this.updateHeavyCombat(enemy, dt, muzzlePos, targetPos, horizDist, colliders, callbacks, playerEyePos);
      return;
    }

    if (enemy.classId === 'soldier' && enemy.rig.animParts.muzzleGlow) {
      const glowMat = enemy.rig.animParts.muzzleGlow.material as THREE.MeshBasicMaterial;
      if (enemy.activeSlot === 'primary' && enemy.attackCooldown < 0.35 && enemy.attackCooldown > 0) {
        glowMat.opacity = (1 - enemy.attackCooldown / 0.35) * 0.85;
      } else {
        glowMat.opacity = 0;
      }
    }

    if (
      !enemy.grounded &&
      enemy.aerialMode === 'rj_bomb' &&
      enemy.classId === 'soldier' &&
      enemy.bombShotsLeft > 0 &&
      enemy.primaryClip > 0
    ) {
      enemy.bombShotCooldown -= dt;
      if (enemy.bombShotCooldown <= 0 && this.hasLineOfSight(muzzlePos, targetPos, colliders)) {
        this.setEnemyWeaponSlot(enemy, 'primary');
        enemy.weaponKick = 1.0;
        enemy.primaryClip--;
        enemy.bombShotsLeft--;
        const aimPos = _vC.set(playerFeetPos.x, playerFeetPos.y + 18, playerFeetPos.z);
        _rayDir.subVectors(aimPos, muzzlePos).normalize();
        _rayDir.x += (Math.random() - 0.5) * 0.022;
        _rayDir.y += (Math.random() - 0.5) * 0.018;
        _rayDir.z += (Math.random() - 0.5) * 0.022;
        _rayDir.normalize();
        this.spawnProjectile(
          'rocket',
          muzzlePos,
          _vD.copy(_rayDir).multiplyScalar(1100),
          0,
          146,
          44,
          38,
          0,
          enemy.spec.displayName
        );
        callbacks.onEnemyFire?.(enemy.classId, muzzlePos.distanceTo(playerEyePos), 'primary');
        enemy.bombShotCooldown = ROCKET_BOMB_INTERVAL_SEC;
        enemy.attackCooldown = SOLDIER_ROCKET_INTERVAL_SEC;
        if (enemy.primaryClip <= 0) {
          enemy.reloadTimer = 2.6;
        }
      }
      return;
    }

    if (
      !enemy.grounded &&
      enemy.aerialMode === 'sticky_jump' &&
      enemy.classId === 'demoman' &&
      enemy.bombShotsLeft > 0 &&
      enemy.primaryClip > 0
    ) {
      enemy.bombShotCooldown -= dt;
      if (enemy.bombShotCooldown <= 0 && this.hasLineOfSight(muzzlePos, targetPos, colliders)) {
        this.setEnemyWeaponSlot(enemy, 'primary');
        enemy.weaponKick = 0.95;
        enemy.primaryClip--;
        enemy.bombShotsLeft--;
        const pipeSpeed = 1100;
        const pipeGravity = TF2.GRAVITY * 0.82;
        const flightTime = Math.max(0.14, Math.min(0.95, horizDist / pipeSpeed));
        const vel = _vD.set(
          (targetPos.x - muzzlePos.x) / flightTime,
          (targetPos.y - muzzlePos.y + 0.5 * pipeGravity * flightTime * flightTime) / flightTime,
          (targetPos.z - muzzlePos.z) / flightTime
        );
        if (vel.length() > pipeSpeed) vel.setLength(pipeSpeed);
        this.spawnProjectile(
          'pipe',
          muzzlePos,
          vel,
          pipeGravity,
          135,
          40,
          34,
          1,
          enemy.spec.displayName
        );
        callbacks.onEnemyFire?.(enemy.classId, muzzlePos.distanceTo(playerEyePos), 'primary');
        enemy.bombShotCooldown = 0.7;
        enemy.attackCooldown = 0.9;
        if (enemy.primaryClip <= 0) {
          enemy.reloadTimer = 2.4;
        }
      }
      return;
    }

    enemy.attackCooldown -= dt;
    if (enemy.attackCooldown > 0) return;

    if (this.tryRareMeleeAttack(enemy, horizDist, playerEyePos, callbacks)) {
      return;
    }

    if (!this.hasLineOfSight(muzzlePos, targetPos, colliders)) {
      enemy.attackCooldown = 0.25;
      return;
    }

    if (enemy.classId === 'scout') {
      const usePistol = horizDist > 420 || enemy.primaryClip <= 0;
      if (usePistol) {
        if (horizDist > 920) {
          enemy.attackCooldown = 0.25;
          return;
        }
        this.setEnemyWeaponSlot(enemy, 'secondary');
        enemy.weaponKick = 0.65;
        _rayDir.subVectors(targetPos, muzzlePos).normalize();
        _rayDir.x += (Math.random() - 0.5) * 0.045;
        _rayDir.y += (Math.random() - 0.5) * 0.035;
        _rayDir.z += (Math.random() - 0.5) * 0.045;
        _rayDir.normalize();
        const pistolDmg = horizDist < 360 ? 12 : 8;
        this.spawnProjectile(
          'pistol',
          muzzlePos,
          _vD.copy(_rayDir).multiplyScalar(2250),
          0,
          0,
          pistolDmg,
          0,
          0,
          enemy.spec.displayName
        );
        callbacks.onEnemyFire?.(enemy.classId, muzzlePos.distanceTo(playerEyePos), 'secondary');
        enemy.attackCooldown = 0.24 + Math.random() * 0.08;
        if (enemy.reloadTimer <= 0 && enemy.primaryClip <= 0) {
          enemy.reloadTimer = 1.8;
        }
      } else {
        this.setEnemyWeaponSlot(enemy, 'primary');
        enemy.weaponKick = 1.0;
        enemy.primaryClip--;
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
        callbacks.onEnemyFire?.(enemy.classId, muzzlePos.distanceTo(playerEyePos), 'primary');
        enemy.attackCooldown = 0.92 + Math.random() * 0.3;
        if (enemy.primaryClip <= 0) {
          enemy.reloadTimer = 2.0;
        }
      }
    } else if (enemy.classId === 'soldier') {
      const useShotgun =
        enemy.primaryClip <= 0 ||
        enemy.reloadTimer > 0 ||
        (horizDist < 210 && Math.random() < 0.65);
      if (useShotgun) {
        if (horizDist > 780) {
          enemy.attackCooldown = 0.25;
          return;
        }
        this.fireStockShotgun(enemy, muzzlePos, targetPos, horizDist, playerEyePos, callbacks);
        enemy.attackCooldown = 0.82 + Math.random() * 0.22;
        if (enemy.reloadTimer <= 0 && enemy.primaryClip <= 0) {
          enemy.reloadTimer = 2.4;
        }
      } else {
        if (horizDist > 1150) {
          enemy.attackCooldown = 0.3;
          return;
        }
        this.setEnemyWeaponSlot(enemy, 'primary');
        enemy.weaponKick = 1.0;
        enemy.primaryClip--;
        const aimPos = _vC.set(playerFeetPos.x, playerFeetPos.y + 26, playerFeetPos.z);
        _rayDir.subVectors(aimPos, muzzlePos).normalize();
        _rayDir.x += (Math.random() - 0.5) * 0.025;
        _rayDir.y += (Math.random() - 0.5) * 0.02;
        _rayDir.z += (Math.random() - 0.5) * 0.025;
        _rayDir.normalize();

        this.spawnProjectile(
          'rocket',
          muzzlePos,
          _vD.copy(_rayDir).multiplyScalar(1100),
          0,
          146,
          40,
          36,
          0,
          enemy.spec.displayName
        );
        callbacks.onEnemyFire?.(enemy.classId, muzzlePos.distanceTo(playerEyePos), 'primary');
        enemy.attackCooldown = 1.55 + Math.random() * 0.4;
        if (enemy.primaryClip <= 0) {
          enemy.reloadTimer = 2.6;
        }
      }
    } else if (enemy.classId === 'pyro') {
      if (horizDist <= 270) {
        this.setEnemyWeaponSlot(enemy, 'primary');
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
        callbacks.onEnemyFire?.(enemy.classId, muzzlePos.distanceTo(playerEyePos), 'primary');
        enemy.attackCooldown = 0.22;
      } else if (horizDist <= 880) {
        this.fireStockShotgun(enemy, muzzlePos, targetPos, horizDist, playerEyePos, callbacks);
        enemy.attackCooldown = 0.88 + Math.random() * 0.25;
      } else {
        enemy.attackCooldown = 0.3;
      }
    } else if (enemy.classId === 'demoman') {
      if (horizDist > 980) {
        enemy.attackCooldown = 0.3;
        return;
      }
      const useSticky = enemy.primaryClip <= 0 || (horizDist > 340 && Math.random() < 0.35);
      if (useSticky) {
        this.setEnemyWeaponSlot(enemy, 'secondary');
        enemy.weaponKick = 0.85;
        const stickySpeed = 920;
        const stickyGravity = TF2.GRAVITY * 0.78;
        const flightTime = Math.min(1.25, horizDist / stickySpeed);
        const aimY = playerFeetPos.y + 12;
        const vx = (playerFeetPos.x - muzzlePos.x) / Math.max(0.18, flightTime);
        const vz = (playerFeetPos.z - muzzlePos.z) / Math.max(0.18, flightTime);
        const vy =
          (aimY - muzzlePos.y + 0.5 * stickyGravity * flightTime * flightTime) /
          Math.max(0.18, flightTime);
        const vel = _vD.set(vx, vy, vz);
        if (vel.length() > stickySpeed) vel.setLength(stickySpeed);
        vel.x += (Math.random() - 0.5) * 55;
        vel.z += (Math.random() - 0.5) * 55;

        this.spawnProjectile(
          'sticky',
          muzzlePos,
          vel,
          stickyGravity,
          145,
          36,
          36,
          0,
          enemy.spec.displayName
        );
        callbacks.onEnemyFire?.(enemy.classId, muzzlePos.distanceTo(playerEyePos), 'secondary');
        enemy.attackCooldown = 1.2 + Math.random() * 0.35;
        if (enemy.reloadTimer <= 0 && enemy.primaryClip <= 0) {
          enemy.reloadTimer = 2.4;
        }
      } else {
        this.setEnemyWeaponSlot(enemy, 'primary');
        enemy.weaponKick = 0.95;
        enemy.primaryClip--;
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
        callbacks.onEnemyFire?.(enemy.classId, muzzlePos.distanceTo(playerEyePos), 'primary');
        enemy.attackCooldown = 1.45 + Math.random() * 0.45;
        if (enemy.primaryClip <= 0) {
          enemy.reloadTimer = 2.4;
        }
      }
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

    if (enemy.heavyPhase === 'idle' && this.tryRareMeleeAttack(enemy, horizDist, playerEyePos, callbacks)) {
      if (glowMat) glowMat.opacity = 0;
      return;
    }

    enemy.heavyPhaseTimer -= dt;

    if (enemy.heavyPhase === 'idle') {
      this.setEnemyWeaponSlot(enemy, 'primary');
      if (glowMat) glowMat.opacity = 0;
      if (enemy.heavyPhaseTimer <= 0 && horizDist < 1050) {
        if (this.hasLineOfSight(muzzlePos, targetPos, colliders)) {
          this.setEnemyWeaponSlot(enemy, 'primary');
          enemy.heavyPhase = 'spinup';
          enemy.heavyPhaseTimer = 0.72;
        } else {
          enemy.heavyPhaseTimer = 0.22;
        }
      }
    } else if (enemy.heavyPhase === 'spinup') {
      this.setEnemyWeaponSlot(enemy, 'primary');
      if (glowMat) {
        const p = 1 - Math.max(0, enemy.heavyPhaseTimer / 0.72);
        glowMat.color.setHex(0xffbb33);
        glowMat.opacity = 0.25 + p * 0.65;
      }
      if (enemy.heavyPhaseTimer <= 0) {
        enemy.heavyPhase = 'firing';
        enemy.heavyPhaseTimer = 2.8 + Math.random() * 0.8;
        enemy.heavyShotTimer = 0.04;
      }
    } else {
      this.setEnemyWeaponSlot(enemy, 'primary');
      if (glowMat) {
        glowMat.color.setHex(0xffe066);
        glowMat.opacity = 0.55 + Math.sin(enemy.age * 55) * 0.35;
      }
      enemy.heavyShotTimer -= dt;
      if (enemy.heavyShotTimer <= 0) {
        enemy.heavyShotTimer = 0.11;
        if (this.hasLineOfSight(muzzlePos, targetPos, colliders)) {
          const dmg = horizDist < 340 ? 9 : horizDist < 650 ? 7 : 5;
          _rayDir.subVectors(targetPos, muzzlePos).normalize();
          _rayDir.x += (Math.random() - 0.5) * 0.055;
          _rayDir.y += (Math.random() - 0.5) * 0.045;
          _rayDir.z += (Math.random() - 0.5) * 0.055;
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
          callbacks.onEnemyFire?.(enemy.classId, muzzlePos.distanceTo(playerEyePos), 'primary');
        } else {
          enemy.heavyPhaseTimer = Math.min(enemy.heavyPhaseTimer, 0.35);
        }
      }
      if (enemy.heavyPhaseTimer <= 0) {
        if (horizDist < 920 && this.hasLineOfSight(muzzlePos, targetPos, colliders)) {
          enemy.heavyPhaseTimer = 1.6 + Math.random() * 0.6;
        } else {
          enemy.heavyPhase = 'idle';
          enemy.heavyPhaseTimer = 0.55 + Math.random() * 0.3;
          if (glowMat) glowMat.opacity = 0;
        }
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
    p.stuck = false;
    p.armTime = kind === 'sticky' ? 0.7 : 0;
    p.attackerName = attackerName;
    p.pos.copy(pos);
    p.prevPos.copy(pos);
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
    } else if (kind === 'sticky') {
      mesh = new THREE.Mesh(STICKY_GEO, STICKY_MAT);
      maxAge = 3.4;
      radius = 5.0;
    } else if (kind === 'flame') {
      mesh = new THREE.Mesh(FLAME_GEO, FLAME_BASE_MAT.clone());
      maxAge = 0.44;
      radius = 12;
    } else if (kind === 'pellet') {
      mesh = new THREE.Mesh(BOLT_GEO, PELLET_MAT);
      maxAge = 0.7;
      radius = 3.5;
    } else if (kind === 'pistol') {
      mesh = new THREE.Mesh(BOLT_GEO, PISTOL_MAT);
      maxAge = 0.75;
      radius = 3.0;
    } else if (kind === 'syringe') {
      mesh = new THREE.Mesh(SYRINGE_GEO, SYRINGE_MAT);
      maxAge = 1.3;
      radius = 3.2;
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
      prevPos: new THREE.Vector3(),
      vel: new THREE.Vector3(),
      age: 0,
      maxAge,
      gravity: 0,
      splashRadius: 0,
      directDamage: 0,
      splashDamage: 0,
      bouncesLeft: 0,
      stuck: false,
      armTime: 0,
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
        if (p.kind === 'pipe' || p.kind === 'sticky') {
          this.detonateProjectile(p, p.pos, playerFeetPos, playerCenterY, false, callbacks);
        }
        this.cleanupProjectile(p);
        this.projectiles.splice(i, 1);
        continue;
      }

      if (p.kind === 'sticky' && p.stuck) {
        const pulse = 1 + Math.sin(p.age * 14) * 0.14;
        p.mesh.scale.setScalar(pulse);
        if (p.age >= p.armTime) {
          const dx = playerFeetPos.x - p.pos.x;
          const dy = playerCenterY - p.pos.y;
          const dz = playerFeetPos.z - p.pos.z;
          if (dx * dx + dy * dy + dz * dz <= p.splashRadius * p.splashRadius * 0.85) {
            this.detonateProjectile(p, p.pos, playerFeetPos, playerCenterY, false, callbacks);
            this.cleanupProjectile(p);
            this.projectiles.splice(i, 1);
          }
        }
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
        if (p.kind === 'sticky') {
          p.stuck = true;
          p.pos.copy(worldHit.point).addScaledVector(worldHit.normal, 4.2);
          p.vel.set(0, 0, 0);
          p.mesh.position.copy(p.pos);
          continue;
        }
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
      } else if (
        p.kind === 'rocket' ||
        p.kind === 'pellet' ||
        p.kind === 'bullet' ||
        p.kind === 'pistol' ||
        p.kind === 'syringe'
      ) {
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

    if (enemy.deathIsLaunch || !enemy.rig.skelAnim || enemy.pos.y > 0.5) {
      enemy.vel.y -= TF2.GRAVITY * dt;
    }
    enemy.pos.addScaledVector(enemy.vel, dt);
    if (enemy.pos.y <= 0) {
      enemy.pos.y = 0;
      enemy.vel.y = enemy.deathIsLaunch ? enemy.vel.y * -0.25 : 0;
      const drag = enemy.deathIsLaunch ? 0.65 : Math.exp(-8.5 * dt);
      enemy.vel.x *= drag;
      enemy.vel.z *= drag;
    }

    const lim = TF2.ARENA_HALF_SIZE - 24;
    if (enemy.pos.x < -lim || enemy.pos.x > lim) {
      enemy.pos.x = Math.max(-lim, Math.min(lim, enemy.pos.x));
      enemy.vel.x *= -0.35;
    }
    if (enemy.pos.z < -lim || enemy.pos.z > lim) {
      enemy.pos.z = Math.max(-lim, Math.min(lim, enemy.pos.z));
      enemy.vel.z *= -0.35;
    }

    if (enemy.hitFlashTimer > 0) {
      enemy.hitFlashTimer -= dt;
      this.setEnemyHitFlash(enemy, Math.max(0, enemy.hitFlashTimer / HIT_FLASH_DURATION));
    }

    enemy.rig.group.position.copy(enemy.pos);
    if (enemy.rig.skelAnim) {
      enemy.rig.group.rotation.set(0, enemy.feetYaw, 0);
      enemy.rig.skelAnim.update({
        state: 'death',
        dt,
        runTimeScale: 1,
        fireKick: 0,
        aimPitch: 0,
        localMoveX: 0,
        localMoveZ: 0,
      });
      if (progress > 0.8) {
        const shrinkT = (progress - 0.8) / 0.2;
        enemy.rig.group.scale.setScalar(Math.max(0.02, 1 - shrinkT));
      }
    } else {
      enemy.rig.group.rotateOnAxis(enemy.deathSpinAxis, 6.2 * dt);
      if (progress > 0.68) {
        const shrinkT = (progress - 0.68) / 0.32;
        const s = Math.max(0.02, 1 - shrinkT);
        enemy.rig.group.scale.setScalar(s);
      }
    }

    void colliders;
  }

  private setEnemyHitFlash(enemy: EnemyEntity, intensity: number): void {
    for (let i = 0; i < enemy.rig.hitFlashMeshes.length; i++) {
      const mat = enemy.rig.hitFlashMeshes[i].material as THREE.MeshStandardMaterial;
      if (intensity > 0.01) {
        mat.emissive.copy(_flashColor);
        mat.emissiveIntensity = intensity * 0.28;
      } else {
        mat.emissive.copy(_zeroColor);
        mat.emissiveIntensity = 0;
      }
    }
  }

  private updateHealthBarVisual(enemy: EnemyEntity): void {
    const isOverhealed = enemy.hp > enemy.maxHp + 0.5;
    const ratio = Math.max(0.01, Math.min(1, enemy.hp / enemy.maxHp));
    enemy.rig.healthBarGroup.visible = (ratio < 0.999 || isOverhealed) && enemy.hp > 0;
    enemy.rig.healthBarFill.scale.x = isOverhealed ? Math.min(1.25, enemy.hp / enemy.maxHp) : ratio;
    const mat = enemy.rig.healthBarFill.material as THREE.MeshBasicMaterial;
    if (isOverhealed) {
      mat.color.setHex(0x5ce1e6);
    } else if (ratio > 0.55) {
      mat.color.setHex(0x4be36d);
    } else if (ratio > 0.25) {
      mat.color.setHex(0xf2c14e);
    } else {
      mat.color.setHex(0xe84838);
    }
  }

  private cleanupEnemyModel(enemy: EnemyEntity): void {
    this.clearStickyJumpVisual(enemy);
    if (enemy.healBeamMesh) {
      this.projectileRoot.remove(enemy.healBeamMesh);
      enemy.healBeamMesh = null;
    }
    this.enemyRoot.remove(enemy.rig.group);
    let pool = this.rigPool.get(enemy.classId);
    if (!pool) {
      pool = [];
      this.rigPool.set(enemy.classId, pool);
    }
    pool.push(enemy.rig);
  }

  private acquireRig(classId: EnemyClassId): EnemyModelRig {
    let pooled = this.rigPool.get(classId)?.pop();
    while (pooled && hasEnemyGlbAsset(classId) && !pooled.isGlb) {
      this.disposeRig(pooled);
      pooled = this.rigPool.get(classId)?.pop();
    }
    if (!pooled) {
      const rig = createEnemyModel(classId);
      if (!rig.isGlb) rig.group.traverse(obj => { obj.castShadow = false; });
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
    parts.torso.rotation.set(0, 0, 0);
    parts.weaponPivot.rotation.set(0, 0, 0);
    rig.setWeaponSlot('primary');
    rig.skelAnim?.reset();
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

  prewarm(renderer: THREE.WebGLRenderer, camera: THREE.Camera): void {
    const kinds: ProjectileKind[] = ['rocket', 'pipe', 'sticky', 'flame', 'pellet', 'bullet', 'pistol', 'syringe'];
    const tmpProjs: EnemyProjectile[] = [];

    for (const kind of kinds) {
      const p = this.createProjectile(kind);
      p.mesh.position.set(0, -5000, 0);
      this.projectileRoot.add(p.mesh);
      tmpProjs.push(p);
    }

    try {
      renderer.compile(this.scene, camera);
    } catch {}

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
