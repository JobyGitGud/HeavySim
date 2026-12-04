import {
  OAUTH_STATE_COOKIE_NAME,
  OAUTH_STATE_MAX_AGE_SEC,
  resolveIdentity,
  sanitizeReturnPath,
} from '../../../_lib/auth';
import {
  buildCookieHeader,
  randomBase64Url,
  randomTokenHex,
  sha256Base64Url,
  sha256Hex,
} from '../../../_lib/crypto';
import type { PagesHandler } from '../../../_lib/types';

function redirectWithError(origin: string, returnTo: string, code: string): Response {
  const target = new URL(returnTo, origin);
  target.searchParams.set('auth_error', code);
  return Response.redirect(target.toString(), 302);
}

export const onRequestGet: PagesHandler = async ({ request, env }) => {
  const url = new URL(request.url);
  const returnTo = sanitizeReturnPath(url.searchParams.get('returnTo'));

  if (!env.GOOGLE_CLIENT_ID || !env.GOOGLE_CLIENT_SECRET) {
    return redirectWithError(url.origin, returnTo, 'google_not_configured');
  }

  const identity = await resolveIdentity(request, env.DB);
  const state = randomTokenHex(24);
  const stateHash = await sha256Hex(state);
  const codeVerifier = randomBase64Url(32);
  const codeChallenge = await sha256Base64Url(codeVerifier);
  const now = Date.now();
  const expiresAt = now + OAUTH_STATE_MAX_AGE_SEC * 1000;

  await env.DB.prepare('DELETE FROM oauth_states WHERE expires_at < ?').bind(now).run();
  await env.DB.prepare(
    `INSERT INTO oauth_states (state_hash, code_verifier, guest_id, return_to, created_at, expires_at)
     VALUES (?, ?, ?, ?, ?, ?)`
  )
    .bind(stateHash, codeVerifier, identity.guestId, returnTo, now, expiresAt)
    .run();

  const redirectUri = `${url.origin}/api/auth/google/callback`;
  const authUrl = new URL('https://accounts.google.com/o/oauth2/v2/auth');
  authUrl.searchParams.set('client_id', env.GOOGLE_CLIENT_ID);
  authUrl.searchParams.set('redirect_uri', redirectUri);
  authUrl.searchParams.set('response_type', 'code');
  authUrl.searchParams.set('scope', 'openid email profile');
  authUrl.searchParams.set('state', state);
  authUrl.searchParams.set('code_challenge', codeChallenge);
  authUrl.searchParams.set('code_challenge_method', 'S256');
  authUrl.searchParams.set('prompt', 'select_account');

  const headers = new Headers();
  headers.set('Location', authUrl.toString());
  headers.set('Cache-Control', 'no-store');
  headers.append(
    'Set-Cookie',
    buildCookieHeader(OAUTH_STATE_COOKIE_NAME, state, request, {
      maxAgeSec: OAUTH_STATE_MAX_AGE_SEC,
      httpOnly: true,
    })
  );
  if (identity.setGuestCookie) {
    headers.append('Set-Cookie', identity.setGuestCookie);
  }

  return new Response(null, { status: 302, headers });
};
