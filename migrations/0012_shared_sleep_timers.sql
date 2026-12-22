CREATE TABLE sleep_timer (
  id TEXT PRIMARY KEY,
  child_id TEXT NOT NULL REFERENCES child(id) ON DELETE CASCADE,
  started_by TEXT NOT NULL,
  started_at TEXT NOT NULL,
  ended_by TEXT,
  ended_at TEXT,
  CHECK((ended_by IS NULL) = (ended_at IS NULL)),
  CHECK(ended_at IS NULL OR ended_at > started_at)
);
CREATE UNIQUE INDEX one_running_sleep_timer ON sleep_timer(child_id) WHERE ended_at IS NULL;
CREATE INDEX sleep_timer_profile ON sleep_timer(child_id);
CREATE TABLE sleep_timer_request (
  child_id TEXT NOT NULL REFERENCES child(id) ON DELETE CASCADE,
  actor_id TEXT NOT NULL,
  key TEXT NOT NULL,
  timer_id TEXT NOT NULL REFERENCES sleep_timer(id) ON DELETE CASCADE,
  PRIMARY KEY(child_id,actor_id,key)
);
