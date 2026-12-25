import * as fc from 'fast-check';
import { describe, expect, test } from 'vitest';
import { computeRunDigest, evaluateRunAntiCheat, waveEnemyCount } from '../functions/_lib/anticheat';
import { checkMutationSecurity } from '../functions/_lib/security';
import type { PagesContext, RunSubmissionPayload } from '../functions/_lib/types';
import { onRequestPost as submit } from '../functions/api/runs/submit';

const submissionUrl = 'https://arena.test/api/runs/submit';
const limit = 512 * 1024;

describe('run submission byte limits', () => {
  function checkSize(url: string, bytes: number, method = 'POST') {
    return checkMutationSecurity(new Request(url, { method, headers: { 'Content-Length': String(bytes) } }));
  }

  test('allows 512 KiB only for a run submission', () => {
    expect(checkSize(submissionUrl, limit)).toBeNull();
    expect(checkSize(submissionUrl, limit + 1)?.status).toBe(413);
    expect(checkSize(submissionUrl, 32769, 'PUT')?.status).toBe(413);
    for (const path of ['runs/start', 'runs/submit/extra', 'auth/login']) {
      const url = 'https://arena.test/api/' + path;
      expect(checkSize(url, 32768)).toBeNull();
      expect(checkSize(url, 32769)?.status).toBe(413);
    }
    expect(checkMutationSecurity(new Request(submissionUrl, {
      method: 'POST', headers: { 'Content-Length': String(limit), 'Sec-Fetch-Site': 'cross-site' },
    }))?.status).toBe(403);
  });

  test('enforces the byte ceiling during streaming without a length header', async () => {
    let cancelled = false;
    let chunks = 0;
    const body = new ReadableStream({
      pull(controller) {
        if (++chunks > 6) controller.close();
        else controller.enqueue(new TextEncoder().encode('é'.repeat(65537)));
      },
      cancel() { cancelled = true; },
    });
    const request = new Request(submissionUrl, { method: 'POST', body, duplex: 'half' } as RequestInit);
    const response = await submit({ request } as PagesContext);
    expect(response.status).toBe(413);
    expect(cancelled).toBe(true);
  });

  test.each(['', '[]', '{', 'false', 'null', '{"runToken":42}'])('rejects invalid JSON or session %j', async (body) => {
    const request = new Request(submissionUrl, { method: 'POST', body });
    expect((await submit({ request } as PagesContext)).status).toBe(400);
  });
});

const session = {
  nonce: 'fixture', serverElapsedSec: 32, runSeed: 0, simVersion: 'sim-2026-12-v1', mapVersion: 'arena-v1',
};
const stats: RunSubmissionPayload = {
  runToken: 'fixture', wave: 1, kills: 0, score: 0, totalDamage: 0, shotsFired: 0, shotsHit: 0,
  bestStreak: 0, durationSec: 30, checkpoints: [],
};

async function signedRun(patch: Partial<RunSubmissionPayload> = {}) {
  const run = { ...stats, ...patch };
  return { ...run, digest: await computeRunDigest(session.nonce, run) };
}

describe('run verification', () => {
  test('verifies legacy runs and both ends of the uint32 seed range', async () => {
    const legacy = await signedRun();
    expect(await evaluateRunAntiCheat(legacy, session)).toMatchObject({
      trustStatus: 'verified', riskScore: 0, signals: {}, flagReasons: [],
    });
    for (const runSeed of [0, 0xffffffff]) {
      const payload = { ...legacy, runSeed, simVersion: session.simVersion, mapVersion: session.mapVersion };
      expect(await evaluateRunAntiCheat(payload, { ...session, runSeed })).toMatchObject({
        trustStatus: 'verified', riskScore: 0, signals: { seedMatched: 1 },
      });
    }
  });

  test.each([
    ['runSeed', 'run_seed_mismatch', [null, '0', -1, 0.5, 1, 2 ** 32, Infinity]],
    ['simVersion', 'sim_version_mismatch', [null, 1, '', ' ', 'other', 's'.repeat(65)]],
    ['mapVersion', 'map_version_mismatch', [null, 1, '', ' ', 'other', 'm'.repeat(65)]],
  ] as const)('flags invalid or conflicting %s', async (field, reason, values) => {
    const run = await signedRun();
    for (const value of values) {
      const verdict = await evaluateRunAntiCheat({ ...run, [field]: value }, session);
      expect(verdict.flagReasons).toEqual([reason]);
      expect(verdict.trustStatus).toBe('flagged');
    }
  });

  test('does not verify malformed counters that normalize to a signed zero', async () => {
    const run = await signedRun();
    const field = fc.constantFrom('kills', 'score', 'totalDamage', 'shotsFired', 'shotsHit', 'bestStreak');
    const invalid = fc.constantFrom(-1, false, '0', null, [], {}, { toString: 0 }, NaN, Infinity);
    await fc.assert(fc.asyncProperty(field, invalid, async (key, value) => {
      const verdict = await evaluateRunAntiCheat({ ...run, [key]: value }, session);
      expect(verdict.trustStatus).toBe('flagged');
      expect(verdict.normalized).toMatchObject({ [key]: 0 });
    }), { numRuns: 128, seed: 34100 });
  });

  test('rejects dropped checkpoints and impossible shot deltas with a matching digest', async () => {
    const empty = await signedRun();
    for (const malformed of [null, {}, [null], ['bad']]) {
      const payload = { ...empty, checkpoints: malformed } as unknown as RunSubmissionPayload;
      expect((await evaluateRunAntiCheat(payload, session)).trustStatus).toBe('flagged');
    }
    const cp = { wave: 1, elapsedSec: 15, kills: 6, damage: 600, shotsFired: 90, shotsHit: 60 };
    for (const [shotsFired, shotsHit] of [[89, 60], [90, 59], [95, 66]]) {
      const run = await signedRun({
        wave: 2, kills: 6, score: 600, totalDamage: 600, shotsFired, shotsHit, checkpoints: [cp],
      });
      const verdict = await evaluateRunAntiCheat(run, session);
      expect(verdict.flagReasons).toContain('checkpoint_exceeds_final_stats');
    }
  });

  test('preserves all checkpoints on a legitimate run past wave 200', async () => {
    let kills = 0;
    const checkpoints = Array.from({ length: 201 }, (_, index) => {
      const wave = index + 1;
      kills += waveEnemyCount(wave);
      return { wave, kills, damage: kills * 100, elapsedSec: wave * 90, shotsFired: kills * 12, shotsHit: kills * 10 };
    });
    const durationSec = 202 * 90;
    const run = await signedRun({
      wave: 202, kills, score: kills * 100, totalDamage: kills * 100,
      shotsFired: kills * 12, shotsHit: kills * 10, durationSec, checkpoints,
    });
    const verdict = await evaluateRunAntiCheat(run, { ...session, serverElapsedSec: durationSec });
    expect(verdict.flagReasons).toEqual([]);
    expect(verdict.normalized.checkpoints).toEqual(checkpoints);
  });
});
