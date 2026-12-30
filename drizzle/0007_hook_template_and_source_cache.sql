ALTER TABLE jobs ADD COLUMN hook_template TEXT;
--> statement-breakpoint
ALTER TABLE jobs ADD COLUMN hook_settings TEXT;
--> statement-breakpoint
ALTER TABLE clips ADD COLUMN hook_template TEXT;
--> statement-breakpoint
ALTER TABLE clips ADD COLUMN hook_settings TEXT;
--> statement-breakpoint
CREATE TABLE source_cache (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  cache_key TEXT NOT NULL UNIQUE,
  data TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
