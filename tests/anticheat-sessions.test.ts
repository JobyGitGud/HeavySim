import { readFileSync } from 'node:fs';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { computeRunDigest, CURRENT_MAP_VERSION, CURRENT_SIM_VERSION } from '../functions/_lib/anticheat';
import { sha256Hex } from '../functions/_lib/crypto';
import type { D1Database, PagesContext } from '../functions/_lib/types';
import { onRequest } from '../functions/_middleware';
import { onRequestPost as start } from '../functions/api/runs/start';
import { onRequestPost as submit } from '../functions/api/runs/submit';

const guestId = 'abcdef0123456789';
const stats = {
  wave: 1, kills: 1, score: 100, totalDamage: 150, shotsFired: 40, shotsHit: 15,
  bestStreak: 1, durationSec: 15, checkpoints: [],
};
let db: DatabaseSync;

function migrate(file: string) {
  db.exec(readFileSync(new URL(`../migrations/${file}.sql`, import.meta.url), 'utf8'));
}

beforeEach(() => {
  db = new DatabaseSync(':memory:');
  migrate('0001_leaderboard');
  migrate('0002_google_auth');
  migrate('0003_security_events');
});

afterEach(() => {
  vi.restoreAllMocks();
  db.close();
});

const d1: D1Database = {
  prepare(query) {
    const statement = db.prepare(query);
    let args: SQLInputValue[] = [];
    return {
      bind(...values: SQLInputValue[]) {
        args = values;
        return this;
      },
      async first<T>() {
        return (statement.get(...args) ?? null) as T | null;
      },
      async run() {
        const { changes } = statement.run(...args);
        return { success: true, results: [], meta: { changes: Number(changes) } };
      },
      async all() {
        throw new Error('Unexpected D1 all');
      },
    };
  },
  async batch() {
    throw new Error('Unexpected D1 batch');
  },
};

