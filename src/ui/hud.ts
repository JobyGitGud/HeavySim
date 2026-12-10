import * as THREE from 'three';
import { TF2, tf2DesiredFovToVerticalFov } from '../constants/tf2';
import type {
  CrosshairStyle,
  DamageNumberItem,
  GameModeState,
  GameSettings,
  GraphicsQuality,
  HudSnapshot,
  KillfeedEntry,
  MinigunState,
} from '../types';
import { computeFpsStatusLevel, SELECTABLE_REFRESH_RATES } from '../engine/refreshRate';
import { readRefreshRate, sanitizeSettings } from './settingsStore';
import {
  getCachedMe,
  loadSavedCallsign,
  onAuthChanged,
  updateDisplayName,
} from '../services/leaderboardApi';

export interface GameOverSubmissionView {
  state: 'idle' | 'submitting' | 'submitted' | 'flagged' | 'error';
  message: string;
  rank?: number | null;
  totalPlayers?: number;
  isPersonalBest?: boolean;
  playerName?: string;
  isAccount?: boolean;
}

export interface HudCallbacks {
  onPlay: () => void;
  onResume: () => void;
  onRestart: () => void;
  onSettingsChange: (settings: GameSettings) => void;
  onReturnToLanding?: () => void;
  onViewLeaderboard?: () => void;
  onOpenAccountModal?: () => void;
  onOpenCreditsModal?: () => void;
}

interface KillfeedSlot {
  row: HTMLDivElement;
  killer: HTMLSpanElement;
  victim: HTMLSpanElement;
  lastId: number;
  visible: boolean;
}

interface DamageNumberSlot {
  el: HTMLSpanElement;
  active: boolean;
  lastText: string;
  isBig: boolean;
  lastOpacity: string;
  lastTransform: string;
}

interface DamageArcSlot {
  el: HTMLDivElement;
  active: boolean;
  lastOpacity: string;
  lastTransform: string;
}

const SENS_PRESETS = [1.0, 1.5, 1.75, 2.0] as const;
const DPI_PRESETS = [400, 800, 1600, 3200] as const;

const GRAPHICS_QUALITY_OPTIONS: ReadonlyArray<{ id: GraphicsQuality; label: string; hint: string }> = [
  { id: 'fast', label: 'Fast', hint: 'Max FPS: native res, shadows off' },
  { id: 'balanced', label: 'Balanced', hint: 'Default: 1.25x res, 1K soft-edge shadows' },
  { id: 'high', label: 'High', hint: 'Sharpest: 1.5x res, 2K soft shadows' },
];

const CROSSHAIR_STYLES: ReadonlyArray<{ id: CrosshairStyle; label: string }> = [
  { id: 'tf2-classic', label: 'Classic Bracket' },
  { id: 'cross', label: 'Cross' },
  { id: 'dot', label: 'Dot' },
  { id: 'circle-dot', label: 'Circle+Dot' },
];

const CROSSHAIR_SWATCHES = [
  { color: '#5dff7b', name: 'Arcade Green' },
  { color: '#5ce1e6', name: 'Overheal Cyan' },
  { color: '#ffe44d', name: 'Combat Gold' },
  { color: '#ffffff', name: 'Crisp White' },
  { color: '#ff5cf4', name: 'Magenta' },
  { color: '#ff4d4d', name: 'RED' },
] as const;

const MINIGUN_SVG = `
<svg viewBox="0 0 64 26" fill="currentColor" aria-hidden="true">
  <path d="M5 10h9v-4h13v4h4v2h27v2H31v2h27v2H31v2h24v2H31v1h-5v-2h-7c-1.5 3-4 4.5-7 4.5S6.5 24 5.5 21H3v-5h2v-6zm11-2v2h9V8h-9z"/>
  <rect x="44" y="10" width="3" height="12" rx="1"/>
  <rect x="55" y="10" width="3" height="12" rx="1"/>
</svg>
`;

const DAMAGE_ARC_SVG = `
<svg viewBox="0 0 260 260" fill="none" aria-hidden="true">
  <path d="M 88 20 A 116 116 0 0 1 172 20" stroke="#ef3b2d" stroke-width="11" stroke-linecap="round"/>
  <path d="M 98 24 A 110 110 0 0 1 162 24" stroke="#ff9a8a" stroke-width="3.5" stroke-linecap="round" opacity="0.85"/>
</svg>
`;

const HITMARKER_WHITE_SVG = `
<svg viewBox="0 0 42 42" fill="none" aria-hidden="true">
  <g stroke="#ffffff" stroke-width="2.4" stroke-linecap="round">
    <line x1="9" y1="9" x2="16" y2="16"/>
    <line x1="33" y1="9" x2="26" y2="16"/>
    <line x1="9" y1="33" x2="16" y2="26"/>
    <line x1="33" y1="33" x2="26" y2="26"/>
  </g>
</svg>
`;

const HITMARKER_KILL_SVG = `
<svg viewBox="0 0 52 52" fill="none" aria-hidden="true">
  <g stroke="#f2c14e" stroke-width="3.2" stroke-linecap="round">
    <line x1="9" y1="9" x2="19" y2="19"/>
    <line x1="43" y1="9" x2="33" y2="19"/>
    <line x1="9" y1="43" x2="19" y2="33"/>
    <line x1="43" y1="43" x2="33" y2="33"/>
  </g>
</svg>
`;

function getCrosshairSvg(style: CrosshairStyle): string {
  switch (style) {
    case 'dot':
      return `<svg viewBox="0 0 48 48" fill="none" aria-hidden="true">
        <circle cx="24" cy="24" r="2.7" fill="currentColor"/>
      </svg>`;
    case 'cross':
      return `<svg viewBox="0 0 48 48" fill="none" aria-hidden="true">
        <g stroke="currentColor" stroke-width="2.2" stroke-linecap="square">
          <line x1="24" y1="11" x2="24" y2="19"/>
          <line x1="24" y1="29" x2="24" y2="37"/>
          <line x1="11" y1="24" x2="19" y2="24"/>
          <line x1="29" y1="24" x2="37" y2="24"/>
        </g>
      </svg>`;
    case 'circle-dot':
      return `<svg viewBox="0 0 48 48" fill="none" aria-hidden="true">
        <circle cx="24" cy="24" r="10.5" stroke="currentColor" stroke-width="1.9" opacity="0.9"/>
        <circle cx="24" cy="24" r="2.1" fill="currentColor"/>
      </svg>`;
    case 'tf2-classic':
    default:
      return `<svg viewBox="0 0 48 48" fill="none" aria-hidden="true">
        <path d="M 15.5 16.5 A 11.5 11.5 0 0 0 15.5 31.5" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" opacity="0.88"/>
        <path d="M 32.5 16.5 A 11.5 11.5 0 0 1 32.5 31.5" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" opacity="0.88"/>
        <g stroke="currentColor" stroke-width="1.8" stroke-linecap="round">
          <line x1="24" y1="9" x2="24" y2="15"/>
          <line x1="24" y1="33" x2="24" y2="39"/>
          <line x1="9" y1="24" x2="13.5" y2="24"/>
          <line x1="34.5" y1="24" x2="39" y2="24"/>
        </g>
        <circle cx="24" cy="24" r="1.9" fill="currentColor"/>
      </svg>`;
  }
}

function computeCmPer360(sensitivity: number, mYaw: number, dpi: number): number {
  const safeSens = Math.max(0.01, sensitivity);
  const safeYaw = Math.max(0.001, mYaw);
  const safeDpi = Math.max(100, dpi);
  const countsPer360 = 360 / (safeSens * safeYaw);
  return (countsPer360 / safeDpi) * 2.54;
}

function computeHorizontalFov16x9(verticalFovDeg: number): number {
  const vRad = (verticalFovDeg * Math.PI) / 180;
  return (2 * Math.atan(Math.tan(vRad / 2) * (16 / 9)) * 180) / Math.PI;
}

function formatMinigunStateLabel(state: MinigunState): string {
  switch (state) {
    case 'spinning_up':
      return 'SPINNING UP';
    case 'spun_up':
      return 'SPUN UP';
    case 'firing':
      return 'FIRING';
    case 'spinning_down':
      return 'SPINNING DOWN';
    case 'idle':
    default:
      return 'READY';
  }
}

export class HudController {
  private readonly root: HTMLElement;
  private readonly callbacks: HudCallbacks;
  private settings: GameSettings;
  private readonly projVec = new THREE.Vector3();
  private readonly cleanupFns: Array<() => void> = [];
  private bannerTimeout: number | null = null;

  // Gameplay HUD elements
  private gameplayEl!: HTMLDivElement;
  private dmgLayerEl!: HTMLDivElement;
  private crosshairEl!: HTMLDivElement;
  private hitmarkerEl!: HTMLDivElement;
  private killmarkerEl!: HTMLDivElement;
  private waveBannerEl!: HTMLDivElement;
  private waveBannerTitleEl!: HTMLDivElement;
  private waveBannerSubEl!: HTMLDivElement;

  // Top-center stats
  private waveValEl!: HTMLSpanElement;
  private enemiesValEl!: HTMLSpanElement;
  private scoreValEl!: HTMLSpanElement;
  private streakValEl!: HTMLSpanElement;
  private accValEl!: HTMLSpanElement;
  private dpsValEl!: HTMLSpanElement;
  private topRawPillEl!: HTMLSpanElement;
  private fpsValEl!: HTMLSpanElement;
  private gfxBtns: HTMLButtonElement[] = [];
  private gfxHintEl!: HTMLElement;
  private refreshButtons: HTMLButtonElement[] = [];
  private refreshReadout!: HTMLElement;
  private refreshHint!: HTMLElement;
  private detectedHz = 60;
  private refreshDetected = false;

