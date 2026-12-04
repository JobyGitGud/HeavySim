import {
  formatGuestDisplayName,
  getCareerStats,
  jsonResponse,
  resolveIdentity,
} from '../../_lib/auth';
import { isTurnstileEnabled } from '../../_lib/turnstile';
import type { PagesHandler } from '../../_lib/types';

interface RecentRunRow {
  id: string;
  wave: number;
  kills: number;
  score: number;
  total_damage: number;
  accuracy_pct: number;
  best_streak: number;
  duration_sec: number;
  created_at: number;
}

export const onRequestGet: PagesHandler = async ({ request, env }) => {
  const identity = await resolveIdentity(request, env.DB);
  const googleEnabled = Boolean(env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET);
  const turnstileSiteKey = isTurnstileEnabled(env) ? env.TURNSTILE_SITE_KEY || null : null;

  const headers = new Headers();
  if (identity.setGuestCookie) {
    headers.append('Set-Cookie', identity.setGuestCookie);
  }

  if (identity.account) {
    const [career, recentRes] = await Promise.all([
      getCareerStats(env.DB, { accountId: identity.account.id }),
      env.DB.prepare(
        `SELECT id, wave, kills, score, total_damage, accuracy_pct, best_streak, duration_sec, created_at
         FROM runs
         WHERE account_id = ? AND trust_status = 'verified'
         ORDER BY created_at DESC
         LIMIT 8`
      )
        .bind(identity.account.id)
        .all<RecentRunRow>(),
    ]);

    return jsonResponse(
      {
        authenticated: true,
        googleEnabled,
        turnstileSiteKey,
        account: {
          id: identity.account.id,
          username: identity.account.username,
          displayName: identity.account.display_name,
          hasGoogle: Boolean(identity.account.google_sub),
          createdAt: Number(identity.account.created_at),
        },
        career,
        recentRuns: (recentRes.results || []).map((r) => ({
          id: r.id,
          wave: Number(r.wave),
          kills: Number(r.kills),
          score: Number(r.score),
          totalDamage: Number(r.total_damage),
          accuracyPct: Number(r.accuracy_pct),
          bestStreak: Number(r.best_streak),
          durationSec: Number(r.duration_sec),
          createdAt: Number(r.created_at),
        })),
      },
      200,
      headers
    );
  }

  const [career, lastRunRow] = await Promise.all([
    getCareerStats(env.DB, { guestId: identity.guestId }),
    env.DB.prepare(
      `SELECT player_name
       FROM runs
       WHERE guest_id = ? AND account_id IS NULL
       ORDER BY created_at DESC
       LIMIT 1`
    )
      .bind(identity.guestId)
      .first<{ player_name: string }>(),
  ]);

  return jsonResponse(
    {
      authenticated: false,
      googleEnabled,
      turnstileSiteKey,
      guest: {
        guestId: identity.guestId,
        displayName: formatGuestDisplayName(lastRunRow?.player_name, identity.guestId),
      },
      career,
      recentRuns: [],
    },
    200,
    headers
  );
};
