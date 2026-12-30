ALTER TABLE jobs ADD COLUMN source_blob_key TEXT;
--> statement-breakpoint
CREATE TABLE trending_streams (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  platform TEXT NOT NULL,
  title TEXT NOT NULL,
  streamer TEXT NOT NULL,
  category TEXT,
  language TEXT,
  viewers INTEGER,
  url TEXT NOT NULL,
  thumbnail_blob_key TEXT,
  fetched_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE TABLE trending_state (
  id INTEGER PRIMARY KEY,
  status TEXT NOT NULL DEFAULT 'idle',
  error TEXT,
  updated_at INTEGER
);
