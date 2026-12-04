CREATE TABLE IF NOT EXISTS accounts (
  id TEXT PRIMARY KEY,
  username TEXT NOT NULL UNIQUE,
  display_name TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  last_seen_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  account_id TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  FOREIGN KEY (account_id) REFERENCES accounts(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS run_sessions (
  token_hash TEXT PRIMARY KEY,
  nonce TEXT NOT NULL,
  account_id TEXT,
  guest_id TEXT NOT NULL,
  ip_hash TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  used_at INTEGER
);

CREATE TABLE IF NOT EXISTS runs (
  id TEXT PRIMARY KEY,
  account_id TEXT,
  guest_id TEXT NOT NULL,
  player_name TEXT NOT NULL,
  is_account INTEGER NOT NULL DEFAULT 0,
  wave INTEGER NOT NULL,
  kills INTEGER NOT NULL,
  score INTEGER NOT NULL,
  total_damage INTEGER NOT NULL,
  shots_fired INTEGER NOT NULL,
  shots_hit INTEGER NOT NULL,
  accuracy_pct REAL NOT NULL,
  best_streak INTEGER NOT NULL,
  duration_sec REAL NOT NULL,
  avg_dps REAL NOT NULL,
  trust_status TEXT NOT NULL,
  flag_reasons TEXT NOT NULL DEFAULT '[]',
  checkpoints_json TEXT NOT NULL DEFAULT '[]',
  ip_hash TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  FOREIGN KEY (account_id) REFERENCES accounts(id) ON DELETE SET NULL
);

CREATE INDEX IF NOT EXISTS idx_runs_public_rank
  ON runs(trust_status, wave DESC, score DESC, kills DESC, accuracy_pct DESC, created_at ASC);

CREATE INDEX IF NOT EXISTS idx_runs_account
  ON runs(account_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_runs_guest
  ON runs(guest_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_runs_ip_created
  ON runs(ip_hash, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_run_sessions_ip
  ON run_sessions(ip_hash, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_sessions_account
  ON sessions(account_id);
