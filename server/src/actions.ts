// clipkaro actions.
//
// Fast path: createJob saves the job instantly; the client then calls
// processJob, which drives the privileged clip engine (yt-dlp segment
// download + ffmpeg render) directly — no slow agent turns in the render
// path. Clips are saved progressively as each one finishes, with real
// stage/progress updates. The background agent is only used for the
// Trending live-stream fetch. A clip is marked "ready" only once its real
// MP4 bytes are stored in ctx.blobs.

import { defineAction, z, type ActionsModule, type Ctx } from "@hatch/space-sdk";
import { and, asc, desc, eq, inArray, isNull, or } from "drizzle-orm";
import { clipEngine } from "@space/privileged";
import * as schema from "./schema";
import { AUDIO_MODES, CAPTION_TEMPLATES, LAYOUTS, type AudioMode, type Layout } from "./schema";

type JobRow = typeof schema.jobs.$inferSelect;
type ClipRow = typeof schema.clips.$inferSelect;
type Status = JobRow["status"];

const statusSchema = z.enum([
  "queued",
  "processing",
  "ready",
  "needs_attention",
  "failed",
]);
const layoutSchema = z.enum(LAYOUTS);
const captionTemplateSchema = z.enum(CAPTION_TEMPLATES);

// ---------- per-device isolation (public APK / shared link) ----------
// The client sends a permanent random deviceId with every action. Jobs,
// clips (via their job) and templates are scoped to it: a fresh device
// sees an empty library, and one device can never read or change
// another device's clips. Legacy rows have deviceId null and match
// nobody. accessToken is the separate secret given only to the
// background render agent for its saveClipResult callback.
const authShape = {
  deviceId: z.string().trim().min(8).max(80).optional(),
  accessToken: z.string().trim().min(8).max(80).optional(),
};

function validDeviceId(value: string | undefined): string | null {
  return value && /^[A-Za-z0-9-]{8,80}$/.test(value) ? value : null;
}

// The Space owner opening the app directly (not a public guest, not the
// agent acting for them) can still see the pre-isolation library
// (deviceId null). Public/APK guests are never the owner, so legacy rows
// stay hidden from them.
function isDirectOwner(ctx: Ctx): boolean {
  const viewer = ctx.viewer;
  if (!viewer?.isOwner) return false;
  return !("delegate" in viewer && viewer.delegate);
}

async function ownJob(
  ctx: Ctx,
  jobId: number,
  deviceId: string | undefined,
): Promise<JobRow | null> {
  const device = validDeviceId(deviceId);
  if (!device) return null;
  const db = ctx.db<typeof schema>();
  const [job] = await db
    .select()
    .from(schema.jobs)
    .where(
      and(
        eq(schema.jobs.id, jobId),
        isDirectOwner(ctx)
          ? or(eq(schema.jobs.deviceId, device), isNull(schema.jobs.deviceId))
          : eq(schema.jobs.deviceId, device),
      ),
    );
  return job ?? null;
}

async function ownClip(
  ctx: Ctx,
  clipId: number,
  deviceId: string | undefined,
): Promise<{ clip: ClipRow; job: JobRow } | null> {
  const device = validDeviceId(deviceId);
  if (!device) return null;
  const db = ctx.db<typeof schema>();
  const [clip] = await db.select().from(schema.clips).where(eq(schema.clips.id, clipId));
  if (!clip) return null;
  const job = await ownJob(ctx, clip.jobId, device);
  if (!job) return null;
  return { clip, job };
}

// Public abuse basics: one device can run a few jobs at once and create a
// generous number per day; beyond that it waits instead of flooding the
// shared render engine.
async function deviceJobLimitError(
  ctx: Ctx,
  device: string,
): Promise<string | null> {
  const db = ctx.db<typeof schema>();
  const mine = await db
    .select()
    .from(schema.jobs)
    .where(eq(schema.jobs.deviceId, device));
  const active = mine.filter(
    (j) => j.status === "queued" || j.status === "processing",
  ).length;
  if (active >= 3)
    return "You already have 3 clip jobs running. Wait for one to finish, then make more.";
  const dayAgo = new Date(Date.now() - 24 * 60 * 60 * 1000);
  const recent = mine.filter((j) => j.createdAt >= dayAgo).length;
  if (recent >= 40)
    return "Daily clip limit reached for this device. Please try again tomorrow.";
  return null;
}

const jobSchema = z.object({
  id: z.number(),
  sourceUrl: z.string(),
  platform: z.enum(["youtube", "twitch", "kick", "upload"]),
  sourceKind: z.string(),
  sourceTitle: z.string().nullable(),
  sourceAuthor: z.string().nullable(),
  thumbnailUrl: z.string().nullable(),
  mode: z.enum(["auto", "manual"]),
  clipLengthSec: z.number(),
  clipCount: z.number(),
  manualStartSec: z.number().nullable(),
  manualEndSec: z.number().nullable(),
  layout: layoutSchema,
  layoutSettings: z.string().nullable(),
  captions: z.boolean(),
  captionTemplate: captionTemplateSchema,
  captionSettings: z.string().nullable(),
  quality: z.enum(["data", "fast", "hd"]),
  hookTitle: z.string().nullable(),
  hookStyle: z.string(),
  hookTemplate: z.string().nullable(),
  hookSettings: z.string().nullable(),
  analyzed: z.boolean(),
  suggestedHook: z.string().nullable(),
  seoCaption: z.string().nullable(),
  watermark: z.string().nullable(),
  progressBar: z.boolean(),
  normalizeAudio: z.boolean(),
  audioMode: z.enum(AUDIO_MODES),
  audioSettings: z.string().nullable(),
  punchZoom: z.boolean(),
  stage: z.string().nullable(),
  progressPct: z.number(),
  sourceDurationSec: z.number().nullable(),
  isLive: z.boolean(),
  liveBackSec: z.number(),
  captionLang: z.string(),
  status: statusSchema,
  statusNote: z.string().nullable(),
  readyClips: z.number(),
  totalClips: z.number(),
  createdAt: z.string(),
  updatedAt: z.string(),
  startedAt: z.string().nullable(),
  finishedAt: z.string().nullable(),
});

const clipSchema = z.object({
  id: z.number(),
  jobId: z.number(),
  slotIndex: z.number(),
  title: z.string().nullable(),
  hook: z.string().nullable(),
  hookStyle: z.string(),
  hookTemplate: z.string().nullable(),
  hookSettings: z.string().nullable(),
  startSec: z.number().nullable(),
  endSec: z.number().nullable(),
  status: statusSchema,
  statusNote: z.string().nullable(),
  stage: z.string().nullable(),
  videoUrl: z.string().nullable(),
  videoSizeBytes: z.number().nullable(),
  coverUrl: z.string().nullable(),
  seoCaption: z.string().nullable(),
  captionText: z.string().nullable(),
  captionCues: z.string().nullable(),
  captionTemplate: captionTemplateSchema,
  captionSettings: z.string().nullable(),
  layout: layoutSchema,
  layoutSettings: z.string().nullable(),
  platform: z.enum(["youtube", "twitch", "kick", "upload"]),
  sourceTitle: z.string().nullable(),
  sourceUrl: z.string(),
  sourceDurationSec: z.number().nullable(),
  quality: z.enum(["data", "fast", "hd"]),
  captions: z.boolean(),
  audioMode: z.enum(AUDIO_MODES),
  audioSettings: z.string().nullable(),
  dubScript: z.string().nullable(),
  dubNote: z.string().nullable(),
  dubAudioUrl: z.string().nullable(),
  normalizeAudio: z.boolean(),
  watermark: z.string().nullable(),
  thumbnailUrl: z.string().nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
});

async function jobToClient(ctx: Ctx, job: JobRow, jobClips: ClipRow[]) {
  return {
    id: job.id,
    sourceUrl: job.sourceUrl,
    platform: job.platform,
    sourceKind: job.sourceKind,
    sourceTitle: job.sourceTitle,
    sourceAuthor: job.sourceAuthor,
    thumbnailUrl: job.thumbnailBlobKey
      ? await ctx.blobs.getUrl(job.thumbnailBlobKey).catch(() => null)
      : null,
    mode: job.mode,
    clipLengthSec: job.clipLengthSec,
    clipCount: job.clipCount,
    manualStartSec: job.manualStartSec,
    manualEndSec: job.manualEndSec,
    layout: job.layout,
    layoutSettings: job.layoutSettings,
    captions: job.captions,
    captionTemplate: job.captionTemplate,
    captionSettings: job.captionSettings,
    quality: job.quality,
    hookTitle: job.hookTitle,
    hookStyle: job.hookStyle,
    hookTemplate: job.hookTemplate,
    hookSettings: job.hookSettings,
    analyzed: job.analyzed,
    suggestedHook: job.suggestedHook,
    seoCaption: job.seoCaption,
    watermark: job.watermark,
    progressBar: job.progressBar,
    normalizeAudio: job.normalizeAudio,
    audioMode: job.audioMode,
    audioSettings: job.audioSettings,
    punchZoom: job.punchZoom,
    stage: job.stage,
    progressPct: job.progressPct,
    sourceDurationSec: job.sourceDurationSec,
    isLive: job.isLive,
    liveBackSec: job.liveBackSec,
    captionLang: job.captionLang,
    status: job.status,
    statusNote: job.statusNote,
    readyClips: jobClips.filter((c) => c.status === "ready").length,
    totalClips: jobClips.length,
    createdAt: job.createdAt.toISOString(),
    updatedAt: job.updatedAt.toISOString(),
    startedAt: job.startedAt ? job.startedAt.toISOString() : null,
    finishedAt: job.finishedAt ? job.finishedAt.toISOString() : null,
  };
}

async function clipToClient(ctx: Ctx, clip: ClipRow, job: JobRow | undefined) {
  return {
    id: clip.id,
    jobId: clip.jobId,
    slotIndex: clip.slotIndex,
    title: clip.title,
    hook: clip.hook,
    hookStyle: clip.hookStyle ?? job?.hookStyle ?? "banner",
    hookTemplate: clip.hookTemplate ?? job?.hookTemplate ?? null,
    hookSettings: clip.hookSettings ?? job?.hookSettings ?? null,
    startSec: clip.startSec,
    endSec: clip.endSec,
    status: clip.status,
    statusNote: clip.statusNote,
    stage: clip.stage,
    videoUrl: clip.videoBlobKey
      ? await ctx.blobs.getUrl(clip.videoBlobKey).catch(() => null)
      : null,
    videoSizeBytes: clip.videoSizeBytes,
    coverUrl: clip.coverBlobKey
      ? await ctx.blobs.getUrl(clip.coverBlobKey).catch(() => null)
      : null,
    seoCaption: clip.seoCaption,
    captionText: clip.captionText,
    captionCues: clip.captionCues,
    captionTemplate: clip.captionTemplate ?? job?.captionTemplate ?? "bold-yellow",
    captionSettings: clip.captionSettings ?? job?.captionSettings ?? null,
    layout: clip.layout ?? job?.layout ?? "face",
    layoutSettings: clip.layoutSettings ?? job?.layoutSettings ?? null,
    platform: job?.platform ?? ("youtube" as const),
    sourceTitle: job?.sourceTitle ?? null,
    sourceUrl: job?.sourceUrl ?? "",
    sourceDurationSec: job?.sourceDurationSec ?? null,
    quality: job?.quality ?? ("fast" as const),
    captions: job?.captions ?? true,
    audioMode: clip.audioMode ?? job?.audioMode ?? ("original" as const),
    audioSettings: clip.audioSettings ?? job?.audioSettings ?? null,
    dubScript: clip.dubScript,
    dubNote: clip.dubNote,
    dubAudioUrl: clip.dubAudioKey
      ? await ctx.blobs.getUrl(clip.dubAudioKey).catch(() => null)
      : null,
    normalizeAudio: job?.normalizeAudio ?? true,
    watermark: job?.watermark ?? null,
    thumbnailUrl: job?.thumbnailBlobKey
      ? await ctx.blobs.getUrl(job.thumbnailBlobKey).catch(() => null)
      : null,
    createdAt: clip.createdAt.toISOString(),
    updatedAt: clip.updatedAt.toISOString(),
  };
}

// ---------- link parsing (keep in sync with parseLink in App.tsx) ----------

type ParsedSource =
  | {
      ok: true;
      platform: "youtube" | "twitch" | "kick";
      kind: string;
      label: string;
      idLabel: string;
      normalizedUrl: string;
    }
  | { ok: false; error: string };

const LINK_RE =
  /(?:https?:\/\/)?(?:www\.|m\.)?(?:music\.youtube\.com|youtube-nocookie\.com|youtube\.com|youtu\.be|clips\.twitch\.tv|twitch\.tv|kick\.com)(?:\/[^\s<>"'()[\]{}]*)?/i;

function extractLinkCandidate(raw: string): string | null {
  const match = raw.match(LINK_RE);
  if (!match || match.index === undefined) return null;
  const before = match.index > 0 ? raw[match.index - 1] : "";
  if (before && /[A-Za-z0-9.-]/.test(before)) return null;
  let candidate = match[0].replace(/[.,;:!?]+$/, "");
  if (!/^https?:\/\//i.test(candidate)) candidate = `https://${candidate}`;
  return candidate;
}

const TWITCH_RESERVED = new Set([
  "directory", "videos", "clips", "settings", "login", "signup",
  "subscriptions", "following", "search", "downloads", "turbo", "prime",
  "wallet", "drops", "inventory", "friends", "messages", "popout",
  "embed", "moderation", "dashboard", "schedule", "collections",
]);
const KICK_RESERVED = new Set([
  "browse", "categories", "following", "search", "dashboard", "settings",
  "login", "signup", "subscriptions", "video", "videos", "clips", "chat",
]);

function parseSourceUrl(rawInput: string): ParsedSource {
  const raw = rawInput.trim();
  if (!raw)
    return { ok: false, error: "Paste a link first, or choose a video from your phone." };
  const candidate = extractLinkCandidate(raw);
  if (!candidate) {
    if (/https?:\/\/|www\.|\.[a-z]{2,}(\/|$)/i.test(raw))
      return {
        ok: false,
        error: "This is not a YouTube, Twitch or Kick link. Paste a link from one of those.",
      };
    return {
      ok: false,
      error:
        "That does not look like a link. In the YouTube/Twitch/Kick app, tap Share, then Copy link, and paste it here.",
    };
  }
  let url: URL;
  try {
    url = new URL(candidate);
  } catch {
    return { ok: false, error: "This link looks incomplete. Copy the full link and paste it again." };
  }
  const host = url.hostname.toLowerCase().replace(/^(www\.|m\.)/, "");
  const seg = url.pathname
    .split("/")
    .filter(Boolean)
    .map((s) => {
      try {
        return decodeURIComponent(s);
      } catch {
        return s;
      }
    });
  const first = seg[0] ?? "";
  const second = seg[1] ?? "";
  const third = seg[2] ?? "";

  if (
    host === "youtube.com" ||
    host === "youtu.be" ||
    host === "music.youtube.com" ||
    host === "youtube-nocookie.com"
  ) {
    let id = "";
    let kind = "video";
    let label = "YouTube video";
    if (host === "youtu.be") id = first;
    else if (first === "watch") id = url.searchParams.get("v") ?? "";
    else if (first === "live") {
      id = second;
      kind = "live";
      label = "YouTube live";
    } else if (first === "shorts") {
      id = second;
      kind = "short";
      label = "YouTube Short";
    } else if (first === "embed" || first === "v") id = second;
    else if (first === "clip") {
      id = second;
      kind = "clip";
      label = "YouTube clip";
    } else if (first === "playlist")
      return {
        ok: false,
        error: "This is a playlist link. Open one video from the playlist and paste its link.",
      };
    else
      return {
        ok: false,
        error: "This is a YouTube page link, not a video. Open the video, tap Share, then Copy link.",
      };
    if (!/^[A-Za-z0-9_-]{6,64}$/.test(id))
      return {
        ok: false,
        error: "No video ID found in this YouTube link. Open the video, tap Share, then Copy link and paste again.",
      };
    const normalizedUrl =
      kind === "live"
        ? `https://www.youtube.com/live/${id}`
        : kind === "short"
          ? `https://www.youtube.com/shorts/${id}`
          : kind === "clip"
            ? `https://www.youtube.com/clip/${id}`
            : `https://www.youtube.com/watch?v=${id}`;
    return { ok: true, platform: "youtube", kind, label, idLabel: `Video ID: ${id}`, normalizedUrl };
  }

  if (host === "twitch.tv" || host === "clips.twitch.tv") {
    if (host === "clips.twitch.tv") {
      if (!first) return { ok: false, error: "This Twitch clip link is incomplete. Open the clip and copy its link." };
      return {
        ok: true, platform: "twitch", kind: "clip", label: "Twitch clip",
        idLabel: `Clip: ${first}`, normalizedUrl: `https://clips.twitch.tv/${first}`,
      };
    }
    if (first === "videos") {
      if (!/^\d+$/.test(second))
        return { ok: false, error: "This Twitch VOD link is incomplete. Open the VOD and copy its link." };
      return {
        ok: true, platform: "twitch", kind: "vod", label: "Twitch VOD",
        idLabel: `VOD ID: ${second}`, normalizedUrl: `https://www.twitch.tv/videos/${second}`,
      };
    }
    if (second === "clip" && third)
      return {
        ok: true, platform: "twitch", kind: "clip", label: "Twitch clip",
        idLabel: `Channel: ${first}`, normalizedUrl: `https://www.twitch.tv/${first}/clip/${third}`,
      };
    if (second === "videos")
      return {
        ok: false,
        error: "This is the channel's full video list. Open one VOD and paste its link, or paste just the channel link.",
      };
    if (
      seg.length === 1 &&
      /^[A-Za-z0-9_]{3,25}$/.test(first) &&
      !TWITCH_RESERVED.has(first.toLowerCase())
    )
      return {
        ok: true, platform: "twitch", kind: "live", label: "Twitch live stream",
        idLabel: `Channel: ${first}`, normalizedUrl: `https://www.twitch.tv/${first}`,
      };
    return {
      ok: false,
      error: "This Twitch link does not look like a stream or VOD. Open the stream or VOD and copy its link.",
    };
  }

  if (host === "kick.com") {
    if (first === "video") {
      if (!/^[A-Za-z0-9-]{6,}$/.test(second))
        return { ok: false, error: "This Kick VOD link is incomplete. Open the VOD and copy its link." };
      return {
        ok: true, platform: "kick", kind: "vod", label: "Kick VOD",
        idLabel: `VOD ID: ${second}`, normalizedUrl: `https://kick.com/video/${second}`,
      };
    }
    if (second === "videos" && third)
      return {
        ok: true, platform: "kick", kind: "vod", label: "Kick VOD",
        idLabel: `Channel: ${first}`, normalizedUrl: `https://kick.com/${first}/videos/${third}`,
      };
    if (second === "videos")
      return {
        ok: false,
        error: "This is the channel's full video list. Open one VOD and paste its link, or paste just the channel link.",
      };
    if (second === "clips" && third)
      return {
        ok: true, platform: "kick", kind: "clip", label: "Kick clip",
        idLabel: `Channel: ${first}`, normalizedUrl: `https://kick.com/${first}/clips/${third}`,
      };
    if (
      seg.length === 1 &&
      /^[A-Za-z0-9_-]{3,30}$/.test(first) &&
      !KICK_RESERVED.has(first.toLowerCase())
    )
      return {
        ok: true, platform: "kick", kind: "live", label: "Kick live stream",
        idLabel: `Channel: ${first}`, normalizedUrl: `https://kick.com/${first}`,
      };
    return {
      ok: false,
      error: "This Kick link does not look like a stream or VOD. Open the stream or VOD and copy its link.",
    };
  }

  return {
    ok: false,
    error: "Only YouTube, Twitch and Kick links work right now. Paste one of those, or upload a video from your phone.",
  };
}

// ---------- shared settings ----------

const settingsShape = {
  mode: z.enum(["auto", "manual"]),
  clipLengthSec: z.number().int().min(15).max(90).default(45),
  clipCount: z.number().int().min(1).max(5).default(3),
  manualStartSec: z.number().int().min(0).max(86400).optional(),
  manualEndSec: z.number().int().min(1).max(86400).optional(),
  layout: layoutSchema.default("gaming_pro"),
  layoutSettings: z.string().max(4000).optional(),
  captions: z.boolean().default(true),
  captionTemplate: captionTemplateSchema.default("bold-yellow"),
  captionSettings: z.string().max(2000).optional(),
  quality: z.enum(["data", "fast", "hd"]).default("fast"),
  ranges: z
    .array(
      z.object({
        startSec: z.number().int().min(0).max(86400),
        endSec: z.number().int().min(1).max(86400),
      }),
    )
    .max(5)
    .optional(),
  liveBackSec: z.number().int().min(0).max(3600).default(0),
  captionLang: z.enum(["auto", "english", "hindi", "hinglish"]).default("auto"),
  hookTitle: z.string().trim().max(80).optional(),
  hookStyle: z.enum(["banner", "lime", "minimal", "none"]).default("banner"),
  hookTemplate: captionTemplateSchema.nullable().optional(),
  hookSettings: z.string().max(2000).nullable().optional(),
  watermark: z.string().trim().max(40).optional(),
  progressBar: z.boolean().default(false),
  normalizeAudio: z.boolean().default(true),
  audioMode: z.enum(AUDIO_MODES).default("original"),
  audioSettings: z.string().max(1000).optional(),
  dubScript: z.string().max(20000).optional(),
  punchZoom: z.boolean().default(false),
};

type ClipSettings = {
  mode: "auto" | "manual";
  clipLengthSec: number;
  clipCount: number;
  manualStartSec?: number;
  manualEndSec?: number;
  layout: Layout;
  layoutSettings?: string;
  captions: boolean;
  captionTemplate: (typeof CAPTION_TEMPLATES)[number];
  captionSettings?: string;
  quality: "data" | "fast" | "hd";
  ranges?: { startSec: number; endSec: number }[];
  liveBackSec: number;
  captionLang: string;
  hookTitle?: string;
  hookStyle: string;
  hookTemplate?: string | null;
  hookSettings?: string | null;
  watermark?: string;
  progressBar: boolean;
  normalizeAudio: boolean;
  audioMode: AudioMode;
  audioSettings?: string;
  dubScript?: string;
  punchZoom: boolean;
};

function resolveSettings(
  args: ClipSettings,
): { clipCount: number; clipLengthSec: number } | { error: string } {
  if (args.ranges && args.ranges.length > 0) {
    for (const r of args.ranges) {
      if (r.endSec <= r.startSec || r.endSec - r.startSec < 5 || r.endSec - r.startSec > 180)
        return { error: "Each picked clip must be between 5 seconds and 3 minutes." };
    }
    const first = args.ranges[0]!;
    return { clipCount: args.ranges.length, clipLengthSec: first.endSec - first.startSec };
  }
  if (args.mode !== "manual")
    return { clipCount: args.clipCount, clipLengthSec: args.clipLengthSec };
  const start = args.manualStartSec;
  const end = args.manualEndSec;
  if (start === undefined || end === undefined || end <= start)
    return { error: "In manual mode, give a valid start and end time (end must be after start)." };
  if (end - start < 5 || end - start > 180)
    return { error: "Keep the clip between 5 seconds and 3 minutes. 30-60s works best for Shorts." };
  return { clipCount: 1, clipLengthSec: end - start };
}

function decodeBase64(input: string): Uint8Array | null {
  try {
    const binary = atob(input.replace(/^data:[^;]+;base64,/, ""));
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    return bytes;
  } catch {
    return null;
  }
}

function encodeBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk)
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  return btoa(binary);
}

function cacheDir(ctx: Ctx): string {
  // The space dir is read-only for the privileged subprocess and /tmp does
  // not persist between privileged calls, so the segment/part cache lives
  // under the user's home cache. Rendered clips themselves are in blobs.
  return `/home/hatch/.cache/clipkaro-${ctx.slug}`;
}

// Fetch an image's bytes so the client renders owned data, never a remote
// CDN URL (signed/expiring thumbnail links break from the app origin).
async function fetchImageBase64(
  url: string | null,
  timeoutMs = 4000,
): Promise<{ base64: string; mimeType: string } | null> {
  if (!url || !/^https?:\/\//i.test(url)) return null;
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
    if (!res.ok) return null;
    const type = (res.headers.get("content-type") ?? "image/jpeg").split(";")[0]!.trim();
    if (!type.startsWith("image/")) return null;
    const bytes = new Uint8Array(await res.arrayBuffer());
    if (bytes.length === 0 || bytes.length > 100 * 1024) return null;
    return { base64: encodeBase64(bytes), mimeType: type };
  } catch {
    return null;
  }
}

async function fetchThumbnail(
  ctx: Ctx,
  url: string | null,
): Promise<string | null> {
  if (!url) return null;
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(8000) });
    if (!res.ok) return null;
    const type = res.headers.get("content-type") ?? "image/jpeg";
    if (!type.startsWith("image/")) return null;
    const bytes = new Uint8Array(await res.arrayBuffer());
    if (bytes.length === 0 || bytes.length > 4 * 1024 * 1024) return null;
    const key = `thumbs/${crypto.randomUUID()}.jpg`;
    await ctx.blobs.put(key, bytes, { contentType: type });
    return key;
  } catch {
    return null;
  }
}

