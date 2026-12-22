CREATE TABLE IF NOT EXISTS report_share (
  id TEXT PRIMARY KEY,
  digest TEXT NOT NULL UNIQUE,
  child_id TEXT NOT NULL REFERENCES child(id) ON DELETE CASCADE,
  issued_by TEXT NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  recipient_hash TEXT NOT NULL,
  recipient_cipher TEXT NOT NULL,
  snapshot_cipher TEXT NOT NULL,
  date_from TEXT NOT NULL,
  date_to TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  challenge_digest TEXT,
  challenge_expires INTEGER,
  challenge_count INTEGER NOT NULL DEFAULT 0,
  challenge_attempts INTEGER NOT NULL DEFAULT 0,
  challenge_sent_at INTEGER
);
CREATE INDEX IF NOT EXISTS report_share_profile ON report_share(child_id,expires_at);
CREATE TRIGGER IF NOT EXISTS remove_report_shares_on_archive AFTER UPDATE OF archived_at ON child
WHEN NEW.archived_at IS NOT NULL
BEGIN
  DELETE FROM report_share WHERE child_id=NEW.id;
END;
CREATE TRIGGER IF NOT EXISTS remove_report_shares_on_membership_revoke AFTER DELETE ON membership
BEGIN
  DELETE FROM report_share WHERE child_id=OLD.child_id AND issued_by=OLD.actor_id;
END;
