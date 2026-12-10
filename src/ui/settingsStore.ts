import { SELECTABLE_REFRESH_RATES, type RefreshRateSetting } from '../engine/refreshRate';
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

export function readRefreshRate(val: unknown, fallback: RefreshRateSetting): RefreshRateSetting {
  if (typeof val !== 'number' && typeof val !== 'string') return fallback;
  if (typeof val === 'string' && val.trim().toLowerCase() === 'auto') return 'auto';
  const hz = Number(val);
  return SELECTABLE_REFRESH_RATES.find(rate => rate === hz) ?? fallback;
}

function readCrosshairColor(val: unknown, fallback: string): string {
  if (typeof val === 'string' && /^#(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i.test(val.trim())) {
    return val.trim();
  }
  return fallback;
}

interface StoredSettingsEnvelope {
  savedAt: number;
  settings: Partial<GameSettings>;
}

function getSharedCookieDomain(): string {
  try {
    const host = window.location.hostname.toLowerCase();
    if (host === 'playheavysim.com' || host.endsWith('.playheavysim.com')) {
      return '; Domain=.playheavysim.com';
    }
  } catch {
    return '';
  }
  return '';
}

function parseStoredPayload(raw: string): StoredSettingsEnvelope | null {
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (!parsed || typeof parsed !== 'object') return null;
    if (parsed.settings && typeof parsed.settings === 'object') {
      const savedAt = typeof parsed.savedAt === 'number' && Number.isFinite(parsed.savedAt) ? parsed.savedAt : 0;
      return { savedAt, settings: parsed.settings as Partial<GameSettings> };
    }
    const savedAt = typeof parsed._savedAt === 'number' && Number.isFinite(parsed._savedAt) ? parsed._savedAt : 1;
    return { savedAt, settings: parsed as Partial<GameSettings> };
  } catch {
    return null;
  }
}

function readAllCookies(name: string): string[] {
  const results: string[] = [];
  try {
    const cookieStr = document.cookie;
    if (!cookieStr) return results;
    const prefix = `${name}=`;
    const parts = cookieStr.split(';');
    for (let i = 0; i < parts.length; i++) {
      const part = parts[i].trim();
      if (part.startsWith(prefix)) {
        try {
          results.push(decodeURIComponent(part.slice(prefix.length)));
        } catch {
          void 0;
        }
      }
    }
  } catch {
    return results;
  }
  return results;
}

function writeCookie(name: string, value: string): void {
  try {
    const secure = window.location.protocol === 'https:' ? '; Secure' : '';
    const expires = new Date(Date.now() + SETTINGS_COOKIE_MAX_AGE_SEC * 1000).toUTCString();
    const encoded = encodeURIComponent(value);
    const domain = getSharedCookieDomain();
    if (domain) {
      document.cookie = `${name}=; Max-Age=0; Expires=Thu, 01 Jan 1970 00:00:00 GMT; Path=/; SameSite=Lax${secure}`;
      document.cookie = `${name}=${encoded}; Max-Age=${SETTINGS_COOKIE_MAX_AGE_SEC}; Expires=${expires}; Path=/; SameSite=Lax${domain}${secure}`;
    } else {
      document.cookie = `${name}=${encoded}; Max-Age=${SETTINGS_COOKIE_MAX_AGE_SEC}; Expires=${expires}; Path=/; SameSite=Lax${secure}`;
    }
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
    deathSoundEnabled: readBoolean(raw.deathSoundEnabled, DEFAULT_SETTINGS.deathSoundEnabled),
    deathSoundVolume: Math.round(readNumber(raw.deathSoundVolume, DEFAULT_SETTINGS.deathSoundVolume, 0, 1) * 100) / 100,
    crosshairStyle: readCrosshairStyle(raw.crosshairStyle, DEFAULT_SETTINGS.crosshairStyle),
    crosshairColor: readCrosshairColor(raw.crosshairColor, DEFAULT_SETTINGS.crosshairColor),
    crosshairSize: Math.round(readNumber(raw.crosshairSize, DEFAULT_SETTINGS.crosshairSize, 0.6, 2.0) * 100) / 100,
    showHitmarker: readBoolean(raw.showHitmarker, DEFAULT_SETTINGS.showHitmarker),
    combatTextBatching: readBoolean(raw.combatTextBatching, DEFAULT_SETTINGS.combatTextBatching),
    screenShake: readBoolean(raw.screenShake, defaultScreenShake()),
    refreshRate: readRefreshRate(raw.refreshRate, DEFAULT_SETTINGS.refreshRate),
    graphicsQuality: readGraphicsQuality(raw.graphicsQuality, DEFAULT_SETTINGS.graphicsQuality),
  };
}

export function loadSettings(): GameSettings {
  let best: StoredSettingsEnvelope | null = null;

  const cookiePayloads = readAllCookies(SETTINGS_COOKIE_KEY);
  for (let i = 0; i < cookiePayloads.length; i++) {
    const parsed = parseStoredPayload(cookiePayloads[i]);
    if (parsed && (!best || parsed.savedAt >= best.savedAt)) {
      best = parsed;
    }
  }

  try {
    const rawLs = window.localStorage.getItem(SETTINGS_STORAGE_KEY);
    if (rawLs) {
      const parsed = parseStoredPayload(rawLs);
      if (parsed && (!best || parsed.savedAt > best.savedAt)) {
        best = parsed;
      }
    }
  } catch {
    void 0;
  }

  if (!best) {
    return sanitizeSettings(null);
  }

  const clean = sanitizeSettings(best.settings);
  const synced = JSON.stringify({ ...clean, _savedAt: best.savedAt || Date.now() });
  writeCookie(SETTINGS_COOKIE_KEY, synced);
  try {
    window.localStorage.setItem(SETTINGS_STORAGE_KEY, synced);
  } catch {
    void 0;
  }
  return clean;
}

export function saveSettings(settings: GameSettings): void {
  const clean = sanitizeSettings(settings);
  const encoded = JSON.stringify({ ...clean, _savedAt: Date.now() });
  writeCookie(SETTINGS_COOKIE_KEY, encoded);
  try {
    window.localStorage.setItem(SETTINGS_STORAGE_KEY, encoded);
  } catch {
    return;
  }
}
