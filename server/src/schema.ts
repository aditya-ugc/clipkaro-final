import { integer, real, sqliteTable, text } from "drizzle-orm/sqlite-core";

export const LAYOUTS = [
  "gaming_pro",
  "gaming",
  "gaming_pip",
  "face",
  "blur",
  "podcast_split",
  "podcast_solo",
  "hook_banner",
  "caption_focus",
  "full_zoom",
  "reaction_split",
  "minimal_fit",
  // Reference-style layout styles (GAME/CAM box driven)
  "split",
  "circle_cam",
  "game_only",
  "whole",
  "big_cam",
  "cam_box",
  "cam_game",
  "cam_top",
  "free_cam",
  "side_cam",
  "triple",
  "two_cams",
  "full_cam",
  "blur_cam",
  "polaroid",
  "square",
] as const;
export type Layout = (typeof LAYOUTS)[number];

export const CAPTION_TEMPLATES = [
  "bold-yellow",
  "karaoke",
  "minimal-white",
  "neon-gaming",
  "hindi",
  "boxed",
  "violet-pop",
  "beast-pop",
  "box-pop",
  "neon-pop",
  "comic-pop",
  "pixel-pop",
  "glitch",
  "fire-pop",
  "ice-pop",
  "typewriter",
  "bubble",
  "outline",
  "shadow-3d",
  "clean-pop",
  "meme-pop",
] as const;
export type CaptionTemplate = (typeof CAPTION_TEMPLATES)[number];

export const AUDIO_MODES = ["original", "hindi", "english"] as const;
export type AudioMode = (typeof AUDIO_MODES)[number];

