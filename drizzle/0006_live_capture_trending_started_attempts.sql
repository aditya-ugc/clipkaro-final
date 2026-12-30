ALTER TABLE jobs ADD COLUMN is_live INTEGER NOT NULL DEFAULT 0;
--> statement-breakpoint
ALTER TABLE jobs ADD COLUMN live_back_sec INTEGER NOT NULL DEFAULT 0;
--> statement-breakpoint
ALTER TABLE jobs ADD COLUMN live_edge_sq INTEGER;
--> statement-breakpoint
ALTER TABLE jobs ADD COLUMN live_seg_dur REAL;
--> statement-breakpoint
ALTER TABLE jobs ADD COLUMN caption_lang TEXT NOT NULL DEFAULT 'auto';
--> statement-breakpoint
ALTER TABLE clips ADD COLUMN attempts INTEGER NOT NULL DEFAULT 0;
--> statement-breakpoint
ALTER TABLE trending_streams ADD COLUMN started_at INTEGER;
--> statement-breakpoint
ALTER TABLE trending_streams ADD COLUMN kind TEXT;
