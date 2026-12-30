ALTER TABLE jobs ADD COLUMN layout_settings TEXT;
--> statement-breakpoint
ALTER TABLE jobs ADD COLUMN caption_template TEXT NOT NULL DEFAULT 'bold-yellow';
--> statement-breakpoint
ALTER TABLE jobs ADD COLUMN caption_settings TEXT;
--> statement-breakpoint
ALTER TABLE jobs ADD COLUMN quality TEXT NOT NULL DEFAULT 'fast';
--> statement-breakpoint
ALTER TABLE jobs ADD COLUMN hook_style TEXT NOT NULL DEFAULT 'banner';
--> statement-breakpoint
ALTER TABLE jobs ADD COLUMN watermark TEXT;
--> statement-breakpoint
ALTER TABLE jobs ADD COLUMN progress_bar INTEGER NOT NULL DEFAULT 0;
--> statement-breakpoint
ALTER TABLE jobs ADD COLUMN normalize_audio INTEGER NOT NULL DEFAULT 1;
--> statement-breakpoint
ALTER TABLE jobs ADD COLUMN punch_zoom INTEGER NOT NULL DEFAULT 0;
--> statement-breakpoint
ALTER TABLE jobs ADD COLUMN stage TEXT;
--> statement-breakpoint
ALTER TABLE jobs ADD COLUMN progress_pct INTEGER NOT NULL DEFAULT 0;
--> statement-breakpoint
ALTER TABLE jobs ADD COLUMN source_duration_sec INTEGER;
--> statement-breakpoint
ALTER TABLE jobs ADD COLUMN source_cache_path TEXT;
--> statement-breakpoint
ALTER TABLE jobs ADD COLUMN started_at INTEGER;
--> statement-breakpoint
ALTER TABLE jobs ADD COLUMN finished_at INTEGER;
--> statement-breakpoint
ALTER TABLE clips ADD COLUMN layout TEXT;
--> statement-breakpoint
ALTER TABLE clips ADD COLUMN layout_settings TEXT;
--> statement-breakpoint
ALTER TABLE clips ADD COLUMN caption_template TEXT;
--> statement-breakpoint
ALTER TABLE clips ADD COLUMN caption_settings TEXT;
--> statement-breakpoint
ALTER TABLE clips ADD COLUMN caption_text TEXT;
--> statement-breakpoint
ALTER TABLE clips ADD COLUMN caption_cues TEXT;
--> statement-breakpoint
ALTER TABLE clips ADD COLUMN hook_style TEXT;
--> statement-breakpoint
ALTER TABLE clips ADD COLUMN segment_cache_path TEXT;
--> statement-breakpoint
ALTER TABLE clips ADD COLUMN cover_blob_key TEXT;
--> statement-breakpoint
ALTER TABLE clips ADD COLUMN stage TEXT;
--> statement-breakpoint
CREATE TABLE templates (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  kind TEXT NOT NULL,
  layout TEXT,
  settings TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
