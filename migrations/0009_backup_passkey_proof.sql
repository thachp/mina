CREATE TABLE backup_passkey_proof (
  session_id TEXT PRIMARY KEY REFERENCES session(id) ON DELETE CASCADE,
  actor_id TEXT NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  expires_at INTEGER NOT NULL
);
