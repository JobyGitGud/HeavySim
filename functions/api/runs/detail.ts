import { jsonResponse } from '../../_lib/auth';
import type { PagesHandler, WaveCheckpoint } from '../../_lib/types';

interface RunDetailRow {
  id: string;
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
  checkpoints_json: string;
  created_at: number;
}

export const onRequestGet: PagesHandler = async ({ request, env }) => {
  const url = new URL(request.url);
  const runId = url.searchParams.get('id')?.trim();
  if (!runId || runId.length > 64) {
    return jsonResponse({ error: 'Missing run id.' }, 400);
  }

  const row = await env.DB.prepare(
    `SELECT r.id, r.player_name, a.username, r.is_account,
            r.wave, r.kills, r.score, r.total_damage, r.shots_fired, r.shots_hit,
            r.accuracy_pct, r.best_streak, r.duration_sec, r.avg_dps,
            r.checkpoints_json, r.created_at
     FROM runs r
     LEFT JOIN accounts a ON a.id = r.account_id
     WHERE r.id = ? AND r.trust_status = 'verified'
     LIMIT 1`
  )
    .bind(runId)
    .first<RunDetailRow>();

  if (!row) {
    return jsonResponse({ error: 'Run not found.' }, 404);
  }

  let checkpoints: WaveCheckpoint[] = [];
  try {
    const parsed = JSON.parse(row.checkpoints_json) as unknown;
    if (Array.isArray(parsed)) {
      checkpoints = parsed as WaveCheckpoint[];
    }
  } catch {
    checkpoints = [];
  }

  return jsonResponse({
    run: {
      id: row.id,
      playerName: row.player_name,
      username: row.username ?? null,
      isAccount: row.is_account === 1,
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
      checkpoints,
      createdAt: Number(row.created_at),
    },
  });
};
