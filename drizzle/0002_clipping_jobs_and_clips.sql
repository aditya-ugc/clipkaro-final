DROP TABLE entries;
--> statement-breakpoint
DROP TABLE entry_details;
--> statement-breakpoint
CREATE TABLE jobs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  source_url TEXT NOT NULL,
  platform TEXT NOT NULL,
  source_kind TEXT NOT NULL,
  source_title TEXT,
  source_author TEXT,
  thumbnail_blob_key TEXT,
  mode TEXT NOT NULL,
  clip_length_sec INTEGER NOT NULL,
  clip_count INTEGER NOT NULL,
  manual_start_sec INTEGER,
  manual_end_sec INTEGER,
  layout TEXT NOT NULL,
  captions INTEGER NOT NULL DEFAULT 1,
  hook_title TEXT,
  suggested_hook TEXT,
  seo_caption TEXT,
  status TEXT NOT NULL DEFAULT 'queued',
  status_note TEXT,
  agent_task_id TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE TABLE clips (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  job_id INTEGER NOT NULL,
  slot_index INTEGER NOT NULL,
  title TEXT,
  hook TEXT,
  start_sec INTEGER,
  end_sec INTEGER,
  status TEXT NOT NULL DEFAULT 'queued',
  status_note TEXT,
  video_blob_key TEXT,
  video_size_bytes INTEGER,
  seo_caption TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
