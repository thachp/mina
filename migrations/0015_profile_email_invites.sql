CREATE TABLE profile_email_invite (
  digest TEXT PRIMARY KEY,
  child_id TEXT NOT NULL REFERENCES child(id) ON DELETE CASCADE,
  issued_by TEXT NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  recipient_hash TEXT NOT NULL,
  recipient_cipher TEXT,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  revoked_at INTEGER,
  accepted_at INTEGER,
  accepted_by TEXT REFERENCES "user"(id) ON DELETE CASCADE,
  challenge_actor TEXT REFERENCES "user"(id) ON DELETE SET NULL,
  challenge_digest TEXT,
  challenge_expires INTEGER,
  challenge_count INTEGER NOT NULL DEFAULT 0,
  challenge_attempts INTEGER NOT NULL DEFAULT 0,
  challenge_sent_at INTEGER
);
CREATE INDEX profile_email_invite_profile ON profile_email_invite(child_id,recipient_hash);
CREATE TABLE profile_email_attempt (
  id TEXT PRIMARY KEY,
  actor_id TEXT NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  recipient_hash TEXT NOT NULL,
  sent_at INTEGER NOT NULL
);
CREATE INDEX profile_email_attempt_time ON profile_email_attempt(sent_at);
CREATE TRIGGER grant_email_caregiver AFTER UPDATE OF accepted_at ON profile_email_invite
WHEN OLD.accepted_at IS NULL AND NEW.accepted_at IS NOT NULL
BEGIN
  INSERT INTO membership(child_id,actor_id,role) VALUES (NEW.child_id,NEW.accepted_by,'caregiver') ON CONFLICT DO NOTHING;
END;
CREATE TRIGGER revoke_email_invites_on_archive AFTER UPDATE OF archived_at ON child
WHEN NEW.archived_at IS NOT NULL
BEGIN
  UPDATE profile_email_invite SET revoked_at=COALESCE(revoked_at,CAST(unixepoch()*1000 AS INTEGER)),recipient_cipher=NULL,challenge_digest=NULL WHERE child_id=NEW.id AND accepted_at IS NULL;
END;
