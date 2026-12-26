import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  computeClientRunDigest,
  fetchLeaderboard,
  fetchMe,
  fetchRunDetail,
  getCachedMe,
  getGoogleSignInUrl,
  loadSavedCallsign,
  onAuthChanged,
  onLeaderboardUpdated,
  saveLocalCallsign,
  startRunSession,
  submitCompletedRun,
  type MeResponse,
  type RunInputSample,
  type RunKinematicsSummary,
  type RunSessionInfo,
  type RunSubmissionInput,
  type RunSubmissionResult,
  type WaveCheckpoint,
} from '../src/services/leaderboardApi';

interface FakeStorage {
  getItem: (key: string) => string | null;
  setItem: (key: string, value: string) => void;
  removeItem: (key: string) => void;
  clear: () => void;
}

function createFakeStorage(options: { throwOnGet?: boolean; throwOnSet?: boolean } = {}): FakeStorage {
  const store = new Map<string, string>();
  return {
    getItem(key: string): string | null {
      if (options.throwOnGet) throw new Error('storage blocked');
      return store.has(key) ? (store.get(key) ?? null) : null;
    },
    setItem(key: string, value: string): void {
      if (options.throwOnSet) throw new Error('storage quota');
      store.set(key, value);
    },
    removeItem(key: string): void {
      store.delete(key);
    },
    clear(): void {
      store.clear();
    },
  };
}

function createFakeDocument(): { cookie: string; writtenCookies: string[] } {
  const entries = new Map<string, string>();
  const writtenCookies: string[] = [];
  return {
    writtenCookies,
    get cookie(): string {
      return Array.from(entries.entries())
        .map(([k, v]) => `${k}=${v}`)
        .join('; ');
    },
    set cookie(raw: string) {
      writtenCookies.push(raw);
      const firstSegment = raw.split(';')[0]?.trim() ?? '';
      const eqIdx = firstSegment.indexOf('=');
      if (eqIdx > 0) {
        entries.set(firstSegment.slice(0, eqIdx), firstSegment.slice(eqIdx + 1));
      }
    },
  };
}

function installBrowserGlobals(options: {
  hostname?: string;
  protocol?: string;
  storage?: FakeStorage;
} = {}): {
  storage: FakeStorage;
  doc: { cookie: string; writtenCookies: string[] };
} {
  const storage = options.storage ?? createFakeStorage();
  const doc = createFakeDocument();
  const fakeWindow = {
    localStorage: storage,
    location: {
      hostname: options.hostname ?? 'localhost',
      protocol: options.protocol ?? 'http:',
    },
  };
  vi.stubGlobal('window', fakeWindow);
  vi.stubGlobal('localStorage', storage);
  vi.stubGlobal('document', doc);
  return { storage, doc };
}

function makeJsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function makeBaseStats(overrides: Partial<RunSubmissionInput> = {}): RunSubmissionInput {
  const checkpoints: WaveCheckpoint[] = [
    {
      wave: 1,
      elapsedSec: 18.4,
      kills: 6,
      damage: 1450.4,
      shotsFired: 120,
      shotsHit: 78,
    },
    {
      wave: 2,
      elapsedSec: 41.2,
      kills: 14,
      damage: 3320.6,
      shotsFired: 260,
      shotsHit: 162,
    },
  ];
  return {
    wave: 3,
    kills: 19,
    score: 2450,
    totalDamage: 4812.4,
    shotsFired: 340,
    shotsHit: 215,
    bestStreak: 9,
    durationSec: 63.7,
    checkpoints,
    ...overrides,
  };
}

function makeSubmissionResult(overrides: Partial<RunSubmissionResult> = {}): RunSubmissionResult {
  return {
    runId: 'run-123',
    trustStatus: 'verified',
    flagReasons: [],
    rank: 4,
    totalVerifiedPlayers: 42,
    isPersonalBest: true,
    playerName: 'HeavyAce',
    isAccount: false,
    ...overrides,
  };
}