  // Bottom-left Health
  private hpPanelEl!: HTMLDivElement;
  private hpCrossFillEl!: HTMLDivElement;
  private hpHealPlusEl!: HTMLDivElement;
  private hpNumEl!: HTMLSpanElement;
  private hpMaxEl!: HTMLSpanElement;
  private hpSpeedEl!: HTMLSpanElement;
  private hpCrouchEl!: HTMLSpanElement;

  // Bottom-right Weapon / Spin / Ramp
  private ammoCardEl!: HTMLDivElement;
  private spinStateEl!: HTMLSpanElement;
  private spinPctEl!: HTMLSpanElement;
  private rampPctEl!: HTMLSpanElement;
  private spinFillEl!: HTMLDivElement;
  private rampFillEl!: HTMLDivElement;

  // Pooled dynamic elements
  private readonly killfeedSlots: KillfeedSlot[] = [];
  private readonly dmgNumSlots: DamageNumberSlot[] = [];
  private readonly dmgArcSlots: DamageArcSlot[] = [];

  // Overlays
  private menuOverlayEl!: HTMLDivElement;
  private menuKickerEl!: HTMLSpanElement;
  private menuNameFormEl!: HTMLFormElement;
  private menuNameInputEl!: HTMLInputElement;
  private menuNameSaveBtnEl!: HTMLButtonElement;
  private menuNameHintEl!: HTMLSpanElement;
  private btnPlayEl!: HTMLButtonElement;
  private btnResumeEl!: HTMLButtonElement;
  private btnRestartEl!: HTMLButtonElement;
  private btnHomeEl!: HTMLButtonElement;
  private btnCreditsEl!: HTMLButtonElement;

  private gameoverOverlayEl!: HTMLDivElement;
  private goWaveEl!: HTMLSpanElement;
  private goKillsEl!: HTMLSpanElement;
  private goAccEl!: HTMLSpanElement;
  private goDamageEl!: HTMLSpanElement;
  private goStreakEl!: HTMLSpanElement;
  private goScoreEl!: HTMLSpanElement;
  private goLbBannerEl!: HTMLDivElement;
  private goLbStatusEl!: HTMLSpanElement;
  private goLbBadgeEl!: HTMLSpanElement;
  private goIdentityBoxEl!: HTMLDivElement;
  private goNameFormEl!: HTMLFormElement;
  private goNameInputEl!: HTMLInputElement;
  private goNameSaveBtnEl!: HTMLButtonElement;
  private goNameHintEl!: HTMLDivElement;
  private btnGoAccountEl!: HTMLButtonElement;
  private btnGoLeaderboardEl!: HTMLButtonElement;
  private btnPlayAgainEl!: HTMLButtonElement;

  // Settings Controls
  private sensSliderEl!: HTMLInputElement;
  private sensInputEl!: HTMLInputElement;
  private sensPresetBtns: HTMLButtonElement[] = [];
  private mYawInputEl!: HTMLInputElement;
  private mYawResetBtn!: HTMLButtonElement;
  private dpiPresetBtns: HTMLButtonElement[] = [];
  private aimCm360El!: HTMLElement;
  private aimDpiLabelEl!: HTMLElement;
  private menuRawBadgeEl!: HTMLSpanElement;

  private fovSliderEl!: HTMLInputElement;
  private fovReadoutEl!: HTMLSpanElement;
  private vmFovSliderEl!: HTMLInputElement;
  private vmFovReadoutEl!: HTMLSpanElement;
  private drawVmCheckEl!: HTMLInputElement;
  private batchTextCheckEl!: HTMLInputElement;
  private screenShakeCheckEl!: HTMLInputElement;

  private chStyleBtns: HTMLButtonElement[] = [];
  private chSwatchBtns: HTMLButtonElement[] = [];
  private chSizeSliderEl!: HTMLInputElement;
  private chSizeReadoutEl!: HTMLSpanElement;
  private chPreviewEl!: HTMLDivElement;
  private showHitmarkerCheckEl!: HTMLInputElement;

  private masterVolSliderEl!: HTMLInputElement;
  private masterVolReadoutEl!: HTMLSpanElement;
  private minigunVolSliderEl!: HTMLInputElement;
  private minigunVolReadoutEl!: HTMLSpanElement;
  private hitsoundToggleEl!: HTMLInputElement;
  private hitsoundVolSliderEl!: HTMLInputElement;
  private hitsoundVolReadoutEl!: HTMLSpanElement;
  private deathSoundToggleEl!: HTMLInputElement;
  private deathSoundVolSliderEl!: HTMLInputElement;
  private deathSoundVolReadoutEl!: HTMLSpanElement;

  // Cached state to avoid redundant DOM writes
  private lastMode: GameModeState | null = null;
  private lastHp = -1;
  private lastMaxHp = -1;
  private lastLowHp = false;
  private lastOverheal = false;
  private lastSpeed = -1;
  private lastCrouch = false;
  private lastMinigunState: MinigunState | null = null;
  private lastSpinPct = -1;
  private lastRampPct = -1;
  private lastWaveText = '';
  private lastEnemies = -1;
  private lastScore = -1;
  private lastStreak = -1;
  private lastAccText = '';
  private lastDps = -1;
  private lastRawKey = '';
  private lastFps = -1;
  private lastTargetHz = -1;
  private lastFpsLevel = 0;
  private lastHpFill = '';
  private lastHealOpacity = '';
  private lastHealTransform = '';
  private lastSpinFill = '';
  private lastRampFill = '';
  private lastHitOpacity = '';
  private lastHitTransform = '';
  private lastKillOpacity = '';
  private lastKillTransform = '';
  private lastGameoverKey = '';
  private lastCrosshairStyle: CrosshairStyle | null = null;

  constructor(root: HTMLElement, initialSettings: GameSettings, callbacks: HudCallbacks) {
    this.root = root;
    this.callbacks = callbacks;
    this.settings = sanitizeSettings(initialSettings);

    this.buildDom();
    this.bindEvents();
    this.applySettings(this.settings);
  }

