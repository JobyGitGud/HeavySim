import {
  CURRENT_MAP_VERSION,
  CURRENT_SIM_VERSION,
  generateRunSeed,
} from '../../_lib/anticheat';
import { hashClientIp, isRateLimited, jsonResponse, resolveIdentity } from '../../_lib/auth';
import { randomTokenHex, sha256Hex } from '../../_lib/crypto';
import type { PagesHandler } from '../../_lib/types';

export const onRequestPost: PagesHandler = async ({ request, env }) => {
  const identity = await resolveIdentity(request, env.DB);
  const ipHash = await hashClientIp(request, env);

  if (await isRateLimited(env.DB, 'run_sessions', ipHash, 10 * 60 * 1000, 40)) {
    return jsonResponse({ error: 'Too many run starts. Wait a moment and try again.' }, 429);
  }

  const runToken = randomTokenHex(24);
  const nonce = randomTokenHex(16);
  const runSeed = generateRunSeed();
  const simVersion = CURRENT_SIM_VERSION;
  const mapVersion = CURRENT_MAP_VERSION;
  const tokenHash = await sha256Hex(runToken);
  const now = Date.now();

  await env.DB.prepare(
    `INSERT INTO run_sessions (
       token_hash, nonce, run_seed, sim_version, map_version,
       account_id, guest_id, ip_hash, created_at, used_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)`
  )
    .bind(
      tokenHash,
      nonce,
      runSeed,
      simVersion,
      mapVersion,
      identity.account?.id ?? null,
      identity.guestId,
      ipHash,
      now
    )
    .run();

  const headers = new Headers();
  if (identity.setGuestCookie) {
    headers.append('Set-Cookie', identity.setGuestCookie);
  }

  return jsonResponse(
    {
      runToken,
      nonce,
      runSeed,
      simVersion,
      mapVersion,
      startedAt: now,
    },
    200,
    headers
  );
};
