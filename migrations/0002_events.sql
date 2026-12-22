CREATE TABLE child (id TEXT PRIMARY KEY, label TEXT NOT NULL, timezone TEXT NOT NULL);
CREATE TABLE membership (child_id TEXT NOT NULL REFERENCES child(id), actor_id TEXT NOT NULL, role TEXT NOT NULL CHECK(role IN ('owner','caregiver')), PRIMARY KEY(child_id,actor_id));
CREATE TABLE invitation (digest TEXT PRIMARY KEY, child_id TEXT NOT NULL REFERENCES child(id), invitee TEXT NOT NULL, expires_at INTEGER NOT NULL, accepted_at INTEGER);
CREATE TRIGGER grant_caregiver AFTER UPDATE OF accepted_at ON invitation
WHEN OLD.accepted_at IS NULL AND NEW.accepted_at IS NOT NULL
BEGIN
  INSERT INTO membership(child_id,actor_id,role) VALUES (NEW.child_id,NEW.invitee,'caregiver') ON CONFLICT DO NOTHING;
END;
CREATE TABLE event (id TEXT PRIMARY KEY, child_id TEXT NOT NULL REFERENCES child(id), actor_id TEXT NOT NULL, kind TEXT NOT NULL, occurred_at TEXT NOT NULL, recorded_at TEXT NOT NULL, key TEXT NOT NULL, details TEXT NOT NULL, UNIQUE(child_id,actor_id,key));
CREATE INDEX event_timeline ON event(child_id,occurred_at,id);