  private buildDom(): void {
    const presetButtonsHtml = SENS_PRESETS.map(
      (val) =>
        `<button type="button" class="preset-btn" data-sens-preset="${val}">${val.toFixed(val % 0.5 === 0 ? 1 : 2)}</button>`
    ).join('');

    const dpiButtonsHtml = DPI_PRESETS.map(
      (val) => `<button type="button" class="preset-btn" data-dpi-preset="${val}">${val}</button>`
    ).join('');

    const styleButtonsHtml = CROSSHAIR_STYLES.map(
      (s) =>
        `<button type="button" class="ch-style-btn" data-ch-style="${s.id}">${s.label}</button>`
    ).join('');

    const gfxButtonsHtml = GRAPHICS_QUALITY_OPTIONS.map(
      (g) =>
        `<button type="button" class="ch-style-btn" data-gfx-quality="${g.id}" title="${g.hint}">${g.label}</button>`
    ).join('');

    const refreshButtonsHtml = ['auto', ...SELECTABLE_REFRESH_RATES].map(rate =>
      `<button type="button" class="ch-style-btn" data-refresh-rate="${rate}">${rate === 'auto' ? 'Auto' : `${rate} Hz`}</button>`
    ).join('');

    const swatchesHtml = CROSSHAIR_SWATCHES.map(
      (s) =>
        `<button type="button" class="ch-swatch" data-ch-color="${s.color}" title="${s.name}" style="background:${s.color}"></button>`
    ).join('');

    this.root.innerHTML = `
      <div class="hud-gameplay is-hidden" data-el="gameplay">
        <div class="hud-dmg-layer" data-el="dmg-layer"></div>

        <div class="hud-top-center">
          <div class="hud-wave-bar">
            <div class="hud-stat-cell is-wave">
              <span class="hud-stat-label">Wave</span>
              <span class="hud-stat-value" data-el="wave-val">1</span>
            </div>
            <div class="hud-stat-cell">
              <span class="hud-stat-label">Enemies</span>
              <span class="hud-stat-value" data-el="enemies-val">0</span>
            </div>
            <div class="hud-stat-cell">
              <span class="hud-stat-label">Score</span>
              <span class="hud-stat-value" data-el="score-val">0</span>
            </div>
            <div class="hud-stat-cell">
              <span class="hud-stat-label">Streak</span>
              <span class="hud-stat-value" data-el="streak-val">0</span>
            </div>
          </div>

          <div class="hud-telemetry-bar">
            <div class="hud-telemetry-item">
              <span class="hud-telemetry-label">FPS</span>
              <span class="hud-telemetry-val is-fps" data-el="fps-val">--</span>
            </div>
            <span class="hud-telemetry-sep"></span>
            <div class="hud-telemetry-item">
              <span class="hud-telemetry-label">Acc</span>
              <span class="hud-telemetry-val is-acc" data-el="acc-val">0.0%</span>
            </div>
            <span class="hud-telemetry-sep"></span>
            <div class="hud-telemetry-item">
              <span class="hud-telemetry-label">DPS</span>
              <span class="hud-telemetry-val is-dps" data-el="dps-val">0</span>
            </div>
            <span class="hud-telemetry-sep"></span>
            <span class="hud-raw-pill" data-el="top-raw-pill">RAW INPUT</span>
          </div>
        </div>

        <div class="hud-killfeed" data-el="killfeed"></div>

        <div class="hud-center">
          <div class="hud-dmg-arcs" data-el="dmg-arcs"></div>
          <div class="hud-crosshair" data-el="crosshair"></div>
          <div class="hud-hitmarker" data-el="hitmarker">${HITMARKER_WHITE_SVG}</div>
          <div class="hud-hitmarker hud-hitmarker-kill" data-el="killmarker">${HITMARKER_KILL_SVG}</div>
        </div>

        <div class="hud-wave-banner" data-el="wave-banner">
          <div class="hud-wave-banner-title" data-el="wave-banner-title">WAVE 1</div>
          <div class="hud-wave-banner-sub" data-el="wave-banner-sub"></div>
        </div>

        <div class="hud-bottom-left" data-el="hp-panel">
          <div class="hp-cross-wrap">
            <div class="hp-cross-aura"></div>
            <div class="hp-cross-shape">
              <div class="hp-cross-fill" data-el="hp-cross-fill"></div>
            </div>
            <div class="hp-heal-plus" data-el="hp-heal-plus">+</div>
          </div>
          <div class="hp-readout">
            <div class="hp-top-row">
              <span class="hp-number" data-el="hp-num">300</span>
              <span class="hp-max" data-el="hp-max">/300</span>
            </div>
            <div class="hp-sub-row">
              <span data-el="hp-speed">0 HU/S</span>
              <span class="hp-stance-badge" data-el="hp-crouch">CROUCH</span>
            </div>
          </div>
        </div>

        <div class="hud-bottom-right">
          <div class="ammo-card" data-el="ammo-card">
            <div class="ammo-inf-block">
              <span class="ammo-inf-symbol">&infin;</span>
              <span class="ammo-weapon-name">IRONCLAD</span>
            </div>
            <div class="spin-meters">
              <div class="spin-header">
                <span>MINIGUN</span>
                <span class="spin-state-label" data-el="spin-state">READY</span>
              </div>
              <div class="meter-row">
                <div class="meter-label-row">
                  <span>Spin-Up</span>
                  <span data-el="spin-pct">0%</span>
                </div>
                <div class="meter-track">
                  <div class="meter-fill meter-fill-spin" data-el="spin-fill"></div>
                </div>
              </div>
              <div class="meter-row">
                <div class="meter-label-row">
                  <span>Acc / Dmg Ramp</span>
                  <span data-el="ramp-pct">0%</span>
                </div>
                <div class="meter-track">
                  <div class="meter-fill meter-fill-ramp" data-el="ramp-fill"></div>
                </div>
              </div>
            </div>
          </div>
          <div class="keybind-pill">
            <kbd>LMB</kbd> Fire &middot; <kbd>RMB</kbd> Spin &middot; <kbd>WASD</kbd> Move &middot; <kbd>Shift</kbd> Walk &middot; <kbd>Ctrl</kbd> Crouch &middot; <kbd>F11</kbd> Fullscreen &middot; <kbd>Esc</kbd> Menu
          </div>
        </div>
      </div>

      <div class="hud-overlay is-visible" data-el="menu-overlay">
        <div class="overlay-card">
          <div class="overlay-header">
            <div class="overlay-title-group">
              <span class="overlay-kicker" data-el="menu-kicker">SOURCE-COMPATIBLE 1:1 TRACKING ARENA</span>
              <h1 class="overlay-title">HEAVYSIM</h1>
              <p class="overlay-subtitle">6-barrel rotary minigun tracking arena with 1:1 raw mouse input &amp; heal-on-hit sustain.</p>
            </div>
            <div class="overlay-actions">
              <button type="button" class="tf2-btn tf2-btn-primary" data-el="btn-play">PLAY</button>
              <button type="button" class="tf2-btn tf2-btn-primary" data-el="btn-resume" style="display:none">RESUME</button>
              <button type="button" class="tf2-btn tf2-btn-secondary" data-el="btn-restart" style="display:none">RESTART</button>
              <button type="button" class="tf2-btn tf2-btn-secondary" data-el="btn-home" style="display:none">HOME</button>
            </div>
          </div>

          <div class="settings-grid">
            <div class="settings-col">
              <section class="settings-section">
                <h2 class="section-heading">
                  <span>1:1 Source Aiming &amp; Raw Input</span>
                </h2>

                <div class="setting-row">
                  <div class="setting-label-line">
                    <label for="tf2-sens-input">Sensitivity</label>
                    <div class="preset-row">
                      ${presetButtonsHtml}
                    </div>
                  </div>
                  <div class="sens-controls">
                    <input id="tf2-sens-slider" class="tf2-range" type="range" min="0.1" max="12" step="0.01" data-el="sens-slider" />
                    <input id="tf2-sens-input" class="tf2-num-input" type="number" min="0.05" max="30" step="0.01" data-el="sens-input" />
                  </div>
                  <div class="setting-label-line" style="margin-top:4px">
                    <label for="tf2-myaw-input">m_yaw / DPI</label>
                    <div class="preset-row" style="flex-wrap:nowrap">
                      <input id="tf2-myaw-input" class="tf2-num-input tf2-myaw-input" type="number" min="0.005" max="0.1" step="0.001" data-el="myaw-input" />
                      <button type="button" class="preset-btn" data-el="myaw-reset" title="Reset m_yaw to Source default 0.022">0.022</button>
                      ${dpiButtonsHtml}
                    </div>
                  </div>
                  <div class="aim-math-box">
                    <div class="aim-math-metrics">
                      <span><strong data-el="aim-cm360">29.7 cm/360&deg;</strong> @ <span data-el="aim-dpi-label">800</span> DPI</span>
                    </div>
                    <span class="raw-badge" data-el="menu-raw-badge">RAW INPUT (unadjustedMovement)</span>
                  </div>
                </div>

                <div class="setting-row">
                  <div class="setting-label-line">
                    <label for="tf2-fov-slider">fov_desired (4:3 Hor+)</label>
                    <span class="setting-value-readout" data-el="fov-readout">90 (vFOV 73.7&deg; / 16:9 106.3&deg;)</span>
                  </div>
                  <input id="tf2-fov-slider" class="tf2-range" type="range" min="70" max="90" step="1" data-el="fov-slider" />
                </div>

                <div class="setting-row">
                  <div class="setting-label-line">
                    <label for="tf2-vmfov-slider">viewmodel_fov</label>
                    <span class="setting-value-readout" data-el="vmfov-readout">70&deg;</span>
                  </div>
                  <input id="tf2-vmfov-slider" class="tf2-range" type="range" min="54" max="90" step="1" data-el="vmfov-slider" />
                </div>

                <div class="toggle-grid">
                  <label class="tf2-toggle">
                    <input type="checkbox" data-el="draw-vm-check" />
                    <span>Draw Viewmodel</span>
                  </label>
                  <label class="tf2-toggle">
                    <input type="checkbox" data-el="batch-text-check" />
                    <span>Combat Text Batching</span>
                  </label>
                  <label class="tf2-toggle">
                    <input type="checkbox" data-el="screen-shake-check" />
                    <span>Screen Shake</span>
                  </label>
                </div>

                <div class="setting-row">
                  <div class="setting-label-line">
                    <label for="tf2-display-name-input">Leaderboard Display Name</label>
                    <span class="setting-value-readout" data-el="menu-name-hint">Auto-submits on run end</span>
                  </div>
                  <form class="menu-name-form" data-el="menu-name-form">
                    <input
                      id="tf2-display-name-input"
                      type="text"
                      class="hs-text-input menu-name-input"
                      maxlength="20"
                      minlength="2"
                      placeholder="Display name (2–20 chars)"
                      data-el="menu-name-input"
                    />
                    <button type="submit" class="preset-btn menu-name-save" data-el="menu-name-save">Save</button>
                  </form>
                </div>

                <div class="setting-row">
                  <div class="setting-label-line">
                    <label>Graphics Quality</label>
                  </div>
                  <div class="gfx-quality-grid">
                    ${gfxButtonsHtml}
                  </div>
                  <div class="gfx-quality-hint" data-el="gfx-hint"></div>
                </div>
                <div class="setting-row" role="group" aria-labelledby="refresh-rate-label">
                  <div class="setting-label-line">
                    <label id="refresh-rate-label">Monitor Refresh Rate (FPS Cap)</label>
                    <span class="setting-value-readout" data-el="refresh-readout">Auto (60 Hz)</span>
                  </div>
                  <div class="refresh-rate-grid">${refreshButtonsHtml}</div>
                  <div class="gfx-quality-hint" data-el="refresh-hint"></div>
                </div>
              </section>
            </div>

            <div class="settings-col">
              <section class="settings-section">
                <h2 class="section-heading"><span>Crosshair</span></h2>

                <div class="setting-row">
                  <div class="crosshair-style-grid">
                    ${styleButtonsHtml}
                  </div>
                </div>

                <div class="setting-row">
                  <div class="ch-color-preview-row">
                    <div class="ch-swatches">
                      ${swatchesHtml}
                    </div>
                    <div class="ch-preview-box" title="Crosshair preview">
                      <div class="ch-preview-reticle" data-el="ch-preview"></div>
                    </div>
                  </div>
                </div>

                <div class="setting-row">
                  <div class="setting-label-line">
                    <label for="tf2-ch-size">Crosshair Size</label>
                    <span class="setting-value-readout" data-el="ch-size-readout">1.00x</span>
                  </div>
                  <input id="tf2-ch-size" class="tf2-range" type="range" min="0.6" max="2.0" step="0.05" data-el="ch-size-slider" />
                </div>

                <div class="setting-row toggle-row">
                  <label class="tf2-toggle">
                    <input type="checkbox" data-el="show-hitmarker-check" />
                    <span>Show Hitmarker</span>
                  </label>
                </div>
              </section>

              <section class="settings-section">
                <h2 class="section-heading"><span>Ear-Safe Audio</span></h2>

                <div class="setting-row">
                  <div class="setting-label-line">
                    <label for="tf2-master-vol">Master Volume</label>
                    <span class="setting-value-readout" data-el="master-vol-readout">35%</span>
                  </div>
                  <input id="tf2-master-vol" class="tf2-range" type="range" min="0" max="1" step="0.01" data-el="master-vol-slider" />
                </div>

                <div class="setting-row">
                  <div class="setting-label-line">
                    <label for="tf2-minigun-vol">Minigun Volume</label>
                    <span class="setting-value-readout" data-el="minigun-vol-readout">35%</span>
                  </div>
                  <input id="tf2-minigun-vol" class="tf2-range" type="range" min="0" max="1" step="0.01" data-el="minigun-vol-slider" />
                </div>

                <div class="setting-row">
                  <div class="setting-label-line">
                    <label class="tf2-toggle tf2-inline-toggle">
                      <input type="checkbox" data-el="hitsound-toggle" />
                      <span>Hit Sound (Ping)</span>
                    </label>
                    <span class="setting-value-readout" data-el="hitsound-vol-readout">45%</span>
                  </div>
                  <input id="tf2-hitsound-vol" class="tf2-range" type="range" min="0" max="1" step="0.01" data-el="hitsound-vol-slider" />
                </div>

                <div class="setting-row">
                  <div class="setting-label-line">
                    <label class="tf2-toggle tf2-inline-toggle">
                      <input type="checkbox" data-el="deathsound-toggle" />
                      <span>Death Sounds</span>
                    </label>
                    <span class="setting-value-readout" data-el="deathsound-vol-readout">60%</span>
                  </div>
                  <input id="tf2-deathsound-vol" class="tf2-range" type="range" min="0" max="1" step="0.01" data-el="deathsound-vol-slider" />
                </div>

                <div class="audio-note">Warm low-pass + master limiter active</div>
              </section>
            </div>
          </div>

          <div class="overlay-legal-bar">
            <span class="overlay-legal-copy">Independent 3D arena · Not affiliated with or endorsed by Valve Corporation.</span>
            <button type="button" class="overlay-credits-btn" data-el="btn-credits">Audio Credits &amp; Licenses</button>
          </div>
        </div>
      </div>

      <div class="hud-overlay" data-el="gameover-overlay">
        <div class="overlay-card gameover-card">
          <span class="overlay-kicker">ARENA RUN COMPLETE</span>
          <h1 class="overlay-title">MISSION OVER</h1>
          <p class="overlay-subtitle">Barrels cooled down. Review your tracking stats and jump right back in.</p>

          <div class="gameover-stats">
            <div class="go-stat-box">
              <span class="go-stat-label">Wave Reached</span>
              <span class="go-stat-val is-gold" data-el="go-wave">1</span>
            </div>
            <div class="go-stat-box">
              <span class="go-stat-label">Eliminations</span>
              <span class="go-stat-val" data-el="go-kills">0</span>
            </div>
            <div class="go-stat-box">
              <span class="go-stat-label">Tracking Accuracy</span>
              <span class="go-stat-val is-green" data-el="go-acc">0.0%</span>
            </div>
            <div class="go-stat-box">
              <span class="go-stat-label">Total Damage</span>
              <span class="go-stat-val" data-el="go-damage">0</span>
            </div>
            <div class="go-stat-box">
              <span class="go-stat-label">Best Streak</span>
              <span class="go-stat-val is-gold" data-el="go-streak">0</span>
            </div>
            <div class="go-stat-box">
              <span class="go-stat-label">Final Score</span>
              <span class="go-stat-val" data-el="go-score">0</span>
            </div>
          </div>

          <div class="go-lb-banner" data-el="go-lb-banner">
            <span class="go-lb-status" data-el="go-lb-status">Auto-submitting run to global leaderboard...</span>
            <span class="go-lb-badge is-hidden" data-el="go-lb-badge">NEW PERSONAL BEST</span>
          </div>

          <div class="go-identity-box" data-el="go-identity-box">
            <form class="go-name-form" data-el="go-name-form">
              <input
                type="text"
                class="hs-text-input go-name-input"
                maxlength="20"
                minlength="2"
                placeholder="Display name on leaderboard"
                aria-label="Leaderboard display name"
                data-el="go-name-input"
              />
              <button type="submit" class="tf2-btn tf2-btn-secondary hs-btn-sm" data-el="go-name-save">
                SET NAME
              </button>
              <button type="button" class="tf2-btn tf2-btn-secondary hs-btn-sm" data-el="btn-go-account">
                SIGN IN
              </button>
            </form>
            <div class="go-name-hint" data-el="go-name-hint">Guests show a #xxxx tag — sign in with Google for a clean Display Name &amp; career stats.</div>
          </div>

          <div class="gameover-actions">
            <button type="button" class="tf2-btn tf2-btn-primary" data-el="btn-play-again">PLAY AGAIN</button>
            <button type="button" class="tf2-btn tf2-btn-secondary" data-el="btn-go-leaderboard">VIEW LEADERBOARD</button>
          </div>
        </div>
      </div>
    `;

    const q = <T extends HTMLElement>(key: string): T => {
      const el = this.root.querySelector<T>(`[data-el="${key}"]`);
      if (!el) throw new Error(`HudController missing element [data-el="${key}"]`);
      return el;
    };

    this.gameplayEl = q('gameplay');
    this.dmgLayerEl = q('dmg-layer');
    this.crosshairEl = q('crosshair');
    this.hitmarkerEl = q('hitmarker');
    this.killmarkerEl = q('killmarker');
    this.waveBannerEl = q('wave-banner');
    this.waveBannerTitleEl = q('wave-banner-title');
    this.waveBannerSubEl = q('wave-banner-sub');

    this.waveValEl = q('wave-val');
    this.enemiesValEl = q('enemies-val');
    this.scoreValEl = q('score-val');
    this.streakValEl = q('streak-val');
    this.accValEl = q('acc-val');
    this.dpsValEl = q('dps-val');
    this.topRawPillEl = q('top-raw-pill');
    this.fpsValEl = q('fps-val');
    this.gfxBtns = Array.from(this.root.querySelectorAll<HTMLButtonElement>('[data-gfx-quality]'));
    this.gfxHintEl = q('gfx-hint');
    this.refreshButtons = Array.from(this.root.querySelectorAll<HTMLButtonElement>('[data-refresh-rate]'));
    this.refreshReadout = q('refresh-readout');
    this.refreshHint = q('refresh-hint');

    this.hpPanelEl = q('hp-panel');
    this.hpCrossFillEl = q('hp-cross-fill');
    this.hpHealPlusEl = q('hp-heal-plus');
    this.hpNumEl = q('hp-num');
    this.hpMaxEl = q('hp-max');
    this.hpSpeedEl = q('hp-speed');
    this.hpCrouchEl = q('hp-crouch');

    this.ammoCardEl = q('ammo-card');
    this.spinStateEl = q('spin-state');
    this.spinPctEl = q('spin-pct');
    this.rampPctEl = q('ramp-pct');
    this.spinFillEl = q('spin-fill');
    this.rampFillEl = q('ramp-fill');

    this.menuOverlayEl = q('menu-overlay');
    this.menuKickerEl = q('menu-kicker');
    this.menuNameFormEl = q('menu-name-form');
    this.menuNameInputEl = q('menu-name-input');
    this.menuNameSaveBtnEl = q('menu-name-save');
    this.menuNameHintEl = q('menu-name-hint');
    this.btnPlayEl = q('btn-play');
    this.btnResumeEl = q('btn-resume');
    this.btnRestartEl = q('btn-restart');
    this.btnHomeEl = q('btn-home');
    this.btnCreditsEl = q('btn-credits');

    this.gameoverOverlayEl = q('gameover-overlay');
    this.goWaveEl = q('go-wave');
    this.goKillsEl = q('go-kills');
    this.goAccEl = q('go-acc');
    this.goDamageEl = q('go-damage');
    this.goStreakEl = q('go-streak');
    this.goScoreEl = q('go-score');
    this.goLbBannerEl = q('go-lb-banner');
    this.goLbStatusEl = q('go-lb-status');
    this.goLbBadgeEl = q('go-lb-badge');
    this.goIdentityBoxEl = q('go-identity-box');
    this.goNameFormEl = q('go-name-form');
    this.goNameInputEl = q('go-name-input');
    this.goNameSaveBtnEl = q('go-name-save');
    this.goNameHintEl = q('go-name-hint');
    this.btnGoAccountEl = q('btn-go-account');
    this.btnGoLeaderboardEl = q('btn-go-leaderboard');
    this.btnPlayAgainEl = q('btn-play-again');

    this.sensSliderEl = q('sens-slider');
    this.sensInputEl = q('sens-input');
    this.sensPresetBtns = Array.from(this.root.querySelectorAll<HTMLButtonElement>('[data-sens-preset]'));
    this.mYawInputEl = q('myaw-input');
    this.mYawResetBtn = q('myaw-reset');
    this.dpiPresetBtns = Array.from(this.root.querySelectorAll<HTMLButtonElement>('[data-dpi-preset]'));
    this.aimCm360El = q('aim-cm360');
    this.aimDpiLabelEl = q('aim-dpi-label');
    this.menuRawBadgeEl = q('menu-raw-badge');

    this.fovSliderEl = q('fov-slider');
    this.fovReadoutEl = q('fov-readout');
    this.vmFovSliderEl = q('vmfov-slider');
    this.vmFovReadoutEl = q('vmfov-readout');
    this.drawVmCheckEl = q('draw-vm-check');
    this.batchTextCheckEl = q('batch-text-check');
    this.screenShakeCheckEl = q('screen-shake-check');

    this.chStyleBtns = Array.from(this.root.querySelectorAll<HTMLButtonElement>('[data-ch-style]'));
    this.chSwatchBtns = Array.from(this.root.querySelectorAll<HTMLButtonElement>('[data-ch-color]'));
    this.chSizeSliderEl = q('ch-size-slider');
    this.chSizeReadoutEl = q('ch-size-readout');
    this.chPreviewEl = q('ch-preview');
    this.showHitmarkerCheckEl = q('show-hitmarker-check');

    this.masterVolSliderEl = q('master-vol-slider');
    this.masterVolReadoutEl = q('master-vol-readout');
    this.minigunVolSliderEl = q('minigun-vol-slider');
    this.minigunVolReadoutEl = q('minigun-vol-readout');
    this.hitsoundToggleEl = q('hitsound-toggle');
    this.hitsoundVolSliderEl = q('hitsound-vol-slider');
    this.hitsoundVolReadoutEl = q('hitsound-vol-readout');
    this.deathSoundToggleEl = q('deathsound-toggle');
    this.deathSoundVolSliderEl = q('deathsound-vol-slider');
    this.deathSoundVolReadoutEl = q('deathsound-vol-readout');

    const kfContainer = q<HTMLDivElement>('killfeed');
    for (let i = 0; i < 6; i++) {
      const row = document.createElement('div');
      row.className = 'kf-row';
      const killer = document.createElement('span');
      killer.className = 'kf-killer';
      const icon = document.createElement('span');
      icon.className = 'kf-icon';
      icon.innerHTML = MINIGUN_SVG;
      const victim = document.createElement('span');
      victim.className = 'kf-victim';
      row.append(killer, icon, victim);
      kfContainer.appendChild(row);
      this.killfeedSlots.push({ row, killer, victim, lastId: -1, visible: false });
    }

    const arcsContainer = q<HTMLDivElement>('dmg-arcs');
    for (let i = 0; i < 8; i++) {
      const el = document.createElement('div');
      el.className = 'hud-dmg-arc';
      el.innerHTML = DAMAGE_ARC_SVG;
      arcsContainer.appendChild(el);
      this.dmgArcSlots.push({ el, active: false, lastOpacity: '', lastTransform: '' });
    }

    for (let i = 0; i < 28; i++) {
      this.dmgNumSlots.push(this.createDamageNumberSlot());
    }
  }

