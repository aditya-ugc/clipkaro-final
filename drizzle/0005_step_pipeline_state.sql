ALTER TABLE jobs ADD COLUMN source_urls TEXT;
--> statement-breakpoint
ALTER TABLE jobs ADD COLUMN analyzed INTEGER NOT NULL DEFAULT 0;
--> statement-breakpoint
ALTER TABLE clips ADD COLUMN parts_done INTEGER NOT NULL DEFAULT 0;
--> statement-breakpoint
ALTER TABLE clips ADD COLUMN part_paths TEXT;
--> statement-breakpoint
ALTER TABLE clips ADD COLUMN chunk_paths TEXT;
