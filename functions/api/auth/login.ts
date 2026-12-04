import {
  claimGuestRunsForAccount,
  createSessionCookie,
  getCareerStats,
  hashClientIp,
  jsonResponse,
  normalizeUsername,
  readJsonBody,
  resolveIdentity,
} from '../../_lib/auth';
import { verifyPassword } from '../../_lib/crypto';
import {
  DUMMY_PASSWORD_HASH,
  checkSlidingWindowLimit,
  recordSecurityEvent,
} from '../../_lib/security';
import { verifyTurnstileToken } from '../../_lib/turnstile';
import type { PagesHandler } from '../../_lib/types';

interface LoginBody {
  username?: string;
  password?: string;
  claimGuestRuns?: boolean;
  turnstileToken?: string;
}

interface AccountPasswordRow {
  id: string;
  username: string;
  display_name: string;
  password_hash: string;
  created_at: number;
}

export const onRequestPost: PagesHandler = async ({ request, env }) => {
  const ipHash = await hashClientIp(request, env);
  if (await checkSlidingWindowLimit(env.DB, 'auth_login_ip', ipHash, 15 * 60 * 1000, 15)) {
    return jsonResponse({ error: 'Too many sign-in attempts. Wait 15 minutes and try again.' }, 429);
  }

  const body = await readJsonBody<LoginBody>(request);
  const turnstile = await verifyTurnstileToken(body?.turnstileToken, request, env);
  if (!turnstile.ok) {
    return jsonResponse({ error: turnstile.error || 'Verification failed.' }, 403);
  }

  const username = normalizeUsername(body?.username);
  const password = typeof body?.password === 'string' ? body.password : '';
  if (!username || !password) {
    return jsonResponse({ error: 'Enter both username and password.' }, 400);
  }

  if (await checkSlidingWindowLimit(env.DB, 'auth_login_user', username, 15 * 60 * 1000, 8)) {
    return jsonResponse(
      { error: 'Too many failed attempts for this account. Try again in 15 minutes.' },
      429
    );
  }

  await recordSecurityEvent(env.DB, 'auth_login_ip', ipHash);

  const account = await env.DB.prepare(
    `SELECT id, username, display_name, password_hash, created_at
     FROM accounts
     WHERE username = ?
     LIMIT 1`
  )
    .bind(username)
    .first<AccountPasswordRow>();

  const candidateHash = account?.password_hash || DUMMY_PASSWORD_HASH;
  const passwordOk = await verifyPassword(password, candidateHash);
  if (!account || !passwordOk) {
    await recordSecurityEvent(env.DB, 'auth_login_user', username);
    return jsonResponse({ error: 'Invalid username or password.' }, 401);
  }

  const identity = await resolveIdentity(request, env.DB);
  await env.DB.prepare('UPDATE accounts SET last_seen_at = ? WHERE id = ?')
    .bind(Date.now(), account.id)
    .run();

  let claimedRuns = 0;
  if (body?.claimGuestRuns !== false) {
    claimedRuns = await claimGuestRunsForAccount(env.DB, identity.guestId, {
      id: account.id,
      displayName: account.display_name,
    });
  }

  const sessionCookie = await createSessionCookie(env.DB, account.id, request);
  const career = await getCareerStats(env.DB, { accountId: account.id });

  const headers = new Headers();
  headers.append('Set-Cookie', sessionCookie);
  if (identity.setGuestCookie) {
    headers.append('Set-Cookie', identity.setGuestCookie);
  }

  return jsonResponse(
    {
      authenticated: true,
      claimedRuns,
      account: {
        id: account.id,
        username: account.username,
        displayName: account.display_name,
        createdAt: Number(account.created_at),
      },
      career,
    },
    200,
    headers
  );
};