function makeMeResponse(overrides: Partial<MeResponse> = {}): MeResponse {
  return {
    authenticated: false,
    guest: {
      guestId: 'guest-1',
      displayName: 'GuestHeavy',
    },
    career: {
      gamesPlayed: 1,
      bestWave: 3,
      bestScore: 2450,
      totalKills: 19,
      totalDamage: 4812,
      avgAccuracyPct: 63.2,
      bestStreak: 9,
    },
    recentRuns: [],
    ...overrides,
  };
}

async function sha256HexReference(canonical: string): Promise<string> {
  const bytes = new Uint8Array(
    await crypto.subtle.digest('SHA-256', new TextEncoder().encode(canonical))
  );
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

function parseSubmitBody(
  fetchMock: ReturnType<typeof vi.fn<(url: string, init?: RequestInit) => Promise<Response>>>
): Record<string, unknown> {
  const submitCall = fetchMock.mock.calls.filter(([url]) => url === '/api/runs/submit').at(-1);
  expect(submitCall).toBeDefined();
  return JSON.parse(String(submitCall?.[1]?.body)) as Record<string, unknown>;
}

beforeEach(() => {
  installBrowserGlobals();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('computeClientRunDigest', () => {
  it('matches the exact hs_v1 SHA-256 canonical digest deterministically', async () => {
    const stats = makeBaseStats();
    const expectedCanonical =
      'hs_v1#nonce-alpha#3#19#2450#4812#340#215#9#637#' +
      '1:184:6:1450:120:78|2:412:14:3321:260:162';
    const expectedHex = await sha256HexReference(expectedCanonical);

    const first = await computeClientRunDigest('nonce-alpha', stats);
    const second = await computeClientRunDigest('nonce-alpha', stats);

    expect(first).toBe(expectedHex);
    expect(second).toBe(first);
    expect(first).toMatch(/^[0-9a-f]{64}$/);
  });

  it('rounds checkpoint elapsedSec*10, checkpoint damage, and top-level stats consistently', async () => {
    const base = makeBaseStats({
      wave: 3.4,
      kills: 19.2,
      score: 2450.3,
      totalDamage: 4812.4,
      shotsFired: 340.1,
      shotsHit: 215.4,
      bestStreak: 9.2,
      durationSec: 63.74,
      checkpoints: [
        {
          wave: 1,
          elapsedSec: 18.44,
          kills: 6,
          damage: 1450.4,
          shotsFired: 120,
          shotsHit: 78,
        },
      ],
    });
    const sameBucket = makeBaseStats({
      wave: 2.6,
      kills: 18.6,
      score: 2449.6,
      totalDamage: 4811.6,
      shotsFired: 339.6,
      shotsHit: 214.6,
      bestStreak: 8.6,
      durationSec: 63.66,
      checkpoints: [
        {
          wave: 1,
          elapsedSec: 18.36,
          kills: 6,
          damage: 1449.6,
          shotsFired: 120,
          shotsHit: 78,
        },
      ],
    });
    const nextElapsedBucket = makeBaseStats({
      ...base,
      checkpoints: [{ ...base.checkpoints[0], elapsedSec: 18.46 }],
    });
    const nextDamageBucket = makeBaseStats({
      ...base,
      checkpoints: [{ ...base.checkpoints[0], damage: 1450.6 }],
    });

    const baseDigest = await computeClientRunDigest('nonce-round', base);
    expect(await computeClientRunDigest('nonce-round', sameBucket)).toBe(baseDigest);
    expect(await computeClientRunDigest('nonce-round', nextElapsedBucket)).not.toBe(baseDigest);
    expect(await computeClientRunDigest('nonce-round', nextDamageBucket)).not.toBe(baseDigest);
  });

  it('is sensitive to every stat, nonce, and checkpoint field while ignoring optional telemetry', async () => {
    const base = makeBaseStats();
    const baseDigest = await computeClientRunDigest('nonce-1', base);

    const withTelemetry: RunSubmissionInput = {
      ...base,
      inputSamples: [{ tick: 1, yaw: 0.25, pitch: -0.1, buttons: 1 }],
      kinematicsSummary: { tickRateHz: 200, suspicious: false, version: 'v1' },
    };
    expect(await computeClientRunDigest('nonce-1', withTelemetry)).toBe(baseDigest);

    const variants: Array<{ label: string; nonce: string; stats: RunSubmissionInput }> = [
      { label: 'nonce', nonce: 'nonce-2', stats: base },
      { label: 'wave', nonce: 'nonce-1', stats: { ...base, wave: base.wave + 1 } },
      { label: 'kills', nonce: 'nonce-1', stats: { ...base, kills: base.kills + 1 } },
      { label: 'score', nonce: 'nonce-1', stats: { ...base, score: base.score + 1 } },
      { label: 'totalDamage', nonce: 'nonce-1', stats: { ...base, totalDamage: base.totalDamage + 1 } },
      { label: 'shotsFired', nonce: 'nonce-1', stats: { ...base, shotsFired: base.shotsFired + 1 } },
      { label: 'shotsHit', nonce: 'nonce-1', stats: { ...base, shotsHit: base.shotsHit + 1 } },
      { label: 'bestStreak', nonce: 'nonce-1', stats: { ...base, bestStreak: base.bestStreak + 1 } },
      { label: 'durationSec', nonce: 'nonce-1', stats: { ...base, durationSec: base.durationSec + 0.1 } },
      {
        label: 'checkpoint.wave',
        nonce: 'nonce-1',
        stats: {
          ...base,
          checkpoints: [{ ...base.checkpoints[0], wave: 2 }, base.checkpoints[1]],
        },
      },
      {
        label: 'checkpoint.elapsedSec',
        nonce: 'nonce-1',
        stats: {
          ...base,
          checkpoints: [{ ...base.checkpoints[0], elapsedSec: 18.5 }, base.checkpoints[1]],
        },
      },
      {
        label: 'checkpoint.kills',
        nonce: 'nonce-1',
        stats: {
          ...base,
          checkpoints: [{ ...base.checkpoints[0], kills: 7 }, base.checkpoints[1]],
        },
      },
      {
        label: 'checkpoint.damage',
        nonce: 'nonce-1',
        stats: {
          ...base,
          checkpoints: [{ ...base.checkpoints[0], damage: 1451.4 }, base.checkpoints[1]],
        },
      },
      {
        label: 'checkpoint.shotsFired',
        nonce: 'nonce-1',
        stats: {
          ...base,
          checkpoints: [{ ...base.checkpoints[0], shotsFired: 121 }, base.checkpoints[1]],
        },
      },
      {
        label: 'checkpoint.shotsHit',
        nonce: 'nonce-1',
        stats: {
          ...base,
          checkpoints: [{ ...base.checkpoints[0], shotsHit: 79 }, base.checkpoints[1]],
        },
      },
      {
        label: 'checkpoint.count',
        nonce: 'nonce-1',
        stats: { ...base, checkpoints: [base.checkpoints[0]] },
      },
      {
        label: 'checkpoint.order',
        nonce: 'nonce-1',
        stats: { ...base, checkpoints: [base.checkpoints[1], base.checkpoints[0]] },
      },
    ];

    for (const variant of variants) {
      const digest = await computeClientRunDigest(variant.nonce, variant.stats);
      expect(digest, `expected ${variant.label} change to alter digest`).not.toBe(baseDigest);
    }
  });
});

describe('startRunSession', () => {
  it('preserves versioned runSeed, simVersion, and mapVersion fields when returned', async () => {
    const versionedSession: RunSessionInfo = {
      runToken: 'tok-versioned-0123456789abcdef',
      nonce: 'nonce-versioned-01234567',
      startedAt: 1798277560000,
      runSeed: 3141592653,
      simVersion: 'sim-2026-12-v1',
      mapVersion: 'arena-v1',
    };
    const fetchMock = vi.fn().mockResolvedValue(makeJsonResponse(versionedSession));
    vi.stubGlobal('fetch', fetchMock);

    const session = await startRunSession();

    expect(session).toEqual(versionedSession);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/runs/start',
      expect.objectContaining({
        method: 'POST',
        credentials: 'same-origin',
        body: '{}',
        headers: expect.objectContaining({ 'Content-Type': 'application/json' }),
      })
    );
  });

  it('tolerates legacy responses that omit versioned fields', async () => {
    const legacySession = {
      runToken: 'tok-legacy-0123456789abcdef',
      nonce: 'nonce-legacy-01234567',
      startedAt: 1798277560123,
    };
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(makeJsonResponse(legacySession)));

    const session = await startRunSession();

    expect(session).toEqual(legacySession);
    expect(session?.runSeed).toBeUndefined();
    expect(session?.simVersion).toBeUndefined();
    expect(session?.mapVersion).toBeUndefined();
  });

  it('returns null on HTTP errors and network failures', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(makeJsonResponse({ error: 'Too many run starts.' }, 429))
    );
    expect(await startRunSession()).toBeNull();

    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('Failed to fetch')));
    expect(await startRunSession()).toBeNull();
  });
});

