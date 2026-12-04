import {
  OAUTH_STATE_COOKIE_NAME,
  claimGuestRunsForAccount,
  createSessionCookie,
  generateUniqueUsername,
  resolveIdentity,
  sanitizeDisplayName,
  sanitizeReturnPath,
} from '../../../_lib/auth';
import { buildCookieHeader, parseCookies, sha256Hex } from '../../../_lib/crypto';
import type { PagesHandler } from '../../../_lib/types';

interface OAuthStateRow {
  state_hash: string;
  code_verifier: string;
  guest_id: string;
  return_to: string;
  expires_at: number;
}

interface GoogleTokenResponse {
  access_token?: string;
  id_token?: string;
  error?: string;
}

interface GoogleUserInfo {
  sub?: string;
  email?: string;
  email_verified?: boolean;
  name?: string;
  given_name?: string;
  picture?: string;
}

interface ExistingAccountRow {
  id: string;
  username: string;
  display_name: string;
}

const DEFAULT_TOKEN_URL = 'https://oauth2.googleapis.com/token';
const DEFAULT_USERINFO_URL = 'https://openidconnect.googleapis.com/v1/userinfo';

function buildRedirect(
  origin: string,
  returnTo: string,
  params: Record<string, string>,
  cookies: string[]
): Response {
  const target = new URL(returnTo, origin);
  for (const [k, v] of Object.entries(params)) {
    target.searchParams.set(k, v);
  }
  const headers = new Headers();
  headers.set('Location', target.toString());
  headers.set('Cache-Control', 'no-store');
  for (const c of cookies) {
    headers.append('Set-Cookie', c);
  }
  return new Response(null, { status: 302, headers });
}

