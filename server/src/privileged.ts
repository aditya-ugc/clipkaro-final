// Host-side clip engine: yt-dlp segment fetching + ffmpeg rendering.
// Runs in the privileged subprocess (Bun + node APIs), never in the action
// bundle. Actions import only the contract descriptors from @space/privileged.
//
// Speed design (measured 2026-12-29 on this VM): metadata ~5s. Segment
// download was the bottleneck: ffmpeg input-seeking on googlevideo URLs is
// throttled to ~2x realtime (60s segment = ~40s), while ranged fetches of
// the fragmented-MP4 segments (parsed from the sidx box) in parallel 1MB
// chunks take ~5s for the same 60s. Rendering 60s split 720x1280 ultrafast
// is ~9s. So: ranged segment download + whole-clip render in ONE call
// (parts only for very long clips / forward-recorded live), Fast quality
// caps the source at 720p and renders 720x1280, HD caps at 1080p and
// renders 1080x1920. (540p source made split-layout facecams blurry:
// the cam inset is only ~1/4 of the frame width, so it needs the pixels.)

import { definePrivilegedContracts, definePrivilegedHandlers, z } from "@hatch/space-sdk";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export const clipEngine = definePrivilegedContracts({
  analyzeSource: {
    request: z.object({ url: z.string(), cacheDir: z.string(), quality: z.enum(["data", "fast", "hd"]), captionLang: z.string(), captionsOn: z.boolean().optional() }),
    response: z.object({
      ok: z.boolean(),
      error: z.string().nullable(),
      title: z.string().nullable(),
      uploader: z.string().nullable(),
      durationSec: z.number().nullable(),
      isLive: z.boolean(),
      thumbnailUrl: z.string().nullable(),
      heatmap: z.array(
        z.object({ start: z.number(), end: z.number(), value: z.number() }),
      ),
      chapters: z.array(z.object({ start: z.number(), title: z.string() })),
      cues: z.array(z.object({ start: z.number(), end: z.number(), text: z.string() })),
      captionLang: z.string().nullable(),
      streamUrls: z.array(z.string()),
      dataUrls: z.array(z.string()),
      previewUrls: z.array(z.string()),
      liveEdgeSq: z.number().nullable(),
      liveSegDur: z.number().nullable(),
      viewers: z.number().nullable(),
      startedAtSec: z.number().nullable(),
    }),
    timeoutMs: 120000,
  },
  fetchSegment: {
    request: z.object({
      url: z.string(),
      startSec: z.number(),
      endSec: z.number(),
      quality: z.enum(["data", "fast", "hd"]),
      cacheDir: z.string(),
      fileName: z.string(),
    }),
    response: z.object({
      ok: z.boolean(),
      error: z.string().nullable(),
      path: z.string().nullable(),
      sizeBytes: z.number(),
      width: z.number(),
      height: z.number(),
      durationSec: z.number(),
      fromCache: z.boolean(),
    }),
    timeoutMs: 600000,
  },
  saveUpload: {
    request: z.object({
      cacheDir: z.string(),
      fileName: z.string(),
      base64: z.string(),
    }),
    response: z.object({
      ok: z.boolean(),
      error: z.string().nullable(),
      path: z.string().nullable(),
      sizeBytes: z.number(),
      width: z.number(),
      height: z.number(),
      durationSec: z.number(),
    }),
    timeoutMs: 120000,
  },
  renderClip: {
    request: z.object({
      segmentPath: z.string(),
      segmentBase64: z.string().nullable(),
      urls: z.array(z.string()),
      chunkStartSec: z.number(),
      chunkEndSec: z.number(),
      offsetSec: z.number(),
      durationSec: z.number(),
      layout: z.string(),
      layoutSettings: z.string(),
      captionsOn: z.boolean(),
      captionTemplate: z.string(),
      captionSettings: z.string(),
      cues: z.array(z.object({ start: z.number(), end: z.number(), text: z.string() })),
      hook: z.string(),
      hookStyle: z.string(),
      hookTemplate: z.string().nullable().optional(),
      hookSettings: z.string().nullable().optional(),
      wholeClip: z.boolean().optional(),
      watermark: z.string(),
      progressBar: z.boolean(),
      normalizeAudio: z.boolean(),
      // Audio mix: original gain (1 = unchanged, ~0.18 = ducked under a
      // dub, 0 = muted) and an optional generated voice track (public
      // blob URL) mixed over it at voiceGain, offset for part renders.
      origGain: z.number().optional(),
      voiceGain: z.number().optional(),
      dubUrl: z.string().nullable().optional(),
      dubBase64: z.string().nullable().optional(),
      dubOffsetSec: z.number().optional(),
      punchZoom: z.boolean(),
      quality: z.enum(["data", "fast", "hd"]),
      cacheDir: z.string(),
      outName: z.string(),
      returnBase64: z.boolean(),
      progressOffsetSec: z.number(),
      progressTotalSec: z.number(),
      isLive: z.boolean(),
      liveEdgeSq: z.number().nullable(),
      liveSegDur: z.number().nullable(),
      liveBackSec: z.number(),
      clipDurationSec: z.number(),
    }),
    response: z.object({
      ok: z.boolean(),
      error: z.string().nullable(),
      base64: z.string().nullable(),
      posterBase64: z.string().nullable(),
      sizeBytes: z.number(),
      width: z.number(),
      height: z.number(),
      durationSec: z.number(),
      renderMs: z.number(),
      path: z.string().nullable(),
      hasAudio: z.boolean(),
      audioMeanDb: z.number().nullable(),
    }),
    timeoutMs: 900000,
  },
  dubVoice: {
    request: z.object({
      lines: z.array(
        z.object({ start: z.number(), end: z.number(), text: z.string() }),
      ),
      lang: z.enum(["hi", "en"]),
      gender: z.enum(["male", "female"]),
      speed: z.number(),
      durationSec: z.number(),
      cacheDir: z.string(),
    }),
    response: z.object({
      ok: z.boolean(),
      error: z.string().nullable(),
      base64: z.string().nullable(),
      sizeBytes: z.number(),
      durationSec: z.number(),
      genMs: z.number(),
      lineCount: z.number(),
      audioMeanDb: z.number().nullable(),
    }),
    timeoutMs: 180000,
  },
  downloadChunk: {
    request: z.object({
      urls: z.array(z.string()),
      startSec: z.number(),
      endSec: z.number(),
      cacheDir: z.string(),
      fileName: z.string(),
    }),
    response: z.object({
      ok: z.boolean(),
      error: z.string().nullable(),
      path: z.string().nullable(),
      sizeBytes: z.number(),
      durationSec: z.number(),
      fromCache: z.boolean(),
      base64: z.string().nullable(),
    }),
    timeoutMs: 120000,
  },
  concatParts: {
    request: z.object({
      paths: z.array(z.string()),
      partsBase64: z.array(z.string()),
      cacheDir: z.string(),
      outName: z.string(),
      final: z.boolean().optional(),
      partUrls: z.array(z.string()).optional(),
      offset: z.number().optional(),
      length: z.number().optional(),
    }),
    response: z.object({
      ok: z.boolean(),
      error: z.string().nullable(),
      base64: z.string().nullable(),
      posterBase64: z.string().nullable(),
      sizeBytes: z.number(),
      width: z.number(),
      height: z.number(),
      durationSec: z.number(),
    }),
    timeoutMs: 120000,
  },
  makeCover: {
    request: z.object({
      segmentPath: z.string(),
      sourceBase64: z.string().nullable(),
      urls: z.array(z.string()),
      chunkStartSec: z.number(),
      atSec: z.number(),
      hook: z.string(),
      cacheDir: z.string(),
    }),
    response: z.object({
      ok: z.boolean(),
      error: z.string().nullable(),
      base64: z.string().nullable(),
    }),
    timeoutMs: 120000,
  },
  probeSource: {
    request: z.object({ url: z.string(), cacheDir: z.string(), captionLang: z.string().optional() }),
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
      frameBase64: z.string().nullable(),
      frameAtSec: z.number().nullable(),
      // Cached by the action so analyze can skip re-reading this link.
      streamUrls: z.array(z.string()),
      // 240p URLs for the moment preview + filmstrip (fewer bytes = faster).
      previewUrls: z.array(z.string()),
      // 480p URLs for sharp layout/probe frames (854px wide, half the
      // segment bytes of 720p, still clear facecam boundaries).
      dataUrls: z.array(z.string()),
      heatmap: z.array(z.object({ start: z.number(), end: z.number(), value: z.number() })),
      chapters: z.array(z.object({ start: z.number(), title: z.string() })),
      cues: z.array(z.object({ start: z.number(), end: z.number(), text: z.string() })),
      liveEdgeSq: z.number().nullable(),
      liveSegDur: z.number().nullable(),
    }),
    timeoutMs: 120000,
  },
  previewSegment: {
    request: z.object({
      url: z.string(),
      streamUrls: z.array(z.string()),
      startSec: z.number(),
      endSec: z.number(),
      cacheDir: z.string(),
    }),
    response: z.object({
      ok: z.boolean(),
      error: z.string().nullable(),
      base64: z.string().nullable(),
      durationSec: z.number(),
      sizeBytes: z.number(),
      debug: z.string(),
    }),
    timeoutMs: 120000,
  },
  filmstrip: {
    request: z.object({
      url: z.string(),
      streamUrls: z.array(z.string()).optional(),
      startSec: z.number(),
      windowSec: z.number(),
      cacheDir: z.string(),
    }),
    response: z.object({
      ok: z.boolean(),
      error: z.string().nullable(),
      frames: z.array(z.object({ atSec: z.number(), base64: z.string() })),
    }),
    timeoutMs: 180000,
  },
  layoutFrame: {
    request: z.object({
      url: z.string(),
      streamUrls: z.array(z.string()),
      atSec: z.number(),
      cacheDir: z.string(),
    }),
    response: z.object({
      ok: z.boolean(),
      error: z.string().nullable(),
      base64: z.string().nullable(),
      atSec: z.number(),
      width: z.number(),
      height: z.number(),
      debug: z.string(),
    }),
    timeoutMs: 120000,
  },
  liveCatalog: {
    request: z.object({ cacheDir: z.string() }),
    response: z.object({
      ok: z.boolean(),
      error: z.string().nullable(),
      streams: z.array(
        z.object({
          platform: z.enum(["youtube", "twitch", "kick"]),
          title: z.string(),
          streamer: z.string(),
          category: z.string().nullable(),
          kind: z.string().nullable(),
          language: z.string().nullable(),
          viewers: z.number().nullable(),
          url: z.string(),
          thumbnailUrl: z.string().nullable(),
          startedAtSec: z.number().nullable(),
        }),
      ),
    }),
    timeoutMs: 180000,
  },
});

// ---------- process helpers ----------

interface RunResult {
  code: number;
  stdout: string;
  stderr: string;
}

function run(
  cmd: string,
  args: string[],
  opts: { timeoutMs?: number; env?: Record<string, string> } = {},
): Promise<RunResult> {
  return new Promise((resolve) => {
    const child = spawn(cmd, args, {
      env: { ...process.env, ...(opts.env ?? {}) },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
    }, opts.timeoutMs ?? 120000);
    child.stdout.on("data", (d: Buffer) => {
      stdout += d.toString();
      if (stdout.length > 64 * 1024 * 1024) child.kill("SIGKILL");
    });
    child.stderr.on("data", (d: Buffer) => {
      stderr += d.toString();
      if (stderr.length > 4 * 1024 * 1024) stderr = stderr.slice(-2 * 1024 * 1024);
    });
    child.on("error", (e) => {
      clearTimeout(timer);
      resolve({ code: -1, stdout, stderr: String(e) });
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ code: code ?? -1, stdout, stderr });
    });
  });
}

function ytdlpEnv(cacheDir: string): Record<string, string> {
  const pylibs = join(cacheDir, "pylibs");
  // The privileged subprocess may run with a different HOME than the user
  // who pip-installed yt-dlp, so list the known user-site locations too.
  const candidates = [
    pylibs,
    join(homedir(), ".local/lib/python3.12/site-packages"),
    "/home/hatch/.local/lib/python3.12/site-packages",
    "/root/.local/lib/python3.12/site-packages",
    process.env.PYTHONPATH ?? "",
  ];
  return { PYTHONPATH: [...new Set(candidates)].filter(Boolean).join(":") };
}

let ytDlpArgvCache: string[] | null = null;

async function ensureYtDlp(cacheDir: string): Promise<string[]> {
  if (ytDlpArgvCache) return ytDlpArgvCache;
  const argv = await ensureYtDlpInner(cacheDir);
  ytDlpArgvCache = argv;
  return argv;
}

async function ensureYtDlpInner(cacheDir: string): Promise<string[]> {
  // Returns argv prefix. Prefer a cached pip --target install (the user-site
  // install is invisible to root python: ENABLE_USER_SITE=False), else the
  // user-site copy via PYTHONPATH, else install into the cache once.
  // Several fallbacks: a single pip failure must not kill every clip.
  mkdirSync(cacheDir, { recursive: true });
  const env = ytdlpEnv(cacheDir);
  const works = async (argv: string[]): Promise<boolean> => {
    const check = await run(argv[0]!, [...argv.slice(1), "--version"], {
      timeoutMs: 8000,
      env,
    });
    return check.code === 0;
  };
  if (await works(["python3", "-m", "yt_dlp"])) return ["python3", "-m", "yt_dlp"];
  if (await works(["yt-dlp"])) return ["yt-dlp"];
  const zipapp = join(cacheDir, "yt-dlp-zipapp");
  if (existsSync(zipapp) && (await works(["python3", zipapp])))
    return ["python3", zipapp];
  // If installing just failed, fail fast for a while instead of re-running
  // slow pip attempts on every clip step; the caller falls back to the
  // background render path meanwhile.
  const failMarker = join(cacheDir, ".ytdlp-install-failed");
  try {
    if (existsSync(failMarker)) {
      const ageMs = Date.now() - statSync(failMarker).mtimeMs;
      if (ageMs < 15 * 60 * 1000) {
        const detail = readFileSync(failMarker, "utf8").slice(0, 300);
        throw new Error(
          `The download engine could not be installed on the server. Please retry. (${detail})`,
        );
      }
    }
  } catch (e) {
    if (e instanceof Error && e.message.includes("could not be installed")) throw e;
  }

  const pylibs = join(cacheDir, "pylibs");
  const failures: string[] = [];
  const attempts: { cmd: string; args: string[] }[] = [
    {
      cmd: "pip3",
      args: ["install", "--break-system-packages", "--target", pylibs, "-U", "yt-dlp"],
    },
    {
      cmd: "python3",
      args: ["-m", "pip", "install", "--break-system-packages", "--target", pylibs, "-U", "yt-dlp"],
    },
    {
      cmd: "pip3",
      args: ["install", "--break-system-packages", "--target", pylibs, "yt-dlp"],
    },
  ];
  for (const attempt of attempts) {
    const install = await run(attempt.cmd, attempt.args, { timeoutMs: 240000 });
    if (install.code === 0 && (await works(["python3", "-m", "yt_dlp"])))
      return ["python3", "-m", "yt_dlp"];
    const tail = (install.stderr || install.stdout).trim().split("\n").slice(-2).join(" ");
    failures.push(`${attempt.cmd}: ${tail.slice(0, 160)}`);
  }
  // Last resort: the official single-file zipapp, run with python3.
  const dl = await run(
    "curl",
    [
      "-fsSL", "--max-time", "120",
      "-o", zipapp,
      "https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp",
    ],
    { timeoutMs: 150000 },
  );
  if (dl.code === 0 && existsSync(zipapp) && (await works(["python3", zipapp])))
    return ["python3", zipapp];
  failures.push(`zipapp: ${(dl.stderr || "").trim().split("\n").slice(-2).join(" ").slice(0, 160)}`);
  try {
    writeFileSync(failMarker, failures.join(" | ").slice(0, 300));
  } catch {
    // marker is best-effort
  }
  throw new Error(
    `The download engine could not be installed on the server. Please retry. (${failures.join(" | ").slice(0, 400)})`,
  );
}

async function probe(
  path: string,
): Promise<{
  width: number;
  height: number;
  durationSec: number;
  hasAudio: boolean;
} | null> {
  const res = await run(
    "ffprobe",
    [
      "-v", "error",
      "-show_entries", "stream=codec_type,width,height",
      "-show_entries", "format=duration",
      "-of", "json",
      path,
    ],
    { timeoutMs: 60000 },
  );
  if (res.code !== 0) return null;
  try {
    const data = JSON.parse(res.stdout) as {
      streams?: { codec_type?: string; width?: number; height?: number }[];
      format?: { duration?: string };
    };
    const stream = (data.streams ?? []).find((s) => s.codec_type === "video");
    if (!stream?.width || !stream?.height) return null;
    return {
      width: stream.width,
      height: stream.height,
      durationSec: Number(data.format?.duration ?? 0),
      hasAudio: (data.streams ?? []).some((s) => s.codec_type === "audio"),
    };
  } catch {
    return null;
  }
}

// Duration of an audio-only file (TTS line, dub track).
async function probeDuration(path: string): Promise<number> {
  const res = await run(
    "ffprobe",
    [
      "-v", "error",
      "-show_entries", "format=duration",
      "-of", "csv=p=0",
      path,
    ],
    { timeoutMs: 30000 },
  );
  const dur = Number(res.stdout.trim());
  return Number.isFinite(dur) ? dur : 0;
}

// Mean audio level of a rendered file, so a Ready clip can prove its
// audio track is really there (and a dub is not silent).
async function audioMeanDb(path: string): Promise<number | null> {
  const res = await run(
    "ffmpeg",
    ["-hide_banner", "-i", path, "-vn", "-af", "volumedetect", "-f", "null", "-"],
    { timeoutMs: 60000 },
  );
  const m = res.stderr.match(/mean_volume:\s*(-?[\d.]+) dB/);
  return m ? Number(m[1]) : null;
}

function friendlyDownloadError(stderr: string): string {
  const s = stderr.toLowerCase();
  if (s.includes("private video") || s.includes("this video is private"))
    return "This video is private, so it cannot be clipped.";
  if (s.includes("sign in") || s.includes("login") || s.includes("age"))
    return "This video needs sign-in or age verification, so it cannot be clipped here.";
  if (s.includes("not available in your country") || s.includes("region"))
    return "This video is region-blocked on the server.";
  if (s.includes("video unavailable") || s.includes("removed") || s.includes("deleted"))
    return "This video is unavailable or was removed.";
  if (s.includes("is live") || s.includes("live event") || s.includes("premieres"))
    return "This stream is live and its live feed could not be read just now. Retrying automatically...";
  if (s.includes("429") || s.includes("too many requests") || s.includes("bot"))
    return "The platform is rate-limiting the server right now. Wait a few minutes and tap Retry.";
  const lastLine = stderr.trim().split("\n").filter(Boolean).pop() ?? "";
  return `Download failed: ${lastLine.slice(0, 220) || "unknown error"}`;
}