describe('submitCompletedRun', () => {
  it('sends a valid hs_v1 digest, omits optional fields on legacy sessions, saves callsign, and notifies listeners', async () => {
    saveLocalCallsign('OldCallsign');
    const session: RunSessionInfo = {
      runToken: 'tok-legacy-run-0123456789abcdef',
      nonce: 'nonce-legacy-submit',
      startedAt: 1798277560000,
    };
    const stats = makeBaseStats({ inputSamples: [] });
    const expectedDigest = await computeClientRunDigest(session.nonce, stats);
    const submitResult = makeSubmissionResult({ playerName: 'VerifiedHeavy' });
    const meResponse = makeMeResponse();

    const fetchMock = vi.fn((url: string, _init?: RequestInit) => {
      if (url === '/api/runs/submit') return Promise.resolve(makeJsonResponse(submitResult));
      if (url === '/api/auth/me') return Promise.resolve(makeJsonResponse(meResponse));
      return Promise.reject(new Error(`Unexpected URL: ${url}`));
    });
    vi.stubGlobal('fetch', fetchMock);

    const listener = vi.fn();
    const unsubscribedListener = vi.fn();
    const unsub1 = onLeaderboardUpdated(listener);
    const unsub2 = onLeaderboardUpdated(unsubscribedListener);
    unsub2();

    try {
      const res = await submitCompletedRun(session, stats);

      expect(res).toEqual(submitResult);
      expect(listener).toHaveBeenCalledTimes(1);
      expect(unsubscribedListener).not.toHaveBeenCalled();
      expect(loadSavedCallsign()).toBe('VerifiedHeavy');

      const sentBody = parseSubmitBody(fetchMock);
      expect(sentBody).toEqual({
        runToken: session.runToken,
        playerName: 'OldCallsign',
        wave: 3,
        kills: 19,
        score: 2450,
        totalDamage: 4812,
        shotsFired: 340,
        shotsHit: 215,
        bestStreak: 9,
        durationSec: 63.7,
        checkpoints: stats.checkpoints,
        digest: expectedDigest,
      });
      expect('runSeed' in sentBody).toBe(false);
      expect('simVersion' in sentBody).toBe(false);
      expect('mapVersion' in sentBody).toBe(false);
      expect('inputSamples' in sentBody).toBe(false);
      expect('kinematicsSummary' in sentBody).toBe(false);
    } finally {
      unsub1();
    }
  });

  it('forwards valid versioned session fields, inputSamples, and kinematicsSummary', async () => {
    const inputSamples: RunInputSample[] = [
      { tick: 0, yaw: 0.1, pitch: 0.0, buttons: 1 },
      { tick: 1, yaw: 0.12, pitch: -0.02, buttons: 3 },
    ];
    const kinematicsSummary: RunKinematicsSummary = {
      tickRateHz: 200,
      totalTicks: 12740,
      hasMouseData: true,
      profile: 'standard',
    };
    const session: RunSessionInfo = {
      runToken: 'tok-versioned-run-0123456789abcdef',
      nonce: 'nonce-versioned-submit',
      startedAt: 1798277560000,
      runSeed: 0xffffffff,
      simVersion: '  sim-2026-12-v1  ',
      mapVersion: '\tarena-v1\n',
    };
    const stats = makeBaseStats({ inputSamples, kinematicsSummary });

    const fetchMock = vi.fn((url: string, _init?: RequestInit) => {
      if (url === '/api/runs/submit') return Promise.resolve(makeJsonResponse(makeSubmissionResult()));
      return Promise.resolve(makeJsonResponse(makeMeResponse()));
    });
    vi.stubGlobal('fetch', fetchMock);

    await submitCompletedRun(session, stats);

    const sentBody = parseSubmitBody(fetchMock);
    expect(sentBody.runSeed).toBe(0xffffffff);
    expect(sentBody.simVersion).toBe('sim-2026-12-v1');
    expect(sentBody.mapVersion).toBe('arena-v1');
    expect(sentBody.inputSamples).toEqual(inputSamples);
    expect(sentBody.kinematicsSummary).toEqual(kinematicsSummary);
    expect('playerName' in sentBody).toBe(false);

    const zeroSeedSession: RunSessionInfo = { ...session, runSeed: 0 };
    await submitCompletedRun(zeroSeedSession, stats);
    const secondBody = parseSubmitBody(fetchMock);
    expect(secondBody.runSeed).toBe(0);
  });

  it('ignores out-of-range runSeed values and blank version strings', async () => {
    const fetchMock = vi.fn((url: string, _init?: RequestInit) => {
      if (url === '/api/runs/submit') return Promise.resolve(makeJsonResponse(makeSubmissionResult()));
      return Promise.resolve(makeJsonResponse(makeMeResponse()));
    });
    vi.stubGlobal('fetch', fetchMock);

    const invalidSeeds = [-1, 0x100000000, 1.5, Number.NaN, Number.POSITIVE_INFINITY];
    for (const badSeed of invalidSeeds) {
      fetchMock.mockClear();
      const session: RunSessionInfo = {
        runToken: 'tok-invalid-seed-0123456789abcdef',
        nonce: 'nonce-invalid-seed',
        startedAt: 1798277560000,
        runSeed: badSeed,
        simVersion: '   ',
        mapVersion: '',
      };
      await submitCompletedRun(session, makeBaseStats());

      const sentBody = parseSubmitBody(fetchMock);
      expect('runSeed' in sentBody, `bad seed ${String(badSeed)} should be omitted`).toBe(false);
      expect('simVersion' in sentBody).toBe(false);
      expect('mapVersion' in sentBody).toBe(false);
    }
  });
});

