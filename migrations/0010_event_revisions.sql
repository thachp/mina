CREATE TABLE event_revision (
  revision_id TEXT PRIMARY KEY,
  event_id TEXT NOT NULL REFERENCES event(id) ON DELETE CASCADE,
  version INTEGER NOT NULL CHECK(version > 0),
  old_occurred_at TEXT NOT NULL,
  old_details TEXT NOT NULL,
  changed_at TEXT NOT NULL,
  changed_by TEXT NOT NULL,
  UNIQUE(event_id,version)
);