function formatForQuality(quality: "data" | "fast" | "hd" | "preview"): string {
  // Prefer H.264: AV1/VP9 googlevideo URLs return 403 to ffmpeg and decode
  // slowly; H.264 segment URLs work and render fast.
  const cap = quality === "hd" ? 1080 : quality === "fast" ? 720 : quality === "preview" ? 240 : 480;
  if (quality === "preview")
    return `bv*[height<=240][vcodec^=avc1]+worstaudio[ext=m4a]/bv*[height<=240][vcodec^=avc1]+ba[ext=m4a]/b[height<=240][vcodec^=avc1]/b`;
  return `bv*[height<=${cap}][vcodec^=avc1]+ba[ext=m4a]/bv*[height<=${cap}][vcodec^=avc1]+ba/bv*[vcodec^=avc1]+ba/b[ext=mp4][vcodec^=avc1]/b[height<=${cap}]/b`;
}


// YouTube live HLS manifests only list the last ~30s, but segment URLs are
// addressable by sequence number (/sq/<n>/), so the DVR window minutes
// behind the live edge can be fetched directly. Verified 2026-12-29:
// segments 20 minutes behind the edge return 200.
async function fetchLiveManifest(
  manifestUrl: string,
): Promise<{ edgeSq: number; segDur: number; segmentTemplate: string } | null> {
  try {
    const res = await fetch(manifestUrl, { signal: AbortSignal.timeout(20000) });
    if (!res.ok) return null;
    const text = await res.text();
    const lines = text.split("\n").map((l) => l.trim()).filter(Boolean);
    const segUrls = lines.filter((l) => l.startsWith("http"));
    const durs = lines
      .filter((l) => l.startsWith("#EXTINF:"))
      .map((l) => Number(l.replace("#EXTINF:", "").replace(",", "")));
    const last = segUrls[segUrls.length - 1];
    if (!last) return null;
    const m = last.match(/\/sq\/(\d+)\//);
    if (!m) return null;
    return {
      edgeSq: Number(m[1]),
      segDur: durs[durs.length - 1] || 5,
      segmentTemplate: last,
    };
  } catch {
    return null;
  }
}

// ---------- subtitles ----------

interface Cue {
  start: number;
  end: number;
  text: string;
}

function parseJson3(raw: string): Cue[] {
  try {
    const data = JSON.parse(raw) as {
      events?: { tStartMs?: number; dDurationMs?: number; segs?: { utf8?: string }[] }[];
    };
    const cues: Cue[] = [];
    for (const ev of data.events ?? []) {
      const text = (ev.segs ?? [])
        .map((s) => s.utf8 ?? "")
        .join("")
        .replace(/\s+/g, " ")
        .trim();
      if (!text || ev.tStartMs === undefined) continue;
      const start = ev.tStartMs / 1000;
      const end = start + Math.max(0.6, (ev.dDurationMs ?? 2000) / 1000);
      cues.push({ start, end, text });
    }
    // json3 auto-caption durations overlap the next cues by seconds;
    // clamp each cue to the next start so captions never stack.
    cues.sort((a, b) => a.start - b.start);
    for (let i = 0; i < cues.length - 1; i++) {
      const next = cues[i + 1]!;
      if (next.start > cues[i]!.start && cues[i]!.end > next.start)
        cues[i]!.end = next.start;
    }
    return cues.filter((c) => c.end > c.start);
  } catch {
    return [];
  }
}

function parseVtt(raw: string): Cue[] {
  const cues: Cue[] = [];
  const blocks = raw.split(/\n\n+/);
  const timeRe = /(\d+):(\d+):(\d+)[.,](\d+)\s*-->\s*(\d+):(\d+):(\d+)[.,](\d+)/;
  for (const block of blocks) {
    const m = block.match(timeRe);
    if (!m) continue;
    const start =
      Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]) + Number(m[4]) / 1000;
    const end =
      Number(m[5]) * 3600 + Number(m[6]) * 60 + Number(m[7]) + Number(m[8]) / 1000;
    const text = block
      .split("\n")
      .filter((line) => !line.includes("-->") && !/^\d+$/.test(line.trim()))
      .join(" ")
      .replace(/<[^>]+>/g, "")
      .replace(/\s+/g, " ")
      .trim();
    if (text) cues.push({ start, end, text });
  }
  // Rolling auto-captions repeat lines; drop exact consecutive duplicates
  // and clamp overlaps so captions never stack on screen.
  const deduped = cues.filter((c, i) => i === 0 || c.text !== cues[i - 1]?.text);
  deduped.sort((a, b) => a.start - b.start);
  for (let i = 0; i < deduped.length - 1; i++) {
    const next = deduped[i + 1]!;
    if (next.start > deduped[i]!.start && deduped[i]!.end > next.start)
      deduped[i]!.end = next.start;
  }
  return deduped.filter((c) => c.end > c.start);
}


// Slim metadata extraction. Full -J JSON for a long post-live VOD can be
// ~74MB and takes 15-50s; a --print of only the fields we use is ~400
// bytes in ~3s, and -g resolves stream URLs in ~3s. This is what keeps
// analyze inside the action wall-clock budget.
async function slimInfo(
  ytdlp: string[],
  cacheDir: string,
  url: string,
  extra: string[] = [],
): Promise<{ info: Record<string, unknown> | null; error: string }> {
  const res = await run(
    ytdlp[0]!,
    [
      ...ytdlp.slice(1),
      "--no-playlist", "--skip-download",
      "--socket-timeout", "8", "--no-warnings",
      ...extra,
      "--print",
      "%(.{id,title,duration,is_live,live_status,channel,uploader,thumbnail,concurrent_view_count,release_timestamp,timestamp,chapters,heatmap})j",
      url,
    ],
    { timeoutMs: 9000, env: ytdlpEnv(cacheDir) },
  );
  if (res.code !== 0) return { info: null, error: friendlyDownloadError(res.stderr) };
  try {
    const line = res.stdout.trim().split("\n").filter(Boolean).pop() ?? "{}";
    return { info: JSON.parse(line) as Record<string, unknown>, error: "" };
  } catch {
    return { info: null, error: "The platform returned unreadable video details. Retrying..." };
  }
}

async function resolveStreamUrls(
  ytdlp: string[],
  cacheDir: string,
  url: string,
  quality: "data" | "fast" | "hd" | "preview",
  isLive: boolean,
): Promise<string[]> {
  const cap = quality === "hd" ? 1080 : quality === "fast" ? 720 : quality === "preview" ? 240 : 480;
  const selector = isLive
    ? `b[vcodec^=avc1][height<=${cap + 60}]/b[height<=${cap + 60}]/b`
    : formatForQuality(quality);
  // tv_embedded URLs are measurably less throttled than the default web
  // client URLs on this server, so try them first.
  for (const extra of [
    ["--extractor-args", "youtube:player_client=tv_embedded"],
    [],
  ]) {
    const res = await run(
      ytdlp[0]!,
      [
        ...ytdlp.slice(1),
        "--no-playlist", "--skip-download",
        "--socket-timeout", "8", "--no-warnings",
        ...extra,
        "-f", selector, "-g", url,
      ],
      { timeoutMs: 7000, env: ytdlpEnv(cacheDir) },
    );
    if (res.code === 0) {
      const urls = res.stdout.trim().split("\n").filter(Boolean).slice(0, 2);
      if (urls.length > 0) return urls;
    }
  }
  return [];
}

async function slimSubs(
  ytdlp: string[],
  cacheDir: string,
  url: string,
): Promise<Record<string, unknown>> {
  const res = await run(
    ytdlp[0]!,
    [
      ...ytdlp.slice(1),
      "--no-playlist", "--skip-download",
      "--socket-timeout", "8", "--no-warnings",
      "--print", "%(.{subtitles,automatic_captions})j",
      url,
    ],
    { timeoutMs: 7000, env: ytdlpEnv(cacheDir) },
  );
  if (res.code !== 0) return {};
  try {
    const line = res.stdout.trim().split("\n").filter(Boolean).pop() ?? "{}";
    return JSON.parse(line) as Record<string, unknown>;
  } catch {
    return {};
  }
}

function withTimeout<T>(promise: Promise<T>, ms: number, fallback: T): Promise<T> {
  return Promise.race([
    promise,
    new Promise<T>((resolve) => setTimeout(() => resolve(fallback), ms)),
  ]);
}

async function fetchCues(
  info: Record<string, unknown>,
  langPref = "auto",
): Promise<{
  cues: Cue[];
  lang: string | null;
}> {
  const subs = (info.subtitles ?? {}) as Record<
    string,
    { ext?: string; url?: string }[]
  >;
  const auto = (info.automatic_captions ?? {}) as Record<
    string,
    { ext?: string; url?: string }[]
  >;
  // The "-orig" tracks are the speech-recognition originals. Translated
  // tracks (plain "hi"/"en" when they are translations) frequently return
  // HTTP 429 from the timedtext endpoint — verified 2026-12-29 on the GTA
  // link: "hi" 429s while "hi-orig" and "en-orig" return full cues. The
  // old code picked "hi", got 429, and silently rendered NO captions.
  // Prefer originals, and fall through every candidate until one returns
  // real cues instead of giving up on the first failure.
  const preferred =
    langPref === "english"
      ? ["en-orig", "en", "en-IN", "en-US", "en-GB", "hi-orig", "hi", "hi-IN"]
      : langPref === "hindi"
        ? ["hi-orig", "hi", "hi-IN", "en-orig", "en", "en-IN"]
        : langPref === "hinglish"
          ? ["en-orig", "en", "en-IN", "hi-orig", "hi", "hi-IN"]
          : ["hi-orig", "en-orig", "hi", "en", "hi-IN", "en-IN", "en-US", "en-GB"];
  interface Candidate { lang: string; url: string; ext: string }
  const candidates: Candidate[] = [];
  const seen = new Set<string>();
  for (const table of [subs, auto]) {
    const langs = Object.keys(table);
    const ordered = [
      ...preferred.filter((l) => langs.includes(l)),
      // Any other original-language track beats a translation.
      ...langs.filter((l) => l.endsWith("-orig") && !preferred.includes(l)),
    ];
    for (const lang of ordered) {
      const formats = table[lang] ?? [];
      for (const ext of ["json3", "vtt"]) {
        const f = formats.find((x) => x.ext === ext && x.url);
        if (f?.url && !seen.has(f.url)) {
          seen.add(f.url);
          candidates.push({ lang, url: f.url, ext });
        }
      }
    }
  }
  for (const cand of candidates.slice(0, 10)) {
    try {
      const res = await fetch(cand.url, {
        headers: {
          "User-Agent":
            "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36",
          Referer: "https://www.youtube.com/",
        },
        signal: AbortSignal.timeout(5000),
      });
      if (!res.ok) continue;
      const raw = await res.text();
      if (!raw.trim()) continue;
      const cues = (cand.ext === "json3" ? parseJson3(raw) : parseVtt(raw))
        .filter((c) => c.text.trim().length > 0 && c.end > c.start);
      if (cues.length > 0) return { cues: cues.slice(0, 12000), lang: cand.lang };
    } catch {
      // Try the next track/format.
    }
  }
  return { cues: [], lang: null };
}

// ---------- layout + caption rendering ----------

interface Region {
  x: number;
  y: number;
  zoom: number;
}
interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}
interface LayoutSettings {
  split: number;
  swap: boolean;
  main: Region;
  face: Region;
  gameBox: Box;
  camBox: Box;
  pipCorner: string;
  pipSize: number;
  pipX: number;
  pipY: number;
  hookPos: string;
  captionPos: string;
  camShape: string;
  borderPx: number;
  borderColor: string;
  textBar: string;
}
interface CaptionSettings {
  fontSize: number;
  color: string;
  highlight: string;
  bg: boolean;
  position: string;
  customX: number;
  customY: number;
  font: string;
  wordsPerLine: number;
  stroke: string;
  strokePct: number;
  entrance: string;
  capitals: string;
  seconds?: number;
}

function parseLayoutSettings(raw: string): LayoutSettings {
  const base: LayoutSettings = {
    split: 0.5,
    swap: false,
    main: { x: 0.5, y: 0.5, zoom: 1 },
    face: { x: 0.85, y: 0.2, zoom: 1 },
    // Default GAME box covers most of the frame; CAM box sits top-right
    // where gaming facecams usually are. The user drags both on the frame.
    gameBox: { x: 0.02, y: 0.02, w: 0.72, h: 0.96 },
    camBox: { x: 0.775, y: 0.06, w: 0.21, h: 0.3 },
    pipCorner: "tr",
    pipSize: 0.34,
    pipX: 0.97,
    pipY: 0.03,
    hookPos: "top",
    captionPos: "bottom",
    camShape: "box",
    borderPx: 6,
    borderColor: "#2f7cff",
    textBar: "",
  };
  try {
    const data = JSON.parse(raw) as Partial<LayoutSettings>;
    return {
      ...base,
      ...data,
      main: { ...base.main, ...(data.main ?? {}) },
      face: { ...base.face, ...(data.face ?? {}) },
      gameBox: { ...base.gameBox, ...(data.gameBox ?? {}) },
      camBox: { ...base.camBox, ...(data.camBox ?? {}) },
    };
  } catch {
    return base;
  }
}

type CaptionDefaults = Omit<
  CaptionSettings,
  "customX" | "stroke" | "strokePct" | "entrance" | "capitals"
>;
const CAPTION_DEFAULTS: Record<string, CaptionDefaults> = {
  "bold-yellow": { fontSize: 68, color: "#FFFFFF", highlight: "#FFE600", bg: false, position: "bottom", customY: 0.78, font: "bold", wordsPerLine: 4 },
  karaoke: { fontSize: 64, color: "#FFFFFF", highlight: "#2dd4bf", bg: false, position: "bottom", customY: 0.78, font: "bold", wordsPerLine: 5 },
  "minimal-white": { fontSize: 46, color: "#FFFFFF", highlight: "#FFFFFF", bg: false, position: "bottom", customY: 0.82, font: "clean", wordsPerLine: 7 },
  "neon-gaming": { fontSize: 66, color: "#2dd4bf", highlight: "#60a5fa", bg: true, position: "bottom", customY: 0.78, font: "bold", wordsPerLine: 4 },
  hindi: { fontSize: 60, color: "#FFFFFF", highlight: "#FFD54F", bg: true, position: "bottom", customY: 0.78, font: "bold", wordsPerLine: 5 },
  boxed: { fontSize: 50, color: "#FFFFFF", highlight: "#FFE600", bg: true, position: "bottom", customY: 0.82, font: "clean", wordsPerLine: 6 },
  "violet-pop": { fontSize: 68, color: "#FFFFFF", highlight: "#2f7cff", bg: false, position: "bottom", customY: 0.78, font: "bold", wordsPerLine: 4 },
  "beast-pop": { fontSize: 76, color: "#FFFFFF", highlight: "#FF3B30", bg: false, position: "middle", customY: 0.5, font: "bold", wordsPerLine: 3 },
  "box-pop": { fontSize: 58, color: "#071426", highlight: "#2f7cff", bg: true, position: "bottom", customY: 0.78, font: "bold", wordsPerLine: 4 },
  "neon-pop": { fontSize: 64, color: "#2dd4bf", highlight: "#FFFFFF", bg: false, position: "bottom", customY: 0.78, font: "bold", wordsPerLine: 4 },
  "comic-pop": { fontSize: 62, color: "#FFE600", highlight: "#60a5fa", bg: false, position: "bottom", customY: 0.78, font: "marker", wordsPerLine: 4 },
  "pixel-pop": { fontSize: 52, color: "#2dd4bf", highlight: "#FFFFFF", bg: true, position: "bottom", customY: 0.8, font: "mono", wordsPerLine: 5 },
  glitch: { fontSize: 64, color: "#FFFFFF", highlight: "#2dd4bf", bg: false, position: "middle", customY: 0.55, font: "mono", wordsPerLine: 4 },
  "fire-pop": { fontSize: 68, color: "#FFD54F", highlight: "#FF5C39", bg: false, position: "bottom", customY: 0.78, font: "bold", wordsPerLine: 4 },
  "ice-pop": { fontSize: 64, color: "#DFF6FF", highlight: "#2dd4bf", bg: false, position: "bottom", customY: 0.78, font: "clean", wordsPerLine: 4 },
  typewriter: { fontSize: 50, color: "#FFFFFF", highlight: "#2dd4bf", bg: true, position: "bottom", customY: 0.82, font: "mono", wordsPerLine: 6 },
  bubble: { fontSize: 60, color: "#FFFFFF", highlight: "#60a5fa", bg: true, position: "bottom", customY: 0.78, font: "rounded", wordsPerLine: 4 },
  outline: { fontSize: 70, color: "#FFFFFF", highlight: "#2f7cff", bg: false, position: "bottom", customY: 0.78, font: "bold", wordsPerLine: 4 },
  "shadow-3d": { fontSize: 68, color: "#FFFFFF", highlight: "#FFD54F", bg: false, position: "bottom", customY: 0.78, font: "bold", wordsPerLine: 4 },
  "clean-pop": { fontSize: 54, color: "#FFFFFF", highlight: "#2dd4bf", bg: false, position: "bottom", customY: 0.82, font: "clean", wordsPerLine: 6 },
  "meme-pop": { fontSize: 72, color: "#FFFFFF", highlight: "#FFFFFF", bg: false, position: "top", customY: 0.12, font: "bold", wordsPerLine: 5 },
};

function parseCaptionSettings(raw: string, template: string): CaptionSettings {
  const base: CaptionSettings = {
    ...(CAPTION_DEFAULTS[template] ?? CAPTION_DEFAULTS["bold-yellow"]!),
    customX: 0.5,
    stroke: "#000000",
    strokePct: 22,
    entrance: "none",
    capitals: "auto",
  };
  try {
    return { ...base, ...(JSON.parse(raw) as Partial<CaptionSettings>) };
  } catch {
    return base;
  }
}

const even = (n: number) => Math.max(2, Math.round(n / 2) * 2);
const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n));