describe('apiJson error handling and auth cache', () => {
  it('extracts JSON error messages and falls back to status text on non-JSON failures', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(makeJsonResponse({ error: 'Run token expired.' }, 409))
    );
    await expect(fetchRunDetail('run-409')).rejects.toThrow('Run token expired.');

    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(new Response('<html>502 Bad Gateway</html>', { status: 502 }))
    );
    await expect(fetchLeaderboard()).rejects.toThrow('Request failed (502)');

    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(makeJsonResponse({ error: 12345 }, 500))
    );
    await expect(fetchLeaderboard({ sort: 'score', scope: 'all', limit: 10 })).rejects.toThrow(
      'Request failed (500)'
    );
  });

  it('updates cached auth state and notifies auth listeners on fetchMe', async () => {
    const me = makeMeResponse({
      authenticated: true,
      account: {
        id: 'acct-1',
        username: 'heavy',
        displayName: 'AccountHeavy',
        createdAt: 1798277500000,
      },
    });
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(makeJsonResponse(me)));

    const authListener = vi.fn();
    const unsub = onAuthChanged(authListener);
    try {
      const fetched = await fetchMe();
      expect(fetched).toEqual(me);
      expect(getCachedMe()).toEqual(me);
      expect(authListener).toHaveBeenCalledWith(me);
      expect(loadSavedCallsign()).toBe('AccountHeavy');
    } finally {
      unsub();
    }
  });
});