  private createDamageNumberSlot(): DamageNumberSlot {
    const el = document.createElement('span');
    el.className = 'dmg-num';
    el.style.display = 'none';
    this.dmgLayerEl.appendChild(el);
    return { el, active: false, lastText: '', isBig: false, lastOpacity: '', lastTransform: '' };
  }

  private listen<K extends keyof HTMLElementEventMap>(
    target: HTMLElement,
    type: K,
    handler: (ev: HTMLElementEventMap[K]) => void
  ): void {
    target.addEventListener(type, handler);
    this.cleanupFns.push(() => target.removeEventListener(type, handler));
  }

  private emitSettingsUpdate(partial: Partial<GameSettings>): void {
    const next = sanitizeSettings({ ...this.settings, ...partial });
    this.applySettings(next);
    this.callbacks.onSettingsChange({ ...next });
  }

  private bindEvents(): void {
    this.listen(this.btnPlayEl, 'click', () => this.callbacks.onPlay());
    this.listen(this.btnResumeEl, 'click', () => this.callbacks.onResume());
    this.listen(this.btnRestartEl, 'click', () => this.callbacks.onRestart());
    this.listen(this.btnHomeEl, 'click', () => this.callbacks.onReturnToLanding?.());
    this.listen(this.btnCreditsEl, 'click', () => this.callbacks.onOpenCreditsModal?.());
    this.listen(this.btnPlayAgainEl, 'click', () => this.callbacks.onRestart());
    this.listen(this.btnGoLeaderboardEl, 'click', () => {
      if (this.callbacks.onViewLeaderboard) {
        this.callbacks.onViewLeaderboard();
      } else {
        this.callbacks.onReturnToLanding?.();
      }
    });
    this.listen(this.btnGoAccountEl, 'click', () => this.callbacks.onOpenAccountModal?.());
    this.listen(this.menuNameFormEl, 'submit', (e) => {
      e.preventDefault();
      const name = this.menuNameInputEl.value.trim();
      if (name.length < 2) {
        this.menuNameHintEl.textContent = 'Min 2 characters';
        return;
      }
      this.menuNameSaveBtnEl.disabled = true;
      this.menuNameHintEl.textContent = 'Saving...';
      void updateDisplayName(name)
        .then((res) => {
          this.menuNameInputEl.value = res.displayName;
          this.goNameInputEl.value = res.displayName;
          this.menuNameHintEl.textContent = `Saved: ${res.displayName}`;
        })
        .catch((err: unknown) => {
          this.menuNameHintEl.textContent = err instanceof Error ? err.message : 'Save failed';
        })
        .finally(() => {
          this.menuNameSaveBtnEl.disabled = false;
        });
    });

    this.listen(this.goNameFormEl, 'submit', (e) => {
      e.preventDefault();
      const name = this.goNameInputEl.value.trim();
      if (name.length < 2) {
        this.goNameHintEl.textContent = 'Name must be at least 2 characters.';
        this.goNameHintEl.className = 'go-name-hint is-error';
        return;
      }
      this.goNameSaveBtnEl.disabled = true;
      this.goNameHintEl.textContent = 'Updating leaderboard name...';
      this.goNameHintEl.className = 'go-name-hint';
      void updateDisplayName(name)
        .then((res) => {
          this.goNameInputEl.value = res.displayName;
          this.goLbStatusEl.textContent = `Leaderboard updated as ${res.displayName}.`;
          this.goLbBannerEl.classList.remove('is-warn', 'is-error');
          this.goLbBannerEl.classList.add('is-ok');
          this.syncGameOverIdentity(res.displayName, Boolean(getCachedMe()?.authenticated));
        })
        .catch((err: unknown) => {
          this.goNameHintEl.textContent =
            err instanceof Error ? err.message : 'Could not update name.';
          this.goNameHintEl.className = 'go-name-hint is-error';
        })
        .finally(() => {
          this.goNameSaveBtnEl.disabled = false;
        });
    });

    const unsubAuth = onAuthChanged((me) => {
      const displayName = me?.authenticated
        ? me.account?.displayName
        : loadSavedCallsign() || me?.guest?.displayName;
      this.syncGameOverIdentity(displayName, Boolean(me?.authenticated));
    });
    this.cleanupFns.push(unsubAuth);
    const currentMe = getCachedMe();
    this.syncGameOverIdentity(
      currentMe?.authenticated ? currentMe.account?.displayName : loadSavedCallsign() || currentMe?.guest?.displayName,
      Boolean(currentMe?.authenticated)
    );
    if (!this.callbacks.onViewLeaderboard && !this.callbacks.onReturnToLanding) {
      this.btnGoLeaderboardEl.style.display = 'none';
    }
    if (!this.callbacks.onOpenAccountModal) {
      this.btnGoAccountEl.style.display = 'none';
    }
    if (!this.callbacks.onOpenCreditsModal) {
      this.btnCreditsEl.style.display = 'none';
    }

    this.listen(this.sensSliderEl, 'input', () => {
      const val = parseFloat(this.sensSliderEl.value);
      if (Number.isFinite(val)) {
        this.emitSettingsUpdate({ sensitivity: val });
      }
    });

    this.listen(this.sensInputEl, 'input', () => {
      const val = parseFloat(this.sensInputEl.value);
      if (Number.isFinite(val) && val >= 0.05 && val <= 30) {
        this.emitSettingsUpdate({ sensitivity: val });
      }
    });

    this.listen(this.sensInputEl, 'change', () => {
      const val = parseFloat(this.sensInputEl.value);
      if (Number.isFinite(val)) {
        this.emitSettingsUpdate({ sensitivity: val });
      } else {
        this.sensInputEl.value = this.settings.sensitivity.toFixed(2);
      }
    });

    for (const btn of this.sensPresetBtns) {
      this.listen(btn, 'click', () => {
        const val = parseFloat(btn.dataset.sensPreset ?? '');
        if (Number.isFinite(val)) {
          this.emitSettingsUpdate({ sensitivity: val });
        }
      });
    }

    this.listen(this.mYawInputEl, 'input', () => {
      const val = parseFloat(this.mYawInputEl.value);
      if (Number.isFinite(val) && val >= 0.005 && val <= 0.1) {
        this.emitSettingsUpdate({ mYaw: val });
      }
    });

    this.listen(this.mYawInputEl, 'change', () => {
      const val = parseFloat(this.mYawInputEl.value);
      if (Number.isFinite(val)) {
        this.emitSettingsUpdate({ mYaw: val });
      } else {
        this.mYawInputEl.value = this.settings.mYaw.toFixed(4);
      }
    });

    this.listen(this.mYawResetBtn, 'click', () => {
      this.emitSettingsUpdate({ mYaw: TF2.M_YAW });
    });

    for (const btn of this.dpiPresetBtns) {
      this.listen(btn, 'click', () => {
        const val = parseInt(btn.dataset.dpiPreset ?? '', 10);
        if (Number.isFinite(val)) {
          this.emitSettingsUpdate({ mouseDpi: val });
        }
      });
    }

    this.listen(this.fovSliderEl, 'input', () => {
      const val = parseInt(this.fovSliderEl.value, 10);
      if (Number.isFinite(val)) {
        this.emitSettingsUpdate({ fovDesired: val });
      }
    });

    this.listen(this.vmFovSliderEl, 'input', () => {
      const val = parseInt(this.vmFovSliderEl.value, 10);
      if (Number.isFinite(val)) {
        this.emitSettingsUpdate({ viewmodelFov: val });
      }
    });

    this.listen(this.drawVmCheckEl, 'change', () => {
      this.emitSettingsUpdate({ drawViewmodel: this.drawVmCheckEl.checked });
    });

    this.listen(this.batchTextCheckEl, 'change', () => {
      this.emitSettingsUpdate({ combatTextBatching: this.batchTextCheckEl.checked });
    });

    this.listen(this.screenShakeCheckEl, 'change', () => {
      this.emitSettingsUpdate({ screenShake: this.screenShakeCheckEl.checked });
    });

    for (const btn of this.chStyleBtns) {
      this.listen(btn, 'click', () => {
        const style = btn.dataset.chStyle as CrosshairStyle | undefined;
        if (style) {
          this.emitSettingsUpdate({ crosshairStyle: style });
        }
      });
    }

    for (const btn of this.gfxBtns) {
      this.listen(btn, 'click', () => {
        const q = btn.dataset.gfxQuality as GraphicsQuality | undefined;
        if (q) {
          this.emitSettingsUpdate({ graphicsQuality: q });
        }
      });
    }

    for (const btn of this.refreshButtons) {
      this.listen(btn, 'click', () => {
        this.emitSettingsUpdate({ refreshRate: readRefreshRate(btn.dataset.refreshRate, 'auto') });
      });
    }

    for (const btn of this.chSwatchBtns) {
      this.listen(btn, 'click', () => {
        const color = btn.dataset.chColor;
        if (color) {
          this.emitSettingsUpdate({ crosshairColor: color });
        }
      });
    }

    this.listen(this.chSizeSliderEl, 'input', () => {
      const val = parseFloat(this.chSizeSliderEl.value);
      if (Number.isFinite(val)) {
        this.emitSettingsUpdate({ crosshairSize: val });
      }
    });

    this.listen(this.showHitmarkerCheckEl, 'change', () => {
      this.emitSettingsUpdate({ showHitmarker: this.showHitmarkerCheckEl.checked });
    });

    this.listen(this.masterVolSliderEl, 'input', () => {
      const val = parseFloat(this.masterVolSliderEl.value);
      if (Number.isFinite(val)) {
        this.emitSettingsUpdate({ masterVolume: val });
      }
    });

    this.listen(this.minigunVolSliderEl, 'input', () => {
      const val = parseFloat(this.minigunVolSliderEl.value);
      if (Number.isFinite(val)) {
        this.emitSettingsUpdate({ minigunVolume: val });
      }
    });

    this.listen(this.hitsoundToggleEl, 'change', () => {
      this.emitSettingsUpdate({ hitsoundEnabled: this.hitsoundToggleEl.checked });
    });

    this.listen(this.hitsoundVolSliderEl, 'input', () => {
      const val = parseFloat(this.hitsoundVolSliderEl.value);
      if (Number.isFinite(val)) {
        this.emitSettingsUpdate({
          hitsoundVolume: val,
          hitsoundEnabled: val > 0 ? true : this.settings.hitsoundEnabled,
        });
      }
    });

    this.listen(this.deathSoundToggleEl, 'change', () => {
      this.emitSettingsUpdate({ deathSoundEnabled: this.deathSoundToggleEl.checked });
    });

    this.listen(this.deathSoundVolSliderEl, 'input', () => {
      const val = parseFloat(this.deathSoundVolSliderEl.value);
      if (Number.isFinite(val)) {
        this.emitSettingsUpdate({
          deathSoundVolume: val,
          deathSoundEnabled: val > 0 ? true : this.settings.deathSoundEnabled,
        });
      }
    });
  }