// Crop expression: crop the source to the target aspect, zoomed, centered on
// the region point (fractions of the source frame), then scale to w x h.
function cropScale(
  srcW: number,
  srcH: number,
  targetW: number,
  targetH: number,
  region: Region,
): string {
  const aspect = targetW / targetH;
  let cropW = srcW;
  let cropH = srcW / aspect;
  if (cropH > srcH) {
    cropH = srcH;
    cropW = srcH * aspect;
  }
  const zoom = clamp(region.zoom || 1, 1, 3);
  cropW = even(cropW / zoom);
  cropH = even(cropH / zoom);
  const cx = clamp(region.x, 0, 1) * srcW;
  const cy = clamp(region.y, 0, 1) * srcH;
  const x = Math.round(clamp(cx - cropW / 2, 0, Math.max(0, srcW - cropW)));
  const y = Math.round(clamp(cy - cropH / 2, 0, Math.max(0, srcH - cropH)));
  return `crop=${cropW}:${cropH}:${x}:${y},scale=${targetW}:${targetH}:flags=bilinear,setsar=1`;
}

// Crop exactly the user's GAME/CAM box (fractions of the source frame),
// then cover-scale into the target region. Aspect is always preserved
// (crop to fill, never stretch). When the box must be trimmed to the
// target aspect, anchor toward the middle of the source frame: a GAME
// box placed left of the facecam keeps the screen-center action (where
// the character is) instead of centering on empty left-side scenery,
// and a CAM box in a corner keeps the side facing frame center.
function cropBox(
  srcW: number,
  srcH: number,
  targetW: number,
  targetH: number,
  box: Box,
): string {
  const bw = clamp(box.w, 0.08, 1);
  const bh = clamp(box.h, 0.08, 1);
  const bx = clamp(box.x, 0, 1 - bw);
  const by = clamp(box.y, 0, 1 - bh);
  let cropW = Math.round(bw * srcW);
  let cropH = Math.round(bh * srcH);
  const aspect = targetW / targetH;
  if (cropW / cropH > aspect) cropW = Math.round(cropH * aspect);
  else cropH = Math.round(cropW / aspect);
  cropW = even(Math.min(cropW, srcW));
  cropH = even(Math.min(cropH, srcH));
  const boxLeft = bx * srcW;
  const boxTop = by * srcH;
  const boxRight = boxLeft + bw * srcW;
  const boxBottom = boxTop + bh * srcH;
  // Horizontal anchor: box hugging the left edge -> keep its right side
  // (toward frame center); hugging the right edge -> keep its left side;
  // otherwise center on the box.
  let x: number;
  if (bx <= 0.02 && bx + bw < 0.98) x = boxRight - cropW;
  else if (bx + bw >= 0.98 && bx > 0.02) x = boxLeft;
  else x = (boxLeft + boxRight) / 2 - cropW / 2;
  let y: number;
  if (by <= 0.02 && by + bh < 0.98) y = boxTop + (boxBottom - boxTop - cropH) * 0.25;
  else if (by + bh >= 0.98 && by > 0.02) y = boxBottom - cropH;
  else y = (boxTop + boxBottom) / 2 - cropH / 2;
  x = Math.round(clamp(x, 0, Math.max(0, srcW - cropW)));
  y = Math.round(clamp(y, 0, Math.max(0, srcH - cropH)));
  return `crop=${cropW}:${cropH}:${x}:${y},scale=${targetW}:${targetH}:flags=bilinear,setsar=1`;
}

function fitWidth(srcW: number, srcH: number, targetW: number): number {
  return even((targetW * srcH) / srcW);
}

function buildLayoutFilter(
  layout: string,
  s: LayoutSettings,
  srcW: number,
  srcH: number,
  W: number,
  H: number,
): string {
  const split = clamp(s.split || 0.6, 0.3, 0.8);
  const topH = even(H * split);
  const botH = H - topH;
  const stack = (top: string, bot: string) =>
    `[0:v]fps=30,split=2[a][b];[a]${top}[top];[b]${bot}[bot];[top][bot]vstack=inputs=2`;
  const blurBg = `split=2[bg][fg];[bg]scale=${W}:${H}:force_original_aspect_ratio=increase,crop=${W}:${H},boxblur=24:2,setsar=1[bgb]`;

  const gameTop = cropBox(srcW, srcH, W, topH, s.gameBox);
  const gameBot = cropBox(srcW, srcH, W, botH, s.gameBox);
  const camTop = cropBox(srcW, srcH, W, topH, s.camBox);
  const camBot = cropBox(srcW, srcH, W, botH, s.camBox);
  const gameFull = cropBox(srcW, srcH, W, H, s.gameBox);
  const camFull = cropBox(srcW, srcH, W, H, s.camBox);
  const borderHex = `0x${(s.borderColor || "#2f7cff").replace("#", "")}`;
  const borderW = Math.round(clamp(s.borderPx || 6, 0, 24) * (W / 1080));
  const pipOverlay = (base: string, pipW: number, pipH: number, circle: boolean) => {
    const margin = Math.round(W * 0.035);
    const x = Math.round(clamp(s.pipX, 0, 1) * (W - pipW - margin * 2)) + margin;
    const y = Math.round(clamp(s.pipY, 0, 1) * (H - pipH - margin * 2)) + margin;
    const pip = cropBox(srcW, srcH, pipW, pipH, s.camBox);
    const shape = circle ? "circle" : s.camShape;
    const mask =
      shape === "circle"
        ? `,format=rgba,geq=r='r(X,Y)':g='g(X,Y)':b='b(X,Y)':a='if(lte(pow(X-W/2,2)+pow(Y-H/2,2),pow(min(W,H)/2,2)),255,0)'`
        : shape === "round"
          ? `,format=rgba,geq=r='r(X,Y)':g='g(X,Y)':b='b(X,Y)':a='if(lt(abs(X-W/2),W/2-${Math.round(pipW * 0.14)})+lt(abs(Y-H/2),H/2-${Math.round(pipW * 0.14)})+lte(pow(max(0,abs(X-W/2)-(W/2-${Math.round(pipW * 0.14)})),2)+pow(max(0,abs(Y-H/2)-(H/2-${Math.round(pipW * 0.14)})),2),pow(${Math.round(pipW * 0.14)},2)),255,0)'${borderW > 0 ? `,drawbox=x=0:y=0:w=iw:h=ih:color=${borderHex}:t=${borderW}` : ""}`
          : borderW > 0
            ? `,drawbox=x=0:y=0:w=iw:h=ih:color=${borderHex}:t=${borderW}`
            : "";
    return `[0:v]fps=30,split=2[a][b];[a]${base}[base];[b]${pip}${mask}[pip];[base][pip]overlay=${x}:${y}`;
  };

  switch (layout) {
    case "split": // game on top, cam below (split = game height share)
    case "gaming_pro":
      return s.swap ? stack(camTop, gameBot) : stack(gameTop, camBot);
    case "cam_top": // cam on top, game below
    case "gaming":
      return s.swap ? stack(gameTop, camBot) : stack(camTop, gameBot);
    case "big_cam": {
      const t = even(H * 0.65);
      return stack(
        cropBox(srcW, srcH, W, t, s.swap ? s.gameBox : s.camBox),
        cropBox(srcW, srcH, W, H - t, s.swap ? s.camBox : s.gameBox),
      );
    }
    case "reaction_split":
      return s.swap ? stack(camTop, gameBot) : stack(gameTop, camBot);
    case "game_only":
      return `[0:v]fps=30,${gameFull}`;
    case "full_cam": {
      const pipW = even(W * clamp(s.pipSize || 0.34, 0.2, 0.55));
      const pipH = even(pipW * 0.62);
      const margin = Math.round(W * 0.035);
      const pip = cropBox(srcW, srcH, pipW, pipH, s.gameBox);
      return `[0:v]fps=30,split=2[a][b];[a]${camFull}[base];[b]${pip}${borderW > 0 ? `,drawbox=x=0:y=0:w=iw:h=ih:color=${borderHex}:t=${borderW}` : ""}[pip];[base][pip]overlay=${margin}:H-h-${Math.round(H * 0.14)}`;
    }
    case "circle_cam": {
      const d = even(W * clamp(s.pipSize || 0.36, 0.22, 0.55));
      return pipOverlay(gameFull, d, d, true);
    }
    case "cam_box":
    case "free_cam":
    case "gaming_pip": {
      const pipW = even(W * clamp(s.pipSize || 0.34, 0.2, 0.55));
      return pipOverlay(gameFull, pipW, even(pipW * 0.75), false);
    }
    case "side_cam": {
      const gw = even(W * 0.68);
      const cw = W - gw;
      const g = cropBox(srcW, srcH, gw, H, s.gameBox);
      const c = cropBox(srcW, srcH, cw, H, s.camBox);
      return s.swap
        ? `[0:v]fps=30,split=2[a][b];[a]${cropBox(srcW, srcH, cw, H, s.camBox)}[l];[b]${cropBox(srcW, srcH, gw, H, s.gameBox)}[r];[l][r]hstack=inputs=2`
        : `[0:v]fps=30,split=2[a][b];[a]${g}[l];[b]${c}[r];[l][r]hstack=inputs=2`;
    }
    case "triple": {
      const t1 = even(H / 3);
      const t2 = even(H / 3);
      const t3 = H - t1 - t2;
      return `[0:v]fps=30,split=3[a][b][c];[a]${cropBox(srcW, srcH, W, t1, s.camBox)}[t];[b]${cropBox(srcW, srcH, W, t2, s.gameBox)}[m];[c]${cropScale(srcW, srcH, W, t3, { ...s.main, zoom: 1.6 })}[bot];[t][m][bot]vstack=inputs=3`;
    }
    case "two_cams": {
      const t = even(H * split);
      const bh = H - t;
      const hw = even(W / 2);
      const cam2: Box = { ...s.camBox, x: clamp(1 - s.camBox.x - s.camBox.w, 0, 1) };
      return `[0:v]fps=30,split=3[a][b][c];[a]${cropBox(srcW, srcH, W, t, s.gameBox)}[top];[b]${cropBox(srcW, srcH, hw, bh, s.camBox)}[bl];[c]${cropBox(srcW, srcH, W - hw, bh, cam2)}[br];[bl][br]hstack=inputs=2[bot];[top][bot]vstack=inputs=2`;
    }
    case "whole": {
      const fh = fitWidth(srcW, srcH, W);
      const barY = Math.round((H - fh) / 2);
      return `[0:v]fps=30,split=2[bg][fg];[bg]scale=${W}:${H},drawbox=x=0:y=0:w=${W}:h=${H}:color=0x071426:t=fill,setsar=1[bgb];[fg]scale=${W}:${fh}:flags=bilinear,setsar=1[fgs];[bgb][fgs]overlay=0:${barY}`;
    }
    case "cam_game": {
      const fh = fitWidth(srcW, srcH, W);
      const camH = even(H * 0.34);
      const y = camH + Math.round((H - camH - fh) / 2);
      return `[0:v]fps=30,split=3[bg][fg][cm];[bg]scale=${W}:${H},drawbox=x=0:y=0:w=${W}:h=${H}:color=0x071426:t=fill,setsar=1[bgb];[fg]scale=${W}:${fh}:flags=bilinear,setsar=1[fgs];[cm]${cropBox(srcW, srcH, W, camH, s.camBox)}[cams];[bgb][fgs]overlay=0:${y}[mid];[mid][cams]overlay=0:0`;
    }
    case "blur_cam": {
      const fh = fitWidth(srcW, srcH, W);
      const camH = even(H * 0.3);
      return `[0:v]fps=30,split=3[bg][fg][cm];[bg]scale=${W}:${H}:force_original_aspect_ratio=increase,crop=${W}:${H},boxblur=24:2,setsar=1[bgb];[fg]scale=${W}:${fh}:flags=bilinear,setsar=1[fgs];[cm]${cropBox(srcW, srcH, W, camH, s.camBox)}[cams];[bgb][cams]overlay=0:${Math.round(H * 0.06)}[mid];[mid][fgs]overlay=0:${Math.round(H * 0.42)}`;
    }
    case "polaroid": {
      const cardW = even(W * 0.86);
      const imgH = even(cardW * 0.82);
      const cardH = imgH + even(H * 0.13);
      const x = Math.round((W - cardW) / 2);
      const y = Math.round(H * 0.1);
      const pad = Math.round(W * 0.035);
      return `[0:v]fps=30,split=3[bg][fg][cm];[bg]scale=${W}:${H},drawbox=x=0:y=0:w=${W}:h=${H}:color=0x0A1C33:t=fill,drawbox=x=${x}:y=${y}:w=${cardW}:h=${cardH}:color=0xFFFFFF:t=fill,setsar=1[bgb];[fg]${cropBox(srcW, srcH, cardW - pad * 2, imgH, s.gameBox)}[fgs];[cm]${cropBox(srcW, srcH, even(W * 0.3), even(W * 0.22), s.camBox)},drawbox=x=0:y=0:w=iw:h=ih:color=0x60A5FA:t=5[cams];[bgb][fgs]overlay=${x + pad}:${y + pad}[mid];[mid][cams]overlay=W-w-${Math.round(W * 0.06)}:H-h-${Math.round(H * 0.16)}`;
    }
    case "square": {
      const t = Math.min(W, even(H * split));
      const hasBar = (s.textBar ?? "").trim().length > 0;
      const divider = hasBar ? even(H * 0.07) : 8;
      return `[0:v]fps=30,split=3[a][b][bg];[a]${cropBox(srcW, srcH, W, t, s.gameBox)}[top];[b]${cropBox(srcW, srcH, W, H - t - divider, s.camBox)}[bot];[bg]scale=${W}:${divider},drawbox=x=0:y=0:w=${W}:h=${divider}:color=${hasBar ? "0x071426" : "0xFFFFFF"}:t=fill,setsar=1[div];[top][div][bot]vstack=inputs=3`;
    }
    case "podcast_split": {
      const left = { ...s.main, x: s.main.x === 0.5 ? 0.25 : s.main.x };
      const right = { ...s.face, x: s.face.x === 0.16 ? 0.75 : s.face.x, y: 0.5 };
      const top = cropScale(srcW, srcH, W, even(H / 2), s.swap ? right : left);
      const bot = cropScale(srcW, srcH, W, H - even(H / 2), s.swap ? left : right);
      return stack(top, bot);
    }
    case "blur": {
      const fh = fitWidth(srcW, srcH, W);
      return `[0:v]fps=30,${blurBg};[fg]scale=${W}:${fh}:flags=bilinear,setsar=1[fgs];[bgb][fgs]overlay=0:(H-h)/2`;
    }
    case "minimal_fit": {
      const fh = fitWidth(srcW, srcH, W);
      const barY = Math.round((H - fh) / 2);
      return `[0:v]fps=30,split=2[bg][fg];[bg]scale=${W}:${H},drawbox=x=0:y=0:w=${W}:h=${H}:color=0x071426:t=fill,setsar=1[bgb];[fg]scale=${W}:${fh}:flags=bilinear,setsar=1[fgs];[bgb][fgs]overlay=0:${barY},drawbox=x=0:y=${barY - 6}:w=${W}:h=6:color=0x2F7CFF:t=fill,drawbox=x=0:y=${barY + fh}:w=${W}:h=6:color=0x2F7CFF:t=fill`;
    }
    case "hook_banner": {
      const fh = fitWidth(srcW, srcH, W);
      const bandH = even(H * 0.2);
      const y = bandH + Math.round((H - bandH - fh) / 2);
      return `[0:v]fps=30,${blurBg};[fg]scale=${W}:${fh}:flags=bilinear,setsar=1[fgs];[bgb][fgs]overlay=0:${y},drawbox=x=0:y=0:w=${W}:h=${bandH}:color=0x2F7CFF:t=fill`;
    }
    case "caption_focus": {
      const top = cropScale(srcW, srcH, W, even(H * 0.6), s.main);
      return `[0:v]fps=30,split=2[a][b];[a]${top}[top];[b]scale=${W}:${H - even(H * 0.6)},drawbox=x=0:y=0:w=${W}:h=${H - even(H * 0.6)}:color=0x071426:t=fill,setsar=1[bot];[top][bot]vstack=inputs=2`;
    }
    case "podcast_solo": {
      const top = cropScale(srcW, srcH, W, even(H * 0.55), s.main);
      return `[0:v]fps=30,split=2[a][b];[a]${top}[top];[b]scale=${W}:${H - even(H * 0.55)},drawbox=x=0:y=0:w=${W}:h=${H - even(H * 0.55)}:color=0x0A1C33:t=fill,setsar=1[bot];[top][bot]vstack=inputs=2`;
    }
    case "full_zoom": {
      const zoomed = { ...s.main, zoom: Math.max(1.55, s.main.zoom || 1) };
      return `[0:v]fps=30,${cropScale(srcW, srcH, W, H, zoomed)}`;
    }
    case "face":
    default:
      return `[0:v]fps=30,${cropScale(srcW, srcH, W, H, s.main)}`;
  }
}

function assColor(hex: string): string {
  const m = hex.replace("#", "");
  const r = m.slice(0, 2) || "FF";
  const g = m.slice(2, 4) || "FF";
  const b = m.slice(4, 6) || "FF";
  return `&H00${b}${g}${r}`.toUpperCase();
}

function assTime(sec: number): string {
  const s = Math.max(0, sec);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const ss = Math.floor(s % 60);
  const cs = Math.floor((s - Math.floor(s)) * 100);
  return `${h}:${String(m).padStart(2, "0")}:${String(ss).padStart(2, "0")}.${String(cs).padStart(2, "0")}`;
}