async function suggestHookAndCaption(
  ctx: Ctx,
  input: { title: string | null; author: string | null; userHook: string | null },
): Promise<{ hook: string | null; caption: string | null }> {
  if (!input.title && !input.userHook) return { hook: null, caption: null };
  try {
    const out = await ctx.inference.complete(
      [
        "A vertical 9:16 short clip is being made from a long video.",
        input.title ? `Video title: "${input.title}"` : "",
        input.author ? `Creator: ${input.author}` : "",
        input.userHook ? `Hook given by the user: "${input.userHook}"` : "",
        "Write: (1) a short punchy hook title in English, max 7 words, shown as big text on the clip; (2) a copy-paste ready SEO caption in English for an Indian audience: 2-3 short lines, one engagement question, and exactly 5 relevant hashtags at the end. Do not invent anything that is not in the title.",
      ]
        .filter(Boolean)
        .join("\n"),
      {
        schema: z.object({ hook: z.string(), caption: z.string() }),
        timeout_secs: 25,
      },
    );
    return { hook: out.hook.trim() || null, caption: out.caption.trim() || null };
  } catch {
    return { hook: null, caption: null };
  }
}

// ---------- job creation ----------

const createJobResponse = z.object({
  ok: z.boolean(),
  jobId: z.number().nullable(),
  error: z.string().nullable(),
});

interface JobInsertInput {
  platform: JobRow["platform"];
  sourceKind: string;
  sourceUrl: string;
  sourceTitle: string | null;
  sourceBlobKey: string | null;
  sourceCachePath: string | null;
  sourceDurationSec: number | null;
  settings: ClipSettings;
  clipCount: number;
  clipLengthSec: number;
  deviceId: string;
}

async function insertJob(ctx: Ctx, input: JobInsertInput): Promise<JobRow> {
  const db = ctx.db<typeof schema>();
  const args = input.settings;
  const hookTitle = args.hookTitle?.trim() ? args.hookTitle.trim() : null;
  const [job] = await db
    .insert(schema.jobs)
    .values({
      deviceId: input.deviceId,
      accessToken: crypto.randomUUID(),
      sourceUrl: input.sourceUrl,
      platform: input.platform,
      sourceKind: input.sourceKind,
      sourceTitle: input.sourceTitle,
      sourceAuthor: null,
      thumbnailBlobKey: null,
      sourceBlobKey: input.sourceBlobKey,
      sourceCachePath: input.sourceCachePath,
      sourceDurationSec: input.sourceDurationSec,
      mode: args.mode,
      clipLengthSec: input.clipLengthSec,
      clipCount: input.clipCount,
      manualStartSec: args.mode === "manual" ? (args.manualStartSec ?? null) : null,
      manualEndSec: args.mode === "manual" ? (args.manualEndSec ?? null) : null,
      layout: args.layout,
      layoutSettings: args.layoutSettings ?? null,
      captions: args.captions,
      captionTemplate: args.captionTemplate,
      captionSettings: args.captionSettings ?? null,
      quality: args.quality,
      liveBackSec: args.liveBackSec ?? 0,
      captionLang: args.captionLang ?? "auto",
      hookTitle,
      hookStyle: args.hookStyle,
      hookTemplate: args.hookTemplate ?? null,
      hookSettings: args.hookSettings ?? null,
      watermark: args.watermark?.trim() ? args.watermark.trim() : null,
      progressBar: args.progressBar,
      normalizeAudio: args.normalizeAudio,
      audioMode: args.audioMode ?? "original",
      audioSettings: args.audioSettings ?? null,
      punchZoom: args.punchZoom,
      stage: "Queued",
      progressPct: 0,
      status: "queued",
      statusNote: "Job created. Processing is starting now.",
    })
    .returning();
  if (!job) throw new Error("The job could not be saved. Please try again.");
  const slots = Array.from({ length: input.clipCount }, (_, i) => {
    const range = args.ranges?.[i];
    return {
      jobId: job.id,
      slotIndex: i,
      title: null,
      hook: hookTitle,
      startSec: range
        ? range.startSec
        : args.mode === "manual"
          ? (args.manualStartSec ?? null)
          : null,
      endSec: range
        ? range.endSec
        : args.mode === "manual"
          ? (args.manualEndSec ?? null)
          : null,
      status: "queued" as const,
      stage: "Queued",
      dubScript: i === 0 ? (args.dubScript ?? null) : null,
    };
  });
  await db.insert(schema.clips).values(slots);
  ctx.invalidateQueries();
  return job;
}

// ---------- best-moments scoring (real signals only) ----------

interface Cue {
  start: number;
  end: number;
  text: string;
}
interface Moment {
  start: number;
  end: number;
  title: string | null;
}

function pickMoments(input: {
  durationSec: number;
  clipLengthSec: number;
  count: number;
  heatmap: { start: number; end: number; value: number }[];
  chapters: { start: number; title: string }[];
  cues: Cue[];
}): Moment[] {
  const { durationSec, clipLengthSec, count } = input;
  const len = Math.min(clipLengthSec, Math.max(10, durationSec));
  const latestStart = Math.max(0, durationSec - len);
  const introSkip = Math.min(30, durationSec * 0.03);

  const scoreAt = (start: number): number => {
    const end = start + len;
    let score = 0;
    // Most-replayed heatmap (YouTube) is the strongest real signal.
    let heat = 0;
    let heatSpan = 0;
    for (const h of input.heatmap) {
      const overlap = Math.min(end, h.end) - Math.max(start, h.start);
      if (overlap > 0) {
        heat += h.value * overlap;
        heatSpan += overlap;
      }
    }
    if (heatSpan > 0) score += (heat / heatSpan) * 100;
    // Speech density from real captions.
    let words = 0;
    for (const cue of input.cues) {
      if (cue.end >= start && cue.start <= end)
        words += cue.text.split(/\s+/).length;
    }
    score += Math.min(30, words / Math.max(1, len) * 8);
    // Chapter starts often mark a new topic/hook.
    for (const ch of input.chapters) {
      if (Math.abs(ch.start - start) < 8) score += 12;
    }
    // Slight preference for earlier moments (hooks usually come early).
    score += Math.max(0, 6 - (start / Math.max(1, durationSec)) * 6);
    return score;
  };

  const candidates: { start: number; score: number }[] = [];
  const step = Math.max(5, Math.floor(len / 6));
  for (let s = introSkip; s <= latestStart; s += step)
    candidates.push({ start: Math.round(s), score: scoreAt(s) });
  if (candidates.length === 0) candidates.push({ start: 0, score: 0 });
  candidates.sort((a, b) => b.score - a.score);

  const picked: Moment[] = [];
  for (const cand of candidates) {
    if (picked.length >= count) break;
    const overlaps = picked.some(
      (p) => cand.start < p.end && cand.start + len > p.start,
    );
    if (overlaps) continue;
    const chapter = [...input.chapters]
      .reverse()
      .find((c) => c.start <= cand.start + 5);
    const firstCue = input.cues.find(
      (c) => c.start >= cand.start && c.start < cand.start + len,
    );
    picked.push({
      start: cand.start,
      end: Math.min(durationSec, cand.start + len),
      title: chapter?.title || (firstCue ? firstCue.text.slice(0, 80) : null),
    });
  }
  // Short source: fill remaining slots with non-overlapping windows if any.
  if (picked.length < count && durationSec >= len * 2) {
    for (let s = 0; s <= latestStart && picked.length < count; s += len) {
      if (!picked.some((p) => s < p.end && s + len > p.start))
        picked.push({ start: s, end: s + len, title: null });
    }
  }
  return picked;
}

function cuesForRange(cues: Cue[], start: number, end: number): Cue[] {
  const mapped = cues
    .filter((c) => c.end > start && c.start < end)
    .map((c) => ({
      start: Math.max(0, c.start - start),
      end: Math.min(end - start, c.end - start),
      text: c.text,
    }))
    .filter((c) => c.end > c.start)
    .sort((a, b) => a.start - b.start);
  // A cue that started before the clip and the first in-clip cue both map
  // to start 0; clamp overlaps so two captions never stack on screen.
  for (let i = 0; i < mapped.length - 1; i++) {
    const next = mapped[i + 1]!;
    if (mapped[i]!.end > next.start) mapped[i]!.end = next.start;
  }
  return mapped.filter((c) => c.end > c.start + 0.05);
}

// ---------- processing pipeline (step machine) ----------
//
// The action runtime has a ~30s wall-clock budget per call, so rendering is
// a step machine driven by the client: each processStep call does ONE unit
// of work (analyze / download a 10-15s chunk / render one part / join parts)
// and returns whether more work remains. The client loops until done; if the
// app closes mid-job, the next open resumes from the saved state. Clips are
// saved progressively as each one finishes.

// 20s parts: fewer download/render round trips and a smaller join than
// 15s parts, still comfortably inside the action time budget.
const PART_SEC = { data: 10, fast: 10, hd: 10 } as const;

async function setJobProgress(
  ctx: Ctx,
  jobId: number,
  stage: string,
  progressPct: number,
  note?: string,
): Promise<void> {
  const db = ctx.db<typeof schema>();
  await db
    .update(schema.jobs)
    .set({
      stage,
      progressPct: Math.round(Math.min(100, Math.max(0, progressPct))),
      ...(note ? { statusNote: note } : {}),
      updatedAt: new Date(),
    })
    .where(eq(schema.jobs.id, jobId));
  ctx.invalidateQueries();
}

async function isCancelled(ctx: Ctx, jobId: number): Promise<boolean> {
  const db = ctx.db<typeof schema>();
  const [job] = await db.select().from(schema.jobs).where(eq(schema.jobs.id, jobId));
  return job?.status === "failed" && (job.statusNote ?? "").startsWith("Cancelled");
}

async function recomputeJobStatus(ctx: Ctx, jobId: number): Promise<boolean> {
  const db = ctx.db<typeof schema>();
  const [job] = await db.select().from(schema.jobs).where(eq(schema.jobs.id, jobId));
  if (!job) return true;
  if (await isCancelled(ctx, jobId)) return true;
  const jobClips = await db
    .select()
    .from(schema.clips)
    .where(eq(schema.clips.jobId, jobId));
  if (jobClips.length === 0) return true;
  const ready = jobClips.filter((c) => c.status === "ready").length;
  const attention = jobClips.filter(
    (c) => c.status === "needs_attention" || c.status === "failed",
  ).length;
  const elapsed =
    job.startedAt != null
      ? Math.max(1, Math.round((Date.now() - job.startedAt.getTime()) / 1000))
      : null;
  const elapsedText = elapsed
    ? ` Finished in ${elapsed >= 60 ? `${Math.floor(elapsed / 60)}m ${elapsed % 60}s` : `${elapsed}s`}.`
    : "";
  let status: Status | null = null;
  let note: string | null = null;
  let stage: string | null = null;
  if (ready === jobClips.length) {
    status = "ready";
    stage = "Ready";
    note = `${ready} clip${ready === 1 ? " is" : "s are"} ready. Play or download from My clips.${elapsedText}`;
  } else if (ready > 0 && ready + attention === jobClips.length) {
    status = "needs_attention";
    stage = "Partly ready";
    note = `${ready}/${jobClips.length} clips are ready. The rest hit a problem. Tap Retry to try the remaining clips again.${elapsedText}`;
  } else if (attention === jobClips.length) {
    status = "needs_attention";
    stage = "Needs attention";
    note = "The clips could not be made. Check the reason below, then tap Retry or try another link.";
  }
  if (status) {
    await db
      .update(schema.jobs)
      .set({
        status,
        statusNote: note,
        stage,
        progressPct: status === "ready" ? 100 : job.progressPct,
        finishedAt: new Date(),
        updatedAt: new Date(),
      })
      .where(eq(schema.jobs.id, jobId));
    ctx.invalidateQueries();
    return true;
  }
  return false;
}

function parseStringArray(raw: string | null): string[] {
  if (!raw) return [];
  try {
    const data = JSON.parse(raw) as unknown;
    return Array.isArray(data) ? data.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
}

function clipCues(clip: ClipRow): Cue[] {
  const start = clip.startSec ?? 0;
  const end = clip.endSec ?? start + 45;
  let timed: Cue[] = [];
  try {
    timed = clip.captionCues ? (JSON.parse(clip.captionCues) as Cue[]) : [];
  } catch {
    timed = [];
  }
  // Clamp overlaps (older stored cues can overlap by seconds).
  timed = timed
    .filter((c) => c.text?.trim() && c.end > c.start)
    .sort((a, b) => a.start - b.start);
  for (let i = 0; i < timed.length - 1; i++) {
    const next = timed[i + 1]!;
    if (timed[i]!.end > next.start) timed[i]!.end = next.start;
  }
  timed = timed.filter((c) => c.end > c.start + 0.05);
  if (clip.captionText && clip.captionText.trim()) {
    const lines = clip.captionText
      .split("\n")
      .map((l) => l.trim())
      .filter(Boolean);
    // captionText is prefilled from the timed cues for editing. Only when
    // the user actually changed the words do the edited lines replace the
    // timed cues (spread evenly); otherwise captions stay synced to speech.
    const generated = timed.map((c) => c.text.trim()).join("\n");
    const edited = lines.join("\n") !== generated;
    if (lines.length > 0 && (timed.length === 0 || edited)) {
      const dur = end - start;
      return lines.map((text, i) => ({
        start: (dur * i) / lines.length,
        end: (dur * (i + 1)) / lines.length,
        text,
      }));
    }
  }
  return timed;
}


// ---------- audio / AI voice dub ----------

interface AudioSettings {
  gender: "male" | "female";
  speed: number; // 0.8 - 1.2
  voiceVol: number; // percent
  bgVol: number; // percent, original under the dub
  muteOriginal: boolean;
  originalVol: number; // percent, original mode
  mute: boolean;
  censor: boolean;
}

const DEFAULT_AUDIO: AudioSettings = {
  gender: "male",
  speed: 1,
  voiceVol: 100,
  bgVol: 18,
  muteOriginal: false,
  originalVol: 100,
  mute: false,
  censor: false,
};

function parseAudioSettings(raw: string | null | undefined): AudioSettings {
  if (!raw) return { ...DEFAULT_AUDIO };
  try {
    const d = JSON.parse(raw) as Partial<AudioSettings>;
    const num = (v: unknown, lo: number, hi: number, fallback: number) =>
      typeof v === "number" && Number.isFinite(v)
        ? Math.min(hi, Math.max(lo, v))
        : fallback;
    return {
      gender: d.gender === "female" ? "female" : "male",
      speed: num(d.speed, 0.8, 1.2, 1),
      voiceVol: num(d.voiceVol, 0, 150, 100),
      bgVol: num(d.bgVol, 0, 100, 18),
      muteOriginal: d.muteOriginal === true,
      originalVol: num(d.originalVol, 0, 150, 100),
      mute: d.mute === true,
      censor: d.censor === true,
    };
  } catch {
    return { ...DEFAULT_AUDIO };
  }
}

function effectiveAudio(
  job: JobRow,
  clip: ClipRow,
): { mode: AudioMode; settings: AudioSettings } {
  return {
    mode: clip.audioMode ?? job.audioMode ?? "original",
    settings: parseAudioSettings(clip.audioSettings ?? job.audioSettings),
  };
}

function hashText(raw: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let i = 0; i < raw.length; i++) {
    h1 = Math.imul(h1 ^ raw.charCodeAt(i), 0x01000193) >>> 0;
    h2 = Math.imul(h2 + raw.charCodeAt(i), 31) >>> 0;
  }
  return `${h1.toString(16)}${h2.toString(16)}`;
}

const NO_SPEECH_NOTE =
  "No speech found in this clip — Hindi/English voice needs spoken words, so the original audio was used. Add caption lines in Fix captions and export again to dub it.";

// Caption cues are 1-3s fragments; a dub line should be a spoken
// phrase. Merge neighbouring cues until the line is long enough or
// ends a sentence, keeping real start/end timings.
function mergeCuesToLines(cues: Cue[]): Cue[] {
  const clean = cues
    .map((c) => ({
      start: c.start,
      end: c.end,
      text: c.text
        .replace(/\[[^\]]*\]/g, " ")
        .replace(/\((?:music|laughter|applause|inaudible)[^)]*\)/gi, " ")
        .replace(/\s+/g, " ")
        .trim(),
    }))
    .filter((c) => c.text.length > 1 && c.end > c.start);
  const lines: Cue[] = [];
  for (const cue of clean) {
    const prev = lines[lines.length - 1];
    const gap = prev ? cue.start - prev.end : Infinity;
    const prevDur = prev ? prev.end - prev.start : 0;
    const prevEndsSentence = prev ? /[.!?।]$/.test(prev.text) : true;
    if (
      prev &&
      gap < 0.9 &&
      prevDur < 4.5 &&
      !prevEndsSentence &&
      prev.text.length + cue.text.length < 170
    ) {
      prev.text = `${prev.text} ${cue.text}`;
      prev.end = cue.end;
    } else {
      lines.push({ ...cue });
    }
  }
  return lines.slice(0, 40);
}

function parseDubScript(raw: string | null | undefined): Cue[] {
  if (!raw) return [];
  try {
    const data = JSON.parse(raw) as Cue[];
    return Array.isArray(data)
      ? data
          .filter((c) => c && typeof c.text === "string" && c.text.trim() && c.end > c.start)
          .map((c) => ({
            start: Math.max(0, c.start),
            end: c.end,
            text: c.text.trim().slice(0, 320),
          }))
          .sort((a, b) => a.start - b.start)
          .slice(0, 40)
      : [];
  } catch {
    return [];
  }
}

// Translate spoken lines into the dub language. Hindi script already
// in Devanagari is used as-is; everything else goes through inference
// (Hinglish Roman Hindi -> English, English -> Hindi, etc.).
async function translateLines(
  ctx: Ctx,
  lines: Cue[],
  target: "hindi" | "english",
  censor: boolean,
): Promise<Cue[]> {
  const joined = lines.map((l) => l.text).join(" ");
  const devanagari = (joined.match(/[\u0900-\u097F]/g) ?? []).length;
  const letters = (joined.match(/[A-Za-z\u0900-\u097F]/g) ?? []).length || 1;
  if (target === "hindi" && devanagari / letters > 0.5 && !censor) return lines;
  const out = await ctx.inference.complete(
    [
      `Translate each numbered spoken line into ${target === "hindi" ? "natural spoken Hindi written in Devanagari script" : "natural spoken English"} for a voiceover dub of a short video clip.`,
      "Rules: keep the same meaning, excitement and tone; keep names, numbers and game terms as they are; keep each line about the same length as the original so it fits the same timing; write it the way a person speaks, not textbook language.",
      censor
        ? "Censor swear words by replacing them with a mild word."
        : "Keep the original tone, including slang.",
      `Return exactly ${lines.length} lines, in the same order, one translation per input line.`,
      ...lines.map((l, i) => `${i + 1}. ${l.text}`),
    ].join("\n"),
    {
      schema: z.object({ lines: z.array(z.string()) }),
      timeout_secs: 25,
    },
  );
  if (out.lines.length !== lines.length)
    throw new Error("The translation came back incomplete. Please try again.");
  return lines.map((l, i) => ({ ...l, text: (out.lines[i] ?? l.text).trim() || l.text }));
}

function dubKeyFor(
  mode: AudioMode,
  settings: AudioSettings,
  script: Cue[],
  durationSec: number,
): string {
  return hashText(
    JSON.stringify([
      mode,
      settings.gender,
      settings.speed,
      Math.round(durationSec),
      script.map((l) => [Math.round(l.start * 10), Math.round(l.end * 10), l.text]),
    ]),
  );
}

interface DubResult {
  ok: boolean;
  noSpeech: boolean;
  note: string;
  script: Cue[];
  audioKey: string | null;
  audioBase64: string | null;
  genMs: number;
  cached: boolean;
}

