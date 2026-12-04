import { jsonResponse, resolveIdentity } from '../_lib/auth';
import type { PagesHandler, PublicRunEntry } from '../_lib/types';

interface LeaderboardRow {
  id: string;
  account_id: string | null;
  guest_id: string;
  player_name: string;
  username: string | null;
  is_account: number;
  wave: number;
  kills: number;
  score: number;
  total_damage: number;
  shots_fired: number;
  shots_hit: number;
  accuracy_pct: number;
  best_streak: number;
  duration_sec: number;
  avg_dps: number;
  created_at: number;
}

function getOrderClause(sort: string, prefix = ''): string {
  if (sort === 'score') {
    return `${prefix}score DESC, ${prefix}wave DESC, ${prefix}kills DESC, ${prefix}accuracy_pct DESC, ${prefix}created_at ASC`;
  }
  if (sort === 'kills') {
    return `${prefix}kills DESC, ${prefix}wave DESC, ${prefix}score DESC, ${prefix}accuracy_pct DESC, ${prefix}created_at ASC`;
  }
  return `${prefix}wave DESC, ${prefix}score DESC, ${prefix}kills DESC, ${prefix}accuracy_pct DESC, ${prefix}created_at ASC`;
}

export const onRequestGet: PagesHandler = async ({ request, env }) => {
  const url = new URL(request.url);
  const sort = url.searchParams.get('sort') || 'wave';
  const scope = url.searchParams.get('scope') === 'all' ? 'all' : 'best';
  const rawLimit = Number(url.searchParams.get('limit') || '25');
  const limit = Number.isFinite(rawLimit) ? Math.max(5, Math.min(50, Math.round(rawLimit))) : 25;

  const identity = await resolveIdentity(request, env.DB);
  const innerOrderBy = getOrderClause(sort, 'r.');
  const outerOrderBy = getOrderClause(sort, '');

  const query =
    scope === 'all'
      ? `SELECT r.id, r.account_id, r.guest_id, r.player_name, a.username, r.is_account,
                r.wave, r.kills, r.score, r.total_damage, r.shots_fired, r.shots_hit,
                r.accuracy_pct, r.best_streak, r.duration_sec, r.avg_dps, r.created_at
         FROM runs r
         LEFT JOIN accounts a ON a.id = r.account_id
         WHERE r.trust_status = 'verified'
         ORDER BY ${innerOrderBy}
         LIMIT ?`
      : `WITH ranked AS (
           SELECT r.id, r.account_id, r.guest_id, r.player_name, a.username, r.is_account,
                  r.wave, r.kills, r.score, r.total_damage, r.shots_fired, r.shots_hit,
                  r.accuracy_pct, r.best_streak, r.duration_sec, r.avg_dps, r.created_at,
                  ROW_NUMBER() OVER (
                    PARTITION BY COALESCE('acct:' || r.account_id, 'guest:' || r.guest_id)
                    ORDER BY ${innerOrderBy}
                  ) AS player_row
           FROM runs r
           LEFT JOIN accounts a ON a.id = r.account_id
           WHERE r.trust_status = 'verified'
         )
         SELECT id, account_id, guest_id, player_name, username, is_account,
                wave, kills, score, total_damage, shots_fired, shots_hit,
                accuracy_pct, best_streak, duration_sec, avg_dps, created_at
         FROM ranked
         WHERE player_row = 1
         ORDER BY ${outerOrderBy}
         LIMIT ?`;

  const [entriesRes, totalsRow] = await Promise.all([
    env.DB.prepare(query).bind(limit).all<LeaderboardRow>(),
    env.DB.prepare(
      `SELECT
         COUNT(*) AS total_runs,
         COUNT(DISTINCT COALESCE('acct:' || account_id, 'guest:' || guest_id)) AS total_players,
         COALESCE(MAX(wave), 0) AS highest_wave,
         COALESCE(SUM(kills), 0) AS total_kills
       FROM runs
       WHERE trust_status = 'verified'`
    ).first<{
      total_runs: number;
      total_players: number;
      highest_wave: number;
      total_kills: number;
    }>(),
  ]);

  const entries: PublicRunEntry[] = (entriesRes.results || []).map((row, index) => {
    const isSelf = identity.account
      ? row.account_id === identity.account.id
      : row.account_id === null && row.guest_id === identity.guestId;
    return {
      id: row.id,
      rank: index + 1,
      playerName: row.player_name,
      username: row.username ?? null,
      isAccount: row.is_account === 1,
      isSelf,
      wave: Number(row.wave),
      kills: Number(row.kills),
      score: Number(row.score),
      totalDamage: Number(row.total_damage),
      shotsFired: Number(row.shots_fired),
      shotsHit: Number(row.shots_hit),
      accuracyPct: Number(row.accuracy_pct),
      bestStreak: Number(row.best_streak),
      durationSec: Number(row.duration_sec),
      avgDps: Number(row.avg_dps),
      createdAt: Number(row.created_at),
    };
  });

  const headers = new Headers();
  if (identity.setGuestCookie) {
    headers.append('Set-Cookie', identity.setGuestCookie);
  }

  return jsonResponse(
    {
      sort,
      scope,
      entries,
      totals: {
        totalRuns: Number(totalsRow?.total_runs ?? 0),
        totalPlayers: Number(totalsRow?.total_players ?? 0),
        highestWave: Number(totalsRow?.highest_wave ?? 0),
        totalKills: Number(totalsRow?.total_kills ?? 0),
      },
    },
    200,
    headers
  );
};
