ALTER TABLE report_share ADD COLUMN access_mode TEXT NOT NULL DEFAULT 'verified' CHECK(access_mode IN ('verified','single'));
ALTER TABLE report_share ADD COLUMN opened_at INTEGER;