  public setDetectedRefreshRate(hz: number, detected: boolean): void {
    this.detectedHz = hz;
    this.refreshDetected = detected;
    this.updateRefreshReadout();
  }

  private updateRefreshReadout(): void {
    const target = this.settings.refreshRate;
    const hz = this.detectedHz;
    if (target === 'auto') {
      this.refreshReadout.textContent = `Auto (${hz} Hz)`;
      this.refreshHint.textContent = this.refreshDetected
        ? `Auto matches the browser's detected ${hz} Hz refresh rate.`
        : "Detecting the browser's refresh rate...";
    } else {
      this.refreshReadout.textContent = `${target} Hz`;
      this.refreshHint.textContent = target <= hz
        ? `FPS cap set to ${target} (browser detected at ${hz} Hz).`
        : `FPS cap set to ${target}. At the browser's current ${hz} Hz refresh rate, output caps at ${hz} FPS.`;
    }
  }

  public applySettings(settings: GameSettings): void {
    const clean = sanitizeSettings(settings);
    this.settings = clean;

    if (this.lastCrosshairStyle !== clean.crosshairStyle) {
      const svg = getCrosshairSvg(clean.crosshairStyle);
      this.crosshairEl.innerHTML = svg;
      this.chPreviewEl.innerHTML = svg;
      this.lastCrosshairStyle = clean.crosshairStyle;
    }

    const sizeStr = clean.crosshairSize.toFixed(2);
    this.crosshairEl.style.setProperty('--ch-color', clean.crosshairColor);
    this.crosshairEl.style.setProperty('--ch-size', sizeStr);
    this.chPreviewEl.style.setProperty('--ch-color', clean.crosshairColor);
    this.chPreviewEl.style.setProperty('--ch-size', Math.min(1.35, clean.crosshairSize).toFixed(2));

    const sensFixed = clean.sensitivity.toFixed(2);
    this.sensSliderEl.value = Math.min(12, Math.max(0.1, clean.sensitivity)).toFixed(2);
    if (document.activeElement !== this.sensInputEl) {
      this.sensInputEl.value = sensFixed;
    }
    if (document.activeElement !== this.mYawInputEl) {
      this.mYawInputEl.value = clean.mYaw.toFixed(3);
    }
    this.mYawResetBtn.classList.toggle('is-active', Math.abs(clean.mYaw - TF2.M_YAW) < 0.0005);
    for (const btn of this.dpiPresetBtns) {
      const dpiVal = parseInt(btn.dataset.dpiPreset ?? '', 10);
      btn.classList.toggle('is-active', dpiVal === clean.mouseDpi);
    }
    const cm360 = computeCmPer360(clean.sensitivity, clean.mYaw, clean.mouseDpi);
    this.aimCm360El.textContent = `${cm360.toFixed(1)} cm/360°`;
    this.aimDpiLabelEl.textContent = String(clean.mouseDpi);

    for (const btn of this.sensPresetBtns) {
      const preset = parseFloat(btn.dataset.sensPreset ?? '');
      btn.classList.toggle('is-active', Math.abs(preset - clean.sensitivity) < 0.005);
    }

    this.fovSliderEl.value = String(clean.fovDesired);
    const vFov = tf2DesiredFovToVerticalFov(clean.fovDesired);
    const hFov16x9 = computeHorizontalFov16x9(vFov);
    this.fovReadoutEl.textContent = `${clean.fovDesired} (vFOV ${vFov.toFixed(1)}° · 16:9 ${hFov16x9.toFixed(1)}°)`;

    this.vmFovSliderEl.value = String(clean.viewmodelFov);
    this.vmFovReadoutEl.textContent = `${clean.viewmodelFov}°`;

    this.drawVmCheckEl.checked = clean.drawViewmodel;
    this.batchTextCheckEl.checked = clean.combatTextBatching;
    this.screenShakeCheckEl.checked = clean.screenShake;

    for (const btn of this.chStyleBtns) {
      btn.classList.toggle('is-active', btn.dataset.chStyle === clean.crosshairStyle);
    }
    for (const btn of this.chSwatchBtns) {
      const c = (btn.dataset.chColor ?? '').toLowerCase();
      btn.classList.toggle('is-active', c === clean.crosshairColor.toLowerCase());
    }
    this.chSizeSliderEl.value = sizeStr;
    this.chSizeReadoutEl.textContent = `${sizeStr}x`;
    this.showHitmarkerCheckEl.checked = clean.showHitmarker;
    if (!clean.showHitmarker) {
      this.lastHitOpacity = '0';
      this.lastKillOpacity = '0';
      this.hitmarkerEl.style.opacity = '0';
      this.killmarkerEl.style.opacity = '0';
    }

    for (const btn of this.gfxBtns) {
      btn.classList.toggle('is-active', btn.dataset.gfxQuality === clean.graphicsQuality);
    }
    const gfxOpt = GRAPHICS_QUALITY_OPTIONS.find((o) => o.id === clean.graphicsQuality);
    this.gfxHintEl.textContent = gfxOpt ? gfxOpt.hint : '';
    for (const button of this.refreshButtons) {
      const selected = button.dataset.refreshRate === String(clean.refreshRate);
      button.classList.toggle('is-active', selected);
      button.setAttribute('aria-pressed', String(selected));
    }
    this.updateRefreshReadout();

    this.masterVolSliderEl.value = clean.masterVolume.toFixed(2);
    this.masterVolReadoutEl.textContent = `${Math.round(clean.masterVolume * 100)}%`;
    this.minigunVolSliderEl.value = clean.minigunVolume.toFixed(2);
    this.minigunVolReadoutEl.textContent = `${Math.round(clean.minigunVolume * 100)}%`;
    this.hitsoundToggleEl.checked = clean.hitsoundEnabled;
    this.hitsoundVolSliderEl.value = clean.hitsoundVolume.toFixed(2);
    this.hitsoundVolSliderEl.disabled = !clean.hitsoundEnabled;
    this.hitsoundVolReadoutEl.textContent = clean.hitsoundEnabled
      ? `${Math.round(clean.hitsoundVolume * 100)}%`
      : 'OFF';
    this.deathSoundToggleEl.checked = clean.deathSoundEnabled;
    this.deathSoundVolSliderEl.value = clean.deathSoundVolume.toFixed(2);
    this.deathSoundVolSliderEl.disabled = !clean.deathSoundEnabled;
    this.deathSoundVolReadoutEl.textContent = clean.deathSoundEnabled
      ? `${Math.round(clean.deathSoundVolume * 100)}%`
      : 'OFF';
  }

