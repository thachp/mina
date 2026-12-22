CREATE TABLE profile_delete_proof (
  session_id TEXT PRIMARY KEY REFERENCES session(id) ON DELETE CASCADE,
  child_id TEXT NOT NULL REFERENCES child(id) ON DELETE CASCADE,
  actor_id TEXT NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  expires_at INTEGER NOT NULL
);
CREATE TABLE profile_deletion (
  child_id TEXT PRIMARY KEY,
  operation_id TEXT NOT NULL UNIQUE,
  deleted_at TEXT NOT NULL
);