// Generate (or reuse) the voice track for one clip. Script comes from
// the user's edited lines first, then the stored dub script, then a
// fresh translation of the clip's caption cues (fetching the source
// caption track if the clip has none yet).
async function ensureDub(
  ctx: Ctx,
  job: JobRow,
  clip: ClipRow,
  opts: {
    mode: AudioMode;
    settings: AudioSettings;
    scriptOverride?: Cue[];
    translateOnly?: boolean;
  },
): Promise<DubResult> {
  const db = ctx.db<typeof schema>();
  const duration = Math.max(
    1,
    (clip.endSec ?? (clip.startSec ?? 0) + 45) - (clip.startSec ?? 0),
  );
  let script = opts.scriptOverride?.length
    ? opts.scriptOverride
    : parseDubScript(clip.dubScript);
  // A stored script for the other language must not be reused: it is
  // only valid when the clip's saved mode matches the requested mode.
  if (!opts.scriptOverride?.length && script.length > 0 && clip.audioMode && clip.audioMode !== opts.mode)
    script = [];
  if (script.length === 0) {
    let cues = clipCues(clip);
    if (cues.length === 0 && job.platform !== "upload") {
      try {
        const info = await ctx.executePrivileged(clipEngine.analyzeSource, {
          url: job.sourceUrl,
          cacheDir: cacheDir(ctx),
          quality: "data",
          captionLang: "auto",
          captionsOn: true,
        });
        if (info.ok) {
          cues = cuesForRange(info.cues, clip.startSec ?? 0, clip.endSec ?? duration);
          if (cues.length > 0 && !clip.captionCues) {
            await db
              .update(schema.clips)
              .set({
                captionCues: JSON.stringify(cues),
                captionText: cues.map((c) => c.text).join("\n"),
                updatedAt: new Date(),
              })
              .where(eq(schema.clips.id, clip.id));
          }
        }
      } catch {
        // fall through to the honest no-speech result
      }
    }
    const spoken = mergeCuesToLines(cues);
    if (spoken.length === 0) {
      await db
        .update(schema.clips)
        .set({ dubNote: NO_SPEECH_NOTE, updatedAt: new Date() })
        .where(eq(schema.clips.id, clip.id));
      ctx.invalidateQueries();
      return { ok: false, noSpeech: true, note: NO_SPEECH_NOTE, script: [], audioKey: null, audioBase64: null, genMs: 0, cached: false };
    }
    script = await translateLines(
      ctx,
      spoken,
      opts.mode === "hindi" ? "hindi" : "english",
      opts.settings.censor,
    );
    await db
      .update(schema.clips)
      .set({
        dubScript: JSON.stringify(script),
        audioMode: opts.mode,
        audioSettings: JSON.stringify(opts.settings),
        updatedAt: new Date(),
      })
      .where(eq(schema.clips.id, clip.id));
    if (opts.translateOnly) {
      ctx.invalidateQueries();
      return { ok: true, noSpeech: false, note: "Script ready.", script, audioKey: null, audioBase64: null, genMs: 0, cached: false };
    }
  } else if (opts.scriptOverride?.length) {
    await db
      .update(schema.clips)
      .set({
        dubScript: JSON.stringify(script),
        audioMode: opts.mode,
        audioSettings: JSON.stringify(opts.settings),
        updatedAt: new Date(),
      })
      .where(eq(schema.clips.id, clip.id));
  }
  const key = dubKeyFor(opts.mode, opts.settings, script, duration);
  const cacheKey = hashText(
    `${job.platform === "upload" ? `job${job.id}` : job.sourceUrl}|${clip.startSec ?? 0}|${clip.endSec ?? 0}|${key}`,
  );
  if (clip.dubKey === key && clip.dubAudioKey) {
    const [row] = await db
      .select()
      .from(schema.dubCache)
      .where(eq(schema.dubCache.cacheKey, cacheKey));
    return { ok: true, noSpeech: false, note: "Voice ready (saved).", script, audioKey: clip.dubAudioKey, audioBase64: row?.audioBase64 ?? null, genMs: 0, cached: true };
  }
  const [cachedRow] = await db
    .select()
    .from(schema.dubCache)
    .where(eq(schema.dubCache.cacheKey, cacheKey));
  if (cachedRow) {
    await db
      .update(schema.clips)
      .set({
        dubScript: JSON.stringify(script),
        dubAudioKey: cachedRow.audioBlobKey,
        dubKey: key,
        dubNote: `${opts.mode === "hindi" ? "Hindi" : "English"} ${opts.settings.gender} voice mixed in${opts.settings.muteOriginal ? " (original muted)" : `, original sound at ${opts.settings.bgVol}%`}.`,
        updatedAt: new Date(),
      })
      .where(eq(schema.clips.id, clip.id));
    ctx.invalidateQueries();
    return { ok: true, noSpeech: false, note: "Voice ready (saved).", script, audioKey: cachedRow.audioBlobKey, audioBase64: cachedRow.audioBase64, genMs: cachedRow.genMs, cached: true };
  }
  const res = await ctx.executePrivileged(clipEngine.dubVoice, {
    lines: script,
    lang: opts.mode === "hindi" ? "hi" : "en",
    gender: opts.settings.gender,
    speed: opts.settings.speed,
    durationSec: duration,
    cacheDir: cacheDir(ctx),
  });
  if (!res.ok || !res.base64) {
    throw new Error(res.error ?? "Voice generation failed. Tap Retry.");
  }
  const bytes = decodeBase64(res.base64);
  if (!bytes || bytes.length < 1024)
    throw new Error("The generated voice was empty. Tap Retry.");
  const audioKey = `dub/${clip.id}-${key}.mp3`;
  await ctx.blobs.put(audioKey, bytes, { contentType: "audio/mpeg", public: true });
  await db
    .insert(schema.dubCache)
    .values({
      cacheKey,
      script: JSON.stringify(script),
      audioBlobKey: audioKey,
      audioBase64: bytes.length <= 1200000 ? res.base64 : null,
      genMs: res.genMs,
    })
    .catch(() => undefined);
  await db
    .update(schema.clips)
    .set({
      dubScript: JSON.stringify(script),
      dubAudioKey: audioKey,
      dubKey: key,
      dubNote: `${opts.mode === "hindi" ? "Hindi" : "English"} ${opts.settings.gender} voice mixed in${opts.settings.muteOriginal ? " (original muted)" : `, original sound at ${opts.settings.bgVol}%`}. Voice generated in ${Math.max(1, Math.round(res.genMs / 1000))}s.`,
      updatedAt: new Date(),
    })
    .where(eq(schema.clips.id, clip.id));
  ctx.invalidateQueries();
  return {
    ok: true,
    noSpeech: false,
    note: `${opts.mode === "hindi" ? "Hindi" : "English"} voice ready in ${Math.max(1, Math.round(res.genMs / 1000))}s.`,
    script,
    audioKey,
    audioBase64: bytes.length <= 1200000 ? res.base64 : null,
    genMs: res.genMs,
    cached: false,
  };
}

// Burned captions follow the dub language by default: when the user
// left caption language on Auto and picked a dub, the dub script lines
// are the captions. An explicit caption language keeps source captions.
function renderCues(
  job: JobRow,
  clip: ClipRow,
  mode: AudioMode,
  script: Cue[],
): Cue[] {
  if (
    mode !== "original" &&
    script.length > 0 &&
    (job.captionLang === "auto" || clip.audioMode === mode)
  )
    return script;
  return clipCues(clip);
}

interface StepResult {
  ok: boolean;
  done: boolean;
  note: string;
  // Rendered part bytes travel back to the client, which holds them and
  // sends them to joinClip. The privileged filesystem does not persist
  // between calls and blob bytes cannot be read back server-side, so the
  // client is the part cache. If the app closes mid-clip, partsDone is
  // rewound to what the client actually holds and those parts re-render.
  partBase64: string | null;
  partIndex: number;
  clipId: number;
  needsJoin: boolean;
}

function step(
  partial: Partial<StepResult> & { ok: boolean; done: boolean; note: string },
): StepResult {
  return {
    partBase64: null,
    partIndex: -1,
    clipId: 0,
    needsJoin: false,
    ...partial,
  };
}

function friendlyError(raw: string | null | undefined): string {
  const msg = (raw ?? "").trim();
  if (!msg) return "Something went wrong while making this clip.";
  if (/wall-clock|timed? ?out|timeout/i.test(msg))
    return "The stream took too long to answer (it may be throttling).";
  if (/403|forbidden/i.test(msg))
    return "The platform refused the download just now (403).";
  if (/privileged|executor/i.test(msg))
    return "The clip engine was busy and could not finish in time.";
  return msg.length > 220 ? `${msg.slice(0, 220)}...` : msg;
}

async function failClip(
  ctx: Ctx,
  clipId: number,
  note: string,
): Promise<void> {
  const db = ctx.db<typeof schema>();
  await db
    .update(schema.clips)
    .set({
      status: "needs_attention",
      stage: "Needs attention",
      statusNote: note,
      updatedAt: new Date(),
    })
    .where(eq(schema.clips.id, clipId));
  ctx.invalidateQueries();
}

// Hand one clip to the background agent. This is the guarantee path: when
// the in-app engine cannot finish (engine bootstrap, repeated 403/throttle,
// join failure), the clip still gets made instead of erroring out.
async function spawnAgentRenderInternal(
  ctx: Ctx,
  clipId: number,
): Promise<{ ok: boolean; note: string }> {
  const db = ctx.db<typeof schema>();
  const [clip] = await db.select().from(schema.clips).where(eq(schema.clips.id, clipId));
  if (!clip) return { ok: false, note: "Clip not found." };
  if (clip.status === "ready" && clip.videoBlobKey)
    return { ok: true, note: "Clip already ready." };
  const [job] = await db.select().from(schema.jobs).where(eq(schema.jobs.id, clip.jobId));
  if (!job) return { ok: false, note: "Job not found." };
  const dims = job.quality === "hd" ? "1080x1920" : "720x1280";
  const hasRange = clip.startSec !== null && clip.endSec !== null && clip.endSec > clip.startSec;
  const start = clip.startSec ?? 0;
  const end = clip.endSec ?? start + job.clipLengthSec;
  const message = [
    `Render ONE vertical clip for the clipkaro app and save it through the saveClipResult action. Work fast and finish with exactly one saveClipResult call.`,
    `Source: ${job.sourceUrl} (${job.platform}${job.isLive ? ", was live" : ""})`,
    job.isLive
      ? `This was a live stream. If it is still live, capture the latest ${end - start}s ending ~20s behind the live edge (YouTube live HLS segments are addressable by /sq/<n>/ in the manifest URL from yt-dlp -g; fetch the segment range, concat, mux). If it has ended, clip ${start}s-${end}s from the VOD (post-live DASH fragments are fetchable by appending &sq=<n>, 2s each). Never wait for a replay.`
      : hasRange
        ? `Clip range: ${start}s to ${end}s of the source. Download only that segment (yt-dlp stream URLs + ffmpeg input seeking; H.264 formats only).`
        : `Pick the single most engaging ${job.clipLengthSec}s moment yourself (most-replayed heatmap, chapters, or speech energy) and clip that range. Download only that segment (yt-dlp stream URLs + ffmpeg input seeking; H.264 formats only).`,
    `Output: MP4 ${dims} (9:16), 30fps, H.264 + AAC, faststart. Layout "${clip.layout ?? job.layout}" with settings ${clip.layoutSettings ?? job.layoutSettings ?? "{}"}: gameBox/camBox are fractions of the source frame; crop those boxes and stack game on top, cam below by the split fraction (swap flips order). For other layouts use a sensible center crop / blur background.`,
    job.hookTitle ? `Burn hook title at top: "${job.hookTitle}"` : `No hook title.`,
    job.captions
      ? `Captions: use platform subtitles/auto-captions for the range if available (word-by-word, bold white with blue highlight, bottom); if none, no captions. Caption template: ${clip.captionTemplate ?? job.captionTemplate}.`
      : `No captions.`,
    (() => {
      const audio = effectiveAudio(job, clip);
      if (audio.mode === "original")
        return audio.settings.mute
          ? `Audio: MUTE the original sound completely (silent audio track).`
          : `Audio: original source sound at ${audio.settings.originalVol}% volume${job.normalizeAudio ? ", loudness-normalized" : ""}.`;
      const script = parseDubScript(clip.dubScript);
      const lang = audio.mode === "hindi" ? "Hindi" : "English";
      return [
        `Audio: AI ${lang} voiceover dub is REQUIRED — never ship original audio labelled as dubbed.`,
        script.length
          ? `Dub script (clip-relative seconds): ${JSON.stringify(script)}`
          : `First transcribe the spoken lines with timings from the platform caption track, translate them into natural spoken ${lang}${audio.mode === "hindi" ? " in Devanagari" : ""}, keeping names/numbers and similar line lengths. If there is no speech, keep original audio and say so in the seoCaption title field note.`,
        `Speak each line with: /opt/hatch/bin/tts speak --voice ${audio.mode === "hindi" ? (audio.settings.gender === "female" ? "avocado_v2:MAI_01_hi_in_1021f742" : "avocado_v2:MAI_03_hi_in_c8f8aaaf") : audio.settings.gender === "female" ? "avocado_v2:MAI_01" : "avocado_v2:MAI_03"} --language ${audio.mode === "hindi" ? "hi" : "en"} --speed ${Math.round(audio.settings.speed * 100)} --output line.mp3 --text "<line>" (${audio.settings.gender} voice). Fit each line to its timing window with ffmpeg atempo (0.85-1.7), delay to its start, mix lines into one voice track, then mix over the original ${audio.settings.muteOriginal ? "MUTED completely" : `ducked to ${audio.settings.bgVol}%`} with voice at ${audio.settings.voiceVol}%. Burned captions should be the ${lang} dub lines.`,
      ].join(" ");
    })(),
    `Tools: ffmpeg/ffprobe are installed; yt-dlp via PYTHONPATH="$HOME/.local/lib/python3.12/site-packages" python3 -m yt_dlp (pip install --user yt-dlp if missing).`,
    `Save with saveClipResult {jobId: ${job.id}, accessToken: "${job.accessToken ?? ""}", slotIndex: ${clip.slotIndex}, startSec: <actual start>, endSec: <actual end>, title: "<short catchy clip title>", seoCaption: "<copy-ready caption with hashtags>", videoBase64: {"$file": "<path to rendered mp4>"}}. If rendering truly fails after real retries, call saveClipResult {jobId: ${job.id}, accessToken: "${job.accessToken ?? ""}", slotIndex: ${clip.slotIndex}, error: "<real reason in English>"}. This final saveClipResult call is required.`,
  ].join("\n");
  try {
    await ctx.agent.spawnTask(message, {
      expectsAction: "saveClipResult",
      dedupeKey: `render-clip-${clip.id}-${Date.now()}`,
    });
  } catch {
    return { ok: false, note: "Background render could not start." };
  }
  await db
    .update(schema.clips)
    .set({
      status: "processing",
      stage: "Finishing in background",
      statusNote:
        "This clip is being finished in the background. It will appear here when ready — you can close the app.",
      updatedAt: new Date(),
    })
    .where(eq(schema.clips.id, clip.id));
  await db
    .update(schema.jobs)
    .set({ status: "processing", analyzed: true, updatedAt: new Date() })
    .where(eq(schema.jobs.id, job.id));
  ctx.invalidateQueries();
  return { ok: true, note: "Background render started." };
}

// Probe cache: Create probes the link (metadata + stream URLs + captions);
// caching that for a few minutes lets analyze skip re-reading the link, so
// rendering starts immediately after "Clip it".
interface SourceCacheData {
  title: string | null;
  uploader: string | null;
  durationSec: number | null;
  isLive: boolean;
  thumbnailUrl: string | null;
  streamUrls: string[];
  previewUrls?: string[];
  dataUrls?: string[];
  heatmap: { start: number; end: number; value: number }[];
  chapters: { start: number; title: string }[];
  cues: Cue[];
  liveEdgeSq: number | null;
  liveSegDur: number | null;
}

function sourceCacheKey(url: string, captionLang: string): string {
  return `${url}|${captionLang}`;
}

async function saveSourceCache(
  ctx: Ctx,
  url: string,
  captionLang: string,
  data: SourceCacheData,
): Promise<void> {
  const db = ctx.db<typeof schema>();
  const key = sourceCacheKey(url, captionLang);
  const [existing] = await db
    .select()
    .from(schema.sourceCache)
    .where(eq(schema.sourceCache.cacheKey, key));
  if (existing) {
    await db
      .update(schema.sourceCache)
      .set({ data: JSON.stringify(data), createdAt: new Date() })
      .where(eq(schema.sourceCache.id, existing.id));
  } else {
    await db
      .insert(schema.sourceCache)
      .values({ cacheKey: key, data: JSON.stringify(data) });
  }
}

async function loadSourceCache(
  ctx: Ctx,
  job: JobRow,
): Promise<SourceCacheData | null> {
  // Cached stream URLs are fast-quality (720p cap): reuse for data/fast,
  // not for HD. Live edge anchors go stale in seconds. A cache entry with
  // zero caption cues (e.g. a caption track that 429'd during probe) is
  // not reused for a captions-on job, so analyze re-fetches the tracks.
  if (job.quality === "hd" || job.platform === "upload") return null;
  const db = ctx.db<typeof schema>();
  const [row] = await db
    .select()
    .from(schema.sourceCache)
    .where(eq(schema.sourceCache.cacheKey, sourceCacheKey(job.sourceUrl, job.captionLang)));
  if (!row) return null;
  const ageMs = Date.now() - row.createdAt.getTime();
  try {
    const data = JSON.parse(row.data) as SourceCacheData;
    if (data.streamUrls.length === 0) return null;
    // Dub jobs need the transcript even when burned captions are off.
    if ((job.captions || job.audioMode !== "original") && !data.isLive && data.cues.length === 0) return null;
    if (data.isLive && ageMs > 90 * 1000) return null;
    if (!data.isLive && ageMs > 30 * 60 * 1000) return null;
    return data;
  } catch {
    return null;
  }
}

async function loadSourceCacheByUrl(
  ctx: Ctx,
  url: string,
): Promise<SourceCacheData | null> {
  const db = ctx.db<typeof schema>();
  const [row] = await db
    .select()
    .from(schema.sourceCache)
    .where(eq(schema.sourceCache.cacheKey, sourceCacheKey(url, "auto")));
  if (!row) return null;
  if (Date.now() - row.createdAt.getTime() > 30 * 60 * 1000) return null;
  try {
    const data = JSON.parse(row.data) as SourceCacheData;
    return data.streamUrls.length > 0 && !data.isLive ? data : null;
  } catch {
    return null;
  }
}

function previewBlobKey(url: string, startSec: number, endSec: number): string {
  // v3: 15s/360p previews. Older longer preview blobs must not be reused.
  const raw = `v3|${url}|${Math.round(startSec)}|${Math.round(endSec)}`;
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let i = 0; i < raw.length; i++) {
    h1 = Math.imul(h1 ^ raw.charCodeAt(i), 0x01000193) >>> 0;
    h2 = Math.imul(h2 + raw.charCodeAt(i), 31) >>> 0;
  }
  return `previews/${h1.toString(16)}${h2.toString(16)}-${Math.round(startSec)}-${Math.round(endSec)}.mp4`;
}

