export interface WaveCheckpoint {
  wave: number;
  elapsedSec: number;
  kills: number;
  damage: number;
  shotsFired: number;
  shotsHit: number;
}

export interface LeaderboardEntry {
  id: string;
  rank: number;
  playerName: string;
  isAccount: boolean;
  isSelf: boolean;
  wave: number;
  kills: number;
  score: number;
  totalDamage: number;
  shotsFired: number;
  shotsHit: number;
  accuracyPct: number;
  bestStreak: number;
  durationSec: number;
  avgDps: number;
  createdAt: number;
}

export interface LeaderboardTotals {
  totalRuns: number;
  totalPlayers: number;
  highestWave: number;
  totalKills: number;
}

export interface LeaderboardResponse {
  sort: 'wave' | 'score' | 'kills';
  scope: 'best' | 'all';
  entries: LeaderboardEntry[];
  totals: LeaderboardTotals;
}

export interface RunDetail {
  id: string;
  playerName: string;
  isAccount: boolean;
  wave: number;
  kills: number;
  score: number;
  totalDamage: number;
  shotsFired: number;
  shotsHit: number;
  accuracyPct: number;
  bestStreak: number;
  durationSec: number;
  avgDps: number;
  checkpoints: WaveCheckpoint[];
  createdAt: number;
}

export interface CareerStats {
  gamesPlayed: number;
  bestWave: number;
  bestScore: number;
  totalKills: number;
  totalDamage: number;
  avgAccuracyPct: number;
  bestStreak: number;
}

export interface AccountProfile {
  id: string;
  username: string;
  displayName: string;
  hasGoogle?: boolean;
  createdAt: number;
}

export interface RecentRunItem {
  id: string;
  wave: number;
  kills: number;
  score: number;
  totalDamage: number;
  accuracyPct: number;
  bestStreak: number;
  durationSec: number;
  createdAt: number;
}

export interface MeResponse {
  authenticated: boolean;
  googleEnabled?: boolean;
  turnstileSiteKey?: string | null;
  account?: AccountProfile;
  guest?: {
    guestId: string;
    displayName: string;
  };
  career: CareerStats;
  recentRuns: RecentRunItem[];
}

export interface RunInputSample {
  tick: number;
  yaw: number;
  pitch: number;
  buttons: number;
}

export type RunKinematicsSummary = Record<string, number | boolean | string>;

export interface RunSessionInfo {
  runToken: string;
  nonce: string;
  startedAt: number;
  runSeed?: number;
  simVersion?: string;
  mapVersion?: string;
}

export interface RunSubmissionInput {
  wave: number;
  kills: number;
  score: number;
  totalDamage: number;
  shotsFired: number;
  shotsHit: number;
  bestStreak: number;
  durationSec: number;
  checkpoints: WaveCheckpoint[];
  inputSamples?: RunInputSample[];
  kinematicsSummary?: RunKinematicsSummary;
}

export interface RunSubmissionResult {
  runId: string;
  trustStatus: 'verified' | 'flagged';
  flagReasons: string[];
  rank: number | null;
  totalVerifiedPlayers: number;
  isPersonalBest: boolean;
  playerName: string;
  isAccount: boolean;
}

const CALLSIGN_STORAGE_KEY = 'heavysim_callsign_v1';
const CALLSIGN_COOKIE_KEY = 'heavysim_callsign_v1';
const CALLSIGN_MAX_AGE_SEC = 60 * 60 * 24 * 365;

const authListeners = new Set<(me: MeResponse | null) => void>();
const leaderboardListeners = new Set<() => void>();
let cachedMe: MeResponse | null = null;

function getSharedCookieDomain(): string {
  try {
    const host = window.location.hostname.toLowerCase();
    if (host === 'playheavysim.com' || host.endsWith('.playheavysim.com')) {
      return '; Domain=.playheavysim.com';
    }
  } catch {
    return '';
  }
  return '';
}

export function loadSavedCallsign(): string {
  try {
    const raw = window.localStorage.getItem(CALLSIGN_STORAGE_KEY);
    if (raw && raw.trim().length >= 2) return raw.trim().slice(0, 20);
  } catch {
    void 0;
  }
  try {
    const parts = document.cookie.split(';');
    for (let i = 0; i < parts.length; i++) {
      const p = parts[i].trim();
      if (p.startsWith(`${CALLSIGN_COOKIE_KEY}=`)) {
        const val = decodeURIComponent(p.slice(CALLSIGN_COOKIE_KEY.length + 1)).trim();
        if (val.length >= 2) return val.slice(0, 20);
      }
    }
  } catch {
    void 0;
  }
  return '';
}

