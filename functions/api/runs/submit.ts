import { evaluateRunAntiCheat } from '../../_lib/anticheat';
import {
  formatGuestDisplayName,
  hashClientIp,
  isRateLimited,
  jsonResponse,
  resolveIdentity,
} from '../../_lib/auth';
import { sha256Hex } from '../../_lib/crypto';
import { MAX_SUBMISSION_BODY_BYTES } from '../../_lib/security';
import type { PagesHandler, RunSubmissionPayload } from '../../_lib/types';

interface RunSessionRow {
  token_hash: string;
  nonce: string;
  run_seed: number | null;
  sim_version: string | null;
  map_version: string | null;
  account_id: string | null;
  guest_id: string;
  created_at: number;
  used_at: number | null;
}

async function readSubmissionBody(request: Request): Promise<RunSubmissionPayload | Response | null> {
  const reader = request.body?.getReader();
  if (!reader) return null;
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let size = 0;
  let raw = '';
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_SUBMISSION_BODY_BYTES) {
        await reader.cancel();
        return jsonResponse({ error: 'Request payload too large.' }, 413);
      }
      raw += decoder.decode(value, { stream: true });
    }
    const parsed: unknown = JSON.parse(raw + decoder.decode());
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    return parsed as RunSubmissionPayload;
  } catch {
    return null;
  } finally {
    reader.releaseLock();
  }
}

