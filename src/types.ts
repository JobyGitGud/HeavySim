import type * as THREE from 'three';
import type { RefreshRateSetting } from './engine/refreshRate';
export type { RefreshRateSetting } from './engine/refreshRate';

export type CrosshairStyle = 'cross' | 'dot' | 'circle-dot' | 'tf2-classic';

export type GraphicsQuality = 'fast' | 'balanced' | 'high';

export interface GameSettings {
  sensitivity: number;
  mYaw: number;
  mouseDpi: number;
  fovDesired: number;
  viewmodelFov: number;
  drawViewmodel: boolean;
  masterVolume: number;
  minigunVolume: number;
  hitsoundEnabled: boolean;
  hitsoundVolume: number;
  deathSoundEnabled: boolean;
  deathSoundVolume: number;
  crosshairStyle: CrosshairStyle;
  crosshairColor: string;
  crosshairSize: number;
  showHitmarker: boolean;
  combatTextBatching: boolean;
  screenShake: boolean;
  graphicsQuality: GraphicsQuality;
  refreshRate: RefreshRateSetting;
}

export const DEFAULT_SETTINGS: GameSettings = {
  sensitivity: 1.75,
  mYaw: 0.022,
  mouseDpi: 800,
  fovDesired: 90,
  viewmodelFov: 70,
  drawViewmodel: true,
  masterVolume: 0.35,
  minigunVolume: 0.35,
  hitsoundEnabled: true,
  hitsoundVolume: 0.45,
  deathSoundEnabled: true,
  deathSoundVolume: 0.6,
  crosshairStyle: 'tf2-classic',
  crosshairColor: '#5dff7b',
  crosshairSize: 1.0,
  showHitmarker: true,
  combatTextBatching: true,
  screenShake: true,
  graphicsQuality: 'balanced',
  refreshRate: 'auto',
};

// === Map Geometry & Colliders ===

export interface AABBCollider {
  kind: 'box';
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
  minZ: number;
  maxZ: number;
  tag?: string;
}

/**
 * Axis-aligned walkable ramp prism.
 * Height interpolates linearly along `axis` from `lowPos -> lowY` to `highPos -> highY`.
 */
export interface RampCollider {
  kind: 'ramp';
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
  baseY: number;
  lowY: number;
  highY: number;
  /** Direction pointing uphill */
  uphillDir: '+x' | '-x' | '+z' | '-z';
  tag?: string;
}

export type MapCollider = AABBCollider | RampCollider;

export interface SpawnPoint {
  x: number;
  y: number;
  z: number;
  facingYaw: number;
}

export interface MedkitPad {
  id: string;
  x: number;
  y: number;
  z: number;
  available: boolean;
  cooldownRemaining: number;
  mesh: THREE.Object3D;
  ringMesh: THREE.Mesh;
}

export interface ArenaMap {
  root: THREE.Group;
  colliders: MapCollider[];
  raycastMeshes: THREE.Object3D[];
  playerSpawn: SpawnPoint;
  enemySpawns: SpawnPoint[];
  medkits: MedkitPad[];
  update(dt: number, elapsed: number): void;
  setShadowQuality?(quality: GraphicsQuality): void;
  waitForDecalsReady?(): Promise<void>;
  dispose?(): void;
}

// === Enemies ===

export type EnemyClassId = 'scout' | 'soldier' | 'pyro' | 'demoman' | 'heavy' | 'medic';

export type EnemyWeaponSlot = 'primary' | 'secondary' | 'melee';

export interface EnemyClassSpec {
  id: EnemyClassId;
  displayName: string;
  maxHp: number;
  moveSpeed: number; // HU/s
  height: number; // HU (72-82)
  radius: number; // Hitbox horizontal radius HU
  scoreValue: number;
  accentColor: number;
}

export interface BulletHitResult {
  enemyId: number;
  enemyClass: EnemyClassId;
  enemyName: string;
  point: THREE.Vector3;
  distance: number;
  damage: number;
  killed: boolean;
  enemyHeadPos: THREE.Vector3;
}

export interface PlayerDamageEvent {
  amount: number;
  sourcePos: THREE.Vector3;
  attackerName: string;
}

// === HUD & Stats ===

export interface KillfeedEntry {
  id: number;
  killer: string;
  victim: string;
  weapon: string;
  timestamp: number;
}

export interface DamageNumberItem {
  id: number;
  enemyId: number;
  amount: number;
  worldPos: THREE.Vector3;
  age: number;
  maxAge: number;
}

export interface DamageIndicator {
  id: number;
  angleRad: number; // Relative to player facing (0 = front, PI = behind, +PI/2 = right)
  age: number;
  maxAge: number;
  intensity: number;
}

export type MinigunState = 'idle' | 'spinning_up' | 'spun_up' | 'firing' | 'spinning_down';

export type GameModeState = 'menu' | 'playing' | 'paused' | 'gameover';

export interface HudSnapshot {
  mode: GameModeState;
  hp: number;
  maxHp: number;
  overhealCap: number;
  healFlash: number; // 0..1 recent heal-on-hit pulse
  minigunState: MinigunState;
  spinProgress: number; // 0..1
  rampProgress: number; // 0..1 (accuracy/dmg ramp-up)
  speedHU: number;
  isCrouching: boolean;
  isGrounded: boolean;
  wave: number;
  waveState: 'active' | 'intermission';
  waveIntermissionSec: number;
  enemiesRemaining: number;
  enemiesAlive: number;
  kills: number;
  killstreak: number;
  bestStreak: number;
  score: number;
  totalDamage: number;
  shotsFired: number;
  shotsHit: number;
  accuracyPct: number;
  recentDps: number;
  rawInputActive: boolean;
  fps: number;
  detectedRefreshHz?: number;
  targetRefreshHz?: number;
  frameMs?: number;
  simMs?: number;
  renderMs?: number;
  pointerLocked: boolean;
  hitmarkerAlpha: number;
  killmarkerAlpha: number;
  killfeed: KillfeedEntry[];
  damageIndicators: DamageIndicator[];
}

export interface DemoHeader {
  demoFormat: number;
  simVersion: string;
  mapVersion: string;
  seed: number;
  tickRate: number;
  createdAtMs: number;
  runId?: string;
  playerName?: string;
}

export interface DemoTickInput {
  buttons: number;
  yaw: number;
  pitch: number;
}

export interface DemoCheckpoint {
  tick: number;
  stateHash: number;
  wave: number;
  kills: number;
  hp: number;
  posX: number;
  posY: number;
  posZ: number;
}

export interface DemoArchive {
  header: DemoHeader;
  tickCount: number;
  buttons: Uint16Array;
  yawMicroRad: Int32Array;
  pitchMicroRad: Int32Array;
  checkpoints: DemoCheckpoint[];
  rollingHash: number;
}