function buildAss(
  cues: Cue[],
  template: string,
  cs: CaptionSettings,
  W: number,
  H: number,
  durationSec: number,
  opts: { multiline?: boolean } = {},
): string {
  const scale = W / 1080;
  const fontSize = Math.round(clamp(cs.fontSize, 28, 130) * scale);
  // Font choices map to the closest fonts actually installed on the VM
  // (DejaVu / Liberation / Noto families), with weight/width tweaks so each
  // choice visibly changes the rendered captions.
  const fontByChoice: Record<string, { name: string; scaleX: number; italic: number }> = {
    bold: { name: "DejaVu Sans", scaleX: 100, italic: 0 },
    clean: { name: "Liberation Sans", scaleX: 100, italic: 0 },
    rounded: { name: "Noto Sans", scaleX: 104, italic: 0 },
    marker: { name: "DejaVu Serif", scaleX: 100, italic: -1 },
    mono: { name: "DejaVu Sans Mono", scaleX: 100, italic: 0 },
    anton: { name: "Noto Sans Condensed", scaleX: 92, italic: 0 },
    bangers: { name: "DejaVu Serif", scaleX: 96, italic: -1 },
    bebas: { name: "Noto Sans Condensed", scaleX: 86, italic: 0 },
    luckiest: { name: "DejaVu Sans", scaleX: 112, italic: 0 },
    pixel: { name: "Liberation Mono", scaleX: 100, italic: 0 },
    permanent: { name: "DejaVu Serif", scaleX: 104, italic: -1 },
    poppins: { name: "Noto Sans", scaleX: 100, italic: 0 },
    baloo: { name: "Noto Sans", scaleX: 108, italic: 0 },
    mukta: { name: "Noto Sans", scaleX: 96, italic: 0 },
    narrow: { name: "Liberation Sans Narrow", scaleX: 100, italic: 0 },
    grotesk: { name: "Liberation Sans", scaleX: 104, italic: 0 },
  };
  const fontChoice = fontByChoice[cs.font] ?? fontByChoice.bold!;
  const hasDeva = cues.some((c) => /[\u0900-\u097F]/.test(c.text));
  const font =
    template === "hindi" || hasDeva ? "Noto Sans Devanagari" : fontChoice.name;
  const bold = cs.font === "clean" || template === "minimal-white" ? 0 : -1;
  const pos = cs.position === "auto" ? "bottom" : cs.position;
  const align = pos === "top" ? 8 : pos === "middle" || pos === "custom" ? 5 : 2;
  const marginV =
    pos === "top"
      ? Math.round(H * 0.1)
      : pos === "middle" || pos === "custom"
        ? 0
        : Math.round(H * 0.16);
  const borderStyle = cs.bg || template === "boxed" ? 3 : 1;
  // ASS BorderStyle 3 (opaque box): libass paints the box with the
  // OUTLINE colour, not BackColour. The old code set outline=black and
  // back=white for Box Pop, producing dark text on a black box
  // (unreadable hook in the user's clip). Box colour goes in outline.
  const boxColour =
    template === "box-pop"
      ? "&H00FFFFFF"
      : template === "bubble"
        ? assColor("#2f7cff")
        : "&H30000000";
  const strokeBase = template === "outline" ? 9 : borderStyle === 3 ? 9 : 5;
  const outline = Math.max(
    borderStyle === 3 ? Math.round(6 * scale) : 0,
    Math.round(strokeBase * scale * (clamp(cs.strokePct || 22, 0, 60) / 22)),
  );
  const outlineColour =
    borderStyle === 3 ? boxColour : assColor(cs.stroke || "#000000");
  // No shadow behind an opaque box: it reads as a second offset copy of
  // the text ("double text" in the user's clip).
  const shadow =
    borderStyle === 3
      ? 0
      : template === "shadow-3d"
        ? Math.round(7 * scale)
        : Math.round(2 * scale);
  const backColour = "&H30000000";
  const spacing = template === "pixel-pop" || template === "typewriter" ? 2 : 0;
  const primary = assColor(cs.color);
  const highlight = assColor(cs.highlight);
  const lines: string[] = [
    "[Script Info]",
    "ScriptType: v4.00+",
    `PlayResX: ${W}`,
    `PlayResY: ${H}`,
    "WrapStyle: 0",
    "",
    "[V4+ Styles]",
    "Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding",
    `Style: Cap,${font},${fontSize},${primary},${primary},${outlineColour},${backColour},${bold},${fontChoice.italic},0,0,${fontChoice.scaleX},100,${spacing},0,${borderStyle},${outline},${shadow},${align},${Math.round(W * 0.055)},${Math.round(W * 0.055)},${marginV},1`,
    "",
    "[Events]",
    "Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text",
  ];
  const wordsPerLine = Math.round(clamp(cs.wordsPerLine || 4, 1, 10));
  const anchorY =
    pos === "top"
      ? 0.14
      : pos === "middle"
        ? 0.5
        : pos === "custom"
          ? clamp(cs.customY || 0.78, 0.08, 0.94)
          : 0.82;
  const anchorX = pos === "custom" ? clamp(cs.customX || 0.5, 0.12, 0.88) : 0.5;
  // Entrance animations, applied to every caption chunk in the render.
  // Tags are relative to the event start in libass.
  const entranceTag = (): string => {
    switch (cs.entrance) {
      case "pop":
        return "{\\fscx40\\fscy40\\t(0,130,\\fscx112\\fscy112)\\t(130,220,\\fscx100\\fscy100)}";
      case "bounce":
        return "{\\fscx30\\fscy30\\t(0,150,\\fscx118\\fscy118)\\t(150,240,\\fscx92\\fscy92)\\t(240,340,\\fscx100\\fscy100)}";
      case "slide": {
        const fromY = pos === "top" ? Math.round(H * 0.02) : Math.round(H * 0.98);
        return `{\\move(${Math.round(W * anchorX)},${fromY},${Math.round(W * anchorX)},${Math.round(H * anchorY)},0,240)}`;
      }
      case "shake":
        return "{\\frz-4\\t(0,60,\\frz4)\\t(60,120,\\frz-3)\\t(120,180,\\frz2)\\t(180,260,\\frz0)}";
      default:
        return "";
    }
  };
  const posTag = (): string => {
    if (cs.entrance === "slide") return entranceTag();
    if (pos === "custom")
      return `{\\pos(${Math.round(W * anchorX)},${Math.round(H * anchorY)})}${entranceTag()}`;
    return entranceTag();
  };
  const templateUpper = [
    "bold-yellow", "neon-gaming", "violet-pop", "beast-pop", "box-pop",
    "neon-pop", "comic-pop", "fire-pop", "ice-pop", "outline",
    "shadow-3d", "meme-pop", "glitch", "bubble",
  ].includes(template);
  const upper =
    cs.capitals === "all" ? true : cs.capitals === "spoken" ? false : templateUpper;
  const show = (w: string) => (upper ? w.toUpperCase() : w);
  const wordByWord =
    template === "karaoke" || template === "typewriter" || cs.entrance === "type";

  for (const cue of cues) {
    if (cue.end <= 0 || cue.start >= durationSec) continue;
    const words = cue.text
      .replace(/[{}]/g, "")
      .split(/\s+/)
      .filter(Boolean);
    if (words.length === 0) continue;
    const chunks: string[][] = [];
    for (let i = 0; i < words.length; i += wordsPerLine)
      chunks.push(words.slice(i, i + wordsPerLine));
    const cueStart = Math.max(0, cue.start);
    const cueEnd = Math.min(durationSec, Math.max(cue.end, cueStart + 0.4));
    const span = Math.max(0.4, cueEnd - cueStart);

    if (opts.multiline) {
      // Hook: every line on screen together for the whole cue.
      const longest = words.reduce((a, b) => (b.length > a.length ? b : a), "");
      const text = chunks
        .map((chunk) =>
          chunk
            .map((w) =>
              w === longest && cs.highlight !== cs.color
                ? `{\\c${highlight}}${show(w)}{\\c${primary}}`
                : show(w),
            )
            .join(" "),
        )
        .join("\\N");
      lines.push(
        `Dialogue: 1,${assTime(cueStart)},${assTime(cueEnd)},Cap,,0,0,0,,${posTag()}${text}`,
      );
      continue;
    }

    chunks.forEach((chunk, idx) => {
      const start = cueStart + (span * idx) / chunks.length;
      const end = Math.min(durationSec, cueStart + (span * (idx + 1)) / chunks.length);
      if (end <= start) return;
      if (wordByWord) {
        // Type/karaoke: one event per word. Words already spoken stay,
        // the current word is highlighted, later words are invisible —
        // a real typewriter reveal synced across the chunk.
        const per = (end - start) / chunk.length;
        chunk.forEach((_w, wi) => {
          const ws = start + per * wi;
          const we = wi === chunk.length - 1 ? end : start + per * (wi + 1);
          const text = chunk
            .map((w, i) => {
              if (i < wi) return show(w);
              if (i === wi)
                return cs.highlight !== cs.color
                  ? `{\\c${highlight}}${show(w)}{\\c${primary}}`
                  : show(w);
              return `{\\alpha&HFF&}${show(w)}{\\alpha&H00&}`;
            })
            .join(" ");
          lines.push(
            `Dialogue: 1,${assTime(ws)},${assTime(we)},Cap,,0,0,0,,${posTag()}${text}`,
          );
        });
        return;
      }
      // Highlight the longest word, Hormozi-style (matches the preview).
      const longest = chunk.reduce((a, b) => (b.length > a.length ? b : a), "");
      const text = chunk
        .map((w) =>
          w === longest && cs.highlight !== cs.color
            ? `{\\c${highlight}}${show(w)}{\\c${primary}}`
            : show(w),
        )
        .join(" ");
      if (template === "glitch") {
        const plain = chunk.map(show).join(" ");
        lines.push(
          `Dialogue: 0,${assTime(start)},${assTime(end)},Cap,,0,0,0,,{\\c${assColor("#2dd4bf")}\\pos(${Math.round(W / 2 - 4 * scale)},${Math.round(H * anchorY)})}${plain}`,
          `Dialogue: 0,${assTime(start)},${assTime(end)},Cap,,0,0,0,,{\\c${assColor("#60a5fa")}\\pos(${Math.round(W / 2 + 4 * scale)},${Math.round(H * anchorY)})}${plain}`,
        );
      }
      lines.push(
        `Dialogue: 1,${assTime(start)},${assTime(end)},Cap,,0,0,0,,${posTag()}${text}`,
      );
    });
  }
  return lines.join("\n");
}

const FONT_BOLD = "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf";
const FONT_DEVANAGARI = "/usr/share/fonts/truetype/noto/NotoSansDevanagari-Bold.ttf";

function hasDevanagari(text: string): boolean {
  return /[\u0900-\u097F]/.test(text);
}

function wrapText(text: string, maxChars: number): string {
  const words = text.split(/\s+/).filter(Boolean);
  const lines: string[] = [];
  let line = "";
  for (const word of words) {
    if ((line + " " + word).trim().length > maxChars && line) {
      lines.push(line);
      line = word;
    } else {
      line = (line + " " + word).trim();
    }
  }
  if (line) lines.push(line);
  return lines.slice(0, 3).join("\n");
}

// ---------- handlers ----------


// Download one chunk (video+audio in parallel) to a local file. The
// privileged filesystem does not persist between calls, so download and
// render of a part happen inside ONE call and bytes travel as base64.

// Ranged segment download: YouTube/Twitch/Kick VOD files are fragmented
// MP4 with an sidx index mapping time -> byte ranges. ffmpeg input-seeking
// on these URLs is throttled to ~2x realtime; fetching the exact segment
// byte ranges in parallel 1MB chunks measured ~8x faster (60s segment:
// ~5s vs ~40s). Returns null when the file has no sidx (caller falls back
// to ffmpeg).
const RANGE_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36";

async function fetchRange(
  url: string,
  start: number,
  end: number,
): Promise<Buffer | null> {
  // Short timeout + one retry: a stalled chunk must fail fast so the
  // caller can refresh stream URLs instead of spinning for a minute.
  // (node:https keep-alive agent was measured slower here 2026-12-29
  // and pushed a preview past the 30s action budget; plain fetch wins.)
  for (let attempt = 0; attempt < 1; attempt++) {
    try {
      const res = await fetch(url, {
        headers: {
          "User-Agent": RANGE_UA,
          Referer: "https://www.youtube.com/",
          Range: `bytes=${start}-${end}`,
        },
        signal: AbortSignal.timeout(5000),
      });
      if (res.status !== 206 && res.status !== 200) continue;
      const buf = Buffer.from(await res.arrayBuffer());
      if (buf.length > 0) return buf;
    } catch {
      // retry
    }
  }
  return null;
}

interface SidxSegment {
  startSec: number;
  endSec: number;
  startByte: number;
  endByte: number;
}

function parseSidx(head: Buffer): { headBytes: number; segments: SidxSegment[] } | null {
  let i = 0;
  let sidxOff = -1;
  let firstMoof = -1;
  while (i + 8 <= head.length) {
    const size = head.readUInt32BE(i);
    const type = head.toString("latin1", i + 4, i + 8);
    if (size < 8) return null;
    if (type === "sidx") sidxOff = i;
    if (type === "moof") {
      firstMoof = i;
      break;
    }
    i += size;
  }
  if (sidxOff < 0 || firstMoof < 0) return null;
  const sidxSize = head.readUInt32BE(sidxOff);
  if (sidxOff + sidxSize > head.length) return null;
  let off = sidxOff + 8;
  const version = head[off]!;
  off += 4;
  off += 4; // reference_ID
  const timescale = head.readUInt32BE(off);
  off += 4;
  off += version === 1 ? 16 : 8; // earliest presentation time + first offset
  off += 2; // reserved
  const refCount = head.readUInt16BE(off);
  off += 2;
  if (!timescale || refCount === 0 || off + refCount * 12 > head.length)
    return null;
  const segments: SidxSegment[] = [];
  let t = 0;
  let b = firstMoof;
  for (let k = 0; k < refCount; k++) {
    const refSize = head.readUInt32BE(off) & 0x7fffffff;
    const dur = head.readUInt32BE(off + 4) / timescale;
    off += 12;
    segments.push({ startSec: t, endSec: t + dur, startByte: b, endByte: b + refSize });
    t += dur;
    b += refSize;
  }
  return { headBytes: firstMoof, segments };
}

interface TrackIndex {
  head: Buffer;
  headBytes: number;
  segments: SidxSegment[];
  debug: string;
}

// Head: ftyp + moov + sidx. sidx for a multi-hour video is ~50KB, so a
// 384KB head almost always covers it; only fall back to 1MB when the
// parse fails. Fetching a full 1MB head for every filmstrip frame was
// 12MB of waste and a big reason the timeline stayed dark.
// Track index cache: the head fetch is a serial bottleneck (measured
// 128KB in 7.3s on a throttled googlevideo host) before any segment
// chunk can start. Segment byte offsets are stable per video+format,
// so cache the parsed index in the engine cache dir keyed by the
// googlevideo id+itag params; probe warms it, preview/filmstrip/layout/
// render then go straight to parallel segment chunks.
function trackIndexCachePath(cacheDir: string, url: string): string | null {
  try {
    const u = new URL(url);
    const id = u.searchParams.get("id") ?? "";
    const itag = u.searchParams.get("itag") ?? "";
    if (!id || !itag) return null;
    let h = 0;
    const raw = `${id}|${itag}`;
    for (let i = 0; i < raw.length; i++)
      h = (Math.imul(h, 31) + raw.charCodeAt(i)) >>> 0;
    return join(cacheDir, `track-index-${h.toString(16)}-${itag}.json`);
  } catch {
    return null;
  }
}

async function getTrackIndex(
  url: string,
  cacheDir?: string,
): Promise<TrackIndex | null> {
  const started = Date.now();
  const cachePath = cacheDir ? trackIndexCachePath(cacheDir, url) : null;
  if (cachePath && existsSync(cachePath)) {
    try {
      const cached = JSON.parse(readFileSync(cachePath, "utf8")) as {
        headBase64: string;
        headBytes: number;
        segments: SidxSegment[];
        savedAt: number;
      };
      if (Date.now() - cached.savedAt < 6 * 60 * 60 * 1000 && cached.segments.length > 0) {
        return {
          head: Buffer.from(cached.headBase64, "base64"),
          headBytes: cached.headBytes,
          segments: cached.segments,
          debug: `index-cache:${Date.now() - started}ms,headBytes=${cached.headBytes},segs=${cached.segments.length}`,
        };
      }
    } catch {
      // fall through to fetch
    }
  }
  // Parallel head fetch: per-connection slow-start makes one 128KB
  // request take seconds; four 32KB ranges in parallel beat it.
  // Most heads (moov+sidx) fit in 32KB; fetch that first and only pull
  // more when the sidx runs past it (very long videos). Every extra
  // parallel head request is another chance for a 7s straggler.
  const headPartMs: number[] = [];
  const timedRange = async (s: number, e: number) => {
    const t = Date.now();
    const r = await fetchRange(url, s, e);
    headPartMs.push(Date.now() - t);
    return r;
  };
  let head = await timedRange(0, 32767);
  if (head && !parseSidx(head)) {
    const rest = await Promise.all([
      timedRange(32768, 65535),
      timedRange(65536, 98303),
      timedRange(98304, 131071),
    ]);
    head = rest.every(Boolean)
      ? Buffer.concat([head, ...(rest as Buffer[])])
      : await fetchRange(url, 0, 131071);
  }
  let result: TrackIndex | null = null;
  if (head) {
    const parsed = parseSidx(head);
    if (parsed)
      result = {
        head, headBytes: parsed.headBytes, segments: parsed.segments,
        debug: `head128k:${Date.now() - started}ms[parts=${headPartMs.join("/")}],headBytes=${parsed.headBytes},segs=${parsed.segments.length}`,
      };
  }
  if (!result) {
    const bigHead = await fetchRange(url, 0, 1048575);
    if (!bigHead) return null;
    const parsed = parseSidx(bigHead);
    if (!parsed) return null;
    result = {
      head: bigHead, headBytes: parsed.headBytes, segments: parsed.segments,
      debug: `head1m:${Date.now() - started}ms,headBytes=${parsed.headBytes},segs=${parsed.segments.length}`,
    };
  }
  if (cachePath) {
    try {
      mkdirSync(cacheDir!, { recursive: true });
      writeFileSync(
        cachePath,
        JSON.stringify({
          headBase64: result.head
            .subarray(0, result.headBytes)
            .toString("base64"),
          headBytes: result.headBytes,
          segments: result.segments,
          savedAt: Date.now(),
        }),
      );
    } catch {
      // cache is best-effort
    }
  }
  return result;
}

async function downloadRangedTrack(
  url: string,
  startSec: number,
  endSec: number,
  cacheDir: string,
  fileName: string,
  index?: TrackIndex | null,
): Promise<{ path: string; offsetSec: number; debug: string } | null> {
  const parsed = index ?? (await getTrackIndex(url, cacheDir));
  if (!parsed) return null;
  const head = parsed.head;
  const chosen = parsed.segments.filter(
    (s) => s.endSec > startSec && s.startSec < endSec,
  );
  if (chosen.length === 0) return null;
  const byteStart = chosen[0]!.startByte;
  const byteEnd = chosen[chosen.length - 1]!.endByte - 1;
  const chunkSize = 131072;
  const ranges: { s: number; e: number }[] = [];
  for (let s = byteStart; s <= byteEnd; s += chunkSize)
    ranges.push({ s, e: Math.min(byteEnd, s + chunkSize - 1) });
  const parts: (Buffer | null)[] = new Array(ranges.length).fill(null);
  let next = 0;
  const worker = async () => {
    while (next < ranges.length) {
      const idx = next++;
      const r = ranges[idx]!;
      parts[idx] = await fetchRange(url, r.s, r.e);
    }
  };
  await Promise.all(
    Array.from({ length: Math.min(24, ranges.length) }, () => worker()),
  );
  // One stalled chunk must not kill the whole segment (that drops the
  // caller into a 24s throttled ffmpeg seek). Retry only the missing
  // chunks, twice, before giving up.
  for (let round = 0; round < 2; round++) {
    const missing = parts
      .map((part, idx) => (part === null ? idx : -1))
      .filter((idx) => idx >= 0);
    if (missing.length === 0) break;
    await Promise.all(
      missing.map(async (idx) => {
        const r = ranges[idx]!;
        parts[idx] = await fetchRange(url, r.s, r.e);
      }),
    );
  }
  if (parts.some((p) => p === null)) return null;
  const outPath = join(cacheDir, fileName);
  writeFileSync(
    outPath,
    Buffer.concat([head.subarray(0, parsed.headBytes), ...(parts as Buffer[])]),
  );
  return {
    path: outPath,
    offsetSec: Math.max(0, startSec - chosen[0]!.startSec),
    debug: `${parsed.debug},segBytes=${byteEnd - byteStart + 1},chunks=${ranges.length}`,
  };
}

