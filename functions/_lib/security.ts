import { sha256Hex } from './crypto';
import type { D1Database } from './types';

export const SECURITY_HEADERS: Record<string, string> = {
  'Strict-Transport-Security': 'max-age=31536000; includeSubDomains',
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=(), usb=()',
  'Cross-Origin-Opener-Policy': 'same-origin-allow-popups',
};

export const DUMMY_PASSWORD_HASH =
  'pbkdf2_sha256$100000$0102030405060708090a0b0c0d0e0f10$0000000000000000000000000000000000000000000000000000000000000000';

const MAX_API_BODY_BYTES = 32768;
export const MAX_SUBMISSION_BODY_BYTES = 512 * 1024;

export function isAllowedOrigin(origin: string, requestOrigin: string): boolean {
  if (origin === requestOrigin) return true;
  try {
    const parsed = new URL(origin);
    const host = parsed.hostname.toLowerCase();
    if (parsed.protocol === 'https:') {
      if (host === 'playheavysim.com' || host === 'www.playheavysim.com') return true;
      if (host === 'heavysim.pages.dev' || host.endsWith('.heavysim.pages.dev')) return true;
    }
    if (parsed.protocol === 'http:' && (host === '127.0.0.1' || host === 'localhost')) {
      return true;
    }
  } catch {
    return false;
  }
  return false;
}

export function checkMutationSecurity(request: Request): { status: number; error: string } | null {
  const method = request.method.toUpperCase();
  if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') {
    return null;
  }

  const url = new URL(request.url);
  const maxBytes = method === 'POST' && url.pathname === '/api/runs/submit'
    ? MAX_SUBMISSION_BODY_BYTES
    : MAX_API_BODY_BYTES;
  const contentLengthHeader = request.headers.get('content-length');
  if (contentLengthHeader) {
    const len = Number(contentLengthHeader);
    if (len > maxBytes) {
      return { status: 413, error: 'Request payload too large.' };
    }
  }

  const fetchSite = (request.headers.get('sec-fetch-site') || '').toLowerCase();
  if (fetchSite === 'cross-site') {
    return { status: 403, error: 'Cross-site requests are not allowed.' };
  }

  const reqOrigin = url.origin;
  const originHeader = request.headers.get('origin');
  if (originHeader) {
    if (!isAllowedOrigin(originHeader, reqOrigin)) {
      return { status: 403, error: 'Invalid request origin.' };
    }
    return null;
  }

  const refererHeader = request.headers.get('referer');
  if (refererHeader) {
    try {
      const refOrigin = new URL(refererHeader).origin;
      if (!isAllowedOrigin(refOrigin, reqOrigin)) {
        return { status: 403, error: 'Invalid request referer.' };
      }
    } catch {
      return { status: 403, error: 'Invalid request referer.' };
    }
  }

  return null;
}

export function applySecurityHeaders(response: Response): Response {
  const headers = new Headers(response.headers);
  for (const [k, v] of Object.entries(SECURITY_HEADERS)) {
    if (!headers.has(k)) {
      headers.set(k, v);
    }
  }
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

export async function checkSlidingWindowLimit(
  db: D1Database,
  bucket: string,
  rawKey: string,
  windowMs: number,
  maxCount: number
): Promise<boolean> {
  const now = Date.now();
  const since = now - windowMs;
  const keyHash = await sha256Hex(`${bucket}:${rawKey}`);
  const row = await db
    .prepare(
      'SELECT COUNT(*) AS cnt FROM security_events WHERE bucket = ? AND key_hash = ? AND created_at > ?'
    )
    .bind(bucket, keyHash, since)
    .first<{ cnt: number }>();
  return Number(row?.cnt ?? 0) >= maxCount;
}

export async function recordSecurityEvent(
  db: D1Database,
  bucket: string,
  rawKey: string
): Promise<void> {
  const now = Date.now();
  const keyHash = await sha256Hex(`${bucket}:${rawKey}`);
  await db
    .prepare('INSERT INTO security_events (bucket, key_hash, created_at) VALUES (?, ?, ?)')
    .bind(bucket, keyHash, now)
    .run();
  if (Math.random() < 0.05) {
    const cutoff = now - 24 * 60 * 60 * 1000;
    await db.prepare('DELETE FROM security_events WHERE created_at < ?').bind(cutoff).run();
    await db.prepare('DELETE FROM sessions WHERE expires_at < ?').bind(now).run();
  }
}
