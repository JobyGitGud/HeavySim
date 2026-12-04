import { DEFAULT_SETTINGS, type CrosshairStyle, type GameSettings, type GraphicsQuality } from '../types';

export const SETTINGS_STORAGE_KEY = 'tf2_heavy_arena_settings_v1';
export const SETTINGS_COOKIE_KEY = 'heavysim_settings_v1';
const SETTINGS_COOKIE_MAX_AGE_SEC = 60 * 60 * 24 * 365;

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

function readCookie(name: string): string | null {
  try {
    const cookieStr = document.cookie;
    if (!cookieStr) return null;
    const prefix = `${name}=`;
    const parts = cookieStr.split(';');
    for (let i = 0; i < parts.length; i++) {
      const part = parts[i].trim();
      if (part.startsWith(prefix)) {
        return decodeURIComponent(part.slice(prefix.length));
      }
    }
    return null;
  } catch {
    return null;
  }
}

function writeCookie(name: string, value: string): void {
  try {
    const secure = window.location.protocol === 'https:' ? '; Secure' : '';
    document.cookie = `${name}=${encodeURIComponent(value)}; Max-Age=${SETTINGS_COOKIE_MAX_AGE_SEC}; Path=/; SameSite=Lax${secure}`;
  } catch {
    return;
  }
}

function defaultScreenShake(): boolean {
  try {
    if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
      return !window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    }
  } catch {
    return DEFAULT_SETTINGS.screenShake;
  }
  return DEFAULT_SETTINGS.screenShake;
}

export function sanitizeSettings(input: Partial<GameSettings> | null | undefined): GameSettings {
  const raw = input && typeof input === 'object' ? input : {};
  return {
    sensitivity: Math.round(readNumber(raw.sensitivity, DEFAULT_SETTINGS.sensitivity, 0.05, 30.0) * 100) / 100,
    mYaw: Math.round(readNumber(raw.mYaw, DEFAULT_SETTINGS.mYaw, 0.005, 0.1) * 10000) / 10000,
    mouseDpi: Math.round(readNumber(raw.mouseDpi, DEFAULT_SETTINGS.mouseDpi, 100, 12800)),
    fovDesired: Math.round(readNumber(raw.fovDesired, DEFAULT_SETTINGS.fovDesired, 70, 90)),
    viewmodelFov: Math.round(readNumber(raw.viewmodelFov, DEFAULT_SETTINGS.viewmodelFov, 54, 90)),
    drawViewmodel: readBoolean(raw.drawViewmodel, DEFAULT_SETTINGS.drawViewmodel),
    masterVolume: Math.round(readNumber(raw.masterVolume, DEFAULT_SETTINGS.masterVolume, 0, 1) * 100) / 100,
    minigunVolume: Math.round(readNumber(raw.minigunVolume, DEFAULT_SETTINGS.minigunVolume, 0, 1) * 100) / 100,
    hitsoundEnabled: readBoolean(raw.hitsoundEnabled, DEFAULT_SETTINGS.hitsoundEnabled),
    hitsoundVolume: Math.round(readNumber(raw.hitsoundVolume, DEFAULT_SETTINGS.hitsoundVolume, 0, 1) * 100) / 100,
    crosshairStyle: readCrosshairStyle(raw.crosshairStyle, DEFAULT_SETTINGS.crosshairStyle),
    crosshairColor: readCrosshairColor(raw.crosshairColor, DEFAULT_SETTINGS.crosshairColor),
    crosshairSize: Math.round(readNumber(raw.crosshairSize, DEFAULT_SETTINGS.crosshairSize, 0.6, 2.0) * 100) / 100,
    combatTextBatching: readBoolean(raw.combatTextBatching, DEFAULT_SETTINGS.combatTextBatching),
    screenShake: readBoolean(raw.screenShake, defaultScreenShake()),
    graphicsQuality: readGraphicsQuality(raw.graphicsQuality, DEFAULT_SETTINGS.graphicsQuality),
  };
}

export function loadSettings(): GameSettings {
  const fromCookie = readCookie(SETTINGS_COOKIE_KEY);
  if (fromCookie) {
    try {
      const parsed = JSON.parse(fromCookie) as Partial<GameSettings>;
      return sanitizeSettings(parsed);
    } catch {
      void 0;
    }
  }

  try {
    const raw = window.localStorage.getItem(SETTINGS_STORAGE_KEY);
    if (!raw) {
      return sanitizeSettings(null);
    }
    const parsed = JSON.parse(raw) as Partial<GameSettings>;
    const clean = sanitizeSettings(parsed);
    writeCookie(SETTINGS_COOKIE_KEY, JSON.stringify(clean));
    return clean;
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

export function saveSettings(settings: GameSettings): void {
  const clean = sanitizeSettings(settings);
  const encoded = JSON.stringify(clean);
  writeCookie(SETTINGS_COOKIE_KEY, encoded);
  try {
    window.localStorage.setItem(SETTINGS_STORAGE_KEY, encoded);
  } catch {
    return;
  }
}