export const onRequestPost: PagesHandler = async ({ request, env }) => {
  const body = await readSubmissionBody(request);
  if (body instanceof Response) return body;
  if (!body || typeof body.runToken !== 'string' || body.runToken.length < 24) {
    return jsonResponse({ error: 'Invalid or missing run session token.' }, 400);
  }

  const identity = await resolveIdentity(request, env.DB);
  const ipHash = await hashClientIp(request, env);

  if (await isRateLimited(env.DB, 'runs', ipHash, 10 * 60 * 1000, 25)) {
    return jsonResponse({ error: 'Submission rate limit reached. Try again shortly.' }, 429);
  }

  const tokenHash = await sha256Hex(body.runToken);
  const session = await env.DB.prepare(
    `SELECT token_hash, nonce, run_seed, sim_version, map_version, account_id, guest_id, created_at, used_at
     FROM run_sessions
     WHERE token_hash = ?
     LIMIT 1`
  )
    .bind(tokenHash)
    .first<RunSessionRow>();

  if (!session || session.used_at !== null) {
    return jsonResponse({ error: 'Run token is expired or already submitted.' }, 409);
  }

  const now = Date.now();
  const claim = await env.DB.prepare(
    'UPDATE run_sessions SET used_at = ? WHERE token_hash = ? AND used_at IS NULL'
  )
    .bind(now, tokenHash)
    .run();

  if (Number(claim.meta?.changes ?? 0) !== 1) {
    return jsonResponse({ error: 'Run token already consumed.' }, 409);
  }

  const serverElapsedSec = Math.max(0, (now - Number(session.created_at)) / 1000);
  const verdict = await evaluateRunAntiCheat(body, {
    nonce: session.nonce,
    serverElapsedSec,
    runSeed: session.run_seed,
    simVersion: session.sim_version,
    mapVersion: session.map_version,
  });

  const effectiveGuestId = identity.guestId || session.guest_id;
  const playerName = identity.account
    ? identity.account.display_name
    : formatGuestDisplayName(body.playerName, effectiveGuestId);
  const isAccount = identity.account ? 1 : 0;

  let prevBestWave = 0;
  let prevBestScore = 0;
  if (verdict.trustStatus === 'verified') {
    const prevRow = identity.account
      ? await env.DB.prepare(
          `SELECT COALESCE(MAX(wave), 0) AS best_wave, COALESCE(MAX(score), 0) AS best_score
           FROM runs WHERE account_id = ? AND trust_status = 'verified'`
        )
          .bind(identity.account.id)
          .first<{ best_wave: number; best_score: number }>()
      : await env.DB.prepare(
          `SELECT COALESCE(MAX(wave), 0) AS best_wave, COALESCE(MAX(score), 0) AS best_score
           FROM runs WHERE guest_id = ? AND account_id IS NULL AND trust_status = 'verified'`
        )
          .bind(effectiveGuestId)
          .first<{ best_wave: number; best_score: number }>();
    prevBestWave = Number(prevRow?.best_wave ?? 0);
    prevBestScore = Number(prevRow?.best_score ?? 0);
  }

  const runId = crypto.randomUUID();
  const norm = verdict.normalized;

  const anticheatSignalsJson = JSON.stringify({
    riskScore: verdict.riskScore,
    signals: verdict.signals,
  });

  await env.DB.prepare(
    `INSERT INTO runs (
       id, account_id, guest_id, player_name, is_account,
       wave, kills, score, total_damage, shots_fired, shots_hit,
       accuracy_pct, best_streak, duration_sec, avg_dps,
       trust_status, flag_reasons, checkpoints_json,
       run_seed, sim_version, map_version, anticheat_signals_json,
       ip_hash, created_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  )
    .bind(
      runId,
      identity.account?.id ?? null,
      effectiveGuestId,
      playerName,
      isAccount,
      norm.wave,
      norm.kills,
      norm.score,
      norm.totalDamage,
      norm.shotsFired,
      norm.shotsHit,
      norm.accuracyPct,
      norm.bestStreak,
      norm.durationSec,
      norm.avgDps,
      verdict.trustStatus,
      JSON.stringify(verdict.flagReasons),
      JSON.stringify(norm.checkpoints),
      session.run_seed,
      session.sim_version,
      session.map_version,
      anticheatSignalsJson,
      ipHash,
      now
    )
    .run();

  let rank: number | null = null;
  let totalVerifiedPlayers = 0;
  let isPersonalBest = false;

  if (verdict.trustStatus === 'verified') {
    isPersonalBest =
      norm.wave > prevBestWave || (norm.wave === prevBestWave && norm.score > prevBestScore);

    const rankRow = await env.DB.prepare(
      `WITH best_per_player AS (
         SELECT
           COALESCE('acct:' || account_id, 'guest:' || guest_id) AS player_key,
           wave, score, kills, accuracy_pct, created_at,
           ROW_NUMBER() OVER (
             PARTITION BY COALESCE('acct:' || account_id, 'guest:' || guest_id)
             ORDER BY wave DESC, score DESC, kills DESC, accuracy_pct DESC, created_at ASC
           ) AS rn
         FROM runs
         WHERE trust_status = 'verified'
       ),
       leaders AS (
         SELECT player_key, wave, score, kills, accuracy_pct, created_at
         FROM best_per_player
         WHERE rn = 1
       )
       SELECT
         (SELECT COUNT(*) + 1 FROM leaders
          WHERE wave > ?
             OR (wave = ? AND score > ?)
             OR (wave = ? AND score = ? AND kills > ?)
             OR (wave = ? AND score = ? AND kills = ? AND accuracy_pct > ?)
         ) AS rank_pos,
         (SELECT COUNT(*) FROM leaders) AS total_players`
    )
      .bind(
        norm.wave,
        norm.wave,
        norm.score,
        norm.wave,
        norm.score,
        norm.kills,
        norm.wave,
        norm.score,
        norm.kills,
        norm.accuracyPct
      )
      .first<{ rank_pos: number; total_players: number }>();

    rank = Number(rankRow?.rank_pos ?? 1);
    totalVerifiedPlayers = Number(rankRow?.total_players ?? 1);
  }

  const headers = new Headers();
  if (identity.setGuestCookie) {
    headers.append('Set-Cookie', identity.setGuestCookie);
  }

  return jsonResponse(
    {
      runId,
      trustStatus: verdict.trustStatus,
      flagReasons: verdict.flagReasons,
      rank,
      totalVerifiedPlayers,
      isPersonalBest,
      playerName,
      isAccount: isAccount === 1,
      run: {
        id: runId,
        wave: norm.wave,
        kills: norm.kills,
        score: norm.score,
        totalDamage: norm.totalDamage,
        shotsFired: norm.shotsFired,
        shotsHit: norm.shotsHit,
        accuracyPct: norm.accuracyPct,
        bestStreak: norm.bestStreak,
        durationSec: norm.durationSec,
        avgDps: norm.avgDps,
        createdAt: now,
      },
    },
    200,
    headers
  );
};
