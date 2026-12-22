ALTER TABLE sleep_timer ADD COLUMN end_unknown INTEGER NOT NULL DEFAULT 0 CHECK(end_unknown IN (0,1));
ALTER TABLE sleep_timer ADD COLUMN end_estimated INTEGER NOT NULL DEFAULT 0 CHECK(end_estimated IN (0,1));
ALTER TABLE sleep_timer ADD COLUMN closed_at TEXT;
