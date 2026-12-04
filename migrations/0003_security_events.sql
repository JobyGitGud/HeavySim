CREATE TABLE IF NOT EXISTS security_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  bucket TEXT NOT NULL,
  key_hash TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_security_events_lookup
  ON security_events(bucket, key_hash, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_security_events_created
  ON security_events(created_at);