export function saveLocalCallsign(name: string): void {
  const clean = name.trim().slice(0, 20);
  if (clean.length < 2) return;
  try {
    window.localStorage.setItem(CALLSIGN_STORAGE_KEY, clean);
  } catch {
    void 0;
  }
  try {
    const secure = window.location.protocol === 'https:' ? '; Secure' : '';
    const domain = getSharedCookieDomain();
    document.cookie = `${CALLSIGN_COOKIE_KEY}=${encodeURIComponent(clean)}; Path=/; Max-Age=${CALLSIGN_MAX_AGE_SEC}; SameSite=Lax${domain}${secure}`;
  } catch {
    void 0;
  }
}

export function getCachedMe(): MeResponse | null {
  return cachedMe;
}

export function onAuthChanged(listener: (me: MeResponse | null) => void): () => void {
  authListeners.add(listener);
  return () => authListeners.delete(listener);
}

export function onLeaderboardUpdated(listener: () => void): () => void {
  leaderboardListeners.add(listener);
  return () => leaderboardListeners.delete(listener);
}

export function notifyLeaderboardUpdated(): void {
  for (const fn of leaderboardListeners) {
    fn();
  }
}

function setCachedMe(next: MeResponse | null): void {
  cachedMe = next;
  if (next?.authenticated && next.account?.displayName) {
    saveLocalCallsign(next.account.displayName);
  } else if (next?.guest?.displayName && !loadSavedCallsign()) {
    saveLocalCallsign(next.guest.displayName);
  }
  for (const fn of authListeners) {
    fn(next);
  }
}

export async function computeClientRunDigest(
  nonce: string,
  stats: RunSubmissionInput
): Promise<string> {
  const cpStr = stats.checkpoints
    .map(
      (c) =>
        `${c.wave}:${Math.round(c.elapsedSec * 10)}:${c.kills}:${Math.round(c.damage)}:${c.shotsFired}:${c.shotsHit}`
    )
    .join('|');
  const canonical = [
    'hs_v1',
    nonce,
    Math.round(stats.wave),
    Math.round(stats.kills),
    Math.round(stats.score),
    Math.round(stats.totalDamage),
    Math.round(stats.shotsFired),
    Math.round(stats.shotsHit),
    Math.round(stats.bestStreak),
    Math.round(stats.durationSec * 10),
    cpStr,
  ].join('#');

  const data = new TextEncoder().encode(canonical);
  const hashBuffer = await crypto.subtle.digest('SHA-256', data);
  const bytes = new Uint8Array(hashBuffer);
  let hex = '';
  for (let i = 0; i < bytes.length; i++) {
    hex += bytes[i].toString(16).padStart(2, '0');
  }
  return hex;
}

async function apiJson<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    credentials: 'same-origin',
    ...init,
    headers: {
      'Content-Type': 'application/json',
      ...(init?.headers || {}),
    },
  });
  let body: unknown = null;
  try {
    body = await res.json();
  } catch {
    body = null;
  }
  if (!res.ok) {
    const errMsg =
      body && typeof body === 'object' && typeof (body as { error?: unknown }).error === 'string'
        ? (body as { error: string }).error
        : `Request failed (${res.status})`;
    throw new Error(errMsg);
  }
  return body as T;
}

export async function fetchLeaderboard(options: {
  sort?: 'wave' | 'score' | 'kills';
  scope?: 'best' | 'all';
  limit?: number;
} = {}): Promise<LeaderboardResponse> {
  const params = new URLSearchParams();
  params.set('sort', options.sort || 'wave');
  params.set('scope', options.scope || 'best');
  params.set('limit', String(options.limit || 25));
  return apiJson<LeaderboardResponse>(`/api/leaderboard?${params.toString()}`, {
    method: 'GET',
  });
}

export async function fetchRunDetail(runId: string): Promise<RunDetail> {
  const res = await apiJson<{ run: RunDetail }>(
    `/api/runs/detail?id=${encodeURIComponent(runId)}`,
    { method: 'GET' }
  );
  return res.run;
}

export async function fetchMe(): Promise<MeResponse> {
  const data = await apiJson<MeResponse>('/api/auth/me', { method: 'GET' });
  setCachedMe(data);
  return data;
}

