import { DEFAULT_SETTINGS, type CrosshairStyle, type GameSettings, type GraphicsQuality } from '../types';

export const SETTINGS_STORAGE_KEY = 'tf2_heavy_arena_settings_v1';

const VALID_CROSSHAIR_STYLES: ReadonlySet<CrosshairStyle> = new Set([
  'cross',
  'dot',
  'circle-dot',
  'tf2-classic',
]);

function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.min(max, Math.max(min, value));
}

function readNumber(val: unknown, fallback: number, min: number, max: number): number {
  const num = typeof val === 'number' ? val : Number(val);
  if (!Number.isFinite(num)) return clamp(fallback, min, max);
  return clamp(num, min, max);
}

function readBoolean(val: unknown, fallback: boolean): boolean {
  return typeof val === 'boolean' ? val : fallback;
}

function readCrosshairStyle(val: unknown, fallback: CrosshairStyle): CrosshairStyle {
  if (typeof val === 'string' && VALID_CROSSHAIR_STYLES.has(val as CrosshairStyle)) {
    return val as CrosshairStyle;
  }
  return fallback;
}

const VALID_GRAPHICS_QUALITY: ReadonlySet<GraphicsQuality> = new Set(['fast', 'balanced', 'high']);

function readGraphicsQuality(val: unknown, fallback: GraphicsQuality): GraphicsQuality {
  if (typeof val === 'string' && VALID_GRAPHICS_QUALITY.has(val as GraphicsQuality)) {
    return val as GraphicsQuality;
  }
  return fallback;
}

function readCrosshairColor(val: unknown, fallback: string): string {
  if (typeof val === 'string' && /^#[0-9a-fA-F]{3,8}$/.test(val.trim())) {
    return val.trim();
  }
  return fallback;
}

/**
 * Safely merges partial/untrusted settings with DEFAULT_SETTINGS and clamps all bounds.
 */
export function sanitizeSettings(input: Partial<GameSettings> | null | undefined): GameSettings {
  const raw = input && typeof input === 'object' ? input : {};
  return {
    sensitivity: Math.round(readNumber(raw.sensitivity, DEFAULT_SETTINGS.sensitivity, 0.25, 10.0) * 100) / 100,
    fovDesired: Math.round(readNumber(raw.fovDesired, DEFAULT_SETTINGS.fovDesired, 70, 90)),
    viewmodelFov: Math.round(readNumber(raw.viewmodelFov, DEFAULT_SETTINGS.viewmodelFov, 54, 90)),
    drawViewmodel: readBoolean(raw.drawViewmodel, DEFAULT_SETTINGS.drawViewmodel),
    masterVolume: Math.round(readNumber(raw.masterVolume, DEFAULT_SETTINGS.masterVolume, 0, 1) * 100) / 100,
    minigunVolume: Math.round(readNumber(raw.minigunVolume, DEFAULT_SETTINGS.minigunVolume, 0, 1) * 100) / 100,
    hitsoundVolume: Math.round(readNumber(raw.hitsoundVolume, DEFAULT_SETTINGS.hitsoundVolume, 0, 1) * 100) / 100,
    crosshairStyle: readCrosshairStyle(raw.crosshairStyle, DEFAULT_SETTINGS.crosshairStyle),
    crosshairColor: readCrosshairColor(raw.crosshairColor, DEFAULT_SETTINGS.crosshairColor),
    crosshairSize: Math.round(readNumber(raw.crosshairSize, DEFAULT_SETTINGS.crosshairSize, 0.6, 2.0) * 100) / 100,
    combatTextBatching: readBoolean(raw.combatTextBatching, DEFAULT_SETTINGS.combatTextBatching),
    graphicsQuality: readGraphicsQuality(raw.graphicsQuality, DEFAULT_SETTINGS.graphicsQuality),
  };
}

/**
 * Loads settings from localStorage under 'tf2_heavy_arena_settings_v1',
 * safely merging with DEFAULT_SETTINGS and clamping all numeric values.
 */
export function loadSettings(): GameSettings {
  try {
    const raw = window.localStorage.getItem(SETTINGS_STORAGE_KEY);
    if (!raw) {
      return { ...DEFAULT_SETTINGS };
    }
    const parsed = JSON.parse(raw) as Partial<GameSettings>;
    return sanitizeSettings(parsed);
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

/**
 * Persists clamped settings to localStorage under 'tf2_heavy_arena_settings_v1'.
 */
export function saveSettings(settings: GameSettings): void {
  try {
    const clean = sanitizeSettings(settings);
    window.localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify(clean));
  } catch {
    // Ignore storage quota / private mode failures gracefully.
  }
}