function post(route: 'start' | 'submit', payload: object = {}) {
  const body = JSON.stringify(payload);
  const handler = route === 'start' ? start : submit;
  const context: PagesContext = {
    request: new Request(`https://arena.test/api/runs/${route}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Content-Length': String(Buffer.byteLength(body)),
        Cookie: `hs_guest=${guestId}`,
      },
      body,
    }),
    env: { DB: d1 },
    params: {},
    waitUntil() { throw new Error('Unexpected background task'); },
    next: async () => handler(context),
  };
  return onRequest(context);
}

async function submission({ runToken, nonce }: { runToken: string; nonce: string }) {
  return { runToken, ...stats, digest: await computeRunDigest(nonce, stats) };
}

async function begin() {
  const now = vi.spyOn(Date, 'now').mockReturnValue(Date.UTC(2026, 11, 25));
  const response = await post('start');
  expect(response.status).toBe(200);
  const session = await response.json();
  expect(session.startedAt).toBe(Date.now());
  now.mockReturnValue(session.startedAt + stats.durationSec * 1000);
  return session;
}

test('0004 upgrades existing runs and allows an in-flight legacy session to finish', async () => {
  const legacy = { runToken: 'a'.repeat(48), nonce: 'legacy' };
  db.prepare(`INSERT INTO run_sessions (token_hash, nonce, guest_id, ip_hash, created_at)
              VALUES (?, ?, ?, 'old', ?)`)
    .run(await sha256Hex(legacy.runToken), legacy.nonce, guestId, Date.now() - stats.durationSec * 1000);
  db.exec(`INSERT INTO runs (id, guest_id, player_name, wave, kills, score, total_damage, shots_fired,
           shots_hit, accuracy_pct, best_streak, duration_sec, avg_dps, trust_status, ip_hash, created_at)
           VALUES ('old', 'old', 'Old', 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 'verified', 'old', 1)`);
  migrate('0004_anticheat_seeds');
  const legacyFields = { run_seed: null, sim_version: null, map_version: null };
  expect(db.prepare('SELECT * FROM run_sessions').get()).toMatchObject(legacyFields);
  expect(db.prepare('SELECT * FROM runs').get()).toMatchObject({
    ...legacyFields, id: 'old', trust_status: 'verified', anticheat_signals_json: null,
  });
  const digest = await sha256Hex('hs_v1#legacy#1#1#100#150#40#15#1#150#');
  const response = await post('submit', { ...stats, runToken: legacy.runToken, digest });
  expect(await response.json()).toMatchObject({ trustStatus: 'verified', flagReasons: [] });
  expect(db.prepare('SELECT * FROM runs WHERE guest_id = ?').get(guestId)).toMatchObject(legacyFields);
});

describe('run metadata through Pages and SQLite', () => {
  beforeEach(() => migrate('0004_anticheat_seeds'));

  test('persists the issued seed and versions with a full 200 Hz trace exactly once', async () => {
    const session = await begin();
    const { runSeed, simVersion, mapVersion, runToken, nonce } = session;
    expect(Number.isInteger(runSeed)).toBe(true);
    expect(runSeed).toBeGreaterThanOrEqual(0);
    expect(runSeed).toBeLessThanOrEqual(0xffffffff);
    expect(simVersion).toBe(CURRENT_SIM_VERSION);
    expect(mapVersion).toBe(CURRENT_MAP_VERSION);
    const issued = { run_seed: runSeed, sim_version: simVersion, map_version: mapVersion };
    expect(db.prepare('SELECT * FROM run_sessions').get()).toMatchObject({
      ...issued, token_hash: await sha256Hex(runToken), nonce, created_at: session.startedAt, used_at: null,
    });
    const payload = {
      ...(await submission(session)), runSeed, simVersion, mapVersion,
      inputSamples: Array.from({ length: stats.durationSec * 200 }, (_, i) => [
        i, 0, 0, i >= 200 && i < 574 ? 1 : 0,
      ]),
    };
    expect(Buffer.byteLength(JSON.stringify(payload))).toBeGreaterThan(32768);
    const attempts = await Promise.all([post('submit', payload), post('submit', payload)]);
    expect(attempts.map((r) => r.status).sort()).toEqual([200, 409]);
    const result = await attempts.find((r) => r.ok)!.json();
    expect(result).toMatchObject({ trustStatus: 'verified', rank: 1, flagReasons: [] });
    const runs = db.prepare('SELECT * FROM runs').all();
    expect(runs).toHaveLength(1);
    expect(runs[0]).toMatchObject({ ...issued, id: result.runId, trust_status: 'verified' });
    expect(JSON.parse(String(runs[0].anticheat_signals_json))).toMatchObject({
      riskScore: 0, signals: { seedMatched: 1, sampleCount: payload.inputSamples.length, tickRateHz: 200 },
    });
  });

  test('accepts the existing client payload without echoed metadata or telemetry', async () => {
    const session = await begin();
    const response = await post('submit', await submission(session));
    expect(await response.json()).toMatchObject({ trustStatus: 'verified', flagReasons: [] });
    const run = db.prepare('SELECT * FROM runs').get()!;
    expect(run).toMatchObject({
      run_seed: session.runSeed, sim_version: session.simVersion, map_version: session.mapVersion,
    });
    expect(JSON.parse(String(run.anticheat_signals_json))).toEqual({ riskScore: 0, signals: {} });
  });

  test('rejects a UTF-8 byte over the cap without consuming an otherwise valid submission', async () => {
    const payload = { ...(await submission(await begin())), padding: 'é' };
    payload.padding += ' '.repeat(512 * 1024 - Buffer.byteLength(JSON.stringify(payload)));
    expect((await post('submit', { ...payload, padding: payload.padding + 'x' })).status).toBe(413);
    expect(db.prepare('SELECT used_at FROM run_sessions').get()?.used_at).toBeNull();
    const response = await post('submit', payload);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ trustStatus: 'verified' });
  });

  test('keeps malformed telemetry off the leaderboard and stores only the verdict', async () => {
    const response = await post('submit', {
      ...(await submission(await begin())), inputSamples: [[0, 0, 0, 0], [1, { toString: false }, 0, 0]],
    });
    expect(await response.json()).toMatchObject({
      trustStatus: 'flagged', rank: null, flagReasons: ['kinematics_invalid'],
    });
    const run = db.prepare('SELECT trust_status, anticheat_signals_json FROM runs').get()!;
    expect(run.trust_status).toBe('flagged');
    expect(JSON.parse(String(run.anticheat_signals_json))).toEqual({ riskScore: 45, signals: {} });
  });

  test('records conflicting metadata and macro evidence without ranking or replacing issued values', async () => {
    const session = await begin();
    const response = await post('submit', {
      ...(await submission(session)),
      runSeed: (session.runSeed + 1) >>> 0, simVersion: 'other-sim', mapVersion: 'other-map',
      kinematicsSummary: { fireIntervalsMs: Array(10).fill(200) },
    });
    const result = await response.json();
    expect(result).toMatchObject({ trustStatus: 'flagged', rank: null, isPersonalBest: false });
    expect(result.flagReasons).toEqual(expect.arrayContaining([
      'run_seed_mismatch', 'sim_version_mismatch', 'map_version_mismatch', 'kinematics_macro_cadence',
    ]));
    const run = db.prepare('SELECT * FROM runs').get()!;
    expect(run).toMatchObject({
      run_seed: session.runSeed, sim_version: session.simVersion, map_version: session.mapVersion,
      trust_status: 'flagged',
    });
    expect(JSON.parse(String(run.flag_reasons))).toEqual(result.flagReasons);
    const evidence = JSON.parse(String(run.anticheat_signals_json));
    expect(evidence.riskScore).toBeGreaterThan(0);
    expect(evidence.signals).toMatchObject({ seedMatched: 0, fireBurstCount: 10 });
  });
});