export const jobs = sqliteTable("jobs", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  // Public multi-user isolation: the phone/browser that created the job.
  // Legacy rows (null) belong to no device and are never listed publicly.
  deviceId: text("device_id"),
  // Secret handed only to the background render agent for its callback.
  accessToken: text("access_token"),
  sourceUrl: text("source_url").notNull(),
  platform: text("platform", {
    enum: ["youtube", "twitch", "kick", "upload"],
  }).notNull(),
  sourceKind: text("source_kind").notNull(),
  sourceTitle: text("source_title"),
  sourceAuthor: text("source_author"),
  thumbnailBlobKey: text("thumbnail_blob_key"),
  sourceBlobKey: text("source_blob_key"),
  mode: text("mode", { enum: ["auto", "manual"] }).notNull(),
  clipLengthSec: integer("clip_length_sec").notNull(),
  clipCount: integer("clip_count").notNull(),
  manualStartSec: integer("manual_start_sec"),
  manualEndSec: integer("manual_end_sec"),
  layout: text("layout", { enum: LAYOUTS }).notNull(),
  layoutSettings: text("layout_settings"),
  captions: integer("captions", { mode: "boolean" }).notNull().default(true),
  captionTemplate: text("caption_template", { enum: CAPTION_TEMPLATES })
    .notNull()
    .default("bold-yellow"),
  captionSettings: text("caption_settings"),
  quality: text("quality", { enum: ["data", "fast", "hd"] }).notNull().default("fast"),
  isLive: integer("is_live", { mode: "boolean" }).notNull().default(false),
  liveBackSec: integer("live_back_sec").notNull().default(0),
  liveEdgeSq: integer("live_edge_sq"),
  liveSegDur: real("live_seg_dur"),
  captionLang: text("caption_lang").notNull().default("auto"),
  hookTitle: text("hook_title"),
  hookStyle: text("hook_style").notNull().default("banner"),
  hookTemplate: text("hook_template"),
  hookSettings: text("hook_settings"),
  suggestedHook: text("suggested_hook"),
  seoCaption: text("seo_caption"),
  watermark: text("watermark"),
  progressBar: integer("progress_bar", { mode: "boolean" }).notNull().default(false),
  normalizeAudio: integer("normalize_audio", { mode: "boolean" })
    .notNull()
    .default(true),
  // Audio choice for every clip in the job: original source sound, or an
  // AI Hindi / English voiceover dub. audioSettings is JSON:
  // {gender, speed, voiceVol, bgVol, muteOriginal, originalVol, mute, censor}
  audioMode: text("audio_mode", { enum: AUDIO_MODES }).notNull().default("original"),
  audioSettings: text("audio_settings"),
  punchZoom: integer("punch_zoom", { mode: "boolean" }).notNull().default(false),
  stage: text("stage"),
  progressPct: integer("progress_pct").notNull().default(0),
  sourceDurationSec: integer("source_duration_sec"),
  sourceCachePath: text("source_cache_path"),
  sourceUrls: text("source_urls"),
  analyzed: integer("analyzed", { mode: "boolean" }).notNull().default(false),
  startedAt: integer("started_at", { mode: "timestamp_ms" }),
  finishedAt: integer("finished_at", { mode: "timestamp_ms" }),
  status: text("status", {
    enum: ["queued", "processing", "ready", "needs_attention", "failed"],
  })
    .notNull()
    .default("queued"),
  statusNote: text("status_note"),
  agentTaskId: text("agent_task_id"),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

export const clips = sqliteTable("clips", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  jobId: integer("job_id").notNull(),
  slotIndex: integer("slot_index").notNull(),
  title: text("title"),
  hook: text("hook"),
  startSec: integer("start_sec"),
  endSec: integer("end_sec"),
  layout: text("layout", { enum: LAYOUTS }),
  layoutSettings: text("layout_settings"),
  captionTemplate: text("caption_template", { enum: CAPTION_TEMPLATES }),
  captionSettings: text("caption_settings"),
  captionText: text("caption_text"),
  captionCues: text("caption_cues"),
  hookStyle: text("hook_style"),
  hookTemplate: text("hook_template"),
  hookSettings: text("hook_settings"),
  segmentCachePath: text("segment_cache_path"),
  partsDone: integer("parts_done").notNull().default(0),
  attempts: integer("attempts").notNull().default(0),
  partPaths: text("part_paths"),
  chunkPaths: text("chunk_paths"),
  coverBlobKey: text("cover_blob_key"),
  // Per-clip audio override (null = inherit the job). dubScript is the
  // editable translated lines [{start,end,text}] in clip-relative
  // seconds; dubAudioKey is the generated voice-only track blob;
  // dubKey hashes mode+voice+speed+script so unchanged dubs are reused.
  audioMode: text("audio_mode", { enum: AUDIO_MODES }),
  audioSettings: text("audio_settings"),
  dubScript: text("dub_script"),
  dubAudioKey: text("dub_audio_key"),
  dubKey: text("dub_key"),
  dubNote: text("dub_note"),
  stage: text("stage"),
  status: text("status", {
    enum: ["queued", "processing", "ready", "needs_attention", "failed"],
  })
    .notNull()
    .default("queued"),
  statusNote: text("status_note"),
  videoBlobKey: text("video_blob_key"),
  videoSizeBytes: integer("video_size_bytes"),
  seoCaption: text("seo_caption"),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

// User-saved layout / caption presets ("My Templates").
export const templates = sqliteTable("templates", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  deviceId: text("device_id"),
  name: text("name").notNull(),
  kind: text("kind", { enum: ["layout", "caption"] }).notNull(),
  layout: text("layout", { enum: LAYOUTS }),
  settings: text("settings").notNull(),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

// Real live streams fetched by the background agent (never invented rows).
export const trendingStreams = sqliteTable("trending_streams", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  platform: text("platform", { enum: ["youtube", "twitch", "kick"] }).notNull(),
  title: text("title").notNull(),
  streamer: text("streamer").notNull(),
  category: text("category"),
  language: text("language"),
  viewers: integer("viewers"),
  url: text("url").notNull(),
  thumbnailBlobKey: text("thumbnail_blob_key"),
  startedAt: integer("started_at", { mode: "timestamp_ms" }),
  kind: text("kind"),
  fetchedAt: integer("fetched_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

// Probe results (metadata, stream URLs, captions) cached briefly so the
// analyze step can skip re-reading the link the user just probed in Create.
export const sourceCache = sqliteTable("source_cache", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  cacheKey: text("cache_key").notNull().unique(),
  data: text("data").notNull(),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

// Generated dub voice tracks cached by source+range+voice+script hash,
// so previewing in Create and then rendering the same range (or
// re-rendering a clip) never regenerates the voice.
export const dubCache = sqliteTable("dub_cache", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  cacheKey: text("cache_key").notNull().unique(),
  script: text("script").notNull(),
  audioBlobKey: text("audio_blob_key").notNull(),
  // Voice-track bytes for the render mix (blob URLs are not fetchable
  // from every runtime; <= ~1.2MB for typical clips).
  audioBase64: text("audio_base64"),
  genMs: integer("gen_ms").notNull().default(0),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

export const trendingState = sqliteTable("trending_state", {
  id: integer("id").primaryKey(),
  // One-time secret for the background Trending supplement callback.
  callbackToken: text("callback_token"),
  status: text("status", { enum: ["idle", "refreshing", "error"] })
    .notNull()
    .default("idle"),
  error: text("error"),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" }),
});
