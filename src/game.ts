import * as THREE from 'three';
import {
  TF2,
  computeMinigunBulletDamage,
  tf2DesiredFovToVerticalFov,
} from './constants/tf2';
import type {
  AABBCollider,
  ArenaMap,
  DamageIndicator,
  GameModeState,
  GameSettings,
  GraphicsQuality,
  HudSnapshot,
  KillfeedEntry,
  MapCollider,
  RampCollider,
} from './types';
import { PlayerInput } from './engine/input';
import { PlayerPhysics } from './engine/physics';
import { MinigunController, sampleSpreadDirection } from './weapons/minigun';
import { MinigunViewmodel } from './weapons/viewmodel';
import { buildArenaMap } from './map/arena';
import { SoundEngine } from './audio/soundEngine';
import { EnemyManager, type EnemyManagerCallbacks } from './enemies/enemyManager';
import { CombatEffects } from './combat/effects';
import { HudController } from './ui/hud';
import { loadSettings, saveSettings } from './ui/settingsStore';

interface DamageSample {
  time: number;
  amount: number;
}

const KILLFEED_LIFETIME_SEC = 5.5;
const MAX_KILLFEED_ITEMS = 5;
const DAMAGE_INDICATOR_LIFETIME_SEC = 0.75;
const DPS_WINDOW_SEC = 2.5;
const WAVE_CLEAR_HEAL_BONUS = 40;
const FPS_SAMPLE_INTERVAL_SEC = 0.25;
const ENEMY_PAIN_SOUND_MIN_GAP_SEC = 0.2;
const IDLE_RENDER_INTERVAL_MS = 50; // paused / game-over screens render at ~20 FPS

function qualityPixelRatio(quality: GraphicsQuality): number {
  const dpr = window.devicePixelRatio || 1;
  if (quality === 'fast') return 1;
  if (quality === 'balanced') return Math.min(dpr, 1.25);
  return Math.min(dpr, 1.5);
}

/**
 * Fast analytical ray vs AABB intersection (slab method).
 * Returns hit distance along `dir` (unit length) or `Infinity` if no hit.
 */
function rayIntersectAABB(
  origin: THREE.Vector3,
  dir: THREE.Vector3,
  box: AABBCollider,
  maxDist: number
): number {
  let tmin = 0;
  let tmax = maxDist;

  // X slab
  if (Math.abs(dir.x) < 1e-8) {
    if (origin.x < box.minX || origin.x > box.maxX) return Infinity;
  } else {
    const inv = 1 / dir.x;
    let t1 = (box.minX - origin.x) * inv;
    let t2 = (box.maxX - origin.x) * inv;
    if (t1 > t2) {
      const tmp = t1;
      t1 = t2;
      t2 = tmp;
    }
    tmin = Math.max(tmin, t1);
    tmax = Math.min(tmax, t2);
    if (tmin > tmax) return Infinity;
  }

  // Y slab
  if (Math.abs(dir.y) < 1e-8) {
    if (origin.y < box.minY || origin.y > box.maxY) return Infinity;
  } else {
    const inv = 1 / dir.y;
    let t1 = (box.minY - origin.y) * inv;
    let t2 = (box.maxY - origin.y) * inv;
    if (t1 > t2) {
      const tmp = t1;
      t1 = t2;
      t2 = tmp;
    }
    tmin = Math.max(tmin, t1);
    tmax = Math.min(tmax, t2);
    if (tmin > tmax) return Infinity;
  }

  // Z slab
  if (Math.abs(dir.z) < 1e-8) {
    if (origin.z < box.minZ || origin.z > box.maxZ) return Infinity;
  } else {
    const inv = 1 / dir.z;
    let t1 = (box.minZ - origin.z) * inv;
    let t2 = (box.maxZ - origin.z) * inv;
    if (t1 > t2) {
      const tmp = t1;
      t1 = t2;
      t2 = tmp;
    }
    tmin = Math.max(tmin, t1);
    tmax = Math.min(tmax, t2);
    if (tmin > tmax) return Infinity;
  }

  return tmin >= 0 ? tmin : Infinity;
}

function getRampSurfaceY(ramp: RampCollider, x: number, z: number): number {
  let t = 0;
  switch (ramp.uphillDir) {
    case '+x':
      t = (x - ramp.minX) / Math.max(1e-4, ramp.maxX - ramp.minX);
      break;
    case '-x':
      t = (ramp.maxX - x) / Math.max(1e-4, ramp.maxX - ramp.minX);
      break;
    case '+z':
      t = (z - ramp.minZ) / Math.max(1e-4, ramp.maxZ - ramp.minZ);
      break;
    case '-z':
      t = (ramp.maxZ - z) / Math.max(1e-4, ramp.maxZ - ramp.minZ);
      break;
  }
  const clamped = Math.max(0, Math.min(1, t));
  return ramp.lowY + (ramp.highY - ramp.lowY) * clamped;
}

// Reused scratch AABB so ramp raycasts allocate nothing per bullet
const _rampBounds: AABBCollider = {
  kind: 'box',
  minX: 0,
  maxX: 0,
  minY: 0,
  maxY: 0,
  minZ: 0,
  maxZ: 0,
};

