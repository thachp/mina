CREATE TABLE care_entry_photo (
  event_id TEXT PRIMARY KEY REFERENCES event(id) ON DELETE CASCADE,
  uploader_id TEXT NOT NULL,
  photo BLOB NOT NULL CHECK(length(photo) BETWEEN 20 AND 262144)
);