  public update(snapshot: HudSnapshot): void {
    if (this.lastMode !== snapshot.mode) {
      this.lastMode = snapshot.mode;
      const isPlaying = snapshot.mode === 'playing';
      const isMenu = snapshot.mode === 'menu';
      const isPaused = snapshot.mode === 'paused';
      const isGameOver = snapshot.mode === 'gameover';

      this.gameplayEl.classList.toggle('is-hidden', isMenu);
      this.menuOverlayEl.classList.toggle('is-visible', isMenu || isPaused);
      this.gameoverOverlayEl.classList.toggle('is-visible', isGameOver);

      this.btnPlayEl.style.display = isMenu ? '' : 'none';
      this.btnResumeEl.style.display = isPaused ? '' : 'none';
      this.btnRestartEl.style.display = isPaused ? '' : 'none';
      this.btnHomeEl.style.display = this.callbacks.onReturnToLanding ? '' : 'none';
      this.menuKickerEl.textContent = isPaused
        ? 'GAME PAUSED — SETTINGS LIVE'
        : 'SOURCE-COMPATIBLE 1:1 TRACKING ARENA';

      if (isGameOver) {
        this.goWaveEl.textContent = String(snapshot.wave);
        this.goKillsEl.textContent = String(snapshot.kills);
        this.goAccEl.textContent = `${snapshot.accuracyPct.toFixed(1)}%`;
        this.goDamageEl.textContent = Math.round(snapshot.totalDamage).toLocaleString();
        this.goStreakEl.textContent = String(snapshot.bestStreak);
        this.goScoreEl.textContent = Math.round(snapshot.score).toLocaleString();
      }

      if (!isPlaying) {
        this.hitmarkerEl.style.opacity = '0';
        this.killmarkerEl.style.opacity = '0';
        this.lastHitOpacity = '0';
        this.lastKillOpacity = '0';
      }
    }

    if (snapshot.mode === 'gameover') {
      const goKey = `${snapshot.wave}|${snapshot.kills}|${snapshot.accuracyPct.toFixed(1)}|${Math.round(snapshot.totalDamage)}|${snapshot.bestStreak}|${Math.round(snapshot.score)}`;
      if (this.lastGameoverKey !== goKey) {
        this.lastGameoverKey = goKey;
        this.goWaveEl.textContent = String(snapshot.wave);
        this.goKillsEl.textContent = String(snapshot.kills);
        this.goAccEl.textContent = `${snapshot.accuracyPct.toFixed(1)}%`;
        this.goDamageEl.textContent = Math.round(snapshot.totalDamage).toLocaleString();
        this.goStreakEl.textContent = String(snapshot.bestStreak);
        this.goScoreEl.textContent = Math.round(snapshot.score).toLocaleString();
      }
    }

    const rawKey = `${snapshot.rawInputActive ? 1 : 0}:${snapshot.pointerLocked ? 1 : 0}`;
    if (this.lastRawKey !== rawKey) {
      this.lastRawKey = rawKey;
      if (snapshot.rawInputActive) {
        this.menuRawBadgeEl.textContent = 'RAW INPUT (unadjustedMovement)';
        this.menuRawBadgeEl.classList.remove('is-fallback');
        this.topRawPillEl.textContent = 'RAW INPUT';
        this.topRawPillEl.classList.remove('is-fallback');
      } else if (snapshot.pointerLocked) {
        this.menuRawBadgeEl.textContent = 'STANDARD POINTER LOCK';
        this.menuRawBadgeEl.classList.add('is-fallback');
        this.topRawPillEl.textContent = 'STD LOCK';
        this.topRawPillEl.classList.add('is-fallback');
      } else {
        this.menuRawBadgeEl.textContent = 'RAW INPUT READY (unadjustedMovement)';
        this.menuRawBadgeEl.classList.remove('is-fallback');
        this.topRawPillEl.textContent = 'RAW READY';
        this.topRawPillEl.classList.remove('is-fallback');
      }
    }

    if (snapshot.mode === 'menu') return;

    const hpDisplay = Math.max(0, Math.ceil(snapshot.hp));
    const maxHpDisplay = Math.max(1, Math.round(snapshot.maxHp));
    if (this.lastHp !== hpDisplay) {
      this.lastHp = hpDisplay;
      this.hpNumEl.textContent = String(hpDisplay);
    }
    if (this.lastMaxHp !== maxHpDisplay) {
      this.lastMaxHp = maxHpDisplay;
      this.hpMaxEl.textContent = `/${maxHpDisplay}`;
    }

    const fillFraction = Math.max(0, Math.min(1, snapshot.hp / Math.max(1, snapshot.maxHp)));
    const hpFillStr = `scaleY(${fillFraction.toFixed(3)})`;
    if (this.lastHpFill !== hpFillStr) {
      this.lastHpFill = hpFillStr;
      this.hpCrossFillEl.style.transform = hpFillStr;
    }

    const isLow = snapshot.hp < 100 && snapshot.hp > 0;
    if (this.lastLowHp !== isLow) {
      this.lastLowHp = isLow;
      this.hpPanelEl.classList.toggle('is-low', isLow);
    }

    const isOverheal = snapshot.hp > snapshot.maxHp + 0.5;
    if (this.lastOverheal !== isOverheal) {
      this.lastOverheal = isOverheal;
      this.hpPanelEl.classList.toggle('is-overheal', isOverheal);
    }

    const healAlpha = Math.max(0, Math.min(1, snapshot.healFlash));
    const healOpacityStr = healAlpha > 0.01 ? healAlpha.toFixed(2) : '0';
    if (this.lastHealOpacity !== healOpacityStr) {
      this.lastHealOpacity = healOpacityStr;
      this.hpHealPlusEl.style.opacity = healOpacityStr;
      if (healAlpha > 0.01) {
        const healTransformStr = `scale(${(0.85 + healAlpha * 0.35).toFixed(2)})`;
        if (this.lastHealTransform !== healTransformStr) {
          this.lastHealTransform = healTransformStr;
          this.hpHealPlusEl.style.transform = healTransformStr;
        }
      }
    }

    const speedInt = Math.round(snapshot.speedHU);
    if (this.lastSpeed !== speedInt) {
      this.lastSpeed = speedInt;
      this.hpSpeedEl.textContent = `${speedInt} HU/S`;
    }
    if (this.lastCrouch !== snapshot.isCrouching) {
      this.lastCrouch = snapshot.isCrouching;
      this.hpCrouchEl.classList.toggle('is-visible', snapshot.isCrouching);
    }

    const spinClamped = Math.max(0, Math.min(1, snapshot.spinProgress));
    const rampClamped = Math.max(0, Math.min(1, snapshot.rampProgress));
    const spinFillStr = `scaleX(${spinClamped.toFixed(3)})`;
    if (this.lastSpinFill !== spinFillStr) {
      this.lastSpinFill = spinFillStr;
      this.spinFillEl.style.transform = spinFillStr;
    }
    const rampFillStr = `scaleX(${rampClamped.toFixed(3)})`;
    if (this.lastRampFill !== rampFillStr) {
      this.lastRampFill = rampFillStr;
      this.rampFillEl.style.transform = rampFillStr;
    }

    const spinPctInt = Math.round(spinClamped * 100);
    if (this.lastSpinPct !== spinPctInt) {
      this.lastSpinPct = spinPctInt;
      this.spinPctEl.textContent = `${spinPctInt}%`;
    }
    const rampPctInt = Math.round(rampClamped * 100);
    if (this.lastRampPct !== rampPctInt) {
      this.lastRampPct = rampPctInt;
      this.rampPctEl.textContent = `${rampPctInt}%`;
    }

    if (this.lastMinigunState !== snapshot.minigunState) {
      this.lastMinigunState = snapshot.minigunState;
      this.spinStateEl.textContent = formatMinigunStateLabel(snapshot.minigunState);
      const isFiring = snapshot.minigunState === 'firing';
      const isSpun = snapshot.minigunState === 'spun_up' || snapshot.minigunState === 'spinning_up';
      this.ammoCardEl.classList.toggle('is-firing', isFiring);
      this.spinStateEl.classList.toggle('is-firing', isFiring);
      this.spinStateEl.classList.toggle('is-spun', isSpun);
    }

    const waveText =
      snapshot.waveState === 'intermission'
        ? `NEXT ${Math.max(1, Math.ceil(snapshot.waveIntermissionSec))}s`
        : `${snapshot.wave}`;
    if (this.lastWaveText !== waveText) {
      this.lastWaveText = waveText;
      this.waveValEl.textContent = waveText;
      this.waveValEl.classList.toggle('is-intermission', snapshot.waveState === 'intermission');
    }

    if (this.lastEnemies !== snapshot.enemiesRemaining) {
      this.lastEnemies = snapshot.enemiesRemaining;
      this.enemiesValEl.textContent = String(snapshot.enemiesRemaining);
    }

    const scoreInt = Math.round(snapshot.score);
    if (this.lastScore !== scoreInt) {
      this.lastScore = scoreInt;
      this.scoreValEl.textContent = scoreInt.toLocaleString();
    }

    if (this.lastStreak !== snapshot.killstreak) {
      this.lastStreak = snapshot.killstreak;
      this.streakValEl.textContent = String(snapshot.killstreak);
      this.streakValEl.classList.toggle('is-gold', snapshot.killstreak >= 3);
    }

    const accText = `${snapshot.accuracyPct.toFixed(1)}%`;
    if (this.lastAccText !== accText) {
      this.lastAccText = accText;
      this.accValEl.textContent = accText;
    }

    const dpsInt = Math.round(snapshot.recentDps);
    if (this.lastDps !== dpsInt) {
      this.lastDps = dpsInt;
      this.dpsValEl.textContent = String(dpsInt);
    }

    const fpsInt = Math.round(snapshot.fps);
    const targetHz = snapshot.targetRefreshHz ?? snapshot.detectedRefreshHz ?? 60;
    if (this.lastFps !== fpsInt || this.lastTargetHz !== targetHz) {
      this.lastTargetHz = targetHz;
      this.lastFps = fpsInt;
      this.fpsValEl.textContent = fpsInt > 0 ? String(fpsInt) : '--';
      if (snapshot.frameMs !== undefined && snapshot.simMs !== undefined && snapshot.renderMs !== undefined) {
        this.fpsValEl.title = `Frame ${snapshot.frameMs.toFixed(1)}ms (sim ${snapshot.simMs.toFixed(1)}ms · render ${snapshot.renderMs.toFixed(1)}ms) · ${targetHz} Hz`;
      } else {
        this.fpsValEl.title = `${targetHz} Hz`;
      }
      const level = computeFpsStatusLevel(fpsInt, targetHz);
      if (this.lastFpsLevel !== level) {
        this.lastFpsLevel = level;
        this.fpsValEl.classList.toggle('is-warn', level === 1);
        this.fpsValEl.classList.toggle('is-bad', level === 2);
      }
    }

    const hitA = this.settings.showHitmarker ? Math.max(0, Math.min(1, snapshot.hitmarkerAlpha)) : 0;
    const hitOpacityStr = hitA > 0.01 ? hitA.toFixed(2) : '0';
    if (this.lastHitOpacity !== hitOpacityStr) {
      this.lastHitOpacity = hitOpacityStr;
      this.hitmarkerEl.style.opacity = hitOpacityStr;
      if (hitA > 0.01) {
        const hitTransformStr = `translate(-50%, -50%) scale(${(1 + (1 - hitA) * 0.22).toFixed(2)})`;
        if (this.lastHitTransform !== hitTransformStr) {
          this.lastHitTransform = hitTransformStr;
          this.hitmarkerEl.style.transform = hitTransformStr;
        }
      }
    }

    const killA = this.settings.showHitmarker ? Math.max(0, Math.min(1, snapshot.killmarkerAlpha)) : 0;
    const killOpacityStr = killA > 0.01 ? killA.toFixed(2) : '0';
    if (this.lastKillOpacity !== killOpacityStr) {
      this.lastKillOpacity = killOpacityStr;
      this.killmarkerEl.style.opacity = killOpacityStr;
      if (killA > 0.01) {
        const killTransformStr = `translate(-50%, -50%) scale(${(1.05 + (1 - killA) * 0.35).toFixed(2)})`;
        if (this.lastKillTransform !== killTransformStr) {
          this.lastKillTransform = killTransformStr;
          this.killmarkerEl.style.transform = killTransformStr;
        }
      }
    }

    this.updateDamageArcs(snapshot);

    this.updateKillfeed(snapshot.killfeed);
  }