/**
 * Ray vs solid RampCollider wedge (bounding box + sloped top plane).
 */
function rayIntersectRamp(
  origin: THREE.Vector3,
  dir: THREE.Vector3,
  ramp: RampCollider,
  maxDist: number
): number {
  const bounds = _rampBounds;
  bounds.minX = ramp.minX;
  bounds.maxX = ramp.maxX;
  bounds.minY = ramp.baseY;
  bounds.maxY = ramp.highY;
  bounds.minZ = ramp.minZ;
  bounds.maxZ = ramp.maxZ;
  const boxEntry = rayIntersectAABB(origin, dir, bounds, maxDist);
  if (!Number.isFinite(boxEntry)) return Infinity;

  // Check if entry point is already below the ramp slope (hit side/back wall of ramp)
  const ex = origin.x + dir.x * boxEntry;
  const ey = origin.y + dir.y * boxEntry;
  const ez = origin.z + dir.z * boxEntry;
  if (ey <= getRampSurfaceY(ramp, ex, ez) + 0.25) {
    return boxEntry;
  }

  // Intersect ray with the sloped top plane: y = a*x + b*z + c
  let ax = 0;
  let az = 0;
  let c = ramp.lowY;
  const dy = ramp.highY - ramp.lowY;
  switch (ramp.uphillDir) {
    case '+x': {
      const len = Math.max(1e-4, ramp.maxX - ramp.minX);
      ax = dy / len;
      c = ramp.lowY - ax * ramp.minX;
      break;
    }
    case '-x': {
      const len = Math.max(1e-4, ramp.maxX - ramp.minX);
      ax = -dy / len;
      c = ramp.lowY - ax * ramp.maxX;
      break;
    }
    case '+z': {
      const len = Math.max(1e-4, ramp.maxZ - ramp.minZ);
      az = dy / len;
      c = ramp.lowY - az * ramp.minZ;
      break;
    }
    case '-z': {
      const len = Math.max(1e-4, ramp.maxZ - ramp.minZ);
      az = -dy / len;
      c = ramp.lowY - az * ramp.maxZ;
      break;
    }
  }

  const denom = dir.y - ax * dir.x - az * dir.z;
  if (Math.abs(denom) < 1e-6) return Infinity;
  const tPlane = (ax * origin.x + az * origin.z + c - origin.y) / denom;
  if (tPlane < boxEntry || tPlane > maxDist) return Infinity;

  const px = origin.x + dir.x * tPlane;
  const pz = origin.z + dir.z * tPlane;
  if (
    px >= ramp.minX - 0.1 &&
    px <= ramp.maxX + 0.1 &&
    pz >= ramp.minZ - 0.1 &&
    pz <= ramp.maxZ + 0.1
  ) {
    return tPlane;
  }
  return Infinity;
}

function raycastColliders(
  origin: THREE.Vector3,
  dir: THREE.Vector3,
  colliders: MapCollider[],
  maxDist: number
): number {
  let closest = maxDist;
  for (let i = 0; i < colliders.length; i++) {
    const col = colliders[i];
    const dist =
      col.kind === 'box'
        ? rayIntersectAABB(origin, dir, col, closest)
        : rayIntersectRamp(origin, dir, col, closest);
    if (dist < closest) {
      closest = dist;
    }
  }
  return closest;
}

export class HeavyArenaGame {
  private readonly canvas: HTMLCanvasElement;
  private readonly renderer: THREE.WebGLRenderer;
  private readonly scene: THREE.Scene;
  private readonly camera: THREE.PerspectiveCamera;
  private readonly arena: ArenaMap;
  private readonly input: PlayerInput;
  private readonly physics: PlayerPhysics;
  private readonly minigun: MinigunController;
  private readonly viewmodel: MinigunViewmodel;
  private readonly sound: SoundEngine;
  private readonly enemies: EnemyManager;
  private readonly effects: CombatEffects;
  private readonly hud: HudController;

  private settings: GameSettings;
  private mode: GameModeState = 'menu';
  private hasStartedRun = false;

  // Player health & combat stats
  private hp: number = TF2.MAX_HP;
  private healFlash = 0;
  private hitmarkerAlpha = 0;
  private killmarkerAlpha = 0;
  private kills = 0;
  private killstreak = 0;
  private bestStreak = 0;
  private score = 0;
  private totalDamage = 0;
  private shotsFired = 0;
  private shotsHit = 0;

  private nextKillfeedId = 1;
  private nextDamageIndId = 1;
  private killfeed: KillfeedEntry[] = [];
  private damageIndicators: DamageIndicator[] = [];
  private recentDamageSamples: DamageSample[] = [];

  // Timing
  private elapsedSec = 0;
  private lastFrameMs = 0;
  private rafId = 0;
  private menuOrbitAngle = 0;
  private wasPointerLocked = false;
  private disposed = false;

