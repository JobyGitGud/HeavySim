import { buildCookieHeader, parseCookies, randomTokenHex, sha256Hex } from './crypto';
import type { AccountRecord, CareerStats, D1Database, Env } from './types';

export const SESSION_COOKIE_NAME = 'hs_session';
export const GUEST_COOKIE_NAME = 'hs_guest';
export const OAUTH_STATE_COOKIE_NAME = 'hs_oauth_state';
export const SESSION_MAX_AGE_SEC = 60 * 60 * 24 * 30;
export const GUEST_MAX_AGE_SEC = 60 * 60 * 24 * 365;
export const OAUTH_STATE_MAX_AGE_SEC = 60 * 10;

const USERNAME_REGEX = /^[a-z0-9_.-]{3,20}$/;

export function jsonResponse(
  body: unknown,
  status = 200,
  extraHeaders?: HeadersInit
): Response {
  const headers = new Headers(extraHeaders);
  headers.set('Content-Type', 'application/json; charset=utf-8');
  headers.set('Cache-Control', 'no-store');
  return new Response(JSON.stringify(body), { status, headers });
}

export async function readJsonBody<T>(request: Request): Promise<T | null> {
  try {
    const raw = await request.text();
    if (!raw || raw.length > 65536) return null;
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object') return null;
    return parsed as T;
  } catch {
    return null;
  }
}