// Post-live VODs (and some live replays) only expose http_dash_segments
// URLs: ffmpeg seeking on them hangs/403s, but fragments are addressable
// by &sq=<n> (2s each, verified 2026-12-29). Fetch the fragment range for
// video+audio in parallel, concat, and normalize timestamps by re-encode.
async function downloadDashChunk(
  urls: string[],
  startSec: number,
  endSec: number,
  cacheDir: string,
  fileName: string,
): Promise<{ ok: boolean; error: string | null; path: string | null; durationSec: number; offsetSec: number }> {
  const segDur = 2;
  const sqStart = Math.max(0, Math.floor(startSec / segDur));
  const sqEnd = Math.max(sqStart + 1, Math.ceil(endSec / segDur));
  const stamp = `${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
  const fetchSq = async (url: string, sq: number): Promise<Buffer | null> => {
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const sep = url.includes("?") ? "&" : "?";
        const res = await fetch(`${url}${sep}sq=${sq}`, {
          signal: AbortSignal.timeout(5000),
        });
        if (res.ok) {
          const buf = Buffer.from(await res.arrayBuffer());
          if (buf.length > 200) return buf;
        }
      } catch {
        // retry
      }
    }
    return null;
  };
  const tracks: string[] = [];
  for (let t = 0; t < Math.min(2, urls.length); t++) {
    const sqs = Array.from({ length: sqEnd - sqStart }, (_, i) => sqStart + i);
    const parts = await Promise.all(sqs.map((sq) => fetchSq(urls[t]!, sq)));
    if (parts.some((part) => part === null)) {
      return {
        ok: false,
        error: "A stream segment could not be downloaded. Retrying automatically...",
        path: null,
        durationSec: 0,
        offsetSec: 0,
      };
    }
    const trackPath = join(cacheDir, `dash-track-${stamp}-${t}.mp4`);
    writeFileSync(trackPath, Buffer.concat(parts as Buffer[]));
    tracks.push(trackPath);
  }
  const outPath = join(cacheDir, fileName);
  const muxArgs =
    tracks.length >= 2
      ? [
          "-hide_banner", "-loglevel", "error",
          "-i", tracks[0]!, "-i", tracks[1]!,
          "-map", "0:v:0", "-map", "1:a:0",
          "-vf", "setpts=N/(30*TB)",
          "-af", "asetpts=N/SR/TB",
          "-c:v", "libx264", "-preset", "ultrafast", "-crf", "18",
          "-c:a", "aac", "-b:a", "160k",
          "-movflags", "+faststart", "-y", outPath,
        ]
      : [
          "-hide_banner", "-loglevel", "error",
          "-i", tracks[0]!,
          "-vf", "setpts=N/(30*TB)",
          "-af", "asetpts=N/SR/TB",
          "-c:v", "libx264", "-preset", "ultrafast", "-crf", "18",
          "-c:a", "aac", "-b:a", "160k",
          "-movflags", "+faststart", "-y", outPath,
        ];
  const mux = await run("ffmpeg", muxArgs, { timeoutMs: 25000 });
  if (mux.code !== 0 || !existsSync(outPath)) {
    return {
      ok: false,
      error: `Segment download failed: ${mux.stderr.trim().split("\n").pop()?.slice(0, 200) ?? "mux error"}. Tap Retry.`,
      path: null,
      durationSec: 0,
      offsetSec: 0,
    };
  }
  const probed = await probe(outPath);
  const wantDur = endSec - startSec;
  if (!probed || probed.durationSec < Math.min(3, wantDur - 2)) {
    return {
      ok: false,
      error: "The downloaded segment was empty. Retrying automatically...",
      path: null,
      durationSec: 0,
      offsetSec: 0,
    };
  }
  return {
    ok: true, error: null, path: outPath,
    durationSec: probed.durationSec,
    offsetSec: Math.max(0, startSec - sqStart * segDur),
  };
}

interface ChunkResult {
  ok: boolean;
  error: string | null;
  path: string | null;
  durationSec: number;
  offsetSec: number;
  audioPath: string | null;
  audioOffsetSec: number;
  debug?: string;
}

async function downloadChunkToFile(
  urls: string[],
  startSec: number,
  endSec: number,
  cacheDir: string,
  fileName: string,
): Promise<ChunkResult> {
  mkdirSync(cacheDir, { recursive: true });
  const outPath = join(cacheDir, fileName);
  const wantDur = endSec - startSec;
  const fail = (error: string): ChunkResult => ({
    ok: false, error, path: null, durationSec: 0, offsetSec: 0,
    audioPath: null, audioOffsetSec: 0,
  });
  if (urls[0]?.includes("source=yt_live_broadcast")) {
    const dash = await downloadDashChunk(urls, startSec, endSec, cacheDir, fileName);
    return { ...dash, audioPath: null, audioOffsetSec: 0 };
  }
  if (urls.length === 0)
    return fail("No downloadable stream URL is available. Tap Retry to refresh the link.");
  // Fast path: ranged sidx segment fetch, video+audio in parallel.
  const rangedStarted = Date.now();
  let rangedDebug = "ranged:skipped";
  try {
    const stamp = `${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
    const [video, audio] = await Promise.all([
      downloadRangedTrack(urls[0]!, startSec, endSec, cacheDir, `ranged-v-${stamp}.mp4`),
      urls.length >= 2
        ? downloadRangedTrack(urls[1]!, startSec, endSec, cacheDir, `ranged-a-${stamp}.m4a`)
        : Promise.resolve(null),
    ]);
    rangedDebug = `ranged:v=${video ? `ok[${video.debug}]` : "null"},a=${audio ? `ok[${audio.debug}]` : "null"},${Date.now() - rangedStarted}ms`;
    if (video && (urls.length < 2 || audio)) {
      return {
        ok: true,
        error: null,
        path: video.path,
        durationSec: wantDur,
        offsetSec: video.offsetSec,
        audioPath: audio?.path ?? null,
        audioOffsetSec: audio?.offsetSec ?? 0,
        debug: rangedDebug,
      };
    }
    // Video ranged worked but audio did not: keep the fast video and
    // fetch only the small audio track with ffmpeg instead of redoing
    // the whole segment through throttled seeking.
    if (video && urls.length >= 2) {
      const ua2 =
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36";
      const aPath = join(cacheDir, `ranged-a-ff-${stamp}.m4a`);
      const aRes = await run("ffmpeg", [
        "-hide_banner", "-loglevel", "error",
        "-user_agent", ua2,
        "-referer", "https://www.youtube.com/",
        "-ss", String(Math.max(0, startSec)),
        "-t", String(wantDur + 1),
        "-i", urls[1]!,
        "-map", "0:a:0", "-c", "copy", "-y", aPath,
      ], { timeoutMs: 6000 });
      if (aRes.code === 0 && existsSync(aPath)) {
        return {
          ok: true,
          error: null,
          path: video.path,
          durationSec: wantDur,
          offsetSec: video.offsetSec,
          audioPath: aPath,
          audioOffsetSec: 0,
          debug: `${rangedDebug}+audio-ffmpeg:${Date.now() - rangedStarted}ms`,
        };
      }
      // No audio is better than a 20s wait: preview plays muted first.
      return {
        ok: true,
        error: null,
        path: video.path,
        durationSec: wantDur,
        offsetSec: video.offsetSec,
        audioPath: null,
        audioOffsetSec: 0,
        debug: `${rangedDebug}+no-audio`,
      };
    }
  } catch (e) {
    rangedDebug = `ranged:threw ${e instanceof Error ? e.message.slice(0, 80) : ""}`;
  }
  if (Date.now() - rangedStarted > 9000) {
    // No time left for a throttled ffmpeg seek inside the 30s action
    // budget; fail fast so the caller retries/downgrades instead of
    // the daemon killing the step mid-flight.
    return {
      ...fail(
        "The stream is answering slowly right now. Retrying automatically...",
      ),
      debug: rangedDebug,
    };
  }
  const ua =
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36";
  const inputArgs = (url: string) => [
    "-hide_banner", "-loglevel", "error",
    "-user_agent", ua,
    "-referer", "https://www.youtube.com/",
    "-ss", String(Math.max(0, startSec)),
    "-t", String(wantDur + 1),
    "-i", url,
  ];
  const stamp = `${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
  if (urls.length >= 2) {
    const vPath = join(cacheDir, `chunk-v-${stamp}.mp4`);
    const aPath = join(cacheDir, `chunk-a-${stamp}.m4a`);
    const [vRes, aRes] = await Promise.all([
      run("ffmpeg", [...inputArgs(urls[0]!), "-map", "0:v:0", "-c", "copy", "-y", vPath], { timeoutMs: 24000 }),
      run("ffmpeg", [...inputArgs(urls[1]!), "-map", "0:a:0", "-c", "copy", "-y", aPath], { timeoutMs: 24000 }),
    ]);
    if (vRes.code !== 0 || aRes.code !== 0) {
      const bad = vRes.code !== 0 ? vRes : aRes;
      return fail(`Segment download failed: ${bad.stderr.trim().split("\n").pop()?.slice(0, 200) ?? "network error"}. Tap Retry.`);
    }
    const mux = await run("ffmpeg", [
      "-hide_banner", "-loglevel", "error",
      "-i", vPath, "-i", aPath,
      "-map", "0:v:0", "-map", "1:a:0",
      "-c", "copy", "-avoid_negative_ts", "make_zero",
      "-movflags", "+faststart", "-y", outPath,
    ], { timeoutMs: 60000 });
    if (mux.code !== 0)
      return fail(`Segment download failed: ${mux.stderr.trim().split("\n").pop()?.slice(0, 200) ?? "mux error"}. Tap Retry.`);
  } else {
    const dl = await run("ffmpeg", [
      ...inputArgs(urls[0]!),
      "-c", "copy", "-avoid_negative_ts", "make_zero",
      "-movflags", "+faststart", "-y", outPath,
    ], { timeoutMs: 24000 });
    if (dl.code !== 0)
      return fail(`Segment download failed: ${dl.stderr.trim().split("\n").pop()?.slice(0, 200) ?? "network error"}. Tap Retry.`);
  }
  const probed = await probe(outPath);
  if (!probed || probed.durationSec < Math.min(3, wantDur - 2))
    return fail("The downloaded segment was empty. The link may be blocked right now. Retrying automatically...");
  return {
    ok: true, error: null, path: outPath,
    durationSec: probed.durationSec, offsetSec: 0,
    audioPath: null, audioOffsetSec: 0,
    debug: `${rangedDebug} -> ffmpeg-seek:${Date.now() - rangedStarted}ms`,
  };
}

// Capture one part of a LIVE stream. YouTube: fetch DVR segments by
// sequence number ending ~20s behind the live edge (stable, no waiting).
// Twitch/Kick HLS without addressable segments: record forward in real
// time for the part length.
async function downloadLiveChunk(
  manifestUrl: string,
  edgeSq: number | null,
  segDur: number | null,
  backSec: number,
  clipDurationSec: number,
  partOffsetSec: number,
  partDurationSec: number,
  cacheDir: string,
  fileName: string,
): Promise<{ ok: boolean; error: string | null; path: string | null; offsetSec: number }> {
  mkdirSync(cacheDir, { recursive: true });
  const outPath = join(cacheDir, fileName);
  const manifest = await fetchLiveManifest(manifestUrl);
  if (manifest && edgeSq !== null) {
    const seg = segDur && segDur > 0 ? segDur : manifest.segDur;
    const bufferSec = 20;
    const partEndAgo =
      backSec + bufferSec + (clipDurationSec - (partOffsetSec + partDurationSec));
    const partStartAgo = partEndAgo + partDurationSec;
    const endSq = edgeSq - Math.floor(partEndAgo / seg);
    const startSq = endSq - Math.ceil(partDurationSec / seg);
    const stamp = `${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
    const segPaths: string[] = [];
    const fetches: Promise<boolean>[] = [];
    for (let sq = startSq; sq <= endSq; sq++) {
      const url = manifest.segmentTemplate.replace(/\/sq\/\d+\//, `/sq/${sq}/`);
      const segPath = join(cacheDir, `live-seg-${stamp}-${sq}.ts`);
      segPaths.push(segPath);
      fetches.push(
        (async () => {
          for (let attempt = 0; attempt < 3; attempt++) {
            try {
              const res = await fetch(url, { signal: AbortSignal.timeout(30000) });
              if (!res.ok) continue;
              const bytes = new Uint8Array(await res.arrayBuffer());
              if (bytes.length < 10000) continue;
              writeFileSync(segPath, bytes);
              return true;
            } catch {
              // retry
            }
          }
          return false;
        })(),
      );
    }
    const results = await Promise.all(fetches);
    if (results.some((r) => !r)) {
      return {
        ok: false,
        error:
          "A live segment could not be downloaded. The stream may have just ended or the connection dropped. Retrying automatically...",
        path: null,
        offsetSec: 0,
      };
    }
    const listPath = join(cacheDir, `live-list-${stamp}.txt`);
    writeFileSync(
      listPath,
      segPaths.map((path) => `file '${path.replace(/'/g, "'\\''")}'`).join("\n"),
    );
    const mux = await run(
      "ffmpeg",
      [
        "-hide_banner", "-loglevel", "error",
        "-f", "concat", "-safe", "0",
        "-i", listPath,
        "-c", "copy",
        "-avoid_negative_ts", "make_zero",
        "-movflags", "+faststart",
        "-y", outPath,
      ],
      { timeoutMs: 60000 },
    );
    if (mux.code !== 0 || !existsSync(outPath)) {
      return {
        ok: false,
        error: `Live segment join failed: ${mux.stderr.trim().split("\n").pop()?.slice(0, 200) ?? "ffmpeg error"}`,
        path: null,
        offsetSec: 0,
      };
    }
    // Offset of the wanted part start inside the concatenated segments.
    const coveredAgo = (edgeSq - startSq + 1) * seg;
    const offsetSec = Math.max(0, coveredAgo - partStartAgo);
    return { ok: true, error: null, path: outPath, offsetSec };
  }
  // Forward recording fallback (Twitch/Kick live HLS).
  const rec = await run(
    "ffmpeg",
    [
      "-hide_banner", "-loglevel", "error",
      "-live_start_index", "-2",
      "-i", manifestUrl,
      "-t", String(partDurationSec + 1),
      "-c", "copy",
      "-avoid_negative_ts", "make_zero",
      "-movflags", "+faststart",
      "-y", outPath,
    ],
    { timeoutMs: (partDurationSec + 45) * 1000 },
  );
  if (rec.code !== 0 || !existsSync(outPath)) {
    return {
      ok: false,
      error: `Live recording failed: ${rec.stderr.trim().split("\n").pop()?.slice(0, 200) ?? "network error"}. Retrying automatically...`,
      path: null,
      offsetSec: 0,
    };
  }
  const probed = await probe(outPath);
  if (!probed || probed.durationSec < Math.min(3, partDurationSec - 2)) {
    return {
      ok: false,
      error: "The live recording came back empty. The stream may have ended. Retrying automatically...",
      path: null,
      offsetSec: 0,
    };
  }
  return { ok: true, error: null, path: outPath, offsetSec: 0 };
}

export const handlers = definePrivilegedHandlers(clipEngine, {
  async analyzeSource(args) {
    const empty = {
      ok: false,
      error: null as string | null,
      title: null,
      uploader: null,
      durationSec: null,
      isLive: false,
      thumbnailUrl: null,
      heatmap: [] as { start: number; end: number; value: number }[],
      chapters: [] as { start: number; title: string }[],
      cues: [] as Cue[],
      captionLang: null,
      streamUrls: [] as string[],
      dataUrls: [] as string[],
      previewUrls: [] as string[],
      liveEdgeSq: null,
      liveSegDur: null,
      viewers: null,
      startedAtSec: null,
    };
    try {
      const ytdlp = await ensureYtDlp(args.cacheDir);
      // Parallel resolves (see probeSource): sequential yt-dlp calls
      // blow the 30s action budget on a slow network.
      const streamUrlsPromise = resolveStreamUrls(
        ytdlp, args.cacheDir, args.url, args.quality, false,
      );
      const dataUrlsPromise = resolveStreamUrls(
        ytdlp, args.cacheDir, args.url, "data", false,
      );
      const subsPromise = slimSubs(ytdlp, args.cacheDir, args.url);
      let { info, error: lastError } = await slimInfo(ytdlp, args.cacheDir, args.url);
      if (!info) {
        const retry = await slimInfo(ytdlp, args.cacheDir, args.url, [
          "--extractor-args", "youtube:player_client=tv_embedded",
        ]);
        info = retry.info;
        if (!info) lastError = retry.error || lastError;
      }
      if (!info) return { ...empty, error: lastError };
      const isLive = info.is_live === true || info.live_status === "is_live";
      const heatmapRaw = (info.heatmap ?? []) as {
        start_time?: number;
        end_time?: number;
        value?: number;
      }[];
      const chaptersRaw = (info.chapters ?? []) as {
        start_time?: number;
        title?: string;
      }[];
      const [cueResult, streamUrls, dataUrls, previewUrls] = await Promise.all([
        withTimeout(
          (async () => {
            if (args.captionsOn === false) return { cues: [] as Cue[], lang: null };
            const subs = await subsPromise;
            return fetchCues({ ...info, ...subs }, args.captionLang);
          })(),
          9000,
          { cues: [] as Cue[], lang: null },
        ),
        isLive
          ? resolveStreamUrls(ytdlp, args.cacheDir, args.url, args.quality, true)
          : streamUrlsPromise,
        isLive ? Promise.resolve([] as string[]) : dataUrlsPromise,
        Promise.resolve([] as string[]),
      ]);
      let liveEdgeSq: number | null = null;
      let liveSegDur: number | null = null;
      if (isLive && streamUrls[0]) {
        const manifest = await fetchLiveManifest(streamUrls[0]);
        if (manifest) {
          liveEdgeSq = manifest.edgeSq;
          liveSegDur = manifest.segDur;
        }
      }
      const startedAtSec =
        typeof info.release_timestamp === "number"
          ? info.release_timestamp
          : typeof info.timestamp === "number"
            ? info.timestamp
            : null;
      const durationSec =
        typeof info.duration === "number"
          ? info.duration
          : isLive && startedAtSec
            ? Math.max(0, Math.floor(Date.now() / 1000) - startedAtSec)
            : null;
      return {
        ok: true,
        error: null,
        title: typeof info.title === "string" ? info.title : null,
        uploader:
          typeof info.uploader === "string"
            ? info.uploader
            : typeof info.channel === "string"
              ? info.channel
              : null,
        durationSec,
        isLive,
        thumbnailUrl: typeof info.thumbnail === "string" ? info.thumbnail : null,
        heatmap: heatmapRaw
          .filter((h) => h.start_time !== undefined && h.end_time !== undefined)
          .map((h) => ({
            start: h.start_time ?? 0,
            end: h.end_time ?? 0,
            value: h.value ?? 0,
          })),
        chapters: chaptersRaw
          .filter((c) => c.start_time !== undefined)
          .map((c) => ({ start: c.start_time ?? 0, title: c.title ?? "" })),
        cues: cueResult.cues,
        captionLang: cueResult.lang,
        streamUrls,
        dataUrls,
        previewUrls,
        liveEdgeSq,
        liveSegDur,
        viewers:
          typeof info.concurrent_view_count === "number"
            ? info.concurrent_view_count
            : null,
        startedAtSec,
      };
    } catch (e) {
      return {
        ...empty,
        error: e instanceof Error ? e.message : "Could not read this link.",
      };
    }
  },

  async fetchSegment(args) {
    const fail = (error: string) => ({
      ok: false,
      error,
      path: null,
      sizeBytes: 0,
      width: 0,
      height: 0,
      durationSec: 0,
      fromCache: false,
    });
    try {
      mkdirSync(args.cacheDir, { recursive: true });
      const outPath = join(args.cacheDir, args.fileName);
      const wantDur = args.endSec - args.startSec;
      if (existsSync(outPath)) {
        const cached = await probe(outPath);
        if (cached && cached.durationSec >= wantDur - 2) {
          return {
            ok: true,
            error: null,
            path: outPath,
            sizeBytes: statSync(outPath).size,
            width: cached.width,
            height: cached.height,
            durationSec: cached.durationSec,
            fromCache: true,
          };
        }
      }
      const ytdlp = await ensureYtDlp(args.cacheDir);
      const formats =
        args.quality === "hd"
          ? [
              "bv*[height<=1080][ext=mp4]+ba[ext=m4a]/bv*[height<=1080]+ba/b[height<=1080]/b",
              "bv*[height<=720]+ba/b[height<=720]/b",
            ]
          : [
              "bv*[height<=720][ext=mp4]+ba[ext=m4a]/bv*[height<=720]+ba/b[height<=720]/b",
              "bv*[height<=540]+ba/b[height<=540]/b",
              "b",
            ];
      let lastError = "Download failed.";
      for (const format of formats) {
        const urlsRes = await run(
          ytdlp[0]!,
          [
            ...ytdlp.slice(1),
            "--no-playlist",
            "--socket-timeout", "20",
            "--no-warnings",
            "-f", format,
            "-g",
            args.url,
          ],
          { timeoutMs: 90000, env: ytdlpEnv(args.cacheDir) },
        );
        if (urlsRes.code !== 0) {
          lastError = friendlyDownloadError(urlsRes.stderr);
          continue;
        }
        const urls = urlsRes.stdout.trim().split("\n").filter(Boolean);
        if (urls.length === 0) {
          lastError = "No downloadable format was found for this link.";
          continue;
        }
        const ffArgs: string[] = ["-hide_banner", "-loglevel", "error"];
        for (const url of urls.slice(0, 2)) {
          ffArgs.push(
            "-ss", String(Math.max(0, args.startSec)),
            "-t", String(wantDur + 1),
            "-i", url,
          );
        }
        if (urls.length >= 2) ffArgs.push("-map", "0:v:0", "-map", "1:a:0");
        ffArgs.push(
          "-c", "copy",
          "-avoid_negative_ts", "make_zero",
          "-movflags", "+faststart",
          "-y", outPath,
        );
        const dl = await run("ffmpeg", ffArgs, { timeoutMs: 420000 });
        if (dl.code !== 0) {
          lastError = `Segment download failed: ${dl.stderr.trim().split("\n").pop()?.slice(0, 200) ?? "network error"}`;
          continue;
        }
        const probed = await probe(outPath);
        if (!probed || probed.durationSec < Math.min(3, wantDur - 2)) {
          lastError =
            "The downloaded segment was empty. The stream may still be live or the link may be blocked.";
          continue;
        }
        return {
          ok: true,
          error: null,
          path: outPath,
          sizeBytes: statSync(outPath).size,
          width: probed.width,
          height: probed.height,
          durationSec: probed.durationSec,
          fromCache: false,
        };
      }
      return fail(lastError);
    } catch (e) {
      return fail(e instanceof Error ? e.message : "Segment download failed.");
    }
  },

  async saveUpload(args) {
    try {
      mkdirSync(args.cacheDir, { recursive: true });
      const outPath = join(args.cacheDir, args.fileName);
      const bytes = Buffer.from(args.base64, "base64");
      writeFileSync(outPath, bytes);
      const probed = await probe(outPath);
      if (!probed) {
        return {
          ok: false,
          error: "This file does not look like a playable video.",
          path: null,
          sizeBytes: statSync(outPath).size,
          width: 0,
          height: 0,
          durationSec: 0,
        };
      }
      return {
        ok: true,
        error: null,
        path: outPath,
        sizeBytes: statSync(outPath).size,
        width: probed.width,
        height: probed.height,
        durationSec: probed.durationSec,
      };
    } catch (e) {
      return {
        ok: false,
        error: e instanceof Error ? e.message : "Upload could not be saved.",
        path: null,
        sizeBytes: 0,
        width: 0,
        height: 0,
        durationSec: 0,
      };
    }
  },

  async renderClip(args) {
    const started = Date.now();
    const fail = (error: string) => ({
      ok: false,
      error,
      base64: null,
      posterBase64: null,
      sizeBytes: 0,
      width: 0,
      height: 0,
      durationSec: 0,
      renderMs: Date.now() - started,
      path: null,
      hasAudio: false,
      audioMeanDb: null,
    });
    try {
      mkdirSync(args.cacheDir, { recursive: true });
      let segmentPath = args.segmentPath;
      let audioPath: string | null = null;
      let audioOffsetSec = 0;
      let liveOffsetSec: number | null = null;
      if (args.isLive && args.urls.length > 0) {
        const dl = await downloadLiveChunk(
          args.urls[0]!,
          args.liveEdgeSq,
          args.liveSegDur,
          args.liveBackSec,
          args.clipDurationSec,
          args.progressOffsetSec,
          args.durationSec,
          args.cacheDir,
          `live-chunk-${Date.now()}.mp4`,
        );
        if (!dl.ok || !dl.path) return fail(dl.error ?? "Live capture failed.");
        segmentPath = dl.path;
        liveOffsetSec = dl.offsetSec;
      } else if (args.urls.length > 0) {
        const dl = await downloadChunkToFile(
          args.urls, args.chunkStartSec, args.chunkEndSec,
          args.cacheDir, `chunk-${Date.now()}.mp4`,
        );
        if (!dl.ok || !dl.path) return fail(`${dl.error ?? "Segment download failed."} [${dl.debug ?? ""}]`);
        segmentPath = dl.path;
        audioPath = dl.audioPath;
        audioOffsetSec = dl.audioOffsetSec;
        liveOffsetSec = dl.offsetSec;
      } else if (args.segmentBase64) {
        segmentPath = join(args.cacheDir, `segment-${Date.now()}.mp4`);
        writeFileSync(segmentPath, Buffer.from(args.segmentBase64, "base64"));
      }
      if (!existsSync(segmentPath))
        return fail("The cached source segment is missing. Tap Retry to download it again.");
      const src = await probe(segmentPath);
      if (!src) return fail("The source segment could not be read. Tap Retry.");
      const W = args.quality === "hd" ? 1080 : 720;
      const H = args.quality === "hd" ? 1920 : 1280;
      const ls = parseLayoutSettings(args.layoutSettings);
      const cs = parseCaptionSettings(args.captionSettings, args.captionTemplate);
      if (args.layout === "caption_focus" || args.layout === "podcast_solo") {
        cs.position = "bottom";
      }
      let filter = buildLayoutFilter(args.layout, ls, src.width, src.height, W, H);
      if (args.punchZoom) {
        // Slow push-in across the clip.
        filter += `,scale=${even(W * 1.12)}:${even(H * 1.12)}:flags=bilinear,crop=${W}:${H}:x='(iw-${W})/2':y='(ih-${H})/2'`;
      }
      filter += ",format=yuv420p";

      const extras: string[] = [];
      const stamp = `${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
      if (args.captionsOn && args.cues.length > 0) {
        const assPath = join(args.cacheDir, `cap-${stamp}.ass`);
        writeFileSync(
          assPath,
          buildAss(args.cues, args.captionTemplate, cs, W, H, args.durationSec),
        );
        extras.push(`ass=${assPath.replace(/:/g, "\\:")}`);
      }
      const hook = args.hook.trim();
      const hookHs = args.hookTemplate
        ? parseCaptionSettings(args.hookSettings ?? "{}", args.hookTemplate)
        : null;
      const hookSecs = Math.min(8, Math.max(1, hookHs?.seconds ?? 3));
      if (hook && args.hookTemplate && hookHs && args.progressOffsetSec < hookSecs) {
        // Hook styled like a caption template, shown for the first seconds.
        const hs = hookHs;
        const hookAssPath = join(args.cacheDir, `hook-${stamp}.ass`);
        // Hook sits where the layout says (top by default), all lines on
        // screen together, sized down when the text is long so it stays
        // one clean readable block for the first 3 seconds.
        const hookFontSize =
          hook.length > 44
            ? Math.min(hs.fontSize, 46)
            : hook.length > 28
              ? Math.min(hs.fontSize, 54)
              : hs.fontSize;
        writeFileSync(
          hookAssPath,
          buildAss(
            [{ start: 0, end: Math.max(0.4, Math.min(hookSecs - args.progressOffsetSec, args.durationSec)), text: hook }],
            args.hookTemplate,
            {
              ...hs,
              wordsPerLine: 5,
              fontSize: hookFontSize,
              position:
                hs.position === "custom"
                  ? "custom"
                  : ls.hookPos === "middle" || ls.hookPos === "bottom"
                    ? ls.hookPos
                    : "top",
            },
            W,
            H,
            Math.max(0.4, Math.min(hookSecs - args.progressOffsetSec, args.durationSec)),
            { multiline: true },
          ),
        );
        extras.push(`ass=${hookAssPath.replace(/:/g, "\\:")}`);
      } else if (hook && args.progressOffsetSec < hookSecs) {
        const hookPath = join(args.cacheDir, `hook-${stamp}.txt`);
        const fontSize = Math.round((args.hookStyle === "minimal" ? 44 : 58) * (W / 1080));
        writeFileSync(hookPath, wrapText(hook, args.hookStyle === "minimal" ? 26 : 20));
        const fontFile = hasDevanagari(hook) ? FONT_DEVANAGARI : FONT_BOLD;
        const inBanner = args.layout === "hook_banner";
        const yPos =
          inBanner || ls.hookPos === "top"
            ? inBanner
              ? `${Math.round(H * 0.045)}`
              : `${Math.round(H * 0.07)}`
            : ls.hookPos === "middle"
              ? "(h-text_h)/2"
              : `h-text_h-${Math.round(H * 0.22)}`;
        const box =
          args.hookStyle === "banner" && !inBanner
            ? `:box=1:boxcolor=black@0.55:boxborderw=${Math.round(18 * (W / 1080))}`
            : args.hookStyle === "lime"
              ? `:box=1:boxcolor=0x2F7CFF@0.95:boxborderw=${Math.round(18 * (W / 1080))}`
              : "";
        const color = "white";
        extras.push(
          `drawtext=fontfile=${fontFile}:textfile=${hookPath}:fontsize=${fontSize}:fontcolor=${color}:x=(w-text_w)/2:y=${yPos}:line_spacing=6${box}:shadowcolor=black@0.6:shadowx=2:shadowy=2:enable='between(t,0,${Math.max(0.5, hookSecs - args.progressOffsetSec)})'`,
        );
      }
      if (args.layout === "square" && ls.textBar.trim()) {
        const barPath = join(args.cacheDir, `textbar-${stamp}.txt`);
        writeFileSync(barPath, ls.textBar.trim().slice(0, 60));
        const barY = Math.round(H * clamp(ls.split || 0.5, 0.3, 0.8) + H * 0.012);
        extras.push(
          `drawtext=fontfile=${hasDevanagari(ls.textBar) ? FONT_DEVANAGARI : FONT_BOLD}:textfile=${barPath}:fontsize=${Math.round(44 * (W / 1080))}:fontcolor=white:x=(w-text_w)/2:y=${barY}:shadowcolor=black@0.6:shadowx=2:shadowy=2`,
        );
      }
      const watermark = args.watermark.trim();
      if (watermark) {
        const wmPath = join(args.cacheDir, `wm-${stamp}.txt`);
        writeFileSync(wmPath, watermark.slice(0, 40));
        extras.push(
          `drawtext=fontfile=${hasDevanagari(watermark) ? FONT_DEVANAGARI : FONT_BOLD}:textfile=${wmPath}:fontsize=${Math.round(34 * (W / 1080))}:fontcolor=white@0.85:x=(w-text_w)/2:y=h-text_h-${Math.round(H * 0.045)}:box=1:boxcolor=black@0.35:boxborderw=10`,
        );
      }
      if (args.progressBar) {
        // Static width for this part (drawbox size expressions cannot use t).
        const frac = Math.min(
          1,
          (args.progressOffsetSec + args.durationSec) /
            Math.max(1, args.progressTotalSec),
        );
        extras.push(
          `drawbox=x=0:y=ih-10:w=${Math.max(2, Math.round(W * frac))}:h=10:color=0x2DD4BF:t=fill`,
        );
      }
      const videoFilter = extras.length ? `${filter},${extras.join(",")}[v]` : `${filter}[v]`;
      const outPath = join(args.cacheDir, args.outName);
      // Audio mix. The generated dub voice track (when present) is the
      // main track and the original is ducked under it by origGain;
      // original mode is just origGain (volume / mute) on the source.
      let dubPath: string | null = null;
      if (args.dubBase64) {
        dubPath = join(args.cacheDir, `dub-${stamp}.mp3`);
        writeFileSync(dubPath, Buffer.from(args.dubBase64, "base64"));
      } else if (args.dubUrl) {
        try {
          const dubRes = await fetch(args.dubUrl, {
            signal: AbortSignal.timeout(20000),
          });
          if (!dubRes.ok) throw new Error(`HTTP ${dubRes.status}`);
          dubPath = join(args.cacheDir, `dub-${stamp}.mp3`);
          writeFileSync(dubPath, Buffer.from(await dubRes.arrayBuffer()));
        } catch (e) {
          return fail(
            `The generated voice track could not be loaded for mixing (${e instanceof Error ? e.message : "fetch failed"}). Tap Retry — the voice itself is saved and will be reused.`,
          );
        }
      }
      const origGain = Math.min(1.5, Math.max(0, args.origGain ?? 1));
      const voiceGain = Math.min(1.5, Math.max(0, args.voiceGain ?? 1));
      const origRef = audioPath ? "[1:a]" : src.hasAudio ? "[0:a]" : null;
      const dubIdx = 1 + (audioPath ? 1 : 0);
      const audioChains: string[] = [];
      if (origRef) {
        audioChains.push(
          `${origRef}aresample=48000${args.normalizeAudio ? ",dynaudnorm=f=150:g=15:p=0.9" : ""},volume=${origGain.toFixed(3)}[orig]`,
        );
      }
      if (dubPath) {
        audioChains.push(
          `[${dubIdx}:a]aresample=48000,volume=${voiceGain.toFixed(3)}[voice]`,
        );
      }
      const trim = `apad,atrim=0:${args.durationSec.toFixed(3)}`;
      if (origRef && dubPath) {
        audioChains.push(
          `[orig][voice]amix=inputs=2:duration=first:dropout_transition=0:normalize=0,alimiter=limit=0.95,${trim}[aout]`,
        );
      } else if (dubPath) {
        audioChains.push(`[voice]alimiter=limit=0.95,${trim}[aout]`);
      } else if (origRef) {
        audioChains.push(`[orig]${trim}[aout]`);
      }
      const silentIdx = dubIdx + (dubPath ? 1 : 0);
      const ffArgs = [
        "-hide_banner", "-loglevel", "error",
        "-ss", String(Math.max(0, liveOffsetSec ?? args.offsetSec)),
        "-t", String(args.durationSec),
        "-i", segmentPath,
        ...(audioPath
          ? [
              "-ss", String(Math.max(0, audioOffsetSec)),
              "-t", String(args.durationSec),
              "-i", audioPath,
            ]
          : []),
        ...(dubPath
          ? [
              "-ss", String(Math.max(0, args.dubOffsetSec ?? 0)),
              "-t", String(args.durationSec),
              "-i", dubPath,
            ]
          : []),
        ...(audioChains.length === 0
          ? [
              "-f", "lavfi",
              "-t", String(args.durationSec),
              "-i", "anullsrc=channel_layout=stereo:sample_rate=48000",
            ]
          : []),
        "-filter_complex",
        audioChains.length
          ? `${videoFilter};${audioChains.join(";")}`
          : videoFilter,
        "-map", "[v]",
        "-map", audioChains.length ? "[aout]" : `${silentIdx}:a`,
        "-c:v", "libx264",
        "-preset", "ultrafast",
        "-tune", "zerolatency",
        "-crf", args.quality === "hd" ? "25" : args.quality === "data" ? "30" : "27",
        "-maxrate", args.quality === "hd" ? "3800k" : args.quality === "data" ? "1100k" : "1900k",
        "-bufsize", args.quality === "hd" ? "9000k" : args.quality === "data" ? "2400k" : "4800k",
        "-r", "30",
        "-c:a", "aac",
        "-b:a", "128k",
        "-movflags", "+faststart",
        "-y", outPath,
      ];
      const res = await run("ffmpeg", ffArgs, { timeoutMs: 600000 });
      if (res.code !== 0 || !existsSync(outPath)) {
        return fail(
          `Render failed: ${res.stderr.trim().split("\n").slice(-3).join(" | ").slice(0, 400) ?? "ffmpeg error"}`,
        );
      }
      const bytes = args.returnBase64 ? readFileSync(outPath) : Buffer.alloc(0);
      let posterBase64: string | null = null;
      if (args.wholeClip) {
        const posterPath = join(args.cacheDir, `poster-${stamp}.jpg`);
        const poster = await run(
          "ffmpeg",
          [
            "-hide_banner", "-loglevel", "error",
            "-ss", "1", "-i", outPath,
            "-frames:v", "1", "-q:v", "4",
            "-y", posterPath,
          ],
          { timeoutMs: 60000 },
        );
        if (poster.code === 0 && existsSync(posterPath)) {
          posterBase64 = readFileSync(posterPath).toString("base64");
        }
      }
      const outProbe = await probe(outPath);
      return {
        ok: true,
        error: null,
        base64: args.returnBase64 ? bytes.toString("base64") : null,
        posterBase64,
        sizeBytes: statSync(outPath).size,
        width: W,
        height: H,
        durationSec: args.durationSec,
        renderMs: Date.now() - started,
        path: outPath,
        hasAudio: outProbe?.hasAudio ?? false,
        audioMeanDb: await audioMeanDb(outPath),
      };
    } catch (e) {
      return fail(e instanceof Error ? e.message : "Render failed.");
    }
  },

  // AI voiceover dub: speak each script line with a real TTS voice,
  // fit it to its original timing window (atempo within sane limits,
  // spilling into the silence gap before the next line when needed),
  // and assemble one voice-only track exactly clip-length. The render
  // mixes this over the ducked original.
  async dubVoice(args) {
    const started = Date.now();
    const fail = (error: string) => ({
      ok: false,
      error,
      base64: null,
      sizeBytes: 0,
      durationSec: 0,
      genMs: Date.now() - started,
      lineCount: 0,
      audioMeanDb: null,
    });
    try {
      mkdirSync(args.cacheDir, { recursive: true });
      const lines = args.lines
        .map((l) => ({
          start: Math.max(0, l.start),
          end: Math.max(l.start + 0.4, l.end),
          text: l.text.replace(/\s+/g, " ").trim().slice(0, 320),
        }))
        .filter((l) => l.text.length > 0)
        .sort((a, b) => a.start - b.start)
        .slice(0, 40);
      if (lines.length === 0)
        return fail("No spoken lines were found in this clip, so no voice could be made.");
      const voiceId =
        args.lang === "hi"
          ? args.gender === "female"
            ? "avocado_v2:MAI_01_hi_in_1021f742"
            : "avocado_v2:MAI_03_hi_in_c8f8aaaf"
          : args.gender === "female"
            ? "avocado_v2:MAI_01"
            : "avocado_v2:MAI_03";
      const speedPct = Math.round(
        Math.min(1.2, Math.max(0.8, args.speed || 1)) * 100,
      );
      const stamp = `${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
      const linePaths: (string | null)[] = lines.map(() => null);
      let firstError: string | null = null;
      // Speak lines in parallel (each line is a few seconds of TTS);
      // 4 at a time keeps a 30s clip's voice inside one action step.
      let next = 0;
      const worker = async () => {
        while (next < lines.length && !firstError) {
          const i = next++;
          const line = lines[i]!;
          const out = join(args.cacheDir, `dubline-${stamp}-${i}.mp3`);
          const text = line.text.startsWith("-") ? ` ${line.text}` : line.text;
          const res = await run(
            "/opt/hatch/bin/tts",
            [
              "speak",
              "--output", out,
              "--voice", voiceId,
              "--language", args.lang,
              "--speed", String(speedPct),
              "--timeout-secs", "25",
              "--text", text,
            ],
            { timeoutMs: 40000 },
          );
          if (res.code !== 0 || !existsSync(out) || statSync(out).size < 512) {
            firstError =
              `The ${args.lang === "hi" ? "Hindi" : "English"} voice could not be generated for line ${i + 1}. ` +
              (res.stderr.trim().split("\n").filter(Boolean).pop()?.slice(0, 160) ??
                "Voice service error.");
            return;
          }
          linePaths[i] = out;
        }
      };
      await Promise.all([worker(), worker(), worker(), worker()]);
      if (firstError) return fail(firstError);
      const durations = await Promise.all(
        linePaths.map((p) => probeDuration(p!)),
      );
      const chains: string[] = [];
      lines.forEach((line, i) => {
        const window = Math.max(0.6, line.end - line.start);
        const nextStart = lines[i + 1]?.start ?? args.durationSec;
        const gap = Math.max(window, nextStart - line.start);
        const target = Math.min(gap, Math.max(window, window * 1.3));
        const tempo = Math.min(
          1.7,
          Math.max(0.85, (durations[i] || window) / target),
        );
        const delayMs = Math.round(line.start * 1000);
        chains.push(
          `[${i}:a]aresample=48000,atempo=${tempo.toFixed(3)},adelay=${delayMs}|${delayMs}[l${i}]`,
        );
      });
      const mixInputs = lines.map((_, i) => `[l${i}]`).join("");
      chains.push(
        `${mixInputs}amix=inputs=${lines.length}:duration=longest:dropout_transition=0:normalize=0,` +
          `dynaudnorm=f=150:g=15:p=0.9,alimiter=limit=0.95,` +
          `apad,atrim=0:${args.durationSec.toFixed(3)}[aout]`,
      );
      const outPath = join(args.cacheDir, `dubtrack-${stamp}.mp3`);
      const ffArgs = [
        "-hide_banner", "-loglevel", "error",
        ...linePaths.flatMap((p) => ["-i", p!]),
        "-filter_complex", chains.join(";"),
        "-map", "[aout]",
        "-c:a", "libmp3lame",
        "-b:a", "96k",
        "-ac", "2",
        "-y", outPath,
      ];
      const res = await run("ffmpeg", ffArgs, { timeoutMs: 120000 });
      if (res.code !== 0 || !existsSync(outPath)) {
        return fail(
          `The voice track could not be assembled: ${res.stderr.trim().split("\n").slice(-2).join(" | ").slice(0, 300)}`,
        );
      }
      const bytes = readFileSync(outPath);
      return {
        ok: true,
        error: null,
        base64: bytes.toString("base64"),
        sizeBytes: bytes.length,
        durationSec: args.durationSec,
        genMs: Date.now() - started,
        lineCount: lines.length,
        audioMeanDb: await audioMeanDb(outPath),
      };
    } catch (e) {
      return fail(
        e instanceof Error ? e.message : "Voice generation failed.",
      );
    }
  },

  async downloadChunk(args) {
    const fail = (error: string) => ({
      ok: false, error, path: null, sizeBytes: 0, durationSec: 0, fromCache: false, base64: null,
    });
    try {
      const res = await downloadChunkToFile(
        args.urls, args.startSec, args.endSec, args.cacheDir, args.fileName,
      );
      if (!res.ok || !res.path) return fail(res.error ?? "Segment download failed.");
      return {
        ok: true, error: null, path: res.path,
        sizeBytes: statSync(res.path).size,
        durationSec: res.durationSec, fromCache: false,
        base64: readFileSync(res.path).toString("base64"),
      };
    } catch (e) {
      return fail(e instanceof Error ? e.message : "Segment download failed.");
    }
  },

  async concatParts(args) {
    const fail = (error: string) => ({
      ok: false, error, base64: null, posterBase64: null,
      sizeBytes: 0, width: 0, height: 0, durationSec: 0,
    });
    try {
      mkdirSync(args.cacheDir, { recursive: true });
      const outPath = join(args.cacheDir, args.outName);
      // Chunked join: the action passes a deterministic outName per clip,
      // so chunks after the first reuse the already-joined file instead
      // of re-downloading every part and re-concatenating the whole clip
      // for each 1.2MB slice (that was the stuck-at-94% join).
      if (
        args.final &&
        (args.offset ?? 0) > 0 &&
        existsSync(outPath) &&
        statSync(outPath).size > (args.offset ?? 0)
      ) {
        const bytes = readFileSync(outPath);
        const slice =
          args.length != null
            ? bytes.subarray(args.offset ?? 0, (args.offset ?? 0) + args.length)
            : bytes;
        return {
          ok: true, error: null,
          base64: slice.toString("base64"),
          posterBase64: null,
          sizeBytes: bytes.length,
          width: 0, height: 0, durationSec: 0,
        };
      }
      const partPaths = [...args.paths];
      args.partsBase64.forEach((b64, i) => {
        const path = join(args.cacheDir, `concat-part-${Date.now()}-${i}.mp4`);
        writeFileSync(path, Buffer.from(b64, "base64"));
        partPaths[i] = path;
      });
      if (args.partUrls && args.partUrls.length > 0) {
        const fetched = await Promise.all(
          args.partUrls.map(async (url, i) => {
            const path = join(
              args.cacheDir,
              `concat-url-${args.outName.replace(/[^a-zA-Z0-9.-]/g, "_")}-${i}.mp4`,
            );
            if (existsSync(path) && statSync(path).size > 1024) return path;
            const r = await fetch(url);
            if (!r.ok) throw new Error(`Part download failed (${r.status}).`);
            writeFileSync(path, Buffer.from(await r.arrayBuffer()));
            return path;
          }),
        );
        partPaths.length = 0;
        partPaths.push(...fetched);
      }
      for (const path of partPaths) {
        if (!existsSync(path))
          return fail("A rendered part is missing from the cache. Tap Retry to render again.");
      }
      if (partPaths.length === 1) {
        const bytes = readFileSync(partPaths[0]!);
        writeFileSync(outPath, bytes);
      } else {
        const listPath = join(args.cacheDir, `concat-${Date.now()}.txt`);
        writeFileSync(
          listPath,
          partPaths.map((path) => `file '${path.replace(/'/g, "'\\''")}'`).join("\n"),
        );
        const res = await run(
          "ffmpeg",
          [
            "-hide_banner", "-loglevel", "error",
            "-f", "concat", "-safe", "0",
            "-i", listPath,
            "-c", "copy",
            ...(args.final ? ["-movflags", "+faststart"] : []),
            "-y", outPath,
          ],
          { timeoutMs: 90000 },
        );
        if (res.code !== 0 || !existsSync(outPath))
          return fail(
            `Joining clip parts failed: ${res.stderr.trim().split("\n").pop()?.slice(0, 200) ?? "ffmpeg error"}`,
          );
      }
      const probed = args.final ? await probe(outPath) : null;
      const bytes = readFileSync(outPath);
      let posterBase64: string | null = null;
      if (args.final) {
      const posterPath = join(args.cacheDir, `poster-${Date.now()}.jpg`);
      const poster = await run(
        "ffmpeg",
        [
          "-hide_banner", "-loglevel", "error",
          "-ss", "1", "-i", outPath,
          "-frames:v", "1", "-q:v", "4",
          "-y", posterPath,
        ],
        { timeoutMs: 60000 },
      );
      if (poster.code === 0 && existsSync(posterPath))
        posterBase64 = readFileSync(posterPath).toString("base64");
      }
      const slice =
        args.length != null
          ? bytes.subarray(args.offset ?? 0, (args.offset ?? 0) + args.length)
          : bytes;
      return {
        ok: true, error: null,
        base64: slice.toString("base64"),
        posterBase64,
        sizeBytes: bytes.length,
        width: probed?.width ?? 0,
        height: probed?.height ?? 0,
        durationSec: probed?.durationSec ?? 0,
      };
    } catch (e) {
      return fail(e instanceof Error ? e.message : "Joining clip parts failed.");
    }
  },

  async makeCover(args) {
    try {
      mkdirSync(args.cacheDir, { recursive: true });
      let segmentPath = args.segmentPath;
      if (args.urls.length > 0) {
        const dl = await downloadChunkToFile(
          args.urls, args.chunkStartSec, args.chunkStartSec + 4,
          args.cacheDir, `cover-chunk-${Date.now()}.mp4`,
        );
        if (!dl.ok || !dl.path)
          return { ok: false, error: dl.error ?? "Segment download failed.", base64: null };
        segmentPath = dl.path;
      } else if (args.sourceBase64) {
        segmentPath = join(args.cacheDir, `cover-src-${Date.now()}.mp4`);
        writeFileSync(segmentPath, Buffer.from(args.sourceBase64, "base64"));
      }
      if (!existsSync(segmentPath))
        return { ok: false, error: "Source segment is missing. Re-render the clip first.", base64: null };
      const stamp = `${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
      const outPath = join(args.cacheDir, `cover-${stamp}.jpg`);
      const hook = args.hook.trim();
      let filter = "scale=1080:1920:force_original_aspect_ratio=increase,crop=1080:1920";
      if (hook) {
        const hookPath = join(args.cacheDir, `cover-hook-${stamp}.txt`);
        writeFileSync(hookPath, wrapText(hook, 18));
        filter += `,drawtext=fontfile=${hasDevanagari(hook) ? FONT_DEVANAGARI : FONT_BOLD}:textfile=${hookPath}:fontsize=84:fontcolor=white:x=(w-text_w)/2:y=h*0.12:line_spacing=10:box=1:boxcolor=black@0.55:boxborderw=28`;
      }
      const res = await run(
        "ffmpeg",
        [
          "-hide_banner", "-loglevel", "error",
          "-ss", String(Math.max(0, args.atSec)),
          "-i", segmentPath,
          "-frames:v", "1",
          "-vf", filter,
          "-q:v", "3",
          "-y", outPath,
        ],
        { timeoutMs: 90000 },
      );
      if (res.code !== 0 || !existsSync(outPath)) {
        return { ok: false, error: "Cover could not be created.", base64: null };
      }
      return { ok: true, error: null, base64: readFileSync(outPath).toString("base64") };
    } catch (e) {
      return {
        ok: false,
        error: e instanceof Error ? e.message : "Cover could not be created.",
        base64: null,
      };
    }
  },

  async probeSource(args) {
    const empty = {
      ok: false,
      error: null as string | null,
      title: null,
      uploader: null,
      durationSec: null,
      isLive: false,
      viewers: null,
      startedAtSec: null,
      thumbnailUrl: null,
      frameBase64: null,
      frameAtSec: null,
      streamUrls: [] as string[],
      previewUrls: [] as string[],
      dataUrls: [] as string[],
      heatmap: [] as { start: number; end: number; value: number }[],
      chapters: [] as { start: number; title: string }[],
      cues: [] as Cue[],
      liveEdgeSq: null as number | null,
      liveSegDur: null as number | null,
    };
    try {
      const ytdlp = await ensureYtDlp(args.cacheDir);
      // Start stream-URL resolves in parallel with metadata: sequential
      // yt-dlp calls pushed the probe past the 30s action budget on a
      // slow network (measured 2026-12-29). Live links discard the
      // VOD preview/data URLs and re-resolve fast as live below.
      const fastUrlsPromise = resolveStreamUrls(
        ytdlp, args.cacheDir, args.url, "fast", false,
      );
      const subsPromise = slimSubs(ytdlp, args.cacheDir, args.url);
      let { info, error: probeError } = await slimInfo(ytdlp, args.cacheDir, args.url);
      if (!info) {
        const retry = await slimInfo(ytdlp, args.cacheDir, args.url, [
          "--extractor-args", "youtube:player_client=tv_embedded",
        ]);
        info = retry.info;
        probeError = retry.error || probeError;
      }
      if (!info) return { ...empty, error: probeError };
      const isLive = info.is_live === true || info.live_status === "is_live";
      const startedAtSec =
        typeof info.release_timestamp === "number"
          ? info.release_timestamp
          : typeof info.timestamp === "number"
            ? info.timestamp
            : null;
      const durationSec =
        typeof info.duration === "number"
          ? info.duration
          : isLive && startedAtSec
            ? Math.max(0, Math.floor(Date.now() / 1000) - startedAtSec)
            : null;
      // Resolve stream URLs + captions in parallel; the action caches them
      // so creating clips does not re-read the link. Fast-quality URLs are
      // reused for Standard/Save-data renders.
      const [cueResult, urls, previewUrls, dataUrls] = await Promise.all([
        withTimeout(
          (async () => {
            const subs = await subsPromise;
            return fetchCues({ ...info, ...subs }, args.captionLang ?? "auto");
          })(),
          9000,
          { cues: [] as Cue[], lang: null },
        ),
        isLive
          ? resolveStreamUrls(ytdlp, args.cacheDir, args.url, "fast", true)
          : fastUrlsPromise,
        Promise.resolve([] as string[]),
        Promise.resolve([] as string[]),
      ]);
      let liveEdgeSq: number | null = null;
      let liveSegDur: number | null = null;
      if (isLive && urls[0]) {
        const manifest = await fetchLiveManifest(urls[0]);
        if (manifest) {
          liveEdgeSq = manifest.edgeSq;
          liveSegDur = manifest.segDur;
        }
      }
      const heatmapRaw = (info.heatmap ?? []) as {
        start_time?: number; end_time?: number; value?: number;
      }[];
      const chaptersRaw = (info.chapters ?? []) as {
        start_time?: number; title?: string;
      }[];
      // Grab a real frame so the GAME/CAM boxes sit on the actual stream.
      // Raced against 6s: the frame must never push the probe past the
      // 30s action budget (the sharp layout frame loads at the picked
      // moment anyway).
      let frameBase64: string | null = null;
      let frameAtSec: number | null = null;
      const grabFrame = async () => {
      try {
        mkdirSync(args.cacheDir, { recursive: true });
        const stamp = `${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
        const framePath = join(args.cacheDir, `frame-${stamp}.jpg`);
        if (isLive && urls[0]) {
          const manifest = await fetchLiveManifest(urls[0]);
          const dl = await downloadLiveChunk(
            urls[0],
            manifest?.edgeSq ?? null,
            manifest?.segDur ?? null,
            0, 10, 0, 10,
            args.cacheDir,
            `frame-live-${stamp}.mp4`,
          );
          if (dl.ok && dl.path) {
            const fr = await run("ffmpeg", [
              "-hide_banner", "-loglevel", "error",
              "-ss", String(dl.offsetSec + 1), "-i", dl.path,
              "-frames:v", "1", "-vf", "scale=854:-2", "-q:v", "4",
              "-y", framePath,
            ], { timeoutMs: 60000 });
            if (fr.code === 0 && existsSync(framePath)) {
              frameBase64 = readFileSync(framePath).toString("base64");
              frameAtSec = durationSec;
            }
          }
        } else if ((dataUrls.length > 0 || urls.length > 0) && durationSec) {
          const at = Math.min(Math.max(5, durationSec * 0.25), Math.max(5, durationSec - 5));
          // Video-only single segment from the 480p track: the audio
          // track is dead weight for a still frame, segment download is
          // throttled, and 854px is sharp enough for box placement.
          const frameUrls = previewUrls.length > 0 ? previewUrls : urls;
          const ranged = await downloadRangedTrack(
            frameUrls[0]!, at, at + 0.1, args.cacheDir, `frame-chunk-${stamp}.mp4`,
          ).catch(() => null);
          const dl = ranged
            ? { ok: true, path: ranged.path, offsetSec: ranged.offsetSec }
            : await downloadChunkToFile(
                frameUrls, at, at + 3, args.cacheDir, `frame-chunk-${stamp}.mp4`,
              );
          if (dl.ok && dl.path) {
            const fr = await run("ffmpeg", [
              "-hide_banner", "-loglevel", "error",
              "-ss", String(dl.offsetSec + 1), "-i", dl.path,
              "-frames:v", "1", "-vf", "scale=854:-2", "-q:v", "4",
              "-y", framePath,
            ], { timeoutMs: 60000 });
            if (fr.code === 0 && existsSync(framePath)) {
              frameBase64 = readFileSync(framePath).toString("base64");
              frameAtSec = Math.round(at + 1);
            }
          }
        }
      } catch {
        frameBase64 = null;
      }
      };
      await Promise.race([
        grabFrame(),
        new Promise((resolve) => setTimeout(resolve, 6000)),
      ]);
      return {
        ok: true,
        error: null,
        title: typeof info.title === "string" ? info.title : null,
        uploader:
          typeof info.uploader === "string"
            ? info.uploader
            : typeof info.channel === "string"
              ? info.channel
              : null,
        durationSec,
        isLive,
        viewers:
          typeof info.concurrent_view_count === "number"
            ? info.concurrent_view_count
            : null,
        startedAtSec,
        thumbnailUrl: typeof info.thumbnail === "string" ? info.thumbnail : null,
        frameBase64,
        frameAtSec,
        streamUrls: urls,
        previewUrls,
        dataUrls,
        heatmap: heatmapRaw
          .filter((h) => h.start_time !== undefined && h.end_time !== undefined)
          .map((h) => ({ start: h.start_time ?? 0, end: h.end_time ?? 0, value: h.value ?? 0 })),
        chapters: chaptersRaw
          .filter((c) => c.start_time !== undefined)
          .map((c) => ({ start: c.start_time ?? 0, title: c.title ?? "" })),
        cues: cueResult.cues,
        liveEdgeSq,
        liveSegDur,
      };
    } catch (e) {
      return { ...empty, error: e instanceof Error ? e.message : "Could not read this link." };
    }
  },

  async previewSegment(args) {
    // Real playable preview of the picked moment: ranged segment download
    // + stream-copy mux (no transcode). Capped at 15s and 360p on
    // purpose: googlevideo throttles this server to ~300KB/s aggregate
    // (measured 2026-12-29), so bytes are the whole game — a 90s 480p
    // preview took 22s+, 30s took 19s, while 15s at 360p is ~1MB and
    // plays in a few seconds, then loops. Prefetched while typing.
    const fail = (error: string) => ({
      ok: false, error, base64: null, durationSec: 0, sizeBytes: 0, debug: "",
    });
    try {
      const dur = Math.min(15, Math.max(2, args.endSec - args.startSec));
      mkdirSync(args.cacheDir, { recursive: true });
      const stamp = `${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
      let debug = "";
      const build = async (urls: string[]) => {
        const dlStarted = Date.now();
        // Video and audio ranged in parallel, but audio never blocks the
        // preview: if the audio track straggles (measured 7s head fetch
        // on one request), the preview ships muted rather than late.
        const videoPromise = downloadRangedTrack(
          urls[0]!, args.startSec, args.startSec + dur, args.cacheDir,
          `preview-chunk-${stamp}.mp4`,
        ).catch(() => null);
        const audioPromise =
          urls.length >= 2
            ? Promise.race([
                downloadRangedTrack(
                  urls[1]!, args.startSec, args.startSec + dur, args.cacheDir,
                  `preview-audio-${stamp}.m4a`,
                ).catch(() => null),
                new Promise<null>((resolve) =>
                  setTimeout(() => resolve(null), 6000),
                ),
              ])
            : Promise.resolve(null);
        const [video, audio] = await Promise.all([videoPromise, audioPromise]);
        const dl = video
          ? {
              ok: true,
              path: video.path,
              offsetSec: video.offsetSec,
              audioPath: audio?.path ?? null,
              audioOffsetSec: audio?.offsetSec ?? 0,
              debug: `v[${video.debug}] a[${audio ? audio.debug : "skipped"}]`,
            }
          : await downloadChunkToFile(
              urls, args.startSec, args.startSec + dur, args.cacheDir,
              `preview-chunk-${stamp}.mp4`,
            );
        debug = `download:${Date.now() - dlStarted}ms ${dl.debug ?? ""}`;
        if (!dl.ok || !dl.path) return null;
        const outPath = join(args.cacheDir, `preview-${stamp}.mp4`);
        // Stream-copy mux first: no transcode, starts at the segment
        // boundary (a few seconds early at most; the client playhead
        // uses the requested start, close enough for a preview).
        const copy = await run("ffmpeg", [
          "-hide_banner", "-loglevel", "error",
          "-i", dl.path,
          ...(dl.audioPath ? ["-i", dl.audioPath] : []),
          "-map", "0:v:0",
          "-map", dl.audioPath ? "1:a:0" : "0:a?",
          "-c", "copy",
          "-t", String(dur + dl.offsetSec + 1),
          "-movflags", "+faststart",
          "-y", outPath,
        ], { timeoutMs: 30000 });
        debug += ` mux:${Date.now() - dlStarted}ms-total`;
        if (copy.code === 0 && existsSync(outPath)) {
          const bytes = readFileSync(outPath);
          if (bytes.length >= 10000) return bytes;
        }
        const ff = await run("ffmpeg", [
          "-hide_banner", "-loglevel", "error",
          "-ss", String(Math.max(0, dl.offsetSec)),
          "-t", String(dur),
          "-i", dl.path,
          ...(dl.audioPath
            ? ["-ss", String(Math.max(0, dl.audioOffsetSec)), "-t", String(dur), "-i", dl.audioPath]
            : []),
          "-map", "0:v:0",
          "-map", dl.audioPath ? "1:a:0" : "0:a?",
          "-vf", "scale='min(360,iw)':-2:flags=bilinear,fps=24",
          "-c:v", "libx264", "-preset", "ultrafast", "-tune", "zerolatency",
          "-crf", "30", "-maxrate", "500k", "-bufsize", "1000k",
          "-pix_fmt", "yuv420p",
          "-c:a", "aac", "-b:a", "64k", "-ac", "2",
          "-movflags", "+faststart",
          "-y", outPath,
        ], { timeoutMs: 60000 });
        debug += ` transcode-fallback:${Date.now() - dlStarted}ms-total`;
        if (ff.code !== 0 || !existsSync(outPath)) return null;
        const bytes = readFileSync(outPath);
        return bytes.length >= 10000 ? bytes : null;
      };
      let urls = args.streamUrls.filter(Boolean);
      let bytes = urls.length > 0 ? await build(urls) : null;
      if (!bytes) {
        // Cached stream URLs expire (403) — resolve fresh ones and retry
        // once instead of showing the user a dead preview.
        const ytdlp = await ensureYtDlp(args.cacheDir);
        urls = await resolveStreamUrls(ytdlp, args.cacheDir, args.url, "preview", false);
        if (urls.length > 0) bytes = await build(urls);
      }
      if (!bytes) return fail("Preview could not be loaded. Tap Retry.");
      return {
        ok: true,
        error: null,
        base64: bytes.toString("base64"),
        durationSec: dur,
        sizeBytes: bytes.length,
        debug,
      };
    } catch (e) {
      return fail(e instanceof Error ? e.message : "Preview could not be loaded. Tap Retry.");
    }
  },

  async filmstrip(args) {
    // Timeline frames for the moment picker. One shared sidx index fetch,
    // then 12 single-segment ranged downloads in parallel. The old version
    // fetched a 1MB head per frame (12MB) and fell back to throttled
    // ffmpeg seeking per frame, so the strip stayed dark for 20s+.
    const collect = async (urls: string[], isLive: boolean) => {
      mkdirSync(args.cacheDir, { recursive: true });
      const count = 6;
      const stamp = `${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
      const index = isLive ? null : await getTrackIndex(urls[0]!, args.cacheDir);
      const jobs: Promise<{ atSec: number; base64: string } | null>[] = [];
      for (let i = 0; i < count; i++) {
        const atSec = Math.round(args.startSec + (args.windowSec * i) / (count - 1));
        jobs.push(
          (async () => {
            const framePath = join(args.cacheDir, `strip-${stamp}-${i}.jpg`);
            const ranged = isLive
              ? null
              : await downloadRangedTrack(
                  urls[0]!, atSec, atSec + 1, args.cacheDir,
                  `strip-seg-${stamp}-${i}.mp4`, index,
                ).catch(() => null);
            if (!isLive && !ranged) return null;
            const ffArgs = isLive
              ? [
                  "-hide_banner", "-loglevel", "error",
                  "-i", urls[0]!,
                  "-frames:v", "1", "-vf", "scale=384:-2", "-q:v", "4",
                  "-y", framePath,
                ]
              : [
                  "-hide_banner", "-loglevel", "error",
                  "-ss", String(ranged!.offsetSec),
                  "-i", ranged!.path,
                  "-frames:v", "1", "-vf", "scale=384:-2", "-q:v", "4",
                  "-y", framePath,
                ];
            const fr = await run("ffmpeg", ffArgs, { timeoutMs: 20000 });
            if (fr.code === 0 && existsSync(framePath)) {
              return { atSec, base64: readFileSync(framePath).toString("base64") };
            }
            return null;
          })(),
        );
      }
      return (await Promise.all(jobs)).filter(
        (f): f is { atSec: number; base64: string } => f !== null,
      );
    };
    try {
      let urls = (args.streamUrls ?? []).filter(Boolean);
      let frames = urls.length > 0 ? await collect(urls, false) : [];
      if (frames.length < 4) {
        // Cached URLs may have expired: resolve fresh and retry once.
        const ytdlp = await ensureYtDlp(args.cacheDir);
        const { info, error: stripError } = await slimInfo(ytdlp, args.cacheDir, args.url);
        if (!info) {
          return frames.length > 0
            ? { ok: true, error: null, frames }
            : { ok: false, error: stripError, frames: [] };
        }
        const isLive = info.is_live === true || info.live_status === "is_live";
        urls = await resolveStreamUrls(ytdlp, args.cacheDir, args.url, "preview", isLive);
        if (urls.length > 0) {
          const retry = await collect(urls, isLive);
          if (retry.length > frames.length) frames = retry;
        }
      }
      if (frames.length === 0)
        return { ok: false, error: "Timeline frames could not be loaded. Tap Retry.", frames: [] };
      return { ok: true, error: null, frames };
    } catch (e) {
      return {
        ok: false,
        error: e instanceof Error ? e.message : "Timeline frames could not be loaded.",
        frames: [],
      };
    }
  },

  async layoutFrame(args) {
    // Sharp real gameplay shot at the exact moment the user picked, for
    // placing the GAME/CAM boxes. Uses the 720p stream (not the 480p
    // preview stream, not a 320px filmstrip thumb, not the thumbnail):
    // the user must see the facecam boundary clearly to adjust boxes.
    const fail = (error: string) => ({
      ok: false, error, base64: null, atSec: Math.round(args.atSec),
      width: 0, height: 0, debug: "",
    });
    try {
      mkdirSync(args.cacheDir, { recursive: true });
      const stamp = `${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
      let debug = "";
      const grab = async (urls: string[]) => {
        const dlStarted = Date.now();
        // Video-only, single segment: downloading the audio track too
        // doubled the wait for a still frame.
        const ranged = await downloadRangedTrack(
          urls[0]!, args.atSec, args.atSec + 0.1, args.cacheDir,
          `layout-chunk-${stamp}.mp4`,
        ).catch(() => null);
        const dl = ranged
          ? { ok: true, path: ranged.path, offsetSec: ranged.offsetSec, debug: ranged.debug }
          : await downloadChunkToFile(
              urls, args.atSec, args.atSec + 2, args.cacheDir,
              `layout-chunk-${stamp}.mp4`,
            );
        debug = `download:${Date.now() - dlStarted}ms ${dl.debug ?? ""}`;
        if (!dl.ok || !dl.path) return null;
        const framePath = join(args.cacheDir, `layout-frame-${stamp}.jpg`);
        const fr = await run("ffmpeg", [
          "-hide_banner", "-loglevel", "error",
          "-ss", String(Math.max(0, dl.offsetSec + 0.4)),
          "-i", dl.path,
          "-frames:v", "1",
          "-vf", "scale='min(1280,iw)':-2:flags=bilinear",
          "-q:v", "3",
          "-y", framePath,
        ], { timeoutMs: 30000 });
        if (fr.code !== 0 || !existsSync(framePath)) return null;
        return readFileSync(framePath);
      };
      let urls = args.streamUrls.filter(Boolean);
      let bytes = urls.length > 0 ? await grab(urls) : null;
      if (!bytes) {
        const ytdlp = await ensureYtDlp(args.cacheDir);
        urls = await resolveStreamUrls(ytdlp, args.cacheDir, args.url, "data", false);
        if (urls.length > 0) bytes = await grab(urls);
      }
      if (!bytes || bytes.length < 5000)
        return fail("A sharp frame could not be pulled at this moment. Tap Retry.");
      return {
        ok: true,
        error: null,
        base64: bytes.toString("base64"),
        atSec: Math.round(args.atSec),
        width: 1280,
        height: 720,
        debug,
      };
    } catch (e) {
      return fail(e instanceof Error ? e.message : "A sharp frame could not be pulled. Tap Retry.");
    }
  },

  async liveCatalog(args) {
    // Real currently-live YouTube streams across categories, fetched in
    // parallel with yt-dlp live search (verified ~7s per query). Twitch and
    // Kick directories are blocked from this server, so those come from the
    // background agent supplement merged in saveTrending.
    const queries: { q: string; category: string; kind: string; language: string | null; must: RegExp }[] = [
      { q: "bgmi live", category: "BGMI", kind: "Games", language: "Hindi", must: /bgmi|battlegrounds/i },
      { q: "free fire live", category: "Free Fire", kind: "Games", language: "Hindi", must: /free ?fire/i },
      { q: "gta 5 live gameplay hindi", category: "GTA", kind: "Games", language: "Hindi", must: /gta|grand theft/i },
      { q: "valorant live", category: "Valorant", kind: "Games", language: "English", must: /valorant|valo/i },
      { q: "minecraft live", category: "Minecraft", kind: "Games", language: "English", must: /minecraft/i },
      { q: "pubg mobile live", category: "PUBG Mobile", kind: "Games", language: "Hindi", must: /pubg/i },
      { q: "hindi podcast live", category: "Podcast", kind: "Podcast", language: "Hindi", must: /podcast|talk show|interview|baithak|adda/i },
      { q: "podcast live stream", category: "Podcast", kind: "Podcast", language: "English", must: /podcast|talk show|interview/i },
      { q: "just chatting live hindi talk", category: "Just Chatting", kind: "Just Chatting", language: "Hindi", must: /chatting|talk|chat with|adda|q&a|ama|open talk/i },
      { q: "irl vlog live india travel", category: "IRL", kind: "IRL", language: "Hindi", must: /irl|vlog|travel|walking|street|tour|trip/i },
      { q: "music live stream radio", category: "Music", kind: "Music", language: "English", must: /music|radio|lofi|songs|jazz|beats/i },
      { q: "lofi hip hop radio live", category: "Music", kind: "Music", language: "English", must: /lofi|radio|beats|hip hop|chill/i },
      { q: "cricket live hindi commentary", category: "Cricket", kind: "Sports", language: "Hindi", must: /cricket|t20|ipl|match/i },
      { q: "hindi news live tv", category: "News", kind: "News", language: "Hindi", must: /news|samachar|khabar|live tv/i },
    ];
    try {
      const ytdlp = await ensureYtDlp(args.cacheDir);
      const results = await Promise.all(
        queries.map(async (item) => {
          const url = `https://www.youtube.com/results?search_query=${encodeURIComponent(item.q)}&sp=EgJAAQ%253D%253D`;
          const res = await run(
            ytdlp[0]!,
            [
              ...ytdlp.slice(1),
              "--flat-playlist", "--no-warnings",
              "--playlist-end", "14",
              "--socket-timeout", "15",
              "-J", url,
            ],
            { timeoutMs: 60000, env: ytdlpEnv(args.cacheDir) },
          );
          if (res.code !== 0) return [];
          try {
            const data = JSON.parse(res.stdout) as {
              entries?: Record<string, unknown>[];
            };
            return (data.entries ?? [])
              .filter(
                (e) =>
                  e.live_status === "is_live" &&
                  typeof e.id === "string" &&
                  item.must.test(
                    `${typeof e.title === "string" ? e.title : ""} ${typeof e.channel === "string" ? e.channel : ""}`,
                  ),
              )
              .slice(0, 8)
              .map((e) => {
                const thumbs = (e.thumbnails ?? []) as { url?: string; width?: number }[];
                const thumb = [...thumbs]
                  .filter((t) => t.url)
                  .sort((a, b) => (b.width ?? 0) - (a.width ?? 0))[0];
                return {
                  platform: "youtube" as const,
                  title: typeof e.title === "string" ? e.title : "Live stream",
                  streamer:
                    typeof e.channel === "string"
                      ? e.channel
                      : typeof e.uploader === "string"
                        ? e.uploader
                        : "YouTube",
                  category: item.category,
                  kind: item.kind,
                  language: item.language,
                  viewers:
                    typeof e.concurrent_view_count === "number"
                      ? e.concurrent_view_count
                      : null,
                  url: `https://www.youtube.com/watch?v=${e.id as string}`,
                  thumbnailUrl: thumb?.url ?? `https://i.ytimg.com/vi/${e.id as string}/hqdefault.jpg`,
                  startedAtSec:
                    typeof e.release_timestamp === "number"
                      ? e.release_timestamp
                      : typeof e.timestamp === "number"
                        ? e.timestamp
                        : null,
                };
              });
          } catch {
            return [];
          }
        }),
      );
      const seen = new Set<string>();
      const streams = results
        .flat()
        .filter((s) => {
          if (seen.has(s.url)) return false;
          seen.add(s.url);
          return true;
        })
        .sort((a, b) => (b.viewers ?? 0) - (a.viewers ?? 0))
        .slice(0, 60);
      if (streams.length === 0)
        return { ok: false, error: "No live streams were returned just now.", streams: [] };
      return { ok: true, error: null, streams };
    } catch (e) {
      return {
        ok: false,
        error: e instanceof Error ? e.message : "Live streams could not be fetched.",
        streams: [],
      };
    }
  },
});
