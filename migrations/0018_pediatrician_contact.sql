CREATE TABLE IF NOT EXISTS profile_pediatrician (
  child_id TEXT PRIMARY KEY REFERENCES child(id) ON DELETE CASCADE,
  contact_cipher TEXT NOT NULL,
  revision TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);
