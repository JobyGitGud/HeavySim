import {
  guestTagForId,
  hashClientIp,
  jsonResponse,
  readJsonBody,
  resolveIdentity,
  sanitizeDisplayName,
  sanitizeGuestBaseName,
} from '../../_lib/auth';
import { checkSlidingWindowLimit, recordSecurityEvent } from '../../_lib/security';
import type { PagesHandler } from '../../_lib/types';

interface RenameBody {
  displayName?: string;
}

export const onRequestPost: PagesHandler = async ({ request, env }) => {
  const ipHash = await hashClientIp(request, env);
  if (await checkSlidingWindowLimit(env.DB, 'profile_rename', ipHash, 10 * 60 * 1000, 20)) {
    return jsonResponse({ error: 'Too many name changes. Wait a moment and try again.' }, 429);
  }
  await recordSecurityEvent(env.DB, 'profile_rename', ipHash);
  const body = await readJsonBody<RenameBody>(request);
  const identity = await resolveIdentity(request, env.DB);
  let updatedRuns = 0;
  let finalDisplayName = '';

  if (identity.account) {
    const clean = sanitizeDisplayName(body?.displayName);
    if (!clean) {
      return jsonResponse(
        { error: 'Display name must be 2–20 characters without control characters or < >.' },
        400
      );
    }
    finalDisplayName = clean;
    await env.DB.prepare('UPDATE accounts SET display_name = ?, last_seen_at = ? WHERE id = ?')
      .bind(finalDisplayName, Date.now(), identity.account.id)
      .run();
    const res = await env.DB.prepare('UPDATE runs SET player_name = ? WHERE account_id = ?')
      .bind(finalDisplayName, identity.account.id)
      .run();
    updatedRuns = Number(res.meta?.changes ?? 0);
  } else {
    const base = sanitizeGuestBaseName(body?.displayName);
    if (!base) {
      return jsonResponse(
        { error: 'Guest display name must be 2–15 characters without control characters or < >.' },
        400
      );
    }
    finalDisplayName = `${base}#${guestTagForId(identity.guestId)}`;
    const res = await env.DB.prepare(
      'UPDATE runs SET player_name = ? WHERE guest_id = ? AND account_id IS NULL'
    )
      .bind(finalDisplayName, identity.guestId)
      .run();
    updatedRuns = Number(res.meta?.changes ?? 0);
  }

  const headers = new Headers();
  if (identity.setGuestCookie) {
    headers.append('Set-Cookie', identity.setGuestCookie);
  }

  return jsonResponse(
    {
      displayName: finalDisplayName,
      isAccount: Boolean(identity.account),
      updatedRuns,
    },
    200,
    headers
  );
};