export async function startRunSession(): Promise<RunSessionInfo | null> {
  try {
    return await apiJson<RunSessionInfo>('/api/runs/start', {
      method: 'POST',
      body: JSON.stringify({}),
    });
  } catch {
    return null;
  }
}

function isValidRunSeed(value: unknown): value is number {
  return (
    typeof value === 'number' &&
    Number.isSafeInteger(value) &&
    value >= 0 &&
    value <= 0xffffffff
  );
}

function normalizeOptionalVersion(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function isPlainRecord(value: unknown): value is RunKinematicsSummary {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export async function submitCompletedRun(
  session: RunSessionInfo,
  stats: RunSubmissionInput
): Promise<RunSubmissionResult> {
  const digest = await computeClientRunDigest(session.nonce, stats);
  const savedName = loadSavedCallsign();
  const payload: Record<string, unknown> = {
    runToken: session.runToken,
    playerName: savedName || undefined,
    wave: Math.round(stats.wave),
    kills: Math.round(stats.kills),
    score: Math.round(stats.score),
    totalDamage: Math.round(stats.totalDamage),
    shotsFired: Math.round(stats.shotsFired),
    shotsHit: Math.round(stats.shotsHit),
    bestStreak: Math.round(stats.bestStreak),
    durationSec: Math.round(stats.durationSec * 10) / 10,
    checkpoints: stats.checkpoints,
    digest,
  };
  if (isValidRunSeed(session.runSeed)) {
    payload.runSeed = session.runSeed === 0 ? 0 : session.runSeed;
  }
  const simVersion = normalizeOptionalVersion(session.simVersion);
  if (simVersion) {
    payload.simVersion = simVersion;
  }
  const mapVersion = normalizeOptionalVersion(session.mapVersion);
  if (mapVersion) {
    payload.mapVersion = mapVersion;
  }
  if (Array.isArray(stats.inputSamples) && stats.inputSamples.length > 0) {
    payload.inputSamples = stats.inputSamples;
  }
  if (isPlainRecord(stats.kinematicsSummary)) {
    payload.kinematicsSummary = stats.kinematicsSummary;
  }
  const result = await apiJson<RunSubmissionResult>('/api/runs/submit', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
  if (result.playerName) {
    saveLocalCallsign(result.playerName);
  }
  notifyLeaderboardUpdated();
  void fetchMe().catch(() => undefined);
  return result;
}

export async function updateDisplayName(displayName: string): Promise<{
  displayName: string;
  isAccount: boolean;
  updatedRuns: number;
}> {
  const res = await apiJson<{
    displayName: string;
    isAccount: boolean;
    updatedRuns: number;
  }>('/api/profile/name', {
    method: 'POST',
    body: JSON.stringify({ displayName }),
  });
  saveLocalCallsign(res.displayName);
  notifyLeaderboardUpdated();
  void fetchMe().catch(() => undefined);
  return res;
}

export async function registerAccount(input: {
  username: string;
  password: string;
  displayName?: string;
  turnstileToken?: string;
}): Promise<{ claimedRuns: number; me: MeResponse }> {
  const res = await apiJson<{ claimedRuns: number }>('/api/auth/register', {
    method: 'POST',
    body: JSON.stringify(input),
  });
  const me = await fetchMe();
  notifyLeaderboardUpdated();
  return { claimedRuns: res.claimedRuns || 0, me };
}

export async function loginAccount(input: {
  username: string;
  password: string;
  claimGuestRuns?: boolean;
  turnstileToken?: string;
}): Promise<{ claimedRuns: number; me: MeResponse }> {
  const res = await apiJson<{ claimedRuns: number }>('/api/auth/login', {
    method: 'POST',
    body: JSON.stringify(input),
  });
  const me = await fetchMe();
  notifyLeaderboardUpdated();
  return { claimedRuns: res.claimedRuns || 0, me };
}

export function getGoogleSignInUrl(returnTo = '/#leaderboard'): string {
  const safePath = returnTo.startsWith('/') && !returnTo.startsWith('//') ? returnTo : '/#leaderboard';
  return `/api/auth/google/start?returnTo=${encodeURIComponent(safePath)}`;
}

export async function logoutAccount(): Promise<MeResponse> {
  await apiJson<{ authenticated: false }>('/api/auth/logout', {
    method: 'POST',
    body: JSON.stringify({}),
  });
  const me = await fetchMe();
  notifyLeaderboardUpdated();
  return me;
}