// Step 1: analyze the source, pick moments, assign ranges + captions.
async function analyzeStep(ctx: Ctx, job: JobRow): Promise<StepResult> {
  const db = ctx.db<typeof schema>();
  await setJobProgress(
    ctx,
    job.id,
    "Checking link",
    6,
    "Checking the link and reading the video details...",
  );
  let durationSec = job.sourceDurationSec;
  let heatmap: { start: number; end: number; value: number }[] = [];
  let chapters: { start: number; title: string }[] = [];
  let allCues: Cue[] = [];
  let analyzeError: string | null = null;
  let streamUrls: string[] = parseStringArray(job.sourceUrls);

  if (job.platform !== "upload") {
    const cached = await loadSourceCache(ctx, job).catch(() => null);
    if (cached) {
      durationSec = cached.durationSec ?? durationSec;
      heatmap = cached.heatmap;
      chapters = cached.chapters;
      allCues = job.captions || job.audioMode !== "original" ? cached.cues : [];
      streamUrls = cached.streamUrls;
      const thumbnailBlobKey =
        job.thumbnailBlobKey ?? (await fetchThumbnail(ctx, cached.thumbnailUrl));
      await db
        .update(schema.jobs)
        .set({
          sourceTitle: cached.title ?? job.sourceTitle,
          sourceAuthor: cached.uploader ?? job.sourceAuthor,
          sourceDurationSec: durationSec,
          thumbnailBlobKey,
          sourceUrls: JSON.stringify(streamUrls),
          isLive: cached.isLive,
          liveEdgeSq: job.liveEdgeSq ?? cached.liveEdgeSq,
          liveSegDur: job.liveSegDur ?? cached.liveSegDur,
          updatedAt: new Date(),
        })
        .where(eq(schema.jobs.id, job.id));
      job = {
        ...job,
        isLive: cached.isLive,
        liveEdgeSq: job.liveEdgeSq ?? cached.liveEdgeSq,
        liveSegDur: job.liveSegDur ?? cached.liveSegDur,
        sourceUrls: JSON.stringify(streamUrls),
        sourceDurationSec: durationSec,
      };
    }
    try {
      if (cached) throw new Error("__cached__");
      const info = await ctx.executePrivileged(clipEngine.analyzeSource, {
        url: job.sourceUrl,
        cacheDir: cacheDir(ctx),
        quality: job.quality,
        captionLang: job.captionLang,
        captionsOn: job.captions || job.audioMode !== "original",
      });
      if (info.ok) {
        if (info.isLive && info.streamUrls.length === 0) {
          analyzeError =
            "This stream is live but its live feed could not be read just now. Retrying automatically...";
        }
        durationSec = info.durationSec ?? durationSec;
        heatmap = info.heatmap;
        chapters = info.chapters;
        allCues = info.cues;
        if (info.streamUrls.length > 0) streamUrls = info.streamUrls;
        if (!info.isLive && info.streamUrls.length > 0) {
          const prior = await loadSourceCacheByUrl(ctx, job.sourceUrl).catch(() => null);
          await saveSourceCache(ctx, job.sourceUrl, job.captionLang, {
            title: info.title,
            uploader: info.uploader,
            durationSec: info.durationSec,
            isLive: info.isLive,
            thumbnailUrl: info.thumbnailUrl,
            streamUrls: info.streamUrls,
            previewUrls: info.previewUrls.length ? info.previewUrls : prior?.previewUrls,
            dataUrls: info.dataUrls,
            heatmap: info.heatmap,
            chapters: info.chapters,
            cues: info.cues,
            liveEdgeSq: info.liveEdgeSq,
            liveSegDur: info.liveSegDur,
          }).catch(() => undefined);
        }
        const thumbnailBlobKey =
          job.thumbnailBlobKey ?? (await fetchThumbnail(ctx, info.thumbnailUrl));
        await db
          .update(schema.jobs)
          .set({
            sourceTitle: info.title ?? job.sourceTitle,
            sourceAuthor: info.uploader ?? job.sourceAuthor,
            sourceDurationSec: durationSec,
            thumbnailBlobKey,
            sourceUrls: JSON.stringify(streamUrls),
            isLive: info.isLive,
            // Keep the original live anchor on retries so the same moment
            // is captured; only set it the first time.
            liveEdgeSq: job.liveEdgeSq ?? info.liveEdgeSq,
            liveSegDur: job.liveSegDur ?? info.liveSegDur,
            updatedAt: new Date(),
          })
          .where(eq(schema.jobs.id, job.id));
        job = {
          ...job,
          isLive: info.isLive,
          liveEdgeSq: job.liveEdgeSq ?? info.liveEdgeSq,
          liveSegDur: job.liveSegDur ?? info.liveSegDur,
          sourceUrls: JSON.stringify(streamUrls),
          sourceDurationSec: durationSec,
        };
      } else {
        analyzeError = info.error;
      }
    } catch (e) {
      if (!(e instanceof Error && e.message === "__cached__"))
        analyzeError = friendlyError(e instanceof Error ? e.message : "Could not read this link.");
    }
  }

  // Analyze failures (timeout/throttle) retry automatically a few times
  // before any terminal error — a clip must not die on a slow first read.
  if (analyzeError && streamUrls.length === 0 && job.platform !== "upload") {
    const jobClips = await db
      .select()
      .from(schema.clips)
      .where(eq(schema.clips.jobId, job.id))
      .orderBy(asc(schema.clips.slotIndex));
    const attempts = Math.max(0, ...jobClips.map((c) => c.attempts));
    if (attempts < 4) {
      for (const clip of jobClips) {
        if (clip.status === "ready") continue;
        await db
          .update(schema.clips)
          .set({
            status: "processing",
            stage: "Checking link",
            statusNote: `Attempt ${attempts + 2} of 5: ${analyzeError} Trying again...`,
            attempts: attempts + 1,
            updatedAt: new Date(),
          })
          .where(eq(schema.clips.id, clip.id));
      }
      await db
        .update(schema.jobs)
        .set({ analyzed: false, status: "processing", updatedAt: new Date() })
        .where(eq(schema.jobs.id, job.id));
      ctx.invalidateQueries();
      return step({ ok: true, done: false, note: "Retrying link check." });
    }
    // Link check kept failing: hand every pending clip to the background
    // render path instead of erroring — the clips still get made.
    let spawned = 0;
    for (const clip of jobClips) {
      if (clip.status === "ready") continue;
      const bg = await spawnAgentRenderInternal(ctx, clip.id);
      if (bg.ok) spawned += 1;
      else await failClip(ctx, clip.id, `${analyzeError} Tap Retry to try again.`);
    }
    await db
      .update(schema.jobs)
      .set({
        analyzed: true,
        status: spawned > 0 ? "processing" : "needs_attention",
        stage: spawned > 0 ? "Finishing in background" : "Needs attention",
        statusNote:
          spawned > 0
            ? "The fast engine could not read this link, so your clips are being finished in the background. They will appear in My clips when ready."
            : analyzeError,
        updatedAt: new Date(),
      })
      .where(eq(schema.jobs.id, job.id));
    ctx.invalidateQueries();
    return step({
      ok: spawned > 0,
      done: true,
      note: spawned > 0 ? "Finishing in background." : analyzeError,
    });
  }

  // Live capture: clips are relative windows ending behind the live edge.
  // No VOD waiting — the DVR segment window (or forward recording) is used.
  if (job.isLive) {
    if (streamUrls.length === 0) {
      const note =
        analyzeError ??
        "This stream is live but its live feed could not be read just now. Tap Retry and it will capture the latest moment.";
      await db
        .update(schema.jobs)
        .set({ status: "needs_attention", stage: "Needs attention", statusNote: note, analyzed: true, updatedAt: new Date() })
        .where(eq(schema.jobs.id, job.id));
      const jobClips = await db.select().from(schema.clips).where(eq(schema.clips.jobId, job.id));
      for (const clip of jobClips) {
        if (clip.status !== "ready") await failClip(ctx, clip.id, note);
      }
      ctx.invalidateQueries();
      return step({ ok: false, done: true, note });
    }
    const liveClips = await db
      .select()
      .from(schema.clips)
      .where(eq(schema.clips.jobId, job.id))
      .orderBy(asc(schema.clips.slotIndex));
    for (const clip of liveClips) {
      if (clip.status === "ready") continue;
      const len =
        clip.startSec !== null && clip.endSec !== null && clip.endSec > clip.startSec
          ? clip.endSec - clip.startSec
          : job.clipLengthSec;
      // Absolute caption window for this clip (stream-relative seconds).
      const elapsed = durationSec ?? 0;
      const back = job.liveBackSec + clip.slotIndex * (len + 10) + 20;
      const absEnd = Math.max(len, elapsed - back);
      const rangeCues = cuesForRange(allCues, absEnd - len, absEnd);
      await db
        .update(schema.clips)
        .set({
          startSec: 0,
          endSec: len,
          title: clip.title ?? `Live moment ${clip.slotIndex + 1}`,
          captionCues: rangeCues.length ? JSON.stringify(rangeCues) : clip.captionCues,
          captionText:
            clip.captionText ??
            (rangeCues.length ? rangeCues.map((c) => c.text).join("\n") : null),
          status: "processing",
          stage: "Capturing live moment",
          statusNote: null,
          partsDone: clip.partsDone,
          updatedAt: new Date(),
        })
        .where(eq(schema.clips.id, clip.id));
    }
    await db
      .update(schema.jobs)
      .set({ analyzed: true, updatedAt: new Date() })
      .where(eq(schema.jobs.id, job.id));
    await setJobProgress(
      ctx,
      job.id,
      "Capturing live moment",
      14,
      "This stream is live, so the latest moment is being captured directly from the live feed. No need to wait for the replay.",
    );
    return step({ ok: true, done: false, note: "Live capture started." });
  }

  // Moments.
  let moments: Moment[] = [];
  if (job.mode === "manual") {
    moments = [
      {
        start: job.manualStartSec ?? 0,
        end: job.manualEndSec ?? job.clipLengthSec,
        title: null,
      },
    ];
  } else {
    if (!durationSec) {
      const note =
        analyzeError ??
        "The video length could not be read, so auto moments cannot be picked. Try manual mode with a start and end time, or tap Retry.";
      await db
        .update(schema.jobs)
        .set({
          status: "needs_attention",
          stage: "Needs attention",
          statusNote: note,
          analyzed: true,
          updatedAt: new Date(),
        })
        .where(eq(schema.jobs.id, job.id));
      const jobClips = await db
        .select()
        .from(schema.clips)
        .where(eq(schema.clips.jobId, job.id));
      for (const clip of jobClips) {
        if (clip.status !== "ready") await failClip(ctx, clip.id, note);
      }
      ctx.invalidateQueries();
      return step({ ok: false, done: true, note });
    }
    moments = pickMoments({
      durationSec,
      clipLengthSec: job.clipLengthSec,
      count: job.clipCount,
      heatmap,
      chapters,
      cues: allCues,
    });
  }

  const clips = await db
    .select()
    .from(schema.clips)
    .where(eq(schema.clips.jobId, job.id))
    .orderBy(asc(schema.clips.slotIndex));
  let momentIdx = 0;
  for (const clip of clips) {
    if (clip.status === "ready") continue;
    // A clip that already has a range (retry / re-render) keeps it;
    // only its timed captions are refreshed from the source.
    if (clip.startSec !== null && clip.endSec !== null) {
      momentIdx += 1;
      const rangeCues = cuesForRange(allCues, clip.startSec, clip.endSec);
      await db
        .update(schema.clips)
        .set({
          captionCues: rangeCues.length ? JSON.stringify(rangeCues) : clip.captionCues,
          captionText:
            clip.captionText ??
            (rangeCues.length ? rangeCues.map((c) => c.text).join("\n") : null),
          status: "processing",
          stage: "Downloading segment",
          statusNote: null,
          updatedAt: new Date(),
        })
        .where(eq(schema.clips.id, clip.id));
      continue;
    }
    const moment = moments[momentIdx] ?? moments[moments.length - 1];
    momentIdx += 1;
    if (!moment) continue;
    const start = Math.round(moment.start);
    const end = Math.round(moment.end);
    const rangeCues = cuesForRange(allCues, start, end);
    await db
      .update(schema.clips)
      .set({
        startSec: start,
        endSec: end,
        title: clip.title ?? moment.title,
        captionCues: rangeCues.length ? JSON.stringify(rangeCues) : clip.captionCues,
        captionText:
          clip.captionText ??
          (rangeCues.length ? rangeCues.map((c) => c.text).join("\n") : null),
        status: "processing",
        stage: "Downloading segment",
        statusNote: null,
        partsDone: 0,
        partPaths: null,
        chunkPaths: null,
        updatedAt: new Date(),
      })
      .where(eq(schema.clips.id, clip.id));
  }
  await db
    .update(schema.jobs)
    .set({ analyzed: true, updatedAt: new Date() })
    .where(eq(schema.jobs.id, job.id));
  await setJobProgress(
    ctx,
    job.id,
    "Finding best moments",
    14,
    moments.length > 0
      ? `Best moments picked. Downloading only the needed segments...`
      : "Downloading only the needed segments...",
  );
  return step({ ok: true, done: false, note: "Analyzed." });
}

// One unit of work for one clip: download a chunk, render a part, or join.
async function clipStep(
  ctx: Ctx,
  job: JobRow,
  clip: ClipRow,
  clipIndex: number,
  totalClips: number,
  heldParts: number,
  sourceBase64: string | null,
): Promise<StepResult> {
  const db = ctx.db<typeof schema>();
  const start = clip.startSec ?? 0;
  const end = clip.endSec ?? start + job.clipLengthSec;
  const duration = Math.max(1, end - start);
  const partSec = PART_SEC[job.quality];
  const partCount = Math.max(1, Math.ceil(duration / partSec));
  const pct = (phase: number) =>
    14 + ((clipIndex + phase) / Math.max(1, totalClips)) * 84;

  // Parts the client no longer holds (app was closed) must re-render.
  let partsDone = Math.min(clip.partsDone, partCount);
  let storedCount = 0;
  try {
    storedCount = (JSON.parse(clip.partPaths ?? "[]") as (string | null)[]).filter(Boolean).length;
  } catch {
    storedCount = 0;
  }
  if (storedCount < partsDone && heldParts < partsDone)
    partsDone = Math.max(storedCount, heldParts);

  if (partsDone >= partCount) {
    await setJobProgress(
      ctx,
      job.id,
      `Finishing clip ${clipIndex + 1} of ${totalClips}`,
      pct(0.95),
    );
    return step({
      ok: true, done: false, note: "Joining parts.",
      clipId: clip.id, needsJoin: true,
    });
  }

  const partIndex = partsDone;
  const partStart = start + partIndex * partSec;
  const partEnd = Math.min(end, partStart + partSec);
  const partDuration = partEnd - partStart;

  let urls = job.platform === "upload" ? [] : parseStringArray(job.sourceUrls);
  // Adaptive finish: if the whole-clip render already failed once
  // (throttled stream), render parts from the 480p track instead of
  // 720p. Measured 2026-12-29: a 20s 720p part is ~8MB and blows the
  // 30s action budget at ~150KB/s, so the clip never finished; the
  // 480p part is ~2.3MB and completes. Output stays 720x1280.
  let effectiveQuality: "data" | "fast" | "hd" = job.quality;
  if (
    job.quality === "fast" &&
    clip.attempts >= 1 &&
    !job.isLive &&
    job.platform !== "upload"
  ) {
    const cached = await loadSourceCacheByUrl(ctx, job.sourceUrl).catch(() => null);
    if (cached?.dataUrls?.length) {
      // Worst-audio track from the preview resolve downloads far fewer
      // bytes than best-audio and ranged-fetches more reliably.
      const previewAudio = cached.previewUrls?.[1];
      urls =
        previewAudio && cached.dataUrls[0]
          ? [cached.dataUrls[0], previewAudio]
          : cached.dataUrls;
      effectiveQuality = "data";
    }
  }
  if (job.platform !== "upload" && urls.length === 0) {
    await db
      .update(schema.jobs)
      .set({ analyzed: false, updatedAt: new Date() })
      .where(eq(schema.jobs.id, job.id));
    return step({ ok: true, done: false, note: "Refreshing stream link." });
  }
  if (job.platform === "upload" && !sourceBase64) {
    await failClip(
      ctx,
      clip.id,
      "Uploaded videos render while the app stays open. Upload the video again to make this clip.",
    );
    return step({ ok: false, done: false, note: "Upload source unavailable." });
  }

  // Audio: original sound, or an AI Hindi/English voice dub mixed over
  // the ducked original. Dub script + voice are their own steps (each
  // inside the action time budget) and cached, so re-renders reuse them.
  const audio = effectiveAudio(job, clip);
  let dubScript: Cue[] = [];
  let dubUrl: string | null = null;
  let dubBase64: string | null = null;
  let origGain = audio.settings.mute ? 0 : audio.settings.originalVol / 100;
  let voiceGain = audio.settings.voiceVol / 100;
  if (audio.mode !== "original") {
    origGain = audio.settings.muteOriginal ? 0 : audio.settings.bgVol / 100;
    const hasScript = parseDubScript(clip.dubScript).length > 0;
    try {
      const dub = await ensureDub(ctx, job, clip, {
        mode: audio.mode,
        settings: audio.settings,
        translateOnly: !hasScript,
      });
      if (dub.noSpeech) {
        // Honest fallback: no spoken words to dub, keep original sound.
        origGain = audio.settings.mute ? 0 : audio.settings.originalVol / 100;
        dubScript = [];
      } else if (!hasScript) {
        await db
          .update(schema.clips)
          .set({
            status: "processing",
            stage: `Making ${audio.mode === "hindi" ? "Hindi" : "English"} voice`,
            statusNote: `${audio.mode === "hindi" ? "Hindi" : "English"} script ready (${dub.script.length} lines). Generating the voice now...`,
            updatedAt: new Date(),
          })
          .where(eq(schema.clips.id, clip.id));
        ctx.invalidateQueries();
        return step({
          ok: true, done: false,
          note: `${audio.mode === "hindi" ? "Hindi" : "English"} script ready. Generating voice.`,
          clipId: clip.id,
        });
      } else {
        dubScript = dub.script;
        dubBase64 = dub.audioBase64;
        dubUrl = dub.audioKey
          ? await ctx.blobs.getUrl(dub.audioKey, { public: true }).catch(() => null)
          : null;
        if (!dubUrl && !dubBase64) throw new Error("The generated voice track could not be loaded. Tap Retry.");
      }
    } catch (e) {
      const note = `${friendlyError(e instanceof Error ? e.message : "Voice generation failed.")} The clip was not rendered with the wrong audio — tap Retry to generate the ${audio.mode === "hindi" ? "Hindi" : "English"} voice again, or switch Audio to Original in the clip editor.`;
      await db
        .update(schema.clips)
        .set({ dubNote: note, updatedAt: new Date() })
        .where(eq(schema.clips.id, clip.id));
      await failClip(ctx, clip.id, note);
      return step({ ok: false, done: false, note, clipId: clip.id });
    }
  }
  const audioNote =
    audio.mode !== "original" && (dubUrl || dubBase64)
      ? `${audio.mode === "hindi" ? "Hindi" : "English"} ${audio.settings.gender} voice mixed in${audio.settings.muteOriginal ? " (original muted)" : `, original sound at ${audio.settings.bgVol}%`}.`
      : audio.mode !== "original"
        ? NO_SPEECH_NOTE
        : audio.settings.mute
          ? "Original audio muted."
          : null;

  // Fast path: render the whole clip in ONE engine call (ranged segment
  // download + render), save the MP4 straight to blobs. No parts, no join,
  // no client re-upload. If it fails or times out, attempts>0 routes the
  // retry into the parts path below, then background render.
  // Whole-clip render returns the MP4 as base64 in one action call;
  // beyond ~35s the payload/timeout risk outweighs the saved join step,
  // so longer clips go straight to 15s parts (no wasted timeout first).
  const wholeLimit = job.quality === "hd" ? 15 : 20;
  const canWhole =
    clip.attempts === 0 &&
    partsDone === 0 &&
    storedCount === 0 &&
    duration <= wholeLimit &&
    (job.platform !== "upload" || !!sourceBase64);
  if (canWhole) {
    await setJobProgress(
      ctx,
      job.id,
      `Making clip ${clipIndex + 1} of ${totalClips}`,
      pct(0.25),
      clipIndex === 0
        ? "Downloading only the needed segment, not the full video. The first clip appears in My clips as soon as it is ready."
        : undefined,
    );
    await db
      .update(schema.clips)
      .set({
        status: "processing",
        stage: job.isLive
          ? `Capturing live moment · downloading ${duration} s`
          : `Downloading ${duration} s and rendering`,
        statusNote: null,
        attempts: 1,
        updatedAt: new Date(),
      })
      .where(eq(schema.clips.id, clip.id));
    ctx.invalidateQueries();
    const hookText = clip.hook ?? job.hookTitle ?? "";
    try {
      const res = await ctx.executePrivileged(clipEngine.renderClip, {
        segmentPath: "",
        segmentBase64: job.platform === "upload" ? sourceBase64 : null,
        urls,
        chunkStartSec: start,
        chunkEndSec: end,
        offsetSec: job.platform === "upload" ? start : 0,
        durationSec: duration,
        layout: clip.layout ?? job.layout,
        layoutSettings: clip.layoutSettings ?? job.layoutSettings ?? "{}",
        captionsOn: job.captions,
        captionTemplate: clip.captionTemplate ?? job.captionTemplate,
        captionSettings: clip.captionSettings ?? job.captionSettings ?? "{}",
        cues: renderCues(job, clip, audio.mode, dubScript),
        hook: (clip.hookStyle ?? job.hookStyle) === "none" ? "" : hookText.slice(0, 80),
        hookStyle: clip.hookStyle ?? job.hookStyle,
        hookTemplate: clip.hookTemplate ?? job.hookTemplate,
        hookSettings: clip.hookSettings ?? job.hookSettings,
        watermark: job.watermark ?? "",
        progressBar: job.progressBar,
        normalizeAudio: job.normalizeAudio,
        origGain,
        voiceGain,
        dubUrl,
        dubBase64,
        dubOffsetSec: 0,
        punchZoom: job.punchZoom,
        quality: job.quality,
        cacheDir: cacheDir(ctx),
        outName: `clip-job${job.id}-slot${clip.slotIndex}.mp4`,
        returnBase64: true,
        progressOffsetSec: 0,
        progressTotalSec: duration,
        isLive: job.isLive,
        liveEdgeSq: job.liveEdgeSq,
        liveSegDur: job.liveSegDur,
        liveBackSec: job.liveBackSec + clip.slotIndex * (duration + 10),
        clipDurationSec: duration,
        wholeClip: true,
      });
      if (res.ok && res.base64) {
        const bytes = decodeBase64(res.base64);
        if (bytes && bytes.length > 0) {
          const videoKey = `clips/${clip.id}/clip-${Date.now()}.mp4`;
          await ctx.blobs.put(videoKey, bytes, {
            contentType: "video/mp4",
            public: true,
          });
          let coverBlobKey: string | null = clip.coverBlobKey;
          if (res.posterBase64) {
            const posterBytes = decodeBase64(res.posterBase64);
            if (posterBytes && posterBytes.length > 0) {
              coverBlobKey = `clips/${clip.id}/cover-${Date.now()}.jpg`;
              await ctx.blobs.put(coverBlobKey, posterBytes, {
                contentType: "image/jpeg",
                public: true,
              });
            }
          }
          await db
            .update(schema.clips)
            .set({
              status: "ready",
              stage: "Ready",
              statusNote:
                [
                  audioNote,
                  job.captions && renderCues(job, clip, audio.mode, dubScript).length === 0
                    ? "No caption track was found for this part of the video, so this clip has no burned captions. Add caption text in the clip editor and re-render."
                    : null,
                ]
                  .filter(Boolean)
                  .join(" ") || null,
              videoBlobKey: videoKey,
              videoSizeBytes: bytes.length,
              coverBlobKey,
              partsDone: partCount,
              updatedAt: new Date(),
            })
            .where(eq(schema.clips.id, clip.id));
          await recomputeJobStatus(ctx, job.id);
          ctx.invalidateQueries();
          return step({
            ok: true,
            done: false,
            note: `Clip ${clipIndex + 1} of ${totalClips} is ready.`,
            clipId: clip.id,
          });
        }
      }
      // Fall through to parts on the next step (attempts already bumped).
      await db
        .update(schema.jobs)
        .set({ analyzed: false, updatedAt: new Date() })
        .where(eq(schema.jobs.id, job.id));
      return step({
        ok: true,
        done: false,
        note: "Refreshing stream link and rendering in parts.",
        clipId: clip.id,
      });
    } catch (e) {
      await db
        .update(schema.jobs)
        .set({ analyzed: false, updatedAt: new Date() })
        .where(eq(schema.jobs.id, job.id));
      return step({
        ok: true,
        done: false,
        note: `Refreshing stream link and rendering in parts. (${friendlyError(e instanceof Error ? e.message : "render error")})`,
        clipId: clip.id,
      });
    }
  }

  await setJobProgress(
    ctx,
    job.id,
    partIndex === 0
      ? `Downloading clip ${clipIndex + 1} of ${totalClips}`
      : `Rendering clip ${clipIndex + 1} of ${totalClips}`,
    pct(partIndex / partCount),
    clipIndex === 0 && partIndex === 0
      ? "Downloading only the needed segment, not the full video. The first clip appears in My clips as soon as it is ready."
      : undefined,
  );
  await db
    .update(schema.clips)
    .set({
      status: "processing",
      stage: job.isLive
        ? `Capturing live moment · part ${partIndex + 1} of ${partCount}`
        : effectiveQuality !== job.quality
          ? `Rendering part ${partIndex + 1} of ${partCount} · fast finish mode`
          : `Rendering part ${partIndex + 1} of ${partCount}`,
      statusNote: null,
      partsDone,
      updatedAt: new Date(),
    })
    .where(eq(schema.clips.id, clip.id));
  ctx.invalidateQueries();

  const offsetInClip = partIndex * partSec;
  const cues = renderCues(job, clip, audio.mode, dubScript)
    .filter((c) => c.end > offsetInClip && c.start < offsetInClip + partDuration)
    .map((c) => ({
      start: Math.max(0, c.start - offsetInClip),
      end: Math.min(partDuration, c.end - offsetInClip),
      text: c.text,
    }));
  const hook = clip.hook ?? job.hookTitle ?? "";
  const res = await ctx.executePrivileged(clipEngine.renderClip, {
    segmentPath: "",
    segmentBase64: job.platform === "upload" ? sourceBase64 : null,
    urls,
    chunkStartSec: partStart,
    chunkEndSec: partEnd,
    offsetSec: job.platform === "upload" ? partStart : 0,
    durationSec: partDuration,
    layout: clip.layout ?? job.layout,
    layoutSettings: clip.layoutSettings ?? job.layoutSettings ?? "{}",
    captionsOn: job.captions,
    captionTemplate: clip.captionTemplate ?? job.captionTemplate,
    captionSettings: clip.captionSettings ?? job.captionSettings ?? "{}",
    cues,
    hook: (clip.hookStyle ?? job.hookStyle) === "none" ? "" : hook.slice(0, 80),
    hookStyle: clip.hookStyle ?? job.hookStyle,
    hookTemplate: clip.hookTemplate ?? job.hookTemplate,
    hookSettings: clip.hookSettings ?? job.hookSettings,
    wholeClip: false,
    watermark: job.watermark ?? "",
    progressBar: job.progressBar,
    normalizeAudio: job.normalizeAudio,
    origGain,
    voiceGain,
    dubUrl,
    dubBase64,
    dubOffsetSec: offsetInClip,
    punchZoom: job.punchZoom,
    quality: effectiveQuality,
    cacheDir: cacheDir(ctx),
    outName: `part-job${job.id}-slot${clip.slotIndex}-p${partIndex}.mp4`,
    returnBase64: true,
    progressOffsetSec: offsetInClip,
    progressTotalSec: duration,
    isLive: job.isLive,
    liveEdgeSq: job.liveEdgeSq,
    liveSegDur: job.liveSegDur,
    liveBackSec: job.liveBackSec + clip.slotIndex * (duration + 10),
    clipDurationSec: duration,
  });
  if (!res.ok || !res.base64) {
    const err = res.error ?? "Render failed.";
    // Resilient retries: refresh stream URLs / live manifest and try the
    // same part again up to 3 times before showing a terminal error.
    // A clip must never die on the first 403, throttle or dropped segment.
    if (job.platform !== "upload" && clip.attempts < 7) {
      await db
        .update(schema.jobs)
        .set({ analyzed: false, updatedAt: new Date() })
        .where(eq(schema.jobs.id, job.id));
      await db
        .update(schema.clips)
        .set({
          status: "processing",
          stage: job.isLive ? "Capturing live moment" : "Refreshing link",
          statusNote: `Attempt ${clip.attempts + 2}: refreshing the ${job.isLive ? "live feed" : "stream link"} and trying again...`,
          attempts: clip.attempts + 1,
          updatedAt: new Date(),
        })
        .where(eq(schema.clips.id, clip.id));
      ctx.invalidateQueries();
      return step({ ok: true, done: false, note: `Retrying automatically. (${friendlyError(err)})` });
    }
    // Fast engine exhausted its retries: background render finishes it.
    if (job.platform !== "upload") {
      const bg = await spawnAgentRenderInternal(ctx, clip.id);
      if (bg.ok)
        return step({
          ok: true, done: false,
          note: "Finishing in background.",
          clipId: clip.id,
        });
    }
    await failClip(
      ctx,
      clip.id,
      `${friendlyError(err)} It was retried automatically several times. Tap Retry to try again, or paste the VOD link if the stream has ended.`,
    );
    return step({ ok: false, done: false, note: err });
  }
  // Parts are stored as blobs; the join engine downloads them by URL and
  // returns the finished MP4 to the client in small chunks (large single
  // payloads fail in transport).
  const partKey = `parts/${clip.id}-${partIndex}-${Date.now()}.mp4`;
  const partBytes = decodeBase64(res.base64);
  let storedKeys: (string | null)[] = [];
  try {
    storedKeys = JSON.parse(clip.partPaths ?? "[]") as (string | null)[];
  } catch {
    storedKeys = [];
  }
  if (partBytes && partBytes.length > 0) {
    await ctx.blobs.put(partKey, partBytes, { contentType: "video/mp4", public: true });
    storedKeys[partIndex] = partKey;
  }
  await db
    .update(schema.clips)
    .set({
      partsDone: partIndex + 1,
      partPaths: JSON.stringify(storedKeys),
      updatedAt: new Date(),
    })
    .where(eq(schema.clips.id, clip.id));
  ctx.invalidateQueries();
  return step({
    ok: true,
    done: false,
    note: `Part ${partIndex + 1} of ${partCount} rendered.`,
    partBase64: null,
    partIndex,
    clipId: clip.id,
    needsJoin: partIndex + 1 >= partCount,
  });
}