  private updateDamageArcs(snapshot: HudSnapshot): void {
    const list = snapshot.damageIndicators;
    const count = Math.min(list.length, this.dmgArcSlots.length);

    for (let i = 0; i < count; i++) {
      const item = list[i];
      const slot = this.dmgArcSlots[i];
      const lifeRatio = Math.max(0, 1 - item.age / Math.max(0.001, item.maxAge));
      const alpha = Math.max(0, Math.min(1, lifeRatio * Math.max(0.35, item.intensity)));

      if (alpha <= 0.01) {
        if (slot.active) {
          slot.el.style.opacity = '0';
          slot.lastOpacity = '0';
          slot.active = false;
        }
        continue;
      }

      slot.active = true;
      const opacityStr = alpha.toFixed(2);
      if (slot.lastOpacity !== opacityStr) {
        slot.lastOpacity = opacityStr;
        slot.el.style.opacity = opacityStr;
      }
      const transformStr = `rotate(${item.angleRad.toFixed(3)}rad)`;
      if (slot.lastTransform !== transformStr) {
        slot.lastTransform = transformStr;
        slot.el.style.transform = transformStr;
      }
    }

    for (let i = count; i < this.dmgArcSlots.length; i++) {
      const slot = this.dmgArcSlots[i];
      if (slot.active) {
        slot.el.style.opacity = '0';
        slot.lastOpacity = '0';
        slot.active = false;
      }
    }
  }

