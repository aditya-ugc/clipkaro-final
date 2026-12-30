ALTER TABLE jobs ADD COLUMN audio_mode TEXT NOT NULL DEFAULT 'original';
--> statement-breakpoint
ALTER TABLE jobs ADD COLUMN audio_settings TEXT;
--> statement-breakpoint
ALTER TABLE clips ADD COLUMN audio_mode TEXT;
--> statement-breakpoint
ALTER TABLE clips ADD COLUMN audio_settings TEXT;
--> statement-breakpoint
ALTER TABLE clips ADD COLUMN dub_script TEXT;
--> statement-breakpoint
ALTER TABLE clips ADD COLUMN dub_audio_key TEXT;
--> statement-breakpoint
ALTER TABLE clips ADD COLUMN dub_key TEXT;
--> statement-breakpoint
ALTER TABLE clips ADD COLUMN dub_note TEXT;
--> statement-breakpoint
CREATE TABLE dub_cache (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  cache_key TEXT NOT NULL UNIQUE,
  script TEXT NOT NULL,
  audio_blob_key TEXT NOT NULL,
  gen_ms INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);