export const onRequestGet: PagesHandler = async ({ request, env }) => {
  const url = new URL(request.url);
  const clearStateCookie = buildCookieHeader(OAUTH_STATE_COOKIE_NAME, '', request, {
    maxAgeSec: 0,
    httpOnly: true,
  });

  if (!env.GOOGLE_CLIENT_ID || !env.GOOGLE_CLIENT_SECRET) {
    return buildRedirect(url.origin, '/#leaderboard', { auth_error: 'google_not_configured' }, [
      clearStateCookie,
    ]);
  }

  const oauthErr = url.searchParams.get('error');
  if (oauthErr) {
    return buildRedirect(url.origin, '/#leaderboard', { auth_error: 'google_cancelled' }, [
      clearStateCookie,
    ]);
  }

  const code = url.searchParams.get('code') || '';
  const state = url.searchParams.get('state') || '';
  const cookies = parseCookies(request);
  const cookieState = cookies[OAUTH_STATE_COOKIE_NAME] || '';

  if (!code || !state || !cookieState || state !== cookieState) {
    return buildRedirect(url.origin, '/#leaderboard', { auth_error: 'invalid_state' }, [
      clearStateCookie,
    ]);
  }

  const stateHash = await sha256Hex(state);
  const stateRow = await env.DB.prepare(
    `SELECT state_hash, code_verifier, guest_id, return_to, expires_at
     FROM oauth_states
     WHERE state_hash = ?
     LIMIT 1`
  )
    .bind(stateHash)
    .first<OAuthStateRow>();

  const now = Date.now();
  if (!stateRow || Number(stateRow.expires_at) < now) {
    await env.DB.prepare('DELETE FROM oauth_states WHERE state_hash = ?').bind(stateHash).run();
    return buildRedirect(url.origin, '/#leaderboard', { auth_error: 'expired_state' }, [
      clearStateCookie,
    ]);
  }

  const delRes = await env.DB.prepare('DELETE FROM oauth_states WHERE state_hash = ?')
    .bind(stateHash)
    .run();
  if (Number(delRes.meta?.changes ?? 0) !== 1) {
    return buildRedirect(url.origin, '/#leaderboard', { auth_error: 'expired_state' }, [
      clearStateCookie,
    ]);
  }

  const returnTo = sanitizeReturnPath(stateRow.return_to);
  const redirectUri = `${url.origin}/api/auth/google/callback`;

  const tokenForm = new URLSearchParams();
  tokenForm.set('client_id', env.GOOGLE_CLIENT_ID);
  tokenForm.set('client_secret', env.GOOGLE_CLIENT_SECRET);
  tokenForm.set('code', code);
  tokenForm.set('code_verifier', stateRow.code_verifier);
  tokenForm.set('grant_type', 'authorization_code');
  tokenForm.set('redirect_uri', redirectUri);

  let tokenData: GoogleTokenResponse | null = null;
  try {
    const tokenRes = await fetch(env.GOOGLE_TOKEN_URL || DEFAULT_TOKEN_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: tokenForm.toString(),
    });
    if (!tokenRes.ok) {
      return buildRedirect(url.origin, returnTo, { auth_error: 'token_exchange_failed' }, [
        clearStateCookie,
      ]);
    }
    tokenData = (await tokenRes.json()) as GoogleTokenResponse;
  } catch {
    return buildRedirect(url.origin, returnTo, { auth_error: 'token_exchange_failed' }, [
      clearStateCookie,
    ]);
  }

  if (!tokenData?.access_token) {
    return buildRedirect(url.origin, returnTo, { auth_error: 'token_exchange_failed' }, [
      clearStateCookie,
    ]);
  }

  let profile: GoogleUserInfo | null = null;
  try {
    const userRes = await fetch(env.GOOGLE_USERINFO_URL || DEFAULT_USERINFO_URL, {
      headers: { Authorization: `Bearer ${tokenData.access_token}` },
    });
    if (!userRes.ok) {
      return buildRedirect(url.origin, returnTo, { auth_error: 'profile_fetch_failed' }, [
        clearStateCookie,
      ]);
    }
    profile = (await userRes.json()) as GoogleUserInfo;
  } catch {
    return buildRedirect(url.origin, returnTo, { auth_error: 'profile_fetch_failed' }, [
      clearStateCookie,
    ]);
  }

  const googleSub = typeof profile?.sub === 'string' ? profile.sub.trim() : '';
  const email = typeof profile?.email === 'string' ? profile.email.trim().toLowerCase() : '';
  const emailVerified = profile?.email_verified === true;
  if (!googleSub || !email || !emailVerified) {
    return buildRedirect(url.origin, returnTo, { auth_error: 'unverified_email' }, [
      clearStateCookie,
    ]);
  }

  const avatarUrl =
    typeof profile?.picture === 'string' && profile.picture.startsWith('https://')
      ? profile.picture.slice(0, 500)
      : null;

  const identity = await resolveIdentity(request, env.DB);
  const effectiveGuestId = stateRow.guest_id || identity.guestId;

  const bySub = await env.DB.prepare(
    'SELECT id, username, display_name FROM accounts WHERE google_sub = ? LIMIT 1'
  )
    .bind(googleSub)
    .first<ExistingAccountRow>();

  let accountId: string;
  let displayName: string;

  if (bySub) {
    accountId = bySub.id;
    displayName = bySub.display_name;
    await env.DB.prepare(
      'UPDATE accounts SET email = ?, avatar_url = ?, last_seen_at = ? WHERE id = ?'
    )
      .bind(email, avatarUrl, now, accountId)
      .run();
  } else if (identity.account) {
    accountId = identity.account.id;
    displayName = identity.account.display_name;
    await env.DB.prepare(
      'UPDATE accounts SET google_sub = ?, email = ?, avatar_url = ?, last_seen_at = ? WHERE id = ?'
    )
      .bind(googleSub, email, avatarUrl, now, accountId)
      .run();
  } else {
    accountId = crypto.randomUUID();
    const username = await generateUniqueUsername(env.DB, email, profile?.name);

    const savedGuestNameRow = await env.DB.prepare(
      `SELECT player_name
       FROM runs
       WHERE guest_id = ? AND account_id IS NULL
       ORDER BY created_at DESC
       LIMIT 1`
    )
      .bind(effectiveGuestId)
      .first<{ player_name: string }>();

    const customGuestName =
      savedGuestNameRow?.player_name && !/^Heavy#\d{4}$/.test(savedGuestNameRow.player_name)
        ? sanitizeDisplayName(savedGuestNameRow.player_name)
        : null;

    const googleNameCandidate =
      sanitizeDisplayName(profile?.given_name) ||
      sanitizeDisplayName(profile?.name?.slice(0, 20)) ||
      sanitizeDisplayName(email.split('@')[0]?.slice(0, 20)) ||
      username;

    displayName = customGuestName || googleNameCandidate;

    await env.DB.prepare(
      `INSERT INTO accounts (id, username, display_name, password_hash, google_sub, email, avatar_url, created_at, last_seen_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
      .bind(
        accountId,
        username,
        displayName,
        'google_oauth_only',
        googleSub,
        email,
        avatarUrl,
        now,
        now
      )
      .run();
  }

  await claimGuestRunsForAccount(env.DB, effectiveGuestId, {
    id: accountId,
    displayName,
  });

  const sessionCookie = await createSessionCookie(env.DB, accountId, request);
  const responseCookies = [clearStateCookie, sessionCookie];
  if (identity.setGuestCookie) {
    responseCookies.push(identity.setGuestCookie);
  }

  return buildRedirect(url.origin, returnTo, { auth: 'google' }, responseCookies);
};