  // Reusable scratch vectors (zero per-frame allocations)
  private readonly tmpEyePos = new THREE.Vector3();
  private readonly tmpForward = new THREE.Vector3();
  private readonly tmpRight = new THREE.Vector3();
  private readonly tmpUp = new THREE.Vector3();
  private readonly tmpBulletDir = new THREE.Vector3();
  private readonly tmpMuzzlePos = new THREE.Vector3();
  private readonly tmpImpactPos = new THREE.Vector3();
  private readonly tmpQuat = new THREE.Quaternion();
  private readonly tmpEuler = new THREE.Euler(0, 0, 0, 'YXZ');

  // FPS telemetry (rolling, refreshed ~4x/sec) + idle render throttle
  private fps = 0;
  private fpsFrames = 0;
  private fpsAccumSec = 0;
  private lastIdleRenderMs = 0;
  private lastEnemyPainSec = -10;
  private appliedQuality: GraphicsQuality | null = null;
  private hudSnap: HudSnapshot | null = null;

  // Allocated once (previously a fresh closure object was built every frame)
  private readonly enemyCallbacks: EnemyManagerCallbacks = {
    onPlayerDamage: (ev) => this.handlePlayerDamaged(ev.amount, ev.sourcePos, ev.attackerName),
    onWaveStart: (wave) => {
      this.sound.playWaveStart(wave);
      this.hud.showWaveBanner(`WAVE ${wave}`, 'DEFEND THE POINT • KEEP TRACKING');
    },
    onWaveClear: (wave) => {
      this.sound.playWaveClear();
      const healed = this.healPlayer(WAVE_CLEAR_HEAL_BONUS, TF2.MAX_HP);
      this.hud.showWaveBanner(
        `WAVE ${wave} CLEARED`,
        healed > 0 ? `+${Math.round(healed)} HP WAVE BONUS` : 'GET READY FOR NEXT WAVE'
      );
    },
    onExplosion: (pos, radius, distToPlayer) => {
      this.effects.addExplosion(pos, radius);
      this.sound.playExplosion(distToPlayer);
    },
    onEnemyFire: (classId, distToPlayer) => {
      this.sound.playEnemyWeapon(classId, distToPlayer);
    },
  };