  private updateKillfeed(entries: KillfeedEntry[]): void {
    const maxSlots = this.killfeedSlots.length;
    const startIdx = Math.max(0, entries.length - maxSlots);
    const count = entries.length - startIdx;

    for (let i = 0; i < maxSlots; i++) {
      const slot = this.killfeedSlots[i];
      if (i < count) {
        const entry = entries[startIdx + i];
        if (!slot.visible || slot.lastId !== entry.id) {
          slot.lastId = entry.id;
          slot.visible = true;
          slot.killer.textContent = entry.killer;
          slot.victim.textContent = entry.victim;
          const isEnemyKill = entry.victim.toUpperCase() === 'HEAVY';
          slot.row.classList.toggle('is-enemy-kill', isEnemyKill);
          slot.row.classList.remove('is-visible');
          // Restart crisp slide-in for newly inserted killfeed entry
          void slot.row.offsetWidth;
          slot.row.classList.add('is-visible');
        }
      } else if (slot.visible) {
        slot.visible = false;
        slot.lastId = -1;
        slot.row.classList.remove('is-visible');
      }
    }
  }

  public updateDamageNumbers(
    items: DamageNumberItem[],
    camera: THREE.PerspectiveCamera,
    width: number,
    height: number
  ): void {
    // Grow pool only if needed (rare burst beyond 28 simultaneous numbers)
    while (this.dmgNumSlots.length < items.length) {
      this.dmgNumSlots.push(this.createDamageNumberSlot());
    }

    let slotIdx = 0;
    for (let i = 0; i < items.length; i++) {
      const item = items[i];
      const maxAge = Math.max(0.001, item.maxAge);
      const progress = item.age / maxAge;
      if (progress < 0 || progress >= 1) continue;

      this.projVec.copy(item.worldPos);
      this.projVec.project(camera);

      // Hide anything behind camera or outside clip depth
      if (this.projVec.z < -1 || this.projVec.z > 1) continue;

      const sx = (this.projVec.x * 0.5 + 0.5) * width;
      const sy = (-this.projVec.y * 0.5 + 0.5) * height - progress * 44;

      if (sx < -80 || sx > width + 80 || sy < -80 || sy > height + 80) continue;

      const slot = this.dmgNumSlots[slotIdx++];
      const rounded = Math.max(1, Math.round(item.amount));
      const text = `-${rounded}`;
      if (slot.lastText !== text) {
        slot.lastText = text;
        slot.el.textContent = text;
      }

      const isBig = rounded >= 60;
      if (slot.isBig !== isBig) {
        slot.isBig = isBig;
        slot.el.classList.toggle('is-big', isBig);
      }

      const popScale = progress < 0.14 ? 1.24 - (progress / 0.14) * 0.24 : 1.0;
      const alpha = progress < 0.6 ? 1 : Math.max(0, 1 - (progress - 0.6) / 0.4);

      if (!slot.active) {
        slot.active = true;
        slot.el.style.display = 'block';
      }

      const opacityStr = alpha.toFixed(2);
      if (slot.lastOpacity !== opacityStr) {
        slot.lastOpacity = opacityStr;
        slot.el.style.opacity = opacityStr;
      }
      const transformStr = `translate3d(${Math.round(sx)}px, ${Math.round(sy)}px, 0) translate(-50%, -50%) scale(${popScale.toFixed(2)})`;
      if (slot.lastTransform !== transformStr) {
        slot.lastTransform = transformStr;
        slot.el.style.transform = transformStr;
      }
    }

    // Hide remaining unused pool slots
    for (let i = slotIdx; i < this.dmgNumSlots.length; i++) {
      const slot = this.dmgNumSlots[i];
      if (slot.active) {
        slot.active = false;
        slot.el.style.display = 'none';
      }
    }
  }

  private static isDefaultGuestName(displayName?: string | null): boolean {
    const trimmed = (displayName || '').trim();
    return !trimmed || /^Heavy#\d{4}$/i.test(trimmed);
  }

  private syncGameOverIdentity(displayName?: string, isAccount?: boolean): void {
    const hasChosenName = Boolean(isAccount) || !HudController.isDefaultGuestName(displayName);
    if (displayName && document.activeElement !== this.goNameInputEl) {
      this.goNameInputEl.value = displayName;
    }
    if (displayName && document.activeElement !== this.menuNameInputEl) {
      this.menuNameInputEl.value = displayName;
    }
    this.goIdentityBoxEl.style.display = hasChosenName ? 'none' : '';
    if (isAccount) {
      this.btnGoAccountEl.textContent = displayName || 'ACCOUNT';
      this.btnGoAccountEl.classList.add('is-authed');
      this.menuNameHintEl.textContent = 'Clean account name';
    } else {
      this.btnGoAccountEl.textContent = 'GOOGLE / SIGN IN';
      this.btnGoAccountEl.classList.remove('is-authed');
      this.menuNameHintEl.textContent = 'Guests get #xxxx tag';
    }
  }

  public setGameOverSubmissionState(view: GameOverSubmissionView): void {
    this.goLbStatusEl.textContent = view.message;
    this.goLbBannerEl.classList.remove('is-ok', 'is-warn', 'is-error');
    if (view.state === 'submitted') {
      this.goLbBannerEl.classList.add('is-ok');
    } else if (view.state === 'flagged') {
      this.goLbBannerEl.classList.add('is-warn');
    } else if (view.state === 'error') {
      this.goLbBannerEl.classList.add('is-error');
    }
    this.goLbBadgeEl.classList.toggle('is-hidden', !view.isPersonalBest);
    if (view.playerName) {
      this.syncGameOverIdentity(
        view.playerName,
        view.isAccount ?? Boolean(getCachedMe()?.authenticated)
      );
    }
  }

  public showWaveBanner(title: string, subtitle?: string): void {
    this.waveBannerTitleEl.textContent = title;
    this.waveBannerSubEl.textContent = subtitle ?? '';
    this.waveBannerSubEl.style.display = subtitle ? 'block' : 'none';

    this.waveBannerEl.classList.remove('is-active');
    void this.waveBannerEl.offsetWidth;
    this.waveBannerEl.classList.add('is-active');

    if (this.bannerTimeout !== null) {
      window.clearTimeout(this.bannerTimeout);
    }
    this.bannerTimeout = window.setTimeout(() => {
      this.waveBannerEl.classList.remove('is-active');
      this.bannerTimeout = null;
    }, 2250);
  }

  public dispose(): void {
    if (this.bannerTimeout !== null) {
      window.clearTimeout(this.bannerTimeout);
      this.bannerTimeout = null;
    }
    for (const fn of this.cleanupFns) {
      fn();
    }
    this.cleanupFns.length = 0;
    this.root.innerHTML = '';
  }
}