describe('getGoogleSignInUrl', () => {
  it('allows safe root-relative paths and blocks open redirects', () => {
    expect(getGoogleSignInUrl()).toBe('/api/auth/google/start?returnTo=%2F%23leaderboard');
    expect(getGoogleSignInUrl('/#leaderboard')).toBe(
      '/api/auth/google/start?returnTo=%2F%23leaderboard'
    );
    expect(getGoogleSignInUrl('/profile?tab=runs')).toBe(
      '/api/auth/google/start?returnTo=%2Fprofile%3Ftab%3Druns'
    );

    const blockedTargets = [
      '//evil.example',
      '//evil.example/path',
      'https://evil.example',
      'http://evil.example/#leaderboard',
      'javascript:alert(1)',
      'leaderboard',
    ];
    for (const target of blockedTargets) {
      expect(getGoogleSignInUrl(target)).toBe('/api/auth/google/start?returnTo=%2F%23leaderboard');
    }
  });
});

describe('callsign localStorage and cookie fallback', () => {
  it('trims, clamps to 20 chars, ignores short names, and writes secure shared-domain cookies on playheavysim.com', () => {
    const { storage, doc } = installBrowserGlobals({
      hostname: 'staging.playheavysim.com',
      protocol: 'https:',
    });

    saveLocalCallsign(' A ');
    expect(storage.getItem('heavysim_callsign_v1')).toBeNull();
    expect(doc.writtenCookies).toHaveLength(0);

    saveLocalCallsign('   HeavyWeaponsGuyExtraLongName   ');
    expect(storage.getItem('heavysim_callsign_v1')).toBe('HeavyWeaponsGuyExtra');
    expect(loadSavedCallsign()).toBe('HeavyWeaponsGuyExtra');
    expect(doc.writtenCookies).toHaveLength(1);
    expect(doc.writtenCookies[0]).toContain('heavysim_callsign_v1=HeavyWeaponsGuyExtra');
    expect(doc.writtenCookies[0]).toContain('; Domain=.playheavysim.com');
    expect(doc.writtenCookies[0]).toContain('; Secure');
  });

  it('falls back to document.cookie when localStorage is empty or throws and trims decoded values', () => {
    const emptyStorage = createFakeStorage();
    const { doc: emptyDoc } = installBrowserGlobals({
      hostname: 'localhost',
      protocol: 'http:',
      storage: emptyStorage,
    });
    emptyDoc.cookie = 'other=1';
    emptyDoc.cookie = 'heavysim_callsign_v1=%20%20CookieHeavy%20%20';
    expect(loadSavedCallsign()).toBe('CookieHeavy');

    const throwingStorage = createFakeStorage({ throwOnGet: true, throwOnSet: true });
    const { doc } = installBrowserGlobals({
      hostname: 'localhost',
      protocol: 'http:',
      storage: throwingStorage,
    });

    saveLocalCallsign('  Sandvich Chef 1234567890  ');
    expect(doc.writtenCookies).toHaveLength(1);
    expect(doc.writtenCookies[0]).not.toContain('Domain=.playheavysim.com');
    expect(doc.writtenCookies[0]).not.toContain('; Secure');
    expect(loadSavedCallsign()).toBe('Sandvich Chef 123456');

    doc.cookie = 'heavysim_callsign_v1=X';
    expect(loadSavedCallsign()).toBe('');
  });
});
