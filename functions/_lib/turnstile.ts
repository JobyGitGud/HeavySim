import type { Env } from './types';

interface TurnstileVerifyResponse {
  success: boolean;
  hostname?: string;
  'error-codes'?: string[];
}

const DEFAULT_VERIFY_URL = 'https://challenges.cloudflare.com/turnstile/v0/siteverify';

function isAllowedTurnstileHost(hostname: string): boolean {
  const host = hostname.toLowerCase();
  if (host === 'playheavysim.com' || host === 'www.playheavysim.com') return true;
  if (host === 'heavysim.pages.dev' || host.endsWith('.heavysim.pages.dev')) return true;
  if (host === '127.0.0.1' || host === 'localhost' || host === 'example.com') return true;
  return false;
}

export function isTurnstileEnabled(env: Env): boolean {
  return Boolean(env.TURNSTILE_SITE_KEY && env.TURNSTILE_SECRET_KEY);
}

export async function verifyTurnstileToken(
  token: unknown,
  request: Request,
  env: Env
): Promise<{ ok: boolean; error?: string }> {
  if (!isTurnstileEnabled(env)) {
    return { ok: true };
  }

  if (typeof token !== 'string' || token.trim().length < 10 || token.length > 4096) {
    return { ok: false, error: 'Complete the verification check before continuing.' };
  }

  const form = new URLSearchParams();
  form.set('secret', env.TURNSTILE_SECRET_KEY!);
  form.set('response', token.trim());
  const remoteIp = request.headers.get('cf-connecting-ip');
  if (remoteIp) {
    form.set('remoteip', remoteIp);
  }

  try {
    const res = await fetch(env.TURNSTILE_VERIFY_URL || DEFAULT_VERIFY_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: form.toString(),
    });
    if (!res.ok) {
      return { ok: false, error: 'Verification service error. Please try again.' };
    }
    const data = (await res.json()) as TurnstileVerifyResponse;
    if (!data.success) {
      return { ok: false, error: 'Verification check failed. Please retry.' };
    }
    if (data.hostname && !isAllowedTurnstileHost(data.hostname)) {
      return { ok: false, error: 'Verification hostname mismatch.' };
    }
    return { ok: true };
  } catch {
    return { ok: false, error: 'Could not verify challenge. Please retry.' };
  }
}
