import {
  claimGuestRunsForAccount,
  createSessionCookie,
  getCareerStats,
  hashClientIp,
  jsonResponse,
  normalizeUsername,
  readJsonBody,
  resolveIdentity,
  sanitizeDisplayName,
  stripGuestTag,
} from '../../_lib/auth';
import { hashPassword } from '../../_lib/crypto';
import { checkSlidingWindowLimit, recordSecurityEvent } from '../../_lib/security';
import { verifyTurnstileToken } from '../../_lib/turnstile';
import type { PagesHandler } from '../../_lib/types';

interface RegisterBody {
  username?: string;
  password?: string;
  displayName?: string;
  turnstileToken?: string;
}

export const onRequestPost: PagesHandler = async ({ request, env }) => {
  const ipHash = await hashClientIp(request, env);
  if (await checkSlidingWindowLimit(env.DB, 'auth_register', ipHash, 60 * 60 * 1000, 6)) {
    return jsonResponse({ error: 'Too many account sign-ups. Please try again later.' }, 429);
  }

  const body = await readJsonBody<RegisterBody>(request);
  const turnstile = await verifyTurnstileToken(body?.turnstileToken, request, env);
  if (!turnstile.ok) {
    return jsonResponse({ error: turnstile.error || 'Verification failed.' }, 403);
  }
  const username = normalizeUsername(body?.username);
  if (!username) {
    return jsonResponse(
      { error: 'Username must be 3–20 characters using letters, numbers, _, ., or -.' },
      400
    );
  }

  const password = typeof body?.password === 'string' ? body.password : '';
  if (password.length < 6 || password.length > 128) {
    return jsonResponse({ error: 'Password must be between 6 and 128 characters.' }, 400);
  }

  const rawDisplay = typeof body?.displayName === 'string' ? stripGuestTag(body.displayName) : '';
  const displayName =
    (rawDisplay && rawDisplay.toLowerCase() !== 'heavy' ? sanitizeDisplayName(rawDisplay) : null) ||
    body?.username?.trim().slice(0, 20) ||
    username;

  const existing = await env.DB.prepare('SELECT id FROM accounts WHERE username = ? LIMIT 1')
    .bind(username)
    .first<{ id: string }>();
  if (existing) {
    return jsonResponse({ error: 'That username is already taken.' }, 409);
  }

  const identity = await resolveIdentity(request, env.DB);
  const accountId = crypto.randomUUID();
  const passwordHash = await hashPassword(password);
  const now = Date.now();

  await env.DB.prepare(
    `INSERT INTO accounts (id, username, display_name, password_hash, created_at, last_seen_at)
     VALUES (?, ?, ?, ?, ?, ?)`
  )
    .bind(accountId, username, displayName, passwordHash, now, now)
    .run();
  await recordSecurityEvent(env.DB, 'auth_register', ipHash);

  const claimedRuns = await claimGuestRunsForAccount(env.DB, identity.guestId, {
    id: accountId,
    displayName,
  });

  const sessionCookie = await createSessionCookie(env.DB, accountId, request);
  const career = await getCareerStats(env.DB, { accountId });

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
        id: accountId,
        username,
        displayName,
        createdAt: now,
      },
      career,
    },
    201,
    headers
  );
};
