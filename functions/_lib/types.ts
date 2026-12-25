export interface D1Meta {
  changes?: number;
  last_row_id?: number;
}

export interface D1Result<T = Record<string, unknown>> {
  results: T[];
  success: boolean;
  meta: D1Meta;
}

export interface D1PreparedStatement {
  bind(...values: unknown[]): D1PreparedStatement;
  first<T = Record<string, unknown>>(colName?: string): Promise<T | null>;
  run<T = Record<string, unknown>>(): Promise<D1Result<T>>;
  all<T = Record<string, unknown>>(): Promise<D1Result<T>>;
}

export interface D1Database {
  prepare(query: string): D1PreparedStatement;
  batch<T = unknown>(statements: D1PreparedStatement[]): Promise<D1Result<T>[]>;
}

export interface Env {
  DB: D1Database;
  IP_HASH_SALT?: string;
  GOOGLE_CLIENT_ID?: string;
  GOOGLE_CLIENT_SECRET?: string;
  GOOGLE_TOKEN_URL?: string;
  GOOGLE_USERINFO_URL?: string;
  TURNSTILE_SITE_KEY?: string;
  TURNSTILE_SECRET_KEY?: string;
  TURNSTILE_VERIFY_URL?: string;
}

export interface PagesContext {
  request: Request;
  env: Env;
  params: Record<string, string | string[]>;
  waitUntil(promise: Promise<unknown>): void;
  next(): Promise<Response>;
}

export type PagesHandler = (context: PagesContext) => Response | Promise<Response>;

export interface WaveCheckpoint {
  wave: number;
  elapsedSec: number;
  kills: number;
  damage: number;
  shotsFired: number;
  shotsHit: number;
}

export interface InputSample {
  tick: number;
  yaw: number;
  pitch: number;
  buttons: number;
  targetEvent?: boolean;
  reactionMs?: number;
}

export type InputSampleTuple = [tick: number, yaw: number, pitch: number, buttons: number];

export type InputSampleEntry = InputSample | InputSampleTuple;

export interface KinematicsSummary {
  tickRateHz?: number;
  totalTicks?: number;
  activeWallSec?: number;
  reactionSamplesMs?: number[];
  snapCount?: number;
  zeroJitterWindows?: number;
  fireIntervalsMs?: number[];
  jumpIntervalsMs?: number[];
}

export interface RunSubmissionPayload {
  runToken: string;
  playerName?: string;
  runSeed?: number;
  simVersion?: string;
  mapVersion?: string;
  wave: number;
  kills: number;
  score: number;
  totalDamage: number;
  shotsFired: number;
  shotsHit: number;
  bestStreak: number;
  durationSec: number;
  checkpoints: WaveCheckpoint[];
  digest?: string;
  kinematicsSummary?: KinematicsSummary;
  inputSamples?: InputSampleEntry[];
}

export interface AccountRecord {
  id: string;
  username: string;
  display_name: string;
  google_sub: string | null;
  email: string | null;
  avatar_url: string | null;
  created_at: number;
  last_seen_at: number;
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

export interface PublicRunEntry {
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
