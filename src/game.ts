import * as THREE from 'three';
import {
  TF2,
  computeMinigunBulletDamage,
  tf2DesiredFovToVerticalFov,
} from './constants/tf2';
import type {
  ArenaMap,
  DamageIndicator,
  GameModeState,
  GameSettings,
  GraphicsQuality,
  HudSnapshot,
  KillfeedEntry,
} from './types';
import { PlayerInput, toggleDocumentFullscreen } from './engine/input';
import { effectiveRefreshCapHz, FramePacer, RefreshRateDetector } from './engine/refreshRate';
import { PlayerPhysics } from './engine/physics';
import { initSimWasm, raycastWorldSim, syncWorldColliders, type SimRayHit } from './engine/simWasm';
import { MinigunController, sampleSpreadDirection } from './weapons/minigun';
import { MinigunViewmodel } from './weapons/viewmodel';
import { buildArenaMap } from './map/arena';
import { SoundEngine } from './audio/soundEngine';
import { EnemyManager, type EnemyManagerCallbacks } from './enemies/enemyManager';
import { hasEnemyGlbAsset, prefetchLaterEnemyWaves, preloadEnemyGlbAssets } from './enemies/glbAssets';
import { CombatEffects } from './combat/effects';
import { HudController } from './ui/hud';
import { loadSettings, saveSettings } from './ui/settingsStore';
import {
  startRunSession,
  submitCompletedRun,
  type RunSessionInfo,
  type WaveCheckpoint,
} from './services/leaderboardApi';

export interface HeavyArenaNavigationCallbacks {
  onReturnToLanding?: () => void;
  onViewLeaderboard?: () => void;
  onOpenAccountModal?: () => void;
  onOpenCreditsModal?: () => void;
}

interface DamageSample {
  time: number;
  amount: number;
}

const KILLFEED_LIFETIME_SEC = 5.5;
const MAX_KILLFEED_ITEMS = 5;
const DAMAGE_INDICATOR_LIFETIME_SEC = 0.75;
const DPS_WINDOW_SEC = 2.5;
const WAVE_CLEAR_HEAL_TARGET = TF2.MAX_HP;
const FPS_SAMPLE_INTERVAL_SEC = 0.25;
const ENEMY_PAIN_SOUND_MIN_GAP_SEC = 0.2;
const IDLE_RENDER_INTERVAL_MS = 50;
const TRAUMA_DECAY_PER_SEC = 1.85;
const SIM_TICK_RATE = 200;
const SIM_FIXED_DT = 1 / SIM_TICK_RATE;
const MAX_SIM_TICKS_PER_FRAME = 10;

function hash1D(n: number): number {
  let x = (n | 0) * 374761393;
  x = (x ^ (x >> 13)) * 1274126177;
  return (((x ^ (x >> 16)) >>> 0) / 2147483648) - 1;
}

function smoothNoise1D(t: number, seed: number): number {
  const i = Math.floor(t);
  const f = t - i;
  const u = f * f * (3 - 2 * f);
  const a = hash1D(i + seed * 1013);
  const b = hash1D(i + 1 + seed * 1013);
  return a + (b - a) * u;
}

function qualityPixelRatio(quality: GraphicsQuality): number {
  const dpr = window.devicePixelRatio || 1;
  if (quality === 'fast') return 1;
  if (quality === 'balanced') return Math.min(dpr, 1.25);
  return Math.min(dpr, 1.5);
}

