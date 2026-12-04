import {
  claimGuestRunsForAccount,
  createSessionCookie,
  getCareerStats,
  jsonResponse,
  normalizeUsername,
  readJsonBody,
  resolveIdentity,
} from '../../_lib/auth';
import { verifyPassword } from '../../_lib/crypto';
import type { PagesHandler } from '../../_lib/types';

interface LoginBody {
  username?: string;
  password?: string;
  claimGuestRuns?: boolean;
}

interface AccountPasswordRow {
  id: string;
  username: string;
  display_name: string;
  password_hash: string;
  created_at: number;
}

export const onRequestPost: PagesHandler = async ({ request, env }) => {
  const body = await readJsonBody<LoginBody>(request);
  const username = normalizeUsername(body?.username);
  const password = typeof body?.password === 'string' ? body.password : '';
  if (!username || !password) {
    return jsonResponse({ error: 'Enter both username and password.' }, 400);
  }

  const account = await env.DB.prepare(
    `SELECT id, username, display_name, password_hash, created_at
     FROM accounts
     WHERE username = ?
     LIMIT 1`
  )
    .bind(username)
    .first<AccountPasswordRow>();

  if (!account || !(await verifyPassword(password, account.password_hash))) {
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
