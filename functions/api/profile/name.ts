import {
  jsonResponse,
  readJsonBody,
  resolveIdentity,
  sanitizeDisplayName,
} from '../../_lib/auth';
import type { PagesHandler } from '../../_lib/types';

interface RenameBody {
  displayName?: string;
}

export const onRequestPost: PagesHandler = async ({ request, env }) => {
  const body = await readJsonBody<RenameBody>(request);
  const displayName = sanitizeDisplayName(body?.displayName);
  if (!displayName) {
    return jsonResponse(
      { error: 'Display name must be 2–20 characters without control characters or < >.' },
      400
    );
  }

  const identity = await resolveIdentity(request, env.DB);
  let updatedRuns = 0;

  if (identity.account) {
    await env.DB.prepare('UPDATE accounts SET display_name = ?, last_seen_at = ? WHERE id = ?')
      .bind(displayName, Date.now(), identity.account.id)
      .run();
    const res = await env.DB.prepare('UPDATE runs SET player_name = ? WHERE account_id = ?')
      .bind(displayName, identity.account.id)
      .run();
    updatedRuns = Number(res.meta?.changes ?? 0);
  } else {
    const res = await env.DB.prepare(
      'UPDATE runs SET player_name = ? WHERE guest_id = ? AND account_id IS NULL'
    )
      .bind(displayName, identity.guestId)
      .run();
    updatedRuns = Number(res.meta?.changes ?? 0);
  }

  const headers = new Headers();
  if (identity.setGuestCookie) {
    headers.append('Set-Cookie', identity.setGuestCookie);
  }

  return jsonResponse(
    {
      displayName,
      isAccount: Boolean(identity.account),
      updatedRuns,
    },
    200,
    headers
  );
};