function createSafeWebGLRenderer(
  canvas: HTMLCanvasElement,
  wantAntialias: boolean
): THREE.WebGLRenderer {
  const attempts: THREE.WebGLRendererParameters[] = [
    {
      canvas,
      antialias: wantAntialias,
      stencil: false,
      powerPreference: 'high-performance',
    },
    {
      canvas,
      antialias: false,
      stencil: false,
      powerPreference: 'default',
      failIfMajorPerformanceCaveat: false,
    },
  ];
  let lastErr: unknown = null;
  for (const params of attempts) {
    try {
      return new THREE.WebGLRenderer(params);
    } catch (err) {
      lastErr = err;
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error('WebGL context could not be created');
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

  private elapsedSec = 0;
  private runDurationSec = 0;
  private simAccumulator = 0;
  private didFireVolleyThisFrame = false;
  private runWaveCheckpoints: WaveCheckpoint[] = [];
  private runSessionPromise: Promise<RunSessionInfo | null> | null = null;
  private runSubmitted = false;
  private readonly refreshDetector = new RefreshRateDetector();
  private readonly framePacer = new FramePacer();
  private lastRafMs: number | null = null;
  private lastFrameMs = 0;
  private rafId = 0;
  private menuOrbitAngle = 0;
  private wasPointerLocked = false;
  private disposed = false;
  private contextLost = false;

  private readonly tmpEyePos = new THREE.Vector3();
  private readonly prevEyePos = new THREE.Vector3();
  private readonly currEyePos = new THREE.Vector3();
  private readonly interpEyePos = new THREE.Vector3();
  private readonly tmpForward = new THREE.Vector3();
  private readonly tmpRight = new THREE.Vector3();
  private readonly tmpUp = new THREE.Vector3();
  private readonly tmpBulletDir = new THREE.Vector3();
  private readonly tmpMuzzlePos = new THREE.Vector3();
  private readonly tmpImpactPos = new THREE.Vector3();
  private readonly tmpImpactNormal = new THREE.Vector3();
  private readonly tmpWorldHit: SimRayHit = { dist: 0, nx: 0, ny: 1, nz: 0 };
  private readonly tmpQuat = new THREE.Quaternion();
  private readonly tmpEuler = new THREE.Euler(0, 0, 0, 'YXZ');

  private fps = 0;
  private fpsFrames = 0;
  private fpsAccumSec = 0;
  private simMsAvg = 0;
  private renderMsAvg = 0;
  private frameMsAvg = 0;
  private cameraTrauma = 0;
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
      this.runWaveCheckpoints.push({
        wave,
        elapsedSec: Math.round(this.runDurationSec * 10) / 10,
        kills: this.kills,
        damage: Math.round(this.totalDamage),
        shotsFired: this.shotsFired,
        shotsHit: this.shotsHit,
      });
      this.sound.playWaveClear();
      const healed = this.healPlayer(WAVE_CLEAR_HEAL_TARGET, TF2.MAX_HP);
      this.hud.showWaveBanner(
        `WAVE ${wave} CLEARED`,
        healed > 0 ? `+${Math.round(healed)} HP • RESTORED TO 300 HP` : 'FULL 300 HP READY FOR NEXT WAVE'
      );
    },
    onExplosion: (pos, radius, distToPlayer) => {
      this.effects.addExplosion(pos, radius);
      this.sound.playExplosion(distToPlayer);
      if (distToPlayer < 620) {
        const proximity = 1 - distToPlayer / 620;
        this.addCameraTrauma(proximity * proximity * 0.55);
      }
    },
    onEnemyFire: (classId, distToPlayer, slot) => {
      this.sound.playEnemyWeapon(classId, distToPlayer, slot);
    },
  };

  constructor(
    canvas: HTMLCanvasElement,
    hudRoot: HTMLElement,
    nav?: HeavyArenaNavigationCallbacks | (() => void)
  ) {
    const navCallbacks: HeavyArenaNavigationCallbacks =
      typeof nav === 'function' ? { onReturnToLanding: nav } : nav || {};
    this.canvas = canvas;
    this.settings = loadSettings();

    this.renderer = createSafeWebGLRenderer(canvas, this.settings.graphicsQuality !== 'fast');
    this.renderer.setPixelRatio(qualityPixelRatio(this.settings.graphicsQuality));
    this.renderer.setSize(window.innerWidth, window.innerHeight, false);
    this.renderer.shadowMap.enabled = this.settings.graphicsQuality !== 'fast';
    this.renderer.shadowMap.autoUpdate = false;
    this.renderer.shadowMap.type =
      this.settings.graphicsQuality === 'high' ? THREE.PCFSoftShadowMap : THREE.PCFShadowMap;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.08;
    this.renderer.autoClear = false;

    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(0xd9bc96);
    this.scene.fog = new THREE.Fog(0xd9bc96, 1450, 3850);

    try {
      const envScene = new THREE.Scene();
      const envGeo = new THREE.SphereGeometry(10, 24, 16);
      const pos = envGeo.getAttribute('position');
      const cols = new Float32Array(pos.count * 3);
      const top = new THREE.Color(0x4679ad);
      const mid = new THREE.Color(0xe3be8f);
      const bot = new THREE.Color(0x875438);
      const sunCol = new THREE.Color(0xfff1cc);
      const sunDir = new THREE.Vector3(520, 860, 360).normalize();
      const dir = new THREE.Vector3();
      const tmp = new THREE.Color();
      for (let i = 0; i < pos.count; i++) {
        dir.set(pos.getX(i), pos.getY(i), pos.getZ(i)).normalize();
        const t = dir.y;
        if (t >= 0) tmp.copy(mid).lerp(top, Math.pow(t, 0.7));
        else tmp.copy(mid).lerp(bot, Math.min(1, -t * 1.35));
        const sunDot = Math.max(0, dir.dot(sunDir));
        tmp.lerp(sunCol, Math.pow(sunDot, 10) * 0.85);
        cols[i * 3] = tmp.r;
        cols[i * 3 + 1] = tmp.g;
        cols[i * 3 + 2] = tmp.b;
      }
      envGeo.setAttribute('color', new THREE.BufferAttribute(cols, 3));
      const envMat = new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.BackSide });
      envScene.add(new THREE.Mesh(envGeo, envMat));
      const pmrem = new THREE.PMREMGenerator(this.renderer);
      this.scene.environment = pmrem.fromScene(envScene, 0.032).texture;
      this.scene.environmentIntensity = 0.62;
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

    void preloadEnemyGlbAssets(['scout', 'soldier']).then(() => {
      this.waveOneAssetsSettled = true;
    });
    this.arena = buildArenaMap(() => {
      this.arenaAssetsSettled = true;
      this.renderer.shadowMap.needsUpdate = true;
    });
    this.renderer.shadowMap.needsUpdate = true;
    syncWorldColliders(this.arena.colliders);
    void initSimWasm();
    this.scene.add(this.arena.root);
    this.arena.setShadowQuality?.(this.settings.graphicsQuality);
    this.appliedQuality = this.settings.graphicsQuality;

    this.input = new PlayerInput(
      canvas,
      this.settings.sensitivity,
      (locked) => this.handlePointerLockChange(locked)
    );
    this.input.setMYaw(this.settings.mYaw);
    this.physics = new PlayerPhysics();
    this.minigun = new MinigunController();
    this.viewmodel = new MinigunViewmodel(aspect, this.settings.viewmodelFov);
    this.sound = new SoundEngine();
    this.sound.applySettings(this.settings);
    this.sound.setMuted(true);

    this.enemies = new EnemyManager(this.scene, this.arena.colliders);
    this.effects = new CombatEffects(this.scene);

    this.hud = new HudController(hudRoot, this.settings, {
      onPlay: () => this.startNewRun(),
      onResume: () => this.resumeGame(),
      onRestart: () => this.startNewRun(),
      onSettingsChange: (next) => this.handleSettingsChange(next),
      onReturnToLanding: navCallbacks.onReturnToLanding,
      onViewLeaderboard: navCallbacks.onViewLeaderboard,
      onOpenAccountModal: navCallbacks.onOpenAccountModal,
      onOpenCreditsModal: navCallbacks.onOpenCreditsModal,
    });

    // Reset player at spawn for initial scene
    this.physics.reset(this.arena.playerSpawn);
    this.physics.getEyePosition(this.currEyePos);
    this.prevEyePos.copy(this.currEyePos);
    this.simAccumulator = 0;
    this.input.setAngles(this.arena.playerSpawn.facingYaw, 0);

    window.addEventListener('resize', this.handleResize);
    window.addEventListener('keydown', this.handleGlobalKeyDown);
    window.addEventListener('beforeunload', this.handleBeforeUnload);
    window.addEventListener('pagehide', this.handlePageHide);
    document.addEventListener('visibilitychange', this.handleVisibilityChange);
    this.canvas.addEventListener('mousedown', this.handleCanvasMouseDown);
    this.canvas.addEventListener('webglcontextlost', this.handleContextLost, false);
    this.canvas.addEventListener('webglcontextrestored', this.handleContextRestored, false);

    try {
      this.camera.position.set(0, 120, 0);
      this.camera.updateMatrixWorld(true);
      this.enemies.prewarm(this.renderer, this.camera);
      this.effects.prewarm(this.renderer, this.camera);
      this.renderer.compile(this.scene, this.camera);
      this.viewmodel.render(this.renderer, true);
      this.renderer.clear();
    } catch {}

    // Push initial HUD snapshot & start loop
    this.hud.update(this.buildHudSnapshot());
    this.lastFrameMs = performance.now();
    this.rafId = requestAnimationFrame(this.loop);
  }

  private laterWavesRequested = false;
  private arenaAssetsSettled = false;
  private waveOneAssetsSettled = false;
  private benchMode: 'initial' | 'combat' | 'lineup' | 'showcase' | null = null;
  private benchSimMs = 0;
  private benchRenderMs = 0;
  private benchFrameMs = 0;

  async prepareBenchmark(): Promise<void> {
    const nextFrame = () => new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
    const deadline = performance.now() + 120000;
    while (!hasEnemyGlbAsset('scout') || !hasEnemyGlbAsset('soldier') ||
      !this.arena.root.getObjectByName('playable-static-baked') || !this.viewmodel.modelReady) {
      if (performance.now() > deadline) throw new Error('Benchmark assets failed to become playable');
      await nextFrame();
    }
    this.physics.reset({ x: 640, y: 0, z: 405, facingYaw: 0 });
    this.physics.getEyePosition(this.currEyePos);
    this.prevEyePos.copy(this.currEyePos);
    this.input.setAngles(0, -0.12);
    this.sound.unlock();
    this.sound.setMuted(false);
    await this.enemies.arrangeBenchmark(1, this.camera.aspect);
    this.mode = 'playing';
    this.benchMode = 'initial';
    this.renderer.info.autoReset = false;
    await nextFrame();
    performance.mark('first-playable');
  }

  async startCombatBench(): Promise<void> {
    await this.enemies.arrangeBenchmark(11, this.camera.aspect);
    this.benchMode = 'combat';
    this.simAccumulator = 0;
    this.elapsedSec = 0;
    this.runDurationSec = 0;
    this.minigun.reset();
    this.minigun.spinProgress = 1;
    this.effects.reset();
  }

  async showLineupBench(): Promise<void> {
    await this.enemies.arrangeBenchmark(6, this.camera.aspect);
    this.benchMode = 'lineup';
    this.effects.reset();
    this.enemies.interpolateVisuals(1, 1 / 60, this.currEyePos);
    this.camera.position.copy(this.currEyePos);
    this.camera.rotation.set(-0.15, 0, 0, 'YXZ');
    await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
  }

  async waitForDecalsReady(): Promise<void> {
    await Promise.all([
      this.arena.waitForDecalsReady?.() ?? Promise.resolve(),
      this.effects.waitForDecalsReady(),
    ]);
  }

  async setShowcaseView(
    pos: [number, number, number],
    target: [number, number, number],
    hideHud = false
  ): Promise<void> {
    this.benchMode = 'showcase';
    this.camera.position.set(pos[0], pos[1], pos[2]);
    this.camera.lookAt(target[0], target[1], target[2]);
    const hudEl = document.getElementById('hud-root');
    if (hudEl) hudEl.style.visibility = hideHud ? 'hidden' : '';
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
  }

  spawnShowcaseBullets(): void {
    let seed = 421309 >>> 0;
    const random = () => {
      seed = (seed + 0x6d2b79f5) >>> 0;
      let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    const point = new THREE.Vector3();
    const normal = new THREE.Vector3(0, 0, 1);
    for (let i = 0; i < 14; i++) {
      point.set(-48 + random() * 96, 22 + random() * 34, -500);
      this.effects.addImpactDecal(point, normal, random);
    }
    normal.set(0, 1, 0);
    for (let i = 0; i < 10; i++) {
      point.set(-70 + random() * 140, 0.42, -415 + random() * 50);
      this.effects.addImpactDecal(point, normal, random);
    }
  }

  getBenchmarkStats() {
    const { render, memory } = this.renderer.info;
    return {
      calls: render.calls, triangles: render.triangles, geometries: memory.geometries,
      textures: memory.textures, enemies: this.enemies.getActiveCount(),
      visible: this.enemies.benchmarkVisible(this.camera), shots: this.shotsFired,
      simMs: this.benchSimMs, renderMs: this.benchRenderMs, frameMs: this.benchFrameMs,
    };
  }

  public startNewRun(): void {
    this.sound.unlock();
    this.sound.applySettings(this.settings);
    this.sound.setMuted(false);

    this.hp = TF2.MAX_HP;
    this.healFlash = 0;
    this.cameraTrauma = 0;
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
    this.physics.getEyePosition(this.currEyePos);
    this.prevEyePos.copy(this.currEyePos);
    this.simAccumulator = 0;
    this.input.setAngles(this.arena.playerSpawn.facingYaw, 0);
    this.input.clearKeys();
    this.minigun.reset();
    this.enemies.reset();
    this.effects.reset();

    this.hasStartedRun = true;
    this.runDurationSec = 0;
    this.runWaveCheckpoints = [];
    this.runSubmitted = false;
    this.runSessionPromise = startRunSession();
    this.mode = 'playing';
    this.input.setGameplayActive(true);
    this.hud.setGameOverSubmissionState({
      state: 'idle',
      message: 'Auto-submitting run to global leaderboard...',
    });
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
    this.simAccumulator = 0;
    this.physics.getEyePosition(this.currEyePos);
    this.prevEyePos.copy(this.currEyePos);
    this.mode = 'playing';
    this.input.setGameplayActive(true);
    this.input.requestLock();
    this.hud.update(this.buildHudSnapshot());
  }

  public pauseGame(): void {
    if (this.mode !== 'playing') return;
    this.mode = 'paused';
    this.simAccumulator = 0;
    this.input.setGameplayActive(false);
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
    if (next.refreshRate !== this.settings.refreshRate) this.framePacer.reset();
    this.settings = { ...next };
    saveSettings(this.settings);
    this.input.setSensitivity(this.settings.sensitivity);
    this.input.setMYaw(this.settings.mYaw);
    this.camera.fov = tf2DesiredFovToVerticalFov(this.settings.fovDesired);
    this.camera.updateProjectionMatrix();
    this.viewmodel.setFov(this.settings.viewmodelFov);
    this.sound.applySettings(this.settings);
    this.hud.applySettings(this.settings);
    this.applyGraphicsQuality(this.settings.graphicsQuality);
  }

  private handleBeforeUnload = (e: BeforeUnloadEvent): void => {
    saveSettings(this.settings);
    if (this.mode === 'playing') {
      e.preventDefault();
      e.returnValue = '';
    }
  };

  private handlePageHide = (): void => {
    saveSettings(this.settings);
  };

  private handleVisibilityChange = (): void => {
    if (document.visibilityState === 'hidden') {
      saveSettings(this.settings);
      if (this.mode === 'playing') {
        this.pauseGame();
      }
    }
  };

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
    this.renderer.shadowMap.needsUpdate = true;

    if (shadowTypeChanged) {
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
      this.mode = 'paused';
      this.input.setGameplayActive(false);
      this.input.clearKeys();
      this.sound.setMuted(true);
    }
    this.wasPointerLocked = locked;
    this.hud.update(this.buildHudSnapshot());
  }

  private handleGlobalKeyDown = (e: KeyboardEvent): void => {
    if (!document.body.classList.contains('is-arena-active')) return;
    const activeTag = document.activeElement?.tagName;
    if (activeTag === 'INPUT' || activeTag === 'TEXTAREA' || activeTag === 'SELECT') return;
    const modalRoot = document.getElementById('hs-modal-root');
    const creditsModalRoot = document.getElementById('hs-credits-modal-root');
    if (
      (modalRoot && modalRoot.childElementCount > 0) ||
      (creditsModalRoot && creditsModalRoot.childElementCount > 0)
    ) {
      return;
    }

    if (e.code === 'F11' && !e.defaultPrevented) {
      e.preventDefault();
      if (!e.repeat) {
        toggleDocumentFullscreen();
      }
      return;
    }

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

    if (this.lastRafMs !== null) {
      const previousHz = this.refreshDetector.getDetectedHz();
      const wasDetected = this.refreshDetector.hasDetection();
      const detectedHz = this.refreshDetector.sample(nowMs - this.lastRafMs);
      const detected = this.refreshDetector.hasDetection();
      if (detectedHz !== previousHz || detected !== wasDetected) {
        this.hud.setDetectedRefreshRate(detectedHz, detected);
      }
    }
    this.lastRafMs = nowMs;
    if (!this.benchMode && (this.mode === 'playing' || this.mode === 'menu')) {
      if (!this.framePacer.shouldRender(nowMs, this.settings.refreshRate)) return;
    }
    const rawDt = (nowMs - this.lastFrameMs) / 1000;
    this.lastFrameMs = nowMs;
    const dt = this.benchMode ? 1 / 30 : Math.min(Math.max(rawDt, 0.0005), 0.05);
    this.elapsedSec += dt;

    this.fpsFrames++;
    this.fpsAccumSec += Math.min(Math.max(rawDt, 0), 1);
    if (this.fpsAccumSec >= FPS_SAMPLE_INTERVAL_SEC) {
      const instFps = this.fpsFrames / this.fpsAccumSec;
      this.fps = this.fps > 0 ? this.fps * 0.4 + instFps * 0.6 : instFps;
      this.fpsFrames = 0;
      this.fpsAccumSec = 0;
    }

    const frameStartMs = performance.now();
    if (this.mode === 'playing' && this.benchMode !== 'lineup' && this.benchMode !== 'showcase') {
      const simStartMs = performance.now();
      this.simAccumulator = Math.min(
        this.simAccumulator + dt,
        SIM_FIXED_DT * MAX_SIM_TICKS_PER_FRAME
      );
      this.didFireVolleyThisFrame = false;
      let ticks = 0;
      while (this.simAccumulator >= SIM_FIXED_DT && ticks < MAX_SIM_TICKS_PER_FRAME) {
        this.prevEyePos.copy(this.currEyePos);
        this.enemies.capturePrevTransforms();
        this.stepSimulation(SIM_FIXED_DT);
        if (this.benchMode) {
          this.enemies.holdBenchmarkFormation();
          this.hp = TF2.MAX_HP;
        }
        this.physics.getEyePosition(this.currEyePos);
        this.simAccumulator -= SIM_FIXED_DT;
        ticks++;
        if (this.mode !== 'playing') {
          this.simAccumulator = 0;
          break;
        }
      }
      const alpha =
        this.mode === 'playing'
          ? Math.max(0, Math.min(1, this.simAccumulator / SIM_FIXED_DT))
          : 1;
      this.updateRenderVisuals(dt, alpha);
      const simMs = performance.now() - simStartMs;
      if (this.benchMode) this.benchSimMs = simMs;
      this.simMsAvg = this.simMsAvg > 0 ? this.simMsAvg * 0.9 + simMs * 0.1 : simMs;
    } else if (this.mode === 'menu') {
      this.updateMenuCamera(dt);
    } else {
      this.sound.updateMinigun(dt, 'idle', 0);
    }

    let shouldRender = true;
    if (this.mode === 'paused' || this.mode === 'gameover') {
      if (nowMs - this.lastIdleRenderMs < IDLE_RENDER_INTERVAL_MS) {
        shouldRender = false;
      } else {
        this.lastIdleRenderMs = nowMs;
      }
    }
    if (shouldRender && !this.contextLost) {
      const renderStartMs = performance.now();
      if (this.benchMode) this.renderer.info.reset();
      this.renderer.clear();
      this.renderer.render(this.scene, this.camera);
      if (this.mode === 'playing' || this.mode === 'paused') {
        this.viewmodel.render(
          this.renderer,
          this.settings.drawViewmodel && this.benchMode !== 'lineup' && this.benchMode !== 'showcase'
        );
      }
      if (!this.laterWavesRequested && this.mode === 'playing' &&
          this.arenaAssetsSettled && this.waveOneAssetsSettled) {
        this.laterWavesRequested = true;
        setTimeout(prefetchLaterEnemyWaves, 0);
      }
      const renderMs = performance.now() - renderStartMs;
      if (this.benchMode) {
        this.benchRenderMs = renderMs;
        this.benchFrameMs = rawDt * 1000;
      }
      this.renderMsAvg = this.renderMsAvg > 0 ? this.renderMsAvg * 0.9 + renderMs * 0.1 : renderMs;
    }

    const totalFrameMs = performance.now() - frameStartMs;
    this.frameMsAvg = this.frameMsAvg > 0 ? this.frameMsAvg * 0.9 + totalFrameMs * 0.1 : totalFrameMs;
    const snapshot = this.buildHudSnapshot();
    const perf = {
      fps: Math.round(this.fps),
      frameMs: Math.round(this.frameMsAvg * 100) / 100,
      simMs: Math.round(this.simMsAvg * 100) / 100,
      renderMs: Math.round(this.renderMsAvg * 100) / 100,
      detectedHz: snapshot.detectedRefreshHz,
      refreshCap: snapshot.targetRefreshHz,
    };
    (window as Window & { __heavysimPerf?: typeof perf }).__heavysimPerf = perf;

    this.hud.update(snapshot);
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

  private stepSimulation(dt: number): void {
    this.runDurationSec += dt;
    const inputState = this.input.getState();
    const yaw = this.input.getYaw();
    const pitch = this.input.getPitch();

    const moveEvents = this.physics.update(
      dt,
      {
        forward: inputState.forward,
        right: inputState.right,
        jumpHeld: inputState.jumpHeld,
        jumpPressed: inputState.jumpPressed,
        crouch: inputState.crouch,
        walk: inputState.walk,
      },
      yaw,
      this.minigun.isRevved(),
      this.arena.colliders,
      this.minigun.canStartJumpRev()
    );
    this.input.consumeJumpPressed();

    const playerHullHeight = this.physics.isCrouching
      ? TF2.PLAYER_CROUCH_HEIGHT
      : TF2.PLAYER_STAND_HEIGHT;
    this.enemies.resolvePlayerAgainstEnemies(
      this.physics.pos,
      this.physics.vel,
      playerHullHeight,
      this.arena.colliders
    );

    if (moveEvents.landed) {
      this.addCameraTrauma(Math.min(0.24, moveEvents.landSpeed / 1200));
    }
    if (this.minigun.state === 'firing') {
      this.cameraTrauma = Math.max(this.cameraTrauma, 0.14);
    }
    this.cameraTrauma = Math.max(0, this.cameraTrauma - TRAUMA_DECAY_PER_SEC * dt);

    this.physics.getEyePosition(this.tmpEyePos);
    this.camera.position.copy(this.tmpEyePos);
    this.camera.rotation.set(pitch, yaw, 0, 'YXZ');
    this.camera.updateMatrixWorld();

    const didFireVolley = this.minigun.update(
      dt,
      this.benchMode === 'combat' || inputState.fire,
      inputState.altFire,
      (spreadRatio, rampProgress) => this.fireMinigunVolley(spreadRatio, rampProgress)
    );
    if (didFireVolley) {
      this.didFireVolleyThisFrame = true;
    }

    this.checkMedkitPickups();

    if (this.hp > TF2.MAX_HP) {
      this.hp = Math.max(TF2.MAX_HP, this.hp - TF2.OVERHEAL_DECAY_PER_SEC * dt);
    }

    this.tmpEuler.set(pitch, yaw, 0, 'YXZ');
    this.tmpQuat.setFromEuler(this.tmpEuler);
    this.tmpForward.set(0, 0, -1).applyQuaternion(this.tmpQuat).normalize();

    this.enemies.update(
      dt,
      this.physics.pos,
      this.tmpEyePos,
      this.arena.colliders,
      this.arena.enemySpawns,
      this.enemyCallbacks,
      this.tmpForward,
      playerHullHeight,
      this.physics.vel
    );

    this.healFlash = Math.max(0, this.healFlash - dt * 2.8);
    this.hitmarkerAlpha = Math.max(0, this.hitmarkerAlpha - dt * 5.0);
    this.killmarkerAlpha = Math.max(0, this.killmarkerAlpha - dt * 3.0);

    const nowSec = this.elapsedSec;
    if (this.killfeed.length > 0) {
      this.killfeed = this.killfeed.filter((k) => nowSec - k.timestamp < KILLFEED_LIFETIME_SEC);
    }

    for (let i = this.damageIndicators.length - 1; i >= 0; i--) {
      const ind = this.damageIndicators[i];
      ind.age += dt;
      if (ind.age >= ind.maxAge) {
        this.damageIndicators.splice(i, 1);
      }
    }

    const cutoff = this.elapsedSec - DPS_WINDOW_SEC;
    while (this.recentDamageSamples.length > 0 && this.recentDamageSamples[0].time < cutoff) {
      this.recentDamageSamples.shift();
    }
  }

  private updateRenderVisuals(dt: number, alpha: number): void {
    const yaw = this.input.getYaw();
    const pitch = this.input.getPitch();

    let shakePitch = 0;
    let shakeYaw = 0;
    let shakeRoll = 0;
    if (this.settings.screenShake && this.cameraTrauma > 0.001) {
      const shake = this.cameraTrauma * this.cameraTrauma;
      const t = this.elapsedSec * 24;
      shakePitch = smoothNoise1D(t, 1) * 0.026 * shake;
      shakeYaw = smoothNoise1D(t, 2) * 0.018 * shake;
      shakeRoll = smoothNoise1D(t, 3) * 0.03 * shake;
    }

    this.interpEyePos.lerpVectors(this.prevEyePos, this.currEyePos, alpha);
    this.camera.position.copy(this.interpEyePos);
    this.camera.rotation.set(pitch + shakePitch, yaw + shakeYaw, shakeRoll, 'YXZ');
    this.camera.updateMatrixWorld();

    this.enemies.interpolateVisuals(alpha, dt, this.interpEyePos);
    this.arena.update(dt, this.elapsedSec);

    const moveSpeedRatio = Math.min(1, this.physics.getHorizontalSpeed() / TF2.SPEED_WALK);
    this.viewmodel.update(
      dt,
      this.minigun.state,
      this.minigun.spinProgress,
      this.minigun.barrelAngle,
      this.minigun.muzzleFlashAlpha,
      moveSpeedRatio,
      this.physics.isGrounded,
      this.didFireVolleyThisFrame
    );
    this.sound.updateMinigun(dt, this.minigun.state, this.minigun.spinProgress);
    this.effects.update(dt);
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

      const worldHit = raycastWorldSim(
        this.tmpEyePos.x,
        this.tmpEyePos.y,
        this.tmpEyePos.z,
        this.tmpBulletDir.x,
        this.tmpBulletDir.y,
        this.tmpBulletDir.z,
        TF2.MINIGUN_MAX_RANGE,
        this.arena.colliders,
        true,
        this.tmpWorldHit
      );
      const wallDist = worldHit ? this.tmpWorldHit.dist : TF2.MINIGUN_MAX_RANGE;

      const hit = this.enemies.raycastBullet(
        this.tmpEyePos,
        this.tmpBulletDir,
        wallDist,
        (distHU) => computeMinigunBulletDamage(distHU, rampProgress),
        28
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
          this.score += Math.round(
            hit.enemyClass === 'heavy'
              ? 260
              : hit.enemyClass === 'medic'
                ? 185
                : hit.enemyClass === 'soldier'
                  ? 175
                  : hit.enemyClass === 'demoman'
                    ? 160
                    : hit.enemyClass === 'pyro'
                      ? 150
                      : 100
          );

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
        if (worldHit && wallDist < TF2.MINIGUN_MAX_RANGE) {
          this.tmpImpactNormal.set(this.tmpWorldHit.nx, this.tmpWorldHit.ny, this.tmpWorldHit.nz);
          this.effects.addImpact(this.tmpImpactPos, false, this.tmpImpactNormal);
          if (b % 2 === 0) {
            this.effects.addImpactDecal(this.tmpImpactPos, this.tmpImpactNormal);
          }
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

  private addCameraTrauma(delta: number): void {
    if (!this.settings.screenShake || delta <= 0) return;
    this.cameraTrauma = Math.min(1, this.cameraTrauma + delta);
  }

  private handlePlayerDamaged(amount: number, sourcePos: THREE.Vector3, _attackerName: string): void {
    if (this.mode !== 'playing' || amount <= 0) return;

    this.hp = Math.max(0, this.hp - amount);
    this.sound.playPlayerHurt(amount);
    this.addCameraTrauma(Math.min(0.62, 0.16 + amount / 90));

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
    this.input.setGameplayActive(false);
    this.input.clearKeys();
    this.sound.setMuted(true);
    if (this.input.isLocked()) {
      this.input.exitLock();
    }
    const snap = this.buildHudSnapshot();
    this.hud.update(snap);
    if (!this.runSubmitted) {
      this.runSubmitted = true;
      void this.autoSubmitFinishedRun({
        wave: snap.wave,
        kills: snap.kills,
        score: Math.round(snap.score),
        totalDamage: Math.round(snap.totalDamage),
        shotsFired: snap.shotsFired,
        shotsHit: snap.shotsHit,
        bestStreak: snap.bestStreak,
        durationSec: Math.round(this.runDurationSec * 10) / 10,
        checkpoints: this.runWaveCheckpoints.slice(),
      });
    }
  }

  private async autoSubmitFinishedRun(payload: {
    wave: number;
    kills: number;
    score: number;
    totalDamage: number;
    shotsFired: number;
    shotsHit: number;
    bestStreak: number;
    durationSec: number;
    checkpoints: WaveCheckpoint[];
  }): Promise<void> {
    this.hud.setGameOverSubmissionState({
      state: 'submitting',
      message: 'Auto-submitting run to global leaderboard...',
    });
    try {
      let session = this.runSessionPromise ? await this.runSessionPromise : null;
      if (!session) {
        session = await startRunSession();
      }
      if (!session) {
        this.hud.setGameOverSubmissionState({
          state: 'error',
          message: 'Offline — leaderboard service unavailable for this run.',
        });
        return;
      }
      const res = await submitCompletedRun(session, payload);
      if (res.trustStatus === 'verified') {
        const rankText =
          res.rank && res.totalVerifiedPlayers > 0
            ? `Ranked #${res.rank} of ${res.totalVerifiedPlayers}`
            : 'Verified on leaderboard';
        this.hud.setGameOverSubmissionState({
          state: 'submitted',
          message: `Auto-submitted as ${res.playerName} · ${rankText}`,
          rank: res.rank,
          totalPlayers: res.totalVerifiedPlayers,
          isPersonalBest: res.isPersonalBest,
          playerName: res.playerName,
          isAccount: res.isAccount,
        });
      } else {
        this.hud.setGameOverSubmissionState({
          state: 'flagged',
          message: `Run recorded for review (${res.playerName}).`,
          playerName: res.playerName,
          isAccount: res.isAccount,
        });
      }
    } catch (err: unknown) {
      this.hud.setGameOverSubmissionState({
        state: 'error',
        message:
          err instanceof Error
            ? `Score could not submit: ${err.message}`
            : 'Score could not submit right now.',
      });
    }
  }

  private computeRecentDps(): number {
    if (this.recentDamageSamples.length === 0) return 0;
    let sum = 0;
    for (let i = 0; i < this.recentDamageSamples.length; i++) {
      sum += this.recentDamageSamples[i].amount;
    }
    return sum / DPS_WINDOW_SEC;
  }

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
    s.detectedRefreshHz = this.refreshDetector.getDetectedHz();
    s.targetRefreshHz = effectiveRefreshCapHz(this.settings.refreshRate, s.detectedRefreshHz);
    s.frameMs = this.frameMsAvg;
    s.simMs = this.simMsAvg;
    s.renderMs = this.renderMsAvg;
    s.pointerLocked = this.input.isLocked();
    s.hitmarkerAlpha = this.hitmarkerAlpha;
    s.killmarkerAlpha = this.killmarkerAlpha;
    s.killfeed = this.killfeed;
    s.damageIndicators = this.damageIndicators;
    return s;
  }
  private readonly handleContextLost = (event: Event): void => {
    event.preventDefault();
    this.contextLost = true;
    this.pauseGame();
    this.hud.showWaveBanner('GRAPHICS CONTEXT PAUSED', 'WAITING FOR BROWSER WEBGL RECOVERY');
  };

  private readonly handleContextRestored = (): void => {
    this.contextLost = false;
    this.handleResize();
    this.renderer.shadowMap.needsUpdate = true;
    this.hud.showWaveBanner('GRAPHICS RESTORED', 'CLICK RESUME TO CONTINUE');
  };

  public dispose(): void {
    this.disposed = true;
    cancelAnimationFrame(this.rafId);
    window.removeEventListener('resize', this.handleResize);
    window.removeEventListener('keydown', this.handleGlobalKeyDown);
    window.removeEventListener('beforeunload', this.handleBeforeUnload);
    window.removeEventListener('pagehide', this.handlePageHide);
    document.removeEventListener('visibilitychange', this.handleVisibilityChange);
    this.canvas.removeEventListener('mousedown', this.handleCanvasMouseDown);
    this.canvas.removeEventListener('webglcontextlost', this.handleContextLost, false);
    this.canvas.removeEventListener('webglcontextrestored', this.handleContextRestored, false);
    this.input.dispose();
    this.viewmodel.dispose();
    this.sound.dispose();
    this.enemies.dispose();
    this.effects.dispose();
    this.arena.dispose?.();
    this.hud.dispose();
    this.renderer.dispose();
  }
}