  constructor(canvas: HTMLCanvasElement, hudRoot: HTMLElement) {
    this.canvas = canvas;
    this.settings = loadSettings();

    // Renderer
    this.renderer = new THREE.WebGLRenderer({
      canvas,
      // MSAA is fixed at context creation: skip it entirely for the 'fast' preset
      antialias: this.settings.graphicsQuality !== 'fast',
      stencil: false,
      powerPreference: 'high-performance',
    });
    this.renderer.setPixelRatio(qualityPixelRatio(this.settings.graphicsQuality));
    this.renderer.setSize(window.innerWidth, window.innerHeight, false);
    this.renderer.shadowMap.enabled = this.settings.graphicsQuality !== 'fast';
    this.renderer.shadowMap.type =
      this.settings.graphicsQuality === 'high' ? THREE.PCFSoftShadowMap : THREE.PCFShadowMap;
    // Static scene: the shadow map only needs a refresh when something moves (we always have
    // enemies / player, so keep autoUpdate but it is a single cheap pass over merged batches).
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.02;
    this.renderer.autoClear = false;

    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(0xb8afa3);
    this.scene.fog = new THREE.Fog(0xb8afa3, 1250, 3400);

    try {
      const envScene = new THREE.Scene();
      const envGeo = new THREE.SphereGeometry(10, 16, 10);
      const pos = envGeo.getAttribute('position');
      const cols = new Float32Array(pos.count * 3);
      const top = new THREE.Color(0xc8d0d6);
      const mid = new THREE.Color(0x9b9286);
      const bot = new THREE.Color(0x463e36);
      const tmp = new THREE.Color();
      for (let i = 0; i < pos.count; i++) {
        const t = pos.getY(i) / 10;
        if (t >= 0) tmp.copy(mid).lerp(top, Math.pow(t, 0.75));
        else tmp.copy(mid).lerp(bot, Math.min(1, -t * 1.4));
        cols[i * 3] = tmp.r;
        cols[i * 3 + 1] = tmp.g;
        cols[i * 3 + 2] = tmp.b;
      }
      envGeo.setAttribute('color', new THREE.BufferAttribute(cols, 3));
      const envMat = new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.BackSide });
      envScene.add(new THREE.Mesh(envGeo, envMat));
      const pmrem = new THREE.PMREMGenerator(this.renderer);
      this.scene.environment = pmrem.fromScene(envScene, 0.038).texture;
      this.scene.environmentIntensity = 0.42;
      pmrem.dispose();
      envGeo.dispose();
      envMat.dispose();
    } catch {
      this.scene.environment = null;
    }

    // Camera with exact Source Hor+ vertical FOV
    const aspect = Math.max(0.1, window.innerWidth / Math.max(1, window.innerHeight));
    this.camera = new THREE.PerspectiveCamera(
      tf2DesiredFovToVerticalFov(this.settings.fovDesired),
      aspect,
      2,
      5500
    );
    this.camera.rotation.order = 'YXZ';

    // Build Arena Map
    this.arena = buildArenaMap();
    this.scene.add(this.arena.root);
    this.arena.setShadowQuality?.(this.settings.graphicsQuality);
    this.appliedQuality = this.settings.graphicsQuality;

    // Core Subsystems
    this.input = new PlayerInput(
      canvas,
      this.settings.sensitivity,
      (locked) => this.handlePointerLockChange(locked)
    );
    this.physics = new PlayerPhysics();
    this.minigun = new MinigunController();
    this.viewmodel = new MinigunViewmodel(aspect, this.settings.viewmodelFov);
    this.sound = new SoundEngine();
    this.sound.applySettings(this.settings);
    this.sound.setMuted(true);

    this.enemies = new EnemyManager(this.scene);
    this.effects = new CombatEffects(this.scene);

    // HUD & Menus
    this.hud = new HudController(hudRoot, this.settings, {
      onPlay: () => this.startNewRun(),
      onResume: () => this.resumeGame(),
      onRestart: () => this.startNewRun(),
      onSettingsChange: (next) => this.handleSettingsChange(next),
    });

    // Reset player at spawn for initial scene
    this.physics.reset(this.arena.playerSpawn);
    this.input.setAngles(this.arena.playerSpawn.facingYaw, 0);

    // Listeners
    window.addEventListener('resize', this.handleResize);
    window.addEventListener('keydown', this.handleGlobalKeyDown);
    this.canvas.addEventListener('mousedown', this.handleCanvasMouseDown);

    // Eliminate first-shot / first-spawn shader compilation + buffer upload stutter:
    // compile the whole scene (arena + pooled enemy rigs & projectile kinds + VFX), then
    // pre-render the viewmodel once. All of this happens before the first visible frame.
    try {
      this.camera.position.set(0, 120, 0);
      this.camera.updateMatrixWorld(true);
      this.enemies.prewarm(this.renderer, this.camera);
      this.effects.prewarm(this.renderer, this.camera);
      this.renderer.compile(this.scene, this.camera);
      this.viewmodel.render(this.renderer, true);
      this.renderer.clear();
    } catch {
      // Warm-up is best-effort; never block startup.
    }

    // Push initial HUD snapshot & start loop
    this.hud.update(this.buildHudSnapshot());
    this.lastFrameMs = performance.now();
    this.rafId = requestAnimationFrame(this.loop);
  }

  public startNewRun(): void {
    this.sound.unlock();
    this.sound.applySettings(this.settings);
    this.sound.setMuted(false);

    this.hp = TF2.MAX_HP;
    this.healFlash = 0;
    this.hitmarkerAlpha = 0;
    this.killmarkerAlpha = 0;
    this.kills = 0;
    this.killstreak = 0;
    this.bestStreak = 0;
    this.score = 0;
    this.totalDamage = 0;
    this.shotsFired = 0;
    this.shotsHit = 0;
    this.killfeed = [];
    this.damageIndicators = [];
    this.recentDamageSamples = [];

    // Reset medkits
    for (const kit of this.arena.medkits) {
      kit.available = true;
      kit.cooldownRemaining = 0;
    }

    this.physics.reset(this.arena.playerSpawn);
    this.input.setAngles(this.arena.playerSpawn.facingYaw, 0);
    this.input.clearKeys();
    this.minigun.reset();
    this.enemies.reset();
    this.effects.reset();

    this.hasStartedRun = true;
    this.mode = 'playing';
    this.hud.showWaveBanner('WAVE 1', 'TRACK & ELIMINATE • HEAL ON HIT ACTIVE');
    this.sound.playWaveStart(1);
    this.input.requestLock();
    this.hud.update(this.buildHudSnapshot());
  }

  public resumeGame(): void {
    if (!this.hasStartedRun) {
      this.startNewRun();
      return;
    }
    this.sound.unlock();
    this.sound.setMuted(false);
    this.mode = 'playing';
    this.input.requestLock();
    this.hud.update(this.buildHudSnapshot());
  }

  public pauseGame(): void {
    if (this.mode !== 'playing') return;
    this.mode = 'paused';
    this.input.clearKeys();
    this.sound.setMuted(true);
    if (this.input.isLocked()) {
      this.input.exitLock();
    }
    this.hud.update(this.buildHudSnapshot());
  }

  public getSnapshot(): HudSnapshot {
    return { ...this.buildHudSnapshot() };
  }

  public getSettings(): GameSettings {
    return { ...this.settings };
  }

  private handleSettingsChange(next: GameSettings): void {
    this.settings = { ...next };
    saveSettings(this.settings);
    this.input.setSensitivity(this.settings.sensitivity);
    this.camera.fov = tf2DesiredFovToVerticalFov(this.settings.fovDesired);
    this.camera.updateProjectionMatrix();
    this.viewmodel.setFov(this.settings.viewmodelFov);
    this.sound.applySettings(this.settings);
    this.hud.applySettings(this.settings);
    this.applyGraphicsQuality(this.settings.graphicsQuality);
  }

  /** Applies a graphics preset live (pixel ratio, shadow type/size/enable). */
  private applyGraphicsQuality(quality: GraphicsQuality): void {
    if (this.appliedQuality === quality) return;
    this.appliedQuality = quality;

    const wantShadows = quality !== 'fast';
    const shadowTypeChanged =
      this.renderer.shadowMap.enabled !== wantShadows ||
      this.renderer.shadowMap.type !==
        (quality === 'high' ? THREE.PCFSoftShadowMap : THREE.PCFShadowMap);

    this.renderer.setPixelRatio(qualityPixelRatio(quality));
    this.renderer.setSize(Math.max(1, window.innerWidth), Math.max(1, window.innerHeight), false);
    this.renderer.shadowMap.enabled = wantShadows;
    this.renderer.shadowMap.type =
      quality === 'high' ? THREE.PCFSoftShadowMap : THREE.PCFShadowMap;
    this.arena.setShadowQuality?.(quality);

    if (shadowTypeChanged) {
      // Shadow define / type changes require shader programs to be rebuilt once.
      this.scene.traverse((obj) => {
        const mesh = obj as THREE.Mesh;
        if (!mesh.isMesh) return;
        const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
        for (const m of mats) m.needsUpdate = true;
      });
    }
  }

  private handlePointerLockChange(locked: boolean): void {
    if (this.wasPointerLocked && !locked && this.mode === 'playing') {
      // User pressed ESC or lost pointer lock while playing -> pause cleanly
      this.mode = 'paused';
      this.input.clearKeys();
      this.sound.setMuted(true);
    }
    this.wasPointerLocked = locked;
    this.hud.update(this.buildHudSnapshot());
  }

  private handleGlobalKeyDown = (e: KeyboardEvent): void => {
    if (e.code === 'Escape') {
      if (this.mode === 'playing') {
        this.pauseGame();
      } else if (this.mode === 'paused') {
        this.resumeGame();
      }
    }
  };

  private handleCanvasMouseDown = (): void => {
    if (this.mode === 'playing' && !this.input.isLocked()) {
      this.sound.unlock();
      this.input.requestLock();
    }
  };

  private handleResize = (): void => {
    const w = Math.max(1, window.innerWidth);
    const h = Math.max(1, window.innerHeight);
    this.renderer.setSize(w, h, false);
    const aspect = w / h;
    this.camera.aspect = aspect;
    this.camera.updateProjectionMatrix();
    this.viewmodel.resize(aspect);
  };

  private loop = (nowMs: number): void => {
    if (this.disposed) return;
    this.rafId = requestAnimationFrame(this.loop);

    const rawDt = (nowMs - this.lastFrameMs) / 1000;
    this.lastFrameMs = nowMs;
    const dt = Math.min(Math.max(rawDt, 0.0005), 0.05);
    this.elapsedSec += dt;

    // Rolling FPS (smoothed, refreshed ~4x/sec; uses un-clamped frame time)
    this.fpsFrames++;
    this.fpsAccumSec += Math.min(Math.max(rawDt, 0), 1);
    if (this.fpsAccumSec >= FPS_SAMPLE_INTERVAL_SEC) {
      const instFps = this.fpsFrames / this.fpsAccumSec;
      this.fps = this.fps > 0 ? this.fps * 0.4 + instFps * 0.6 : instFps;
      this.fpsFrames = 0;
      this.fpsAccumSec = 0;
    }

    if (this.mode === 'playing') {
      this.updatePlaying(dt);
    } else if (this.mode === 'menu') {
      this.updateMenuCamera(dt);
    } else {
      // Paused or gameover: keep gentle arena visual idle, silence minigun
      this.sound.updateMinigun(dt, 'idle', 0);
    }

    // Render world + separate non-clipping viewmodel pass.
    // Paused / game-over screens sit under an opaque overlay: render them at ~20 FPS only.
    let shouldRender = true;
    if (this.mode === 'paused' || this.mode === 'gameover') {
      if (nowMs - this.lastIdleRenderMs < IDLE_RENDER_INTERVAL_MS) {
        shouldRender = false;
      } else {
        this.lastIdleRenderMs = nowMs;
      }
    }
    if (shouldRender) {
      this.renderer.clear();
      this.renderer.render(this.scene, this.camera);
      if (this.mode === 'playing' || this.mode === 'paused') {
        this.viewmodel.render(this.renderer, this.settings.drawViewmodel);
      }
    }

    // Update HUD & projected floating damage numbers
    this.hud.update(this.buildHudSnapshot());
    if (this.mode === 'playing' || this.mode === 'paused') {
      this.hud.updateDamageNumbers(
        this.effects.getDamageNumbers(),
        this.camera,
        window.innerWidth,
        window.innerHeight
      );
    }
  };

  private updateMenuCamera(dt: number): void {
    this.menuOrbitAngle += dt * 0.14;
    const radius = 560;
    this.camera.position.set(
      Math.cos(this.menuOrbitAngle) * radius,
      250,
      Math.sin(this.menuOrbitAngle) * radius
    );
    this.camera.lookAt(0, 64, 0);
    this.arena.update(dt, this.elapsedSec);
    this.sound.updateMinigun(dt, 'idle', 0);
  }

  private updatePlaying(dt: number): void {
    const inputState = this.input.getState();
    const yaw = this.input.getYaw();
    const pitch = this.input.getPitch();

    // 1. Update player movement physics (Source Engine Heavy movement + jump-rev!)
    this.physics.update(
      dt,
      {
        forward: inputState.forward,
        right: inputState.right,
        jumpHeld: inputState.jumpHeld,
        jumpPressed: inputState.jumpPressed,
        crouch: inputState.crouch,
      },
      yaw,
      this.minigun.isRevved(),
      this.arena.colliders
    );
    this.input.consumeJumpPressed();

    // 2. Sync main camera immediately (ZERO lag / ZERO interpolation on yaw & pitch!)
    this.physics.getEyePosition(this.tmpEyePos);
    this.camera.position.copy(this.tmpEyePos);
    this.camera.rotation.set(pitch, yaw, 0, 'YXZ');
    this.camera.updateMatrixWorld();

    // 3. Update Minigun state machine & fire volleys (10 volleys/sec x 4 hitscan bullets)
    const didFireVolley = this.minigun.update(
      dt,
      inputState.fire,
      inputState.altFire,
      (spreadRatio, rampProgress) => this.fireMinigunVolley(spreadRatio, rampProgress)
    );

    // 4. Update Viewmodel & Ear-Safe Minigun Audio
    const moveSpeedRatio = Math.min(1, this.physics.getHorizontalSpeed() / TF2.SPEED_WALK);
    this.viewmodel.update(
      dt,
      this.minigun.state,
      this.minigun.spinProgress,
      this.minigun.barrelAngle,
      this.minigun.muzzleFlashAlpha,
      moveSpeedRatio,
      this.physics.isGrounded,
      didFireVolley
    );
    this.sound.updateMinigun(dt, this.minigun.state, this.minigun.spinProgress);

    // 5. Update Arena (medkit animations + pickup checks)
    this.arena.update(dt, this.elapsedSec);
    this.checkMedkitPickups();

    // 6. Overheal decay above 300 HP
    if (this.hp > TF2.MAX_HP) {
      this.hp = Math.max(TF2.MAX_HP, this.hp - TF2.OVERHEAL_DECAY_PER_SEC * dt);
    }

    // 7. Update Enemies & Projectiles
    this.enemies.update(
      dt,
      this.physics.pos,
      this.tmpEyePos,
      this.arena.colliders,
      this.arena.enemySpawns,
      this.enemyCallbacks
    );

    // 8. Update Visual Effects & Decay UI feedback
    this.effects.update(dt);
    this.healFlash = Math.max(0, this.healFlash - dt * 2.8);
    this.hitmarkerAlpha = Math.max(0, this.hitmarkerAlpha - dt * 5.0);
    this.killmarkerAlpha = Math.max(0, this.killmarkerAlpha - dt * 3.0);

    // Prune killfeed
    const nowSec = this.elapsedSec;
    if (this.killfeed.length > 0) {
      this.killfeed = this.killfeed.filter((k) => nowSec - k.timestamp < KILLFEED_LIFETIME_SEC);
    }

    // Advance & prune directional damage indicators
    for (let i = this.damageIndicators.length - 1; i >= 0; i--) {
      const ind = this.damageIndicators[i];
      ind.age += dt;
      if (ind.age >= ind.maxAge) {
        this.damageIndicators.splice(i, 1);
      }
    }

    // Prune DPS rolling window
    const cutoff = this.elapsedSec - DPS_WINDOW_SEC;
    while (this.recentDamageSamples.length > 0 && this.recentDamageSamples[0].time < cutoff) {
      this.recentDamageSamples.shift();
    }
  }

  private fireMinigunVolley(spreadRatio: number, rampProgress: number): void {
    // Camera basis vectors in world space
    this.tmpEuler.set(this.input.getPitch(), this.input.getYaw(), 0, 'YXZ');
    this.tmpQuat.setFromEuler(this.tmpEuler);
    this.tmpForward.set(0, 0, -1).applyQuaternion(this.tmpQuat).normalize();
    this.tmpRight.set(1, 0, 0).applyQuaternion(this.tmpQuat).normalize();
    this.tmpUp.set(0, 1, 0).applyQuaternion(this.tmpQuat).normalize();

    this.viewmodel.getMuzzleWorldPos(this.camera, this.tmpMuzzlePos);

    let volleyTotalDamage = 0;
    let volleyHitCount = 0;
    let volleyKilledAny = false;

    for (let b = 0; b < TF2.MINIGUN_BULLETS_PER_SHOT; b++) {
      this.shotsFired++;
      sampleSpreadDirection(
        this.tmpForward,
        this.tmpRight,
        this.tmpUp,
        spreadRatio,
        this.tmpBulletDir
      );

      // First check wall/map collider hit distance so bullets never pierce cover
      const wallDist = raycastColliders(
        this.tmpEyePos,
        this.tmpBulletDir,
        this.arena.colliders,
        TF2.MINIGUN_MAX_RANGE
      );

      const hit = this.enemies.raycastBullet(
        this.tmpEyePos,
        this.tmpBulletDir,
        wallDist,
        (distHU) => computeMinigunBulletDamage(distHU, rampProgress),
        55
      );

      if (hit) {
        this.shotsHit++;
        volleyHitCount++;
        const reportedDmg = hit.damage;
        volleyTotalDamage += reportedDmg;
        this.totalDamage += reportedDmg;
        this.recentDamageSamples.push({ time: this.elapsedSec, amount: reportedDmg });

        // Heal-on-hit tracking sustain!
        const healed = this.healPlayer(TF2.HEAL_ON_HIT_PER_BULLET, TF2.MAX_OVERHEAL_HP);
        if (healed > 0) {
          this.healFlash = Math.min(1, this.healFlash + 0.35);
          this.sound.playHealTick();
        }

        // Visuals: tracer (render 2 of 4 bullets per volley for clean readability) + hit spark + floating damage text
        if (b % 2 === 0) {
          this.effects.addTracer(this.tmpMuzzlePos, hit.point);
        }
        this.effects.addImpact(hit.point, true);
        this.effects.addDamageNumber(
          hit.enemyId,
          reportedDmg,
          hit.enemyHeadPos,
          this.settings.combatTextBatching
        );

        if (!hit.killed) {
          // Enemy voice: pain grunt (rate-limited so 40 bullets/sec doesn't machine-gun it)
          if (this.elapsedSec - this.lastEnemyPainSec >= ENEMY_PAIN_SOUND_MIN_GAP_SEC) {
            this.lastEnemyPainSec = this.elapsedSec;
            this.sound.playEnemyPain(hit.enemyClass, hit.distance);
          }
        }

        if (hit.killed) {
          this.sound.playEnemyDeath(hit.enemyClass, hit.distance);
          volleyKilledAny = true;
          this.kills++;
          this.killstreak++;
          if (this.killstreak > this.bestStreak) {
            this.bestStreak = this.killstreak;
          }
          this.score += Math.round(hit.enemyClass === 'heavy' ? 260 : hit.enemyClass === 'soldier' ? 175 : hit.enemyClass === 'demoman' ? 160 : hit.enemyClass === 'pyro' ? 150 : 100);

          // Mini-sandvich heal bonus on kill!
          this.healPlayer(TF2.HEAL_ON_KILL, TF2.MAX_OVERHEAL_HP);
          this.healFlash = 1.0;

          this.killfeed.push({
            id: this.nextKillfeedId++,
            killer: 'HEAVY',
            victim: hit.enemyName.toUpperCase().startsWith('BLU ')
              ? hit.enemyName.toUpperCase()
              : `BLU ${hit.enemyName.toUpperCase()}`,
            weapon: 'minigun',
            timestamp: this.elapsedSec,
          });
          if (this.killfeed.length > MAX_KILLFEED_ITEMS) {
            this.killfeed.shift();
          }
        }
      } else {
        // Missed enemy — hit wall or max range
        const hitDist = Math.min(wallDist, 2400);
        this.tmpImpactPos
          .copy(this.tmpEyePos)
          .addScaledVector(this.tmpBulletDir, hitDist);
        if (b % 2 === 0) {
          this.effects.addTracer(this.tmpMuzzlePos, this.tmpImpactPos);
        }
        if (wallDist < TF2.MINIGUN_MAX_RANGE) {
          this.effects.addImpact(this.tmpImpactPos, false);
        }
      }
    }

    if (volleyHitCount > 0) {
      this.hitmarkerAlpha = 1.0;
      this.sound.playHitSound(volleyTotalDamage);
    }
    if (volleyKilledAny) {
      this.killmarkerAlpha = 1.0;
      this.sound.playKillSound();
    }
  }

  private healPlayer(amount: number, cap: number): number {
    if (this.hp >= cap || amount <= 0) return 0;
    const prev = this.hp;
    this.hp = Math.min(cap, this.hp + amount);
    return this.hp - prev;
  }

  private checkMedkitPickups(): void {
    if (this.hp >= TF2.MAX_HP) return;
    for (const kit of this.arena.medkits) {
      if (!kit.available) continue;
      const dx = this.physics.pos.x - kit.x;
      const dz = this.physics.pos.z - kit.z;
      const dy = Math.abs(this.physics.pos.y - kit.y);
      if (dx * dx + dz * dz <= 52 * 52 && dy <= 64) {
        kit.available = false;
        kit.cooldownRemaining = TF2.MEDKIT_RESPAWN_SEC;
        this.healPlayer(TF2.MEDKIT_HEAL, TF2.MAX_HP);
        this.healFlash = 1.0;
        this.sound.playMedkitPickup();
        break;
      }
    }
  }

  private handlePlayerDamaged(amount: number, sourcePos: THREE.Vector3, _attackerName: string): void {
    if (this.mode !== 'playing' || amount <= 0) return;

    this.hp = Math.max(0, this.hp - amount);
    this.sound.playPlayerHurt(amount);

    // Compute relative direction angle for directional damage arc
    const dx = sourcePos.x - this.physics.pos.x;
    const dz = sourcePos.z - this.physics.pos.z;
    const yaw = this.input.getYaw();
    // Forward = (-sin(yaw), -cos(yaw)), Right = (cos(yaw), -sin(yaw))
    const fwdDot = dx * -Math.sin(yaw) + dz * -Math.cos(yaw);
    const rightDot = dx * Math.cos(yaw) + dz * -Math.sin(yaw);
    const relAngle = Math.atan2(rightDot, fwdDot); // 0 = front, +PI/2 = right, PI = behind

    this.damageIndicators.push({
      id: this.nextDamageIndId++,
      angleRad: relAngle,
      age: 0,
      maxAge: DAMAGE_INDICATOR_LIFETIME_SEC,
      intensity: Math.min(1, 0.45 + amount / 45),
    });
    if (this.damageIndicators.length > 6) {
      this.damageIndicators.shift();
    }

    if (this.hp <= 0) {
      this.triggerGameOver();
    }
  }

  private triggerGameOver(): void {
    this.mode = 'gameover';
    this.input.clearKeys();
    this.sound.setMuted(true);
    if (this.input.isLocked()) {
      this.input.exitLock();
    }
    this.hud.update(this.buildHudSnapshot());
  }

  private computeRecentDps(): number {
    if (this.recentDamageSamples.length === 0) return 0;
    let sum = 0;
    for (let i = 0; i < this.recentDamageSamples.length; i++) {
      sum += this.recentDamageSamples[i].amount;
    }
    return sum / DPS_WINDOW_SEC;
  }

  /** Fills (and returns) one persistent snapshot object: zero allocations per frame. */
  private buildHudSnapshot(): HudSnapshot {
    const waveInfo = this.enemies.getWaveInfo();
    let s = this.hudSnap;
    if (!s) {
      s = {
        mode: this.mode,
        hp: 0,
        maxHp: TF2.MAX_HP,
        overhealCap: TF2.MAX_OVERHEAL_HP,
        healFlash: 0,
        minigunState: this.minigun.state,
        spinProgress: 0,
        rampProgress: 0,
        speedHU: 0,
        isCrouching: false,
        isGrounded: true,
        wave: 1,
        waveState: 'active',
        waveIntermissionSec: 0,
        enemiesRemaining: 0,
        enemiesAlive: 0,
        kills: 0,
        killstreak: 0,
        bestStreak: 0,
        score: 0,
        totalDamage: 0,
        shotsFired: 0,
        shotsHit: 0,
        accuracyPct: 0,
        recentDps: 0,
        rawInputActive: false,
        fps: 0,
        pointerLocked: false,
        hitmarkerAlpha: 0,
        killmarkerAlpha: 0,
        killfeed: this.killfeed,
        damageIndicators: this.damageIndicators,
      };
      this.hudSnap = s;
    }
    s.mode = this.mode;
    s.hp = Math.ceil(this.hp);
    s.maxHp = TF2.MAX_HP;
    s.overhealCap = TF2.MAX_OVERHEAL_HP;
    s.healFlash = this.healFlash;
    s.minigunState = this.minigun.state;
    s.spinProgress = this.minigun.spinProgress;
    s.rampProgress = this.minigun.rampProgress;
    s.speedHU = Math.round(this.physics.getHorizontalSpeed());
    s.isCrouching = this.physics.isCrouching;
    s.isGrounded = this.physics.isGrounded;
    s.wave = waveInfo.wave;
    s.waveState = waveInfo.waveState;
    s.waveIntermissionSec = waveInfo.waveIntermissionSec;
    s.enemiesRemaining = waveInfo.enemiesRemaining;
    s.enemiesAlive = waveInfo.enemiesAlive;
    s.kills = this.kills;
    s.killstreak = this.killstreak;
    s.bestStreak = this.bestStreak;
    s.score = this.score;
    s.totalDamage = Math.round(this.totalDamage);
    s.shotsFired = this.shotsFired;
    s.shotsHit = this.shotsHit;
    s.accuracyPct = this.shotsFired > 0 ? (this.shotsHit / this.shotsFired) * 100 : 0;
    s.recentDps = Math.round(this.computeRecentDps());
    s.rawInputActive = this.input.isRawInput();
    s.fps = Math.round(this.fps);
    s.pointerLocked = this.input.isLocked();
    s.hitmarkerAlpha = this.hitmarkerAlpha;
    s.killmarkerAlpha = this.killmarkerAlpha;
    s.killfeed = this.killfeed;
    s.damageIndicators = this.damageIndicators;
    return s;
  }
  public dispose(): void {
    this.disposed = true;
    cancelAnimationFrame(this.rafId);
    window.removeEventListener('resize', this.handleResize);
    window.removeEventListener('keydown', this.handleGlobalKeyDown);
    this.canvas.removeEventListener('mousedown', this.handleCanvasMouseDown);
    this.input.dispose();
    this.viewmodel.dispose();
    this.sound.dispose();
    this.enemies.dispose();
    this.effects.dispose();
    this.hud.dispose();
    this.renderer.dispose();
  }
}