export function sanitizeDisplayName(input: unknown): string | null {
  if (typeof input !== 'string') return null;
  const cleaned = input
    .replace(/[\u0000-\u001F\u007F<>]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (cleaned.length < 2 || cleaned.length > 20) return null;
  return cleaned;
}

export function normalizeUsername(input: unknown): string | null {
  if (typeof input !== 'string') return null;
  const normalized = input.trim().toLowerCase();
  if (!USERNAME_REGEX.test(normalized)) return null;
  return normalized;
}

export function guestTagForId(guestId: string): string {
  let hash = 2166136261;
  for (let i = 0; i < guestId.length; i++) {
    hash ^= guestId.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return String(Math.abs(hash) % 10000).padStart(4, '0');
}

export function stripGuestTag(name: string): string {
  let base = name.trim();
  while (/^#\d{4}$/.test(base.slice(-5))) {
    base = base.slice(0, -5).trimEnd();
  }
  return base;
}

export function sanitizeGuestBaseName(input: unknown): string | null {
  if (typeof input !== 'string') return null;
  const cleaned = stripGuestTag(
    input
      .replace(/[\u0000-\u001F\u007F<>]/g, '')
      .replace(/\s+/g, ' ')
      .trim()
  );
  const base = stripGuestTag(cleaned.slice(0, 15));
  return base.length >= 2 ? base : null;
}

export function formatGuestDisplayName(input: unknown, guestId: string): string {
  const base = sanitizeGuestBaseName(input) || 'Heavy';
  return `${base}#${guestTagForId(guestId)}`;
}

export function defaultGuestName(guestId: string): string {
  return `Heavy#${guestTagForId(guestId)}`;
}

export async function hashClientIp(request: Request, env: Env): Promise<string> {
  const rawIp =
    request.headers.get('cf-connecting-ip') ||
    request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ||
    'local-dev';
  const salt = env.IP_HASH_SALT || 'heavysim_ip_v1';
  return sha256Hex(`${salt}:${rawIp}`);
}

export interface CallerIdentity {
  account: AccountRecord | null;
  guestId: string;
  setGuestCookie: string | null;
}

export async function resolveIdentity(
  request: Request,
  db: D1Database
): Promise<CallerIdentity> {
  const cookies = parseCookies(request);
  let guestId = cookies[GUEST_COOKIE_NAME] || request.headers.get('x-heavysim-guest') || '';
  let setGuestCookie: string | null = null;

  if (!/^[a-f0-9]{16,64}$/.test(guestId)) {
    guestId = randomTokenHex(16);
    setGuestCookie = buildCookieHeader(GUEST_COOKIE_NAME, guestId, request, {
      maxAgeSec: GUEST_MAX_AGE_SEC,
      httpOnly: false,
    });
  }

  let account: AccountRecord | null = null;
  const rawSession = cookies[SESSION_COOKIE_NAME];
  if (rawSession && rawSession.length >= 32) {
    const tokenHash = await sha256Hex(rawSession);
    const now = Date.now();
    const row = await db
      .prepare(
        `SELECT a.id, a.username, a.display_name, a.google_sub, a.email, a.avatar_url, a.created_at, a.last_seen_at
         FROM sessions s
         INNER JOIN accounts a ON a.id = s.account_id
         WHERE s.token_hash = ? AND s.expires_at > ?
         LIMIT 1`
      )
      .bind(tokenHash, now)
      .first<AccountRecord>();
    if (row) {
      account = row;
    }
  }

  return { account, guestId, setGuestCookie };
}

export async function createSessionCookie(
  db: D1Database,
  accountId: string,
  request: Request
): Promise<string> {
  const rawToken = randomTokenHex(32);
  const tokenHash = await sha256Hex(rawToken);
  const now = Date.now();
  const expiresAt = now + SESSION_MAX_AGE_SEC * 1000;
  await db
    .prepare(
      'INSERT INTO sessions (token_hash, account_id, created_at, expires_at) VALUES (?, ?, ?, ?)'
    )
    .bind(tokenHash, accountId, now, expiresAt)
    .run();
  return buildCookieHeader(SESSION_COOKIE_NAME, rawToken, request, {
    maxAgeSec: SESSION_MAX_AGE_SEC,
    httpOnly: true,
  });
}

export async function clearSession(
  db: D1Database,
  request: Request
): Promise<string> {
  const cookies = parseCookies(request);
  const rawSession = cookies[SESSION_COOKIE_NAME];
  if (rawSession) {
    const tokenHash = await sha256Hex(rawSession);
    await db.prepare('DELETE FROM sessions WHERE token_hash = ?').bind(tokenHash).run();
  }
  return buildCookieHeader(SESSION_COOKIE_NAME, '', request, {
    maxAgeSec: 0,
    httpOnly: true,
  });
}

export async function getCareerStats(
  db: D1Database,
  filter: { accountId?: string; guestId?: string }
): Promise<CareerStats> {
  const whereClause = filter.accountId
    ? 'account_id = ? AND trust_status = ?'
    : 'guest_id = ? AND account_id IS NULL AND trust_status = ?';
  const key = filter.accountId || filter.guestId || '';

  const row = await db
    .prepare(
      `SELECT
         COUNT(*) AS games_played,
         COALESCE(MAX(wave), 0) AS best_wave,
         COALESCE(MAX(score), 0) AS best_score,
         COALESCE(SUM(kills), 0) AS total_kills,
         COALESCE(SUM(total_damage), 0) AS total_damage,
         COALESCE(SUM(shots_fired), 0) AS total_shots_fired,
         COALESCE(SUM(shots_hit), 0) AS total_shots_hit,
         COALESCE(MAX(best_streak), 0) AS best_streak
       FROM runs
       WHERE ${whereClause}`
    )
    .bind(key, 'verified')
    .first<{
      games_played: number;
      best_wave: number;
      best_score: number;
      total_kills: number;
      total_damage: number;
      total_shots_fired: number;
      total_shots_hit: number;
      best_streak: number;
    }>();

  if (!row || !row.games_played) {
    return {
      gamesPlayed: 0,
      bestWave: 0,
      bestScore: 0,
      totalKills: 0,
      totalDamage: 0,
      avgAccuracyPct: 0,
      bestStreak: 0,
    };
  }

  const avgAccuracyPct =
    row.total_shots_fired > 0
      ? Math.round((row.total_shots_hit / row.total_shots_fired) * 1000) / 10
      : 0;

  return {
    gamesPlayed: Number(row.games_played),
    bestWave: Number(row.best_wave),
    bestScore: Number(row.best_score),
    totalKills: Number(row.total_kills),
    totalDamage: Number(row.total_damage),
    avgAccuracyPct,
    bestStreak: Number(row.best_streak),
  };
}

export async function claimGuestRunsForAccount(
  db: D1Database,
  guestId: string,
  account: { id: string; displayName: string }
): Promise<number> {
  const res = await db
    .prepare(
      `UPDATE runs
       SET account_id = ?, player_name = ?, is_account = 1
       WHERE guest_id = ? AND account_id IS NULL`
    )
    .bind(account.id, account.displayName, guestId)
    .run();
  return Number(res.meta?.changes ?? 0);
}

export function sanitizeReturnPath(input: string | null | undefined): string {
  if (!input || typeof input !== 'string') return '/#leaderboard';
  const trimmed = input.trim();
  if (!trimmed.startsWith('/') || trimmed.startsWith('//')) return '/#leaderboard';
  if (/[\r\n]/.test(trimmed)) return '/#leaderboard';
  return trimmed.slice(0, 200);
}

export async function generateAnonymousUsername(db: D1Database): Promise<string> {
  for (let i = 0; i < 12; i++) {
    const candidate = `heavy_${randomTokenHex(4)}`;
    const clash = await db
      .prepare('SELECT id FROM accounts WHERE username = ? LIMIT 1')
      .bind(candidate)
      .first<{ id: string }>();
    if (!clash) return candidate;
  }
  return `heavy_${randomTokenHex(6)}`.slice(0, 20);
}

export async function isRateLimited(
  db: D1Database,
  table: 'run_sessions' | 'runs',
  ipHash: string,
  windowMs: number,
  maxRequests: number
): Promise<boolean> {
  const since = Date.now() - windowMs;
  const sql =
    table === 'run_sessions'
      ? 'SELECT COUNT(*) AS cnt FROM run_sessions WHERE ip_hash = ? AND created_at > ?'
      : 'SELECT COUNT(*) AS cnt FROM runs WHERE ip_hash = ? AND created_at > ?';
  const row = await db.prepare(sql).bind(ipHash, since).first<{ cnt: number }>();
  return Number(row?.cnt ?? 0) >= maxRequests;
}
