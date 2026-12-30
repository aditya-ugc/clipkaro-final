ALTER TABLE jobs ADD COLUMN device_id TEXT;
--> statement-breakpoint
ALTER TABLE jobs ADD COLUMN access_token TEXT;
--> statement-breakpoint
ALTER TABLE templates ADD COLUMN device_id TEXT;
--> statement-breakpoint
ALTER TABLE trending_state ADD COLUMN callback_token TEXT;
--> statement-breakpoint
CREATE INDEX idx_jobs_device_id ON jobs (device_id, id);
--> statement-breakpoint
CREATE INDEX idx_templates_device_id ON templates (device_id, id);