async function fetchBlobBytes(ctx: Ctx, key: string): Promise<Uint8Array | null> {
  const candidates: string[] = [];
  try {
    candidates.push(await ctx.blobs.getUrl(key, { public: true }));
  } catch {
    // fall through
  }
  try {
    candidates.push(await ctx.blobs.getUrl(key));
  } catch {
    // no URL
  }
  for (const url of candidates) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(20000) });
      if (!res.ok) continue;
      const bytes = new Uint8Array(await res.arrayBuffer());
      if (bytes.length > 0) return bytes;
    } catch {
      continue;
    }
  }
  return null;
}

async function joinClipInternal(
  ctx: Ctx,
  clipId: number,
  partsBase64: string[],
): Promise<{ ok: boolean; done: boolean; note: string }> {
  const db = ctx.db<typeof schema>();
  const [clip] = await db.select().from(schema.clips).where(eq(schema.clips.id, clipId));
  if (!clip) return step({ ok: false, done: true, note: "This clip was not found." });
  const [job] = await db.select().from(schema.jobs).where(eq(schema.jobs.id, clip.jobId));
  if (!job) return step({ ok: false, done: true, note: "This clip's job was not found." });
  if (clip.status === "ready" && clip.videoBlobKey)
    return { ok: true, done: true, note: "Clip already ready." };
  if (partsBase64.length === 0) {
    let keys: string[] = [];
    try {
      keys = (JSON.parse(clip.partPaths ?? "[]") as (string | null)[]).filter(
        (k): k is string => !!k,
      );
    } catch {
      keys = [];
    }
    const fetched = await Promise.all(keys.map((key) => fetchBlobBytes(ctx, key)));
    for (const bytes of fetched) {
      if (!bytes) {
        return step({
          ok: false, done: false,
          note: "A rendered part could not be read back. Tap Retry.",
        });
      }
      partsBase64.push(encodeBase64(bytes));
    }
  }
  if (partsBase64.length === 0)
    return step({ ok: false, done: false, note: "No rendered parts to join." });
  const res = await ctx.executePrivileged(clipEngine.concatParts, {
    paths: [],
    partsBase64,
    cacheDir: cacheDir(ctx),
    outName: `out-job${job.id}-slot${clip.slotIndex}-${Date.now()}.mp4`,
    final: true,
  });
  if (!res.ok || !res.base64) {
    await failClip(ctx, clip.id, res.error ?? "Joining clip parts failed.");
    return { ok: false, done: false, note: res.error ?? "Join failed." };
  }
  const bytes = decodeBase64(res.base64);
  if (!bytes || bytes.length < 1024) {
    await failClip(ctx, clip.id, "The rendered file was empty. Tap Retry.");
    return step({ ok: false, done: false, note: "Empty render." });
  }
  const key = `clips/${job.id}/slot-${clip.slotIndex}-${Date.now()}.mp4`;
  await ctx.blobs.put(key, bytes, { contentType: "video/mp4" });
  if (clip.videoBlobKey && clip.videoBlobKey !== key)
    await ctx.blobs.delete(clip.videoBlobKey).catch(() => undefined);
  let coverBlobKey = clip.coverBlobKey;
  if (res.posterBase64) {
    const poster = decodeBase64(res.posterBase64);
    if (poster && poster.length > 0) {
      coverBlobKey = `covers/${job.id}-slot${clip.slotIndex}-${Date.now()}.jpg`;
      await ctx.blobs
        .put(coverBlobKey, poster, { contentType: "image/jpeg" })
        .catch(() => {
          coverBlobKey = clip.coverBlobKey;
        });
    }
  }
  const cues = clipCues(clip);
  const captionNote =
    [
      clip.dubNote,
      job.captions && cues.length === 0 && !clip.dubScript
        ? "Captions were not available for this source, so the clip has the hook title only. You can add caption text in the clip editor."
        : null,
    ]
      .filter(Boolean)
      .join(" ") || null;
  await db
    .update(schema.clips)
    .set({
      status: "ready",
      stage: "Ready",
      statusNote: captionNote,
      videoBlobKey: key,
      videoSizeBytes: bytes.length,
      coverBlobKey,
      updatedAt: new Date(),
    })
    .where(eq(schema.clips.id, clip.id));
  const clips = await db
    .select()
    .from(schema.clips)
    .where(eq(schema.clips.jobId, job.id))
    .orderBy(asc(schema.clips.slotIndex));
  const clipIndex = clips.findIndex((c) => c.id === clip.id);
  await setJobProgress(
    ctx,
    job.id,
    `Clip ${clipIndex + 1} of ${clips.length} ready`,
    14 + ((clipIndex + 1) / Math.max(1, clips.length)) * 84,
    clipIndex + 1 < clips.length
      ? `Clip ${clipIndex + 1} is ready in My clips. Making the next one...`
      : undefined,
  );
  ctx.invalidateQueries();
  const done = await recomputeJobStatus(ctx, job.id);
  return { ok: true, done, note: "Clip ready." };
}

async function processStepInternal(
  ctx: Ctx,
  jobId: number,
  focusClipId?: number,
  heldParts: { clipId: number; count: number }[] = [],
  sourceBase64: string | null = null,
  driverId: string | null = null,
): Promise<StepResult> {
  const db = ctx.db<typeof schema>();
  const [job0] = await db.select().from(schema.jobs).where(eq(schema.jobs.id, jobId));
  if (!job0) return step({ ok: false, done: true, note: "This job was not found." });
  // Driver claim: rendered parts are held by the driving client, so only
  // one tab/device may drive a job at a time. Other drivers wait.
  if (driverId) {
    const claim = /^driver:([^:]+):(\d+)$/.exec(job0.agentTaskId ?? "");
    const claimAge = claim ? Date.now() - Number(claim[2]) : Infinity;
    if (claim && claim[1] !== driverId && claimAge < 25000) {
      return step({
        ok: true, done: false,
        note: "busy: another tab is making this job",
      });
    }
    await db
      .update(schema.jobs)
      .set({ agentTaskId: `driver:${driverId}:${Date.now()}` })
      .where(eq(schema.jobs.id, jobId));
  }
  let job = job0;
  if (await isCancelled(ctx, jobId))
    return step({ ok: false, done: true, note: "Cancelled." });

  const clips = await db
    .select()
    .from(schema.clips)
    .where(eq(schema.clips.jobId, jobId))
    .orderBy(asc(schema.clips.slotIndex));
  const pending = clips.filter((c) => c.status !== "ready");
  if (pending.length === 0) {
    await recomputeJobStatus(ctx, jobId);
    return step({ ok: true, done: true, note: "All clips are ready." });
  }
  if (
    pending.every(
      (c) => c.status === "needs_attention" || c.status === "failed",
    ) &&
    job.analyzed
  ) {
    await recomputeJobStatus(ctx, jobId);
    return step({ ok: false, done: true, note: "Clips need attention." });
  }

  if (job.status !== "processing") {
    await db
      .update(schema.jobs)
      .set({
        status: "processing",
        startedAt: job.startedAt ?? new Date(),
        finishedAt: null,
        updatedAt: new Date(),
      })
      .where(eq(schema.jobs.id, jobId));
    job = { ...job, status: "processing", startedAt: job.startedAt ?? new Date() };
    ctx.invalidateQueries();
  }

  if (!job.analyzed) return analyzeStep(ctx, job);

  // A focused lane (parallel clip rendering) stops when its clip is done
  // instead of stealing another lane's clip.
  if (focusClipId && !pending.some((c) => c.id === focusClipId)) {
    return step({ ok: true, done: true, note: "Clip lane finished.", clipId: focusClipId });
  }
  const target =
    (focusClipId ? pending.find((c) => c.id === focusClipId) : undefined) ??
    pending.find((c) => c.status === "processing" || c.status === "queued") ??
    pending[0]!;
  if (
    target.stage === "Finishing in background" &&
    Date.now() - target.updatedAt.getTime() < 10 * 60 * 1000
  ) {
    return step({
      ok: true, done: true,
      note: "Finishing in background.",
      clipId: target.id,
    });
  }
  const clipIndex = clips.findIndex((c) => c.id === target.id);
  const held = heldParts.find((h) => h.clipId === target.id)?.count ?? 0;
  const result = await clipStep(
    ctx, job, target, clipIndex, clips.length, held, sourceBase64,
  );
  const done = await recomputeJobStatus(ctx, jobId);
  return { ...result, done };
}

async function generateSuggestionInternal(
  ctx: Ctx,
  jobId: number,
): Promise<{ ok: boolean; note: string }> {
  const db = ctx.db<typeof schema>();
  const [job] = await db.select().from(schema.jobs).where(eq(schema.jobs.id, jobId));
  if (!job) return { ok: false, note: "This job was not found." };
  if (job.seoCaption && (job.hookTitle || job.suggestedHook))
    return { ok: true, note: "Suggestion already saved." };
  const suggestion = await suggestHookAndCaption(ctx, {
    title: job.sourceTitle,
    author: job.sourceAuthor,
    userHook: job.hookTitle,
  });
  if (!suggestion.hook && !suggestion.caption)
    return { ok: false, note: "No suggestion yet. The video title is still loading." };
  await db
    .update(schema.jobs)
    .set({
      suggestedHook: suggestion.hook ?? job.suggestedHook,
      seoCaption: suggestion.caption ?? job.seoCaption,
      updatedAt: new Date(),
    })
    .where(eq(schema.jobs.id, jobId));
  const clips = await db
    .select()
    .from(schema.clips)
    .where(eq(schema.clips.jobId, jobId));
  for (const clip of clips) {
    await db
      .update(schema.clips)
      .set({
        hook: clip.hook ?? job.hookTitle ?? suggestion.hook,
        seoCaption: clip.seoCaption ?? suggestion.caption,
        updatedAt: new Date(),
      })
      .where(eq(schema.clips.id, clip.id));
  }
  ctx.invalidateQueries();
  return { ok: true, note: "Hook and SEO caption suggested." };
}

// ---------- trending state helper ----------

async function setTrendingState(
  ctx: Ctx,
  status: "idle" | "refreshing" | "error",
  error: string | null,
  updatedAt: Date | null,
): Promise<void> {
  const db = ctx.db<typeof schema>();
  const [existing] = await db.select().from(schema.trendingState);
  if (existing) {
    await db
      .update(schema.trendingState)
      .set({ status, error, updatedAt })
      .where(eq(schema.trendingState.id, existing.id));
  } else {
    await db.insert(schema.trendingState).values({ id: 1, status, error, updatedAt });
  }
}

// ---------- auto layout detection (facecam + gameplay boxes) ----------

interface DetectedBox {
  x: number;
  y: number;
  w: number;
  h: number;
}

const DEFAULT_GAME_BOX: DetectedBox = { x: 0, y: 0, w: 0.76, h: 1 };
const DEFAULT_CAM_BOX: DetectedBox = { x: 0.78, y: 0.03, w: 0.2, h: 0.3 };

function clampNum(v: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, v));
}

// Model coordinates are fractions of the frame; tolerate percentages too.
function sanitizeBox(
  raw: DetectedBox | null | undefined,
  padFrac = 0,
): DetectedBox | null {
  if (!raw) return null;
  let { x, y, w, h } = raw;
  if (![x, y, w, h].every((n) => Number.isFinite(n))) return null;
  if (Math.max(Math.abs(x), Math.abs(y), Math.abs(w), Math.abs(h)) > 1.5) {
    x /= 100; y /= 100; w /= 100; h /= 100;
  }
  if (w <= 0 || h <= 0) return null;
  if (padFrac > 0) {
    x -= w * padFrac;
    y -= h * padFrac;
    w *= 1 + padFrac * 2;
    h *= 1 + padFrac * 2;
  }
  w = clampNum(w, 0.08, 1);
  h = clampNum(h, 0.08, 1);
  x = clampNum(x, 0, 1 - w);
  y = clampNum(y, 0, 1 - h);
  return {
    x: Math.round(x * 1000) / 1000,
    y: Math.round(y * 1000) / 1000,
    w: Math.round(w * 1000) / 1000,
    h: Math.round(h * 1000) / 1000,
  };
}

function boxOverlap(a: DetectedBox, b: DetectedBox): number {
  const ox = Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x));
  const oy = Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y));
  return ox * oy;
}

// Largest rectangle beside the cam inset, so the GAME crop never includes
// the facecam. Falls back to the full frame when the cam is central/large.
function gameBoxBesideCam(cam: DetectedBox): DetectedBox {
  const candidates: DetectedBox[] = [
    { x: 0, y: 0, w: cam.x, h: 1 },
    { x: cam.x + cam.w, y: 0, w: 1 - (cam.x + cam.w), h: 1 },
    { x: 0, y: 0, w: 1, h: cam.y },
    { x: 0, y: cam.y + cam.h, w: 1, h: 1 - (cam.y + cam.h) },
  ].filter((b) => b.w >= 0.35 && b.h >= 0.35);
  candidates.sort((a, b) => b.w * b.h - a.w * a.h);
  return sanitizeBox(candidates[0]) ?? { x: 0, y: 0, w: 1, h: 1 };
}

// ---------- actions ----------

export const Actions = {
  listJobs: defineAction({
    description: "Lists this device's clipping jobs, newest first, with status, stage and progress.",
    request: z.object({ ...authShape }),
    response: z.object({ jobs: z.array(jobSchema) }),
    async handler(ctx, args) {
      const device = validDeviceId(args.deviceId);
      if (!device) return { jobs: [] };
      const db = ctx.db<typeof schema>();
      const rows = await db
        .select()
        .from(schema.jobs)
        .where(
          isDirectOwner(ctx)
            ? or(eq(schema.jobs.deviceId, device), isNull(schema.jobs.deviceId))
            : eq(schema.jobs.deviceId, device),
        )
        .orderBy(desc(schema.jobs.id));
      const mine = rows.map((j) => j.id);
      const allClips = mine.length
        ? await db.select().from(schema.clips).where(inArray(schema.clips.jobId, mine))
        : [];
      return {
        jobs: await Promise.all(
          rows.map((job) => jobToClient(ctx, job, allClips.filter((c) => c.jobId === job.id))),
        ),
      };
    },
  }),

  listClips: defineAction({
    description: "Lists clips (planned, processing and ready) newest first, optionally for one job.",
    request: z.object({ ...authShape, jobId: z.number().int().positive().optional() }),
    response: z.object({ clips: z.array(clipSchema) }),
    async handler(ctx, args) {
      const device = validDeviceId(args.deviceId);
      if (!device) return { clips: [] };
      const db = ctx.db<typeof schema>();
      const jobRows = await db
        .select()
        .from(schema.jobs)
        .where(
          isDirectOwner(ctx)
            ? or(eq(schema.jobs.deviceId, device), isNull(schema.jobs.deviceId))
            : eq(schema.jobs.deviceId, device),
        );
      const mine = new Set(jobRows.map((j) => j.id));
      const rows = args.jobId
        ? mine.has(args.jobId)
          ? await db
              .select()
              .from(schema.clips)
              .where(eq(schema.clips.jobId, args.jobId))
              .orderBy(asc(schema.clips.slotIndex))
          : []
        : mine.size
          ? await db
              .select()
              .from(schema.clips)
              .where(inArray(schema.clips.jobId, [...mine]))
              .orderBy(desc(schema.clips.id))
          : [];
      const byId = new Map(jobRows.map((j) => [j.id, j]));
      return {
        clips: await Promise.all(rows.map((clip) => clipToClient(ctx, clip, byId.get(clip.jobId)))),
      };
    },
  }),

  createJob: defineAction({
    description:
      "Creates a clipping job from a YouTube, Twitch or Kick link with layout, caption template and quality settings. Call processJob next to render.",
    request: z.object({
      ...authShape,
      url: z.string().trim().min(1).max(2000),
      knownTitle: z.string().max(300).optional(),
      knownDurationSec: z.number().int().min(0).max(200000).optional(),
      ...settingsShape,
    }),
    response: createJobResponse,
    async handler(ctx, args) {
      const device = validDeviceId(args.deviceId);
      if (!device)
        return { ok: false, jobId: null, error: "Please reopen the app and try again." };
      const limit = await deviceJobLimitError(ctx, device);
      if (limit) return { ok: false, jobId: null, error: limit };
      const parsed = parseSourceUrl(args.url);
      if (!parsed.ok) return { ok: false, jobId: null, error: parsed.error };
      const resolved = resolveSettings(args);
      if ("error" in resolved) return { ok: false, jobId: null, error: resolved.error };
      const job = await insertJob(ctx, {
        platform: parsed.platform,
        sourceKind: parsed.kind,
        sourceUrl: parsed.normalizedUrl,
        sourceTitle: args.knownTitle ?? null,
        sourceBlobKey: null,
        sourceCachePath: null,
        sourceDurationSec: args.knownDurationSec ?? null,
        settings: args,
        clipCount: resolved.clipCount,
        clipLengthSec: resolved.clipLengthSec,
        deviceId: device,
      });
      return { ok: true, jobId: job.id, error: null };
    },
  }),

  createUploadJob: defineAction({
    description:
      "Creates a clipping job from a video uploaded from the user's phone. Call processJob next to render.",
    request: z.object({
      ...authShape,
      fileName: z.string().trim().min(1).max(200),
      mimeType: z.string().max(100),
      videoBase64: z.string().min(1),
      ...settingsShape,
    }),
    response: createJobResponse,
    privileged: [clipEngine.saveUpload],
    async handler(ctx, args) {
      const device = validDeviceId(args.deviceId);
      if (!device)
        return { ok: false, jobId: null, error: "Please reopen the app and try again." };
      const limit = await deviceJobLimitError(ctx, device);
      if (limit) return { ok: false, jobId: null, error: limit };
      const resolved = resolveSettings(args);
      if ("error" in resolved) return { ok: false, jobId: null, error: resolved.error };
      if (!args.mimeType.startsWith("video/"))
        return { ok: false, jobId: null, error: "Please upload a video file." };
      const bytes = decodeBase64(args.videoBase64);
      if (!bytes || bytes.length < 1024)
        return { ok: false, jobId: null, error: "The video file did not arrive correctly. Choose it again." };
      if (bytes.length > 60 * 1024 * 1024)
        return {
          ok: false,
          jobId: null,
          error: "This video is larger than 60MB. Upload a smaller file or paste a link.",
        };
      const ext = args.mimeType.includes("quicktime") ? "mov" : "mp4";
      const sourceBlobKey = `uploads/${crypto.randomUUID()}.${ext}`;
      await ctx.blobs.put(sourceBlobKey, bytes, { contentType: args.mimeType });
      const saved = await ctx.executePrivileged(clipEngine.saveUpload, {
        cacheDir: cacheDir(ctx),
        fileName: `upload-${Date.now()}.${ext}`,
        base64: args.videoBase64,
      });
      if (!saved.ok || !saved.path)
        return { ok: false, jobId: null, error: saved.error ?? "The upload could not be saved." };
      if (args.mode === "manual" && (args.manualEndSec ?? 0) > saved.durationSec + 2)
        return {
          ok: false,
          jobId: null,
          error: `This video is only ${Math.round(saved.durationSec)} seconds long. Pick an end time within the video.`,
        };
      const job = await insertJob(ctx, {
        platform: "upload",
        sourceKind: "upload",
        sourceUrl: "",
        sourceTitle: args.fileName,
        sourceBlobKey,
        sourceCachePath: saved.path,
        sourceDurationSec: Math.round(saved.durationSec),
        settings: args,
        clipCount: resolved.clipCount,
        clipLengthSec: resolved.clipLengthSec,
        deviceId: device,
      });
      return { ok: true, jobId: job.id, error: null };
    },
  }),

  probeMetaFast: defineAction({
    description:
      "Fast title/author/thumbnail lookup for a pasted link (YouTube oEmbed), shown while the full probe runs.",
    request: z.object({ ...authShape, url: z.string().trim().min(1).max(2000) }),
    response: z.object({
      ok: z.boolean(),
      title: z.string().nullable(),
      author: z.string().nullable(),
      thumbnailUrl: z.string().nullable(),
      thumbnailBase64: z.string().nullable(),
      thumbnailMimeType: z.string().nullable(),
    }),
    async handler(_ctx, args) {
      const empty = {
        ok: false, title: null, author: null, thumbnailUrl: null,
        thumbnailBase64: null, thumbnailMimeType: null,
      };
      const parsed = parseSourceUrl(args.url);
      if (!parsed.ok || parsed.platform !== "youtube") return empty;
      try {
        const res = await fetch(
          `https://www.youtube.com/oembed?url=${encodeURIComponent(parsed.normalizedUrl)}&format=json`,
          { signal: AbortSignal.timeout(8000) },
        );
        if (!res.ok) return empty;
        const data = (await res.json()) as {
          title?: string;
          author_name?: string;
          thumbnail_url?: string;
        };
        const thumb = await fetchImageBase64(data.thumbnail_url ?? null);
        return {
          ok: true,
          title: data.title ?? null,
          author: data.author_name ?? null,
          thumbnailUrl: data.thumbnail_url ?? null,
          thumbnailBase64: thumb?.base64 ?? null,
          thumbnailMimeType: thumb?.mimeType ?? null,
        };
      } catch {
        return empty;
      }
    },
  }),

  probeSource: defineAction({
    description:
      "Reads a stream/video link fully: title, duration, live status, viewers and a real frame for placing the GAME/CAM boxes.",
    request: z.object({ ...authShape, url: z.string().trim().min(1).max(2000) }),
    response: z.object({
      ok: z.boolean(),
      error: z.string().nullable(),
      title: z.string().nullable(),
      uploader: z.string().nullable(),
      durationSec: z.number().nullable(),
      isLive: z.boolean(),
      viewers: z.number().nullable(),
      startedAtSec: z.number().nullable(),
      thumbnailUrl: z.string().nullable(),
      thumbnailBase64: z.string().nullable(),
      thumbnailMimeType: z.string().nullable(),
      frameBase64: z.string().nullable(),
      frameAtSec: z.number().nullable(),
    }),
    privileged: [clipEngine.probeSource],
    async handler(ctx, args) {
      const parsed = parseSourceUrl(args.url);
      if (!parsed.ok) {
        return {
          ok: false, error: parsed.error, title: null, uploader: null,
          durationSec: null, isLive: false, viewers: null, startedAtSec: null,
          thumbnailUrl: null, thumbnailBase64: null, thumbnailMimeType: null,
          frameBase64: null, frameAtSec: null,
        };
      }
      const info = await ctx.executePrivileged(clipEngine.probeSource, {
        url: parsed.normalizedUrl,
        cacheDir: cacheDir(ctx),
        captionLang: "auto",
      });
      if (info.ok && info.streamUrls.length > 0) {
        // Cache for analyze so "Clip it" starts rendering immediately.
        const prior = await loadSourceCacheByUrl(ctx, parsed.normalizedUrl).catch(() => null);
        await saveSourceCache(ctx, parsed.normalizedUrl, "auto", {
          title: info.title,
          uploader: info.uploader,
          durationSec: info.durationSec,
          isLive: info.isLive,
          thumbnailUrl: info.thumbnailUrl,
          streamUrls: info.streamUrls,
          previewUrls: info.previewUrls.length ? info.previewUrls : prior?.previewUrls,
          dataUrls: info.dataUrls.length ? info.dataUrls : prior?.dataUrls,
          heatmap: info.heatmap,
          chapters: info.chapters,
          cues: info.cues,
          liveEdgeSq: info.liveEdgeSq,
          liveSegDur: info.liveSegDur,
        }).catch(() => undefined);
      }
      const thumb = info.ok
        ? await fetchImageBase64(info.thumbnailUrl)
        : null;
      return {
        ok: info.ok,
        error: info.error,
        title: info.title,
        uploader: info.uploader,
        durationSec: info.durationSec,
        isLive: info.isLive,
        viewers: info.viewers,
        startedAtSec: info.startedAtSec,
        thumbnailUrl: info.thumbnailUrl,
        thumbnailBase64: thumb?.base64 ?? null,
        thumbnailMimeType: thumb?.mimeType ?? null,
        frameBase64: info.frameBase64,
        frameAtSec: info.frameAtSec,
      };
    },
  }),

  detectLayout: defineAction({
    description:
      "Auto-detects the facecam (CAM) and gameplay/main-video (GAME) regions in a real frame from the video, so the layout boxes start already placed. The user can drag them afterwards.",
    request: z.object({
      ...authShape,
      frameBase64: z.string().min(100).max(3_000_000),
      mimeType: z.enum(["image/jpeg", "image/png"]).default("image/jpeg"),
      title: z.string().max(300).optional(),
    }),
    response: z.object({
      ok: z.boolean(),
      faceFound: z.boolean(),
      gameBox: z.object({ x: z.number(), y: z.number(), w: z.number(), h: z.number() }),
      camBox: z.object({ x: z.number(), y: z.number(), w: z.number(), h: z.number() }),
      suggestedLayout: z.string().nullable(),
      confidence: z.number(),
      note: z.string(),
    }),
    async handler(ctx, args) {
      const fallback = {
        ok: false,
        faceFound: false,
        gameBox: DEFAULT_GAME_BOX,
        camBox: DEFAULT_CAM_BOX,
        suggestedLayout: null,
        confidence: 0,
        note: "Auto-detect could not read this frame. Boxes are placed in the usual spots — drag them to adjust.",
      };
      try {
        const out = await ctx.inference.complete(
          [
            "This image is one frame from a video or live stream that will be clipped into a vertical 9:16 short.",
            args.title ? `Video title: "${args.title}"` : "",
            "Find two regions. Coordinates are fractions of the whole image: x and y are the top-left corner (0 = left/top edge, 1 = right/bottom edge), w and h are width and height as fractions.",
            "1. CAM region: if there is a picture-in-picture facecam inset (a small rectangle, usually in a corner, showing the streamer/creator), give the box tightly covering that whole inset rectangle including its background, not just the face. If there is no inset but a real person is clearly visible (podcast, talking head, reaction), give the box around that person's head and shoulders. If no real person is visible, set faceFound to false and camBox to null. Do not mistake game characters, avatars, posters or thumbnail art for a facecam.",
            "2. GAME region: the main content area (gameplay, or the main video if it is not a game). If a facecam inset overlays one corner, the GAME box should be the largest rectangle of main content that does not include the inset. If there is no inset, the GAME box is usually the full frame.",
            "3. suggestedLayout: pick the best vertical layout style for this frame: split (game top, cam bottom), circle_cam or cam_box (full game with small cam overlay), game_only (no person), whole (nothing should be cropped), big_cam (person matters most, game below), cam_top (cam top, game bottom), side_cam, full_cam (person fills the clip).",
            "confidence is 0 to 1 for how sure you are about the CAM region. note is one short plain-English sentence saying what you found, for example where the facecam is.",
          ]
            .filter(Boolean)
            .join("\n"),
          {
            schema: z.object({
              faceFound: z.boolean(),
              camBox: z
                .object({ x: z.number(), y: z.number(), w: z.number(), h: z.number() })
                .nullable(),
              gameBox: z
                .object({ x: z.number(), y: z.number(), w: z.number(), h: z.number() })
                .nullable(),
              suggestedLayout: z.enum([
                "split", "circle_cam", "game_only", "whole", "big_cam",
                "cam_box", "cam_game", "cam_top", "free_cam", "side_cam",
                "triple", "two_cams", "full_cam", "blur_cam", "polaroid",
                "square",
              ]),
              confidence: z.number(),
              note: z.string(),
            }),
            images: [
              {
                dataBase64: args.frameBase64.replace(/^data:[^;]+;base64,/, ""),
                mimeType: args.mimeType,
                filename: "frame.jpg",
                caption: "One frame from the video. Locate the facecam inset and the main gameplay/video region.",
              },
            ],
            timeout_secs: 25,
          },
        );
        const cam = out.faceFound ? sanitizeBox(out.camBox, 0.04) : null;
        // A "cam" covering almost everything or a speck is not a facecam.
        const camUsable =
          cam !== null && cam.w * cam.h <= 0.72 && cam.w >= 0.07 && cam.h >= 0.07;
        if (!camUsable) {
          return {
            ok: true,
            faceFound: false,
            gameBox: sanitizeBox(out.gameBox) ?? { x: 0, y: 0, w: 1, h: 1 },
            camBox: DEFAULT_CAM_BOX,
            suggestedLayout: out.suggestedLayout,
            confidence: clampNum(out.confidence, 0, 1),
            note: "No facecam found in this frame, so the CAM box is placed in the top-right corner. Drag it if your facecam is somewhere else.",
          };
        }
        let game = sanitizeBox(out.gameBox);
        if (!game || boxOverlap(game, cam) > 0.35 * cam.w * cam.h) {
          game = gameBoxBesideCam(cam);
        }
        return {
          ok: true,
          faceFound: true,
          gameBox: game,
          camBox: cam,
          suggestedLayout: out.suggestedLayout,
          confidence: clampNum(out.confidence, 0, 1),
          note: out.note.trim().slice(0, 220) || "Facecam and gameplay detected.",
        };
      } catch {
        return fallback;
      }
    },
  }),

  getFilmstrip: defineAction({
    description:
      "Loads preview thumbnail frames for a 5 or 10 minute window of a video, for the moment picker timeline.",
    request: z.object({
      ...authShape,
      url: z.string().trim().min(1).max(2000),
      startSec: z.number().int().min(0).max(86400),
      windowSec: z.number().int().min(60).max(900),
    }),
    response: z.object({
      ok: z.boolean(),
      error: z.string().nullable(),
      frames: z.array(z.object({ atSec: z.number(), base64: z.string() })),
      tookMs: z.number(),
    }),
    privileged: [clipEngine.filmstrip],
    async handler(ctx, args) {
      const started = Date.now();
      const parsed = parseSourceUrl(args.url);
      if (!parsed.ok)
        return { ok: false, error: parsed.error, frames: [], tookMs: Date.now() - started };
      const cached = await loadSourceCacheByUrl(ctx, parsed.normalizedUrl).catch(() => null);
      const res = await ctx.executePrivileged(clipEngine.filmstrip, {
        url: parsed.normalizedUrl,
        streamUrls: cached?.previewUrls?.length ? cached.previewUrls : cached?.streamUrls ?? [],
        startSec: args.startSec,
        windowSec: args.windowSec,
        cacheDir: cacheDir(ctx),
      });
      return { ...res, tookMs: Date.now() - started };
    },
  }),

  getPreviewSegment: defineAction({
    description:
      "Builds a real playable preview video of the picked moment range and returns its URL, so the editor preview actually plays on the phone. Cached per link and range.",
    request: z.object({
      ...authShape,
      url: z.string().trim().min(1).max(2000),
      startSec: z.number().min(0).max(86400),
      endSec: z.number().min(1).max(86400),
    }),
    response: z.object({
      ok: z.boolean(),
      error: z.string().nullable(),
      videoUrl: z.string().nullable(),
      durationSec: z.number(),
      previewEndSec: z.number(),
      cached: z.boolean(),
      tookMs: z.number(),
      debug: z.string(),
    }),
    privileged: [clipEngine.previewSegment],
    async handler(ctx, args) {
      const started = Date.now();
      const parsed = parseSourceUrl(args.url);
      const startSec = Math.floor(args.startSec);
      // 15s preview cap: segment download is throttled, bytes are time.
      const previewEndSec = Math.min(Math.ceil(args.endSec), startSec + 15);
      const fail = (error: string) => ({
        ok: false, error, videoUrl: null, durationSec: 0,
        previewEndSec, cached: false, tookMs: Date.now() - started, debug: "",
      });
      if (!parsed.ok) return fail(parsed.error);
      if (previewEndSec <= startSec) return fail("End time must be after start time.");
      const key = previewBlobKey(parsed.normalizedUrl, startSec, previewEndSec);
      const existing = await ctx.blobs.head(key).catch(() => null);
      if (existing) {
        const videoUrl = await ctx.blobs.getUrl(key).catch(() => null);
        if (videoUrl) {
          return {
            ok: true, error: null, videoUrl,
            durationSec: previewEndSec - startSec, previewEndSec, cached: true,
            tookMs: Date.now() - started, debug: "cache-hit",
          };
        }
      }
      const cached = await loadSourceCacheByUrl(ctx, parsed.normalizedUrl).catch(() => null);
      const res = await ctx.executePrivileged(clipEngine.previewSegment, {
        url: parsed.normalizedUrl,
        streamUrls: cached?.previewUrls?.length ? cached.previewUrls : cached?.streamUrls ?? [],
        startSec,
        endSec: previewEndSec,
        cacheDir: cacheDir(ctx),
      });
      if (!res.ok || !res.base64) return fail(res.error ?? "Preview could not be loaded. Tap Retry.");
      const bytes = decodeBase64(res.base64);
      if (!bytes) return fail("Preview could not be prepared. Tap Retry.");
      await ctx.blobs.put(key, bytes, { contentType: "video/mp4" });
      const videoUrl = await ctx.blobs.getUrl(key).catch(() => null);
      if (!videoUrl) return fail("Preview was made but could not be opened. Tap Retry.");
      return {
        ok: true, error: null, videoUrl,
        durationSec: res.durationSec, previewEndSec, cached: false,
        tookMs: Date.now() - started, debug: res.debug,
      };
    },
  }),

  getLayoutFrame: defineAction({
    description:
      "Pulls a sharp real frame from the video at the exact moment the user picked, so the GAME/CAM boxes are placed on a clear gameplay shot (never the thumbnail). Cached per link and second.",
    request: z.object({
      ...authShape,
      url: z.string().trim().min(1).max(2000),
      atSec: z.number().min(0).max(86400),
    }),
    response: z.object({
      ok: z.boolean(),
      error: z.string().nullable(),
      frameBase64: z.string().nullable(),
      atSec: z.number(),
      cached: z.boolean(),
      tookMs: z.number(),
      debug: z.string(),
    }),
    privileged: [clipEngine.layoutFrame],
    async handler(ctx, args) {
      const started = Date.now();
      const atSec = Math.floor(args.atSec);
      const fail = (error: string) => ({
        ok: false, error, frameBase64: null, atSec,
        cached: false, tookMs: Date.now() - started, debug: "",
      });
      const parsed = parseSourceUrl(args.url);
      if (!parsed.ok) return fail(parsed.error);
      const key = previewBlobKey(parsed.normalizedUrl, atSec, atSec)
        .replace("previews/", "frames/")
        .replace(".mp4", ".jpg");
      const existing = await ctx.blobs.head(key).catch(() => null);
      if (existing) {
        const bytes = await fetchBlobBytes(ctx, key).catch(() => null);
        if (bytes && bytes.length > 5000) {
          return {
            ok: true, error: null,
            frameBase64: encodeBase64(bytes),
            atSec, cached: true, tookMs: Date.now() - started, debug: "cache-hit",
          };
        }
      }
      const cached = await loadSourceCacheByUrl(ctx, parsed.normalizedUrl).catch(() => null);
      const res = await ctx.executePrivileged(clipEngine.layoutFrame, {
        url: parsed.normalizedUrl,
        // 480p data URLs (854px frame, half the segment bytes of 720p):
        // sharp enough to see the facecam boundary, far faster to pull.
        streamUrls: cached?.dataUrls?.length ? cached.dataUrls : cached?.streamUrls ?? [],
        atSec,
        cacheDir: cacheDir(ctx),
      });
      if (!res.ok || !res.base64)
        return fail(res.error ?? "A sharp frame could not be pulled. Tap Retry.");
      const bytes = decodeBase64(res.base64);
      if (bytes && bytes.length > 5000) {
        await ctx.blobs
          .put(key, bytes, { contentType: "image/jpeg", public: true })
          .catch(() => undefined);
      }
      return {
        ok: true, error: null, frameBase64: res.base64,
        atSec: res.atSec, cached: false, tookMs: Date.now() - started,
        debug: res.debug,
      };
    },
  }),

  processStep: defineAction({
    description:
      "Runs ONE step of the fast clip pipeline (analyze the link, or download+render one clip part). Call repeatedly until done; keep returned parts and send them to joinClip when needsJoin is true.",
    request: z.object({
      ...authShape,
      jobId: z.number().int().positive(),
      clipId: z.number().int().positive().optional(),
      heldParts: z
        .array(z.object({ clipId: z.number().int(), count: z.number().int().min(0) }))
        .optional(),
      sourceBase64: z.string().optional(),
      driverId: z.string().max(64).optional(),
    }),
    response: z.object({
      ok: z.boolean(),
      done: z.boolean(),
      note: z.string(),
      partBase64: z.string().nullable(),
      partIndex: z.number(),
      clipId: z.number(),
      needsJoin: z.boolean(),
    }),
    privileged: [clipEngine.analyzeSource, clipEngine.renderClip, clipEngine.dubVoice],
    async handler(ctx, args) {
      if (!(await ownJob(ctx, args.jobId, args.deviceId)))
        return {
          ok: false, done: true, note: "This job was not found on this device.",
          partBase64: null, partIndex: 0, clipId: 0, needsJoin: false,
        };
      return processStepInternal(
        ctx,
        args.jobId,
        args.clipId,
        args.heldParts ?? [],
        args.sourceBase64 ?? null,
        args.driverId ?? null,
      );
    },
  }),

  joinClip: defineAction({
    description:
      "Joins rendered clip parts (held by the client) into the final MP4 and saves it.",
    request: z.object({
      ...authShape,
      clipId: z.number().int().positive(),
      partsBase64: z.array(z.string()).max(30),
    }),
    response: z.object({ ok: z.boolean(), done: z.boolean(), note: z.string() }),
    privileged: [clipEngine.concatParts],
    async handler(ctx, args) {
      if (!(await ownClip(ctx, args.clipId, args.deviceId)))
        return { ok: false, done: true, note: "This clip was not found on this device." };
      return joinClipInternal(ctx, args.clipId, args.partsBase64);
    },
  }),

  joinParts: defineAction({
    description:
      "Joins two rendered parts into one and returns the merged bytes, so large clips join in small steps.",
    request: z.object({
      ...authShape,
      partsBase64: z.array(z.string()).length(2),
    }),
    response: z.object({
      ok: z.boolean(),
      base64: z.string().nullable(),
      note: z.string(),
    }),
    privileged: [clipEngine.concatParts],
    async handler(ctx, args) {
      if (!validDeviceId(args.deviceId))
        return { ok: false, base64: null, note: "Please reopen the app and try again." };
      const res = await ctx.executePrivileged(clipEngine.concatParts, {
        paths: [],
        partsBase64: args.partsBase64,
        cacheDir: cacheDir(ctx),
        outName: `merge-${Date.now()}.mp4`,
      });
      return {
        ok: res.ok && !!res.base64,
        base64: res.base64,
        note: res.error ?? "Parts joined.",
      };
    },
  }),

  markClipFailed: defineAction({
    description:
      "Marks a clip as needing attention with an honest reason after the client exhausted its join attempts.",
    request: z.object({
      ...authShape,
      clipId: z.number().int().positive(),
      note: z.string().min(1).max(300),
    }),
    response: z.object({ ok: z.boolean() }),
    async handler(ctx, args) {
      if (!(await ownClip(ctx, args.clipId, args.deviceId))) return { ok: false };
      await failClip(ctx, args.clipId, args.note);
      return { ok: true };
    },
  }),

  joinClipChunk: defineAction({
    description:
      "Joins a clip's stored parts and returns one chunk of the finished MP4, so large clips never travel in a single payload.",
    request: z.object({
      ...authShape,
      clipId: z.number().int().positive(),
      offset: z.number().int().min(0),
      length: z.number().int().min(1024).max(2000000),
    }),
    response: z.object({
      ok: z.boolean(),
      base64: z.string().nullable(),
      totalBytes: z.number(),
      posterBase64: z.string().nullable(),
      note: z.string(),
    }),
    privileged: [clipEngine.concatParts],
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const owned = await ownClip(ctx, args.clipId, args.deviceId);
      if (!owned)
        return { ok: false, base64: null, totalBytes: 0, posterBase64: null, note: "Clip not found." };
      const clip = owned.clip;
      let keys: string[] = [];
      try {
        keys = (JSON.parse(clip.partPaths ?? "[]") as (string | null)[]).filter(
          (k): k is string => !!k,
        );
      } catch {
        keys = [];
      }
      if (keys.length === 0)
        return { ok: false, base64: null, totalBytes: 0, posterBase64: null, note: "No stored parts to join." };
      const partUrls: string[] = [];
      for (const key of keys) {
        try {
          partUrls.push(await ctx.blobs.getUrl(key, { public: true }));
        } catch {
          return { ok: false, base64: null, totalBytes: 0, posterBase64: null, note: "A stored part could not be shared with the join engine." };
        }
      }
      // Deterministic join file per clip+parts: chunks after the first
      // slice the already-joined file instead of re-joining everything.
      let keysHash = 0;
      for (const k of keys)
        for (let i = 0; i < k.length; i++)
          keysHash = (Math.imul(keysHash, 31) + k.charCodeAt(i)) >>> 0;
      const res = await ctx.executePrivileged(clipEngine.concatParts, {
        paths: [],
        partsBase64: [],
        partUrls,
        cacheDir: cacheDir(ctx),
        outName: `join-${clip.id}-${keys.length}-${keysHash.toString(16)}.mp4`,
        final: true,
        offset: args.offset,
        length: args.length,
      });
      if (res.ok && res.sizeBytes > 0) {
        const pct = Math.min(
          100,
          Math.round(((args.offset + args.length) / res.sizeBytes) * 100),
        );
        await db
          .update(schema.clips)
          .set({
            stage: `Finishing clip · ${pct}%`,
            updatedAt: new Date(),
          })
          .where(eq(schema.clips.id, clip.id))
          .catch(() => undefined);
        ctx.invalidateQueries();
      }
      return {
        ok: res.ok && !!res.base64,
        base64: res.base64,
        totalBytes: res.sizeBytes,
        posterBase64: args.offset === 0 ? res.posterBase64 : null,
        note: res.error ?? "Chunk ready.",
      };
    },
  }),

  saveJoinedClip: defineAction({
    description:
      "Saves the client-assembled finished MP4 for a clip and marks it ready.",
    request: z.object({
      ...authShape,
      clipId: z.number().int().positive(),
      videoBase64: z.string().min(1000),
      posterBase64: z.string().nullable().optional(),
    }),
    response: z.object({ ok: z.boolean(), note: z.string() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const owned = await ownClip(ctx, args.clipId, args.deviceId);
      if (!owned) return { ok: false, note: "Clip not found." };
      const { clip, job } = owned;
      const bytes = decodeBase64(args.videoBase64);
      if (!bytes || bytes.length < 1024)
        return { ok: false, note: "The assembled file was empty." };
      const key = `clips/${job.id}/slot-${clip.slotIndex}-${Date.now()}.mp4`;
      await ctx.blobs.put(key, bytes, { contentType: "video/mp4" });
      let coverBlobKey = clip.coverBlobKey;
      if (args.posterBase64) {
        const poster = decodeBase64(args.posterBase64);
        if (poster && poster.length > 0) {
          coverBlobKey = `covers/${job.id}-slot${clip.slotIndex}-${Date.now()}.jpg`;
          await ctx.blobs
            .put(coverBlobKey, poster, { contentType: "image/jpeg" })
            .catch(() => {
              coverBlobKey = clip.coverBlobKey;
            });
        }
      }
      const cues = clipCues(clip);
      const captionNote =
        [
          clip.dubNote,
          job.captions && cues.length === 0 && !clip.dubScript
            ? "Captions were not available for this source, so the clip has the hook title only. You can add caption text in the clip editor."
            : null,
        ]
          .filter(Boolean)
          .join(" ") || null;
      await db
        .update(schema.clips)
        .set({
          status: "ready",
          stage: "Ready",
          statusNote: captionNote,
          videoBlobKey: key,
          videoSizeBytes: bytes.length,
          coverBlobKey,
          updatedAt: new Date(),
        })
        .where(eq(schema.clips.id, clip.id));
      await recomputeJobStatus(ctx, job.id);
      ctx.invalidateQueries();
      return { ok: true, note: "Clip ready." };
    },
  }),

  spawnAgentRender: defineAction({
    description:
      "Hands one clip to the background agent to render and save when the in-app join cannot finish it.",
    request: z.object({ ...authShape, clipId: z.number().int().positive() }),
    response: z.object({ ok: z.boolean(), note: z.string() }),
    async handler(ctx, args) {
      if (!(await ownClip(ctx, args.clipId, args.deviceId)))
        return { ok: false, note: "Clip not found." };
      return spawnAgentRenderInternal(ctx, args.clipId);
    },
  }),

  generateSuggestion: defineAction({
    description:
      "Generates the hook title suggestion and SEO caption for a job in parallel with rendering.",
    request: z.object({ ...authShape, jobId: z.number().int().positive() }),
    response: z.object({ ok: z.boolean(), note: z.string() }),
    async handler(ctx, args) {
      if (!(await ownJob(ctx, args.jobId, args.deviceId)))
        return { ok: false, note: "Job not found." };
      return generateSuggestionInternal(ctx, args.jobId);
    },
  }),

  retryJob: defineAction({
    description:
      "Resets a job for retry: pending clips restart from download, ready clips are kept. Then drive processStep until done.",
    request: z.object({ ...authShape, jobId: z.number().int().positive() }),
    response: z.object({ ok: z.boolean(), note: z.string() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const job = await ownJob(ctx, args.jobId, args.deviceId);
      if (!job) return { ok: false, note: "This job was not found." };
      const jobClips = await db
        .select()
        .from(schema.clips)
        .where(eq(schema.clips.jobId, job.id));
      for (const clip of jobClips) {
        if (clip.status !== "ready")
          await db
            .update(schema.clips)
            .set({
              status: "queued",
              stage: "Queued",
              statusNote: null,
              partsDone: 0,
              attempts: 0,
              partPaths: null,
              chunkPaths: null,
              updatedAt: new Date(),
            })
            .where(eq(schema.clips.id, clip.id));
      }
      await db
        .update(schema.jobs)
        .set({
          status: "queued",
          stage: "Queued",
          progressPct: 0,
          analyzed: false,
          isLive: false,
          liveEdgeSq: null,
          liveSegDur: null,
          startedAt: new Date(),
          finishedAt: null,
          statusNote: "Retrying. Checking the link again...",
          updatedAt: new Date(),
        })
        .where(eq(schema.jobs.id, job.id));
      ctx.invalidateQueries();
      return { ok: true, note: "Retry queued." };
    },
  }),

  cancelJob: defineAction({
    description: "Cancels a job that is queued or processing.",
    request: z.object({ ...authShape, jobId: z.number().int().positive() }),
    response: z.object({ ok: z.boolean() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const job = await ownJob(ctx, args.jobId, args.deviceId);
      if (!job) return { ok: false };
      await db
        .update(schema.jobs)
        .set({
          status: "failed",
          stage: "Cancelled",
          statusNote: "Cancelled by you. Tap Retry to run it again.",
          updatedAt: new Date(),
        })
        .where(eq(schema.jobs.id, job.id));
      const jobClips = await db
        .select()
        .from(schema.clips)
        .where(eq(schema.clips.jobId, job.id));
      for (const clip of jobClips) {
        if (clip.status === "queued" || clip.status === "processing")
          await db
            .update(schema.clips)
            .set({ status: "needs_attention", stage: "Cancelled", statusNote: "Cancelled.", updatedAt: new Date() })
            .where(eq(schema.clips.id, clip.id));
      }
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  duplicateJob: defineAction({
    description: "Duplicates a job with the same source and settings, optionally with a different layout.",
    request: z.object({
      ...authShape,
      jobId: z.number().int().positive(),
      layout: layoutSchema.optional(),
    }),
    response: createJobResponse,
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const job = await ownJob(ctx, args.jobId, args.deviceId);
      if (!job) return { ok: false, jobId: null, error: "This job was not found." };
      const limit = await deviceJobLimitError(ctx, validDeviceId(args.deviceId) ?? "");
      if (limit) return { ok: false, jobId: null, error: limit };
      const copy = await insertJob(ctx, {
        platform: job.platform,
        sourceKind: job.sourceKind,
        sourceUrl: job.sourceUrl,
        sourceTitle: job.sourceTitle,
        sourceBlobKey: job.sourceBlobKey,
        sourceCachePath: job.sourceCachePath,
        sourceDurationSec: job.sourceDurationSec,
        settings: {
          mode: job.mode,
          clipLengthSec: job.clipLengthSec,
          clipCount: job.clipCount,
          manualStartSec: job.manualStartSec ?? undefined,
          manualEndSec: job.manualEndSec ?? undefined,
          layout: args.layout ?? job.layout,
          layoutSettings: job.layoutSettings ?? undefined,
          captions: job.captions,
          captionTemplate: job.captionTemplate,
          captionSettings: job.captionSettings ?? undefined,
          quality: job.quality,
          hookTitle: job.hookTitle ?? undefined,
          hookStyle: job.hookStyle,
          watermark: job.watermark ?? undefined,
          progressBar: job.progressBar,
          normalizeAudio: job.normalizeAudio,
          audioMode: job.audioMode,
          audioSettings: job.audioSettings ?? undefined,
          punchZoom: job.punchZoom,
          liveBackSec: job.liveBackSec,
          captionLang: job.captionLang,
        },
        clipCount: job.clipCount,
        clipLengthSec: job.clipLengthSec,
        deviceId: validDeviceId(args.deviceId) ?? job.deviceId ?? "",
      });
      await db
        .update(schema.jobs)
        .set({
          sourceAuthor: job.sourceAuthor,
          thumbnailBlobKey: job.thumbnailBlobKey,
          suggestedHook: job.suggestedHook,
          seoCaption: job.seoCaption,
          updatedAt: new Date(),
        })
        .where(eq(schema.jobs.id, copy.id));
      ctx.invalidateQueries();
      return { ok: true, jobId: copy.id, error: null };
    },
  }),

  rerenderClip: defineAction({
    description:
      "Queues one clip for re-render with edited trim, layout, caption template/text and hook settings. Then drive processStep with this clipId until done.",
    request: z.object({
      ...authShape,
      clipId: z.number().int().positive(),
      startSec: z.number().int().min(0).max(86400).optional(),
      endSec: z.number().int().min(1).max(86400).optional(),
      layout: layoutSchema.optional(),
      layoutSettings: z.string().max(4000).optional(),
      captionTemplate: captionTemplateSchema.optional(),
      captionSettings: z.string().max(2000).optional(),
      captionText: z.string().max(6000).optional(),
      captionCues: z.string().max(20000).optional(),
      captionsOn: z.boolean().optional(),
      hook: z.string().trim().max(80).optional(),
      hookStyle: z.enum(["banner", "lime", "minimal", "none"]).optional(),
      hookTemplate: captionTemplateSchema.nullable().optional(),
      hookSettings: z.string().max(2000).nullable().optional(),
      watermark: z.string().trim().max(40).optional(),
      progressBar: z.boolean().optional(),
      normalizeAudio: z.boolean().optional(),
      audioMode: z.enum(AUDIO_MODES).optional(),
      audioSettings: z.string().max(1000).optional(),
      dubScript: z.string().max(20000).optional(),
      punchZoom: z.boolean().optional(),
      quality: z.enum(["data", "fast", "hd"]).optional(),
    }),
    response: z.object({ ok: z.boolean(), note: z.string(), jobId: z.number().nullable() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const owned = await ownClip(ctx, args.clipId, args.deviceId);
      if (!owned) return { ok: false, note: "This clip was not found.", jobId: null };
      const clip0 = owned.clip;
      const job0 = owned.job;
      const start = args.startSec ?? clip0.startSec ?? 0;
      const end = args.endSec ?? clip0.endSec ?? start + 45;
      if (end <= start || end - start < 3 || end - start > 180)
        return { ok: false, note: "Keep the clip between 3 seconds and 3 minutes.", jobId: null };
      const jobUpdates: Partial<JobRow> = {
        status: "processing",
        stage: "Re-rendering",
        finishedAt: null,
        updatedAt: new Date(),
      };
      if (args.captionsOn !== undefined) jobUpdates.captions = args.captionsOn;
      if (args.watermark !== undefined)
        jobUpdates.watermark = args.watermark.trim() ? args.watermark.trim() : null;
      if (args.progressBar !== undefined) jobUpdates.progressBar = args.progressBar;
      if (args.normalizeAudio !== undefined) jobUpdates.normalizeAudio = args.normalizeAudio;
      if (args.punchZoom !== undefined) jobUpdates.punchZoom = args.punchZoom;
      if (args.quality !== undefined && args.quality !== job0.quality) {
        jobUpdates.quality = args.quality;
        jobUpdates.analyzed = false; // stream URLs are quality-specific
      }
      await db.update(schema.jobs).set(jobUpdates).where(eq(schema.jobs.id, job0.id));
      // Edited timed cues from Fix captions: store them and keep
      // captionText identical to the cue lines so clipCues() uses the
      // edited timings instead of spreading lines evenly.
      let editedCues: string | undefined;
      let editedText: string | undefined;
      if (args.captionCues !== undefined) {
        try {
          const parsed = JSON.parse(args.captionCues) as Cue[];
          const clean = parsed
            .filter((c) => c && typeof c.text === "string" && c.text.trim() && c.end > c.start)
            .map((c) => ({
              start: Math.max(0, c.start),
              end: Math.min(end - start, c.end),
              text: c.text.trim(),
            }))
            .filter((c) => c.end > c.start)
            .sort((a, b) => a.start - b.start);
          editedCues = JSON.stringify(clean);
          editedText = clean.map((c) => c.text).join("\n");
        } catch {
          editedCues = undefined;
        }
      }
      await db
        .update(schema.clips)
        .set({
          startSec: start,
          endSec: end,
          layout: args.layout ?? clip0.layout,
          layoutSettings: args.layoutSettings ?? clip0.layoutSettings,
          captionTemplate: args.captionTemplate ?? clip0.captionTemplate,
          captionSettings: args.captionSettings ?? clip0.captionSettings,
          captionText: editedText ?? args.captionText ?? clip0.captionText,
          captionCues: editedCues ?? clip0.captionCues,
          hook: args.hook ?? clip0.hook,
          hookStyle: args.hookStyle ?? clip0.hookStyle,
          hookTemplate: args.hookTemplate !== undefined ? args.hookTemplate : clip0.hookTemplate,
          hookSettings: args.hookSettings !== undefined ? args.hookSettings : clip0.hookSettings,
          audioMode: args.audioMode ?? clip0.audioMode,
          audioSettings: args.audioSettings ?? clip0.audioSettings,
          // Edited dub lines win; a trim change invalidates the old
          // script timings, so it regenerates for the new range.
          dubScript:
            args.dubScript ??
            (start === clip0.startSec && end === clip0.endSec
              ? clip0.dubScript
              : null),
          dubKey:
            args.dubScript !== undefined ||
            start !== clip0.startSec ||
            end !== clip0.endSec
              ? null
              : clip0.dubKey,
          dubNote: args.audioMode === "original" ? null : clip0.dubNote,
          attempts: 0,
          status: "processing",
          stage: "Re-rendering",
          statusNote: null,
          partsDone: 0,
          partPaths: null,
          chunkPaths:
            start === clip0.startSec && end === clip0.endSec
              ? clip0.chunkPaths
              : null,
          updatedAt: new Date(),
        })
        .where(eq(schema.clips.id, clip0.id));
      ctx.invalidateQueries();
      return { ok: true, note: "Re-render started.", jobId: job0.id };
    },
  }),

  makeClipCaptions: defineAction({
    description:
      "Fetches timed caption lines for one clip from the source video's own caption track (Auto/English/Hindi/Hinglish) and saves them on the clip for the Fix captions editor.",
    request: z.object({
      ...authShape,
      clipId: z.number().int().positive(),
      captionLang: z.enum(["auto", "english", "hindi", "hinglish"]).default("auto"),
    }),
    response: z.object({
      ok: z.boolean(),
      note: z.string(),
      cues: z.array(
        z.object({ start: z.number(), end: z.number(), text: z.string() }),
      ),
    }),
    privileged: [clipEngine.analyzeSource],
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const owned = await ownClip(ctx, args.clipId, args.deviceId);
      if (!owned) return { ok: false, note: "This clip was not found.", cues: [] };
      const { clip, job } = owned;
      if (!job || job.platform === "upload")
        return {
          ok: false,
          note: "Uploaded videos have no caption track to read. Add lines manually below.",
          cues: [],
        };
      const start = clip.startSec ?? 0;
      const end = clip.endSec ?? start + 45;
      try {
        const info = await ctx.executePrivileged(clipEngine.analyzeSource, {
          url: job.sourceUrl,
          cacheDir: cacheDir(ctx),
          quality: "data",
          captionLang: args.captionLang,
          captionsOn: true,
        });
        const cues = info.ok ? cuesForRange(info.cues, start, end) : [];
        if (cues.length === 0)
          return {
            ok: false,
            note: "No caption lines were found for this part in that language. Try another language, or add lines manually.",
            cues: [],
          };
        await db
          .update(schema.clips)
          .set({
            captionCues: JSON.stringify(cues),
            captionText: cues.map((c) => c.text).join("\n"),
            updatedAt: new Date(),
          })
          .where(eq(schema.clips.id, clip.id));
        ctx.invalidateQueries();
        return {
          ok: true,
          note: `${cues.length} caption lines loaded from the video. Edit any line, then Export.`,
          cues,
        };
      } catch {
        return {
          ok: false,
          note: "Captions could not be loaded just now. Try again, or add lines manually.",
          cues: [],
        };
      }
    },
  }),

  voiceSample: defineAction({
    description:
      "Returns a short real sample of the Hindi/English male or female dub voice, generated once and cached.",
    request: z.object({
      ...authShape,
      lang: z.enum(["hindi", "english"]),
      gender: z.enum(["male", "female"]),
    }),
    response: z.object({
      ok: z.boolean(),
      url: z.string().nullable(),
      note: z.string(),
    }),
    privileged: [clipEngine.dubVoice],
    async handler(ctx, args) {
      const key = `samples/${args.lang}-${args.gender}.mp3`;
      const existing = await ctx.blobs.head(key).catch(() => null);
      if (existing) {
        return {
          ok: true,
          url: await ctx.blobs.getUrl(key).catch(() => null),
          note: "Sample ready.",
        };
      }
      const text =
        args.lang === "hindi"
          ? "हैलो! मैं आपकी क्लिप की हिंदी आवाज़ हूँ।"
          : "Hello! I am the English voice for your clip.";
      try {
        const res = await ctx.executePrivileged(clipEngine.dubVoice, {
          lines: [{ start: 0, end: 3.5, text }],
          lang: args.lang === "hindi" ? "hi" : "en",
          gender: args.gender,
          speed: 1,
          durationSec: 3.5,
          cacheDir: cacheDir(ctx),
        });
        if (!res.ok || !res.base64)
          return { ok: false, url: null, note: res.error ?? "Sample could not be made. Try again." };
        const bytes = decodeBase64(res.base64);
        if (!bytes) return { ok: false, url: null, note: "Sample could not be made. Try again." };
        await ctx.blobs.put(key, bytes, { contentType: "audio/mpeg", public: true });
        return {
          ok: true,
          url: await ctx.blobs.getUrl(key).catch(() => null),
          note: "Sample ready.",
        };
      } catch (e) {
        return {
          ok: false,
          url: null,
          note: friendlyError(e instanceof Error ? e.message : "Sample failed."),
        };
      }
    },
  }),

  previewDub: defineAction({
    description:
      "Generates the Hindi/English dub script and voice track for one existing clip (clipId) or a picked range of a link (url+startSec+endSec), so the user can hear and edit it before rendering. Edited lines regenerate the voice; unchanged dubs are cached.",
    request: z.object({
      ...authShape,
      clipId: z.number().int().positive().optional(),
      url: z.string().trim().max(2000).optional(),
      startSec: z.number().int().min(0).max(86400).optional(),
      endSec: z.number().int().min(1).max(86400).optional(),
      mode: z.enum(["hindi", "english"]),
      audioSettings: z.string().max(1000).optional(),
      lines: z
        .array(
          z.object({
            start: z.number().min(0),
            end: z.number().min(0),
            text: z.string().trim().min(1).max(320),
          }),
        )
        .max(40)
        .optional(),
    }),
    response: z.object({
      ok: z.boolean(),
      noSpeech: z.boolean(),
      note: z.string(),
      script: z.array(
        z.object({ start: z.number(), end: z.number(), text: z.string() }),
      ),
      audioUrl: z.string().nullable(),
      genMs: z.number(),
      cached: z.boolean(),
    }),
    privileged: [clipEngine.analyzeSource, clipEngine.dubVoice],
    async handler(ctx, args) {
      const settings = parseAudioSettings(args.audioSettings);
      const fail = (note: string, noSpeech = false) => ({
        ok: false, noSpeech, note, script: [], audioUrl: null, genMs: 0, cached: false,
      });
      try {
        if (args.clipId) {
          const db = ctx.db<typeof schema>();
          const owned = await ownClip(ctx, args.clipId, args.deviceId);
          if (!owned) return fail("This clip was not found.");
          const { clip, job } = owned;
          // Persist the choice on the clip so Export renders this audio.
          await db
            .update(schema.clips)
            .set({
              audioMode: args.mode,
              audioSettings: JSON.stringify(settings),
              updatedAt: new Date(),
            })
            .where(eq(schema.clips.id, clip.id));
          const fresh = { ...clip, audioMode: args.mode, audioSettings: JSON.stringify(settings) };
          const dub = await ensureDub(ctx, job, fresh, {
            mode: args.mode,
            settings,
            scriptOverride: args.lines?.length ? args.lines : undefined,
          });
          if (!dub.ok) return fail(dub.note, dub.noSpeech);
          return {
            ok: true,
            noSpeech: false,
            note: dub.note,
            script: dub.script,
            audioUrl: dub.audioKey
              ? await ctx.blobs.getUrl(dub.audioKey).catch(() => null)
              : null,
            genMs: dub.genMs,
            cached: dub.cached,
          };
        }
        // Range preview from Create (no clip row yet).
        const parsed = args.url ? parseSourceUrl(args.url) : null;
        if (!parsed?.ok || args.startSec === undefined || args.endSec === undefined || args.endSec <= args.startSec)
          return fail("Pick a clip range first, then preview the voice.");
        const duration = args.endSec - args.startSec;
        let script = args.lines?.length ? args.lines : [];
        if (script.length === 0) {
          const cached = await loadSourceCacheByUrl(ctx, parsed.normalizedUrl).catch(() => null);
          let cues = cached ? cuesForRange(cached.cues, args.startSec, args.endSec) : [];
          if (cues.length === 0) {
            const info = await ctx.executePrivileged(clipEngine.analyzeSource, {
              url: parsed.normalizedUrl,
              cacheDir: cacheDir(ctx),
              quality: "data",
              captionLang: "auto",
              captionsOn: true,
            });
            cues = info.ok ? cuesForRange(info.cues, args.startSec, args.endSec) : [];
          }
          const spoken = mergeCuesToLines(cues);
          if (spoken.length === 0) return fail(NO_SPEECH_NOTE, true);
          script = await translateLines(ctx, spoken, args.mode, settings.censor);
        }
        const key = dubKeyFor(args.mode, settings, script, duration);
        const cacheKey = hashText(
          `${parsed.normalizedUrl}|${args.startSec}|${args.endSec}|${key}`,
        );
        const db = ctx.db<typeof schema>();
        const [cachedRow] = await db
          .select()
          .from(schema.dubCache)
          .where(eq(schema.dubCache.cacheKey, cacheKey));
        if (cachedRow) {
          return {
            ok: true, noSpeech: false,
            note: "Voice ready (saved).",
            script: parseDubScript(cachedRow.script).length ? parseDubScript(cachedRow.script) : script,
            audioUrl: await ctx.blobs.getUrl(cachedRow.audioBlobKey).catch(() => null),
            genMs: cachedRow.genMs, cached: true,
          };
        }
        const res = await ctx.executePrivileged(clipEngine.dubVoice, {
          lines: script,
          lang: args.mode === "hindi" ? "hi" : "en",
          gender: settings.gender,
          speed: settings.speed,
          durationSec: duration,
          cacheDir: cacheDir(ctx),
        });
        if (!res.ok || !res.base64)
          return fail(res.error ?? "Voice generation failed. Tap Retry.");
        const bytes = decodeBase64(res.base64);
        if (!bytes || bytes.length < 1024) return fail("The generated voice was empty. Tap Retry.");
        const audioKey = `dub/preview-${cacheKey}.mp3`;
        await ctx.blobs.put(audioKey, bytes, { contentType: "audio/mpeg", public: true });
        await db
          .insert(schema.dubCache)
          .values({ cacheKey, script: JSON.stringify(script), audioBlobKey: audioKey, audioBase64: bytes.length <= 1200000 ? res.base64 : null, genMs: res.genMs })
          .catch(() => undefined);
        return {
          ok: true, noSpeech: false,
          note: `${args.mode === "hindi" ? "Hindi" : "English"} voice ready in ${Math.max(1, Math.round(res.genMs / 1000))}s.`,
          script,
          audioUrl: await ctx.blobs.getUrl(audioKey).catch(() => null),
          genMs: res.genMs, cached: false,
        };
      } catch (e) {
        return fail(
          `${friendlyError(e instanceof Error ? e.message : "Voice generation failed.")} Tap Preview voice to retry.`,
        );
      }
    },
  }),

  makeCover: defineAction({
    description: "Creates a cover image for a clip from a frame plus the hook text.",
    request: z.object({
      ...authShape,
      clipId: z.number().int().positive(),
      atSec: z.number().min(0).max(600).default(1),
    }),
    response: z.object({ ok: z.boolean(), note: z.string() }),
    privileged: [clipEngine.makeCover],
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const owned = await ownClip(ctx, args.clipId, args.deviceId);
      if (!owned) return { ok: false, note: "This clip was not found." };
      const { clip, job } = owned;
      const urls =
        job && job.platform !== "upload" ? parseStringArray(job.sourceUrls) : [];
      if (urls.length === 0)
        return {
          ok: false,
          note:
            job?.platform === "upload"
              ? "Covers for uploaded videos need the original file. Re-upload the video to make a cover."
              : "The stream link expired. Retry the job once, then make the cover.",
        };
      const res = await ctx.executePrivileged(clipEngine.makeCover, {
        segmentPath: "",
        sourceBase64: null,
        urls,
        chunkStartSec: (clip.startSec ?? 0) + args.atSec,
        atSec: 0.5,
        hook: clip.hook ?? clip.title ?? "",
        cacheDir: cacheDir(ctx),
      });
      if (!res.ok || !res.base64)
        return { ok: false, note: res.error ?? "Cover could not be created." };
      const bytes = decodeBase64(res.base64);
      if (!bytes) return { ok: false, note: "Cover could not be created." };
      const key = `covers/clip${clip.id}-${Date.now()}.jpg`;
      await ctx.blobs.put(key, bytes, { contentType: "image/jpeg" });
      await db
        .update(schema.clips)
        .set({ coverBlobKey: key, updatedAt: new Date() })
        .where(eq(schema.clips.id, clip.id));
      ctx.invalidateQueries();
      return { ok: true, note: "Cover created. Download it from the clip card." };
    },
  }),

  deleteJob: defineAction({
    description: "Deletes a job, its clips and their stored video/thumbnail files.",
    request: z.object({ ...authShape, jobId: z.number().int().positive() }),
    response: z.object({ ok: z.boolean() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const job = await ownJob(ctx, args.jobId, args.deviceId);
      if (!job) return { ok: false };
      const jobClips = await db
        .select()
        .from(schema.clips)
        .where(eq(schema.clips.jobId, job.id));
      for (const clip of jobClips) {
        if (clip.videoBlobKey) await ctx.blobs.delete(clip.videoBlobKey).catch(() => undefined);
        if (clip.coverBlobKey) await ctx.blobs.delete(clip.coverBlobKey).catch(() => undefined);
      }
      if (job.thumbnailBlobKey) await ctx.blobs.delete(job.thumbnailBlobKey).catch(() => undefined);
      if (job.sourceBlobKey) await ctx.blobs.delete(job.sourceBlobKey).catch(() => undefined);
      await db.delete(schema.clips).where(eq(schema.clips.jobId, job.id));
      await db.delete(schema.jobs).where(eq(schema.jobs.id, job.id));
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  deleteClip: defineAction({
    description: "Deletes one clip and its stored video file.",
    request: z.object({ ...authShape, clipId: z.number().int().positive() }),
    response: z.object({ ok: z.boolean() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const owned = await ownClip(ctx, args.clipId, args.deviceId);
      if (!owned) return { ok: false };
      const clip = owned.clip;
      if (clip.videoBlobKey) await ctx.blobs.delete(clip.videoBlobKey).catch(() => undefined);
      if (clip.coverBlobKey) await ctx.blobs.delete(clip.coverBlobKey).catch(() => undefined);
      await db.delete(schema.clips).where(eq(schema.clips.id, clip.id));
      await recomputeJobStatus(ctx, clip.jobId);
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  updateClipCaption: defineAction({
    description: "Saves the user's edited SEO caption and hashtags for a clip.",
    request: z.object({
      ...authShape,
      clipId: z.number().int().positive(),
      seoCaption: z.string().max(2000),
    }),
    response: z.object({ ok: z.boolean() }),
    async handler(ctx, args) {
      if (!(await ownClip(ctx, args.clipId, args.deviceId))) return { ok: false };
      const db = ctx.db<typeof schema>();
      await db
        .update(schema.clips)
        .set({
          seoCaption: args.seoCaption.trim() ? args.seoCaption : null,
          updatedAt: new Date(),
        })
        .where(eq(schema.clips.id, args.clipId));
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  // ----- saved templates -----

  listTemplates: defineAction({
    description: "Lists the user's saved layout and caption templates.",
    request: z.object({ ...authShape }),
    response: z.object({
      templates: z.array(
        z.object({
          id: z.number(),
          name: z.string(),
          kind: z.enum(["layout", "caption"]),
          layout: layoutSchema.nullable(),
          settings: z.string(),
          createdAt: z.string(),
        }),
      ),
    }),
    async handler(ctx, args) {
      const device = validDeviceId(args.deviceId);
      if (!device) return { templates: [] };
      const db = ctx.db<typeof schema>();
      const rows = await db
        .select()
        .from(schema.templates)
        .where(
          isDirectOwner(ctx)
            ? or(eq(schema.templates.deviceId, device), isNull(schema.templates.deviceId))
            : eq(schema.templates.deviceId, device),
        )
        .orderBy(desc(schema.templates.id));
      return {
        templates: rows.map((row) => ({
          id: row.id,
          name: row.name,
          kind: row.kind,
          layout: row.layout,
          settings: row.settings,
          createdAt: row.createdAt.toISOString(),
        })),
      };
    },
  }),

  saveTemplate: defineAction({
    description: "Saves a layout or caption preset as a reusable template.",
    request: z.object({
      ...authShape,
      name: z.string().trim().min(1).max(60),
      kind: z.enum(["layout", "caption"]),
      layout: layoutSchema.optional(),
      settings: z.string().max(4000),
    }),
    response: z.object({ ok: z.boolean(), id: z.number().nullable() }),
    async handler(ctx, args) {
      const device = validDeviceId(args.deviceId);
      if (!device) return { ok: false, id: null };
      const db = ctx.db<typeof schema>();
      const [row] = await db
        .insert(schema.templates)
        .values({
          deviceId: device,
          name: args.name,
          kind: args.kind,
          layout: args.layout ?? null,
          settings: args.settings,
        })
        .returning();
      ctx.invalidateQueries();
      return { ok: true, id: row?.id ?? null };
    },
  }),

  renameTemplate: defineAction({
    description: "Renames a saved template.",
    request: z.object({
      ...authShape,
      id: z.number().int().positive(),
      name: z.string().trim().min(1).max(60),
    }),
    response: z.object({ ok: z.boolean() }),
    async handler(ctx, args) {
      const device = validDeviceId(args.deviceId);
      if (!device) return { ok: false };
      const db = ctx.db<typeof schema>();
      await db
        .update(schema.templates)
        .set({ name: args.name })
        .where(
          and(eq(schema.templates.id, args.id), eq(schema.templates.deviceId, device)),
        );
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  deleteTemplate: defineAction({
    description: "Deletes a saved template.",
    request: z.object({ ...authShape, id: z.number().int().positive() }),
    response: z.object({ ok: z.boolean() }),
    async handler(ctx, args) {
      const device = validDeviceId(args.deviceId);
      if (!device) return { ok: false };
      const db = ctx.db<typeof schema>();
      await db
        .delete(schema.templates)
        .where(
          and(eq(schema.templates.id, args.id), eq(schema.templates.deviceId, device)),
        );
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  // ----- Trending live streams (real data fetched by the agent) -----

  listTrending: defineAction({
    description:
      "Lists the most recently fetched real live streams for the Trending tab, with fetch status.",
    request: z.object({ ...authShape }),
    response: z.object({
      streams: z.array(
        z.object({
          id: z.number(),
          platform: z.enum(["youtube", "twitch", "kick"]),
          title: z.string(),
          streamer: z.string(),
          category: z.string().nullable(),
          language: z.string().nullable(),
          viewers: z.number().nullable(),
          url: z.string(),
          thumbnailUrl: z.string().nullable(),
          startedAt: z.string().nullable(),
          kind: z.string().nullable(),
          fetchedAt: z.string(),
        }),
      ),
      status: z.enum(["idle", "refreshing", "error"]),
      error: z.string().nullable(),
      updatedAt: z.string().nullable(),
    }),
    async handler(ctx) {
      const db = ctx.db<typeof schema>();
      const rows = await db
        .select()
        .from(schema.trendingStreams)
        .orderBy(desc(schema.trendingStreams.viewers));
      const [state] = await db.select().from(schema.trendingState);
      return {
        streams: await Promise.all(
          rows.map(async (row) => ({
            id: row.id,
            platform: row.platform,
            title: row.title,
            streamer: row.streamer,
            category: row.category,
            language: row.language,
            viewers: row.viewers,
            url: row.url,
            thumbnailUrl: row.thumbnailBlobKey
              ? await ctx.blobs.getUrl(row.thumbnailBlobKey).catch(() => null)
              : null,
            startedAt: row.startedAt ? row.startedAt.toISOString() : null,
            kind: row.kind,
            fetchedAt: row.fetchedAt.toISOString(),
          })),
        ),
        status: state?.status ?? ("idle" as const),
        error: state?.error ?? null,
        updatedAt: state?.updatedAt ? state.updatedAt.toISOString() : null,
      };
    },
  }),

  refreshTrending: defineAction({
    description:
      "Fetches currently-live streams fast (YouTube live catalog across games/podcast/chatting/music/sports/news) and starts a Twitch/Kick supplement fetch.",
    request: z.object({ ...authShape }),
    response: z.object({ ok: z.boolean(), error: z.string().nullable() }),
    privileged: [clipEngine.liveCatalog],
    async handler(ctx) {
      const db = ctx.db<typeof schema>();
      const [state] = await db.select().from(schema.trendingState);
      const refreshingAge = state?.updatedAt
        ? Date.now() - state.updatedAt.getTime()
        : Infinity;
      if (state?.status === "refreshing" && refreshingAge < 90000)
        return { ok: true, error: null };
      // Public throttle: a fresh list is reused for 45s instead of
      // re-running the catalog fetch + background agent for every tap.
      if (state?.status === "idle" && refreshingAge < 45000)
        return { ok: true, error: null };
      await setTrendingState(ctx, "refreshing", null, state?.updatedAt ?? null);
      const callbackToken = crypto.randomUUID();
      await db
        .update(schema.trendingState)
        .set({ callbackToken })
        .where(eq(schema.trendingState.id, 1))
        .catch(() => undefined);
      ctx.invalidateQueries();
      let catalogError: string | null = null;
      try {
        const catalog = await ctx.executePrivileged(clipEngine.liveCatalog, {
          cacheDir: cacheDir(ctx),
        });
        if (catalog.ok && catalog.streams.length > 0) {
          // Replace YouTube rows, keep Twitch/Kick rows until supplement lands.
          const old = await db.select().from(schema.trendingStreams);
          for (const row of old.filter((r) => r.platform === "youtube")) {
            if (row.thumbnailBlobKey)
              await ctx.blobs.delete(row.thumbnailBlobKey).catch(() => undefined);
            await db.delete(schema.trendingStreams).where(eq(schema.trendingStreams.id, row.id));
          }
          for (const stream of catalog.streams) {
            const thumbnailBlobKey = stream.thumbnailUrl
              ? await fetchThumbnail(ctx, stream.thumbnailUrl)
              : null;
            await db.insert(schema.trendingStreams).values({
              platform: stream.platform,
              title: stream.title.slice(0, 300),
              streamer: stream.streamer.slice(0, 120),
              category: stream.category,
              kind: stream.kind,
              language: stream.language,
              viewers: stream.viewers,
              url: stream.url,
              thumbnailBlobKey,
              startedAt: stream.startedAtSec
                ? new Date(stream.startedAtSec * 1000)
                : null,
              fetchedAt: new Date(),
            });
          }
          await setTrendingState(ctx, "idle", null, new Date());
          ctx.invalidateQueries();
        } else {
          catalogError = catalog.error ?? "Live streams could not be fetched.";
        }
      } catch (e) {
        catalogError = e instanceof Error ? e.message : "Live streams could not be fetched.";
      }
      // Twitch/Kick supplement via the background agent (directories are
      // blocked from the server directly). Merges via saveTrending append.
      const message = [
        `Fetch currently-live Twitch and Kick streams for the "Clipping Tool" space (slug: clipping-tool) Trending tab, then save them through the space action saveTrending with append: true.`,
        ``,
        `Browse the public live directories — Twitch (twitch.tv/directory/all sorted by viewers, plus Just Chatting, Podcast/talk shows and top games) and Kick (kick.com/browse, including Just Chatting and slots/IRL if shown). Collect up to 18 streams LIVE right now across both platforms, mixing categories: games (BGMI, Free Fire, GTA, Valorant, Minecraft, PUBG), Podcast, Just Chatting, IRL, Music, Sports, News. Prefer Hindi/Hinglish and English streams.`,
        ``,
        `For each stream record ONLY what you actually observe: platform ("twitch" | "kick"), exact title, streamer/channel name, category/game, kind (one of "Games", "Podcast", "Just Chatting", "IRL", "Music", "Sports", "News"), language if shown, current viewer count as a number (e.g. 64400 for "64.4K"), the stream URL, the thumbnail image URL if visible, and startedMinsAgo as a number if the page shows how long it has been live (e.g. 95 for "1h 35m").`,
        ``,
        `Then call saveTrending {append: true, accessToken: "${callbackToken}", streams: [...]} with those rows. If both directories are blocked or unreachable, call saveTrending {append: true, accessToken: "${callbackToken}", streams: [], error: "<real reason in English>"} instead. NEVER invent streamers, titles, viewer counts or thumbnails. This final saveTrending call is required.`,
      ].join("\n");
      try {
        await ctx.agent.spawnTask(message, {
          expectsAction: "saveTrending",
          dedupeKey: `trending-tk-${Date.now()}`,
        });
      } catch {
        // YouTube catalog already saved; supplement is best-effort.
      }
      if (catalogError) {
        const rows = await db.select().from(schema.trendingStreams);
        if (rows.length === 0) {
          await setTrendingState(ctx, "error", catalogError, state?.updatedAt ?? null);
        } else {
          await setTrendingState(ctx, "idle", null, state?.updatedAt ?? new Date());
        }
        ctx.invalidateQueries();
        return { ok: rows.length > 0, error: catalogError };
      }
      return { ok: true, error: null };
    },
  }),

  saveTrending: defineAction({
    description:
      "Callback for the background agent: replaces the Trending list with real fetched live streams, or records why fetching failed.",
    request: z.object({
      ...authShape,
      streams: z
        .array(
          z.object({
            platform: z.enum(["youtube", "twitch", "kick"]),
            title: z.string().min(1).max(300),
            streamer: z.string().min(1).max(120),
            category: z.string().max(120).optional(),
            kind: z.string().max(40).optional(),
            language: z.string().max(60).optional(),
            viewers: z.number().int().min(0).max(100000000).optional(),
            url: z.string().url().max(500),
            thumbnailUrl: z.string().url().max(1000).optional(),
            startedMinsAgo: z.number().min(0).max(100000).optional(),
          }),
        )
        .max(60),
      error: z.string().max(1000).optional(),
      append: z.boolean().optional(),
    }),
    response: z.object({ ok: z.boolean(), note: z.string() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const [state] = await db.select().from(schema.trendingState);
      if (!state?.callbackToken || args.accessToken !== state.callbackToken)
        return { ok: false, note: "Not authorized." };
      await db
        .update(schema.trendingState)
        .set({ callbackToken: null })
        .where(eq(schema.trendingState.id, state.id))
        .catch(() => undefined);
      if (args.streams.length === 0) {
        if (args.append) {
          const rows = await db.select().from(schema.trendingStreams);
          if (rows.length > 0)
            return { ok: true, note: "Supplement unavailable; existing live list kept." };
        }
        // Keep the last cached list visible; only record the error.
        await setTrendingState(
          ctx,
          "error",
          args.error ?? "Live streams could not be fetched.",
          state?.updatedAt ?? null,
        );
        ctx.invalidateQueries();
        return { ok: false, note: "Trending error saved; cached list kept." };
      }
      const old = await db.select().from(schema.trendingStreams);
      // Append mode (Twitch/Kick supplement): replace only those platforms,
      // keep the fast YouTube catalog. Replace mode swaps everything.
      const platformsInBatch = new Set(args.streams.map((x) => x.platform));
      for (const row of old) {
        if (args.append && !platformsInBatch.has(row.platform)) continue;
        if (row.thumbnailBlobKey)
          await ctx.blobs.delete(row.thumbnailBlobKey).catch(() => undefined);
        await db.delete(schema.trendingStreams).where(eq(schema.trendingStreams.id, row.id));
      }
      for (const stream of args.streams) {
        let thumbnailBlobKey: string | null = null;
        if (stream.thumbnailUrl) {
          thumbnailBlobKey = await fetchThumbnail(ctx, stream.thumbnailUrl);
        }
        await db.insert(schema.trendingStreams).values({
          platform: stream.platform,
          title: stream.title,
          streamer: stream.streamer,
          category: stream.category ?? null,
          kind: stream.kind ?? null,
          language: stream.language ?? null,
          viewers: stream.viewers ?? null,
          url: stream.url,
          thumbnailBlobKey,
          startedAt:
            stream.startedMinsAgo !== undefined
              ? new Date(Date.now() - stream.startedMinsAgo * 60000)
              : null,
          fetchedAt: new Date(),
        });
      }
      await setTrendingState(ctx, "idle", null, new Date());
      ctx.invalidateQueries();
      return { ok: true, note: `${args.streams.length} live streams saved.` };
    },
  }),

  // ----- legacy callbacks (older background tasks may still call these) -----

  saveClipResult: defineAction({
    description:
      "Legacy callback: saves one rendered clip file (videoBase64 via $file) or records why that clip failed.",
    request: z.object({
      ...authShape,
      jobId: z.number().int().positive(),
      slotIndex: z.number().int().min(0).max(20),
      title: z.string().max(200).optional(),
      hook: z.string().max(120).optional(),
      startSec: z.number().min(0).max(86400).optional(),
      endSec: z.number().min(0).max(86400).optional(),
      seoCaption: z.string().max(2000).optional(),
      videoBase64: z.string().optional(),
      error: z.string().max(1000).optional(),
    }),
    response: z.object({ ok: z.boolean(), note: z.string() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const [job] = await db.select().from(schema.jobs).where(eq(schema.jobs.id, args.jobId));
      if (!job || !job.accessToken || args.accessToken !== job.accessToken)
        return { ok: false, note: "Job not found." };
      const jobClips = await db
        .select()
        .from(schema.clips)
        .where(eq(schema.clips.jobId, job.id))
        .orderBy(asc(schema.clips.slotIndex));
      let clip = jobClips.find((c) => c.slotIndex === args.slotIndex);
      if (!clip) {
        const [inserted] = await db
          .insert(schema.clips)
          .values({ jobId: job.id, slotIndex: args.slotIndex, status: "queued" })
          .returning();
        clip = inserted;
      }
      if (!clip) return { ok: false, note: "Clip slot could not be created." };
      if (args.error || !args.videoBase64) {
        await db
          .update(schema.clips)
          .set({
            status: "needs_attention",
            stage: "Needs attention",
            statusNote: args.error ?? "The rendered file was not received, so this clip is not ready.",
            title: args.title ?? clip.title,
            updatedAt: new Date(),
          })
          .where(eq(schema.clips.id, clip.id));
        await recomputeJobStatus(ctx, job.id);
        ctx.invalidateQueries();
        return { ok: false, note: "Clip marked as needs attention." };
      }
      const bytes = decodeBase64(args.videoBase64);
      if (!bytes || bytes.length < 1024 || bytes.length > 80 * 1024 * 1024) {
        await db
          .update(schema.clips)
          .set({
            status: "needs_attention",
            stage: "Needs attention",
            statusNote: "The file was empty or too large, so this clip is not ready.",
            updatedAt: new Date(),
          })
          .where(eq(schema.clips.id, clip.id));
        await recomputeJobStatus(ctx, job.id);
        ctx.invalidateQueries();
        return { ok: false, note: "Invalid file." };
      }
      const key = `clips/${job.id}/slot-${args.slotIndex}-${Date.now()}.mp4`;
      await ctx.blobs.put(key, bytes, { contentType: "video/mp4" });
      if (clip.videoBlobKey && clip.videoBlobKey !== key)
        await ctx.blobs.delete(clip.videoBlobKey).catch(() => undefined);
      await db
        .update(schema.clips)
        .set({
          status: "ready",
          stage: "Ready",
          statusNote: null,
          title: args.title ?? clip.title,
          hook: args.hook ?? clip.hook,
          startSec: args.startSec !== undefined ? Math.round(args.startSec) : clip.startSec,
          endSec: args.endSec !== undefined ? Math.round(args.endSec) : clip.endSec,
          seoCaption: args.seoCaption ?? clip.seoCaption,
          videoBlobKey: key,
          videoSizeBytes: bytes.length,
          updatedAt: new Date(),
        })
        .where(eq(schema.clips.id, clip.id));
      await recomputeJobStatus(ctx, job.id);
      // Backfill source title/author/thumbnail + SEO caption when the
      // background path finished a clip the fast engine never analyzed.
      try {
        let fresh = job;
        if (!fresh.sourceTitle && fresh.platform === "youtube" && fresh.sourceUrl) {
          const res = await fetch(
            `https://www.youtube.com/oembed?url=${encodeURIComponent(fresh.sourceUrl)}&format=json`,
            { signal: AbortSignal.timeout(8000) },
          );
          if (res.ok) {
            const data = (await res.json()) as {
              title?: string;
              author_name?: string;
              thumbnail_url?: string;
            };
            const thumbnailBlobKey =
              fresh.thumbnailBlobKey ??
              (await fetchThumbnail(ctx, data.thumbnail_url ?? null));
            await db
              .update(schema.jobs)
              .set({
                sourceTitle: data.title ?? fresh.sourceTitle,
                sourceAuthor: data.author_name ?? fresh.sourceAuthor,
                thumbnailBlobKey,
                updatedAt: new Date(),
              })
              .where(eq(schema.jobs.id, job.id));
            fresh = { ...fresh, sourceTitle: data.title ?? fresh.sourceTitle };
          }
        }
        if (!fresh.seoCaption) await generateSuggestionInternal(ctx, job.id);
      } catch {
        // Backfill is best-effort; the clip itself is already ready.
      }
      ctx.invalidateQueries();
      return { ok: true, note: "Clip saved as ready." };
    },
  }),

  updateJobStatus: defineAction({
    description:
      "Legacy callback: updates a job's processing status, note and source title/author.",
    request: z.object({
      ...authShape,
      jobId: z.number().int().positive(),
      status: statusSchema,
      note: z.string().max(1000).optional(),
      sourceTitle: z.string().max(300).optional(),
      sourceAuthor: z.string().max(200).optional(),
    }),
    response: z.object({ ok: z.boolean(), note: z.string() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const [job] = await db.select().from(schema.jobs).where(eq(schema.jobs.id, args.jobId));
      if (!job || !job.accessToken || args.accessToken !== job.accessToken)
        return { ok: false, note: "Job not found." };
      const jobClips = await db
        .select()
        .from(schema.clips)
        .where(eq(schema.clips.jobId, job.id));
      const readyCount = jobClips.filter((c) => c.status === "ready").length;
      let status: Status = args.status;
      let note = args.note ?? job.statusNote;
      if (status === "ready" && readyCount < jobClips.length) {
        status = "needs_attention";
        note = args.note ?? `Only ${readyCount}/${jobClips.length} clips are ready. The rest did not arrive.`;
      }
      if (jobClips.length > 0 && readyCount === jobClips.length) status = "ready";
      if (status === "failed" || status === "needs_attention") {
        for (const clip of jobClips) {
          if (clip.status === "queued" || clip.status === "processing")
            await db
              .update(schema.clips)
              .set({
                status: "needs_attention",
                stage: "Needs attention",
                statusNote: args.note ?? "Processing stopped.",
                updatedAt: new Date(),
              })
              .where(eq(schema.clips.id, clip.id));
        }
      }
      await db
        .update(schema.jobs)
        .set({
          status,
          statusNote: note,
          sourceTitle: args.sourceTitle ?? job.sourceTitle,
          sourceAuthor: args.sourceAuthor ?? job.sourceAuthor,
          updatedAt: new Date(),
        })
        .where(eq(schema.jobs.id, job.id));
      ctx.invalidateQueries();
      return { ok: true, note: `Job status: ${status}` };
    },
  }),

  getUploadBase64: defineAction({
    description:
      "Legacy helper: returns the phone-uploaded source video for a job as base64.",
    request: z.object({ ...authShape, jobId: z.number().int().positive() }),
    response: z.object({
      ok: z.boolean(),
      fileName: z.string().nullable(),
      videoBase64: z.string().nullable(),
      error: z.string().nullable(),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const [job] = await db.select().from(schema.jobs).where(eq(schema.jobs.id, args.jobId));
      if (!job || !job.accessToken || args.accessToken !== job.accessToken || !job.sourceBlobKey)
        return { ok: false, fileName: null, videoBase64: null, error: "Upload not found." };
      const candidates: string[] = [];
      try {
        candidates.push(await ctx.blobs.getUrl(job.sourceBlobKey, { public: true }));
      } catch {
        // fall through
      }
      try {
        candidates.push(await ctx.blobs.getUrl(job.sourceBlobKey));
      } catch {
        // no URL
      }
      for (const url of candidates) {
        try {
          const res = await fetch(url, { signal: AbortSignal.timeout(60000) });
          if (!res.ok) continue;
          const bytes = new Uint8Array(await res.arrayBuffer());
          if (bytes.length === 0) continue;
          return {
            ok: true,
            fileName: job.sourceTitle,
            videoBase64: encodeBase64(bytes),
            error: null,
          };
        } catch {
          continue;
        }
      }
      return {
        ok: false,
        fileName: job.sourceTitle,
        videoBase64: null,
        error: "The uploaded file could not be read back from storage.",
      };
    },
  }),
} satisfies ActionsModule;
