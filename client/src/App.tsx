import { useEffect, useMemo, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { SafeAreaTopScrim, bytesToBase64, fileToBase64 } from "@hatch/space-sdk/client";
import { actionFields } from "@hatch/space-sdk/fields" with { type: "macro" };
import {
  AlertTriangle,
  ArrowLeft, ArrowRight,
  Captions,
  Check,
  ChevronDown,
  Clock,
  Copy,
  Crop,
  Download,
  ExternalLink,
  Eye,
  Film,
  FolderOpen,
  Gamepad2,
  Hourglass,
  ImageDown,
  Info,
  Layers,
  Link2,
  Loader2,
  Mic,
  Languages,
  Minus,
  Pause,
  Pencil,
  Play,
  Plus,
  RefreshCw,
  RotateCcw,
  MoreHorizontal,
  Scissors,
  Search,
  Share2,
  Smartphone,
  Sparkles,
  SquarePlus,
  Trash2,
  TrendingUp,
  Twitch,
  Undo2,
  Redo2,
  Upload,
  User,
  Volume2,
  VolumeX,
  Wand2,
  X,
  Youtube
} from "lucide-react";
import type { Actions } from "../../server/src/actions";
import { api, type ApiResponse } from "./api";

const FIELDS = actionFields<typeof Actions>();

type Job = ApiResponse<typeof api, "listJobs">["jobs"][number];
type Clip = ApiResponse<typeof api, "listClips">["clips"][number];
type Stream = ApiResponse<typeof api, "listTrending">["streams"][number];
type Template = ApiResponse<typeof api, "listTemplates">["templates"][number];
type Layout = Job["layout"];
type CaptionTemplate = Job["captionTemplate"];
type Status = Job["status"];
type Platform = Job["platform"];
type Tab = "create" | "clips" | "trending";

// ---------- settings types ----------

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
  customY: number;
  font: string;
  wordsPerLine: number;
  customX: number;
  stroke: string;
  strokePct: number;
  entrance: string;
  capitals: string;
  seconds?: number;
}


type AudioMode = Job["audioMode"];
interface AudioSettingsUI {
  gender: "male" | "female";
  speed: number;
  voiceVol: number;
  bgVol: number;
  muteOriginal: boolean;
  originalVol: number;
  mute: boolean;
  censor: boolean;
}
const DEFAULT_AUDIO_UI: AudioSettingsUI = {
  gender: "male",
  speed: 1,
  voiceVol: 100,
  bgVol: 18,
  muteOriginal: false,
  originalVol: 100,
  mute: false,
  censor: false,
};
function parseAudioUI(raw: string | null | undefined): AudioSettingsUI {
  if (!raw) return { ...DEFAULT_AUDIO_UI };
  try {
    return { ...DEFAULT_AUDIO_UI, ...(JSON.parse(raw) as Partial<AudioSettingsUI>) };
  } catch {
    return { ...DEFAULT_AUDIO_UI };
  }
}
function savedAudioChoice(): { mode: AudioMode; settings: AudioSettingsUI } {
  try {
    const raw = localStorage.getItem("clipkaro-audio");
    if (raw) {
      const d = JSON.parse(raw) as { mode?: AudioMode; settings?: AudioSettingsUI };
      return {
        mode: d.mode === "hindi" || d.mode === "english" ? d.mode : "original",
        settings: { ...DEFAULT_AUDIO_UI, ...(d.settings ?? {}) },
      };
    }
  } catch {
    // first visit
  }
  return { mode: "original", settings: { ...DEFAULT_AUDIO_UI } };
}
function rememberAudioChoice(mode: AudioMode, settings: AudioSettingsUI) {
  try {
    localStorage.setItem("clipkaro-audio", JSON.stringify({ mode, settings }));
  } catch {
    // storage unavailable
  }
}
interface DubLine {
  start: number;
  end: number;
  text: string;
}
function parseDubLines(raw: string | null | undefined): DubLine[] {
  if (!raw) return [];
  try {
    const d = JSON.parse(raw) as DubLine[];
    return Array.isArray(d) ? d.filter((l) => l && l.text?.trim()) : [];
  } catch {
    return [];
  }
}

const DEFAULT_LAYOUT_SETTINGS: LayoutSettings = {
  split: 0.5,
  swap: false,
  main: { x: 0.5, y: 0.5, zoom: 1 },
  face: { x: 0.85, y: 0.2, zoom: 1 },
  gameBox: { x: 0.02, y: 0.02, w: 0.72, h: 0.96 },
  camBox: { x: 0.775, y: 0.06, w: 0.21, h: 0.3 },
  pipCorner: "tr",
  pipSize: 0.34,
  pipX: 0.97,
  pipY: 0.03,
  hookPos: "top",
  captionPos: "bottom",
  camShape: "box",
  borderPx: 0,
  borderColor: "#2dd4bf",
  textBar: "",
};

function parseLayoutSettings(raw: string | null | undefined): LayoutSettings {
  if (!raw) return DEFAULT_LAYOUT_SETTINGS;
  try {
    const data = JSON.parse(raw) as Partial<LayoutSettings>;
    return {
      ...DEFAULT_LAYOUT_SETTINGS,
      ...data,
      main: { ...DEFAULT_LAYOUT_SETTINGS.main, ...(data.main ?? {}) },
      face: { ...DEFAULT_LAYOUT_SETTINGS.face, ...(data.face ?? {}) },
      gameBox: { ...DEFAULT_LAYOUT_SETTINGS.gameBox, ...(data.gameBox ?? {}) },
      camBox: { ...DEFAULT_LAYOUT_SETTINGS.camBox, ...(data.camBox ?? {}) },
    };
  } catch {
    return DEFAULT_LAYOUT_SETTINGS;
  }
}

const CAPTION_TEMPLATES: {
  value: CaptionTemplate;
  label: string;
  desc: string;
  defaults: Partial<CaptionSettings>;
  sampleClass: string;
  sampleHighlight: string;
}[] = [
  { value: "violet-pop", label: "Blue Pop", desc: "White words, blue punch word", defaults: { fontSize: 68, color: "#FFFFFF", highlight: "#2f7cff", bg: false, position: "bottom", customY: 0.78, font: "bold", wordsPerLine: 4 }, sampleClass: "font-extrabold uppercase text-white [text-shadow:2px_2px_0_#000]", sampleHighlight: "text-[#2f7cff]" },
  { value: "beast-pop", label: "Beast Pop", desc: "Huge center words, red punch", defaults: { fontSize: 76, color: "#FFFFFF", highlight: "#FF3B30", bg: false, position: "middle", customY: 0.5, font: "bold", wordsPerLine: 3 }, sampleClass: "font-extrabold uppercase text-white [text-shadow:3px_3px_0_#000]", sampleHighlight: "text-[#FF3B30]" },
  { value: "karaoke", label: "Karaoke", desc: "Word-by-word highlight as you speak", defaults: { fontSize: 64, color: "#FFFFFF", highlight: "#2dd4bf", bg: false, position: "bottom", customY: 0.78, font: "bold", wordsPerLine: 5 }, sampleClass: "font-extrabold text-white [text-shadow:2px_2px_0_#000]", sampleHighlight: "text-[#2dd4bf]" },
  { value: "box-pop", label: "Box Pop", desc: "Dark words on a white box", defaults: { fontSize: 58, color: "#071426", highlight: "#2f7cff", bg: true, position: "bottom", customY: 0.78, font: "bold", wordsPerLine: 4 }, sampleClass: "font-extrabold uppercase text-[#071426]", sampleHighlight: "text-[#2f7cff]" },
  { value: "neon-pop", label: "Neon Pop", desc: "Cyan glow gaming words", defaults: { fontSize: 64, color: "#2dd4bf", highlight: "#FFFFFF", bg: false, position: "bottom", customY: 0.78, font: "bold", wordsPerLine: 4 }, sampleClass: "font-extrabold uppercase text-[#2dd4bf] [text-shadow:0_0_10px_#2dd4bf]", sampleHighlight: "text-white" },
  { value: "comic-pop", label: "Comic Pop", desc: "Yellow comic-book words", defaults: { fontSize: 62, color: "#FFE600", highlight: "#60a5fa", bg: false, position: "bottom", customY: 0.78, font: "marker", wordsPerLine: 4 }, sampleClass: "font-extrabold uppercase text-[#FFE600] [text-shadow:2px_2px_0_#000]", sampleHighlight: "text-[#60a5fa]" },
  { value: "pixel-pop", label: "Pixel Pop", desc: "Retro mono on a dark box", defaults: { fontSize: 52, color: "#2dd4bf", highlight: "#FFFFFF", bg: true, position: "bottom", customY: 0.8, font: "mono", wordsPerLine: 5 }, sampleClass: "font-mono font-bold uppercase text-[#2dd4bf]", sampleHighlight: "text-white" },
  { value: "glitch", label: "Glitch", desc: "Teal/blue offset glitch layers", defaults: { fontSize: 64, color: "#FFFFFF", highlight: "#2dd4bf", bg: false, position: "middle", customY: 0.55, font: "mono", wordsPerLine: 4 }, sampleClass: "font-mono font-extrabold uppercase text-white [text-shadow:2px_0_#2dd4bf,-2px_0_#60a5fa]", sampleHighlight: "text-[#2dd4bf]" },
  { value: "fire-pop", label: "Fire Pop", desc: "Amber words, fiery punch word", defaults: { fontSize: 68, color: "#FFD54F", highlight: "#FF5C39", bg: false, position: "bottom", customY: 0.78, font: "bold", wordsPerLine: 4 }, sampleClass: "font-extrabold uppercase text-[#FFD54F] [text-shadow:2px_2px_0_#000]", sampleHighlight: "text-[#FF5C39]" },
  { value: "ice-pop", label: "Ice Pop", desc: "Frosty pale-blue words", defaults: { fontSize: 64, color: "#DFF6FF", highlight: "#2dd4bf", bg: false, position: "bottom", customY: 0.78, font: "clean", wordsPerLine: 4 }, sampleClass: "font-bold uppercase text-[#DFF6FF] [text-shadow:0_0_8px_#2dd4bf]", sampleHighlight: "text-[#2dd4bf]" },
  { value: "typewriter", label: "Typewriter", desc: "Mono words typed in sequence", defaults: { fontSize: 50, color: "#FFFFFF", highlight: "#2dd4bf", bg: true, position: "bottom", customY: 0.82, font: "mono", wordsPerLine: 6 }, sampleClass: "font-mono font-semibold text-white", sampleHighlight: "text-[#2dd4bf]" },
  { value: "bubble", label: "Bubble", desc: "Words on a blue bubble", defaults: { fontSize: 60, color: "#FFFFFF", highlight: "#60a5fa", bg: true, position: "bottom", customY: 0.78, font: "rounded", wordsPerLine: 4 }, sampleClass: "font-extrabold uppercase text-white", sampleHighlight: "text-[#60a5fa]" },
  { value: "outline", label: "Outline", desc: "Thick black outline, blue punch", defaults: { fontSize: 70, color: "#FFFFFF", highlight: "#2f7cff", bg: false, position: "bottom", customY: 0.78, font: "bold", wordsPerLine: 4 }, sampleClass: "font-extrabold uppercase text-white [text-shadow:3px_3px_0_#000,-1px_-1px_0_#000]", sampleHighlight: "text-[#2f7cff]" },
  { value: "shadow-3d", label: "Shadow 3D", desc: "Deep drop shadow, gold punch", defaults: { fontSize: 68, color: "#FFFFFF", highlight: "#FFD54F", bg: false, position: "bottom", customY: 0.78, font: "bold", wordsPerLine: 4 }, sampleClass: "font-extrabold uppercase text-white [text-shadow:4px_4px_0_rgba(0,0,0,0.8)]", sampleHighlight: "text-[#FFD54F]" },
  { value: "clean-pop", label: "Clean Pop", desc: "Clean sentence case, teal punch", defaults: { fontSize: 54, color: "#FFFFFF", highlight: "#2dd4bf", bg: false, position: "bottom", customY: 0.82, font: "clean", wordsPerLine: 6 }, sampleClass: "font-semibold text-white [text-shadow:1px_1px_0_#000]", sampleHighlight: "text-[#2dd4bf]" },
  { value: "meme-pop", label: "Meme Pop", desc: "Top meme caption, all caps", defaults: { fontSize: 72, color: "#FFFFFF", highlight: "#FFFFFF", bg: false, position: "top", customY: 0.12, font: "bold", wordsPerLine: 5 }, sampleClass: "font-extrabold uppercase text-white [text-shadow:3px_3px_0_#000]", sampleHighlight: "text-white" },
  { value: "bold-yellow", label: "Bold Yellow", desc: "Hormozi-style, big and punchy", defaults: { fontSize: 68, color: "#FFFFFF", highlight: "#FFE600", bg: false, position: "bottom", customY: 0.78, font: "bold", wordsPerLine: 4 }, sampleClass: "font-extrabold uppercase text-white [text-shadow:2px_2px_0_#000]", sampleHighlight: "text-[#FFE600]" },
  { value: "minimal-white", label: "Minimal White", desc: "Clean, small, documentary feel", defaults: { fontSize: 46, color: "#FFFFFF", highlight: "#FFFFFF", bg: false, position: "bottom", customY: 0.82, font: "clean", wordsPerLine: 7 }, sampleClass: "font-medium text-white [text-shadow:1px_1px_0_#000]", sampleHighlight: "text-white" },
  { value: "neon-gaming", label: "Neon Gaming", desc: "Teal and blue, made for gaming clips", defaults: { fontSize: 66, color: "#2dd4bf", highlight: "#60a5fa", bg: true, position: "bottom", customY: 0.78, font: "bold", wordsPerLine: 4 }, sampleClass: "font-extrabold uppercase text-[#2dd4bf]", sampleHighlight: "text-[#60a5fa]" },
  { value: "hindi", label: "Hindi Captions", desc: "Devanagari captions for Hindi speech", defaults: { fontSize: 60, color: "#FFFFFF", highlight: "#FFD54F", bg: true, position: "bottom", customY: 0.78, font: "bold", wordsPerLine: 5 }, sampleClass: "font-bold text-white", sampleHighlight: "text-[#FFD54F]" },
  { value: "boxed", label: "Boxed Subtitle", desc: "Classic subtitle box, always readable", defaults: { fontSize: 50, color: "#FFFFFF", highlight: "#FFE600", bg: true, position: "bottom", customY: 0.82, font: "clean", wordsPerLine: 6 }, sampleClass: "font-semibold text-white", sampleHighlight: "text-[#FFE600]" },
];

const CAPTION_BASE: CaptionSettings = {
  fontSize: 64,
  color: "#FFFFFF",
  highlight: "#2f7cff",
  bg: false,
  position: "bottom",
  customY: 0.78,
  customX: 0.5,
  font: "bold",
  wordsPerLine: 4,
  stroke: "#000000",
  strokePct: 22,
  entrance: "pop",
  capitals: "auto",
};

const UPPER_TEMPLATES = [
  "bold-yellow", "neon-gaming", "violet-pop", "beast-pop", "box-pop",
  "neon-pop", "comic-pop", "fire-pop", "ice-pop", "outline",
  "shadow-3d", "meme-pop", "glitch", "bubble",
];

function captionDefaults(template: CaptionTemplate): CaptionSettings {
  return {
    ...CAPTION_BASE,
    ...(CAPTION_TEMPLATES.find((t) => t.value === template)?.defaults ?? {}),
    // Resolve capitals to a real choice so ALL CAPS / As spoken always
    // shows which one is active and the render matches the preview.
    capitals: UPPER_TEMPLATES.includes(template) ? "all" : "spoken",
  };
}

function resolveCapitals(
  template: CaptionTemplate,
  settings: CaptionSettings,
): string {
  return settings.capitals === "all" || settings.capitals === "spoken"
    ? settings.capitals
    : UPPER_TEMPLATES.includes(template)
      ? "all"
      : "spoken";
}

function parseCaptionSettings(
  raw: string | null | undefined,
  template: CaptionTemplate,
): CaptionSettings {
  const base = captionDefaults(template);
  if (!raw) return base;
  try {
    return { ...base, ...(JSON.parse(raw) as Partial<CaptionSettings>) };
  } catch {
    return base;
  }
}

const LAYOUTS: { value: Layout; label: string; desc: string; group: string }[] = [
  { value: "split", label: "Split", desc: "Game on top, you below", group: "Styles" },
  { value: "circle_cam", label: "Circle cam", desc: "Full game, round facecam", group: "Styles" },
  { value: "game_only", label: "Game only", desc: "Gameplay fills the clip", group: "Styles" },
  { value: "whole", label: "Whole", desc: "Whole frame, nothing cropped", group: "Styles" },
  { value: "big_cam", label: "Big cam", desc: "Big facecam, game below", group: "Styles" },
  { value: "cam_box", label: "Cam box", desc: "Full game, boxed facecam", group: "Styles" },
  { value: "cam_game", label: "Cam + game", desc: "Cam band over the full frame", group: "Styles" },
  { value: "cam_top", label: "Cam on top", desc: "Facecam top, gameplay bottom", group: "Styles" },
  { value: "free_cam", label: "Free cam", desc: "Place the facecam anywhere", group: "Styles" },
  { value: "side_cam", label: "Side cam", desc: "Game left, cam strip right", group: "Styles" },
  { value: "triple", label: "Triple", desc: "Cam, game and zoom stacked", group: "Styles" },
  { value: "two_cams", label: "Two cams", desc: "Game top, two cams below", group: "Styles" },
  { value: "full_cam", label: "Full cam", desc: "Facecam fills, game inset", group: "Styles" },
  { value: "blur_cam", label: "Blur + cam", desc: "Blur fill, cam and frame", group: "Styles" },
  { value: "polaroid", label: "Polaroid", desc: "Photo-card frame with cam", group: "Styles" },
  { value: "square", label: "Square", desc: "Square game, cam below", group: "Styles" },
  { value: "gaming_pro", label: "Gaming Pro", desc: "Gameplay top, facecam bottom", group: "More" },
  { value: "gaming", label: "Gaming Classic", desc: "Facecam top, gameplay bottom", group: "More" },
  { value: "gaming_pip", label: "Gaming PiP", desc: "Full gameplay, facecam overlay", group: "More" },
  { value: "face", label: "Face Crop", desc: "Speaker centered, full screen", group: "More" },
  { value: "podcast_split", label: "Podcast Split", desc: "Two speakers, top and bottom", group: "More" },
  { value: "podcast_solo", label: "Podcast Solo", desc: "Speaker top, big captions below", group: "More" },
  { value: "blur", label: "Blur Background", desc: "Full frame over a blurred fill", group: "More" },
  { value: "hook_banner", label: "Hook Banner", desc: "Bold hook band on top", group: "More" },
  { value: "caption_focus", label: "Caption Focus", desc: "Video top, caption zone below", group: "More" },
  { value: "full_zoom", label: "Full Zoom", desc: "Punched-in crop for action", group: "More" },
  { value: "reaction_split", label: "Reaction Split", desc: "Original top, reaction bottom", group: "More" },
  { value: "minimal_fit", label: "Minimal Fit", desc: "Whole frame with branded bars", group: "More" },
];

function layoutLabel(layout: Layout): string {
  return LAYOUTS.find((l) => l.value === layout)?.label ?? layout;
}
function captionTemplateLabel(template: CaptionTemplate): string {
  return CAPTION_TEMPLATES.find((t) => t.value === template)?.label ?? template;
}

// ---------- helpers ----------

function fmtTime(sec: number | null | undefined): string {
  if (sec === null || sec === undefined) return "-";
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = Math.floor(sec % 60);
  const ss = String(s).padStart(2, "0");
  return h > 0 ? `${h}:${String(m).padStart(2, "0")}:${ss}` : `${m}:${ss}`;
}

// Real time entry: digits are read right-to-left as SS, MM:SS, H:MM:SS.
// Typing 1100 means 11:00, 530 means 5:30, 10000 means 1:00:00. Raw
// seconds are never accepted, so there is nothing to guess.
function formatTimeDigits(raw: string): string {
  const digits = raw.replace(/\D/g, "").slice(0, 6).replace(/^0+(?=\d)/, "");
  if (!digits) return "";
  const sec = digits.slice(-2).padStart(2, "0");
  const rest = digits.slice(0, -2);
  if (!rest) return `0:${sec}`;
  const min = rest.slice(-2);
  const hrs = rest.slice(0, -2);
  if (!hrs) return `${Number(min)}:${sec}`;
  return `${Number(hrs)}:${min.padStart(2, "0")}:${sec}`;
}

function parseTimeInput(raw: string): number | null {
  const t = formatTimeDigits(raw);
  if (!t) return null;
  const parts = t.split(":").map(Number);
  if (parts.some((n) => Number.isNaN(n))) return null;
  if (parts.length === 2) {
    const [m = 0, sec = 0] = parts;
    if (sec >= 60) return null;
    return m * 60 + sec;
  }
  const [h = 0, m = 0, sec = 0] = parts;
  if (m >= 60 || sec >= 60) return null;
  return h * 3600 + m * 60 + sec;
}

function timeInputError(raw: string): string | null {
  if (!raw.trim()) return null;
  return parseTimeInput(raw) === null
    ? "Use real time: minutes and seconds must be under 60. For example, type 1100 for 11:00."
    : null;
}

function fmtViewers(n: number | null): string {
  if (n === null) return "";
  if (n >= 100000) return `${(n / 100000).toFixed(1).replace(/\.0$/, "")}L watching`;
  if (n >= 1000) return `${(n / 1000).toFixed(1).replace(/\.0$/, "")}K watching`;
  return `${n} watching`;
}

function timeAgo(iso: string): string {
  const mins = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 60000));
  if (mins < 1) return "just now";
  if (mins < 60) return `${mins} min ago`;
  const hrs = Math.round(mins / 60);
  return hrs < 24 ? `${hrs} hr ago` : `${Math.round(hrs / 24)} days ago`;
}

function elapsedText(job: Job): string | null {
  if (!job.startedAt) return null;
  const end = job.finishedAt ? new Date(job.finishedAt).getTime() : Date.now();
  const sec = Math.max(0, Math.round((end - new Date(job.startedAt).getTime()) / 1000));
  if (sec < 60) return `${sec}s`;
  return `${Math.floor(sec / 60)}m ${sec % 60}s`;
}

// ---------- save to phone (download / share sheet) ----------
// A plain <a download> does nothing inside the app WebView, so fetch the
// real bytes and hand them to the phone share sheet ("Save to Files" /
// gallery), falling back to an object-URL download, then opening the video.
function clipFileName(clip: Clip): string {
  const d = new Date(clip.createdAt);
  const pad = (n: number) => String(n).padStart(2, "0");
  const range =
    clip.startSec !== null && clip.endSec !== null
      ? `_${fmtTime(clip.startSec).replace(/:/g, "-")}-${fmtTime(clip.endSec).replace(/:/g, "-")}`
      : "";
  return `clip_${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}_${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}${range}.mp4`;
}

async function fetchFile(
  url: string,
  name: string,
  type: string,
  onProgress?: (pct: number) => void,
): Promise<File> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Download failed (${res.status}).`);
  const total = Number(res.headers.get("content-length") ?? 0);
  if (res.body && total > 0 && onProgress) {
    const reader = res.body.getReader();
    const chunks: Uint8Array[] = [];
    let got = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        chunks.push(value);
        got += value.length;
        onProgress(Math.min(100, Math.round((got / total) * 100)));
      }
    }
    return new File(chunks as BlobPart[], name, { type });
  }
  const blob = await res.blob();
  return new File([blob], name, { type: blob.type || type });
}

type SaveResult = "shared" | "downloaded" | "opened" | "cancelled" | "needs-tap";

type ShareNavigator = Navigator & {
  canShare?: (data: { files: File[] }) => boolean;
  share?: (data: { files: File[]; title?: string }) => Promise<void>;
};

function canShareFiles(files: File[]): boolean {
  const nav = navigator as ShareNavigator;
  try {
    return !!nav.share && !!nav.canShare?.({ files });
  } catch {
    return false;
  }
}

// Android Chrome/Brave only opens the share sheet from a fresh tap.
// Fetching a multi-MB MP4 first expires that gesture, so share() throws
// NotAllowedError and the old code silently fell back to a dead download
// link — the user tapped Save and nothing happened. "needs-tap" tells
// the UI to keep the fetched file and let the next tap share instantly.
async function shareFileNow(file: File): Promise<SaveResult> {
  const nav = navigator as ShareNavigator;
  if (!canShareFiles([file])) return "needs-tap";
  try {
    await nav.share!({ files: [file], title: file.name });
    return "shared";
  } catch (e) {
    if (e instanceof Error && e.name === "AbortError") return "cancelled";
    return "needs-tap";
  }
}

function downloadFileNow(file: File): SaveResult {
  const objectUrl = URL.createObjectURL(file);
  const a = document.createElement("a");
  a.href = objectUrl;
  a.download = file.name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(objectUrl), 60000);
  return "downloaded";
}

async function saveFileToPhone(file: File, fallbackUrl: string): Promise<SaveResult> {
  const shared = await shareFileNow(file);
  if (shared !== "needs-tap") return shared;
  try {
    return downloadFileNow(file);
  } catch {
    if (fallbackUrl) {
      const a = document.createElement("a");
      a.href = fallbackUrl;
      a.download = file.name;
      document.body.appendChild(a);
      a.click();
      a.remove();
    }
    return "opened";
  }
}

async function prepareClipFile(
  clip: Clip,
  onProgress?: (pct: number) => void,
): Promise<File> {
  if (!clip.videoUrl) throw new Error("This clip is not ready yet.");
  return fetchFile(clip.videoUrl, clipFileName(clip), "video/mp4", onProgress);
}

// Shared Save-to-phone behaviour for the clip card and the player:
// first tap prepares the MP4 and tries the share sheet; if Android
// blocked it (expired gesture), the button becomes "Tap to save MP4"
// and the second tap shares the already-fetched file instantly.
function useSaveClip(clip: Clip, showNotice: (msg: string) => void) {
  const [saving, setSaving] = useState<number | null>(null);
  const [readyFile, setReadyFile] = useState<File | null>(null);
  const save = async () => {
    if (readyFile) {
      const result = await shareFileNow(readyFile);
      if (result === "shared") {
        setReadyFile(null);
        showNotice("Choose Save to Files or your gallery to keep the clip.");
      } else if (result === "cancelled") {
        showNotice("Save cancelled. The clip is still ready to save.");
      } else {
        // Share sheet unavailable: real browser download of the bytes.
        downloadFileNow(readyFile);
        setReadyFile(null);
        showNotice("Clip download started. Check your Downloads folder.");
      }
      return;
    }
    setSaving(0);
    try {
      const file = await prepareClipFile(clip, setSaving);
      const result = await shareFileNow(file);
      if (result === "shared") {
        showNotice("Choose Save to Files or your gallery to keep the clip.");
      } else if (result === "cancelled") {
        setReadyFile(file);
        showNotice("Save cancelled. Tap again when you are ready.");
      } else if (canShareFiles([file])) {
        setReadyFile(file);
        showNotice("Clip is ready. Tap Save MP4 to open the save sheet.");
      } else {
        downloadFileNow(file);
        showNotice("Clip download started. Check your Downloads folder.");
      }
    } catch {
      showNotice("The clip could not be downloaded. Check your connection and try again.");
    } finally {
      setSaving(null);
    }
  };
  return { saving, readyFile, save };
}

// Link parsing — keep in sync with parseSourceUrl in server/src/actions.ts.
type ParsedLink =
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

function parseLink(rawInput: string): ParsedLink {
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

// ---------- small components ----------

const STATUS_META: Record<
  Status,
  { label: string; className: string; icon: "wait" | "spin" | "check" | "alert" }
> = {
  queued: { label: "Queued", className: "bg-[var(--surface-2)] text-[var(--dim)]", icon: "wait" },
  processing: { label: "Making clips", className: "bg-[var(--accent)]/15 text-[var(--accent)]", icon: "spin" },
  ready: { label: "Ready", className: "bg-[var(--accent)] text-[var(--on-accent)]", icon: "check" },
  needs_attention: { label: "Needs attention", className: "bg-[var(--alert)]/15 text-[var(--alert)]", icon: "alert" },
  failed: { label: "Failed", className: "bg-[var(--alert)]/15 text-[var(--alert)]", icon: "alert" },
};

function StatusPill({ status }: { status: Status }) {
  const meta = STATUS_META[status];
  return (
    <span className={`inline-flex shrink-0 items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-semibold ${meta.className}`}>
      {meta.icon === "wait" && <Hourglass className="h-3.5 w-3.5" aria-hidden />}
      {meta.icon === "spin" && <span className="pulse-dot h-2 w-2 rounded-full bg-[var(--accent)]" aria-hidden />}
      {meta.icon === "check" && <Check className="h-3.5 w-3.5" aria-hidden />}
      {meta.icon === "alert" && <AlertTriangle className="h-3.5 w-3.5" aria-hidden />}
      {meta.label}
    </span>
  );
}

function PlatformBadge({ platform }: { platform: Platform }) {
  if (platform === "youtube")
    return (
      <span className="inline-flex items-center gap-1 rounded-md bg-[#ff0033] px-2 py-0.5 text-xs font-bold text-white">
        <Youtube className="h-3.5 w-3.5" aria-hidden /> YouTube
      </span>
    );
  if (platform === "twitch")
    return (
      <span className="inline-flex items-center gap-1 rounded-md bg-[#9146ff] px-2 py-0.5 text-xs font-bold text-white">
        <Twitch className="h-3.5 w-3.5" aria-hidden /> Twitch
      </span>
    );
  if (platform === "kick")
    return (
      <span className="inline-flex items-center gap-1 rounded-md bg-[#53fc18] px-2 py-0.5 text-xs font-bold text-black">
        Kick
      </span>
    );
  return (
    <span className="inline-flex items-center gap-1 rounded-md bg-[var(--surface-2)] px-2 py-0.5 text-xs font-bold text-[var(--text)]">
      <Smartphone className="h-3.5 w-3.5" aria-hidden /> Phone upload
    </span>
  );
}

async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    try {
      const ta = document.createElement("textarea");
      ta.value = text;
      ta.style.position = "fixed";
      ta.style.opacity = "0";
      document.body.appendChild(ta);
      ta.select();
      document.execCommand("copy");
      document.body.removeChild(ta);
      return true;
    } catch {
      return false;
    }
  }
}

function CopyButton({ text, label = "Copy" }: { text: string; label?: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      aria-label={label}
      className="inline-flex items-center gap-1.5 rounded-full bg-[var(--surface-2)] px-3 py-1.5 text-xs font-semibold text-[var(--text)] active:scale-95"
      onClick={async () => {
        if (await copyText(text)) {
          setCopied(true);
          setTimeout(() => setCopied(false), 1800);
        }
      }}
    >
      {copied ? <Check className="h-3.5 w-3.5 text-[var(--accent)]" aria-hidden /> : <Copy className="h-3.5 w-3.5" aria-hidden />}
      {copied ? "Copied" : label}
    </button>
  );
}

function MonoLabel({ children }: { children: React.ReactNode }) {
  return (
    <p className="font-mono text-[11px] font-medium uppercase tracking-[0.22em] text-[var(--dim)]">
      {children}
    </p>
  );
}

function Segmented<T extends string>({
  options,
  value,
  onChange,
  ariaLabel,
}: {
  options: { value: T; label: string; icon?: React.ReactNode }[];
  value: T;
  onChange: (v: T) => void;
  ariaLabel: string;
}) {
  return (
    <div role="group" aria-label={ariaLabel} className="grid grid-flow-col auto-cols-fr gap-1 rounded-2xl bg-[var(--bg)] p-1">
      {options.map((opt) => (
        <button
          key={opt.value}
          type="button"
          aria-pressed={value === opt.value}
          onClick={() => onChange(opt.value)}
          className={`flex min-w-0 items-center justify-center gap-1 whitespace-nowrap rounded-xl px-0.5 py-2.5 text-[13px] font-semibold transition active:scale-[0.98] ${
            value === opt.value ? "bg-[var(--accent)] text-[var(--on-accent)]" : "text-[var(--dim)]"
          }`}
        >
          {opt.icon}
          {opt.label}
        </button>
      ))}
    </div>
  );
}

function Toggle({
  label,
  desc,
  value,
  onChange,
  icon,
}: {
  label: string;
  desc?: string;
  value: boolean;
  onChange: (v: boolean) => void;
  icon?: React.ReactNode;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={value}
      aria-label={label}
      onClick={() => onChange(!value)}
      className="flex w-full items-center gap-3 rounded-2xl bg-[var(--bg)] px-4 py-3 text-left active:scale-[0.99]"
    >
      {icon}
      <span className="flex-1">
        <span className="block text-sm font-bold">{label}</span>
        {desc && <span className="block text-xs text-[var(--dim)]">{desc}</span>}
      </span>
      <span className={`relative h-7 w-12 shrink-0 rounded-full transition ${value ? "bg-[var(--accent)]" : "bg-[var(--surface-2)]"}`} aria-hidden>
        <span className={`absolute top-1 h-5 w-5 rounded-full bg-white transition-all ${value ? "left-6" : "left-1"}`} />
      </span>
    </button>
  );
}

function SliderRow({
  label,
  value,
  min,
  max,
  step,
  format,
  onChange,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  format: (v: number) => string;
  onChange: (v: number) => void;
}) {
  return (
    <label className="block">
      <span className="mb-1 flex items-center justify-between text-sm font-semibold">
        {label}
        <span className="rounded-full bg-[var(--surface-2)] px-2 py-0.5 text-xs font-bold text-[var(--accent)]">
          {format(value)}
        </span>
      </span>
      <input
        type="range"
        aria-label={label}
        min={min}
        max={max}
        step={step}
        value={value}
        onChange={(e) => onChange(Number(e.target.value))}
        className="w-full accent-[#2f7cff]"
      />
    </label>
  );
}

// ---------- Audio: original / Hindi voice / English voice ----------

const voiceSampleCache = new Map<string, string>();
let sampleAudioEl: HTMLAudioElement | null = null;

function VoiceSampleButton({
  lang,
  gender,
  showNotice,
}: {
  lang: "hindi" | "english";
  gender: "male" | "female";
  showNotice: (msg: string) => void;
}) {
  const [busy, setBusy] = useState(false);
  const play = async () => {
    const key = `${lang}-${gender}`;
    setBusy(true);
    try {
      let url = voiceSampleCache.get(key);
      if (!url) {
        const res = await api.voiceSample({ lang, gender });
        if (!res.ok || !res.url) {
          showNotice(res.note);
          return;
        }
        url = res.url;
        voiceSampleCache.set(key, url);
      }
      sampleAudioEl?.pause();
      sampleAudioEl = new Audio(url);
      await sampleAudioEl.play();
    } catch {
      showNotice("Voice sample could not play. Tap again.");
    } finally {
      setBusy(false);
    }
  };
  return (
    <button
      type="button"
      aria-label={`Play ${gender} ${lang} voice sample`}
      disabled={busy}
      onClick={() => void play()}
      className="flex items-center gap-1.5 rounded-full bg-[var(--surface-2)] px-3 py-2 text-xs font-extrabold active:scale-95 disabled:opacity-60"
    >
      {busy ? (
        <Loader2 className="h-4 w-4 animate-spin" aria-hidden />
      ) : (
        <Play className="h-4 w-4 fill-current" aria-hidden />
      )}
      Sample
    </button>
  );
}

function settingsMuteText(settings: AudioSettingsUI): string {
  return settings.mute
    ? "Original audio will be muted in every clip."
    : `Original sound at ${settings.originalVol}% volume in every clip.`;
}

function AudioSection({
  mode,
  onMode,
  settings,
  onSettings,
  normalize,
  onNormalize,
  dubDisabled,
  dubDisabledNote,
  showNotice,
}: {
  mode: AudioMode;
  onMode: (m: AudioMode) => void;
  settings: AudioSettingsUI;
  onSettings: (s: AudioSettingsUI) => void;
  normalize: boolean;
  onNormalize: (v: boolean) => void;
  dubDisabled?: boolean;
  dubDisabledNote?: string | null;
  showNotice: (msg: string) => void;
}) {
  const set = (patch: Partial<AudioSettingsUI>) =>
    onSettings({ ...settings, ...patch });
  const modes: {
    value: AudioMode;
    label: string;
    desc: string;
    icon: React.ReactNode;
  }[] = [
    {
      value: "original",
      label: "Original audio",
      desc: "The video's own sound, as it is",
      icon: <Volume2 className="h-5 w-5" aria-hidden />,
    },
    {
      value: "hindi",
      label: "Hindi voice",
      desc: "AI Hindi voice speaks the clip's lines",
      icon: <Mic className="h-5 w-5" aria-hidden />,
    },
    {
      value: "english",
      label: "English voice",
      desc: "AI English voice speaks the clip's lines",
      icon: <Languages className="h-5 w-5" aria-hidden />,
    },
  ];
  return (
    <div>
      <div className="grid grid-cols-3 gap-2" role="radiogroup" aria-label="Clip audio">
        {modes.map((m) => {
          const disabled = m.value !== "original" && dubDisabled;
          const selected = mode === m.value;
          return (
            <button
              key={m.value}
              type="button"
              role="radio"
              aria-checked={selected}
              aria-label={m.label}
              disabled={disabled}
              onClick={() => onMode(m.value)}
              className={`rounded-3xl border-2 px-2.5 py-3.5 text-left transition active:scale-[0.97] disabled:opacity-40 ${
                selected
                  ? "border-[var(--teal)] bg-[var(--teal)]/12 text-[var(--text)]"
                  : "border-[var(--border)] bg-[var(--surface)] text-[var(--dim)]"
              }`}
            >
              <span className={selected ? "text-[var(--teal)]" : ""}>{m.icon}</span>
              <span className="mt-1.5 block text-[13px] font-extrabold leading-tight text-[var(--text)]">
                {m.label}
              </span>
              <span className="mt-0.5 block text-[11px] leading-snug">{m.desc}</span>
            </button>
          );
        })}
      </div>
      {dubDisabled && dubDisabledNote && (
        <p className="mt-2.5 flex items-start gap-2 rounded-2xl bg-[#2a1620] px-3.5 py-3 text-sm font-semibold text-[var(--alert)]">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
          {dubDisabledNote}
        </p>
      )}

      {mode === "original" ? (
        <div className="mt-4 space-y-4">
          <SliderRow
            label="Original volume"
            value={settings.originalVol}
            min={0}
            max={150}
            step={5}
            format={(v) => `${v}%`}
            onChange={(originalVol) => set({ originalVol })}
          />
          <div className="space-y-3">
            <Toggle
              label="Mute original audio"
              desc="Silent clip — add your own sound later"
              value={settings.mute}
              onChange={(mute) => set({ mute })}
              icon={<VolumeX className="h-6 w-6 shrink-0 text-[var(--accent)]" aria-hidden />}
            />
            <Toggle
              label="Normalize volume"
              desc="Even out loud and quiet parts"
              value={normalize}
              onChange={onNormalize}
            />
          </div>
        </div>
      ) : (
        <div className="mt-4 space-y-4">
          <div>
            <p className="mb-2 text-sm font-bold">
              {mode === "hindi" ? "Hindi" : "English"} voice
            </p>
            <div className="grid grid-cols-2 gap-2">
              {(["male", "female"] as const).map((g) => (
                <div
                  key={g}
                  className={`flex flex-col items-stretch gap-2 rounded-2xl border-2 px-3 py-2.5 ${
                    settings.gender === g
                      ? "border-[var(--accent)] bg-[var(--accent)]/12"
                      : "border-[var(--border)] bg-[var(--surface)]"
                  }`}
                >
                  <button
                    type="button"
                    aria-pressed={settings.gender === g}
                    aria-label={`${g === "male" ? "Male" : "Female"} voice`}
                    onClick={() => set({ gender: g })}
                    className="text-left active:scale-[0.98]"
                  >
                    <span className="block text-sm font-extrabold capitalize">{g}</span>
                    <span className="block text-[11px] text-[var(--dim)]">
                      {mode === "hindi" ? "Hindi (India)" : "English"}
                    </span>
                  </button>
                  <VoiceSampleButton lang={mode} gender={g} showNotice={showNotice} />
                </div>
              ))}
            </div>
          </div>
          <SliderRow
            label="Voice speed"
            value={settings.speed}
            min={0.8}
            max={1.2}
            step={0.05}
            format={(v) => `${v.toFixed(2)}x`}
            onChange={(speed) => set({ speed })}
          />
          <SliderRow
            label="Voice volume"
            value={settings.voiceVol}
            min={0}
            max={150}
            step={5}
            format={(v) => `${v}%`}
            onChange={(voiceVol) => set({ voiceVol })}
          />
          <SliderRow
            label="Background volume (original sound)"
            value={settings.bgVol}
            min={0}
            max={100}
            step={2}
            format={(v) => `${v}%`}
            onChange={(bgVol) => set({ bgVol, muteOriginal: bgVol === 0 ? settings.muteOriginal : false })}
          />
          <div className="space-y-3">
            <Toggle
              label="Mute original completely"
              desc="Only the AI voice — no game or music sound"
              value={settings.muteOriginal}
              onChange={(muteOriginal) => set({ muteOriginal })}
              icon={<VolumeX className="h-6 w-6 shrink-0 text-[var(--accent)]" aria-hidden />}
            />
            <Toggle
              label="Normalize volume"
              desc="Even out loud and quiet parts of the original"
              value={normalize}
              onChange={onNormalize}
            />
            <Toggle
              label="Censor swear words"
              desc="Replace swears with mild words in the dub script"
              value={settings.censor}
              onChange={(censor) => set({ censor })}
            />
          </div>
          <p className="text-xs leading-relaxed text-[var(--dim)]">
            The voice speaks what is said in the clip, timed to the original
            lines. Captions follow the {mode === "hindi" ? "Hindi" : "English"}{" "}
            voice when caption language is Auto.
          </p>
        </div>
      )}
    </div>
  );
}

// Editable dub script + preview playback over the clip video.
function DubScriptEditor({
  lines,
  onLines,
  audioUrl,
  busy,
  note,
  onGenerate,
  generateLabel,
  bgVol,
  muteOriginal,
  getVideo,
  showNotice,
}: {
  lines: DubLine[];
  onLines: (lines: DubLine[]) => void;
  audioUrl: string | null;
  busy: boolean;
  note: string | null;
  onGenerate: () => void;
  generateLabel: string;
  bgVol: number;
  muteOriginal: boolean;
  getVideo: () => HTMLVideoElement | null;
  showNotice: (msg: string) => void;
}) {
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const [playing, setPlaying] = useState(false);
  const stop = () => {
    audioRef.current?.pause();
    const v = getVideo();
    if (v) v.pause();
    setPlaying(false);
  };
  const preview = async () => {
    if (!audioUrl) return;
    if (playing) {
      stop();
      return;
    }
    try {
      const v = getVideo();
      const audio = new Audio(audioUrl);
      audioRef.current = audio;
      audio.onended = () => setPlaying(false);
      if (v) {
        v.currentTime = 0;
        v.muted = false;
        v.volume = muteOriginal ? 0 : Math.min(1, bgVol / 100);
        await v.play().catch(() => undefined);
      }
      await audio.play();
      setPlaying(true);
    } catch {
      showNotice("Voice preview could not play. Tap again.");
      setPlaying(false);
    }
  };
  return (
    <div className="mt-4">
      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          disabled={busy}
          onClick={onGenerate}
          className="flex flex-1 items-center justify-center gap-2 rounded-full bg-[var(--accent)] px-4 py-3.5 text-sm font-extrabold text-white disabled:opacity-60 active:scale-[0.985]"
        >
          {busy ? (
            <>
              <Loader2 className="h-5 w-5 animate-spin" aria-hidden />
              Making voice...
            </>
          ) : (
            <>
              <Mic className="h-5 w-5" aria-hidden />
              {generateLabel}
            </>
          )}
        </button>
        <button
          type="button"
          disabled={!audioUrl || busy}
          aria-label="Preview voice over the clip"
          onClick={() => void preview()}
          className="flex items-center justify-center gap-2 rounded-full bg-[var(--teal)] px-5 py-3.5 text-sm font-extrabold text-[#04241f] disabled:opacity-40 active:scale-[0.985]"
        >
          {playing ? (
            <>
              <Pause className="h-5 w-5 fill-current" aria-hidden /> Stop
            </>
          ) : (
            <>
              <Play className="h-5 w-5 fill-current" aria-hidden /> Preview voice
            </>
          )}
        </button>
      </div>
      {note && (
        <p className="mt-2 text-sm text-[var(--dim)]" aria-live="polite">
          {note}
        </p>
      )}
      {lines.length > 0 && (
        <>
          <p className="mb-2 mt-4 text-sm font-bold">
            Dub script · {lines.length} lines
          </p>
          <ul className="space-y-2">
            {lines.map((l, i) => (
              <li key={i} className="flex items-center gap-2 rounded-2xl bg-[var(--bg)] p-2">
                <span className="shrink-0 rounded-xl bg-[var(--surface-2)] px-2.5 py-2 font-mono text-[11px] font-bold">
                  {fmtTime(l.start)}
                </span>
                <input
                  aria-label={`Dub line ${i + 1}`}
                  value={l.text}
                  maxLength={320}
                  onChange={(e) =>
                    onLines(lines.map((x, j) => (j === i ? { ...x, text: e.target.value } : x)))
                  }
                  className="min-w-0 flex-1 rounded-xl border border-[var(--border)] bg-[var(--surface)] px-3 py-2.5 text-sm outline-none focus:border-[var(--accent)]"
                />
              </li>
            ))}
          </ul>
          <p className="mt-2 text-xs leading-relaxed text-[var(--dim)]">
            Edit any line, then tap Regenerate voice — only the voice is
            remade, the clip itself is not re-downloaded. These lines are
            also burned as captions when caption language is Auto.
          </p>
        </>
      )}
    </div>
  );
}


function TimeField({
  label,
  value,
  onChange,
  onFocus,
  onBlur,
  placeholder = "11:00",
  big = false,
}: {
  label: string;
  value: string;
  onChange: (text: string, seconds: number | null) => void;
  onFocus?: () => void;
  onBlur?: () => void;
  placeholder?: string;
  big?: boolean;
}) {
  const invalid = timeInputError(value) !== null;
  return (
    <label className="block min-w-0 flex-1">
      <span className="mb-1.5 block text-sm font-bold">{label}</span>
      <input
        aria-label={label}
        aria-invalid={invalid}
        inputMode="numeric"
        autoComplete="off"
        placeholder={placeholder}
        value={value}
        onFocus={onFocus}
        onBlur={onBlur}
        onChange={(e) => {
          const text = formatTimeDigits(e.target.value);
          onChange(text, parseTimeInput(text));
        }}
        className={`w-full rounded-2xl border-2 bg-black/50 px-4 text-center font-mono font-extrabold tracking-wider text-[var(--accent)] outline-none placeholder:text-[var(--dim)]/50 focus:border-[var(--accent)] ${
          invalid ? "border-[var(--alert)]/80" : "border-[var(--border)]"
        } ${big ? "py-3.5 text-[28px]" : "py-3 text-xl"}`}
      />
    </label>
  );
}

// ---------- header ----------

function AppHeader({
  readyCount,
  activeCount,
  attentionCount,
  jobsCount,
  clipsCount,
  onOpenJobs,
}: {
  readyCount: number;
  activeCount: number;
  attentionCount: number;
  jobsCount: number;
  clipsCount: number;
  onOpenJobs: () => void;
}) {
  const [open, setOpen] = useState(false);
  const pillParts: string[] = [];
  if (readyCount > 0) pillParts.push(`${readyCount} ready`);
  if (activeCount > 0) pillParts.push(`${activeCount} making`);
  if (attentionCount > 0) pillParts.push(`${attentionCount} attention`);
  const pill =
    pillParts.length > 0
      ? pillParts.join(" · ")
      : `${jobsCount} job${jobsCount === 1 ? "" : "s"}`;
  return (
    <header className="sticky top-0 z-30 bg-[var(--bg)]/92 backdrop-blur-md">
      <div className="relative mx-auto flex w-full max-w-[560px] items-center gap-2.5 px-4 pb-2.5 pt-3">
        <span className="relative flex h-9 w-9 shrink-0 items-center justify-center" aria-hidden>
          <Crop className="h-9 w-9 text-[var(--accent)]" strokeWidth={2.4} />
          <Play className="absolute h-3.5 w-3.5 fill-[var(--accent)] text-[var(--accent)]" />
        </span>
        <span className="font-[family-name:var(--font-display)] text-[22px] font-extrabold leading-none tracking-tight">
          clip<span className="text-[var(--accent)]">karo</span>
        </span>
        <span className="ml-auto min-w-0 truncate rounded-full border border-[var(--border)] px-3 py-2 font-mono text-[11px] text-[var(--dim)]">
          {pill}
        </span>
        <button
          type="button"
          aria-label="Your stats"
          aria-expanded={open}
          onClick={() => setOpen((o) => !o)}
          className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full border border-[var(--border)] bg-[var(--surface)] font-[family-name:var(--font-display)] text-base font-bold active:scale-95"
        >
          <User className="h-5 w-5" aria-hidden />
        </button>
        {open && (
          <div className="absolute right-4 top-[4.4rem] w-64 rounded-3xl border border-[var(--border)] bg-[var(--surface)] p-4 shadow-[0_20px_50px_rgba(0,0,0,0.6)]">
            <p className="font-[family-name:var(--font-display)] text-base font-bold">Your clip studio</p>
            <dl className="mt-3 space-y-2 text-sm">
              <div className="flex justify-between"><dt className="text-[var(--dim)]">Jobs</dt><dd className="font-bold">{jobsCount}</dd></div>
              <div className="flex justify-between"><dt className="text-[var(--dim)]">Clips</dt><dd className="font-bold">{clipsCount}</dd></div>
              <div className="flex justify-between"><dt className="text-[var(--dim)]">Ready clips</dt><dd className="font-bold text-[var(--accent)]">{readyCount}</dd></div>
              <div className="flex justify-between"><dt className="text-[var(--dim)]">Making now</dt><dd className="font-bold">{activeCount}</dd></div>
              <div className="flex justify-between"><dt className="text-[var(--dim)]">Need attention</dt><dd className="font-bold text-[var(--alert)]">{attentionCount}</dd></div>
            </dl>
            <p className="mt-3 text-xs leading-relaxed text-[var(--dim)]">
              Your clips are saved for this device only. Other users cannot see them.
            </p>
            <button
              type="button"
              onClick={() => {
                setOpen(false);
                onOpenJobs();
              }}
              className="mt-4 flex w-full items-center justify-center gap-2 rounded-full bg-[var(--accent)] py-2.5 text-sm font-extrabold text-[var(--on-accent)] active:scale-[0.98]"
            >
              <FolderOpen className="h-4 w-4" aria-hidden /> Open jobs folder
            </button>
          </div>
        )}
      </div>
    </header>
  );
}

// ---------- 9:16 layout visuals ----------

function SceneFigure({ big = false }: { big?: boolean }) {
  return (
    <div className="flex flex-col items-center justify-center" aria-hidden>
      <div className={`flex items-center justify-center rounded-full bg-[#ffd9a0] ${big ? "h-14 w-14" : "h-8 w-8"}`}>
        <User className={big ? "h-8 w-8 text-[#7dd3fc]" : "h-5 w-5 text-[#7dd3fc]"} />
      </div>
      <div className={`mt-1 rounded-t-full bg-[#155e75] ${big ? "h-9 w-20" : "h-5 w-12"}`} />
    </div>
  );
}

function GameScene() {
  return (
    <div className="flex h-full flex-col items-center justify-center gap-1 bg-[#0e2440]" aria-hidden>
      <Gamepad2 className="h-8 w-8 text-[var(--accent)]" />
      <div className="flex gap-1.5">
        <span className="h-2 w-8 rounded-full bg-[var(--accent)]/70" />
        <span className="h-2 w-5 rounded-full bg-white/30" />
        <span className="h-2 w-10 rounded-full bg-white/20" />
      </div>
    </div>
  );
}

function FaceScene() {
  return (
    <div className="flex h-full items-center justify-center bg-[#12294a]" aria-hidden>
      <SceneFigure />
    </div>
  );
}

function LayoutScene({
  layout,
  settings,
}: {
  layout: Layout;
  settings?: LayoutSettings;
}) {
  const s = settings ?? DEFAULT_LAYOUT_SETTINGS;
  const splitPct = Math.round(s.split * 100);
  const stack = (top: React.ReactNode, bot: React.ReactNode, pct = splitPct) => (
    <div className="absolute inset-0 flex flex-col" aria-hidden>
      <div style={{ height: `${pct}%` }}>{top}</div>
      <div className="flex-1">{bot}</div>
    </div>
  );
  switch (layout) {
    case "split":
    case "square":
      return s.swap ? stack(<FaceScene />, <GameScene />) : stack(<GameScene />, <FaceScene />);
    case "cam_top":
      return s.swap ? stack(<GameScene />, <FaceScene />) : stack(<FaceScene />, <GameScene />);
    case "big_cam":
      return stack(<FaceScene />, <GameScene />, 65);
    case "game_only":
      return <div className="absolute inset-0"><GameScene /></div>;
    case "full_cam":
      return (
        <div className="absolute inset-0" aria-hidden>
          <FaceScene />
          <div className="absolute bottom-8 left-2 aspect-[16/10] w-[38%] overflow-hidden rounded-lg border-2 border-[#2dd4bf]">
            <GameScene />
          </div>
        </div>
      );
    case "circle_cam":
    case "cam_box":
    case "free_cam":
      return (
        <div className="absolute inset-0" aria-hidden>
          <GameScene />
          <div
            className={`absolute bottom-8 right-2 aspect-square w-[36%] overflow-hidden border-2 border-[var(--accent)] ${layout === "circle_cam" ? "rounded-full" : "rounded-xl"}`}
          >
            <FaceScene />
          </div>
        </div>
      );
    case "side_cam":
      return (
        <div className="absolute inset-0 flex" aria-hidden>
          <div className="h-full w-[68%]"><GameScene /></div>
          <div className="h-full flex-1"><FaceScene /></div>
        </div>
      );
    case "triple":
      return (
        <div className="absolute inset-0 flex flex-col" aria-hidden>
          <div className="h-1/3"><FaceScene /></div>
          <div className="h-1/3"><GameScene /></div>
          <div className="flex-1 bg-[#12294a]" />
        </div>
      );
    case "two_cams":
      return (
        <div className="absolute inset-0 flex flex-col" aria-hidden>
          <div style={{ height: `${splitPct}%` }}><GameScene /></div>
          <div className="flex flex-1">
            <div className="h-full w-1/2"><FaceScene /></div>
            <div className="h-full flex-1 bg-[#14304f]" />
          </div>
        </div>
      );
    case "whole":
    case "cam_game":
    case "blur_cam":
    case "polaroid":
      return (
        <div className="absolute inset-0 bg-[#071426]" aria-hidden>
          {layout === "polaroid" && (
            <div className="absolute inset-x-[7%] top-[8%] h-[62%] rounded-md bg-white p-1.5">
              <div className="h-[82%] overflow-hidden"><GameScene /></div>
            </div>
          )}
          {layout !== "polaroid" && (
            <>
              <div className="absolute inset-x-0 top-[6%] h-[30%]"><FaceScene /></div>
              <div className="absolute inset-x-0 top-[42%] flex aspect-video items-center justify-center bg-[#12294a]">
                <SceneFigure />
              </div>
            </>
          )}
        </div>
      );
    case "gaming_pro":
      return s.swap ? stack(<FaceScene />, <GameScene />) : stack(<GameScene />, <FaceScene />);
    case "gaming":
      return s.swap ? stack(<GameScene />, <FaceScene />) : stack(<FaceScene />, <GameScene />);
    case "reaction_split":
      return stack(<GameScene />, <FaceScene />, 55);
    case "podcast_split":
      return stack(<FaceScene />, <div className="flex h-full items-center justify-center bg-[#14304f]"><SceneFigure /></div>, 50);
    case "gaming_pip": {
      const pipW = `${Math.round(s.pipSize * 100)}%`;
      const corner =
        s.pipCorner === "tl"
          ? "left-2 top-2"
          : s.pipCorner === "bl"
            ? "bottom-8 left-2"
            : s.pipCorner === "br"
              ? "bottom-8 right-2"
              : "right-2 top-2";
      return (
        <div className="absolute inset-0" aria-hidden>
          <GameScene />
          <div
            className={`absolute ${corner} aspect-[4/3] overflow-hidden rounded-xl border-2 border-[var(--accent)]`}
            style={{ width: pipW }}
          >
            <FaceScene />
          </div>
        </div>
      );
    }
    case "blur":
      return (
        <div className="absolute inset-0 bg-[#0d2138]" aria-hidden>
          <div className="absolute inset-0 opacity-50 blur-[6px]">
            <div className="absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 scale-[2.2]">
              <SceneFigure />
            </div>
          </div>
          <div className="absolute inset-x-0 top-1/2 flex aspect-video -translate-y-1/2 items-center justify-center bg-[#12294a]">
            <SceneFigure />
          </div>
        </div>
      );
    case "minimal_fit":
      return (
        <div className="absolute inset-0 bg-[#071426]" aria-hidden>
          <div className="absolute inset-x-0 top-1/2 -translate-y-1/2">
            <div className="h-1 bg-[var(--accent)]" />
            <div className="flex aspect-video items-center justify-center bg-[#12294a]">
              <SceneFigure />
            </div>
            <div className="h-1 bg-[var(--accent)]" />
          </div>
        </div>
      );
    case "hook_banner":
      return (
        <div className="absolute inset-0 bg-[#0d2138]" aria-hidden>
          <div className="absolute inset-x-0 top-0 flex h-[20%] items-center justify-center bg-[var(--accent)] px-2 text-center">
            <span className="font-[family-name:var(--font-display)] text-[11px] font-extrabold leading-tight text-[#ffffff]">
              HOOK TITLE
            </span>
          </div>
          <div className="absolute inset-x-0 top-[46%] flex aspect-video -translate-y-1/2 items-center justify-center bg-[#12294a]">
            <SceneFigure />
          </div>
        </div>
      );
    case "caption_focus":
      return stack(<FaceScene />, <div className="h-full bg-[#071426]" />, 60);
    case "podcast_solo":
      return stack(<FaceScene />, <div className="h-full bg-[#0a1c33]" />, 55);
    case "full_zoom":
      return (
        <div className="absolute inset-0 bg-[#12294a]" aria-hidden>
          <div className="absolute left-1/2 top-[46%] -translate-x-1/2 -translate-y-1/2 scale-150">
            <SceneFigure big />
          </div>
        </div>
      );
    case "face":
    default:
      return (
        <div className="absolute inset-0 bg-[#12294a]" aria-hidden>
          <div className="absolute right-3 top-10 h-10 w-10 rounded-full bg-[#2dd4bf]/80" />
          <div className="absolute inset-x-0 bottom-0 h-1/3 bg-[#0d2138]" />
          <div className="absolute left-1/2 top-[46%] -translate-x-1/2 -translate-y-1/2">
            <SceneFigure big />
          </div>
        </div>
      );
  }
}


// Two-color layout pictograms (teal = GAME, blue = CAM) drawn as big solid
// blocks inside a mini 9:16 phone frame, so each style reads at a glance.
function LayoutDiagram({ layout }: { layout: Layout }) {
  const G = "bg-[#2dd4bf]";
  const C = "bg-[#60a5fa]";
  const D = "bg-[#1e3556]";
  const V = "bg-[#2f7cff]";
  const frame =
    "relative mx-auto block aspect-[9/16] w-14 overflow-hidden rounded-[0.55rem] border border-[var(--border)] bg-[#050f1f] shadow-[inset_0_0_0_1px_rgba(255,255,255,0.04)]";
  const blk = "absolute block rounded-[3px]";
  switch (layout) {
    case "split":
    case "gaming_pro":
      return <span className={frame} aria-hidden><span className={`${blk} inset-x-[5px] top-[5px] h-[45%] ${G}`} /><span className={`${blk} inset-x-[5px] bottom-[5px] h-[45%] ${C}`} /></span>;
    case "cam_top":
    case "gaming":
      return <span className={frame} aria-hidden><span className={`${blk} inset-x-[5px] top-[5px] h-[45%] ${C}`} /><span className={`${blk} inset-x-[5px] bottom-[5px] h-[45%] ${G}`} /></span>;
    case "big_cam":
      return <span className={frame} aria-hidden><span className={`${blk} inset-x-[5px] top-[5px] h-[58%] ${C}`} /><span className={`${blk} inset-x-[5px] bottom-[5px] h-[33%] ${G}`} /></span>;
    case "circle_cam":
      return <span className={frame} aria-hidden><span className={`${blk} inset-[5px] ${G}`} /><span className="absolute bottom-[12%] right-[7px] h-[26px] w-[26px] rounded-full border-[3px] border-[#050f1f] bg-[#60a5fa]" /></span>;
    case "game_only":
      return <span className={frame} aria-hidden><span className={`${blk} inset-[5px] ${G}`} /></span>;
    case "whole":
      return <span className={frame} aria-hidden><span className={`${blk} inset-x-[5px] top-[33%] h-[34%] ${G}`} /></span>;
    case "cam_box":
    case "gaming_pip":
      return <span className={frame} aria-hidden><span className={`${blk} inset-[5px] ${G}`} /><span className="absolute bottom-[11%] right-[7px] h-[24px] w-[28px] rounded-[4px] border-[3px] border-[#050f1f] bg-[#60a5fa]" /></span>;
    case "free_cam":
      return <span className={frame} aria-hidden><span className={`${blk} inset-[5px] ${G}`} /><span className="absolute bottom-[20%] right-[10px] h-[19px] w-[22px] rounded-[4px] border-[3px] border-[#050f1f] bg-[#60a5fa]" /></span>;
    case "cam_game":
      return <span className={frame} aria-hidden><span className={`${blk} inset-x-[7px] top-[9%] h-[27%] ${C}`} /><span className={`${blk} inset-x-[7px] top-[42%] h-[27%] ${G}`} /></span>;
    case "side_cam":
      return <span className={frame} aria-hidden><span className={`${blk} bottom-[5px] left-[5px] top-[5px] w-[57%] ${G}`} /><span className={`${blk} bottom-[5px] right-[5px] top-[5px] w-[31%] ${C}`} /></span>;
    case "triple":
      return <span className={frame} aria-hidden><span className={`${blk} inset-x-[7px] top-[5px] h-[29%] ${C}`} /><span className={`${blk} inset-x-[7px] top-[36%] h-[29%] ${G}`} /><span className={`${blk} inset-x-[7px] bottom-[5px] h-[29%] ${V}`} /></span>;
    case "two_cams":
      return <span className={frame} aria-hidden><span className={`${blk} inset-x-[5px] top-[5px] h-[51%] ${G}`} /><span className={`${blk} bottom-[5px] left-[5px] h-[39%] w-[44%] ${C}`} /><span className="absolute bottom-[5px] right-[5px] h-[39%] w-[44%] rounded-[3px] bg-[#1d4ed8]" /></span>;
    case "full_cam":
      return <span className={frame} aria-hidden><span className={`${blk} inset-[5px] ${C}`} /><span className="absolute bottom-[13%] left-[7px] h-[19px] w-[27px] rounded-[4px] border-[3px] border-[#050f1f] bg-[#2dd4bf]" /></span>;
    case "blur_cam":
      return <span className={frame} aria-hidden><span className={`${blk} inset-x-[7px] top-[7%] h-[27%] ${C}`} /><span className={`${blk} inset-x-[7px] top-[39%] h-[27%] ${G}`} /><span className={`absolute inset-x-0 bottom-0 h-[25%] ${D} opacity-80`} /></span>;
    case "polaroid":
      return <span className={frame} aria-hidden><span className="absolute inset-x-[7px] top-[8%] h-[61%] rotate-[-4deg] rounded-[3px] bg-white p-[4px] shadow"><span className={`block h-[80%] rounded-[2px] ${G}`} /></span><span className="absolute bottom-[9%] right-[7px] h-[19px] w-[22px] rounded-[4px] border-[3px] border-[#050f1f] bg-[#60a5fa]" /></span>;
    case "square":
      return <span className={frame} aria-hidden><span className={`${blk} inset-x-[5px] top-[5px] h-[51%] ${G}`} /><span className="absolute inset-x-[5px] top-[58%] h-[4%] bg-white" /><span className={`${blk} inset-x-[5px] bottom-[5px] h-[34%] ${C}`} /></span>;
    default:
      return <span className={frame} aria-hidden><span className={`${blk} inset-[5px] ${V}`} /></span>;
  }
}

function CaptionSample({
  template,
  settings,
  compact = false,
}: {
  template: CaptionTemplate;
  settings: CaptionSettings;
  compact?: boolean;
}) {
  const meta = CAPTION_TEMPLATES.find((t) => t.value === template);
  const sample =
    template === "hindi" ? "ये पल देखो फिर" : "Watch this moment";
  const words = sample.split(" ");
  const longest = words.reduce((a, b) => (b.length > a.length ? b : a), "");
  const upper = resolveCapitals(template, settings) === "all";
  const boxBg = !settings.bg
    ? undefined
    : template === "box-pop"
      ? "#ffffff"
      : template === "bubble"
        ? "#2f7cff"
        : "rgba(0,0,0,0.72)";
  return (
    <span
      className={`inline-block max-w-full rounded-md px-1 py-1 text-center leading-snug ${meta?.sampleClass ?? ""}`}
      style={{
        fontSize: compact ? 9 : Math.max(10, Math.min(17, settings.fontSize / 4.4)),
        color: settings.color,
        backgroundColor: boxBg,
      }}
    >
      {words.map((w, i) => (
        <span key={i} style={w === longest ? { color: settings.highlight } : undefined}>
          {upper ? w.toUpperCase() : w}
          {i < words.length - 1 ? " " : ""}
        </span>
      ))}
    </span>
  );
}

// Caption/hook style row: preview tile left, name + description right
// with real width, Change under the text. The old single flex row let
// the sample tile (flex-1) crush the name into a 2-letters-per-line
// vertical column on phones.
function StyleRow({
  template,
  settings,
  title,
  desc,
  onChange,
  surfaceClass = "bg-[var(--surface)]",
}: {
  template: CaptionTemplate;
  settings: CaptionSettings;
  title: string;
  desc: string;
  onChange: () => void;
  surfaceClass?: string;
}) {
  return (
    <div className={`flex items-center gap-3 rounded-2xl px-3.5 py-3 ${surfaceClass}`}>
      <span className="flex min-h-[54px] w-[98px] shrink-0 items-center justify-center overflow-hidden rounded-xl bg-[#0d2138] px-1.5 py-2">
        <CaptionSample template={template} settings={settings} compact />
      </span>
      <span className="min-w-0 flex-1">
        <span className="block break-words text-sm font-bold uppercase leading-snug">
          {title}
        </span>
        <span className="mt-0.5 block break-words text-xs leading-snug text-[var(--dim)]">
          {desc}
        </span>
        <button
          type="button"
          onClick={onChange}
          className="mt-2 rounded-full bg-[var(--surface-2)] px-4 py-1.5 text-[13px] font-extrabold active:scale-95"
        >
          Change
        </button>
      </span>
    </div>
  );
}

function ClipPreview({
  layout,
  settings,
  hook,
  hookStyle,
  captions,
  captionTemplate,
  captionSettings,
  durationSec,
  platform,
  thumbnailUrl,
  showGuides,
  watermark,
}: {
  layout: Layout;
  settings: LayoutSettings;
  hook: string;
  hookStyle: string;
  captions: boolean;
  captionTemplate: CaptionTemplate;
  captionSettings: CaptionSettings;
  durationSec: number;
  platform: Platform | null;
  thumbnailUrl?: string | null;
  showGuides?: boolean;
  watermark?: string;
}) {
  const captionPosClass =
    captionSettings.position === "top"
      ? "top-[16%]"
      : captionSettings.position === "middle"
        ? "top-1/2 -translate-y-1/2"
        : captionSettings.position === "custom"
          ? "-translate-y-1/2"
          : "bottom-[15%]";
  const captionPosStyle =
    captionSettings.position === "custom"
      ? { top: `${Math.round((captionSettings.customY || 0.78) * 100)}%` }
      : undefined;
  return (
    <div className="relative aspect-[9/16] w-full overflow-hidden rounded-2xl border border-[var(--border)] bg-black shadow-[0_18px_50px_rgba(0,0,0,0.55)]">
      {thumbnailUrl ? (
        <img src={thumbnailUrl} alt="" className="absolute inset-0 h-full w-full object-cover" />
      ) : (
        <LayoutScene layout={layout} settings={settings} />
      )}
      {layout === "hook_banner" && hookStyle !== "none" && (
        <div className="absolute inset-x-0 top-0 flex h-[20%] items-center justify-center bg-[var(--accent)] px-3">
          <p className="text-center font-[family-name:var(--font-display)] text-[13px] font-extrabold leading-tight text-[#ffffff]">
            {hook.trim() || "Your hook title here"}
          </p>
        </div>
      )}
      {layout !== "hook_banner" && hookStyle !== "none" && (
        <div
          className={`absolute inset-x-2.5 ${
            settings.hookPos === "middle"
              ? "top-1/2 -translate-y-1/2"
              : settings.hookPos === "bottom"
                ? "bottom-[24%]"
                : "top-[7%]"
          }`}
        >
          <div
            className={`rounded-xl px-2.5 py-2 text-center ${
              hookStyle === "lime"
                ? "bg-[var(--accent)]"
                : hookStyle === "minimal"
                  ? "bg-transparent [text-shadow:2px_2px_0_#000]"
                  : "bg-black/60 backdrop-blur-sm"
            }`}
          >
            <p
              className={`font-[family-name:var(--font-display)] text-[13px] font-bold leading-tight ${
                hookStyle === "lime" ? "text-white" : "text-white"
              }`}
            >
              {hook.trim() || "Your hook title here"}
            </p>
          </div>
        </div>
      )}
      <div className="absolute left-2.5 top-2.5 flex items-center gap-1">
        {platform && <PlatformBadge platform={platform} />}
      </div>
      <span className="absolute right-2.5 top-2.5 shrink-0 whitespace-nowrap rounded-full bg-black/60 px-2 py-0.5 text-[10px] font-bold text-white">
        {fmtTime(durationSec)} · 9:16
      </span>
      {captions && (
        <div className={`absolute inset-x-2 text-center ${captionPosClass}`} style={captionPosStyle} aria-hidden>
          <CaptionSample template={captionTemplate} settings={captionSettings} />
        </div>
      )}
      {watermark && (
        <p className="absolute inset-x-0 bottom-[4%] text-center text-[10px] font-bold text-white/85 [text-shadow:1px_1px_0_#000]">
          {watermark}
        </p>
      )}
      {showGuides && (
        <div className="pointer-events-none absolute inset-0" aria-hidden>
          <div className="absolute inset-x-0 top-0 h-[12%] border-b border-dashed border-[#f87171]/80 bg-[#f87171]/10">
            <span className="absolute bottom-0.5 left-1 text-[8px] font-bold text-[#bfdbfe]">Top UI zone</span>
          </div>
          <div className="absolute inset-x-0 bottom-0 h-[18%] border-t border-dashed border-[#f87171]/80 bg-[#f87171]/10">
            <span className="absolute left-1 top-0.5 text-[8px] font-bold text-[#bfdbfe]">Caption / buttons zone</span>
          </div>
          <div className="absolute bottom-[18%] right-0 top-[40%] w-[16%] border-l border-dashed border-[#f87171]/80 bg-[#f87171]/10">
            <span className="absolute right-0.5 top-1 text-[8px] font-bold text-[#bfdbfe]">Like</span>
          </div>
        </div>
      )}
      <div className="absolute inset-x-0 bottom-0 h-1 bg-white/20" aria-hidden>
        <div className="h-full w-1/3 bg-[var(--accent)]" />
      </div>
    </div>
  );
}

// ---------- GAME/CAM box editor (drag on the actual frame) ----------

function CropView({
  frameUrl,
  box,
  label,
  className = "",
}: {
  frameUrl: string | null;
  box: Box;
  label: string;
  className?: string;
}) {
  const ref = useRef<HTMLDivElement | null>(null);
  const [targetAspect, setTargetAspect] = useState(9 / 16);
  const [srcAspect, setSrcAspect] = useState(16 / 9);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const measure = () => {
      if (el.clientWidth > 0 && el.clientHeight > 0)
        setTargetAspect(el.clientWidth / el.clientHeight);
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [frameUrl]);
  useEffect(() => {
    if (!frameUrl) return;
    const img = new Image();
    img.onload = () => {
      if (img.naturalWidth > 0 && img.naturalHeight > 0)
        setSrcAspect(img.naturalWidth / img.naturalHeight);
    };
    img.src = frameUrl;
  }, [frameUrl]);
  if (!frameUrl) {
    return (
      <div className={`flex items-center justify-center ${label === "GAME" ? "bg-[#0e2440]" : "bg-[#14304f]"} ${className}`} aria-hidden>
        {label === "GAME" ? (
          <Gamepad2 className="h-8 w-8 text-[#2dd4bf]" />
        ) : (
          <SceneFigure />
        )}
      </div>
    );
  }
  // Same cover-crop math as the render engine (cropBox in privileged.ts):
  // trim the box to the region aspect, anchored toward frame center.
  // The old preview stretched the whole box into the region, so what the
  // user saw was never what the clip contained.
  const bw = Math.min(1, Math.max(0.08, box.w));
  const bh = Math.min(1, Math.max(0.08, box.h));
  const bx = Math.min(1 - bw, Math.max(0, box.x));
  const by = Math.min(1 - bh, Math.max(0, box.y));
  let cropW = bw * srcAspect;
  let cropH = bh;
  if (cropW / cropH > targetAspect) cropW = cropH * targetAspect;
  else cropH = cropW / targetAspect;
  const boxLeft = bx * srcAspect;
  const boxRight = boxLeft + bw * srcAspect;
  let cropX: number;
  if (bx <= 0.02 && bx + bw < 0.98) cropX = boxRight - cropW;
  else if (bx + bw >= 0.98 && bx > 0.02) cropX = boxLeft;
  else cropX = (boxLeft + boxRight) / 2 - cropW / 2;
  let cropY: number;
  if (by <= 0.02 && by + bh < 0.98) cropY = by + (bh - cropH) * 0.25;
  else if (by + bh >= 0.98 && by > 0.02) cropY = by + bh - cropH;
  else cropY = by + bh / 2 - cropH / 2;
  const wFrac = Math.min(1, cropW / srcAspect);
  const hFrac = Math.min(1, cropH);
  const xFrac = Math.min(1 - wFrac, Math.max(0, cropX / srcAspect));
  const yFrac = Math.min(1 - hFrac, Math.max(0, cropY));
  return (
    <div
      ref={ref}
      className={className}
      style={{
        backgroundImage: `url(${frameUrl})`,
        backgroundSize: `${100 / wFrac}% ${100 / hFrac}%`,
        backgroundPosition: `${wFrac >= 1 ? 0 : (xFrac / (1 - wFrac)) * 100}% ${hFrac >= 1 ? 0 : (yFrac / (1 - hFrac)) * 100}%`,
        backgroundRepeat: "no-repeat",
      }}
      aria-hidden
    />
  );
}

function ResultPreview({
  layout,
  settings,
  frameUrl,
}: {
  layout: Layout;
  settings: LayoutSettings;
  frameUrl: string | null;
}) {
  const splitPct = Math.round(settings.split * 100);
  const game = settings.gameBox;
  const cam = settings.camBox;
  const stackH = (topBox: Box, topLabel: string, botBox: Box, botLabel: string, pct = splitPct) => (
    <div className="absolute inset-0 flex flex-col">
      <div style={{ height: `${pct}%` }} className="w-full shrink-0">
        <CropView frameUrl={frameUrl} box={topBox} label={topLabel} className="h-full w-full" />
      </div>
      <div className="min-h-0 flex-1">
        <CropView frameUrl={frameUrl} box={botBox} label={botLabel} className="h-full w-full" />
      </div>
    </div>
  );
  let body: React.ReactNode;
  switch (layout) {
    case "cam_top":
    case "gaming":
      body = settings.swap ? stackH(game, "GAME", cam, "CAM") : stackH(cam, "CAM", game, "GAME");
      break;
    case "big_cam":
      body = stackH(cam, "CAM", game, "GAME", 65);
      break;
    case "game_only":
      body = <CropView frameUrl={frameUrl} box={game} label="GAME" className="absolute inset-0" />;
      break;
    case "full_cam":
      body = (
        <div className="absolute inset-0">
          <CropView frameUrl={frameUrl} box={cam} label="CAM" className="absolute inset-0" />
          <div className="absolute bottom-[14%] left-2 aspect-[16/10] w-[38%] overflow-hidden rounded-lg border-2 border-[#2dd4bf]">
            <CropView frameUrl={frameUrl} box={game} label="GAME" className="h-full w-full" />
          </div>
        </div>
      );
      break;
    case "circle_cam":
    case "cam_box":
    case "free_cam":
    case "gaming_pip":
      body = (
        <div className="absolute inset-0">
          <CropView frameUrl={frameUrl} box={game} label="GAME" className="absolute inset-0" />
          <div
            className={`absolute overflow-hidden border-2 border-[var(--accent)] ${layout === "circle_cam" ? "aspect-square rounded-full" : "aspect-[4/3] rounded-xl"}`}
            style={{
              width: `${Math.round(settings.pipSize * 100)}%`,
              left: `${Math.round(settings.pipX * (100 - settings.pipSize * 100))}%`,
              top: `${Math.round(settings.pipY * 72)}%`,
            }}
          >
            <CropView frameUrl={frameUrl} box={cam} label="CAM" className="h-full w-full" />
          </div>
        </div>
      );
      break;
    case "side_cam":
      body = (
        <div className="absolute inset-0 flex">
          <div className="h-full w-[68%]">
            <CropView frameUrl={frameUrl} box={settings.swap ? cam : game} label="GAME" className="h-full w-full" />
          </div>
          <div className="h-full flex-1">
            <CropView frameUrl={frameUrl} box={settings.swap ? game : cam} label="CAM" className="h-full w-full" />
          </div>
        </div>
      );
      break;
    case "triple":
      body = (
        <div className="absolute inset-0 flex flex-col">
          <div className="h-1/3"><CropView frameUrl={frameUrl} box={cam} label="CAM" className="h-full w-full" /></div>
          <div className="h-1/3"><CropView frameUrl={frameUrl} box={game} label="GAME" className="h-full w-full" /></div>
          <div className="flex-1"><CropView frameUrl={frameUrl} box={{ x: 0.25, y: 0.25, w: 0.5, h: 0.5 }} label="GAME" className="h-full w-full" /></div>
        </div>
      );
      break;
    case "two_cams":
      body = (
        <div className="absolute inset-0 flex flex-col">
          <div style={{ height: `${splitPct}%` }} className="shrink-0">
            <CropView frameUrl={frameUrl} box={game} label="GAME" className="h-full w-full" />
          </div>
          <div className="flex min-h-0 flex-1">
            <div className="h-full w-1/2"><CropView frameUrl={frameUrl} box={cam} label="CAM" className="h-full w-full" /></div>
            <div className="h-full flex-1"><CropView frameUrl={frameUrl} box={{ ...cam, x: Math.max(0, 1 - cam.x - cam.w) }} label="CAM" className="h-full w-full" /></div>
          </div>
        </div>
      );
      break;
    case "whole":
    case "cam_game":
    case "blur_cam":
    case "polaroid":
      body = (
        <div className="absolute inset-0 bg-[#071426]">
          {layout === "polaroid" ? (
            <div className="absolute inset-x-[7%] top-[8%] h-[62%] rounded-md bg-white p-1.5">
              <CropView frameUrl={frameUrl} box={game} label="GAME" className="h-[82%] w-full" />
            </div>
          ) : (
            <>
              <div className="absolute inset-x-0 top-[6%] h-[30%]">
                <CropView frameUrl={frameUrl} box={cam} label="CAM" className="h-full w-full" />
              </div>
              <div className="absolute inset-x-0 top-[42%] aspect-video">
                {frameUrl ? (
                  <img src={frameUrl} alt="" className="h-full w-full object-cover" />
                ) : (
                  <CropView frameUrl={null} box={game} label="GAME" className="h-full w-full" />
                )}
              </div>
            </>
          )}
        </div>
      );
      break;
    default:
      body = settings.swap ? stackH(cam, "CAM", game, "GAME") : stackH(game, "GAME", cam, "CAM");
  }
  return (
    <div className="relative aspect-[9/16] w-full overflow-hidden rounded-[1.4rem] border border-[var(--border)] bg-black">
      {body}
    </div>
  );
}

type BoxCorner = "nw" | "ne" | "sw" | "se";

function clampCropBox(b: Box): Box {
  const w = Math.min(1, Math.max(0.09, b.w));
  const h = Math.min(1, Math.max(0.09, b.h));
  return {
    w,
    h,
    x: Math.min(1 - w, Math.max(0, b.x)),
    y: Math.min(1 - h, Math.max(0, b.y)),
  };
}

function DraggableBox({
  label,
  box,
  color,
  containerRef,
  active,
  onActivate,
  onChange,
}: {
  label: string;
  box: Box;
  color: string;
  containerRef: React.RefObject<HTMLDivElement | null>;
  active?: boolean;
  onActivate?: () => void;
  onChange: (b: Box) => void;
}) {
  const drag = useRef<{
    mode: "move" | BoxCorner;
    startX: number;
    startY: number;
    orig: Box;
  } | null>(null);
  const begin = (mode: "move" | BoxCorner) => (e: React.PointerEvent) => {
    e.preventDefault();
    e.stopPropagation();
    onActivate?.();
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    drag.current = { mode, startX: e.clientX, startY: e.clientY, orig: box };
  };
  const move = (e: React.PointerEvent) => {
    const d = drag.current;
    const rect = containerRef.current?.getBoundingClientRect();
    if (!d || !rect) return;
    const dx = (e.clientX - d.startX) / rect.width;
    const dy = (e.clientY - d.startY) / rect.height;
    const o = d.orig;
    const right = o.x + o.w;
    const bottom = o.y + o.h;
    const min = 0.09;
    if (d.mode === "move") {
      onChange(clampCropBox({ ...o, x: o.x + dx, y: o.y + dy }));
    } else if (d.mode === "se") {
      onChange(clampCropBox({ ...o, w: o.w + dx, h: o.h + dy }));
    } else if (d.mode === "sw") {
      const x = Math.min(right - min, Math.max(0, o.x + dx));
      onChange(clampCropBox({ x, y: o.y, w: right - x, h: o.h + dy }));
    } else if (d.mode === "ne") {
      const y = Math.min(bottom - min, Math.max(0, o.y + dy));
      onChange(clampCropBox({ x: o.x, y, w: o.w + dx, h: bottom - y }));
    } else {
      const x = Math.min(right - min, Math.max(0, o.x + dx));
      const y = Math.min(bottom - min, Math.max(0, o.y + dy));
      onChange(clampCropBox({ x, y, w: right - x, h: bottom - y }));
    }
  };
  const end = () => {
    drag.current = null;
  };
  const corners: { id: BoxCorner; name: string; className: string; cursor: string }[] = [
    { id: "nw", name: "top-left", className: "left-0 top-0 -translate-x-1/2 -translate-y-1/2", cursor: "cursor-nwse-resize" },
    { id: "ne", name: "top-right", className: "right-0 top-0 translate-x-1/2 -translate-y-1/2", cursor: "cursor-nesw-resize" },
    { id: "sw", name: "bottom-left", className: "bottom-0 left-0 -translate-x-1/2 translate-y-1/2", cursor: "cursor-nesw-resize" },
    { id: "se", name: "bottom-right", className: "bottom-0 right-0 translate-x-1/2 translate-y-1/2", cursor: "cursor-nwse-resize" },
  ];
  return (
    <div
      role="slider"
      aria-label={`${label} crop box. Drag to move it anywhere. Drag any of its four corners to resize.`}
      aria-valuetext={`${Math.round(box.x * 100)} percent across, ${Math.round(box.y * 100)} percent down, ${Math.round(box.w * 100)} by ${Math.round(box.h * 100)} percent`}
      tabIndex={0}
      onKeyDown={(e) => {
        const step = 0.03;
        if (e.shiftKey) {
          if (e.key === "ArrowLeft") onChange(clampCropBox({ ...box, w: box.w - step }));
          if (e.key === "ArrowRight") onChange(clampCropBox({ ...box, w: box.w + step }));
          if (e.key === "ArrowUp") onChange(clampCropBox({ ...box, h: box.h - step }));
          if (e.key === "ArrowDown") onChange(clampCropBox({ ...box, h: box.h + step }));
          return;
        }
        if (e.key === "ArrowLeft") onChange(clampCropBox({ ...box, x: box.x - step }));
        if (e.key === "ArrowRight") onChange(clampCropBox({ ...box, x: box.x + step }));
        if (e.key === "ArrowUp") onChange(clampCropBox({ ...box, y: box.y - step }));
        if (e.key === "ArrowDown") onChange(clampCropBox({ ...box, y: box.y + step }));
      }}
      onPointerDown={begin("move")}
      onPointerMove={move}
      onPointerUp={end}
      onPointerCancel={end}
      className="absolute touch-none rounded-md"
      style={{
        left: `${box.x * 100}%`,
        top: `${box.y * 100}%`,
        width: `${box.w * 100}%`,
        height: `${box.h * 100}%`,
        border: `3px solid ${color}`,
        boxShadow: active
          ? `0 0 0 2px rgba(0,0,0,0.55), 0 0 18px ${color}66`
          : "0 0 0 1px rgba(0,0,0,0.45)",
        zIndex: active ? 20 : 10,
      }}
    >
      <span
        className="pointer-events-none absolute left-1 top-1 z-10 whitespace-nowrap rounded px-1.5 py-0.5 text-[10px] font-extrabold tracking-wide text-[#071426]"
        style={{ backgroundColor: color }}
      >
        {label}
      </span>
      {corners.map((corner) => (
        <button
          key={corner.id}
          type="button"
          aria-label={`Resize ${label} box from the ${corner.name} corner`}
          onPointerDown={begin(corner.id)}
          onPointerMove={move}
          onPointerUp={end}
          onPointerCancel={end}
          className={`absolute z-20 flex h-9 w-9 touch-none items-center justify-center rounded-full ${corner.className} ${corner.cursor}`}
        >
          <span
            className="block h-[18px] w-[18px] rounded-full border-[3px] bg-[#071426] shadow-[0_2px_8px_rgba(0,0,0,0.6)]"
            style={{ borderColor: color }}
            aria-hidden
          />
        </button>
      ))}
    </div>
  );
}

interface DetectionState {
  status: "idle" | "loading" | "done" | "notfound" | "error";
  note: string | null;
  gameBox: Box | null;
  camBox: Box | null;
  suggestedLayout: Layout | null;
  confidence: number;
  applied: boolean;
}

const EMPTY_DETECTION: DetectionState = {
  status: "idle",
  note: null,
  gameBox: null,
  camBox: null,
  suggestedLayout: null,
  confidence: 0,
  applied: false,
};

// Keep the derived regions (main/face centers, PiP placement) in sync with
// the free GAME/CAM boxes so every layout style renders from the same boxes.
function withBoxes(
  settings: LayoutSettings,
  gameBox: Box,
  camBox: Box,
): LayoutSettings {
  const pipSize = Math.min(0.55, Math.max(0.2, camBox.w));
  return {
    ...settings,
    gameBox,
    camBox,
    main: { ...settings.main, x: gameBox.x + gameBox.w / 2, y: gameBox.y + gameBox.h / 2 },
    face: { ...settings.face, x: camBox.x + camBox.w / 2, y: camBox.y + camBox.h / 2 },
    pipSize,
    pipX: Math.min(1, Math.max(0, camBox.x / Math.max(0.05, 1 - pipSize))),
    pipY: Math.min(1, Math.max(0, camBox.y)),
  };
}

function BoxEditor({
  layout,
  settings,
  onChange,
  frameUrl,
  frameAtSec,
  isLive,
  frameKind = "frame",
  detection,
  onResetAuto,
  frameLoading = false,
  frameTargetSec = null,
  onRetryFrame,
}: {
  layout: Layout;
  settings: LayoutSettings;
  onChange: (s: LayoutSettings) => void;
  frameUrl: string | null;
  frameAtSec: number | null;
  isLive?: boolean;
  frameKind?: "frame" | "thumbnail";
  detection?: DetectionState;
  onResetAuto?: () => void;
  frameLoading?: boolean;
  frameTargetSec?: number | null;
  onRetryFrame?: () => void;
}) {
  const frameRef = useRef<HTMLDivElement>(null);
  const [activeBox, setActiveBox] = useState<"GAME" | "CAM">("CAM");
  const set = (patch: Partial<LayoutSettings>) => {
    if (patch.gameBox || patch.camBox) {
      onChange(
        withBoxes(
          { ...settings, ...patch },
          patch.gameBox ?? settings.gameBox,
          patch.camBox ?? settings.camBox,
        ),
      );
    } else {
      onChange({ ...settings, ...patch });
    }
  };
  const isSplit = ["split", "cam_top", "gaming_pro", "gaming", "reaction_split", "two_cams", "square"].includes(layout);
  const isPip = ["circle_cam", "cam_box", "free_cam", "gaming_pip", "full_cam"].includes(layout);
  const gamePct = Math.round(settings.split * 100);
  return (
    <div className="mt-5">
      <div
        ref={frameRef}
        className="relative mt-2 aspect-video w-full touch-none"
      >
        {frameUrl ? (
          <img
            src={frameUrl}
            alt={frameKind === "thumbnail" ? "Video thumbnail" : "Real frame from your video"}
            className="absolute inset-0 h-full w-full rounded-3xl border border-[var(--border)] object-cover"
            draggable={false}
          />
        ) : (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 rounded-3xl border border-[var(--border)] bg-gradient-to-br from-[#12294a] via-[#0d2138] to-[#0e2440] px-6 text-center">
            <Gamepad2 className="h-10 w-10 text-[#2dd4bf]" aria-hidden />
            <p className="text-sm font-semibold text-[var(--dim)]">
              Your stream frame will appear here. Place the boxes where the game
              and facecam usually are.
            </p>
          </div>
        )}
        {frameLoading && (
          <span
            role="status"
            className="absolute left-3 top-3 z-20 inline-flex items-center gap-1.5 rounded-full bg-black/75 px-3 py-1.5 text-xs font-bold text-white"
          >
            <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden />
            Loading sharp frame
            {frameTargetSec !== null ? ` at ${fmtTime(frameTargetSec)}` : ""}...
          </span>
        )}
        {!frameLoading && onRetryFrame && frameKind === "thumbnail" && (
          <button
            type="button"
            onClick={onRetryFrame}
            className="absolute left-3 top-3 z-20 inline-flex items-center gap-1.5 rounded-full bg-[var(--accent)] px-3 py-2 text-xs font-extrabold text-white active:scale-95"
          >
            <RefreshCw className="h-3.5 w-3.5" aria-hidden />
            Load sharp frame
            {frameTargetSec !== null ? ` at ${fmtTime(frameTargetSec)}` : ""}
          </button>
        )}
        <DraggableBox
          label="GAME"
          box={settings.gameBox}
          color="#2dd4bf"
          containerRef={frameRef}
          active={activeBox === "GAME"}
          onActivate={() => setActiveBox("GAME")}
          onChange={(gameBox) => set({ gameBox })}
        />
        <DraggableBox
          label="CAM"
          box={settings.camBox}
          color="#60a5fa"
          containerRef={frameRef}
          active={activeBox === "CAM"}
          onActivate={() => setActiveBox("CAM")}
          onChange={(camBox) => set({ camBox })}
        />
      </div>
      <p className="mt-4 text-sm leading-relaxed text-[var(--dim)]">
        {frameUrl && frameKind === "frame"
          ? `Real frame from the ${isLive ? "live stream" : "video"}${frameAtSec !== null && !isLive ? ` at ${fmtTime(frameAtSec)}` : ""} — boxes apply to every clip. `
          : frameUrl
            ? "A frame could not be pulled from this video, so the boxes sit on its thumbnail instead. "
            : "Boxes apply to every clip. "}
        Both boxes are fully free: drag the teal{" "}
        <strong className="text-[#2dd4bf]">GAME</strong> box anywhere on the game
        and the blue <strong className="text-[#60a5fa]">CAM</strong> box anywhere
        on the facecam, and drag <strong className="text-[var(--text)]">any of the 4 corners</strong>{" "}
        of either box to resize it. The result preview updates as you drag.
      </p>
      {detection && detection.status !== "idle" && (
        <p
          role="status"
          className={`mt-3 flex items-start gap-2 rounded-2xl px-4 py-3 text-sm font-semibold ${
            detection.status === "done"
              ? "bg-[#2dd4bf]/12 text-[#5eead4]"
              : detection.status === "loading"
                ? "bg-[var(--accent)]/12 text-[var(--accent)]"
                : "bg-[var(--surface-2)] text-[var(--dim)]"
          }`}
        >
          {detection.status === "loading" ? (
            <Loader2 className="mt-0.5 h-4 w-4 shrink-0 animate-spin" aria-hidden />
          ) : detection.status === "done" ? (
            <Sparkles className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
          ) : (
            <Info className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
          )}
          <span>
            {detection.status === "loading"
              ? "Auto-detecting the facecam and gameplay in this frame..."
              : detection.status === "done" && detection.applied
                ? `Auto-detected: ${detection.note ?? "facecam and gameplay found and boxes placed."} Drag anything to adjust.`
                : detection.status === "done"
                  ? `Auto-detected: ${detection.note ?? "facecam and gameplay found."} Your manual boxes were kept — tap Reset to auto to use the detected boxes.`
                  : detection.note}
          </span>
        </p>
      )}
      <div className="mt-3 flex flex-wrap gap-2">
        <button
          type="button"
          onClick={() => {
            if (onResetAuto) onResetAuto();
            else
              set({
                gameBox: DEFAULT_LAYOUT_SETTINGS.gameBox,
                camBox: DEFAULT_LAYOUT_SETTINGS.camBox,
                split: 0.5,
                swap: false,
              });
          }}
          className="inline-flex items-center gap-1.5 rounded-full bg-[var(--surface-2)] px-4 py-2.5 text-sm font-bold active:scale-95"
        >
          <Wand2 className="h-4 w-4" aria-hidden />{" "}
          {onResetAuto ? "Reset to auto" : "Reset boxes"}
        </button>
        <span className="inline-flex items-center gap-1.5 rounded-full bg-[var(--accent)]/15 px-4 py-2.5 text-sm font-bold text-[var(--accent)]">
          <Check className="h-4 w-4" aria-hidden /> Clips use your boxes
        </span>
      </div>

      <div className="mt-5 flex items-start gap-4">
        <div className="w-[132px] shrink-0 sm:w-[156px]">
          <p className="mb-1.5 font-mono text-[10px] uppercase tracking-[0.22em] text-[var(--dim)]">
            Result
          </p>
          <ResultPreview layout={layout} settings={settings} frameUrl={frameUrl} />
        </div>
        <div className="min-w-0 flex-1">
          <p className="font-[family-name:var(--font-display)] text-base font-bold leading-snug">
            {layout === "cam_top" || layout === "gaming"
              ? "You on top, game below."
              : layout === "game_only"
                ? "Just the game, full screen."
                : layout === "full_cam"
                  ? "You fill the clip, game inset."
                  : "Game on top, you below."}{" "}
            <span className="text-[var(--dim)]">Pick how big the game is.</span>
          </p>
          {isSplit && (
            <>
              <p className="mb-2 mt-4 font-mono text-[11px] uppercase tracking-[0.22em] text-[var(--dim)]">
                Game size
              </p>
              <div className="flex flex-wrap gap-2" role="group" aria-label="Game size presets">
                {[
                  { label: "50/50", value: 0.5 },
                  { label: "60/40", value: 0.6 },
                  { label: "70/30", value: 0.7 },
                ].map((preset) => (
                  <button
                    key={preset.label}
                    type="button"
                    aria-pressed={Math.abs(settings.split - preset.value) < 0.005}
                    onClick={() => set({ split: preset.value })}
                    className={`rounded-2xl px-4 py-2.5 font-[family-name:var(--font-display)] text-sm font-extrabold active:scale-95 ${
                      Math.abs(settings.split - preset.value) < 0.005
                        ? "bg-[var(--accent)] text-white"
                        : "bg-[var(--surface-2)] text-[var(--dim)]"
                    }`}
                  >
                    {preset.label}
                  </button>
                ))}
              </div>
              <div className="mt-4">
                <SliderRow
                  label={`Game height ${gamePct}%`}
                  value={settings.split}
                  min={0.3}
                  max={0.8}
                  step={0.01}
                  format={(v) => `${Math.round(v * 100)}%`}
                  onChange={(split) => set({ split })}
                />
              </div>
              <p className="mb-2 mt-4 font-mono text-[11px] uppercase tracking-[0.22em] text-[var(--dim)]">
                Order
              </p>
              <Segmented
                ariaLabel="Layout order"
                value={settings.swap ? "swapped" : "normal"}
                onChange={(v) => set({ swap: v === "swapped" })}
                options={[
                  { value: "normal", label: "Normal" },
                  { value: "swapped", label: "Swapped" },
                ]}
              />
            </>
          )}
          {isPip && (
            <div className="mt-4 space-y-3">
              <SliderRow
                label="Facecam size"
                value={settings.pipSize}
                min={0.2}
                max={0.55}
                step={0.01}
                format={(v) => `${Math.round(v * 100)}%`}
                onChange={(pipSize) => set({ pipSize })}
              />
              <SliderRow
                label="Facecam across"
                value={settings.pipX}
                min={0}
                max={1}
                step={0.01}
                format={(v) => `${Math.round(v * 100)}%`}
                onChange={(pipX) => set({ pipX })}
              />
              <SliderRow
                label="Facecam down"
                value={settings.pipY}
                min={0}
                max={1}
                step={0.01}
                format={(v) => `${Math.round(v * 100)}%`}
                onChange={(pipY) => set({ pipY })}
              />
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

// ---------- caption template picker ----------

const COLOR_SWATCHES = ["#FFFFFF", "#FFE600", "#2f7cff", "#2dd4bf", "#60a5fa", "#FF3B30", "#FFD54F", "#071426"];

const CAPTION_FONTS: { value: string; label: string; className: string }[] = [
  { value: "bold", label: "Bold", className: "font-extrabold" },
  { value: "mono", label: "Mono", className: "font-mono font-bold" },
  { value: "anton", label: "Anton", className: "font-extrabold tracking-tight" },
  { value: "bangers", label: "Bangers", className: "font-extrabold italic" },
  { value: "bebas", label: "Bebas Neue", className: "font-bold tracking-widest" },
  { value: "luckiest", label: "Luckiest Guy", className: "font-black" },
  { value: "pixel", label: "Press Start 2P", className: "font-mono font-bold text-[10px]" },
  { value: "permanent", label: "Permanent Marker", className: "font-bold italic" },
  { value: "poppins", label: "Poppins", className: "font-semibold" },
  { value: "baloo", label: "Baloo 2", className: "font-extrabold" },
  { value: "mukta", label: "Mukta", className: "font-bold" },
  { value: "clean", label: "Clean", className: "font-medium" },
  { value: "rounded", label: "Rounded", className: "font-bold" },
  { value: "marker", label: "Marker", className: "font-bold italic" },
  { value: "narrow", label: "Narrow", className: "font-bold tracking-tighter" },
  { value: "grotesk", label: "Grotesk", className: "font-semibold" },
];

function ColorDots({
  label,
  value,
  onChange,
}: {
  label: string;
  value: string;
  onChange: (c: string) => void;
}) {
  return (
    <div>
      <p className="mb-1.5 text-[11px] font-bold uppercase tracking-[0.14em] text-[var(--dim)]">
        {label}
      </p>
      <div className="flex flex-wrap gap-1.5" role="group" aria-label={label}>
        {COLOR_SWATCHES.map((c) => (
          <button
            key={c}
            type="button"
            aria-label={`${label} ${c}`}
            aria-pressed={value === c}
            onClick={() => onChange(c)}
            className={`h-8 w-8 rounded-full border-2 ${value === c ? "border-[var(--teal)] scale-110" : "border-[var(--border)]"}`}
            style={{ backgroundColor: c }}
          />
        ))}
      </div>
    </div>
  );
}

function CaptionPicker({
  template,
  settings,
  onTemplate,
  onSettings,
}: {
  template: CaptionTemplate;
  settings: CaptionSettings;
  onTemplate: (t: CaptionTemplate, s: CaptionSettings) => void;
  onSettings: (s: CaptionSettings) => void;
}) {
  const set = (patch: Partial<CaptionSettings>) => onSettings({ ...settings, ...patch });
  return (
    <div>
      <p className="mb-2 text-[11px] font-bold uppercase tracking-[0.14em] text-[var(--dim)]">
        Style
      </p>
      <div className="grid grid-cols-4 gap-2" role="group" aria-label="Caption style">
        {CAPTION_TEMPLATES.slice(0, 16).map((t) => (
          <button
            key={t.value}
            type="button"
            aria-pressed={template === t.value}
            aria-label={`${t.label} caption style. ${t.desc}`}
            onClick={() =>
              onTemplate(t.value, {
                ...captionDefaults(t.value),
                // Switching style must not wipe the animation choices
                // the user already made below.
                entrance: settings.entrance || "pop",
                capitals: resolveCapitals(template, settings),
                position: settings.position,
                customX: settings.customX,
                customY: settings.customY,
              })
            }
            className={`rounded-2xl border-2 p-1.5 text-center transition active:scale-[0.97] ${
              template === t.value
                ? "border-[var(--accent)] bg-[var(--accent)]/10"
                : "border-[var(--border)] bg-[var(--bg)]"
            }`}
          >
            <span className="flex min-h-12 items-center justify-center overflow-hidden rounded-xl bg-[#0d2138] px-1 py-1.5">
              <CaptionSample template={t.value} settings={captionDefaults(t.value)} compact />
            </span>
            <span className="mt-1.5 block text-[11px] font-bold leading-tight">{t.label}</span>
          </button>
        ))}
      </div>
      <div className="mt-4 space-y-4 rounded-3xl bg-[var(--bg)] p-4">
        <div>
          <p className="mb-2 text-[11px] font-bold uppercase tracking-[0.14em] text-[var(--dim)]">
            Position
          </p>
          <Segmented
            ariaLabel="Caption position"
            value={settings.position}
            onChange={(position) => set({ position })}
            options={[
              { value: "auto", label: "Auto" },
              { value: "top", label: "Top" },
              { value: "middle", label: "Middle" },
              { value: "bottom", label: "Bottom" },
              { value: "custom", label: "Custom" },
            ]}
          />
          {settings.position === "custom" && (
            <p className="mt-2 text-xs text-[var(--dim)]">
              Drag the captions in the preview above. They stay inside the safe area.
            </p>
          )}
        </div>
        <div>
          <p className="mb-2 text-[11px] font-bold uppercase tracking-[0.14em] text-[var(--dim)]">
            Font
          </p>
          <div className="no-scrollbar -mx-1 flex gap-2 overflow-x-auto px-1 pb-1" role="group" aria-label="Caption font">
            {CAPTION_FONTS.map((f) => (
              <button
                key={f.value}
                type="button"
                aria-pressed={(settings.font || "bold") === f.value}
                aria-label={`${f.label} font`}
                onClick={() => set({ font: f.value })}
                className={`shrink-0 rounded-full border-2 px-3.5 py-2 text-sm ${f.className} ${
                  (settings.font || "bold") === f.value
                    ? "border-[var(--accent)] bg-[var(--accent)]/15 text-white"
                    : "border-[var(--border)] bg-[var(--surface)] text-[var(--dim)]"
                }`}
              >
                {f.label}
              </button>
            ))}
          </div>
        </div>
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
          <ColorDots label="Spoken word" value={settings.highlight} onChange={(highlight) => set({ highlight })} />
          <ColorDots label="Other words" value={settings.color} onChange={(color) => set({ color })} />
          <ColorDots label="Stroke" value={settings.stroke} onChange={(stroke) => set({ stroke })} />
        </div>
        <SliderRow
          label="Stroke"
          value={settings.strokePct}
          min={0}
          max={60}
          step={2}
          format={(v) => `${v}%`}
          onChange={(strokePct) => set({ strokePct })}
        />
        <SliderRow
          label="Size"
          value={Math.round((settings.fontSize / 64) * 100)}
          min={55}
          max={150}
          step={5}
          format={(v) => `${v}%`}
          onChange={(pct) => set({ fontSize: Math.round((pct / 100) * 64) })}
        />
        <div>
          <p className="mb-2 text-[11px] font-bold uppercase tracking-[0.14em] text-[var(--dim)]">
            Entrance
          </p>
          <Segmented
            ariaLabel="Caption entrance"
            value={settings.entrance || "pop"}
            onChange={(entrance) => set({ entrance })}
            options={[
              { value: "none", label: "None" },
              { value: "pop", label: "Pop" },
              { value: "bounce", label: "Bounce" },
              { value: "slide", label: "Slide" },
              { value: "shake", label: "Shake" },
              { value: "type", label: "Type" },
            ]}
          />
        </div>
        <div className="grid grid-cols-1 gap-4 min-[480px]:grid-cols-2 min-[480px]:gap-3">
          <div>
            <p className="mb-2 text-[11px] font-bold uppercase tracking-[0.14em] text-[var(--dim)]">
              Capitals
            </p>
            <Segmented
              ariaLabel="Caption capitals"
              value={resolveCapitals(template, settings)}
              onChange={(capitals) => set({ capitals })}
              options={[
                { value: "all", label: "ALL CAPS" },
                { value: "spoken", label: "As spoken" },
              ]}
            />
          </div>
          <div>
            <p className="mb-2 text-[11px] font-bold uppercase tracking-[0.14em] text-[var(--dim)]">
              Words per line
            </p>
            <Segmented
              ariaLabel="Words per line"
              value={String(Math.min(4, Math.max(1, settings.wordsPerLine)))}
              onChange={(v) => set({ wordsPerLine: Number(v) })}
              options={[
                { value: "1", label: "1" },
                { value: "2", label: "2" },
                { value: "3", label: "3" },
                { value: "4", label: "4" },
              ]}
            />
          </div>
        </div>
        <Toggle
          label="Caption background box"
          desc="Box behind the text for readability"
          value={settings.bg}
          onChange={(bg) => set({ bg })}
        />
        <button
          type="button"
          onClick={() => onSettings(captionDefaults(template))}
          className="w-full rounded-full bg-[var(--surface-2)] py-2.5 text-sm font-bold active:scale-[0.98]"
        >
          Reset this style
        </button>
      </div>
    </div>
  );
}

// Animated word-by-word preview ("THIS IS HOW IT LOOKS") that can be dragged
// when position is Custom. Safe-area guide shows while dragging/custom.
function StylePreview({
  template,
  settings,
  frameUrl,
  text,
  onSettings,
  label,
  compact = false,
}: {
  template: CaptionTemplate;
  settings: CaptionSettings;
  frameUrl: string | null;
  text: string;
  onSettings: (s: CaptionSettings) => void;
  label: string;
  compact?: boolean;
}) {
  const [wordIdx, setWordIdx] = useState(0);
  const boxRef = useRef<HTMLDivElement | null>(null);
  const words = text.split(/\s+/).filter(Boolean);
  const perLine = Math.min(4, Math.max(1, settings.wordsPerLine || 4));
  const chunks: string[][] = [];
  for (let i = 0; i < words.length; i += perLine)
    chunks.push(words.slice(i, i + perLine));
  const chunkIdx = chunks.length
    ? Math.floor(wordIdx / perLine) % chunks.length
    : 0;
  const chunk = chunks[chunkIdx] ?? words;
  const activeInChunk = wordIdx % perLine;
  useEffect(() => {
    const t = setInterval(
      () => setWordIdx((i) => (i + 1) % Math.max(1, words.length)),
      450,
    );
    return () => clearInterval(t);
  }, [words.length]);
  useEffect(() => {
    setWordIdx(0);
  }, [settings.entrance, settings.capitals, settings.wordsPerLine, template]);
  const topPct =
    settings.position === "top"
      ? 16
      : settings.position === "middle"
        ? 50
        : settings.position === "custom"
          ? Math.round((settings.customY || 0.78) * 100)
          : 82;
  const leftPct = settings.position === "custom" ? Math.round((settings.customX || 0.5) * 100) : 50;
  const drag = (e: React.PointerEvent) => {
    const box = boxRef.current;
    if (!box) return;
    const rect = box.getBoundingClientRect();
    const move = (ev: PointerEvent) => {
      const x = Math.min(0.85, Math.max(0.15, (ev.clientX - rect.left) / rect.width));
      const y = Math.min(0.9, Math.max(0.1, (ev.clientY - rect.top) / rect.height));
      onSettings({ ...settings, position: "custom", customX: x, customY: y });
    };
    move(e.nativeEvent);
    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  };
  const meta = CAPTION_TEMPLATES.find((t) => t.value === template);
  const upper = resolveCapitals(template, settings) === "all";
  const entrance = settings.entrance || "pop";
  const fontClass =
    CAPTION_FONTS.find((f) => f.value === settings.font)?.className ?? "";
  const boxBg = !settings.bg
    ? undefined
    : template === "box-pop"
      ? "#ffffff"
      : template === "bubble"
        ? "#2f7cff"
        : "rgba(0,0,0,0.72)";
  return (
    <div>
      <div
        ref={boxRef}
        className={`relative mx-auto aspect-[9/16] overflow-hidden rounded-[1.4rem] border border-[var(--border)] bg-black ${compact ? "w-[104px]" : "w-[168px]"}`}
        aria-label={label}
      >
        {frameUrl ? (
          <img src={frameUrl} alt="" className="absolute inset-0 h-full w-full object-cover" />
        ) : (
          <div className="absolute inset-0 bg-gradient-to-b from-[#12294a] to-[#071426]" aria-hidden />
        )}
        {settings.position === "custom" && (
          <div className="pointer-events-none absolute inset-[8%] rounded-xl border border-dashed border-[var(--teal)]/70" aria-hidden />
        )}
        <div
          role="button"
          aria-label={`Drag to place the ${label.toLowerCase()}`}
          tabIndex={0}
          onPointerDown={drag}
          className="absolute max-w-[92%] -translate-x-1/2 -translate-y-1/2 cursor-grab touch-none text-center active:cursor-grabbing"
          style={{ top: `${topPct}%`, left: `${leftPct}%` }}
        >
          <span
            key={`${chunkIdx}-${entrance}-${settings.capitals}`}
            className={`inline-block rounded-md px-2 py-1 leading-snug ${meta?.sampleClass ?? ""} ${fontClass} ${
              entrance === "pop" || entrance === "bounce" || entrance === "slide" || entrance === "shake"
                ? `cap-entrance-${entrance}`
                : ""
            }`}
            style={{
              fontSize: Math.max(
                10,
                Math.min(
                  20,
                  settings.fontSize / 3.6,
                  148 / Math.max(6, chunk.join(" ").length * 0.62),
                ),
              ),
              color: settings.color,
              backgroundColor: boxBg,
              textShadow: settings.bg
                ? "none"
                : `${Math.max(1, settings.strokePct / 12)}px ${Math.max(1, settings.strokePct / 12)}px 0 ${settings.stroke}`,
            }}
          >
            {chunk.map((w, i) => (
              <span
                key={i}
                className="transition-all duration-150"
                style={{
                  color:
                    i === activeInChunk ? settings.highlight : undefined,
                  transform:
                    i === activeInChunk ? "scale(1.12)" : undefined,
                  display: "inline-block",
                  opacity:
                    entrance === "type" && i > activeInChunk ? 0 : 1,
                }}
              >
                {upper ? w.toUpperCase() : w}
                {i < chunk.length - 1 ? "\u00a0" : ""}
              </span>
            ))}
          </span>
        </div>
        <span className="absolute left-2 top-2 rounded-full bg-black/60 px-2 py-0.5 text-[9px] font-bold text-white">
          Preview
        </span>
      </div>
      {!compact && (
        <p className="mt-2 text-center text-xs text-[var(--dim)]">
          Drag the {label.toLowerCase()} anywhere · stays inside the safe area
        </p>
      )}
    </div>
  );
}

function CaptionSheet({
  open,
  onClose,
  template,
  settings,
  onTemplate,
  onSettings,
  frameUrl,
  showNotice,
}: {
  open: boolean;
  onClose: () => void;
  template: CaptionTemplate;
  settings: CaptionSettings;
  onTemplate: (t: CaptionTemplate, s: CaptionSettings) => void;
  onSettings: (s: CaptionSettings) => void;
  frameUrl: string | null;
  showNotice: (msg: string) => void;
}) {
  if (!open) return null;
  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/70 backdrop-blur-sm" role="dialog" aria-modal="true" aria-label="Caption style">
      <div className="pb-safe max-h-[94vh] w-full max-w-[560px] overflow-y-auto rounded-t-[2rem] bg-[var(--surface)] px-5 pb-6 pt-4">
        {/* Preview stays pinned while options scroll under it — no
            scrolling back up to see what changed. */}
        <div className="sticky top-0 z-10 -mx-5 bg-[var(--surface)] px-5 pb-3 shadow-[0_12px_24px_rgba(0,0,0,0.35)]">
          <div className="flex items-center justify-between gap-3">
            <h2 className="font-[family-name:var(--font-display)] text-xl font-extrabold">Caption style</h2>
            <button
              type="button"
              onClick={onClose}
              className="rounded-full bg-[var(--accent)] px-5 py-2.5 font-[family-name:var(--font-display)] text-sm font-extrabold text-white active:scale-95"
            >
              Done
            </button>
          </div>
          <div className="mt-2 flex items-center gap-4">
            <StylePreview
              template={template}
              settings={settings}
              frameUrl={frameUrl}
              text="This is how it looks"
              onSettings={onSettings}
              label="Captions"
              compact
            />
            <p className="min-w-0 flex-1 text-sm leading-relaxed text-[var(--dim)]">
              Live preview on your real frame. Every change below shows here
              instantly. Drag the captions to place them.
            </p>
          </div>
        </div>
        <div className="mt-3">
          <p className="text-[11px] font-bold uppercase tracking-[0.14em] text-[var(--dim)]">
            My styles
          </p>
          <TemplatesBar
            kind="caption"
            currentSettings={JSON.stringify({ template, settings })}
            showNotice={showNotice}
            onApply={(t) => {
              try {
                const data = JSON.parse(t.settings) as {
                  template?: CaptionTemplate;
                  settings?: CaptionSettings;
                };
                if (data.template && data.settings)
                  onTemplate(data.template, { ...captionDefaults(data.template), ...data.settings });
                else if (data.settings) onSettings({ ...settings, ...data.settings });
                showNotice(`Applied style "${t.name}".`);
              } catch {
                showNotice("That style could not be read.");
              }
            }}
          />
        </div>
        <div className="mt-4">
          <CaptionPicker
            template={template}
            settings={settings}
            onTemplate={onTemplate}
            onSettings={onSettings}
          />
        </div>
      </div>
    </div>
  );
}

function HookSheet({
  open,
  onClose,
  hookText,
  onHookText,
  template,
  settings,
  onTemplate,
  onSettings,
  frameUrl,
  showNotice,
}: {
  open: boolean;
  onClose: () => void;
  hookText: string;
  onHookText: (v: string) => void;
  template: CaptionTemplate;
  settings: CaptionSettings;
  onTemplate: (t: CaptionTemplate, s: CaptionSettings) => void;
  onSettings: (s: CaptionSettings) => void;
  frameUrl: string | null;
  showNotice: (msg: string) => void;
}) {
  if (!open) return null;
  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/70 backdrop-blur-sm" role="dialog" aria-modal="true" aria-label="Hook style">
      <div className="pb-safe max-h-[94vh] w-full max-w-[560px] overflow-y-auto rounded-t-[2rem] bg-[var(--surface)] px-5 pb-6 pt-4">
        <div className="sticky top-0 z-10 -mx-5 bg-[var(--surface)] px-5 pb-3 shadow-[0_12px_24px_rgba(0,0,0,0.35)]">
          <div className="flex items-center justify-between gap-3">
            <h2 className="font-[family-name:var(--font-display)] text-xl font-extrabold">Hook style</h2>
            <button
              type="button"
              onClick={onClose}
              className="rounded-full bg-[var(--accent)] px-5 py-2.5 font-[family-name:var(--font-display)] text-sm font-extrabold text-white active:scale-95"
            >
              Done
            </button>
          </div>
          <div className="mt-2 flex items-center gap-4">
            <StylePreview
              template={template}
              settings={settings}
              frameUrl={frameUrl}
              text={hookText.trim() || "Your hook here"}
              onSettings={onSettings}
              label="Hook"
              compact
            />
            <p className="min-w-0 flex-1 text-sm leading-relaxed text-[var(--dim)]">
              Live preview on your real frame. Every change below shows here
              instantly. Drag the hook to place it.
            </p>
          </div>
        </div>
        <label className="mt-4 block">
          <span className="mb-1.5 block text-[11px] font-bold uppercase tracking-[0.14em] text-[var(--dim)]">
            Hook text
          </span>
          <input
            aria-label="Hook text"
            value={hookText}
            maxLength={80}
            onChange={(e) => onHookText(e.target.value)}
            placeholder="Shown at the start of the clip. Empty = no hook."
            className="w-full rounded-2xl border border-[var(--border)] bg-[var(--bg)] px-4 py-3 text-base outline-none focus:border-[var(--accent)]"
          />
        </label>
        <p className="mt-2 text-xs text-[var(--dim)]">
          The hook shows at the start of every clip.
        </p>
        <div className="mt-4">
          <SliderRow
            label="Seconds"
            value={settings.seconds ?? 3}
            min={1}
            max={8}
            step={1}
            format={(v) => `${v}s`}
            onChange={(seconds) => onSettings({ ...settings, seconds })}
          />
        </div>
        <div className="mt-4">
          <CaptionPicker
            template={template}
            settings={settings}
            onTemplate={onTemplate}
            onSettings={onSettings}
          />
        </div>
      </div>
    </div>
  );
}

// ---------- saved templates bar ----------

function TemplatesBar({
  kind,
  onApply,
  currentSettings,
  currentLayout,
  showNotice,
}: {
  kind: "layout" | "caption";
  onApply: (template: Template) => void;
  currentSettings: string;
  currentLayout?: Layout;
  showNotice: (msg: string) => void;
}) {
  const queryClient = useQueryClient();
  const [name, setName] = useState("");
  const [renamingId, setRenamingId] = useState<number | null>(null);
  const [renameText, setRenameText] = useState("");
  const templatesQuery = useQuery({
    queryKey: ["templates"],
    queryFn: () => api.listTemplates({}),
    staleTime: 60 * 1000,
  });
  const invalidate = () => queryClient.invalidateQueries({ queryKey: ["templates"] });
  const save = useMutation({
    mutationFn: () =>
      api.saveTemplate({
        name: name.trim() || (kind === "layout" ? "My layout" : "My captions"),
        kind,
        layout: currentLayout,
        settings: currentSettings,
      }),
    onSuccess: () => {
      setName("");
      invalidate();
      showNotice("Template saved. Reuse it on any future clip.");
    },
    onError: () => showNotice("Template could not be saved. Try again."),
  });
  const rename = useMutation({
    mutationFn: (id: number) => api.renameTemplate({ id, name: renameText.trim() }),
    onSuccess: () => {
      setRenamingId(null);
      invalidate();
    },
    onError: () => showNotice("Rename failed. Try again."),
  });
  const remove = useMutation({
    mutationFn: (id: number) => api.deleteTemplate({ id }),
    onSuccess: () => {
      invalidate();
      showNotice("Template deleted.");
    },
    onError: () => showNotice("Delete failed. Try again."),
  });
  const mine = (templatesQuery.data?.templates ?? []).filter((t) => t.kind === kind);
  return (
    <div className="mt-4 rounded-3xl bg-[var(--bg)] p-4">
      <p className="font-[family-name:var(--font-display)] text-sm font-bold">My templates</p>
      {mine.length === 0 ? (
        <p className="mt-1 text-xs leading-relaxed text-[var(--dim)]">
          No saved {kind} templates yet. Adjust the {kind}, name it, and save it here to
          reuse on future clips.
        </p>
      ) : (
        <ul className="mt-2.5 space-y-2">
          {mine.map((t) => (
            <li key={t.id} className="flex items-center gap-2 rounded-2xl bg-[var(--surface)] px-3 py-2.5">
              {renamingId === t.id ? (
                <>
                  <input
                    {...FIELDS.renameTemplate.name}
                    aria-label="New template name"
                    value={renameText}
                    onChange={(e) => setRenameText(e.target.value)}
                    className="min-w-0 flex-1 rounded-xl border border-[var(--border)] bg-[var(--bg)] px-3 py-2 text-sm outline-none focus:border-[var(--accent)]"
                  />
                  <button
                    type="button"
                    disabled={!renameText.trim() || rename.isPending}
                    onClick={() => rename.mutate(t.id)}
                    className="shrink-0 rounded-full bg-[var(--accent)] px-3 py-2 text-xs font-extrabold text-[var(--on-accent)] disabled:opacity-50 active:scale-95"
                  >
                    Save
                  </button>
                  <button
                    type="button"
                    onClick={() => setRenamingId(null)}
                    className="shrink-0 rounded-full bg-[var(--surface-2)] px-3 py-2 text-xs font-bold active:scale-95"
                  >
                    Cancel
                  </button>
                </>
              ) : (
                <>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm font-bold">{t.name}</span>
                    {t.layout && (
                      <span className="block text-[11px] text-[var(--dim)]">{layoutLabel(t.layout)}</span>
                    )}
                  </span>
                  <button
                    type="button"
                    onClick={() => onApply(t)}
                    className="shrink-0 rounded-full bg-[var(--accent)] px-3.5 py-2 text-xs font-extrabold text-[var(--on-accent)] active:scale-95"
                  >
                    Apply
                  </button>
                  <button
                    type="button"
                    aria-label={`Rename template ${t.name}`}
                    onClick={() => {
                      setRenamingId(t.id);
                      setRenameText(t.name);
                    }}
                    className="shrink-0 rounded-full bg-[var(--surface-2)] p-2 active:scale-90"
                  >
                    <Pencil className="h-4 w-4" aria-hidden />
                  </button>
                  <button
                    type="button"
                    aria-label={`Delete template ${t.name}`}
                    onClick={() => remove.mutate(t.id)}
                    className="shrink-0 rounded-full bg-[var(--surface-2)] p-2 text-[var(--dim)] active:scale-90"
                  >
                    <Trash2 className="h-4 w-4" aria-hidden />
                  </button>
                </>
              )}
            </li>
          ))}
        </ul>
      )}
      <div className="mt-3 flex gap-2">
        <input
          {...FIELDS.saveTemplate.name}
          aria-label="Template name"
          placeholder={kind === "layout" ? "Name this layout, e.g. My GTA setup" : "Name this caption style"}
          value={name}
          onChange={(e) => setName(e.target.value)}
          className="min-w-0 flex-1 rounded-2xl border border-[var(--border)] bg-[var(--surface)] px-3.5 py-2.5 text-sm outline-none placeholder:text-[var(--dim)]/70 focus:border-[var(--accent)]"
        />
        <button
          type="button"
          disabled={save.isPending}
          onClick={() => save.mutate()}
          className="shrink-0 rounded-2xl bg-[var(--surface-2)] px-4 py-2.5 text-sm font-bold disabled:opacity-60 active:scale-95"
        >
          {save.isPending ? "Saving..." : "Save template"}
        </button>
      </div>
    </div>
  );
}

// ---------- Create tab (3 steps) ----------

function StepHeader({ step }: { step: 1 | 2 | 3 }) {
  const steps = [
    { n: 1, label: "Stream" },
    { n: 2, label: "Clips" },
    { n: 3, label: "Layout" },
  ] as const;
  return (
    <div className="mx-auto flex w-full max-w-md items-start px-2" aria-label={`Step ${step} of 3`}>
      {steps.map((s, i) => (
        <div key={s.n} className={`flex items-start ${i < 2 ? "flex-1" : ""}`}>
          <div className="flex w-16 flex-col items-center">
            <span
              className={`flex h-9 w-9 items-center justify-center rounded-full border-2 font-[family-name:var(--font-display)] text-base font-extrabold transition ${
                step === s.n
                  ? "border-[var(--accent)] bg-[var(--accent)] text-[var(--on-accent)]"
                  : step > s.n
                    ? "border-[var(--accent)] text-[var(--accent)]"
                    : "border-[var(--border)] text-[var(--dim)]"
              }`}
            >
              {step > s.n ? <Check className="h-5 w-5" aria-hidden /> : s.n}
            </span>
            <span className={`mt-2 text-sm font-bold ${step === s.n ? "text-[var(--text)]" : "text-[var(--dim)]"}`}>
              {s.label}
            </span>
          </div>
          {i < 2 && <span className={`mx-1 mt-[1.1rem] h-px flex-1 ${step > s.n ? "bg-[var(--accent)]" : "bg-[var(--border)]"}`} aria-hidden />}
        </div>
      ))}
    </div>
  );
}

interface ProbeState {
  status: "idle" | "loading" | "done" | "error";
  title: string | null;
  author: string | null;
  durationSec: number | null;
  isLive: boolean;
  viewers: number | null;
  thumbnailUrl: string | null;
  frameUrl: string | null;
  frameAtSec: number | null;
  error: string | null;
  linkCheckedSec: number | null;
  frameSec: number | null;
}

const EMPTY_PROBE: ProbeState = {
  status: "idle",
  title: null,
  author: null,
  durationSec: null,
  isLive: false,
  viewers: null,
  thumbnailUrl: null,
  frameUrl: null,
  frameAtSec: null,
  error: null,
  linkCheckedSec: null,
  frameSec: null,
};

function CreateTab({
  initialUrl,
  onCreated,
  showNotice,
}: {
  initialUrl: string;
  onCreated: (jobId: number, sourceBase64?: string) => void;
  showNotice: (msg: string) => void;
}) {
  const queryClient = useQueryClient();
  const [step, setStep] = useState<1 | 2 | 3>(1);
  const [url, setUrl] = useState(initialUrl);
  const [file, setFile] = useState<File | null>(null);
  const [fileDuration, setFileDuration] = useState<number | null>(null);
  const [fileFrame, setFileFrame] = useState<string | null>(null);
  const [helpOpen, setHelpOpen] = useState(false);
  const [layoutHelpOpen, setLayoutHelpOpen] = useState(false);
  const [detection, setDetection] = useState<DetectionState>(EMPTY_DETECTION);
  const boxesTouchedRef = useRef(false);
  const layoutTouchedRef = useRef(false);
  const detectionKeyRef = useRef<string | null>(null);
  const [probe, setProbe] = useState<ProbeState>(EMPTY_PROBE);
  const [probeElapsed, setProbeElapsed] = useState(0);
  const probeToken = useRef(0);
  const [mode, setMode] = useState<"auto" | "manual">("manual");
  const [clipLength, setClipLength] = useState(45);
  const [clipCount, setClipCount] = useState(3);
  const [liveBackSec, setLiveBackSec] = useState(0);
  const [captionLang, setCaptionLang] = useState<"auto" | "english" | "hindi" | "hinglish">("auto");
  // Moment picker
  const [momentText, setMomentText] = useState("");
  const [windowMin, setWindowMin] = useState<5 | 10>(5);
  const [windowStart, setWindowStart] = useState<number | null>(null);
  const [frames, setFrames] = useState<{ atSec: number; base64: string }[]>([]);
  const [framesLoading, setFramesLoading] = useState(false);
  const [framesError, setFramesError] = useState<string | null>(null);
  const [rangeStart, setRangeStart] = useState(0);
  const [rangeEnd, setRangeEnd] = useState(60);
  const [startText, setStartText] = useState("0:00");
  const [endText, setEndText] = useState("1:00");
  const [editingTime, setEditingTime] = useState<"start" | "end" | null>(null);
  const [addedRanges, setAddedRanges] = useState<{ startSec: number; endSec: number }[]>([]);
  const [playing, setPlaying] = useState(false);
  const [muted, setMuted] = useState(true);
  const [playhead, setPlayhead] = useState(0);
  // Real playable preview of the picked range (server-built MP4 blob URL,
  // or the uploaded file itself). Never a third-party embed.
  const [preview, setPreview] = useState<{
    key: string;
    url: string | null;
    status: "idle" | "loading" | "ready" | "error";
    error: string | null;
    startSec: number;
    endSec: number;
    elapsed: number;
  }>({ key: "", url: null, status: "idle", error: null, startSec: 0, endSec: 0, elapsed: 0 });
  const previewCacheRef = useRef<Map<string, string>>(new Map());
  const previewTokenRef = useRef(0);
  const previewRetryRef = useRef<Map<string, number>>(new Map());
  // Sharp real frame at the picked moment, for the layout boxes. This is
  // what the user adjusts GAME/CAM on — never the thumbnail, never a
  // blurry filmstrip thumb, never a frame from a different moment.
  const [layoutFrame, setLayoutFrame] = useState<{
    key: string;
    url: string | null;
    atSec: number | null;
    status: "idle" | "loading" | "ready" | "error";
  }>({ key: "", url: null, atSec: null, status: "idle" });
  const layoutFrameCacheRef = useRef<Map<string, string>>(new Map());
  const layoutFrameTokenRef = useRef(0);
  const previewVideoRef = useRef<HTMLVideoElement>(null);
  const framesCacheRef = useRef<Map<string, { atSec: number; base64: string }[]>>(new Map());
  const [fileVideoUrl, setFileVideoUrl] = useState<string | null>(null);
  // Layout + captions
  const [layout, setLayout] = useState<Layout>("split");
  const [layoutSettings, setLayoutSettings] = useState<LayoutSettings>(DEFAULT_LAYOUT_SETTINGS);
  const [captions, setCaptions] = useState(true);
  const [captionTemplate, setCaptionTemplate] = useState<CaptionTemplate>("violet-pop");
  const [captionSettings, setCaptionSettings] = useState<CaptionSettings>(captionDefaults("violet-pop"));
  const [captionSheetOpen, setCaptionSheetOpen] = useState(false);
  const [quality, setQuality] = useState<"data" | "fast" | "hd">("fast");
  const [hook, setHook] = useState("");
  const [hookStyle, setHookStyle] = useState("banner");
  const [hookTemplate, setHookTemplate] = useState<CaptionTemplate>("box-pop");
  const [hookSettings, setHookSettings] = useState<CaptionSettings>({
    ...captionDefaults("box-pop"),
    position: "top",
    customY: 0.14,
  });
  const [hookSheetOpen, setHookSheetOpen] = useState(false);
  const [watermark, setWatermark] = useState("");
  const [progressBar, setProgressBar] = useState(false);
  const [normalizeAudio, setNormalizeAudio] = useState(true);
  const [audioMode, setAudioMode] = useState<AudioMode>(() => savedAudioChoice().mode);
  const [audioSettings, setAudioSettings] = useState<AudioSettingsUI>(
    () => savedAudioChoice().settings,
  );
  const [dubLines, setDubLines] = useState<DubLine[]>([]);
  const [dubAudioUrl, setDubAudioUrl] = useState<string | null>(null);
  const [dubBusy, setDubBusy] = useState(false);
  const [dubNote, setDubNote] = useState<string | null>(null);
  const [dubScriptFor, setDubScriptFor] = useState("");
  const dubPreviewVideoRef = useRef<HTMLVideoElement>(null);
  const [punchZoom, setPunchZoom] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [pasteHint, setPasteHint] = useState(false);
  const uploadBase64Ref = useRef<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const urlInputRef = useRef<HTMLInputElement>(null);
  const stripRef = useRef<HTMLDivElement>(null);
  const stripDrag = useRef<"start" | "end" | "move" | null>(null);

  const parsed = parseLink(url);
  const platform = parsed.ok ? parsed.platform : null;
  const sourcePlatform: Platform | null = file ? "upload" : platform;
  const isLive = !file && probe.isLive;
  const durationSec = file ? fileDuration : probe.durationSec;
  const realFrameUrl = file ? fileFrame : probe.frameUrl;
  const thumbnailUrl = file ? fileFrame : probe.thumbnailUrl;
  const filmstripFrame =
    !file && !isLive && mode === "manual" && frames.length > 0
      ? frames.reduce(
          (best, f) =>
            Math.abs(f.atSec - rangeStart) < Math.abs(best.atSec - rangeStart) ? f : best,
          frames[0]!,
        )
      : null;
  // Layout editor background: the sharp frame at the picked clip moment
  // first, then the nearest filmstrip frame, then the probe frame, and
  // only as a last resort the thumbnail (labelled as such).
  // Only show the sharp frame when it belongs to the current moment;
  // a stale frame from a previous moment must not sit under the boxes.
  const sharpFrameUrl =
    !file &&
    !isLive &&
    layoutFrame.url &&
    layoutFrame.atSec !== null &&
    Math.abs(layoutFrame.atSec - rangeStart) <= 3
      ? layoutFrame.url
      : null;
  const frameUrl =
    sharpFrameUrl ??
    (filmstripFrame
      ? `data:image/jpeg;base64,${filmstripFrame.base64}`
      : (realFrameUrl ?? thumbnailUrl));
  const frameKind: "frame" | "thumbnail" =
    sharpFrameUrl || filmstripFrame || realFrameUrl ? "frame" : "thumbnail";
  const layoutFrameAtSec = sharpFrameUrl
    ? layoutFrame.atSec
    : filmstripFrame
      ? filmstripFrame.atSec
      : probe.frameAtSec;
  const detectionFrameUrl =
    sharpFrameUrl ??
    realFrameUrl ??
    (filmstripFrame ? `data:image/jpeg;base64,${filmstripFrame.base64}` : null);
  const rangeLen = Math.max(0, rangeEnd - rangeStart);
  const totalPickedSec = addedRanges.reduce((a, r) => a + (r.endSec - r.startSec), 0);
  const clipTotal = isLive || mode === "auto" ? clipCount : Math.max(1, addedRanges.length);
  const previewDuration = isLive || mode === "auto" ? clipLength : Math.max(5, Math.round(rangeLen) || 30);

  // Uploaded file: duration + a real frame for the boxes.
  useEffect(() => {
    if (!file) {
      setFileDuration(null);
      setFileFrame(null);
      return;
    }
    boxesTouchedRef.current = false;
    layoutTouchedRef.current = false;
    detectionKeyRef.current = null;
    setDetection(EMPTY_DETECTION);
    setLayoutSettings((prev) =>
      withBoxes(prev, DEFAULT_LAYOUT_SETTINGS.gameBox, DEFAULT_LAYOUT_SETTINGS.camBox),
    );
    const objectUrl = URL.createObjectURL(file);
    setFileVideoUrl(objectUrl);
    const video = document.createElement("video");
    video.preload = "metadata";
    video.muted = true;
    video.onloadedmetadata = () => {
      const dur = Number.isFinite(video.duration) ? Math.round(video.duration) : null;
      setFileDuration(dur);
      video.currentTime = Math.min(5, (dur ?? 10) / 4);
    };
    video.onseeked = () => {
      try {
        const canvas = document.createElement("canvas");
        canvas.width = 854;
        canvas.height = Math.round((854 * video.videoHeight) / Math.max(1, video.videoWidth));
        canvas.getContext("2d")?.drawImage(video, 0, 0, canvas.width, canvas.height);
        setFileFrame(canvas.toDataURL("image/jpeg", 0.82));
      } catch {
        setFileFrame(null);
      }
    };
    video.src = objectUrl;
    return () => {
      setFileVideoUrl(null);
      URL.revokeObjectURL(objectUrl);
    };
  }, [file]);

  // Staged probe: fast title first, then full details + frame in parallel.
  useEffect(() => {
    if (file || !parsed.ok) {
      if (!file) setProbe(EMPTY_PROBE);
      return;
    }
    const token = ++probeToken.current;
    const started = Date.now();
    boxesTouchedRef.current = false;
    layoutTouchedRef.current = false;
    detectionKeyRef.current = null;
    setDetection(EMPTY_DETECTION);
    setLayoutFrame({ key: "", url: null, atSec: null, status: "idle" });
    setLayoutSettings((prev) =>
      withBoxes(prev, DEFAULT_LAYOUT_SETTINGS.gameBox, DEFAULT_LAYOUT_SETTINGS.camBox),
    );
    setProbe({ ...EMPTY_PROBE, status: "loading" });
    setProbeElapsed(0);
    const timer = setInterval(() => {
      if (probeToken.current === token)
        setProbeElapsed(Math.floor((Date.now() - started) / 1000));
    }, 500);
    const target = parsed.normalizedUrl;
    const debounce = setTimeout(() => {
      void api
        .probeMetaFast({ url: target })
        .then((meta) => {
          if (probeToken.current !== token || !meta.ok) return;
          setProbe((p) => ({
            ...p,
            title: meta.title ?? p.title,
            author: meta.author ?? p.author,
            thumbnailUrl: meta.thumbnailBase64
              ? `data:${meta.thumbnailMimeType ?? "image/jpeg"};base64,${meta.thumbnailBase64}`
              : p.thumbnailUrl,
            linkCheckedSec: p.linkCheckedSec ?? Math.max(1, Math.round((Date.now() - started) / 1000)),
          }));
        })
        .catch(() => undefined);
      void api
        .probeSource({ url: target })
        .then((res) => {
          if (probeToken.current !== token) return;
          clearInterval(timer);
          if (!res.ok) {
            setProbe((p) => ({
              ...p,
              status: p.title ? "done" : "error",
              error: res.error,
              linkCheckedSec: p.linkCheckedSec ?? Math.max(1, Math.round((Date.now() - started) / 1000)),
            }));
            return;
          }
          setProbe((p) => ({
            status: "done",
            title: res.title ?? p.title,
            author: res.uploader ?? p.author,
            durationSec: res.durationSec,
            isLive: res.isLive,
            viewers: res.viewers,
            thumbnailUrl: res.thumbnailBase64
              ? `data:${res.thumbnailMimeType ?? "image/jpeg"};base64,${res.thumbnailBase64}`
              : p.thumbnailUrl,
            frameUrl: res.frameBase64 ? `data:image/jpeg;base64,${res.frameBase64}` : null,
            frameAtSec: res.frameAtSec,
            error: null,
            linkCheckedSec: p.linkCheckedSec ?? Math.max(1, Math.round((Date.now() - started) / 1000)),
            frameSec: Math.max(1, Math.round((Date.now() - started) / 1000)),
          }));
        })
        .catch(() => {
          if (probeToken.current !== token) return;
          clearInterval(timer);
          setProbe((p) => ({
            ...p,
            status: p.title ? "done" : "error",
            error: "The link check timed out. You can still continue — details load while clips are made.",
          }));
        });
    }, 120);
    return () => {
      clearTimeout(debounce);
      clearInterval(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [parsed.ok ? parsed.normalizedUrl : "", file]);

  const runDetection = async (frameDataUrl: string, force = false) => {
    const key = frameDataUrl.slice(0, 120) + frameDataUrl.length;
    if (!force && detectionKeyRef.current === key) return;
    detectionKeyRef.current = key;
    setDetection((d) => ({ ...d, status: "loading", note: null }));
    try {
      const res = await api.detectLayout({
        frameBase64: frameDataUrl.replace(/^data:[^;]+;base64,/, ""),
        mimeType: "image/jpeg",
        title: (file ? file.name : probe.title) ?? undefined,
      });
      if (detectionKeyRef.current !== key) return;
      const applied = !boxesTouchedRef.current;
      setDetection({
        status: res.faceFound ? "done" : res.ok ? "notfound" : "error",
        note: res.note,
        gameBox: res.gameBox,
        camBox: res.camBox,
        suggestedLayout: (LAYOUTS.some((l) => l.value === res.suggestedLayout)
          ? res.suggestedLayout
          : null) as Layout | null,
        confidence: res.confidence,
        applied,
      });
      if (applied) {
        setLayoutSettings((prev) => withBoxes(prev, res.gameBox, res.camBox));
        if (
          res.suggestedLayout &&
          !layoutTouchedRef.current &&
          LAYOUTS.some((l) => l.value === res.suggestedLayout)
        ) {
          setLayout(res.suggestedLayout as Layout);
        }
      }
    } catch {
      if (detectionKeyRef.current !== key) return;
      setDetection({
        ...EMPTY_DETECTION,
        status: "error",
        note: "Auto-detect could not run on this frame. Drag the GAME and CAM boxes to place them.",
      });
    }
  };

  // Auto-detect face + gameplay as soon as a real frame is available,
  // and again on the sharp frame at the picked moment when it lands
  // (runDetection dedupes by frame content and never overrides boxes
  // the user already dragged).
  useEffect(() => {
    if (
      detectionFrameUrl &&
      (sharpFrameUrl ||
        realFrameUrl ||
        detection.status === "idle" ||
        detection.status === "error")
    ) {
      void runDetection(detectionFrameUrl);
    } else if (!file && probe.status === "done" && probe.thumbnailUrl && !detectionFrameUrl) {
      setDetection((d) =>
        d.status === "idle"
          ? {
              ...EMPTY_DETECTION,
              status: "error",
              note: "A real frame could not be pulled from this video, so auto-detect is off and the boxes sit on the thumbnail. Drag them to place them.",
            }
          : d,
      );
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [detectionFrameUrl, realFrameUrl, detection.status, file, probe.status, probe.thumbnailUrl]);

  const resetToAuto = () => {
    if (detection.gameBox && detection.camBox) {
      boxesTouchedRef.current = false;
      setLayoutSettings((prev) =>
        withBoxes(prev, detection.gameBox!, detection.camBox!),
      );
      setDetection((d) => ({ ...d, applied: true }));
      showNotice("Boxes reset to the auto-detected positions.");
    } else if (detectionFrameUrl) {
      boxesTouchedRef.current = false;
      void runDetection(detectionFrameUrl, true);
    } else {
      showNotice("No frame to auto-detect from yet. Drag the boxes to place them.");
    }
  };

  const handleLayoutSettings = (next: LayoutSettings) => {
    if (
      JSON.stringify(next.gameBox) !== JSON.stringify(layoutSettings.gameBox) ||
      JSON.stringify(next.camBox) !== JSON.stringify(layoutSettings.camBox)
    ) {
      boxesTouchedRef.current = true;
    }
    setLayoutSettings(next);
  };

  const pickLayout = (next: Layout) => {
    layoutTouchedRef.current = true;
    setLayout(next);
  };

  useEffect(() => {
    if (editingTime !== "start") setStartText(fmtTime(Math.round(rangeStart)));
  }, [rangeStart, editingTime]);
  useEffect(() => {
    if (editingTime !== "end") setEndText(fmtTime(Math.round(rangeEnd)));
  }, [rangeEnd, editingTime]);

  const manualTimeError =
    timeInputError(momentText) ??
    timeInputError(startText) ??
    timeInputError(endText) ??
    (windowStart !== null && rangeEnd <= rangeStart
      ? "End time must be after start time."
      : windowStart !== null && durationSec && rangeEnd > durationSec
        ? `End time is past the end of this video (${fmtTime(durationSec)}).`
        : windowStart !== null && durationSec && rangeStart >= durationSec
          ? `Start time is past the end of this video (${fmtTime(durationSec)}).`
          : null);

  // Sharp frame at the picked moment for the layout editor. Prefetched
  // while the moment is typed, so Step 3 opens with the real gameplay
  // shot already in place. Cached per link+second.
  const loadLayoutFrame = (atSecRaw: number, force = false) => {
    if (file || isLive || !parsed.ok) return;
    const atSec = Math.max(0, Math.floor(atSecRaw));
    const key = `${parsed.normalizedUrl}|${atSec}`;
    const hit = layoutFrameCacheRef.current.get(key);
    if (hit && !force) {
      setLayoutFrame({ key, url: hit, atSec, status: "ready" });
      return;
    }
    if (!force && layoutFrame.key === key && layoutFrame.status === "loading") return;
    const token = ++layoutFrameTokenRef.current;
    setLayoutFrame((prev) => ({
      key,
      url: prev.key === key ? prev.url : prev.url,
      atSec: prev.key === key ? prev.atSec : prev.atSec,
      status: "loading",
    }));
    void api
      .getLayoutFrame({ url: parsed.normalizedUrl, atSec })
      .then((res) => {
        if (layoutFrameTokenRef.current !== token) return;
        if (res.ok && res.frameBase64) {
          const url = `data:image/jpeg;base64,${res.frameBase64}`;
          layoutFrameCacheRef.current.set(key, url);
          setLayoutFrame({ key, url, atSec: res.atSec, status: "ready" });
        } else {
          setLayoutFrame((prev) => ({ ...prev, key, status: "error" }));
        }
      })
      .catch(() => {
        if (layoutFrameTokenRef.current !== token) return;
        setLayoutFrame((prev) => ({ ...prev, key, status: "error" }));
      });
  };

  // Real preview loader: builds (or reuses) a playable MP4 of the first
  // 15 seconds from the picked start. Longer previews took 19-22s to
  // load on the phone; 15s at 360p plays in seconds and loops. Keyed by start
  // second only, so dragging the end edge never reloads the preview.
  const loadPreview = (start: number, end: number, force = false) => {
    const s = Math.max(0, Math.floor(start));
    const e = Math.min(Math.ceil(end), s + 15);
    if (e - s < 2) return;
    if (file) {
      if (fileVideoUrl) {
        setPreview({
          key: `file|${s}|${e}`, url: fileVideoUrl, status: "ready",
          error: null, startSec: s, endSec: e, elapsed: 0,
        });
      }
      return;
    }
    if (!parsed.ok) return;
    const key = `${parsed.normalizedUrl}|${s}`;
    const hit = previewCacheRef.current.get(key);
    if (hit && !force) {
      if (preview.key !== key || preview.status !== "ready") {
        setPreview({
          key, url: hit, status: "ready", error: null,
          startSec: s, endSec: e, elapsed: 0,
        });
      }
      return;
    }
    if (
      !force &&
      preview.key === key &&
      (preview.status === "loading" || preview.status === "ready")
    )
      return;
    const token = ++previewTokenRef.current;
    const started = Date.now();
    setPreview((p) => ({
      key, url: p.key === key ? p.url : null, status: "loading",
      error: null, startSec: s, endSec: e, elapsed: 0,
    }));
    const timer = setInterval(() => {
      if (previewTokenRef.current === token)
        setPreview((p) =>
          p.key === key && p.status === "loading"
            ? { ...p, elapsed: Math.floor((Date.now() - started) / 1000) }
            : p,
        );
    }, 500);
    void api
      .getPreviewSegment({ url: parsed.normalizedUrl, startSec: s, endSec: e })
      .then((res) => {
        if (previewTokenRef.current !== token) return;
        if (res.ok && res.videoUrl) {
          previewCacheRef.current.set(key, res.videoUrl);
          setPreview({
            key, url: res.videoUrl, status: "ready", error: null,
            startSec: s, endSec: res.previewEndSec, elapsed: 0,
          });
        } else {
          const retries = previewRetryRef.current.get(key) ?? 0;
          if (retries < 1) {
            previewRetryRef.current.set(key, retries + 1);
            loadPreview(s, e, true);
            return;
          }
          setPreview({
            key, url: null, status: "error",
            error: res.error ?? "Preview could not be loaded.",
            startSec: s, endSec: e, elapsed: 0,
          });
        }
      })
      .catch(() => {
        if (previewTokenRef.current !== token) return;
        const retries = previewRetryRef.current.get(key) ?? 0;
        if (retries < 1) {
          previewRetryRef.current.set(key, retries + 1);
          loadPreview(s, e, true);
          return;
        }
        setPreview({
          key, url: null, status: "error",
          error: "Preview timed out. Check your connection and tap Retry.",
          startSec: s, endSec: e, elapsed: 0,
        });
      })
      .finally(() => clearInterval(timer));
  };

  // When the picked range settles, load its preview (debounced so dragging
  // the edges does not spam requests).
  useEffect(() => {
    if (step !== 2 || mode !== "manual" || isLive || windowStart === null) return;
    const t = setTimeout(() => loadPreview(rangeStart, rangeEnd), 250);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [step, mode, isLive, windowStart, rangeStart, file, fileVideoUrl]);

  // Keep the sharp layout frame at the clip start as the user adjusts.
  useEffect(() => {
    if (mode !== "manual" || isLive || file || windowStart === null) return;
    if (step !== 2 && step !== 3) return;
    const t = setTimeout(() => loadLayoutFrame(rangeStart), step === 3 ? 0 : 350);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [step, mode, isLive, file, windowStart, rangeStart]);

  // Autoplay the preview (muted, inline) as soon as it is ready.
  useEffect(() => {
    const v = previewVideoRef.current;
    if (!v || preview.status !== "ready" || !preview.url) return;
    v.muted = muted;
    if (file) v.currentTime = preview.startSec;
    void v.play().catch(() => setPlaying(false));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [preview.url, preview.key, preview.status]);

  // Prefetch while the user is still typing the moment time, so tapping
  // "Load this part" shows a playing preview instead of a wait.
  useEffect(() => {
    if (step !== 2 || mode !== "manual" || isLive || file || !parsed.ok) return;
    const ts = parseTimeInput(momentText);
    if (ts === null || (durationSec && ts >= durationSec)) return;
    const t = setTimeout(() => {
      loadPreview(ts, ts + 15);
      loadLayoutFrame(ts);
      const winSec = windowMin * 60;
      const start = Math.max(0, Math.round(ts - winSec / 2));
      const framesKey = `${parsed.normalizedUrl}|${start}|${winSec}`;
      if (!framesCacheRef.current.has(framesKey)) {
        void api
          .getFilmstrip({ url: parsed.normalizedUrl, startSec: start, windowSec: winSec })
          .then((res) => {
            if (res.ok) framesCacheRef.current.set(framesKey, res.frames);
          })
          .catch(() => undefined);
      }
    }, 350);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [momentText, step, mode, isLive, file, parsed.ok ? parsed.normalizedUrl : "", windowMin, durationSec]);

  const togglePreviewPlay = () => {
    const v = previewVideoRef.current;
    if (preview.status !== "ready" || !v) {
      loadPreview(rangeStart, rangeEnd, preview.status === "error");
      return;
    }
    if (v.paused) void v.play().catch(() => setPlaying(false));
    else v.pause();
  };

  const create = useMutation({
    mutationFn: async () => {
      const ranges =
        !isLive && mode === "manual"
          ? addedRanges.length > 0
            ? addedRanges
            : [{ startSec: Math.round(rangeStart), endSec: Math.round(rangeEnd) }]
          : undefined;
      const settings = {
        mode: ranges ? ("manual" as const) : ("auto" as const),
        clipLengthSec: clipLength,
        clipCount,
        ranges,
        liveBackSec: isLive ? liveBackSec : 0,
        captionLang,
        layout,
        layoutSettings: JSON.stringify(layoutSettings),
        captions,
        captionTemplate,
        captionSettings: JSON.stringify(captionSettings),
        quality,
        hookTitle: hook.trim() ? hook.trim() : undefined,
        hookStyle: hookStyle as "banner" | "lime" | "minimal" | "none",
        hookTemplate: hookStyle === "none" ? null : hookTemplate,
        hookSettings: hookStyle === "none" ? null : JSON.stringify(hookSettings),
        watermark: watermark.trim() ? watermark.trim() : undefined,
        progressBar,
        normalizeAudio,
        audioMode,
        audioSettings: JSON.stringify(audioSettings),
        dubScript:
          audioMode !== "original" &&
          dubLines.length > 0 &&
          dubScriptFor ===
            `${audioMode}|${ranges?.[0]?.startSec ?? Math.round(rangeStart)}|${ranges?.[0]?.endSec ?? Math.round(rangeEnd)}`
            ? JSON.stringify(dubLines)
            : undefined,
        punchZoom,
      };
      if (file) {
        const { dataBase64, mimeType } = await fileToBase64(file);
        uploadBase64Ref.current = dataBase64;
        return api.createUploadJob({
          fileName: file.name,
          mimeType: mimeType || file.type,
          videoBase64: dataBase64,
          ...settings,
        });
      }
      return api.createJob({
        url: parsed.ok ? parsed.normalizedUrl : url.trim(),
        knownTitle: probe.title ?? undefined,
        knownDurationSec: probe.durationSec ?? undefined,
        ...settings,
      });
    },
    onSuccess: (data) => {
      queryClient.invalidateQueries({ queryKey: ["jobs"] });
      queryClient.invalidateQueries({ queryKey: ["clips"] });
      if (data.ok && data.jobId) {
        showNotice(
          isLive
            ? "Capturing the live moment now. Your clip appears in My clips as soon as it is ready."
            : "Job created. Your first clip is being made now.",
        );
        onCreated(data.jobId, uploadBase64Ref.current ?? undefined);
      } else {
        setFormError(data.error ?? "Something went wrong. Please try again.");
        setStep(1);
      }
    },
    onError: (e) =>
      setFormError(e instanceof Error ? e.message : "The job could not be created. Please try again."),
  });

  const validateStep1 = (): boolean => {
    setFormError(null);
    if (file) return true;
    if (!parsed.ok) {
      setFormError(parsed.error);
      urlInputRef.current?.focus();
      return false;
    }
    return true;
  };

  const applyLinkText = (text: string) => {
    const candidate = extractLinkCandidate(text);
    setUrl(candidate ?? text.trim());
    setFile(null);
    setFormError(null);
    setPasteHint(false);
  };

  const validateStep2 = (): boolean => {
    setFormError(null);
    if (isLive || mode === "auto") return true;
    const ranges =
      addedRanges.length > 0
        ? addedRanges
        : [{ startSec: Math.round(rangeStart), endSec: Math.round(rangeEnd) }];
    if (manualTimeError) {
      setFormError(manualTimeError);
      return false;
    }
    for (const r of ranges) {
      if (r.endSec <= r.startSec) {
        setFormError("End time must be after start time.");
        return false;
      }
      if (r.endSec - r.startSec < 5 || r.endSec - r.startSec > 180) {
        setFormError(
          `Clip length is ${r.endSec - r.startSec}s. Keep each clip between 5 seconds and 3 minutes — adjust the start or end time.`,
        );
        return false;
      }
      if (durationSec && r.endSec > durationSec) {
        setFormError(
          `End time ${fmtTime(r.endSec)} is past the end of this video (${fmtTime(durationSec)}). Pick an earlier end time.`,
        );
        return false;
      }
    }
    return true;
  };

  const pasteFromClipboard = async () => {
    const fallback = () => {
      setPasteHint(true);
      urlInputRef.current?.focus();
    };
    if (!navigator.clipboard?.readText) {
      fallback();
      return;
    }
    try {
      const text = await navigator.clipboard.readText();
      if (text.trim()) applyLinkText(text);
      else {
        fallback();
        showNotice("Your clipboard is empty. Copy a link first.");
      }
    } catch {
      fallback();
    }
  };

  const onPickFile = (picked: File | undefined) => {
    if (!picked) return;
    if (!picked.type.startsWith("video/")) {
      setFormError("Please choose a video file.");
      return;
    }
    if (picked.size > 60 * 1024 * 1024) {
      setFormError("This video is larger than 60MB. Choose a smaller file or paste a link.");
      return;
    }
    setFile(picked);
    setFormError(null);
  };

  const loadWindow = async (
    centerSec: number,
    winMin: 5 | 10,
    keep?: { startSec: number; lenSec: number },
  ) => {
    const winSec = winMin * 60;
    const start = Math.max(0, Math.round(centerSec - winSec / 2));
    const rangeS = keep ? keep.startSec : centerSec;
    const rangeE = rangeS + (keep ? keep.lenSec : 30);
    setWindowStart(start);
    setRangeStart(rangeS);
    setRangeEnd(rangeE);
    setPlayhead(rangeS);
    // Start the playable preview + sharp layout frame in parallel with
    // the filmstrip, so nothing waits on anything else.
    loadPreview(rangeS, rangeS + 15);
    loadLayoutFrame(rangeS);
    if (file || !parsed.ok) {
      setFrames([]);
      return;
    }
    const framesKey = `${parsed.normalizedUrl}|${start}|${winSec}`;
    const cachedFrames = framesCacheRef.current.get(framesKey);
    if (cachedFrames) {
      setFrames(cachedFrames);
      setFramesLoading(false);
      setFramesError(null);
      return;
    }
    setFramesLoading(true);
    setFramesError(null);
    try {
      const res = await api.getFilmstrip({
        url: parsed.normalizedUrl,
        startSec: start,
        windowSec: winSec,
      });
      if (res.ok) {
        framesCacheRef.current.set(framesKey, res.frames);
        setFrames(res.frames);
      }
      else {
        setFrames([]);
        setFramesError(res.error ?? "Preview frames could not be loaded. You can still set times below.");
      }
    } catch {
      setFrames([]);
      setFramesError("Preview frames timed out. You can still set the clip range below.");
    } finally {
      setFramesLoading(false);
    }
  };

  // Auto-load the moment once typing settles: the preview/filmstrip
  // build takes seconds on a throttled link, so start it without
  // waiting for the "Load this part" tap (the tap still works).
  const lastAutoMomentRef = useRef<string>("");
  useEffect(() => {
    if (step !== 2 || mode !== "manual" || isLive || file || !parsed.ok) return;
    const ts = parseTimeInput(momentText);
    if (ts === null || (durationSec && ts >= durationSec)) return;
    const key = `${parsed.normalizedUrl}|${ts}|${windowMin}`;
    if (lastAutoMomentRef.current === key) return;
    const t = setTimeout(() => {
      lastAutoMomentRef.current = key;
      void loadWindow(ts, windowMin);
    }, 1200);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [momentText, step, mode, isLive, file, parsed.ok ? parsed.normalizedUrl : "", windowMin, durationSec]);

  const stripTimeAt = (clientX: number): number | null => {
    const rect = stripRef.current?.getBoundingClientRect();
    if (!rect || windowStart === null) return null;
    const frac = Math.min(1, Math.max(0, (clientX - rect.left) / rect.width));
    return windowStart + frac * windowMin * 60;
  };
  const stripMove = (clientX: number) => {
    const t = stripTimeAt(clientX);
    if (t === null || !stripDrag.current) return;
    setPlayhead(t);
    if (stripDrag.current === "start") setRangeStart(Math.min(t, rangeEnd - 5));
    else if (stripDrag.current === "end") setRangeEnd(Math.max(t, rangeStart + 5));
    else {
      const len = rangeEnd - rangeStart;
      const start = Math.max(windowStart ?? 0, t - len / 2);
      setRangeStart(start);
      setRangeEnd(start + len);
    }
  };

  const streamSummary = file
    ? file.name
    : probe.title ?? (parsed.ok ? `${parsed.label} · ${parsed.idLabel}` : url);
  const qualityLabel =
    quality === "hd" ? "Best · 1080x1920" : quality === "data" ? "Save data · 720x1280" : "Standard · 720x1280";

  const summaryRow = (
    label: string,
    value: string,
    targetStep: 1 | 2,
    aria: string,
  ) => (
    <button
      type="button"
      aria-label={aria}
      onClick={() => setStep(targetStep)}
      className="mt-3 flex w-full items-center gap-3 rounded-3xl bg-[var(--surface)] px-4 py-3.5 text-left active:scale-[0.99]"
    >
      <span className="font-mono text-[11px] uppercase tracking-[0.22em] text-[var(--dim)]">{label}</span>
      <span className="min-w-0 flex-1 truncate text-sm font-bold">{value}</span>
      <Pencil className="h-4 w-4 shrink-0 text-[var(--dim)]" aria-hidden />
    </button>
  );

  return (
    <div className="mx-auto w-full max-w-[560px] px-4 pb-48 pt-2">
      <StepHeader step={step} />

      {step > 1 && (
        <button
          type="button"
          onClick={() => setStep((s) => (s === 3 ? 2 : 1))}
          className="mt-4 inline-flex items-center gap-1.5 rounded-full bg-[var(--surface)] px-3.5 py-2 text-sm font-bold active:scale-95"
        >
          <ArrowLeft className="h-4 w-4" aria-hidden /> Back
        </button>
      )}

      {step === 1 && (
        <section className="mt-6 rounded-[20px] bg-[var(--surface)] p-5">
          <div className="flex items-center justify-between gap-3">
            <MonoLabel>01 · Paste a stream link</MonoLabel>
            <button
              type="button"
              aria-expanded={helpOpen}
              onClick={() => setHelpOpen((o) => !o)}
              className="inline-flex items-center gap-1.5 font-mono text-[11px] uppercase tracking-[0.22em] text-[var(--dim)] active:scale-95"
            >
              <Info className="h-4 w-4" aria-hidden /> Help
            </button>
          </div>
          {helpOpen && (
            <div className="mt-3 rounded-2xl bg-[var(--bg)] p-4 text-sm leading-relaxed text-[var(--dim)]">
              <p><strong className="text-[var(--text)]">Which links work?</strong> YouTube videos, live streams and Shorts, Twitch VODs and streams, and Kick streams and VODs. In the app, tap Share, then Copy link, then long-press the box here and tap Paste. Extra words around the link are fine.</p>
              <p className="mt-2"><strong className="text-[var(--text)]">Still live?</strong> No problem — the latest moment is captured straight from the live feed. You do not need to wait for the replay or VOD. Private or sign-in-only videos will not work.</p>
              <p className="mt-2">Have the video on your phone? Use <strong className="text-[var(--text)]">From phone</strong> below (up to 60MB).</p>
            </div>
          )}
          <div className="mt-4 flex items-stretch gap-2.5">
            <div
              className={`flex min-w-0 flex-1 items-center gap-2 rounded-2xl border-2 bg-black/40 px-3.5 ${
                parsed.ok && !file
                  ? "border-[var(--accent)]"
                  : url.trim() && !file
                    ? "border-[var(--alert)]/70"
                    : "border-[var(--border)] focus-within:border-[var(--accent)]"
              }`}
            >
              <Link2 className="h-5 w-5 shrink-0 text-[var(--dim)]" aria-hidden />
              <input
                {...FIELDS.createJob.url}
                ref={urlInputRef}
                aria-label="YouTube, Twitch or Kick stream link"
                inputMode="url"
                autoCapitalize="off"
                autoCorrect="off"
                placeholder="Paste a YouTube, Twitch or Kick link"
                value={url}
                onChange={(e) => {
                  const value = e.target.value;
                  const candidate = /\s/.test(value.trim())
                    ? extractLinkCandidate(value)
                    : null;
                  setUrl(candidate ?? value);
                  if (value.trim()) setFile(null);
                  setFormError(null);
                  setPasteHint(false);
                }}
                onPaste={(e) => {
                  const text = e.clipboardData.getData("text");
                  if (text.trim()) {
                    e.preventDefault();
                    applyLinkText(text);
                  }
                }}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && validateStep1()) setStep(2);
                }}
                className="min-w-0 flex-1 bg-transparent py-3.5 text-base outline-none placeholder:text-[var(--dim)]/70"
              />
              {url && (
                <button
                  type="button"
                  aria-label="Clear link"
                  onClick={() => setUrl("")}
                  className="shrink-0 rounded-full p-1 text-[var(--dim)] active:scale-90"
                >
                  <X className="h-5 w-5" aria-hidden />
                </button>
              )}
            </div>
            <button
              type="button"
              onClick={pasteFromClipboard}
              className="shrink-0 rounded-2xl bg-[var(--surface-2)] px-5 font-[family-name:var(--font-display)] text-base font-bold active:scale-95"
            >
              Paste
            </button>
          </div>

          {parsed.ok && !file && probe.status !== "idle" ? (
            <div className="mt-4 rounded-3xl bg-[var(--bg)] p-4" aria-live="polite">
              <div className="flex items-center justify-between gap-3">
                <MonoLabel>{probe.status === "loading" ? "Loading your stream" : "Stream ready"}</MonoLabel>
                {probe.status === "loading" && (
                  <button
                    type="button"
                    onClick={() => {
                      probeToken.current += 1;
                      setProbe((p) => ({ ...p, status: "done" }));
                    }}
                    className="text-sm font-extrabold text-[var(--alert)] active:scale-95"
                  >
                    Cancel
                  </button>
                )}
              </div>
              {(probe.thumbnailUrl || probe.frameUrl) && (
                <figure className="mt-4">
                  <div className="relative aspect-video w-full overflow-hidden rounded-3xl border border-[var(--border)] bg-black">
                    <img
                      src={probe.thumbnailUrl ?? probe.frameUrl ?? undefined}
                      alt={
                        probe.thumbnailUrl
                          ? `Full thumbnail of ${probe.title ?? "this video"}`
                          : `Frame from ${probe.title ?? "this video"}`
                      }
                      className="absolute inset-0 h-full w-full object-contain"
                    />
                    <span className="absolute left-3 top-3 rounded-md bg-black/70 px-2 py-1 font-mono text-[11px] font-extrabold text-white">
                      {probe.isLive ? "LIVE" : "VIDEO"}
                      {probe.durationSec ? ` · ${fmtTime(probe.durationSec)}` : ""}
                    </span>
                    {probe.viewers !== null && (
                      <span className="absolute bottom-3 right-3 rounded-md bg-black/70 px-2 py-1 font-mono text-[11px] font-bold text-white">
                        {fmtViewers(probe.viewers)}
                      </span>
                    )}
                  </div>
                  {probe.title && (
                    <figcaption className="mt-3">
                      <span className="block font-[family-name:var(--font-display)] text-base font-extrabold leading-snug">
                        {probe.title}
                      </span>
                      {probe.author && (
                        <span className="mt-0.5 block text-sm font-semibold text-[var(--dim)]">
                          {probe.author}
                          {probe.durationSec ? ` · ${fmtTime(probe.durationSec)}` : ""}
                        </span>
                      )}
                    </figcaption>
                  )}
                </figure>
              )}
              {!probe.thumbnailUrl && !probe.frameUrl && probe.title && (
                <p className="mt-3 flex flex-wrap items-center gap-2 text-sm">
                  <span className="rounded-md border border-[var(--border)] px-2 py-0.5 font-mono text-[11px] font-bold">
                    {probe.isLive ? "LIVE" : "VIDEO"}
                    {probe.durationSec ? ` · ${fmtTime(probe.durationSec)}` : ""}
                  </span>
                  <span className="min-w-0 font-bold">{probe.title}</span>
                </p>
              )}
              <div className="mt-4 space-y-4">
                <div className="flex items-start gap-3">
                  <span className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-full ${probe.linkCheckedSec !== null ? "bg-[var(--accent)] text-white" : "border border-[var(--border)] text-[var(--dim)]"}`}>
                    {probe.linkCheckedSec !== null ? <Check className="h-5 w-5" aria-hidden /> : <Loader2 className="h-5 w-5 animate-spin" aria-hidden />}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="flex items-baseline justify-between gap-2">
                      <strong className="font-[family-name:var(--font-display)]">
                        {probe.linkCheckedSec !== null ? "Link checked" : "Checking the link..."}
                      </strong>
                      <span className="font-mono text-xs text-[var(--dim)]">
                        {probe.linkCheckedSec !== null ? `${probe.linkCheckedSec}s` : `${probeElapsed}s`}
                      </span>
                    </span>
                    <span className="mt-0.5 block text-sm text-[var(--dim)]">
                      {probe.title
                        ? `${probe.isLive ? "Live now" : "Video"}${probe.durationSec ? ` · ${fmtTime(probe.durationSec)}` : ""} ${probe.title}`
                        : "Reading the stream's details"}
                    </span>
                  </span>
                </div>
                <div className="flex items-start gap-3">
                  <span className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-full ${probe.status === "done" ? "bg-[var(--accent)] text-white" : "border border-[var(--border)] text-[var(--dim)]"}`}>
                    {probe.status === "done" ? <Check className="h-5 w-5" aria-hidden /> : <span className="text-sm font-extrabold">2</span>}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="flex items-baseline justify-between gap-2">
                      <strong className="font-[family-name:var(--font-display)]">
                        {probe.status === "done"
                          ? probe.frameUrl
                            ? "Frame ready"
                            : "Details ready"
                          : "Getting a frame from the stream..."}
                      </strong>
                      {probe.frameSec !== null && (
                        <span className="font-mono text-xs text-[var(--dim)]">{probe.frameSec}s</span>
                      )}
                    </span>
                    <span className="mt-0.5 block text-sm text-[var(--dim)]">
                      {detection.status === "loading"
                        ? "Auto-detecting the facecam and gameplay..."
                        : detection.status === "done"
                          ? "Facecam and gameplay auto-detected — boxes are already placed"
                          : detection.status === "notfound"
                            ? "No facecam found — CAM box placed in the corner for you"
                            : "So the facecam and gameplay can be auto-detected"}
                    </span>
                  </span>
                </div>
              </div>
              <div className="mt-4 h-1.5 overflow-hidden rounded-full bg-[var(--surface-2)]" aria-hidden>
                <div
                  className="h-full rounded-full bg-[var(--accent)] transition-all duration-500"
                  style={{ width: probe.status === "done" ? "100%" : probe.linkCheckedSec !== null ? "62%" : "28%" }}
                />
              </div>
              <p className="mt-3 text-sm text-[var(--dim)]">
                {probe.status === "loading"
                  ? "Usually 5-20s. You can tap Continue now — the options open as soon as your stream is ready."
                  : probe.isLive
                    ? "This stream is live. The latest moment will be captured directly — no waiting for the replay."
                    : "Tap Continue to pick your clips."}
              </p>
              {probe.error && (
                <p className="mt-2 flex items-start gap-2 text-sm font-semibold text-[var(--alert)]">
                  <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden /> {probe.error}
                </p>
              )}
            </div>
          ) : (
            <div className="mt-3 min-h-6 text-sm" aria-live="polite">
              {url.trim() && !file && !parsed.ok ? (
                <p className="flex items-start gap-2 font-medium text-[var(--alert)]">
                  <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
                  {parsed.error}
                </p>
              ) : (
                <p className="text-[var(--dim)]">
                  Live or ended streams from YouTube, Twitch or Kick. Paste a link and
                  the stream loads right away — live streams clip immediately.
                </p>
              )}
            </div>
          )}
          {pasteHint && (
            <p
              role="status"
              className="mt-3 flex items-start gap-2 rounded-2xl bg-[var(--accent)]/15 px-4 py-3 text-sm font-semibold text-[var(--accent)]"
            >
              <Info className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
              The Paste button is not allowed here. Long-press inside the box above and
              tap Paste, or type the link.
            </p>
          )}

          <div className="my-5 flex items-center gap-4" aria-hidden>
            <span className="h-px flex-1 bg-[var(--border)]" />
            <span className="font-mono text-xs uppercase tracking-[0.3em] text-[var(--dim)]">Or</span>
            <span className="h-px flex-1 bg-[var(--border)]" />
          </div>

          <input
            ref={fileInputRef}
            type="file"
            accept="video/*"
            aria-label="Choose a video from your phone"
            className="hidden"
            onChange={(e) => {
              onPickFile(e.target.files?.[0]);
              e.target.value = "";
            }}
          />
          {file ? (
            <div className="rounded-3xl bg-[var(--surface-2)] p-4">
              {fileFrame && (
                <img
                  src={fileFrame}
                  alt={`Frame from ${file.name}`}
                  className="mb-4 aspect-video w-full rounded-2xl border border-[var(--border)] bg-black object-contain"
                />
              )}
              <div className="flex items-center gap-4">
              <span className="flex h-14 w-14 shrink-0 items-center justify-center rounded-full bg-[#12315e]">
                <Film className="h-7 w-7 text-[var(--accent)]" aria-hidden />
              </span>
              <div className="min-w-0 flex-1">
                <p className="truncate font-[family-name:var(--font-display)] text-base font-bold">{file.name}</p>
                <p className="mt-0.5 text-sm text-[var(--dim)]">
                  {(file.size / 1024 / 1024).toFixed(1)} MB
                  {fileDuration ? ` · ${fmtTime(fileDuration)} long` : ""}
                </p>
              </div>
              <button
                type="button"
                aria-label="Remove selected video"
                onClick={() => setFile(null)}
                className="shrink-0 rounded-full bg-[var(--bg)] p-2.5 text-[var(--dim)] active:scale-90"
              >
                <X className="h-5 w-5" aria-hidden />
              </button>
              </div>
            </div>
          ) : (
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="flex w-full items-center gap-4 rounded-3xl bg-[var(--surface-2)] p-4 text-left active:scale-[0.99]"
            >
              <span className="flex h-14 w-14 shrink-0 items-center justify-center rounded-full bg-[#12315e]">
                <Film className="h-7 w-7 text-[var(--accent)]" aria-hidden />
              </span>
              <span className="min-w-0 flex-1">
                <span className="block font-[family-name:var(--font-display)] text-lg font-bold">From phone</span>
                <span className="mt-0.5 block text-sm leading-snug text-[var(--dim)]">
                  Upload any video from your phone to clip
                </span>
              </span>
              <Upload className="h-6 w-6 shrink-0 text-[var(--dim)]" aria-hidden />
            </button>
          )}
        </section>
      )}

      {step === 2 && (
        <div className="mt-2">
          {summaryRow(
            "Stream",
            `${isLive ? "LIVE · " : durationSec ? `VIDEO · ${fmtTime(durationSec)} · ` : ""}${streamSummary}`,
            1,
            "Edit stream link",
          )}
          <section className="mt-3 rounded-[20px] bg-[var(--surface)] p-5">
            <div className="flex items-center justify-between gap-3">
              <MonoLabel>02 · Pick your clips</MonoLabel>
              <span className="inline-flex items-center gap-1.5 font-mono text-[11px] uppercase tracking-[0.22em] text-[var(--dim)]">
                <Info className="h-4 w-4" aria-hidden /> Help
              </span>
            </div>

            {isLive ? (
              <div className="mt-4">
                <h2 className="flex flex-wrap items-center gap-2 font-[family-name:var(--font-display)] text-[22px] font-extrabold">
                  Clip the latest moment
                  <span className="inline-flex items-center gap-1.5 rounded-lg bg-[#ff3b30] px-2.5 py-1 text-xs font-extrabold text-white">
                    <span className="pulse-dot h-2 w-2 rounded-full bg-white" aria-hidden /> LIVE
                  </span>
                </h2>
                <p className="mt-1.5 text-sm leading-relaxed text-[var(--dim)]">
                  This stream is live{durationSec ? ` for ${fmtTime(durationSec)}` : ""}
                  {probe.viewers !== null ? ` · ${fmtViewers(probe.viewers)}` : ""}. Your
                  clip is captured straight from the live feed, ending a few seconds
                  behind the live edge. No waiting for the replay.
                </p>
                <p className="mb-2 mt-5 font-[family-name:var(--font-display)] text-sm font-bold">How far back?</p>
                <div className="flex flex-wrap gap-2" role="group" aria-label="Live window">
                  {[
                    { label: "Latest moment", value: 0 },
                    { label: "1 min ago", value: 60 },
                    { label: "5 min ago", value: 300 },
                    { label: "10 min ago", value: 600 },
                  ].map((opt) => (
                    <button
                      key={opt.value}
                      type="button"
                      aria-pressed={liveBackSec === opt.value}
                      onClick={() => setLiveBackSec(opt.value)}
                      className={`rounded-full px-4 py-2.5 text-sm font-bold active:scale-95 ${
                        liveBackSec === opt.value
                          ? "bg-[var(--accent)] text-white"
                          : "border border-[var(--border)] bg-[var(--bg)] text-[var(--dim)]"
                      }`}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
                <div className="mt-5 grid grid-cols-2 gap-4">
                  <div>
                    <p className="mb-2 font-[family-name:var(--font-display)] text-sm font-bold">Clip length</p>
                    <Segmented
                      ariaLabel="Clip length in seconds"
                      value={String(clipLength)}
                      onChange={(v) => setClipLength(Number(v))}
                      options={[
                        { value: "30", label: "30s" },
                        { value: "45", label: "45s" },
                        { value: "60", label: "60s" },
                      ]}
                    />
                  </div>
                  <div>
                    <p className="mb-2 font-[family-name:var(--font-display)] text-sm font-bold">How many clips?</p>
                    <div className="flex items-center justify-between rounded-2xl bg-[var(--bg)] p-1">
                      <button type="button" aria-label="Fewer clips" disabled={clipCount <= 1} onClick={() => setClipCount((c) => Math.max(1, c - 1))} className="flex h-11 w-11 items-center justify-center rounded-xl bg-[var(--surface-2)] disabled:opacity-35 active:scale-95">
                        <Minus className="h-5 w-5" aria-hidden />
                      </button>
                      <span className="font-[family-name:var(--font-display)] text-xl font-extrabold" aria-label={`${clipCount} clips`}>{clipCount}</span>
                      <button type="button" aria-label="More clips" disabled={clipCount >= 5} onClick={() => setClipCount((c) => Math.min(5, c + 1))} className="flex h-11 w-11 items-center justify-center rounded-xl bg-[var(--surface-2)] disabled:opacity-35 active:scale-95">
                        <Plus className="h-5 w-5" aria-hidden />
                      </button>
                    </div>
                  </div>
                </div>
                <p className="mt-3 text-xs leading-relaxed text-[var(--dim)]">
                  Multiple clips step back through the stream, so each one is a
                  different recent moment.
                </p>
              </div>
            ) : (
              <div className="mt-4">
                <div>
                  <p className="mb-2 font-[family-name:var(--font-display)] text-sm font-bold">How should moments be picked?</p>
                  <Segmented
                    ariaLabel="Clip mode"
                    value={mode}
                    onChange={setMode}
                    options={[
                      { value: "auto", label: "Auto moments", icon: <Sparkles className="h-4 w-4" aria-hidden /> },
                      { value: "manual", label: "Pick moment", icon: <Clock className="h-4 w-4" aria-hidden /> },
                    ]}
                  />
                </div>

                {mode === "auto" ? (
                  <div className="mt-5">
                    <p className="text-sm leading-relaxed text-[var(--dim)]">
                      Auto uses most-replayed data, chapters and caption density to
                      find the strongest moments fast.
                    </p>
                    <div className="mt-4 grid grid-cols-2 gap-4">
                      <div>
                        <p className="mb-2 font-[family-name:var(--font-display)] text-sm font-bold">Clip length</p>
                        <Segmented
                          ariaLabel="Clip length in seconds"
                          value={String(clipLength)}
                          onChange={(v) => setClipLength(Number(v))}
                          options={[
                            { value: "30", label: "30s" },
                            { value: "45", label: "45s" },
                            { value: "60", label: "60s" },
                          ]}
                        />
                      </div>
                      <div>
                        <p className="mb-2 font-[family-name:var(--font-display)] text-sm font-bold">How many clips?</p>
                        <div className="flex items-center justify-between rounded-2xl bg-[var(--bg)] p-1">
                          <button type="button" aria-label="Fewer clips" disabled={clipCount <= 1} onClick={() => setClipCount((c) => Math.max(1, c - 1))} className="flex h-11 w-11 items-center justify-center rounded-xl bg-[var(--surface-2)] disabled:opacity-35 active:scale-95">
                            <Minus className="h-5 w-5" aria-hidden />
                          </button>
                          <span className="font-[family-name:var(--font-display)] text-xl font-extrabold" aria-label={`${clipCount} clips`}>{clipCount}</span>
                          <button type="button" aria-label="More clips" disabled={clipCount >= 5} onClick={() => setClipCount((c) => Math.min(5, c + 1))} className="flex h-11 w-11 items-center justify-center rounded-xl bg-[var(--surface-2)] disabled:opacity-35 active:scale-95">
                            <Plus className="h-5 w-5" aria-hidden />
                          </button>
                        </div>
                      </div>
                    </div>
                  </div>
                ) : (
                  <div className="mt-5">
                    <h2 className="font-[family-name:var(--font-display)] text-[22px] font-extrabold">Where's the moment?</h2>
                    <div className="mt-3">
                      <TimeField
                        label="Moment time"
                        value={momentText}
                        placeholder="11:00"
                        big
                        onChange={(text) => setMomentText(text)}
                      />
                    </div>
                    <p className="mt-2 text-sm leading-relaxed text-[var(--dim)]">
                      Just type digits — they format as real time:{" "}
                      <strong className="text-[var(--text)]">1100 = 11:00</strong>,{" "}
                      <strong className="text-[var(--text)]">530 = 5:30</strong>,{" "}
                      <strong className="text-[var(--text)]">10000 = 1:00:00</strong>.
                      {durationSec ? ` This video is ${fmtTime(durationSec)} long.` : ""}
                    </p>
                    {timeInputError(momentText) && (
                      <p role="alert" className="mt-2 flex items-start gap-2 text-sm font-semibold text-[var(--alert)]">
                        <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
                        {timeInputError(momentText)}
                      </p>
                    )}
                    <div className="mt-4 flex items-center gap-3">
                      <span className="font-mono text-[11px] uppercase tracking-[0.22em] text-[var(--dim)]">Window</span>
                      <div className="flex gap-2" role="group" aria-label="Preview window">
                        {([5, 10] as const).map((w) => (
                          <button
                            key={w}
                            type="button"
                            aria-pressed={windowMin === w}
                            onClick={() => setWindowMin(w)}
                            className={`rounded-2xl px-4 py-2.5 text-sm font-extrabold active:scale-95 ${
                              windowMin === w ? "bg-[var(--accent)] text-white" : "bg-[var(--surface-2)] text-[var(--dim)]"
                            }`}
                          >
                            {w} min
                          </button>
                        ))}
                      </div>
                    </div>
                    <button
                      type="button"
                      disabled={framesLoading}
                      onClick={() => {
                        const ts = parseTimeInput(momentText);
                        if (ts === null) {
                          setFormError(
                            momentText.trim()
                              ? "That is not a real time. Type digits like 1100 for 11:00, or 530 for 5:30."
                              : "Type the moment time first — for example 1100 for 11:00.",
                          );
                          return;
                        }
                        if (durationSec && ts >= durationSec) {
                          setFormError(
                            `That time is past the end of this video (${fmtTime(durationSec)}). Pick an earlier moment.`,
                          );
                          return;
                        }
                        setFormError(null);
                        void loadWindow(ts, windowMin);
                      }}
                      className="mt-4 flex w-full items-center justify-center gap-2 rounded-full bg-[var(--accent)] py-4 font-[family-name:var(--font-display)] text-lg font-extrabold text-white disabled:opacity-60 active:scale-[0.985]"
                    >
                      {framesLoading ? (
                        <><Loader2 className="h-6 w-6 animate-spin" aria-hidden /> Loading this part...</>
                      ) : (
                        "Load this part"
                      )}
                    </button>

                    {windowStart !== null && (
                      <div className="mt-5">
                        <div className="relative aspect-video w-full overflow-hidden rounded-2xl bg-[#0e2440]">
                          {/* Poster frame always behind the video: never a black box. */}
                          {sharpFrameUrl ? (
                            <img
                              src={sharpFrameUrl}
                              alt=""
                              className="absolute inset-0 h-full w-full object-cover"
                            />
                          ) : frames.length > 0 ? (
                            <img
                              src={`data:image/jpeg;base64,${frames.reduce((best, f) => (Math.abs(f.atSec - rangeStart) < Math.abs(best.atSec - rangeStart) ? f : best), frames[0]!).base64}`}
                              alt=""
                              className="absolute inset-0 h-full w-full object-cover"
                            />
                          ) : frameUrl ? (
                            <img src={frameUrl} alt="" className="absolute inset-0 h-full w-full object-cover" />
                          ) : null}
                          {preview.url && preview.status === "ready" && (
                            <video
                              key={preview.key}
                              ref={previewVideoRef}
                              src={preview.url}
                              poster={frameUrl ?? undefined}
                              playsInline
                              muted={muted}
                              loop={!file}
                              preload="auto"
                              aria-label="Preview of the selected clip range"
                              className="absolute inset-0 h-full w-full object-contain"
                              onPlay={() => setPlaying(true)}
                              onPause={() => setPlaying(false)}
                              onTimeUpdate={(e) => {
                                const v = e.currentTarget;
                                if (file) {
                                  if (v.currentTime >= preview.endSec || v.currentTime < preview.startSec - 0.5)
                                    v.currentTime = preview.startSec;
                                  setPlayhead(v.currentTime);
                                } else {
                                  setPlayhead(preview.startSec + v.currentTime);
                                }
                              }}
                              onClick={togglePreviewPlay}
                            />
                          )}
                          {preview.status === "loading" && (
                            <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 bg-black/55 px-4 text-center">
                              <Loader2 className="h-9 w-9 animate-spin text-white" aria-hidden />
                              <p className="text-sm font-bold text-white" aria-live="polite">
                                Loading preview{preview.elapsed > 1 ? ` · ${preview.elapsed}s` : "..."}
                              </p>
                              <p className="text-xs text-white/80">
                                {fmtTime(preview.startSec)} to {fmtTime(preview.endSec)} will play and loop here.
                              </p>
                              {preview.elapsed >= 10 && (
                                <button
                                  type="button"
                                  onClick={() => loadPreview(rangeStart, rangeEnd, true)}
                                  className="mt-1 rounded-full bg-[var(--accent)] px-5 py-2.5 text-sm font-extrabold text-white active:scale-95"
                                >
                                  Taking long? Retry preview
                                </button>
                              )}
                            </div>
                          )}
                          {preview.status === "error" && (
                            <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 bg-black/60 px-4 text-center">
                              <AlertTriangle className="h-8 w-8 text-[var(--alert)]" aria-hidden />
                              <p className="text-sm font-bold text-white">{preview.error}</p>
                              <button
                                type="button"
                                onClick={() => loadPreview(rangeStart, rangeEnd, true)}
                                className="mt-1 rounded-full bg-[var(--accent)] px-5 py-2.5 text-sm font-extrabold text-white active:scale-95"
                              >
                                Retry preview
                              </button>
                            </div>
                          )}
                          {preview.status === "ready" && !playing && (
                            <button
                              type="button"
                              aria-label="Play preview"
                              onClick={togglePreviewPlay}
                              className="absolute inset-0 flex items-center justify-center bg-black/25"
                            >
                              <span className="flex h-16 w-16 items-center justify-center rounded-full bg-[var(--accent)] text-white shadow-[0_10px_30px_rgba(0,0,0,0.5)]">
                                <Play className="h-8 w-8 fill-white" aria-hidden />
                              </span>
                            </button>
                          )}
                          <button
                            type="button"
                            aria-label={muted ? "Unmute preview" : "Mute preview"}
                            onClick={() => {
                              const next = !muted;
                              setMuted(next);
                              if (previewVideoRef.current) previewVideoRef.current.muted = next;
                            }}
                            className="absolute right-3 top-3 z-10 flex h-11 w-11 items-center justify-center rounded-full bg-black/70 text-white active:scale-90"
                          >
                            {muted ? <VolumeX className="h-5 w-5" aria-hidden /> : <Volume2 className="h-5 w-5" aria-hidden />}
                          </button>
                          {rangeLen > 15 && preview.status === "ready" && (
                            <span className="absolute bottom-3 left-3 rounded-full bg-black/70 px-3 py-1 text-xs font-bold text-white">
                              Preview: first 15s, loops
                            </span>
                          )}
                        </div>

                        <div
                          ref={stripRef}
                          className="relative mt-3 h-[74px] touch-none select-none overflow-hidden rounded-2xl bg-black/60"
                          aria-label="Clip timeline. Tap to seek the preview, drag the edges to set the clip range."
                          onPointerDown={(e) => {
                            if ((e.target as HTMLElement).closest("button")) return;
                            const t = stripTimeAt(e.clientX);
                            if (t === null) return;
                            setPlayhead(t);
                            const v = previewVideoRef.current;
                            if (file) {
                              if (v && preview.status === "ready")
                                v.currentTime = Math.min(preview.endSec, Math.max(preview.startSec, t));
                            } else if (
                              preview.status === "ready" &&
                              t >= preview.startSec &&
                              t <= preview.endSec &&
                              v
                            ) {
                              v.currentTime = t - preview.startSec;
                            } else if (preview.status !== "loading") {
                              // Tapped outside the loaded preview: load
                              // the preview at that moment instead.
                              loadPreview(t, t + 15);
                            }
                          }}
                          onPointerMove={(e) => stripMove(e.clientX)}
                          onPointerUp={() => { stripDrag.current = null; }}
                          onPointerCancel={() => { stripDrag.current = null; }}
                        >
                          {framesLoading ? (
                            <div className="absolute inset-0" aria-hidden>
                              <div className="shimmer absolute inset-0" />
                              <span className="absolute inset-0 flex items-center justify-center gap-2 text-xs font-bold text-white/90">
                                <Loader2 className="h-4 w-4 animate-spin" aria-hidden />
                                Loading timeline frames...
                              </span>
                            </div>
                          ) : frames.length > 0 ? (
                            <div className="absolute inset-0 flex" aria-hidden>
                              {frames.map((f) => (
                                <img
                                  key={f.atSec}
                                  src={`data:image/jpeg;base64,${f.base64}`}
                                  alt=""
                                  className="h-full min-w-0 flex-1 object-cover"
                                />
                              ))}
                            </div>
                          ) : (
                            <div className="absolute inset-0 flex items-center justify-center gap-3 px-4 text-center text-xs font-semibold text-[var(--dim)]">
                              <span>{framesError ?? "Timeline preview"}</span>
                              {framesError && (
                                <button
                                  type="button"
                                  onClick={() => {
                                    const ts = parseTimeInput(momentText);
                                    void loadWindow(ts ?? rangeStart, windowMin);
                                  }}
                                  className="shrink-0 rounded-full bg-[var(--accent)] px-3.5 py-2 text-xs font-extrabold text-white active:scale-95"
                                >
                                  Retry
                                </button>
                              )}
                            </div>
                          )}
                          {(() => {
                            const winSec = windowMin * 60;
                            const left = ((rangeStart - windowStart) / winSec) * 100;
                            const width = ((rangeEnd - rangeStart) / winSec) * 100;
                            const head = ((playhead - windowStart) / winSec) * 100;
                            return (
                              <>
                                <div
                                  className="absolute inset-y-0 border-y-[3px] border-[var(--accent)] bg-[var(--accent)]/10"
                                  style={{ left: `${left}%`, width: `${width}%` }}
                                  onPointerDown={(e) => {
                                    stripDrag.current = "move";
                                    (e.target as HTMLElement).setPointerCapture(e.pointerId);
                                  }}
                                  aria-hidden
                                />
                                <button
                                  type="button"
                                  aria-label="Drag clip start edge"
                                  className="absolute inset-y-0 z-10 flex w-10 -translate-x-1/2 touch-none items-center justify-center rounded-lg bg-[var(--accent)] text-white"
                                  style={{ left: `${left}%` }}
                                  onPointerDown={(e) => {
                                    stripDrag.current = "start";
                                    (e.target as HTMLElement).setPointerCapture(e.pointerId);
                                  }}
                                >
                                  <span className="flex gap-[3px]" aria-hidden>
                                    <span className="h-6 w-[3px] rounded bg-white/90" />
                                    <span className="h-6 w-[3px] rounded bg-white/90" />
                                  </span>
                                </button>
                                <button
                                  type="button"
                                  aria-label="Drag clip end edge"
                                  className="absolute inset-y-0 z-10 flex w-10 -translate-x-1/2 touch-none items-center justify-center rounded-lg bg-[var(--accent)] text-white"
                                  style={{ left: `${left + width}%` }}
                                  onPointerDown={(e) => {
                                    stripDrag.current = "end";
                                    (e.target as HTMLElement).setPointerCapture(e.pointerId);
                                  }}
                                >
                                  <span className="flex gap-[3px]" aria-hidden>
                                    <span className="h-6 w-[3px] rounded bg-white/90" />
                                    <span className="h-6 w-[3px] rounded bg-white/90" />
                                  </span>
                                </button>
                                {(playing || preview.status === "ready") && (
                                  <span className="absolute inset-y-0 w-[3px] bg-white" style={{ left: `${head}%` }} aria-hidden />
                                )}
                              </>
                            );
                          })()}
                        </div>
                        <div className="mt-1.5 flex justify-between font-mono text-[11px] text-[var(--dim)]" aria-hidden>
                          {[0, 0.25, 0.5, 0.75, 1].map((f) => (
                            <span key={f}>{fmtTime(windowStart + f * windowMin * 60)}</span>
                          ))}
                        </div>
                        {durationSec !== null && durationSec > windowMin * 60 && (
                          <div className="mt-3">
                            <div className="flex items-center justify-between font-mono text-[11px] uppercase tracking-[0.18em] text-[var(--dim)]">
                              <span>Full video</span>
                              <span>{fmtTime(rangeStart)} selected</span>
                            </div>
                            <div
                              className="relative mt-1.5 h-11 touch-none select-none rounded-xl bg-black/60"
                              role="slider"
                              aria-label="Full video timeline. Drag anywhere to jump to that part."
                              aria-valuemin={0}
                              aria-valuemax={durationSec}
                              aria-valuenow={Math.round(rangeStart)}
                              aria-valuetext={fmtTime(rangeStart)}
                              tabIndex={0}
                              onKeyDown={(e) => {
                                const delta = e.key === "ArrowRight" ? 30 : e.key === "ArrowLeft" ? -30 : 0;
                                if (!delta) return;
                                e.preventDefault();
                                const len = Math.max(5, Math.round(rangeLen) || 30);
                                const startS = Math.min(
                                  Math.max(0, rangeStart + delta),
                                  Math.max(0, durationSec - len),
                                );
                                setMomentText(fmtTime(Math.round(startS)));
                                void loadWindow(startS + len / 2, windowMin, {
                                  startSec: startS,
                                  lenSec: len,
                                });
                              }}
                              onPointerDown={(e) => {
                                (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
                                const rect = e.currentTarget.getBoundingClientRect();
                                const t = Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width)) * durationSec;
                                const len = Math.max(5, Math.round(rangeLen) || 30);
                                const startS = Math.min(Math.max(0, t - len / 2), Math.max(0, durationSec - len));
                                setRangeStart(startS);
                                setRangeEnd(startS + len);
                                setPlayhead(t);
                                setMomentText(fmtTime(Math.round(startS)));
                              }}
                              onPointerMove={(e) => {
                                if (e.buttons !== 1) return;
                                const rect = e.currentTarget.getBoundingClientRect();
                                const t = Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width)) * durationSec;
                                const len = Math.max(5, Math.round(rangeLen) || 30);
                                const startS = Math.min(Math.max(0, t - len / 2), Math.max(0, durationSec - len));
                                setRangeStart(startS);
                                setRangeEnd(startS + len);
                                setPlayhead(t);
                                setMomentText(fmtTime(Math.round(startS)));
                              }}
                              onPointerUp={() => {
                                const len = Math.max(5, Math.round(rangeLen) || 30);
                                void loadWindow(rangeStart + len / 2, windowMin, {
                                  startSec: rangeStart,
                                  lenSec: len,
                                });
                              }}
                            >
                              <div
                                className="absolute inset-y-1 rounded-lg bg-[var(--accent)]/25 ring-2 ring-[var(--accent)]"
                                style={{
                                  left: `${(windowStart / durationSec) * 100}%`,
                                  width: `${Math.min(100, ((windowMin * 60) / durationSec) * 100)}%`,
                                }}
                                aria-hidden
                              />
                              <div
                                className="absolute inset-y-0 rounded-lg bg-[var(--teal)]/70"
                                style={{
                                  left: `${(rangeStart / durationSec) * 100}%`,
                                  width: `${Math.max(1.5, (rangeLen / durationSec) * 100)}%`,
                                }}
                                aria-hidden
                              />
                              <span
                                className="absolute top-1/2 h-6 w-[3px] -translate-x-1/2 -translate-y-1/2 rounded bg-white"
                                style={{ left: `${((playhead || rangeStart) / durationSec) * 100}%` }}
                                aria-hidden
                              />
                            </div>
                            <div className="mt-1 flex justify-between font-mono text-[11px] text-[var(--dim)]" aria-hidden>
                              {[0, 0.25, 0.5, 0.75, 1].map((f) => (
                                <span key={f}>{fmtTime(f * durationSec)}</span>
                              ))}
                            </div>
                            <p className="mt-1 text-xs text-[var(--dim)]">
                              Drag anywhere on the full timeline — that exact part loads above.
                            </p>
                          </div>
                        )}

                        <div className="mt-3 flex items-center gap-3">
                          <button
                            type="button"
                            aria-label={playing ? "Pause preview" : "Play preview"}
                            onClick={togglePreviewPlay}
                            className="flex h-14 w-14 shrink-0 items-center justify-center rounded-full bg-[var(--accent)] text-white active:scale-95"
                          >
                            {preview.status === "loading" ? (
                              <Loader2 className="h-7 w-7 animate-spin" aria-hidden />
                            ) : playing ? (
                              <Pause className="h-7 w-7 fill-white" aria-hidden />
                            ) : (
                              <Play className="h-7 w-7 fill-white" aria-hidden />
                            )}
                          </button>
                          <span className="font-mono text-xl font-extrabold" aria-live="off">
                            {fmtTime(playhead || rangeStart)}.{Math.floor(((playhead || rangeStart) % 1) * 10)}
                          </span>
                          <span className="ml-auto inline-flex items-center gap-1.5 font-mono text-[11px] uppercase tracking-[0.22em] text-[var(--dim)]">
                            <RefreshCw className="h-3.5 w-3.5" aria-hidden /> Loops
                          </span>
                        </div>
                        <div className="mt-4 flex items-end gap-3">
                          <TimeField
                            label="Start time"
                            value={startText}
                            placeholder="11:00"
                            onFocus={() => setEditingTime("start")}
                            onBlur={() => setEditingTime(null)}
                            onChange={(text, seconds) => {
                              setStartText(text);
                              if (seconds !== null) setRangeStart(seconds);
                            }}
                          />
                          <span className="pb-3.5 font-mono text-lg font-extrabold text-[var(--dim)]" aria-hidden>
                            →
                          </span>
                          <TimeField
                            label="End time"
                            value={endText}
                            placeholder="11:45"
                            onFocus={() => setEditingTime("end")}
                            onBlur={() => setEditingTime(null)}
                            onChange={(text, seconds) => {
                              setEndText(text);
                              if (seconds !== null) setRangeEnd(seconds);
                            }}
                          />
                        </div>
                        <p className="mt-2 text-sm text-[var(--dim)]">
                          Type digits and they format as real time — 1100 becomes
                          11:00. Or drag the timeline edges above.
                        </p>
                        <p className="mt-2 font-mono text-sm font-bold text-[var(--text)]" aria-live="polite">
                          Clip length: {Math.round(rangeLen)}s
                          <span className="font-semibold text-[var(--dim)]">
                            {" "}({fmtTime(rangeStart)} → {fmtTime(rangeEnd)})
                          </span>
                        </p>
                        {manualTimeError && (
                          <p role="alert" className="mt-2 flex items-start gap-2 text-sm font-semibold text-[var(--alert)]">
                            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
                            {manualTimeError}
                          </p>
                        )}
                        <div className="mt-3 grid grid-cols-4 gap-2" role="group" aria-label="Clip length presets">
                          {[15, 30, 60].map((len) => (
                            <button
                              key={len}
                              type="button"
                              aria-pressed={Math.round(rangeLen) === len}
                              onClick={() => setRangeEnd(rangeStart + len)}
                              className={`rounded-2xl py-3 font-[family-name:var(--font-display)] text-base font-extrabold active:scale-95 ${
                                Math.round(rangeLen) === len ? "bg-[var(--accent)] text-white" : "bg-[var(--surface-2)] text-[var(--dim)]"
                              }`}
                            >
                              {len}s
                            </button>
                          ))}
                          <span
                            className={`flex items-center justify-center rounded-2xl py-3 font-[family-name:var(--font-display)] text-base font-extrabold ${
                              ![15, 30, 60].includes(Math.round(rangeLen))
                                ? "bg-[var(--accent)] text-white"
                                : "bg-[var(--surface-2)] text-[var(--dim)]"
                            }`}
                            aria-label={`Custom length ${Math.round(rangeLen)} seconds`}
                          >
                            {![15, 30, 60].includes(Math.round(rangeLen)) ? `${Math.round(rangeLen)}s` : "Custom"}
                          </span>
                        </div>
                        <p className="mt-2 text-sm text-[var(--dim)]">Or drag the edges to set any length</p>
                        <button
                          type="button"
                          onClick={() => {
                            if (addedRanges.length >= 5) {
                              showNotice("You can add up to 5 clips at a time.");
                              return;
                            }
                            setAddedRanges((r) => [
                              ...r,
                              { startSec: Math.round(rangeStart), endSec: Math.round(rangeEnd) },
                            ]);
                            showNotice(`Clip added: ${fmtTime(rangeStart)} to ${fmtTime(rangeEnd)}.`);
                          }}
                          className="mt-4 flex w-full items-center justify-center gap-2 rounded-full bg-[var(--accent)] py-4 font-[family-name:var(--font-display)] text-lg font-extrabold text-white active:scale-[0.985]"
                        >
                          <Plus className="h-6 w-6" aria-hidden /> Add this clip
                        </button>
                        <p className="mt-4 text-center text-sm font-semibold text-[var(--dim)]">
                          {addedRanges.length === 0
                            ? "Done with this part? Add the clip, or shift the window."
                            : `Your clips ${addedRanges.length} · ${fmtTime(totalPickedSec)} total`}
                        </p>
                        {addedRanges.length > 0 && (
                          <ul className="mt-3 space-y-2">
                            {addedRanges.map((r, i) => (
                              <li key={i} className="flex items-center gap-3 rounded-2xl bg-[var(--bg)] px-4 py-3">
                                <Scissors className="h-4 w-4 shrink-0 text-[var(--accent)]" aria-hidden />
                                <span className="flex-1 font-mono text-sm font-bold">
                                  {fmtTime(r.startSec)} → {fmtTime(r.endSec)} · {r.endSec - r.startSec}s
                                </span>
                                <button
                                  type="button"
                                  aria-label={`Remove clip ${i + 1}`}
                                  onClick={() => setAddedRanges((all) => all.filter((_, j) => j !== i))}
                                  className="rounded-full bg-[var(--surface-2)] p-2 text-[var(--dim)] active:scale-90"
                                >
                                  <Trash2 className="h-4 w-4" aria-hidden />
                                </button>
                              </li>
                            ))}
                          </ul>
                        )}
                        <button
                          type="button"
                          onClick={() => {
                            if (addedRanges.length === 0) {
                              setAddedRanges([
                                { startSec: Math.round(rangeStart), endSec: Math.round(rangeEnd) },
                              ]);
                            }
                            if (validateStep2()) setStep(3);
                          }}
                          className="mt-3 flex w-full items-center justify-center gap-2 rounded-full bg-[var(--surface-2)] py-3.5 font-[family-name:var(--font-display)] text-base font-extrabold active:scale-[0.985]"
                        >
                          Done with this part <ArrowRight className="h-5 w-5" aria-hidden />
                        </button>
                        <div className="mt-4 grid grid-cols-2 gap-3">
                          <button
                            type="button"
                            onClick={() => {
                              const center = (rangeStart + rangeEnd) / 2 - 120;
                              setMomentText(fmtTime(Math.max(0, Math.round(center))));
                              void loadWindow(Math.max(0, center), windowMin);
                            }}
                            className="rounded-full bg-[var(--surface-2)] py-3.5 text-sm font-extrabold active:scale-95"
                          >
                            ← +2 min earlier
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              const center = (rangeStart + rangeEnd) / 2 + 120;
                              setMomentText(fmtTime(Math.round(center)));
                              void loadWindow(center, windowMin);
                            }}
                            className="rounded-full bg-[var(--surface-2)] py-3.5 text-sm font-extrabold active:scale-95"
                          >
                            +2 min later →
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                )}
              </div>
            )}
          </section>
        </div>
      )}

      {step === 3 && (
        <div className="mt-2">
          {summaryRow(
            "Stream",
            `${isLive ? "LIVE · " : durationSec ? `VIDEO · ${fmtTime(durationSec)} · ` : ""}${streamSummary}`,
            1,
            "Edit stream link",
          )}
          {summaryRow(
            "Clips",
            isLive
              ? `${clipCount} live clip${clipCount === 1 ? "" : "s"} · ${clipLength}s each`
              : mode === "auto"
                ? `${clipCount} auto moments · about ${clipLength}s each`
                : `${Math.max(1, addedRanges.length)} clip${Math.max(1, addedRanges.length) === 1 ? "" : "s"} · ${fmtTime(totalPickedSec || Math.round(rangeLen))} total`,
            2,
            "Edit clips",
          )}

          <section className="mt-3 rounded-[20px] bg-[var(--surface)] p-5">
            <div>
              <div className="flex items-center justify-between gap-3">
                <MonoLabel>Layout</MonoLabel>
                <button
                  type="button"
                  aria-expanded={layoutHelpOpen}
                  aria-label="Layout help"
                  onClick={() => setLayoutHelpOpen((o) => !o)}
                  className="inline-flex items-center gap-1.5 font-mono text-[11px] uppercase tracking-[0.22em] text-[var(--dim)] active:scale-95"
                >
                  <Info className="h-4 w-4" aria-hidden /> Help
                </button>
              </div>
              <h2 className="mt-2 font-[family-name:var(--font-display)] text-[24px] font-extrabold leading-tight">
                Pick a style, then place the boxes
              </h2>
              <div className="mt-3 flex flex-wrap items-center gap-3">
                <button
                  type="button"
                  onClick={() => {
                    const name = `${layoutLabel(layout)} layout`;
                    void api
                      .saveTemplate({
                        name,
                        kind: "layout",
                        layout,
                        settings: JSON.stringify(layoutSettings),
                      })
                      .then(() => {
                        queryClient.invalidateQueries({ queryKey: ["templates"] });
                        showNotice(`Saved "${name}". Find it under Templates below.`);
                      })
                      .catch(() => showNotice("Layout could not be saved. Try again."));
                  }}
                  className="shrink-0 rounded-full bg-[var(--surface-2)] px-5 py-3 text-sm font-extrabold active:scale-95"
                >
                  + Save layout
                </button>
                <span className="ml-auto inline-flex items-center gap-3 text-xs font-extrabold" aria-label="Teal means game, blue means cam">
                  <span className="inline-flex items-center gap-1.5">
                    <span className="h-3.5 w-3.5 rounded bg-[#2dd4bf]" aria-hidden /> GAME
                  </span>
                  <span className="inline-flex items-center gap-1.5">
                    <span className="h-3.5 w-3.5 rounded bg-[#60a5fa]" aria-hidden /> CAM
                  </span>
                </span>
              </div>
              {layoutHelpOpen && (
                <div className="mt-3 rounded-2xl bg-[var(--bg)] p-4 text-sm leading-relaxed text-[var(--dim)]">
                  <p>
                    <strong className="text-[#2dd4bf]">Teal = GAME</strong> (gameplay or
                    main video) and <strong className="text-[#60a5fa]">blue = CAM</strong>{" "}
                    (your facecam). Each card shows where those two parts sit in the
                    vertical clip.
                  </p>
                  <p className="mt-2">
                    The boxes start auto-detected on a real frame from your video.
                    Drag either box anywhere, and drag any of its 4 corners to resize
                    it. Tap <strong className="text-[var(--text)]">Reset to auto</strong>{" "}
                    to go back to the detected positions.
                  </p>
                </div>
              )}
              <div className="mt-5 grid grid-cols-4 gap-2.5" role="group" aria-label="Layout styles">
                {LAYOUTS.filter((l) => l.group === "Styles").map((l) => (
                  <button
                    key={l.value}
                    type="button"
                    aria-pressed={layout === l.value}
                    aria-label={`${l.label} layout. ${l.desc}`}
                    onClick={() => pickLayout(l.value)}
                    className={`rounded-[1.4rem] border-2 px-1 py-3.5 text-center transition active:scale-[0.97] ${
                      layout === l.value
                        ? "border-[#2dd4bf] bg-[#2dd4bf]/12 shadow-[0_0_0_1px_rgba(45,212,191,0.35)]"
                        : "border-[var(--border)] bg-[#050f1f]"
                    }`}
                  >
                    <LayoutDiagram layout={l.value} />
                    <span className={`mt-2.5 block whitespace-nowrap text-[10px] font-extrabold leading-tight ${layout === l.value ? "text-[#2dd4bf]" : "text-[var(--dim)]"}`}>
                      {l.label}
                    </span>
                  </button>
                ))}
              </div>
              <BoxEditor
                layout={layout}
                settings={layoutSettings}
                onChange={handleLayoutSettings}
                frameUrl={frameUrl}
                frameAtSec={layoutFrameAtSec}
                isLive={isLive}
                frameKind={frameKind}
                detection={detection}
                onResetAuto={resetToAuto}
                frameLoading={
                  !file && !isLive && mode === "manual" &&
                  layoutFrame.status === "loading"
                }
                frameTargetSec={
                  !file && !isLive && mode === "manual"
                    ? Math.round(rangeStart)
                    : null
                }
                onRetryFrame={
                  !file && !isLive && mode === "manual"
                    ? () => loadLayoutFrame(rangeStart, true)
                    : undefined
                }
              />
              {(["circle_cam", "cam_box", "free_cam", "gaming_pip", "blur_cam", "full_cam", "polaroid"].includes(layout) ||
                layout === "square") && (
                <div className="mt-4 space-y-4 rounded-3xl bg-[var(--bg)] p-4">
                  {layout !== "square" && (
                    <>
                      <div>
                        <p className="mb-2 text-sm font-bold">Cam shape</p>
                        <Segmented
                          ariaLabel="Cam shape"
                          value={layoutSettings.camShape}
                          onChange={(camShape) => setLayoutSettings({ ...layoutSettings, camShape })}
                          options={[
                            { value: "box", label: "Box" },
                            { value: "round", label: "Round" },
                            { value: "circle", label: "Circle" },
                          ]}
                        />
                      </div>
                      <div>
                        <p className="mb-2 text-sm font-bold">Cam size</p>
                        <Segmented
                          ariaLabel="Cam size"
                          value={layoutSettings.pipSize <= 0.28 ? "s" : layoutSettings.pipSize >= 0.42 ? "l" : "m"}
                          onChange={(v) =>
                            setLayoutSettings({
                              ...layoutSettings,
                              pipSize: v === "s" ? 0.24 : v === "l" ? 0.46 : 0.34,
                            })
                          }
                          options={[
                            { value: "s", label: "S" },
                            { value: "m", label: "M" },
                            { value: "l", label: "L" },
                          ]}
                        />
                      </div>
                      <SliderRow
                        label="Border"
                        value={layoutSettings.borderPx}
                        min={0}
                        max={24}
                        step={2}
                        format={(v) => `${v} px`}
                        onChange={(borderPx) => setLayoutSettings({ ...layoutSettings, borderPx })}
                      />
                      <ColorDots
                        label="Border colour"
                        value={layoutSettings.borderColor}
                        onChange={(borderColor) => setLayoutSettings({ ...layoutSettings, borderColor })}
                      />
                    </>
                  )}
                  {layout === "square" && (
                    <div>
                      <p className="mb-2 text-sm font-bold">Text bar</p>
                      <input
                        aria-label="Square layout text bar"
                        value={layoutSettings.textBar}
                        maxLength={60}
                        onChange={(e) => setLayoutSettings({ ...layoutSettings, textBar: e.target.value })}
                        placeholder="Text on the bar between game and cam"
                        className="w-full rounded-2xl border border-[var(--border)] bg-[var(--surface)] px-4 py-3.5 text-base outline-none placeholder:text-[var(--dim)]/70 focus:border-[var(--accent)]"
                      />
                      <p className="mt-1.5 text-xs text-[var(--dim)]">
                        Drawn on the divider bar in every clip. Empty = plain bar.
                      </p>
                    </div>
                  )}
                </div>
              )}
            </div>

            <div className="mt-6 rounded-3xl bg-[var(--bg)] p-4">
              <p className="font-mono text-[11px] uppercase tracking-[0.22em] text-[var(--dim)]">Templates</p>
              <TemplatesBar
                kind="layout"
                currentLayout={layout}
                currentSettings={JSON.stringify(layoutSettings)}
                showNotice={showNotice}
                onApply={(t) => {
                  if (t.layout) pickLayout(t.layout);
                  boxesTouchedRef.current = true;
                  setLayoutSettings(parseLayoutSettings(t.settings));
                  showNotice(`Applied template "${t.name}".`);
                }}
              />
            </div>

            <div className="mt-4 rounded-3xl bg-[var(--bg)] p-4">
              <div className="flex items-center justify-between gap-3">
                <p className="font-mono text-[11px] uppercase tracking-[0.22em] text-[var(--dim)]">Captions</p>
                <span className="inline-flex items-center gap-1.5 font-mono text-[11px] uppercase tracking-[0.22em] text-[var(--dim)]">
                  <Info className="h-4 w-4" aria-hidden /> Help
                </span>
              </div>
              <div className="mt-2 flex items-center justify-between gap-3">
                <p className="font-[family-name:var(--font-display)] text-lg font-extrabold">
                  {captions
                    ? `On · ${captionLang === "auto" ? "Auto" : captionLang[0]!.toUpperCase() + captionLang.slice(1)}`
                    : "Off"}
                </p>
                <button
                  type="button"
                  role="switch"
                  aria-checked={captions}
                  aria-label="Burned-in captions"
                  onClick={() => setCaptions((c) => !c)}
                  className={`relative h-8 w-14 shrink-0 rounded-full transition ${captions ? "bg-[var(--accent)]" : "bg-[var(--surface-2)]"}`}
                >
                  <span className={`absolute top-1 h-6 w-6 rounded-full bg-white transition-all ${captions ? "left-7" : "left-1"}`} aria-hidden />
                </button>
              </div>
              {captions && (
                <>
                  <p className="mb-2 mt-4 font-mono text-[11px] uppercase tracking-[0.22em] text-[var(--dim)]">Language</p>
                  <div className="grid grid-cols-4 gap-2" role="group" aria-label="Caption language">
                    {(
                      [
                        { value: "auto", label: "Auto" },
                        { value: "english", label: "English" },
                        { value: "hindi", label: "Hindi" },
                        { value: "hinglish", label: "Hinglish" },
                      ] as const
                    ).map((opt) => (
                      <button
                        key={opt.value}
                        type="button"
                        aria-pressed={captionLang === opt.value}
                        onClick={() => setCaptionLang(opt.value)}
                        className={`rounded-2xl py-3 text-sm font-extrabold active:scale-95 ${
                          captionLang === opt.value
                            ? "bg-[var(--accent)] text-white"
                            : "bg-[var(--surface-2)] text-[var(--dim)]"
                        }`}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>
                  <p className="mt-3 text-sm leading-relaxed text-[var(--dim)]">
                    {captionLang === "english"
                      ? "English: for English speech. Other languages may get no captions."
                      : captionLang === "hindi"
                        ? "Hindi: Devanagari captions for Hindi speech, from the video's own caption track."
                        : captionLang === "hinglish"
                          ? "Hinglish: prefers the English caption track for Hindi speech written in Roman script, when the video has one."
                          : "Auto: uses the video's own captions, Hindi first, then English. Word by word, burned into the clip."}
                  </p>
                </>
              )}
            </div>

            <div className="mt-6 rounded-3xl bg-[var(--bg)] p-4">
              <p className="font-[family-name:var(--font-display)] text-base font-extrabold">
                Captions &amp; Hook
              </p>
              {/* Sticky: preview travels with caption/hook/quality edits */}
              <div className="sticky top-2 z-10 mt-3 flex items-start gap-4 rounded-3xl bg-[var(--bg)] py-2">
                <div className="relative aspect-[9/16] w-[118px] shrink-0 overflow-hidden rounded-[1.2rem] border border-[var(--border)] bg-black">
                  <ResultPreview layout={layout} settings={layoutSettings} frameUrl={frameUrl} />
                  {hook.trim() && hookStyle !== "none" && (
                    <span className="absolute inset-x-1 top-[7%] text-center">
                      <CaptionSample template={hookTemplate} settings={hookSettings} compact />
                    </span>
                  )}
                  {captions && (
                    <span className="absolute inset-x-1 bottom-[9%] text-center">
                      <CaptionSample template={captionTemplate} settings={captionSettings} compact />
                    </span>
                  )}
                </div>
                <div className="min-w-0 flex-1">
                  <p className="text-xs font-bold uppercase tracking-[0.14em] text-[var(--dim)]">
                    Preview · first 3 seconds
                  </p>
                  <p className="mt-1.5 text-sm leading-relaxed text-[var(--dim)]">
                    Your layout with the hook and captions exactly as they will
                    look at the start of the clip.
                  </p>
                </div>
              </div>
              {captions && (
                <div className="mt-4">
                  <StyleRow
                    template={captionTemplate}
                    settings={captionSettings}
                    title={captionTemplateLabel(captionTemplate)}
                    desc={`${CAPTION_TEMPLATES.find((t) => t.value === captionTemplate)?.desc ?? ""} · ${CAPTION_FONTS.find((f) => f.value === captionSettings.font)?.label ?? "Bold"}`}
                    onChange={() => setCaptionSheetOpen(true)}
                  />
                </div>
              )}
              <div className="mt-4">
                <div>
                  <p className="mb-2 font-[family-name:var(--font-display)] text-sm font-bold">Quality</p>
                  <Segmented
                    ariaLabel="Render quality"
                    value={quality}
                    onChange={setQuality}
                    options={[
                      { value: "data", label: "Save data" },
                      { value: "fast", label: "Standard" },
                      { value: "hd", label: "Best" },
                    ]}
                  />
                  <p className="mt-2 text-xs leading-relaxed text-[var(--dim)]">
                    {quality === "hd"
                      ? "Best: sharpest for zoomed layouts, always 1080x1920. Slower, bigger download."
                      : quality === "data"
                        ? "Save data: smallest download, 720x1280. Fastest on slow networks."
                        : "Standard: balanced speed and sharpness, 720x1280. Recommended for most clips."}
                  </p>
                </div>              </div>
              <div className="mt-4">
                <p className="mb-2 font-[family-name:var(--font-display)] text-sm font-bold">Hook text</p>
                <input
                  {...FIELDS.createJob.hookTitle}
                  aria-label="Hook text, optional"
                  placeholder="Optional, e.g. Wait for it..."
                  value={hook}
                  onChange={(e) => setHook(e.target.value)}
                  className="w-full rounded-2xl border border-[var(--border)] bg-[var(--surface)] px-4 py-3.5 text-base outline-none placeholder:text-[var(--dim)]/70 focus:border-[var(--accent)]"
                />
                <p className="mt-1.5 text-xs text-[var(--dim)]">
                  Shown at the start of the clip. Empty = no hook.
                </p>
                <div className="mt-3">
                  <StyleRow
                    template={hookTemplate}
                    settings={hookSettings}
                    title={hookStyle === "none" ? "No hook" : captionTemplateLabel(hookTemplate)}
                    desc="Hook style · first 3 seconds"
                    onChange={() => setHookSheetOpen(true)}
                  />
                </div>
                <div className="mt-2">
                  <Segmented
                    ariaLabel="Hook on or off"
                    value={hookStyle === "none" ? "none" : "on"}
                    onChange={(v) => setHookStyle(v === "none" ? "none" : "banner")}
                    options={[
                      { value: "on", label: "Hook on" },
                      { value: "none", label: "No hook" },
                    ]}
                  />
                </div>
              </div>
            </div>


            <div className="mt-6 rounded-3xl bg-[var(--bg)] p-4">
              <p className="font-[family-name:var(--font-display)] text-base font-extrabold">
                Audio
              </p>
              <p className="mt-1 text-sm text-[var(--dim)]">
                Keep the original sound, or let an AI Hindi / English voice
                speak the clip.
              </p>
              {/* Sticky: preview travels with the audio controls */}
              <div className="sticky top-2 z-10 mt-3 flex items-start gap-4 rounded-3xl bg-[var(--bg)] py-2">
                <div className="relative aspect-[9/16] w-[118px] shrink-0 overflow-hidden rounded-[1.2rem] border border-[var(--border)] bg-black">
                  {audioMode !== "original" && preview.status === "ready" && preview.url ? (
                    <video
                      ref={dubPreviewVideoRef}
                      src={preview.url}
                      poster={frameUrl ?? undefined}
                      playsInline
                      loop
                      preload="auto"
                      aria-label="Clip preview for voice preview"
                      className="absolute inset-0 h-full w-full object-cover"
                    />
                  ) : (
                    <ResultPreview layout={layout} settings={layoutSettings} frameUrl={frameUrl} />
                  )}
                  {captions && (
                    <span className="absolute inset-x-1 bottom-[9%] text-center">
                      <CaptionSample template={captionTemplate} settings={captionSettings} compact />
                    </span>
                  )}
                </div>
                <div className="min-w-0 flex-1">
                  <p className="text-xs font-bold uppercase tracking-[0.14em] text-[var(--dim)]">
                    {audioMode === "original"
                      ? "Original sound"
                      : `${audioMode === "hindi" ? "Hindi" : "English"} ${audioSettings.gender} voice`}
                  </p>
                  <p className="mt-1.5 text-sm leading-relaxed text-[var(--dim)]">
                    {audioMode === "original"
                      ? settingsMuteText(audioSettings)
                      : `Voice over the original at ${audioSettings.muteOriginal ? "0" : audioSettings.bgVol}% background. Preview the real voice before you clip.`}
                  </p>
                </div>
              </div>
              <AudioSection
                mode={audioMode}
                onMode={(m) => {
                  setAudioMode(m);
                  rememberAudioChoice(m, audioSettings);
                  setDubNote(null);
                }}
                settings={audioSettings}
                onSettings={(next) => {
                  setAudioSettings(next);
                  rememberAudioChoice(audioMode, next);
                }}
                normalize={normalizeAudio}
                onNormalize={setNormalizeAudio}
                showNotice={showNotice}
              />
              {audioMode !== "original" && (
                <DubScriptEditor
                  lines={dubLines}
                  onLines={setDubLines}
                  audioUrl={dubAudioUrl}
                  busy={dubBusy}
                  note={dubNote}
                  generateLabel={
                    dubLines.length
                      ? "Regenerate voice"
                      : `Make ${audioMode === "hindi" ? "Hindi" : "English"} voice`
                  }
                  bgVol={audioSettings.bgVol}
                  muteOriginal={audioSettings.muteOriginal}
                  getVideo={() => dubPreviewVideoRef.current}
                  showNotice={showNotice}
                  onGenerate={() => {
                    if (file) {
                      setDubNote(
                        "Uploaded videos have no caption track to dub from. Make the clip first, then add the spoken lines in Fix captions and export with the voice.",
                      );
                      return;
                    }
                    if (isLive || mode === "auto") {
                      setDubNote(
                        isLive
                          ? "Live clips get their voice from the live captions while capturing. Preview and edit it in Fix captions after the clip is ready."
                          : "Auto moments are picked while making the clips, so each clip's voice is generated then. Preview and edit it in Fix captions after.",
                      );
                      return;
                    }
                    if (!parsed.ok) {
                      setDubNote("Paste a valid link first.");
                      return;
                    }
                    const range =
                      addedRanges[0] ??
                      { startSec: Math.round(rangeStart), endSec: Math.round(rangeEnd) };
                    const key = `${audioMode}|${range.startSec}|${range.endSec}`;
                    setDubBusy(true);
                    setDubNote(
                      `Writing the ${audioMode === "hindi" ? "Hindi" : "English"} script and generating the voice...`,
                    );
                    void api
                      .previewDub({
                        url: parsed.normalizedUrl,
                        startSec: range.startSec,
                        endSec: range.endSec,
                        mode: audioMode,
                        audioSettings: JSON.stringify(audioSettings),
                        lines:
                          dubLines.length > 0 && dubScriptFor === key
                            ? dubLines
                            : undefined,
                      })
                      .then((res) => {
                        setDubNote(res.note);
                        if (res.ok) {
                          setDubLines(res.script);
                          setDubAudioUrl(res.audioUrl);
                          setDubScriptFor(key);
                        }
                      })
                      .catch(() =>
                        setDubNote("Voice generation failed. Tap again to retry."),
                      )
                      .finally(() => setDubBusy(false));
                  }}
                />
              )}
            </div>

            <div className="mt-6 rounded-3xl bg-[var(--bg)]">
              <button
                type="button"
                aria-expanded={moreOpen}
                onClick={() => setMoreOpen((o) => !o)}
                className="flex w-full items-center justify-between px-4 py-4 text-left active:scale-[0.99]"
              >
                <span className="font-[family-name:var(--font-display)] text-base font-extrabold">{moreOpen ? "Fewer options" : "More options"}<span className="ml-2 text-sm font-semibold text-[var(--dim)]">Watermark, effects</span></span>
                <ChevronDown className={`h-5 w-5 text-[var(--dim)] transition ${moreOpen ? "rotate-180" : ""}`} aria-hidden />
              </button>
              {moreOpen && (
                <div className="space-y-5 px-4 pb-5">
                  <div className="sticky top-2 z-10 flex items-start gap-4 rounded-3xl bg-[var(--bg)] py-2">
                    <div className="relative aspect-[9/16] w-[104px] shrink-0 overflow-hidden rounded-[1.2rem] border border-[var(--border)] bg-black">
                      <ResultPreview layout={layout} settings={layoutSettings} frameUrl={frameUrl} />
                      {hook.trim() && hookStyle !== "none" && (
                        <span className="absolute inset-x-1 top-[7%] text-center">
                          <CaptionSample template={hookTemplate} settings={hookSettings} compact />
                        </span>
                      )}
                      {captions && (
                        <span className="absolute inset-x-1 bottom-[9%] text-center">
                          <CaptionSample template={captionTemplate} settings={captionSettings} compact />
                        </span>
                      )}
                      {watermark.trim() && (
                        <span className="absolute bottom-1 right-1 rounded bg-black/60 px-1.5 py-0.5 text-[9px] font-bold text-white">
                          {watermark.trim()}
                        </span>
                      )}
                    </div>
                    <p className="min-w-0 flex-1 pt-1 text-sm leading-relaxed text-[var(--dim)]">
                      Full preview on your real frame — it stays here while you
                      change watermark, effects and positions below.
                    </p>
                  </div>
                  <div>
                    <p className="mb-2 font-[family-name:var(--font-display)] text-sm font-bold">Watermark / channel name (optional)</p>
                    <input
                      {...FIELDS.createJob.watermark}
                      aria-label="Watermark or channel name, optional"
                      placeholder="For example: @yourchannel"
                      value={watermark}
                      onChange={(e) => setWatermark(e.target.value)}
                      className="w-full rounded-2xl border border-[var(--border)] bg-[var(--surface)] px-4 py-3.5 text-base outline-none placeholder:text-[var(--dim)]/70 focus:border-[var(--accent)]"
                    />
                  </div>
                  <div className="space-y-3">
                    <Toggle label="Progress bar" desc="Thin teal bar showing clip progress" value={progressBar} onChange={setProgressBar} />
                    <Toggle label="Punch-in zoom" desc="Slow push-in across the clip for energy" value={punchZoom} onChange={setPunchZoom} />
                  </div>
                  <div className="grid grid-cols-2 gap-3">
                    <div>
                      <p className="mb-2 text-sm font-semibold">Hook position</p>
                      <Segmented
                        ariaLabel="Hook position"
                        value={layoutSettings.hookPos}
                        onChange={(hookPos) => setLayoutSettings({ ...layoutSettings, hookPos })}
                        options={[
                          { value: "top", label: "Top" },
                          { value: "middle", label: "Mid" },
                          { value: "bottom", label: "Bottom" },
                        ]}
                      />
                    </div>
                    <div>
                      <p className="mb-2 text-sm font-semibold">Caption position</p>
                      <Segmented
                        ariaLabel="Caption position quick"
                        value={captionSettings.position === "auto" || captionSettings.position === "custom" ? "bottom" : captionSettings.position}
                        onChange={(position) => setCaptionSettings({ ...captionSettings, position })}
                        options={[
                          { value: "top", label: "Top" },
                          { value: "middle", label: "Mid" },
                          { value: "bottom", label: "Bottom" },
                        ]}
                      />
                    </div>
                  </div>
                </div>
              )}
            </div>

            <p className="mt-5 text-xs leading-relaxed text-[var(--dim)]">
              {qualityLabel} · {layoutLabel(layout)} · Captions {captions ? `on (${captionTemplateLabel(captionTemplate)})` : "off"}.
              Only the needed seconds are downloaded and the first clip appears as soon
              as it is ready. To avoid copyright strikes, clip your own videos or
              creators who allow clipping.
            </p>
          </section>
        </div>
      )}

      <HookSheet
        open={hookSheetOpen}
        onClose={() => setHookSheetOpen(false)}
        hookText={hook}
        onHookText={setHook}
        template={hookTemplate}
        settings={hookSettings}
        onTemplate={(t, s2) => {
          setHookTemplate(t);
          setHookSettings({
            ...s2,
            position: s2.position === "custom" ? "custom" : "top",
            customY: s2.position === "custom" ? s2.customY : 0.14,
          });
          setHookStyle("banner");
        }}
        onSettings={setHookSettings}
        frameUrl={frameUrl}
        showNotice={showNotice}
      />
      <CaptionSheet
        open={captionSheetOpen}
        onClose={() => setCaptionSheetOpen(false)}
        template={captionTemplate}
        settings={captionSettings}
        onTemplate={(t, s) => {
          setCaptionTemplate(t);
          setCaptionSettings(s);
        }}
        onSettings={setCaptionSettings}
        frameUrl={frameUrl}
        showNotice={showNotice}
      />

      {/* Android action bar: sits above the bottom nav, never over inputs
          once scrolled (content has matching bottom padding). */}
      <div className="pb-safe pointer-events-none fixed inset-x-0 bottom-0 z-20 bg-gradient-to-t from-[var(--bg)] via-[var(--bg)]/92 to-transparent px-4 pt-6">
        <div className="pointer-events-auto mx-auto mb-[5.25rem] max-w-[560px]">
          {formError && (
            <p
              role="alert"
              className="mb-3 flex items-start gap-2 rounded-3xl bg-[#2a1620] px-4 py-3 text-sm font-semibold text-[var(--alert)] shadow-[0_10px_36px_rgba(0,0,0,0.5)]"
            >
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
              {formError}
            </p>
          )}
          {step < 3 ? (
            <button
              type="button"
              onClick={() => {
                if (step === 1 && validateStep1()) setStep(2);
                else if (step === 2 && validateStep2()) setStep(3);
              }}
              className={`flex w-full items-center justify-center gap-2 h-14 rounded-2xl font-[family-name:var(--font-display)] text-base font-extrabold transition active:scale-[0.985] ${
                step === 1 && !file && !parsed.ok
                  ? "bg-[var(--surface-2)] text-[var(--dim)]"
                  : "bg-[var(--accent)] text-white shadow-[0_10px_36px_rgba(47,124,255,0.35)]"
              }`}
            >
              {step === 2 ? "Next: Layout" : "Continue"} <ArrowRight className="h-5 w-5" aria-hidden />
            </button>
          ) : (
            <button
              type="button"
              onClick={() => {
                if (!validateStep1()) setStep(1);
                else if (!validateStep2()) setStep(2);
                else create.mutate();
              }}
              disabled={create.isPending}
              className="flex w-full items-center justify-center gap-2 h-14 rounded-2xl bg-[var(--accent)] font-[family-name:var(--font-display)] text-base font-extrabold text-white shadow-[0_10px_36px_rgba(47,124,255,0.35)] transition active:scale-[0.985] disabled:opacity-60"
            >
              {create.isPending ? (
                <>
                  <Loader2 className="h-6 w-6 animate-spin" aria-hidden />
                  {file ? "Uploading video..." : "Checking your clips..."}
                </>
              ) : (
                <>
                  <Scissors className="h-6 w-6" aria-hidden />
                  Clip it: {clipTotal} clip{clipTotal === 1 ? "" : "s"}
                </>
              )}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

// ---------- clip editor ----------

function srtForClip(clip: Clip): string {
  const fmt = (sec: number) => {
    const h = Math.floor(sec / 3600);
    const m = Math.floor((sec % 3600) / 60);
    const s = Math.floor(sec % 60);
    const ms = Math.round((sec - Math.floor(sec)) * 1000);
    return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")},${String(ms).padStart(3, "0")}`;
  };
  let cues: { start: number; end: number; text: string }[] = [];
  try {
    cues = clip.captionCues ? JSON.parse(clip.captionCues) : [];
  } catch {
    cues = [];
  }
  if (clip.captionText?.trim()) {
    const lines = clip.captionText.split("\n").map((l) => l.trim()).filter(Boolean);
    const dur = (clip.endSec ?? 45) - (clip.startSec ?? 0);
    if (lines.length)
      cues = lines.map((text, i) => ({
        start: (dur * i) / lines.length,
        end: (dur * (i + 1)) / lines.length,
        text,
      }));
  }
  return cues
    .map((c, i) => `${i + 1}\n${fmt(c.start)} --> ${fmt(c.end)}\n${c.text}\n`)
    .join("\n");
}

function downloadTextFile(name: string, text: string) {
  const blob = new Blob([text], { type: "text/plain;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}

// ---------- Fix captions editor (after a clip is ready) ----------

interface CueLine {
  start: number;
  end: number;
  text: string;
}

function initialCues(clip: Clip): CueLine[] {
  const dur = Math.max(1, (clip.endSec ?? 45) - (clip.startSec ?? 0));
  try {
    const parsed = clip.captionCues ? (JSON.parse(clip.captionCues) as CueLine[]) : [];
    const clean = parsed
      .filter((c) => c.text?.trim() && c.end > c.start)
      .sort((a, b) => a.start - b.start);
    if (clean.length) return clean;
  } catch {
    // fall through to caption text
  }
  const lines = (clip.captionText ?? "")
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);
  return lines.map((text, i) => ({
    start: (dur * i) / Math.max(1, lines.length),
    end: (dur * (i + 1)) / Math.max(1, lines.length),
    text,
  }));
}

const SWEARS = [
  "fuck", "fucking", "shit", "bitch", "bastard", "asshole", "dick",
  "pussy", "whore", "slut", "motherfucker", "bc", "mc", "bhenchod",
  "madarchod", "chutiya", "gaandu", "randi",
];

function FixCaptionsEditor({
  clip,
  onClose,
  onProcess,
  showNotice,
}: {
  clip: Clip;
  onClose: () => void;
  onProcess: (jobId: number, reset: boolean, clipId?: number) => void;
  showNotice: (msg: string) => void;
}) {
  const queryClient = useQueryClient();
  const duration = Math.max(1, (clip.endSec ?? 45) - (clip.startSec ?? 0));
  const [cues, setCues] = useState<CueLine[]>(() => initialCues(clip));
  const [past, setPast] = useState<CueLine[][]>([]);
  const [future, setFuture] = useState<CueLine[][]>([]);
  const [playhead, setPlayhead] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [lang, setLang] = useState<"auto" | "english" | "hindi" | "hinglish">("auto");
  const [making, setMaking] = useState(false);
  const [makeNote, setMakeNote] = useState<string | null>(null);
  const [find, setFind] = useState("");
  const [replace, setReplace] = useState("");
  const [captionsOn, setCaptionsOn] = useState(clip.captions);
  const [captionTemplate, setCaptionTemplate] = useState<CaptionTemplate>(clip.captionTemplate);
  const [captionSettings, setCaptionSettings] = useState<CaptionSettings>(
    parseCaptionSettings(clip.captionSettings, clip.captionTemplate),
  );
  const [hook, setHook] = useState(clip.hook ?? "");
  const [hookTemplate, setHookTemplate] = useState<CaptionTemplate>(
    (clip.hookTemplate as CaptionTemplate | null) ?? "box-pop",
  );
  const [hookSettings, setHookSettings] = useState<CaptionSettings>(
    parseCaptionSettings(clip.hookSettings, (clip.hookTemplate as CaptionTemplate | null) ?? "box-pop"),
  );
  const [captionSheetOpen, setCaptionSheetOpen] = useState(false);
  const [hookSheetOpen, setHookSheetOpen] = useState(false);
  const videoRef = useRef<HTMLVideoElement>(null);
  const [audioMode, setAudioMode] = useState<AudioMode>(clip.audioMode);
  const [audioSettings, setAudioSettings] = useState<AudioSettingsUI>(
    parseAudioUI(clip.audioSettings),
  );
  const [normalizeAudio, setNormalizeAudio] = useState(clip.normalizeAudio);
  const [dubLines, setDubLines] = useState<DubLine[]>(() => parseDubLines(clip.dubScript));
  const [dubScriptMode, setDubScriptMode] = useState<AudioMode | null>(
    clip.dubScript ? clip.audioMode : null,
  );
  const [dubAudioUrl, setDubAudioUrl] = useState<string | null>(clip.dubAudioUrl);
  const [dubBusy, setDubBusy] = useState(false);
  const [dubNote, setDubNote] = useState<string | null>(clip.dubNote);

  const applyCues = (next: CueLine[]) => {
    setPast((p) => [...p.slice(-29), cues]);
    setFuture([]);
    setCues([...next].sort((a, b) => a.start - b.start));
  };
  const undo = () => {
    const prev = past[past.length - 1];
    if (!prev) return;
    setPast(past.slice(0, -1));
    setFuture((f) => [cues, ...f]);
    setCues(prev);
  };
  const redo = () => {
    const next = future[0];
    if (!next) return;
    setFuture(future.slice(1));
    setPast((p) => [...p, cues]);
    setCues(next);
  };

  const currentCue = cues.find((c) => playhead >= c.start && playhead < c.end) ?? null;
  const upper = resolveCapitals(captionTemplate, captionSettings) === "all";

  const makeCaptions = async () => {
    setMaking(true);
    setMakeNote("Making captions — reading the video's caption track...");
    try {
      const res = await api.makeClipCaptions({ clipId: clip.id, captionLang: lang });
      setMakeNote(res.note);
      if (res.ok && res.cues.length) {
        applyCues(res.cues);
        queryClient.invalidateQueries({ queryKey: ["clips"] });
      }
    } catch {
      setMakeNote("Captions could not be loaded just now. Try again, or add lines manually.");
    } finally {
      setMaking(false);
    }
  };

  const exportClip = useMutation({
    mutationFn: () =>
      api.rerenderClip({
        clipId: clip.id,
        captionTemplate,
        captionSettings: JSON.stringify(captionSettings),
        captionText: cues.map((c) => c.text).join("\n"),
        captionCues: JSON.stringify(cues),
        captionsOn,
        audioMode,
        audioSettings: JSON.stringify(audioSettings),
        normalizeAudio,
        dubScript:
          audioMode !== "original" && dubLines.length > 0 && dubScriptMode === audioMode
            ? JSON.stringify(dubLines)
            : undefined,
        hook: hook.trim(),
        hookStyle: hook.trim() ? "banner" : "none",
        hookTemplate: hook.trim() ? hookTemplate : null,
        hookSettings: hook.trim() ? JSON.stringify(hookSettings) : null,
      }),
    onSuccess: (data) => {
      queryClient.invalidateQueries({ queryKey: ["clips"] });
      queryClient.invalidateQueries({ queryKey: ["jobs"] });
      if (data.ok && data.jobId) {
        showNotice("Exporting with your fixed captions...");
        onProcess(data.jobId, false, clip.id);
        onClose();
      } else {
        showNotice(data.note);
      }
    },
    onError: (e) =>
      showNotice(e instanceof Error ? e.message : "Export failed. Try again."),
  });

  const seek = (t: number) => {
    const clamped = Math.min(duration, Math.max(0, t));
    setPlayhead(clamped);
    if (videoRef.current) videoRef.current.currentTime = clamped;
  };

  return (
    <div className="fixed inset-0 z-40 overflow-y-auto bg-[var(--bg)]" role="dialog" aria-label="Fix captions editor">
      <div className="mx-auto w-full max-w-[560px] px-4 pb-40 pt-4">
        <div className="flex items-center justify-between gap-3">
          <h2 className="font-[family-name:var(--font-display)] text-2xl font-extrabold">
            Fix captions
          </h2>
          <span className="flex gap-2">
            <button
              type="button"
              aria-label="Undo caption change"
              disabled={past.length === 0}
              onClick={undo}
              className="flex h-11 w-11 items-center justify-center rounded-full bg-[var(--surface)] disabled:opacity-35 active:scale-90"
            >
              <Undo2 className="h-5 w-5" aria-hidden />
            </button>
            <button
              type="button"
              aria-label="Redo caption change"
              disabled={future.length === 0}
              onClick={redo}
              className="flex h-11 w-11 items-center justify-center rounded-full bg-[var(--surface)] disabled:opacity-35 active:scale-90"
            >
              <Redo2 className="h-5 w-5" aria-hidden />
            </button>
            <button
              type="button"
              aria-label="Close fix captions"
              onClick={onClose}
              className="flex h-11 w-11 items-center justify-center rounded-full bg-[var(--surface)] active:scale-90"
            >
              <X className="h-6 w-6" aria-hidden />
            </button>
          </span>
        </div>
        <p className="mt-1 text-sm text-[var(--dim)]">
          Edit the lines on the timeline, then Export — the clip re-renders with
          your captions.
        </p>

        <div className="relative mx-auto mt-4 aspect-[9/16] w-[210px] overflow-hidden rounded-[1.4rem] border border-[var(--border)] bg-black">
          {clip.videoUrl ? (
            <video
              ref={videoRef}
              src={clip.videoUrl}
              poster={clip.coverUrl ?? clip.thumbnailUrl ?? undefined}
              playsInline
              loop
              preload="auto"
              aria-label="Clip preview for caption editing"
              className="absolute inset-0 h-full w-full object-cover"
              onPlay={() => setPlaying(true)}
              onPause={() => setPlaying(false)}
              onTimeUpdate={(e) => setPlayhead(e.currentTarget.currentTime)}
              onClick={() => {
                const v = videoRef.current;
                if (!v) return;
                if (v.paused) void v.play().catch(() => undefined);
                else v.pause();
              }}
            />
          ) : (
            <img
              src={clip.coverUrl ?? clip.thumbnailUrl ?? undefined}
              alt=""
              className="absolute inset-0 h-full w-full object-cover"
            />
          )}
          {captionsOn && currentCue && (
            <span className="pointer-events-none absolute inset-x-2 bottom-[10%] text-center">
              <span
                className="inline-block rounded-md px-2 py-1 font-extrabold leading-snug"
                style={{
                  fontSize: Math.max(11, Math.min(19, captionSettings.fontSize / 3.8)),
                  color: captionSettings.color,
                  backgroundColor: captionSettings.bg ? "rgba(0,0,0,0.72)" : undefined,
                  textShadow: captionSettings.bg
                    ? "none"
                    : `2px 2px 0 ${captionSettings.stroke}`,
                }}
              >
                {upper ? currentCue.text.toUpperCase() : currentCue.text}
              </span>
            </span>
          )}
          {!playing && clip.videoUrl && (
            <button
              type="button"
              aria-label="Play clip preview"
              onClick={() => void videoRef.current?.play().catch(() => undefined)}
              className="absolute inset-0 flex items-center justify-center bg-black/25"
            >
              <span className="flex h-14 w-14 items-center justify-center rounded-full bg-[var(--accent)] text-white">
                <Play className="ml-1 h-7 w-7 fill-white" aria-hidden />
              </span>
            </button>
          )}
        </div>

        <div
          className="relative mt-4 h-16 touch-none select-none overflow-hidden rounded-2xl bg-black/60"
          role="slider"
          aria-label="Caption timeline. Tap or drag to move the playhead."
          aria-valuemin={0}
          aria-valuemax={Math.round(duration)}
          aria-valuenow={Math.round(playhead)}
          aria-valuetext={`${fmtTime(playhead)} of ${fmtTime(duration)}`}
          tabIndex={0}
          onKeyDown={(e) => {
            if (e.key === "ArrowRight") seek(playhead + 1);
            if (e.key === "ArrowLeft") seek(playhead - 1);
          }}
          onPointerDown={(e) => {
            (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
            const rect = e.currentTarget.getBoundingClientRect();
            seek(((e.clientX - rect.left) / rect.width) * duration);
          }}
          onPointerMove={(e) => {
            if (e.buttons !== 1) return;
            const rect = e.currentTarget.getBoundingClientRect();
            seek(((e.clientX - rect.left) / rect.width) * duration);
          }}
        >
          {cues.map((c, i) => (
            <span
              key={i}
              className={`absolute top-2 flex h-9 items-center overflow-hidden rounded-md px-1 text-[9px] font-bold leading-tight ${
                currentCue === c
                  ? "bg-[var(--teal)] text-[#04241f]"
                  : "bg-[var(--accent)]/70 text-white"
              }`}
              style={{
                left: `${(c.start / duration) * 100}%`,
                width: `${Math.max(2, ((c.end - c.start) / duration) * 100)}%`,
              }}
              aria-hidden
            >
              <span className="line-clamp-2">{c.text}</span>
            </span>
          ))}
          <span
            className="absolute inset-y-0 w-[3px] bg-white"
            style={{ left: `${(playhead / duration) * 100}%` }}
            aria-hidden
          />
          <span className="absolute bottom-1 left-2 font-mono text-[11px] font-bold text-white/90">
            {fmtTime(playhead)} / {fmtTime(duration)}
          </span>
        </div>

        <section className="mt-4 rounded-[20px] bg-[var(--surface)] p-5">
          <MonoLabel>Make captions</MonoLabel>
          <div className="mt-3">
            <Segmented
              ariaLabel="Caption language"
              value={lang}
              onChange={setLang}
              options={[
                { value: "auto", label: "Auto" },
                { value: "english", label: "English" },
                { value: "hindi", label: "Hindi" },
                { value: "hinglish", label: "Hinglish" },
              ]}
            />
          </div>
          <button
            type="button"
            disabled={making}
            onClick={() => void makeCaptions()}
            className="mt-3 flex w-full items-center justify-center gap-2 rounded-full bg-[var(--accent)] py-3.5 font-[family-name:var(--font-display)] text-base font-extrabold text-white disabled:opacity-60 active:scale-[0.985]"
          >
            {making ? (
              <>
                <Loader2 className="h-5 w-5 animate-spin" aria-hidden />
                Making captions...
              </>
            ) : (
              <>
                <Captions className="h-5 w-5" aria-hidden />
                Make captions
              </>
            )}
          </button>
          {makeNote && (
            <p className="mt-2 text-sm text-[var(--dim)]" aria-live="polite">{makeNote}</p>
          )}
          <button
            type="button"
            onClick={() => {
              const start = Math.min(playhead, Math.max(0, duration - 1));
              applyCues([
                ...cues,
                { start, end: Math.min(duration, start + 2), text: "What was said" },
              ]);
            }}
            className="mt-3 flex w-full items-center justify-center gap-2 rounded-full bg-[var(--surface-2)] py-3.5 text-base font-extrabold active:scale-[0.985]"
          >
            <Plus className="h-5 w-5" aria-hidden /> Add line at {fmtTime(playhead)}
          </button>
        </section>

        <section className="mt-4 rounded-[20px] bg-[var(--surface)] p-5">
          <MonoLabel>All lines · {cues.length}</MonoLabel>
          {cues.length === 0 ? (
            <p className="mt-3 text-sm leading-relaxed text-[var(--dim)]">
              No caption lines yet. Tap Make captions above, or Add line and
              type what was said.
            </p>
          ) : (
            <ul className="mt-3 space-y-2">
              {cues.map((c, i) => (
                <li
                  key={i}
                  className={`flex items-center gap-2 rounded-2xl p-2 ${
                    currentCue === c ? "bg-[var(--accent)]/15" : "bg-[var(--bg)]"
                  }`}
                >
                  <button
                    type="button"
                    aria-label={`Jump to line ${i + 1} at ${fmtTime(c.start)}`}
                    onClick={() => seek(c.start)}
                    className="shrink-0 rounded-xl bg-[var(--surface-2)] px-2.5 py-2 font-mono text-[11px] font-bold active:scale-95"
                  >
                    {fmtTime(c.start)}
                  </button>
                  <input
                    aria-label={`Caption line ${i + 1}`}
                    value={c.text}
                    maxLength={160}
                    onChange={(e) =>
                      setCues(cues.map((x, j) => (j === i ? { ...x, text: e.target.value } : x)))
                    }
                    className="min-w-0 flex-1 rounded-xl border border-[var(--border)] bg-[var(--surface)] px-3 py-2.5 text-sm outline-none focus:border-[var(--accent)]"
                  />
                  <button
                    type="button"
                    aria-label={`Delete caption line ${i + 1}`}
                    onClick={() => applyCues(cues.filter((_, j) => j !== i))}
                    className="shrink-0 rounded-full bg-[var(--surface-2)] p-2.5 text-[var(--dim)] active:scale-90"
                  >
                    <Trash2 className="h-4 w-4" aria-hidden />
                  </button>
                </li>
              ))}
            </ul>
          )}

          <div className="mt-5 grid grid-cols-2 gap-3">
            <div>
              <p className="mb-2 text-sm font-bold">Timing</p>
              <div className="flex gap-2">
                <button
                  type="button"
                  aria-label="Shift all captions 0.1 seconds earlier"
                  onClick={() =>
                    applyCues(cues.map((c) => ({
                      ...c,
                      start: Math.max(0, c.start - 0.1),
                      end: Math.max(0.1, c.end - 0.1),
                    })))
                  }
                  className="flex-1 rounded-full bg-[var(--surface-2)] py-2.5 text-sm font-extrabold active:scale-95"
                >
                  -0.1s
                </button>
                <button
                  type="button"
                  aria-label="Shift all captions 0.1 seconds later"
                  onClick={() =>
                    applyCues(cues.map((c) => ({
                      ...c,
                      start: Math.min(duration - 0.1, c.start + 0.1),
                      end: Math.min(duration, c.end + 0.1),
                    })))
                  }
                  className="flex-1 rounded-full bg-[var(--surface-2)] py-2.5 text-sm font-extrabold active:scale-95"
                >
                  +0.1s
                </button>
              </div>
            </div>
            <div>
              <p className="mb-2 text-sm font-bold">Clean up</p>
              <button
                type="button"
                onClick={() => {
                  let changed = 0;
                  const next = cues.map((c) => ({
                    ...c,
                    text: c.text.replace(/[A-Za-z]+/g, (w) => {
                      if (SWEARS.includes(w.toLowerCase())) {
                        changed += 1;
                        return `${w[0]}***`;
                      }
                      return w;
                    }),
                  }));
                  if (changed) {
                    applyCues(next);
                    showNotice(`Censored ${changed} swear word${changed === 1 ? "" : "s"}.`);
                  } else {
                    showNotice("No swear words found in these lines.");
                  }
                }}
                className="w-full rounded-full bg-[var(--surface-2)] py-2.5 text-sm font-extrabold active:scale-95"
              >
                Censor swears (F***)
              </button>
            </div>
          </div>

          <div className="mt-4">
            <p className="mb-2 text-sm font-bold">Find &amp; replace</p>
            <div className="flex gap-2">
              <input
                aria-label="Find text in captions"
                value={find}
                maxLength={60}
                onChange={(e) => setFind(e.target.value)}
                placeholder="Find"
                className="min-w-0 flex-1 rounded-2xl border border-[var(--border)] bg-[var(--bg)] px-3.5 py-3 text-sm outline-none focus:border-[var(--accent)]"
              />
              <input
                aria-label="Replace with"
                value={replace}
                maxLength={60}
                onChange={(e) => setReplace(e.target.value)}
                placeholder="Replace with"
                className="min-w-0 flex-1 rounded-2xl border border-[var(--border)] bg-[var(--bg)] px-3.5 py-3 text-sm outline-none focus:border-[var(--accent)]"
              />
              <button
                type="button"
                onClick={() => {
                  if (!find.trim()) {
                    showNotice("Type the word to find first.");
                    return;
                  }
                  let count = 0;
                  const next = cues.map((c) => {
                    const parts = c.text.split(find);
                    count += parts.length - 1;
                    return { ...c, text: parts.join(replace) };
                  });
                  if (count) {
                    applyCues(next);
                    showNotice(`Replaced ${count} match${count === 1 ? "" : "es"}.`);
                  } else {
                    showNotice(`"${find}" was not found in these lines.`);
                  }
                }}
                className="shrink-0 rounded-full bg-[var(--accent)] px-4 text-sm font-extrabold text-white active:scale-95"
              >
                Replace
              </button>
            </div>
          </div>
        </section>

        <section className="mt-4 rounded-[20px] bg-[var(--surface)] p-5">
          <MonoLabel>Style</MonoLabel>
          <div className="mt-3 space-y-3">
            <Toggle
              label="Captions on"
              desc="Burn the edited lines into the exported clip"
              value={captionsOn}
              onChange={setCaptionsOn}
              icon={<Captions className="h-6 w-6 shrink-0 text-[var(--accent)]" aria-hidden />}
            />
            {captionsOn && (
              <StyleRow
                template={captionTemplate}
                settings={captionSettings}
                title={captionTemplateLabel(captionTemplate)}
                desc="Caption style"
                onChange={() => setCaptionSheetOpen(true)}
                surfaceClass="bg-[var(--bg)]"
              />
            )}
            <StyleRow
              template={hookTemplate}
              settings={hookSettings}
              title={hook.trim() ? captionTemplateLabel(hookTemplate) : "No hook"}
              desc="Hook style · start of clip"
              onChange={() => setHookSheetOpen(true)}
              surfaceClass="bg-[var(--bg)]"
            />
          </div>
          <CaptionSheet
            open={captionSheetOpen}
            onClose={() => setCaptionSheetOpen(false)}
            template={captionTemplate}
            settings={captionSettings}
            onTemplate={(t, s) => {
              setCaptionTemplate(t);
              setCaptionSettings(s);
            }}
            onSettings={setCaptionSettings}
            frameUrl={clip.thumbnailUrl}
            showNotice={showNotice}
          />
          <HookSheet
            open={hookSheetOpen}
            onClose={() => setHookSheetOpen(false)}
            hookText={hook}
            onHookText={setHook}
            template={hookTemplate}
            settings={hookSettings}
            onTemplate={(t, s) => {
              setHookTemplate(t);
              setHookSettings({
                ...s,
                position: s.position === "custom" ? "custom" : "top",
                customY: s.position === "custom" ? s.customY : 0.14,
              });
            }}
            onSettings={setHookSettings}
            frameUrl={clip.thumbnailUrl}
            showNotice={showNotice}
          />
        </section>
        <section className="mt-4 rounded-[20px] bg-[var(--surface)] p-5">
          <MonoLabel>Audio</MonoLabel>
          <p className="mt-2 text-sm leading-relaxed text-[var(--dim)]">
            Original sound, or an AI Hindi / English voice speaking these
            lines. Export re-renders the clip with your choice.
          </p>
          <div className="mt-4">
            <AudioSection
              mode={audioMode}
              onMode={(m) => {
                setAudioMode(m);
                rememberAudioChoice(m, audioSettings);
                if (m !== dubScriptMode) {
                  setDubLines([]);
                  setDubAudioUrl(null);
                  setDubNote(null);
                }
              }}
              settings={audioSettings}
              onSettings={(next) => {
                setAudioSettings(next);
                rememberAudioChoice(audioMode, next);
              }}
              normalize={normalizeAudio}
              onNormalize={setNormalizeAudio}
              dubDisabled={cues.length === 0 && dubLines.length === 0}
              dubDisabledNote="No speech found in this clip — Hindi/English voice needs spoken words. Tap Make captions above or add lines manually, then the voice options unlock. Original audio will be used until then."
              showNotice={showNotice}
            />
          </div>
          {audioMode !== "original" && (
            <DubScriptEditor
              lines={dubLines}
              onLines={setDubLines}
              audioUrl={dubAudioUrl}
              busy={dubBusy}
              note={dubNote}
              generateLabel={
                dubLines.length
                  ? "Regenerate voice"
                  : `Make ${audioMode === "hindi" ? "Hindi" : "English"} voice`
              }
              bgVol={audioSettings.bgVol}
              muteOriginal={audioSettings.muteOriginal}
              getVideo={() => videoRef.current}
              showNotice={showNotice}
              onGenerate={() => {
                setDubBusy(true);
                setDubNote(
                  `Writing the ${audioMode === "hindi" ? "Hindi" : "English"} script and generating the voice...`,
                );
                void api
                  .previewDub({
                    clipId: clip.id,
                    mode: audioMode,
                    audioSettings: JSON.stringify(audioSettings),
                    lines:
                      dubLines.length > 0 && dubScriptMode === audioMode
                        ? dubLines
                        : undefined,
                  })
                  .then((res) => {
                    setDubNote(res.note);
                    if (res.ok) {
                      setDubLines(res.script);
                      setDubScriptMode(audioMode);
                      setDubAudioUrl(res.audioUrl);
                      queryClient.invalidateQueries({ queryKey: ["clips"] });
                    }
                  })
                  .catch(() =>
                    setDubNote("Voice generation failed. Tap again to retry."),
                  )
                  .finally(() => setDubBusy(false));
              }}
            />
          )}
        </section>

      </div>

      <div className="pb-safe pointer-events-none fixed inset-x-0 bottom-0 z-50 px-4">
        <div className="pointer-events-auto mx-auto mb-3 flex max-w-[560px] gap-3">
          <button
            type="button"
            onClick={onClose}
            className="rounded-full bg-[var(--surface)] px-6 py-4 font-[family-name:var(--font-display)] text-base font-extrabold active:scale-[0.985]"
          >
            Done
          </button>
          <button
            type="button"
            disabled={exportClip.isPending}
            onClick={() => exportClip.mutate()}
            className="flex flex-1 items-center justify-center gap-2 rounded-full bg-[var(--accent)] py-4 font-[family-name:var(--font-display)] text-lg font-extrabold text-white shadow-[0_10px_36px_rgba(47,124,255,0.35)] transition active:scale-[0.985] disabled:opacity-60"
          >
            {exportClip.isPending ? (
              <>
                <Loader2 className="h-6 w-6 animate-spin" aria-hidden />
                Exporting...
              </>
            ) : (
              <>
                <Download className="h-6 w-6" aria-hidden />
                Export
              </>
            )}
          </button>
        </div>
      </div>
    </div>
  );
}

function ClipEditor({
  clip,
  onClose,
  onProcess,
  showNotice,
}: {
  clip: Clip;
  onClose: () => void;
  onProcess: (jobId: number, reset: boolean, clipId?: number) => void;
  showNotice: (msg: string) => void;
}) {
  const queryClient = useQueryClient();
  const duration = (clip.endSec ?? 45) - (clip.startSec ?? 0);
  const [startSec, setStartSec] = useState(clip.startSec ?? 0);
  const [endSec, setEndSec] = useState(clip.endSec ?? (clip.startSec ?? 0) + 45);
  const [layout, setLayout] = useState<Layout>(clip.layout);
  const [layoutSettings, setLayoutSettings] = useState<LayoutSettings>(
    parseLayoutSettings(clip.layoutSettings),
  );
  const [showGuides, setShowGuides] = useState(false);
  const [captionsOn, setCaptionsOn] = useState(clip.captions);
  const [captionTemplate, setCaptionTemplate] = useState<CaptionTemplate>(clip.captionTemplate);
  const [captionSettings, setCaptionSettings] = useState<CaptionSettings>(
    parseCaptionSettings(clip.captionSettings, clip.captionTemplate),
  );
  const [captionText, setCaptionText] = useState(clip.captionText ?? "");
  const [hook, setHook] = useState(clip.hook ?? "");
  const [hookStyle, setHookStyle] = useState(clip.hookStyle);
  const [hookTemplate, setHookTemplate] = useState<CaptionTemplate>(
    (clip.hookTemplate as CaptionTemplate | null) ?? "box-pop",
  );
  const [hookSettings, setHookSettings] = useState<CaptionSettings>(
    parseCaptionSettings(clip.hookSettings, (clip.hookTemplate as CaptionTemplate | null) ?? "box-pop"),
  );
  const [hookSheetOpen, setHookSheetOpen] = useState(false);
  const [watermark, setWatermark] = useState(clip.watermark ?? "");
  const [quality, setQuality] = useState<"data" | "fast" | "hd">(clip.quality);
  const [progressBar, setProgressBar] = useState(false);
  const [normalizeAudio, setNormalizeAudio] = useState(clip.normalizeAudio);
  const [audioMode, setAudioMode] = useState<AudioMode>(clip.audioMode);
  const [audioSettings, setAudioSettings] = useState<AudioSettingsUI>(
    parseAudioUI(clip.audioSettings),
  );
  const [dubLines, setDubLines] = useState<DubLine[]>(() => parseDubLines(clip.dubScript));
  const [dubScriptMode, setDubScriptMode] = useState<AudioMode | null>(
    clip.dubScript ? clip.audioMode : null,
  );
  const [dubAudioUrl, setDubAudioUrl] = useState<string | null>(clip.dubAudioUrl);
  const [dubBusy, setDubBusy] = useState(false);
  const [dubNote, setDubNote] = useState<string | null>(clip.dubNote);
  const editorVideoRef = useRef<HTMLVideoElement>(null);
  const [punchZoom, setPunchZoom] = useState(false);
  const [coverAt, setCoverAt] = useState(1);
  // Sharp real frame at the clip start for placing boxes — the editor
  // used to show only the thumbnail, so boxes could not be adjusted.
  const [editorFrame, setEditorFrame] = useState<{
    url: string | null;
    status: "idle" | "loading" | "ready" | "error";
  }>({ url: null, status: "idle" });
  const loadEditorFrame = (force = false) => {
    if (!clip.sourceUrl || clip.platform === "upload") return;
    if (!force && editorFrame.status === "loading") return;
    setEditorFrame((prev) => ({ ...prev, status: "loading" }));
    void api
      .getLayoutFrame({ url: clip.sourceUrl, atSec: clip.startSec ?? 0 })
      .then((res) => {
        if (res.ok && res.frameBase64)
          setEditorFrame({
            url: `data:image/jpeg;base64,${res.frameBase64}`,
            status: "ready",
          });
        else setEditorFrame((prev) => ({ ...prev, status: "error" }));
      })
      .catch(() => setEditorFrame((prev) => ({ ...prev, status: "error" })));
  };
  useEffect(() => {
    loadEditorFrame();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [clip.id]);

  const invalidate = () => {
    queryClient.invalidateQueries({ queryKey: ["clips"] });
    queryClient.invalidateQueries({ queryKey: ["jobs"] });
  };
  const rerender = useMutation({
    mutationFn: () =>
      api.rerenderClip({
        clipId: clip.id,
        startSec,
        endSec,
        layout,
        layoutSettings: JSON.stringify(layoutSettings),
        captionTemplate,
        captionSettings: JSON.stringify(captionSettings),
        captionText,
        captionsOn,
        hook: hook.trim(),
        hookStyle: hookStyle as "banner" | "lime" | "minimal" | "none",
        hookTemplate: hookStyle === "none" ? null : hookTemplate,
        hookSettings: hookStyle === "none" ? null : JSON.stringify(hookSettings),
        watermark: watermark.trim(),
        progressBar,
        normalizeAudio,
        audioMode,
        audioSettings: JSON.stringify(audioSettings),
        dubScript:
          audioMode !== "original" && dubLines.length > 0 && dubScriptMode === audioMode
            ? JSON.stringify(dubLines)
            : undefined,
        punchZoom,
        quality,
      }),
    onSuccess: (data) => {
      invalidate();
      if (data.ok && data.jobId) {
        showNotice("Re-rendering this clip from the cached segment...");
        onProcess(data.jobId, false, clip.id);
        onClose();
      } else {
        showNotice(data.note);
      }
    },
    onError: (e) =>
      showNotice(e instanceof Error ? e.message : "Re-render failed. Try again."),
  });
  const cover = useMutation({
    mutationFn: () => api.makeCover({ clipId: clip.id, atSec: coverAt }),
    onSuccess: (data) => {
      invalidate();
      showNotice(data.note);
    },
    onError: () => showNotice("Cover could not be created. Try again."),
  });

  const maxEnd = clip.sourceDurationSec ?? Math.max(endSec, (clip.endSec ?? 0) + 120);
  const previewCaptionSettings = captionSettings;

  return (
    <div className="fixed inset-0 z-40 overflow-y-auto bg-[var(--bg)]" role="dialog" aria-label="Clip editor">
      <div className="mx-auto w-full max-w-[560px] px-4 pb-40 pt-4">
        <div className="flex items-center justify-between gap-3">
          <h2 className="font-[family-name:var(--font-display)] text-2xl font-extrabold">
            Edit clip
          </h2>
          <button
            type="button"
            aria-label="Close clip editor"
            onClick={onClose}
            className="flex h-11 w-11 items-center justify-center rounded-full bg-[var(--surface)] active:scale-90"
          >
            <X className="h-6 w-6" aria-hidden />
          </button>
        </div>
        <p className="mt-1 text-sm text-[var(--dim)]">
          Changes re-render only this clip from the cached segment, so it stays fast.
        </p>

        <div className="mt-5 flex items-start gap-4">
          <div className="w-[140px] shrink-0 sm:w-[170px]">
            {clip.videoUrl && clip.status === "ready" ? (
              <video
                ref={editorVideoRef}
                src={clip.videoUrl}
                poster={clip.coverUrl ?? clip.thumbnailUrl ?? undefined}
                controls
                autoPlay
                muted
                loop
                playsInline
                preload="auto"
                aria-label="Current clip video"
                className="aspect-[9/16] w-full rounded-2xl border border-[var(--border)] bg-black object-cover"
              />
            ) : (
              <ClipPreview
                layout={layout}
                settings={layoutSettings}
                hook={hook}
                hookStyle={hookStyle}
                captions={captionsOn}
                captionTemplate={captionTemplate}
                captionSettings={previewCaptionSettings}
                durationSec={Math.max(1, endSec - startSec)}
                platform={clip.platform}
                thumbnailUrl={clip.thumbnailUrl}
                showGuides={showGuides}
                watermark={watermark}
              />
            )}
          </div>
          <div className="min-w-0 flex-1">
            <p className="font-[family-name:var(--font-display)] text-base font-bold">
              {layoutLabel(layout)} · {quality === "hd" ? "1080x1920" : "720x1280"}
            </p>
            <p className="mt-1 text-sm text-[var(--dim)]">
              {fmtTime(startSec)} to {fmtTime(endSec)} · {Math.max(0, endSec - startSec)}s
            </p>
            <button
              type="button"
              aria-pressed={showGuides}
              onClick={() => setShowGuides((g) => !g)}
              className={`mt-3 rounded-full px-3.5 py-2 text-xs font-bold active:scale-95 ${
                showGuides ? "bg-[var(--accent)] text-[var(--on-accent)]" : "bg-[var(--surface)] text-[var(--dim)]"
              }`}
            >
              Safe-area guides {showGuides ? "on" : "off"}
            </button>
            {showGuides && (
              <div className="mt-3 w-[110px]">
                <ClipPreview
                  layout={layout}
                  settings={layoutSettings}
                  hook={hook}
                  hookStyle={hookStyle}
                  captions={captionsOn}
                  captionTemplate={captionTemplate}
                  captionSettings={previewCaptionSettings}
                  durationSec={Math.max(1, endSec - startSec)}
                  platform={clip.platform}
                  showGuides
                  watermark={watermark}
                />
              </div>
            )}
          </div>
        </div>

        <section className="mt-6 rounded-[20px] bg-[var(--surface)] p-5">
          <MonoLabel>Trim</MonoLabel>
          <div className="mt-4 flex items-end gap-3">
            <TimeField
              label="Start time"
              value={fmtTime(startSec)}
              placeholder="11:00"
              onChange={(_text, seconds) => {
                if (seconds !== null) {
                  setStartSec(seconds);
                  if (endSec <= seconds + 2)
                    setEndSec(Math.min(maxEnd, seconds + Math.max(5, duration)));
                }
              }}
            />
            <span className="pb-3.5 font-mono text-lg font-extrabold text-[var(--dim)]" aria-hidden>
              →
            </span>
            <TimeField
              label="End time"
              value={fmtTime(endSec)}
              placeholder="11:45"
              onChange={(_text, seconds) => {
                if (seconds !== null) setEndSec(Math.max(startSec + 3, seconds));
              }}
            />
          </div>
          <p className="mt-2 text-sm text-[var(--dim)]">
            Type digits and they format as real time — 1100 becomes 11:00, 530
            becomes 5:30.
          </p>
          <div className="mt-4 space-y-4">
            <SliderRow
              label="Start time slider"
              value={startSec}
              min={0}
              max={Math.max(0, maxEnd - 3)}
              step={1}
              format={(v) => fmtTime(v)}
              onChange={(v) => {
                setStartSec(v);
                if (endSec <= v + 2) setEndSec(Math.min(maxEnd, v + Math.max(5, duration)));
              }}
            />
            <SliderRow
              label="End time slider"
              value={endSec}
              min={3}
              max={maxEnd}
              step={1}
              format={(v) => fmtTime(v)}
              onChange={(v) => setEndSec(Math.max(startSec + 3, v))}
            />
            <p className="text-xs text-[var(--dim)]">
              Clip length: {Math.max(0, endSec - startSec)} seconds.
              {clip.sourceDurationSec ? ` Source is ${fmtTime(clip.sourceDurationSec)} long.` : ""}
            </p>
          </div>
        </section>

        <section className="mt-4 rounded-[20px] bg-[var(--surface)] p-5">
          <MonoLabel>Layout</MonoLabel>
          <h3 className="mt-3 font-[family-name:var(--font-display)] text-lg font-extrabold">
            Pick a style, then place the boxes
          </h3>
          <div className="mt-4 grid grid-cols-4 gap-2.5" role="group" aria-label="Clip layout">
            {LAYOUTS.filter((l) => l.group === "Styles" || l.value === layout).map((l) => (
              <button
                key={l.value}
                type="button"
                aria-pressed={layout === l.value}
                aria-label={`${l.label} layout. ${l.desc}`}
                onClick={() => setLayout(l.value)}
                className={`rounded-[1.4rem] border-2 px-1 py-3.5 text-center transition active:scale-[0.97] ${
                  layout === l.value
                    ? "border-[#2dd4bf] bg-[#2dd4bf]/12 shadow-[0_0_0_1px_rgba(45,212,191,0.35)]"
                    : "border-[var(--border)] bg-[#050f1f]"
                }`}
              >
                <LayoutDiagram layout={l.value} />
                <span className={`mt-2.5 block whitespace-nowrap text-[10px] font-extrabold leading-tight ${layout === l.value ? "text-[#2dd4bf]" : "text-[var(--dim)]"}`}>{l.label}</span>
              </button>
            ))}
          </div>
          <BoxEditor
            layout={layout}
            settings={layoutSettings}
            onChange={setLayoutSettings}
            frameUrl={editorFrame.url ?? clip.thumbnailUrl}
            frameAtSec={clip.startSec}
            frameKind={editorFrame.url ? "frame" : "thumbnail"}
            frameLoading={editorFrame.status === "loading"}
            frameTargetSec={clip.startSec}
            onRetryFrame={
              clip.sourceUrl && clip.platform !== "upload"
                ? () => loadEditorFrame(true)
                : undefined
            }
          />
          <TemplatesBar
            kind="layout"
            currentLayout={layout}
            currentSettings={JSON.stringify(layoutSettings)}
            showNotice={showNotice}
            onApply={(t) => {
              if (t.layout) setLayout(t.layout);
              setLayoutSettings(parseLayoutSettings(t.settings));
              showNotice(`Applied template "${t.name}".`);
            }}
          />
        </section>

        <section className="mt-4 rounded-[20px] bg-[var(--surface)] p-5">
          <MonoLabel>Captions</MonoLabel>
          <div className="mt-4 space-y-3">
            <Toggle
              label="Burned-in captions"
              desc="Turn off for a clean clip with no caption text"
              value={captionsOn}
              onChange={setCaptionsOn}
              icon={<Captions className="h-6 w-6 shrink-0 text-[var(--accent)]" aria-hidden />}
            />
            {captionsOn && (
              <CaptionPicker
                template={captionTemplate}
                settings={captionSettings}
                onTemplate={(t, s) => {
                  setCaptionTemplate(t);
                  setCaptionSettings(s);
                }}
                onSettings={setCaptionSettings}
              />
            )}
            <div>
              <p className="mb-2 text-sm font-semibold">Caption text</p>
              <textarea
                {...FIELDS.rerenderClip.captionText}
                aria-label="Caption text, one line per caption"
                value={captionText}
                onChange={(e) => setCaptionText(e.target.value)}
                rows={6}
                placeholder={
                  "No captions were found for this source yet.\nType your lines here, one per line, and they will be burned in evenly across the clip."
                }
                className="w-full rounded-2xl border border-[var(--border)] bg-[var(--bg)] p-3.5 text-sm leading-relaxed outline-none placeholder:text-[var(--dim)]/70 focus:border-[var(--accent)]"
              />
              <p className="mt-1.5 text-xs text-[var(--dim)]">
                One line per caption. Edited lines are spread evenly across the clip when
                you re-render. Clear the box to go back to the original timed captions.
              </p>
              <div className="mt-3 flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={() => {
                    const srt = srtForClip({ ...clip, captionText, startSec, endSec });
                    if (!srt.trim()) {
                      showNotice("There are no captions to export yet.");
                      return;
                    }
                    downloadTextFile(`clip-${clip.id}.srt`, srt);
                    showNotice("SRT file downloaded.");
                  }}
                  className="inline-flex items-center gap-1.5 rounded-full bg-[var(--surface-2)] px-4 py-2.5 text-sm font-bold active:scale-95"
                >
                  <Download className="h-4 w-4" aria-hidden /> Export .srt
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setCaptionText(clip.captionText ?? "");
                    showNotice("Caption text reset to the generated version. Re-render to apply.");
                  }}
                  className="inline-flex items-center gap-1.5 rounded-full bg-[var(--surface-2)] px-4 py-2.5 text-sm font-bold active:scale-95"
                >
                  <Wand2 className="h-4 w-4" aria-hidden /> Regenerate captions
                </button>
              </div>
            </div>
          </div>
        </section>

        <section className="mt-4 rounded-[20px] bg-[var(--surface)] p-5">
          <MonoLabel>Audio</MonoLabel>
          <p className="mt-2 text-sm leading-relaxed text-[var(--dim)]">
            Original sound, or an AI Hindi / English voice speaking these
            lines. Re-render applies your choice to this clip.
          </p>
          <div className="mt-4">
            <AudioSection
              mode={audioMode}
              onMode={(m) => {
                setAudioMode(m);
                rememberAudioChoice(m, audioSettings);
                if (m !== dubScriptMode) {
                  setDubLines([]);
                  setDubAudioUrl(null);
                  setDubNote(null);
                }
              }}
              settings={audioSettings}
              onSettings={(next) => {
                setAudioSettings(next);
                rememberAudioChoice(audioMode, next);
              }}
              normalize={normalizeAudio}
              onNormalize={setNormalizeAudio}
              dubDisabled={!captionText.trim() && dubLines.length === 0}
              dubDisabledNote="No speech found in this clip — Hindi/English voice needs spoken words. Add the spoken lines in Caption text above, then the voice options unlock. Original audio will be used until then."
              showNotice={showNotice}
            />
          </div>
          {audioMode !== "original" && (
            <DubScriptEditor
              lines={dubLines}
              onLines={setDubLines}
              audioUrl={dubAudioUrl}
              busy={dubBusy}
              note={dubNote}
              generateLabel={
                dubLines.length
                  ? "Regenerate voice"
                  : `Make ${audioMode === "hindi" ? "Hindi" : "English"} voice`
              }
              bgVol={audioSettings.bgVol}
              muteOriginal={audioSettings.muteOriginal}
              getVideo={() => editorVideoRef.current}
              showNotice={showNotice}
              onGenerate={() => {
                setDubBusy(true);
                setDubNote(
                  `Writing the ${audioMode === "hindi" ? "Hindi" : "English"} script and generating the voice...`,
                );
                void api
                  .previewDub({
                    clipId: clip.id,
                    mode: audioMode,
                    audioSettings: JSON.stringify(audioSettings),
                    lines:
                      dubLines.length > 0 && dubScriptMode === audioMode
                        ? dubLines
                        : undefined,
                  })
                  .then((res) => {
                    setDubNote(res.note);
                    if (res.ok) {
                      setDubLines(res.script);
                      setDubScriptMode(audioMode);
                      setDubAudioUrl(res.audioUrl);
                      queryClient.invalidateQueries({ queryKey: ["clips"] });
                    }
                  })
                  .catch(() =>
                    setDubNote("Voice generation failed. Tap again to retry."),
                  )
                  .finally(() => setDubBusy(false));
              }}
            />
          )}
        </section>

        <section className="mt-4 rounded-[20px] bg-[var(--surface)] p-5">
          <MonoLabel>Hook and finishing</MonoLabel>
          <div className="mt-4 space-y-4">
            <div>
              <p className="mb-2 text-sm font-semibold">Hook title</p>
              <input
                {...FIELDS.rerenderClip.hook}
                aria-label="Hook title"
                value={hook}
                onChange={(e) => setHook(e.target.value)}
                placeholder="Big text at the top of the clip"
                className="w-full rounded-2xl border border-[var(--border)] bg-[var(--bg)] px-4 py-3.5 text-base outline-none placeholder:text-[var(--dim)]/70 focus:border-[var(--accent)]"
              />
              <div className="mt-3">
                <StyleRow
                  template={hookTemplate}
                  settings={hookSettings}
                  title={hookStyle === "none" ? "No hook" : captionTemplateLabel(hookTemplate)}
                  desc="Hook style · first 3 seconds"
                  onChange={() => setHookSheetOpen(true)}
                  surfaceClass="bg-[var(--bg)]"
                />
              </div>
              <div className="mt-2">
                <Segmented
                  ariaLabel="Hook on or off"
                  value={hookStyle === "none" ? "none" : "on"}
                  onChange={(v) => setHookStyle(v === "none" ? "none" : "banner")}
                  options={[
                    { value: "on", label: "Hook on" },
                    { value: "none", label: "No hook" },
                  ]}
                />
              </div>
              <HookSheet
                open={hookSheetOpen}
                onClose={() => setHookSheetOpen(false)}
                hookText={hook}
                onHookText={setHook}
                template={hookTemplate}
                settings={hookSettings}
                onTemplate={(t, s2) => {
                  setHookTemplate(t);
                  setHookSettings({
                    ...s2,
                    position: s2.position === "custom" ? "custom" : "top",
                    customY: s2.position === "custom" ? s2.customY : 0.14,
                  });
                  setHookStyle("banner");
                }}
                onSettings={setHookSettings}
                frameUrl={clip.thumbnailUrl}
                showNotice={showNotice}
              />
            </div>
            <div>
              <p className="mb-2 text-sm font-semibold">Watermark / channel name</p>
              <input
                {...FIELDS.rerenderClip.watermark}
                aria-label="Watermark or channel name"
                value={watermark}
                onChange={(e) => setWatermark(e.target.value)}
                placeholder="For example: @yourchannel"
                className="w-full rounded-2xl border border-[var(--border)] bg-[var(--bg)] px-4 py-3.5 text-base outline-none placeholder:text-[var(--dim)]/70 focus:border-[var(--accent)]"
              />
            </div>
            <div>
              <p className="mb-2 text-sm font-semibold">Render quality</p>
              <Segmented
                ariaLabel="Render quality"
                value={quality}
                onChange={setQuality}
                options={[
                  { value: "data", label: "Save data" },
                  { value: "fast", label: "Standard" },
                  { value: "hd", label: "Best 1080" },
                ]}
              />
            </div>
            <Toggle label="Progress bar" desc="Thin teal bar showing clip progress" value={progressBar} onChange={setProgressBar} />
            <Toggle label="Punch-in zoom" desc="Slow push-in across the clip" value={punchZoom} onChange={setPunchZoom} />
          </div>
        </section>

        <section className="mt-4 rounded-[20px] bg-[var(--surface)] p-5">
          <MonoLabel>Cover image</MonoLabel>
          <p className="mt-2 text-sm leading-relaxed text-[var(--dim)]">
            Make a 9:16 cover from a frame of this clip with the hook text on it.
          </p>
          <div className="mt-4 space-y-3">
            <SliderRow
              label="Cover frame at"
              value={coverAt}
              min={0}
              max={Math.max(1, duration - 1)}
              step={1}
              format={(v) => `${v}s into the clip`}
              onChange={setCoverAt}
            />
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={cover.isPending}
                onClick={() => cover.mutate()}
                className="inline-flex items-center gap-2 rounded-full bg-[var(--surface-2)] px-5 py-3 text-sm font-bold disabled:opacity-60 active:scale-95"
              >
                {cover.isPending ? (
                  <Loader2 className="h-4 w-4 animate-spin" aria-hidden />
                ) : (
                  <ImageDown className="h-4 w-4" aria-hidden />
                )}
                {cover.isPending ? "Making cover..." : "Make cover"}
              </button>
              {clip.coverUrl && (
                <a
                  href={clip.coverUrl}
                  download={`clip-${clip.id}-cover.jpg`}
                  aria-label="Download cover image"
                  className="inline-flex items-center gap-2 rounded-full bg-[var(--accent)] px-5 py-3 text-sm font-extrabold text-[var(--on-accent)] active:scale-95"
                >
                  <Download className="h-4 w-4" aria-hidden /> Download cover
                </a>
              )}
            </div>
            {clip.coverUrl && (
              <img
                src={clip.coverUrl}
                alt="Clip cover preview"
                className="w-28 rounded-2xl border border-[var(--border)]"
              />
            )}
          </div>
        </section>
      </div>

      <div className="pb-safe pointer-events-none fixed inset-x-0 bottom-0 z-50 px-4">
        <div className="pointer-events-auto mx-auto mb-3 max-w-[560px]">
          <button
            type="button"
            disabled={rerender.isPending}
            onClick={() => rerender.mutate()}
            className="flex w-full items-center justify-center gap-2 rounded-full bg-[var(--accent)] py-4 font-[family-name:var(--font-display)] text-lg font-extrabold text-[var(--on-accent)] shadow-[0_10px_36px_rgba(47,124,255,0.22)] transition active:scale-[0.985] disabled:opacity-60"
          >
            {rerender.isPending ? (
              <>
                <Loader2 className="h-6 w-6 animate-spin" aria-hidden />
                Starting re-render...
              </>
            ) : (
              <>
                <Wand2 className="h-6 w-6" aria-hidden />
                Re-render clip
              </>
            )}
          </button>
        </div>
      </div>
    </div>
  );
}

// ---------- clip + job cards ----------

function ClipPlayer({
  clip,
  onClose,
  showNotice,
}: {
  clip: Clip;
  onClose: () => void;
  showNotice: (msg: string) => void;
}) {
  const title = clip.title ?? clip.hook ?? `Moment ${clip.slotIndex + 1}`;
  const { saving, readyFile, save } = useSaveClip(clip, showNotice);
  return (
    <div className="fixed inset-0 z-[60] flex flex-col bg-black" role="dialog" aria-modal="true" aria-label={`Playing clip: ${title}`}>
      <div className="flex items-center justify-between gap-3 px-4 pb-2 pt-safe">
        <p className="min-w-0 truncate text-sm font-bold text-white">{clipFileName(clip)}</p>
        <button
          type="button"
          aria-label="Close player"
          onClick={onClose}
          className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-white/10 text-white active:scale-95"
        >
          <X className="h-5 w-5" aria-hidden />
        </button>
      </div>
      <div className="flex min-h-0 flex-1 items-center justify-center px-3">
        {clip.videoUrl && (
          <video
            src={clip.videoUrl}
            poster={clip.coverUrl ?? clip.thumbnailUrl ?? undefined}
            controls
            autoPlay
            playsInline
            loop
            aria-label={`Clip video: ${title}`}
            className="max-h-full w-full max-w-[430px] rounded-2xl object-contain"
            style={{ aspectRatio: "9 / 16" }}
          />
        )}
      </div>
      <div className="pb-safe px-4 pt-3">
        <button
          type="button"
          disabled={saving !== null}
          onClick={() => void save()}
          className={`flex w-full items-center justify-center gap-2 rounded-full py-4 font-[family-name:var(--font-display)] text-base font-extrabold text-white active:scale-[0.98] disabled:opacity-70 ${
            readyFile ? "bg-[var(--teal)] text-[#04241f]" : "bg-[var(--accent)]"
          }`}
        >
          {saving !== null ? (
            <>
              <Loader2 className="h-5 w-5 animate-spin" aria-hidden />
              Preparing{saving > 0 ? ` ${saving}%` : "..."}
            </>
          ) : readyFile ? (
            <>
              <Share2 className="h-5 w-5" aria-hidden />
              Tap to save MP4
            </>
          ) : (
            <>
              <Share2 className="h-5 w-5" aria-hidden />
              Save to phone
            </>
          )}
        </button>
        {clip.videoUrl && (
          <a
            href={clip.videoUrl}
            download={clipFileName(clip)}
            className="mt-2 flex w-full items-center justify-center gap-2 rounded-full bg-white/10 py-3 text-sm font-bold text-white active:scale-[0.98]"
          >
            <Download className="h-4 w-4" aria-hidden />
            Direct download
            {clip.videoSizeBytes
              ? ` · ${(clip.videoSizeBytes / 1024 / 1024).toFixed(1)} MB`
              : ""}
          </a>
        )}
      </div>
    </div>
  );
}

function ClipCard({
  clip,
  showNotice,
  onEdit,
  onFixCaptions,
}: {
  clip: Clip;
  showNotice: (msg: string) => void;
  onEdit: (clip: Clip) => void;
  onFixCaptions: (clip: Clip) => void;
}) {
  const queryClient = useQueryClient();
  const [expanded, setExpanded] = useState(false);
  const [playing, setPlaying] = useState(false);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState("");
  const [confirmDelete, setConfirmDelete] = useState(false);
  const { saving, readyFile, save } = useSaveClip(clip, showNotice);
  const invalidate = () => {
    queryClient.invalidateQueries({ queryKey: ["clips"] });
    queryClient.invalidateQueries({ queryKey: ["jobs"] });
  };
  const saveCaption = useMutation({
    mutationFn: () => api.updateClipCaption({ clipId: clip.id, seoCaption: draft }),
    onSuccess: () => {
      setEditing(false);
      invalidate();
      showNotice("Caption saved.");
    },
    onError: () => showNotice("Caption could not be saved. Try again."),
  });
  const remove = useMutation({
    mutationFn: () => api.deleteClip({ clipId: clip.id }),
    onSuccess: () => {
      invalidate();
      showNotice("Clip deleted.");
    },
    onError: () => showNotice("Delete failed. Try again."),
  });

  const duration = clip.startSec !== null && clip.endSec !== null ? clip.endSec - clip.startSec : null;
  const title = clip.title ?? clip.hook ?? `Moment ${clip.slotIndex + 1}`;
  const ready = clip.status === "ready" && !!clip.videoUrl;

  const saveCover = async () => {
    if (!clip.coverUrl) return;
    try {
      const file = await fetchFile(clip.coverUrl, `clip_${clip.id}_cover.jpg`, "image/jpeg");
      const result = await saveFileToPhone(file, clip.coverUrl);
      if (result !== "cancelled") showNotice("Cover ready to save.");
    } catch {
      showNotice("The cover could not be downloaded. Try again.");
    }
  };

  return (
    <article className="overflow-hidden rounded-2xl border border-[var(--border)] bg-[var(--surface)]">
      <div className="flex gap-3 p-3">
        <button
          type="button"
          disabled={!ready}
          onClick={() => setPlaying(true)}
          aria-label={ready ? `Play clip: ${title}` : `Clip ${title} is ${clip.status}`}
          className="relative aspect-[9/16] w-[74px] shrink-0 overflow-hidden rounded-2xl bg-black active:scale-[0.97] disabled:active:scale-100"
        >
          {clip.coverUrl || clip.thumbnailUrl ? (
            <img
              src={clip.coverUrl ?? clip.thumbnailUrl ?? undefined}
              alt=""
              className={`absolute inset-0 h-full w-full object-cover ${ready ? "" : "opacity-50 blur-[1px]"}`}
            />
          ) : (
            <LayoutScene layout={clip.layout} settings={parseLayoutSettings(clip.layoutSettings)} />
          )}
          <span className="absolute inset-0 flex items-center justify-center">
            {ready ? (
              <span className="flex h-9 w-9 items-center justify-center rounded-full bg-black/55 text-white">
                <Play className="ml-0.5 h-4 w-4" aria-hidden />
              </span>
            ) : clip.status === "processing" || clip.status === "queued" ? (
              <Loader2 className={`h-6 w-6 text-[var(--teal)] ${clip.status === "processing" ? "animate-spin" : ""}`} aria-hidden />
            ) : (
              <AlertTriangle className="h-6 w-6 text-[var(--alert)]" aria-hidden />
            )}
          </span>
          {duration !== null && (
            <span className="absolute bottom-1 right-1 rounded-full bg-black/65 px-1.5 py-0.5 text-[10px] font-bold text-white">
              {fmtTime(duration)}
            </span>
          )}
        </button>

        <div className="min-w-0 flex-1">
          <p className="truncate font-mono text-[13px] font-bold">{clipFileName(clip)}</p>
          <h3 className="mt-0.5 line-clamp-2 text-sm font-semibold leading-snug text-[var(--text)]/90">
            {title}
          </h3>
          <p className="mt-1 text-xs text-[var(--dim)]">
            {duration !== null ? `${duration}s` : "Auto moment"}
            {clip.videoSizeBytes ? ` · ${(clip.videoSizeBytes / 1024 / 1024).toFixed(1)} MB` : ""}
            {` · ${timeAgo(clip.createdAt)}`}
          </p>
          <p className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] text-[var(--dim)]">
            <StatusPill status={clip.status} />
            <PlatformBadge platform={clip.platform} />
            <span>
              {clip.startSec !== null && clip.endSec !== null
                ? `${fmtTime(clip.startSec)} to ${fmtTime(clip.endSec)}`
                : "Auto-detect moment"}
            </span>
            <span>{layoutLabel(clip.layout)}</span>
            <span className="inline-flex items-center gap-1 font-bold text-[var(--teal)]">
              <Volume2 className="h-3.5 w-3.5" aria-hidden />
              {clip.audioMode === "hindi"
                ? "Hindi voice"
                : clip.audioMode === "english"
                  ? "English voice"
                  : "Original audio"}
            </span>
          </p>
          {!ready && clip.stage && (
            <p className="mt-1.5 text-xs font-semibold text-[var(--teal)]">{clip.stage}</p>
          )}
        </div>
      </div>

      {clip.statusNote && (
        <p
          className={`mx-3 mb-3 rounded-xl px-2.5 py-2 text-[11px] leading-snug ${
            clip.status === "ready"
              ? "bg-[var(--surface-2)] text-[var(--dim)]"
              : "bg-[var(--alert)]/10 text-[var(--alert)]"
          }`}
        >
          {clip.statusNote}
        </p>
      )}

      <div className="flex flex-wrap items-center gap-2 px-3 pb-3">
        {ready && (
          <button
            type="button"
            disabled={saving !== null}
            onClick={() => void save()}
            aria-label={`Save clip to phone: ${title}`}
            className={`flex min-w-[140px] flex-1 items-center justify-center gap-2 rounded-full py-3 text-sm font-extrabold active:scale-[0.98] disabled:opacity-70 ${
              readyFile
                ? "bg-[var(--teal)] text-[#04241f]"
                : "bg-[var(--accent)] text-white"
            }`}
          >
            {saving !== null ? (
              <>
                <Loader2 className="h-4 w-4 animate-spin" aria-hidden />
                Preparing{saving > 0 ? ` ${saving}%` : "..."}
              </>
            ) : readyFile ? (
              <>
                <Share2 className="h-4 w-4" aria-hidden />
                Tap to save MP4
              </>
            ) : (
              <>
                <Share2 className="h-4 w-4" aria-hidden />
                Save to phone
              </>
            )}
          </button>
        )}
        <button
          type="button"
          onClick={() => onEdit(clip)}
          aria-label={`Edit clip: ${title}`}
          className="flex items-center justify-center gap-1.5 rounded-full bg-[var(--surface-2)] px-4 py-3 text-sm font-bold active:scale-[0.98]"
        >
          <Wand2 className="h-4 w-4 text-[var(--accent)]" aria-hidden /> Edit
        </button>
        {ready && (
          <button
            type="button"
            onClick={() => onFixCaptions(clip)}
            aria-label={`Fix captions: ${title}`}
            className="flex items-center justify-center gap-1.5 rounded-full bg-[var(--surface-2)] px-4 py-3 text-sm font-bold active:scale-[0.98]"
          >
            <Captions className="h-4 w-4 text-[var(--teal)]" aria-hidden /> Fix captions
          </button>
        )}
        <button
          type="button"
          aria-expanded={expanded}
          aria-label={expanded ? "Hide clip details" : "More clip options"}
          onClick={() => setExpanded((v) => !v)}
          className="flex h-11 w-11 items-center justify-center rounded-full bg-[var(--surface-2)] active:scale-95"
        >
          <MoreHorizontal className="h-5 w-5" aria-hidden />
        </button>
      </div>

      {expanded && (
        <div className="space-y-3 border-t border-[var(--border)] px-3 py-3">
          {clip.sourceTitle && (
            <p className="line-clamp-2 text-xs text-[var(--dim)]">From: {clip.sourceTitle}</p>
          )}
          <div className="flex flex-wrap gap-2">
            {ready && (
              <button
                type="button"
                onClick={() => setPlaying(true)}
                className="inline-flex items-center gap-1.5 rounded-full bg-[var(--surface-2)] px-3.5 py-2.5 text-sm font-bold active:scale-[0.98]"
              >
                <Play className="h-4 w-4" aria-hidden /> Play
              </button>
            )}
            {ready && clip.videoUrl && (
              <a
                href={clip.videoUrl}
                download={clipFileName(clip)}
                aria-label={`Direct download: ${title}`}
                className="inline-flex items-center gap-1.5 rounded-full bg-[var(--surface-2)] px-3.5 py-2.5 text-sm font-bold active:scale-[0.98]"
              >
                <Download className="h-4 w-4" aria-hidden /> Direct download
              </a>
            )}
            {clip.coverUrl && (
              <button
                type="button"
                onClick={() => void saveCover()}
                aria-label={`Save cover for: ${title}`}
                className="inline-flex items-center gap-1.5 rounded-full bg-[var(--surface-2)] px-3.5 py-2.5 text-sm font-bold active:scale-[0.98]"
              >
                <ImageDown className="h-4 w-4" aria-hidden /> Cover
              </button>
            )}
            {clip.captionCues && (
              <button
                type="button"
                onClick={() => downloadTextFile(`clip_${clip.id}.srt`, srtForClip(clip))}
                className="inline-flex items-center gap-1.5 rounded-full bg-[var(--surface-2)] px-3.5 py-2.5 text-sm font-bold active:scale-[0.98]"
              >
                <Captions className="h-4 w-4" aria-hidden /> .srt
              </button>
            )}
          </div>

          <div className="rounded-2xl bg-[var(--bg)] p-2.5">
            <div className="mb-1.5 flex items-center justify-between gap-2">
              <span className="font-mono text-[10px] uppercase tracking-[0.18em] text-[var(--dim)]">SEO caption</span>
              <span className="flex gap-1">
                {clip.seoCaption && !editing && <CopyButton text={clip.seoCaption} label="Copy" />}
                {!editing && (
                  <button
                    type="button"
                    aria-label="Edit SEO caption"
                    onClick={() => {
                      setDraft(clip.seoCaption ?? "");
                      setEditing(true);
                    }}
                    className="inline-flex items-center gap-1 rounded-full bg-[var(--surface-2)] px-2.5 py-1.5 text-xs font-semibold active:scale-95"
                  >
                    <Pencil className="h-3.5 w-3.5" aria-hidden /> Edit
                  </button>
                )}
              </span>
            </div>
            {editing ? (
              <div>
                <textarea
                  {...FIELDS.updateClipCaption.seoCaption}
                  aria-label="SEO caption text"
                  value={draft}
                  onChange={(e) => setDraft(e.target.value)}
                  rows={5}
                  placeholder="Write your caption and hashtags here..."
                  className="w-full rounded-lg border border-[var(--border)] bg-[var(--surface)] p-2 text-xs leading-relaxed outline-none focus:border-[var(--accent)]"
                />
                <div className="mt-2 flex gap-2">
                  <button
                    type="button"
                    disabled={saveCaption.isPending}
                    onClick={() => saveCaption.mutate()}
                    className="flex-1 rounded-full bg-[var(--accent)] py-2 text-xs font-extrabold text-[var(--on-accent)] disabled:opacity-60 active:scale-[0.98]"
                  >
                    {saveCaption.isPending ? "Saving..." : "Save"}
                  </button>
                  <button
                    type="button"
                    onClick={() => setEditing(false)}
                    className="rounded-full bg-[var(--surface-2)] px-3 py-2 text-xs font-semibold active:scale-95"
                  >
                    Cancel
                  </button>
                </div>
              </div>
            ) : clip.seoCaption ? (
              <p className="whitespace-pre-line text-xs leading-relaxed text-[var(--text)]/90">{clip.seoCaption}</p>
            ) : (
              <p className="text-xs text-[var(--dim)]">
                No caption yet. Tap Edit to write your own, or wait for the suggestion.
              </p>
            )}
          </div>

          {confirmDelete ? (
            <div className="flex items-center gap-2">
              <span className="flex-1 text-xs font-semibold text-[var(--alert)]">Delete for sure?</span>
              <button
                type="button"
                disabled={remove.isPending}
                onClick={() => remove.mutate()}
                className="rounded-full bg-[var(--alert)] px-3 py-2 text-xs font-extrabold text-white disabled:opacity-60 active:scale-95"
              >
                Yes, delete
              </button>
              <button
                type="button"
                onClick={() => setConfirmDelete(false)}
                className="rounded-full bg-[var(--surface-2)] px-3 py-2 text-xs font-semibold active:scale-95"
              >
                No
              </button>
            </div>
          ) : (
            <button
              type="button"
              aria-label={`Delete clip: ${title}`}
              onClick={() => setConfirmDelete(true)}
              className="inline-flex items-center gap-1.5 rounded-full px-2 py-1.5 text-xs font-semibold text-[var(--dim)] active:scale-95"
            >
              <Trash2 className="h-3.5 w-3.5" aria-hidden /> Delete
            </button>
          )}
        </div>
      )}
      {playing && (
        <ClipPlayer clip={clip} onClose={() => setPlaying(false)} showNotice={showNotice} />
      )}
    </article>
  );
}

function JobCard({
  job,
  jobClips,
  onViewClips,
  onProcess,
  showNotice,
}: {
  job: Job;
  jobClips: Clip[];
  onViewClips: (jobId: number) => void;
  onProcess: (jobId: number, reset: boolean, clipId?: number) => void;
  showNotice: (msg: string) => void;
}) {
  const queryClient = useQueryClient();
  const [expanded, setExpanded] = useState(false);
  const [showLog, setShowLog] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [duplicateLayout, setDuplicateLayout] = useState<Layout>(job.layout);
  const [, setTick] = useState(0);
  const isActive = job.status === "queued" || job.status === "processing";
  useEffect(() => {
    if (!isActive) return;
    const t = setInterval(() => setTick((v) => v + 1), 1000);
    return () => clearInterval(t);
  }, [isActive]);
  const invalidate = () => {
    queryClient.invalidateQueries({ queryKey: ["jobs"] });
    queryClient.invalidateQueries({ queryKey: ["clips"] });
  };
  const cancel = useMutation({
    mutationFn: () => api.cancelJob({ jobId: job.id }),
    onSuccess: () => {
      invalidate();
      showNotice("Job cancelled.");
    },
    onError: () => showNotice("Cancel failed. Try again."),
  });
  const duplicate = useMutation({
    mutationFn: () => api.duplicateJob({ jobId: job.id, layout: duplicateLayout }),
    onSuccess: (data) => {
      invalidate();
      if (data.ok && data.jobId) {
        showNotice("Job duplicated. Making clips with the new layout.");
        onProcess(data.jobId, false);
        onViewClips(data.jobId);
      } else {
        showNotice(data.error ?? "Duplicate failed.");
      }
    },
    onError: () => showNotice("Duplicate failed. Try again."),
  });
  const remove = useMutation({
    mutationFn: () => api.deleteJob({ jobId: job.id }),
    onSuccess: () => {
      invalidate();
      showNotice("Job deleted.");
    },
    onError: () => showNotice("Delete failed. Try again."),
  });

  const title = job.sourceTitle ?? job.sourceUrl;
  const active = job.status === "queued" || job.status === "processing";
  const canRetry = job.status === "needs_attention" || job.status === "failed";
  const readyClips = jobClips.filter((c) => c.status === "ready" && c.videoUrl);
  const elapsed = elapsedText(job);

  const downloadAll = async () => {
    showNotice(`Preparing ${readyClips.length} clips...`);
    try {
      const files = await Promise.all(
        readyClips.map((clip) =>
          fetchFile(clip.videoUrl ?? "", clipFileName(clip), "video/mp4"),
        ),
      );
      const nav = navigator as Navigator & {
        canShare?: (data: { files: File[] }) => boolean;
        share?: (data: { files: File[]; title?: string }) => Promise<void>;
      };
      if (nav.share && nav.canShare?.({ files })) {
        await nav.share({ files, title: "My clips" });
        showNotice("Choose Save to Files or your gallery to keep the clips.");
        return;
      }
      for (const file of files) {
        await saveFileToPhone(file, "");
        await new Promise((r) => setTimeout(r, 700));
      }
      showNotice(`Downloading ${files.length} clips one by one.`);
    } catch (e) {
      if (!(e instanceof Error && e.name === "AbortError"))
        showNotice("The clips could not be downloaded. Try saving them one by one.");
    }
  };

  const currentClip =
    jobClips.find((c) => c.status === "processing") ??
    jobClips.find((c) => c.status === "queued");
  const currentIndex = currentClip
    ? jobClips.findIndex((c) => c.id === currentClip.id)
    : -1;
  return (
    <article className="overflow-hidden rounded-[1.8rem] border border-[var(--border)] bg-[var(--surface)]">
      {active && (
        <div className="border-b border-[var(--border)] bg-[var(--accent)]/10 px-4 py-3">
          <p className="flex items-center gap-2 font-mono text-[11px] font-bold uppercase tracking-[0.18em] text-[var(--teal)]">
            <span className="pulse-dot h-2 w-2 rounded-full bg-[var(--teal)]" aria-hidden />
            Making clips · {job.readyClips}/{job.totalClips}
          </p>
          <p className="mt-1.5 text-sm font-bold">
            {currentClip
              ? `Clip ${currentIndex + 1} of ${job.totalClips}${currentClip.startSec !== null ? ` · ${fmtTime(currentClip.startSec)}` : ""}`
              : "Checking your clips..."}
          </p>
          <p className="mt-0.5 text-xs text-[var(--dim)]">
            {currentClip?.stage ?? job.stage ?? "Working..."}
            {elapsed ? ` · ${elapsed} elapsed` : ""}
          </p>
          <p className="mt-1 text-xs text-[var(--dim)]">
            Keep the app open while clips render. If you leave, rendering resumes
            automatically when you come back.
          </p>
          <div className="mt-2.5 flex gap-2">
            <button
              type="button"
              disabled={cancel.isPending}
              onClick={() => cancel.mutate()}
              className="rounded-full bg-[var(--surface-2)] px-4 py-2 text-xs font-bold disabled:opacity-60 active:scale-95"
            >
              Cancel
            </button>
            <button
              type="button"
              aria-expanded={showLog}
              onClick={() => setShowLog((v) => !v)}
              className="rounded-full bg-[var(--surface-2)] px-4 py-2 text-xs font-bold active:scale-95"
            >
              {showLog ? "Hide log" : "View log"}
            </button>
          </div>
          {showLog && (
            <div className="mt-2.5 space-y-1 rounded-2xl bg-[var(--bg)] p-3 font-mono text-[11px] leading-relaxed text-[var(--dim)]">
              <p>Job: {job.stage ?? job.status} · {job.progressPct}%</p>
              {job.statusNote && <p>{job.statusNote}</p>}
              {jobClips.map((c, i) => (
                <p key={c.id}>
                  Clip {i + 1}: {c.status}
                  {c.stage ? ` · ${c.stage}` : ""}
                  {c.startSec !== null && c.endSec !== null
                    ? ` · ${fmtTime(c.startSec)}-${fmtTime(c.endSec)}`
                    : ""}
                  {c.statusNote ? ` · ${c.statusNote}` : ""}
                </p>
              ))}
            </div>
          )}
        </div>
      )}
      <div className="flex gap-3 p-3.5">
        <div className="relative aspect-video w-28 shrink-0 overflow-hidden rounded-2xl bg-[var(--surface-2)] sm:w-36">
          {job.thumbnailUrl ? (
            <img
              src={job.thumbnailUrl}
              alt={job.sourceTitle ? `Thumbnail: ${job.sourceTitle}` : "Video thumbnail"}
              className="absolute inset-0 h-full w-full object-cover"
            />
          ) : (
            <span className="absolute inset-0 flex items-center justify-center">
              {job.platform === "youtube" ? (
                <Youtube className="h-9 w-9 text-[#ff4d4d]" aria-hidden />
              ) : job.platform === "twitch" ? (
                <Twitch className="h-9 w-9 text-[#93c5fd]" aria-hidden />
              ) : job.platform === "kick" ? (
                <span className="font-[family-name:var(--font-display)] text-lg font-extrabold text-[#53fc18]">Kick</span>
              ) : (
                <Smartphone className="h-9 w-9 text-[var(--accent)]" aria-hidden />
              )}
            </span>
          )}
          <span className="absolute bottom-1.5 left-1.5 flex h-6 w-6 items-center justify-center rounded-full bg-black/65">
            <Play className="h-3.5 w-3.5 fill-white text-white" aria-hidden />
          </span>
        </div>
        <div className="min-w-0 flex-1">
          <div className="flex items-start justify-between gap-2">
            <h3 className="line-clamp-2 text-sm font-bold leading-snug">{title}</h3>
            <StatusPill status={job.status} />
          </div>
          <p className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] text-[var(--dim)]">
            <PlatformBadge platform={job.platform} />
            <span className="capitalize">{job.sourceKind}</span>
            {job.sourceAuthor && <span>· {job.sourceAuthor}</span>}
            <span>
              · {new Date(job.createdAt).toLocaleDateString(undefined, { day: "numeric", month: "short" })},{" "}
              {new Date(job.createdAt).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" })}
            </span>
          </p>
          <div className="mt-2.5">
            <div
              className="h-2 overflow-hidden rounded-full bg-[var(--surface-2)]"
              role="progressbar"
              aria-valuenow={job.progressPct}
              aria-valuemin={0}
              aria-valuemax={100}
              aria-label={`Job progress ${job.progressPct} percent`}
            >
              <div
                className={`h-full rounded-full bg-[var(--accent)] transition-all duration-500 ${active ? "animate-pulse" : ""}`}
                style={{ width: `${job.status === "ready" ? 100 : Math.max(3, job.progressPct)}%` }}
              />
            </div>
            <p className="mt-1.5 flex flex-wrap items-center gap-x-2 text-[11px] font-semibold text-[var(--dim)]">
              <span className="text-[var(--accent)]">
                {job.stage ?? STATUS_META[job.status].label}
                {active ? ` · ${job.progressPct}%` : ""}
              </span>
              <span>
                {job.readyClips}/{job.totalClips} clips ready
              </span>
              {elapsed && (
                <span>
                  {active ? "Elapsed" : "Took"} {elapsed}
                </span>
              )}
            </p>
          </div>
        </div>
      </div>

      <div className="px-3.5 pb-3.5">
        <div className="flex flex-wrap gap-1.5 text-[11px] font-semibold">
          {[
            job.mode === "auto"
              ? `Auto · ${job.clipCount} clips · about ${job.clipLengthSec}s`
              : `Manual · ${fmtTime(job.manualStartSec)} to ${fmtTime(job.manualEndSec)}`,
            layoutLabel(job.layout),
            job.captions ? `Captions · ${captionTemplateLabel(job.captionTemplate)}` : "Captions off",
            job.quality === "hd" ? "1080x1920 HD" : "720x1280 Fast",
          ].map((chip) => (
            <span key={chip} className="rounded-full bg-[var(--surface-2)] px-2.5 py-1 text-[var(--dim)]">
              {chip}
            </span>
          ))}
        </div>

        {job.statusNote && (
          <p
            className={`mt-3 rounded-2xl px-3 py-2.5 text-xs leading-relaxed ${
              job.status === "needs_attention" || job.status === "failed"
                ? "bg-[var(--alert)]/10 text-[var(--alert)]"
                : "bg-[var(--bg)] text-[var(--dim)]"
            }`}
          >
            {job.statusNote}
          </p>
        )}

        {(job.hookTitle || job.suggestedHook || job.seoCaption) && (
          <div className="mt-3">
            <button
              type="button"
              aria-expanded={expanded}
              onClick={() => setExpanded((e) => !e)}
              className="inline-flex items-center gap-1 text-xs font-bold text-[var(--accent)] active:scale-95"
            >
              Hook and SEO caption
              <ChevronDown className={`h-4 w-4 transition ${expanded ? "rotate-180" : ""}`} aria-hidden />
            </button>
            {expanded && (
              <div className="mt-2 space-y-2 rounded-2xl bg-[var(--bg)] p-3">
                {(job.hookTitle ?? job.suggestedHook) && (
                  <p className="text-sm font-bold">
                    "{job.hookTitle ?? job.suggestedHook}"
                    {!job.hookTitle && <span className="ml-2 text-[11px] font-semibold text-[var(--dim)]">(suggestion)</span>}
                  </p>
                )}
                {job.seoCaption && (
                  <>
                    <p className="whitespace-pre-line text-xs leading-relaxed text-[var(--text)]/90">{job.seoCaption}</p>
                    <CopyButton text={job.seoCaption} label="Copy caption" />
                  </>
                )}
              </div>
            )}
          </div>
        )}

        <div className="mt-3.5 flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => onViewClips(job.id)}
            className="inline-flex items-center gap-1.5 rounded-full bg-[var(--accent)] px-4 py-2.5 text-sm font-extrabold text-[var(--on-accent)] active:scale-95"
          >
            <Film className="h-4 w-4" aria-hidden /> View clips
          </button>
          {readyClips.length > 1 && (
            <button
              type="button"
              onClick={downloadAll}
              className="inline-flex items-center gap-1.5 rounded-full bg-[var(--surface-2)] px-4 py-2.5 text-sm font-bold active:scale-95"
            >
              <Download className="h-4 w-4" aria-hidden /> Download all ({readyClips.length})
            </button>
          )}
          {canRetry && (
            <button
              type="button"
              onClick={() => {
                showNotice("Retrying. Clips are being made again.");
                onProcess(job.id, true);
              }}
              className="inline-flex items-center gap-1.5 rounded-full bg-[var(--surface-2)] px-4 py-2.5 text-sm font-bold active:scale-95"
            >
              <RotateCcw className="h-4 w-4" aria-hidden /> Retry
            </button>
          )}
          {active && (
            <button
              type="button"
              disabled={cancel.isPending}
              onClick={() => cancel.mutate()}
              className="inline-flex items-center gap-1.5 rounded-full bg-[var(--surface-2)] px-4 py-2.5 text-sm font-bold disabled:opacity-60 active:scale-95"
            >
              <X className="h-4 w-4" aria-hidden /> Cancel
            </button>
          )}
          {job.sourceUrl && (
            <a
              href={job.sourceUrl}
              rel="noreferrer"
              aria-label="Open original video"
              className="inline-flex items-center gap-1.5 rounded-full bg-[var(--surface-2)] px-4 py-2.5 text-sm font-bold active:scale-95"
            >
              <ExternalLink className="h-4 w-4" aria-hidden /> Source
            </a>
          )}
          {confirmDelete ? (
            <span className="inline-flex items-center gap-2">
              <span className="text-xs font-semibold text-[var(--alert)]">Delete for sure?</span>
              <button
                type="button"
                disabled={remove.isPending}
                onClick={() => remove.mutate()}
                className="rounded-full bg-[var(--alert)] px-3 py-2 text-xs font-extrabold text-white disabled:opacity-60 active:scale-95"
              >
                Yes
              </button>
              <button
                type="button"
                onClick={() => setConfirmDelete(false)}
                className="rounded-full bg-[var(--surface-2)] px-3 py-2 text-xs font-semibold active:scale-95"
              >
                No
              </button>
            </span>
          ) : (
            <button
              type="button"
              aria-label={`Delete job: ${title}`}
              onClick={() => setConfirmDelete(true)}
              className="inline-flex items-center gap-1.5 rounded-full px-3 py-2.5 text-sm font-semibold text-[var(--dim)] active:scale-95"
            >
              <Trash2 className="h-4 w-4" aria-hidden /> Delete
            </button>
          )}
        </div>

        <div className="mt-3 flex items-center gap-2 rounded-2xl bg-[var(--bg)] p-2.5">
          <label className="relative min-w-0 flex-1">
            <span className="sr-only">Layout for duplicate job</span>
            <select
              aria-label="Layout for duplicate job"
              value={duplicateLayout}
              onChange={(e) => setDuplicateLayout(e.target.value as Layout)}
              className="w-full appearance-none rounded-xl border border-[var(--border)] bg-[var(--surface)] py-2.5 pl-3 pr-8 text-sm font-semibold outline-none"
            >
              {LAYOUTS.map((l) => (
                <option key={l.value} value={l.value}>
                  {l.label}
                </option>
              ))}
            </select>
            <ChevronDown className="pointer-events-none absolute right-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-[var(--dim)]" aria-hidden />
          </label>
          <button
            type="button"
            disabled={duplicate.isPending}
            onClick={() => duplicate.mutate()}
            className="shrink-0 rounded-xl bg-[var(--surface-2)] px-4 py-2.5 text-sm font-bold disabled:opacity-60 active:scale-95"
          >
            {duplicate.isPending ? "Duplicating..." : "Duplicate with layout"}
          </button>
        </div>
      </div>
    </article>
  );
}

// ---------- My clips tab ----------

type ClipFilter = "all" | "ready" | "active" | "attention";

function ClipsTab({
  view,
  setView,
  clips,
  jobs,
  clipsLoading,
  clipsError,
  jobsLoading,
  jobsError,
  jobsFetching,
  onReload,
  jobFilter,
  clearJobFilter,
  onViewJobClips,
  onProcess,
  goCreate,
  showNotice,
}: {
  view: "clips" | "jobs";
  setView: (v: "clips" | "jobs") => void;
  clips: Clip[];
  jobs: Job[];
  clipsLoading: boolean;
  clipsError: boolean;
  jobsLoading: boolean;
  jobsError: boolean;
  jobsFetching: boolean;
  onReload: () => void;
  jobFilter: number | null;
  clearJobFilter: () => void;
  onViewJobClips: (jobId: number) => void;
  onProcess: (jobId: number, reset: boolean, clipId?: number) => void;
  goCreate: () => void;
  showNotice: (msg: string) => void;
}) {
  const [filter, setFilter] = useState<ClipFilter>("all");
  const [editingClipId, setEditingClipId] = useState<number | null>(null);
  const [fixingClipId, setFixingClipId] = useState<number | null>(null);
  const [doneDismissedFor, setDoneDismissedFor] = useState<number | null>(null);
  const [playingClipId, setPlayingClipId] = useState<number | null>(null);
  const visible = useMemo(() => {
    let list = jobFilter ? clips.filter((c) => c.jobId === jobFilter) : clips;
    if (filter === "ready") list = list.filter((c) => c.status === "ready");
    if (filter === "active") list = list.filter((c) => c.status === "queued" || c.status === "processing");
    if (filter === "attention") list = list.filter((c) => c.status === "needs_attention" || c.status === "failed");
    return list;
  }, [clips, filter, jobFilter]);
  const activeJobs = jobs.filter((j) => j.status === "queued" || j.status === "processing");
  const editingClip = clips.find((c) => c.id === editingClipId) ?? null;
  const fixingClip = clips.find((c) => c.id === fixingClipId) ?? null;
  const playingClip = clips.find((c) => c.id === playingClipId) ?? null;
  const doneJob =
    jobFilter !== null && doneDismissedFor !== jobFilter
      ? jobs.find((j) => j.id === jobFilter) ?? null
      : null;
  const doneClips = doneJob
    ? clips.filter((c) => c.jobId === doneJob.id && c.status === "ready" && c.videoUrl)
    : [];
  const showDone =
    doneJob !== null &&
    doneJob.totalClips > 0 &&
    doneClips.length === doneJob.totalClips;
  const doneTookSec =
    doneJob?.startedAt && doneJob?.finishedAt
      ? Math.max(1, Math.round((Date.parse(doneJob.finishedAt) - Date.parse(doneJob.startedAt)) / 1000))
      : null;
  const readyVisible = visible.filter((c) => c.status === "ready" && c.videoUrl);

  return (
    <div className="mx-auto w-full max-w-[560px] px-4 pb-48 pt-2">
      <div className="flex items-center justify-between gap-3">
        <h1 className="font-[family-name:var(--font-display)] text-[28px] font-extrabold leading-tight">
          {view === "clips" ? `My clips${clips.length ? ` · ${clips.length}` : ""}` : "Jobs"}
        </h1>
        {view === "clips" ? (
          <button
            type="button"
            onClick={() => setView("jobs")}
            className="inline-flex shrink-0 items-center gap-2 rounded-2xl bg-[var(--surface)] px-4 py-3 text-sm font-bold active:scale-95"
          >
            <FolderOpen className="h-4 w-4" aria-hidden /> Open folder
            {activeJobs.length > 0 && (
              <span className="flex h-5 min-w-5 items-center justify-center rounded-full bg-[var(--accent)] px-1 text-[10px] font-extrabold text-[var(--on-accent)]">
                {activeJobs.length}
              </span>
            )}
          </button>
        ) : (
          <span className="flex shrink-0 gap-2">
            <button
              type="button"
              aria-label="Refresh jobs"
              onClick={onReload}
              className="flex h-11 w-11 items-center justify-center rounded-full bg-[var(--surface)] active:scale-90"
            >
              <RefreshCw className={`h-5 w-5 ${jobsFetching ? "animate-spin" : ""}`} aria-hidden />
            </button>
            <button
              type="button"
              onClick={() => setView("clips")}
              className="inline-flex items-center gap-2 rounded-2xl bg-[var(--surface)] px-4 py-3 text-sm font-bold active:scale-95"
            >
              <Film className="h-4 w-4" aria-hidden /> My clips
            </button>
          </span>
        )}
      </div>
      <p className="mt-1 text-sm text-[var(--dim)]">
        {view === "clips"
          ? "Ready clips appear here one by one. Tap a clip to play it, or Save to phone to keep the MP4."
          : activeJobs.length > 0
            ? `${activeJobs.length} job${activeJobs.length === 1 ? " is" : "s are"} being made now. Progress updates on its own.`
            : "Every clipping job is saved here with its stage and progress."}
      </p>

      {activeJobs.length > 0 && view === "clips" && (
        <div className="mt-4 space-y-2">
          {activeJobs.map((job) => (
            <div key={job.id} className="rounded-3xl border border-[var(--accent)]/30 bg-[var(--surface)] p-4">
              <div className="flex items-center justify-between gap-3">
                <p className="min-w-0 flex-1 truncate text-sm font-bold">
                  {job.sourceTitle ?? "Making your clips"}
                </p>
                <span className="shrink-0 rounded-full bg-[var(--accent)]/15 px-2.5 py-1 text-xs font-extrabold text-[var(--accent)]">
                  {job.progressPct}%
                </span>
              </div>
              <div className="mt-2.5 h-2 overflow-hidden rounded-full bg-[var(--surface-2)]">
                <div
                  className="h-full animate-pulse rounded-full bg-[var(--accent)] transition-all duration-500"
                  style={{ width: `${Math.max(3, job.progressPct)}%` }}
                />
              </div>
              <p className="mt-2 font-mono text-[11px] font-bold uppercase tracking-[0.16em] text-[var(--teal)]">
                Making clips · {job.readyClips}/{job.totalClips}
              </p>
              <p className="mt-1 text-xs font-semibold text-[var(--dim)]">
                {job.stage ?? "Making clips"}
                {elapsedText(job) ? ` · ${elapsedText(job)} elapsed` : ""}
              </p>
              <button
                type="button"
                onClick={() => setView("jobs")}
                className="mt-2 rounded-full bg-[var(--surface-2)] px-3.5 py-2 text-xs font-bold active:scale-95"
              >
                View log
              </button>
              {job.statusNote && <p className="mt-1 text-xs text-[var(--dim)]">{job.statusNote}</p>}
            </div>
          ))}
        </div>
      )}

      {view === "clips" ? (
        <>
          {showDone && doneJob && (
            <section
              className="mt-4 rounded-[20px] border border-[var(--teal)]/40 bg-[var(--surface)] p-5"
              aria-label="Clips ready"
            >
              <div className="flex items-start justify-between gap-3">
                <div>
                  <h2 className="flex items-center gap-2 font-[family-name:var(--font-display)] text-xl font-extrabold">
                    <span className="flex h-8 w-8 items-center justify-center rounded-full bg-[var(--teal)] text-[#04241f]">
                      <Check className="h-5 w-5" aria-hidden />
                    </span>
                    {doneClips.length} clip{doneClips.length === 1 ? "" : "s"} ready
                  </h2>
                  {doneTookSec !== null && (
                    <p className="mt-1 text-sm font-semibold text-[var(--dim)]">
                      Took {Math.floor(doneTookSec / 60)}:{String(doneTookSec % 60).padStart(2, "0")}
                    </p>
                  )}
                </div>
                <button
                  type="button"
                  aria-label="Dismiss ready card"
                  onClick={() => setDoneDismissedFor(doneJob.id)}
                  className="rounded-full bg-[var(--surface-2)] p-2 text-[var(--dim)] active:scale-90"
                >
                  <X className="h-4 w-4" aria-hidden />
                </button>
              </div>
              <div className="mt-4 flex gap-3 overflow-x-auto pb-1">
                {doneClips.map((c) => (
                  <button
                    key={c.id}
                    type="button"
                    aria-label={`Play ready clip ${c.slotIndex + 1}`}
                    onClick={() => setPlayingClipId(c.id)}
                    className="relative aspect-[9/16] w-[92px] shrink-0 overflow-hidden rounded-2xl bg-black active:scale-[0.97]"
                  >
                    {(c.coverUrl || c.thumbnailUrl) && (
                      <img
                        src={c.coverUrl ?? c.thumbnailUrl ?? undefined}
                        alt=""
                        className="absolute inset-0 h-full w-full object-cover"
                      />
                    )}
                    <span className="absolute inset-0 flex items-center justify-center">
                      <span className="flex h-10 w-10 items-center justify-center rounded-full bg-black/55 text-white">
                        <Play className="ml-0.5 h-5 w-5 fill-white" aria-hidden />
                      </span>
                    </span>
                    {c.startSec !== null && c.endSec !== null && (
                      <span className="absolute bottom-1.5 right-1.5 rounded-full bg-black/70 px-2 py-0.5 text-[11px] font-bold text-white">
                        {c.endSec - c.startSec}s
                      </span>
                    )}
                  </button>
                ))}
              </div>
              <div className="mt-4 grid grid-cols-2 gap-2.5">
                <button
                  type="button"
                  onClick={() => {
                    setDoneDismissedFor(doneJob.id);
                    clearJobFilter();
                  }}
                  className="rounded-full bg-[var(--accent)] py-3.5 text-sm font-extrabold text-white active:scale-[0.98]"
                >
                  Open My clips
                </button>
                <button
                  type="button"
                  onClick={() => {
                    const first = doneClips[0];
                    if (first) setFixingClipId(first.id);
                  }}
                  className="flex items-center justify-center gap-1.5 rounded-full bg-[var(--surface-2)] py-3.5 text-sm font-extrabold active:scale-[0.98]"
                >
                  <Captions className="h-4 w-4 text-[var(--teal)]" aria-hidden />
                  Fix captions
                </button>
                <button
                  type="button"
                  onClick={() => {
                    const first = doneClips[0];
                    const text =
                      first?.seoCaption ??
                      doneJob.seoCaption ??
                      first?.title ??
                      "My clip";
                    const nav = navigator as Navigator & {
                      share?: (data: { title?: string; text?: string }) => Promise<void>;
                    };
                    if (nav.share) {
                      void nav
                        .share({ title: first?.title ?? "My clip", text })
                        .catch(() => undefined);
                    } else {
                      void copyText(text).then((ok) =>
                        showNotice(ok ? "Title and hashtags copied." : "Copy failed. Open the clip to copy its caption."),
                      );
                    }
                  }}
                  className="flex items-center justify-center gap-1.5 rounded-full bg-[var(--surface-2)] py-3.5 text-sm font-extrabold active:scale-[0.98]"
                >
                  <Share2 className="h-4 w-4 text-[var(--accent)]" aria-hidden />
                  Share title &amp; hashtags
                </button>
                <button
                  type="button"
                  onClick={goCreate}
                  className="flex items-center justify-center gap-1.5 rounded-full bg-[var(--surface-2)] py-3.5 text-sm font-extrabold active:scale-[0.98]"
                >
                  <Scissors className="h-4 w-4 text-[var(--accent)]" aria-hidden />
                  Clip more
                </button>
              </div>
            </section>
          )}
          {jobFilter !== null && (
            <button
              type="button"
              onClick={clearJobFilter}
              className="mt-3 inline-flex items-center gap-1.5 rounded-full bg-[var(--accent)]/15 px-3 py-1.5 text-xs font-bold text-[var(--accent)] active:scale-95"
            >
              Showing clips from one job <X className="h-3.5 w-3.5" aria-hidden />
            </button>
          )}
          <div className="mt-4 rounded-2xl bg-[var(--surface)] p-1">
            <Segmented
              ariaLabel="Clip filter"
              value={filter}
              onChange={setFilter}
              options={[
                { value: "all", label: "All" },
                { value: "ready", label: "Ready" },
                { value: "active", label: "Making" },
                { value: "attention", label: "Attention" },
              ]}
            />
          </div>
          {readyVisible.length > 1 && (
            <button
              type="button"
              onClick={() => {
                void (async () => {
                  showNotice(`Preparing ${readyVisible.length} clips...`);
                  try {
                    const files = await Promise.all(
                      readyVisible.map((clip) =>
                        fetchFile(clip.videoUrl ?? "", clipFileName(clip), "video/mp4"),
                      ),
                    );
                    const nav = navigator as Navigator & {
                      canShare?: (data: { files: File[] }) => boolean;
                      share?: (data: { files: File[]; title?: string }) => Promise<void>;
                    };
                    if (nav.share && nav.canShare?.({ files })) {
                      await nav.share({ files, title: "My clips" });
                      showNotice("Choose Save to Files or your gallery to keep the clips.");
                      return;
                    }
                    for (const file of files) {
                      await saveFileToPhone(file, "");
                      await new Promise((r) => setTimeout(r, 700));
                    }
                    showNotice(`Downloading ${files.length} clips one by one.`);
                  } catch (e) {
                    if (!(e instanceof Error && e.name === "AbortError"))
                      showNotice("The clips could not be downloaded. Try saving them one by one.");
                  }
                })();
              }}
              className="mt-3 inline-flex items-center gap-2 rounded-full bg-[var(--surface)] px-4 py-2.5 text-sm font-bold active:scale-95"
            >
              <Share2 className="h-4 w-4 text-[var(--accent)]" aria-hidden />
              Save all ready ({readyVisible.length})
            </button>
          )}

          {clipsLoading ? (
            <div className="mt-5 space-y-3">
              {[0, 1, 2, 3].map((i) => (
                <div key={i} className="shimmer h-32 rounded-2xl" aria-hidden />
              ))}
            </div>
          ) : clipsError ? (
            <div className="mt-10 text-center">
              <AlertTriangle className="mx-auto h-10 w-10 text-[var(--alert)]" aria-hidden />
              <p className="mt-3 font-semibold">Clips could not be loaded.</p>
              <button
                type="button"
                onClick={onReload}
                className="mt-4 inline-flex items-center gap-2 rounded-full bg-[var(--accent)] px-5 py-2.5 font-bold text-[var(--on-accent)] active:scale-95"
              >
                <RefreshCw className="h-4 w-4" aria-hidden /> Try again
              </button>
            </div>
          ) : visible.length === 0 ? (
            <div className="flex min-h-[46vh] flex-col items-center justify-center text-center">
              <p className="text-xl font-semibold text-[var(--dim)]">
                {clips.length === 0 ? "Welcome to clipkaro" : "Nothing in this filter."}
              </p>
              <p className="mt-1.5 max-w-xs text-base leading-relaxed text-[var(--dim)]">
                {clips.length === 0
                  ? "Paste a YouTube, Twitch or Kick link on the Create tab and your 9:16 clips will show up here — only on this device."
                  : "Choose another filter or make a new clip."}
              </p>
              <button
                type="button"
                onClick={goCreate}
                className="mt-6 inline-flex items-center gap-2 rounded-full bg-[var(--accent)] px-6 py-3 font-[family-name:var(--font-display)] font-extrabold text-[var(--on-accent)] active:scale-95"
              >
                <Scissors className="h-5 w-5" aria-hidden /> Make a clip
              </button>
            </div>
          ) : (
            <div className="mt-5 space-y-3">
              {visible.map((clip) => (
                <ClipCard
                  key={clip.id}
                  clip={clip}
                  showNotice={showNotice}
                  onEdit={(c) => setEditingClipId(c.id)}
                  onFixCaptions={(c) => setFixingClipId(c.id)}
                />
              ))}
            </div>
          )}
        </>
      ) : jobsLoading ? (
        <div className="mt-5 space-y-3">
          {[0, 1, 2].map((i) => (
            <div key={i} className="shimmer h-40 rounded-[1.8rem]" aria-hidden />
          ))}
        </div>
      ) : jobsError ? (
        <div className="mt-10 text-center">
          <AlertTriangle className="mx-auto h-10 w-10 text-[var(--alert)]" aria-hidden />
          <p className="mt-3 font-semibold">Jobs could not be loaded.</p>
          <button
            type="button"
            onClick={onReload}
            className="mt-4 inline-flex items-center gap-2 rounded-full bg-[var(--accent)] px-5 py-2.5 font-bold text-[var(--on-accent)] active:scale-95"
          >
            <RefreshCw className="h-4 w-4" aria-hidden /> Try again
          </button>
        </div>
      ) : jobs.length === 0 ? (
        <div className="flex min-h-[46vh] flex-col items-center justify-center text-center">
          <Layers className="h-10 w-10 text-[var(--dim)]" aria-hidden />
          <p className="mt-4 text-xl font-semibold text-[var(--dim)]">No jobs yet.</p>
          <p className="mt-1.5 max-w-xs text-base text-[var(--dim)]">
            Paste your first link. The job will appear here and its clips in My clips.
          </p>
          <button
            type="button"
            onClick={goCreate}
            className="mt-6 inline-flex items-center gap-2 rounded-full bg-[var(--accent)] px-6 py-3 font-[family-name:var(--font-display)] font-extrabold text-[var(--on-accent)] active:scale-95"
          >
            <Scissors className="h-5 w-5" aria-hidden /> Make a clip
          </button>
        </div>
      ) : (
        <div className="mt-5 space-y-3">
          {jobs.map((job) => (
            <JobCard
              key={job.id}
              job={job}
              jobClips={clips.filter((c) => c.jobId === job.id)}
              onViewClips={onViewJobClips}
              onProcess={onProcess}
              showNotice={showNotice}
            />
          ))}
        </div>
      )}

      {editingClip && (
        <ClipEditor
          clip={editingClip}
          onClose={() => setEditingClipId(null)}
          onProcess={onProcess}
          showNotice={showNotice}
        />
      )}
      {playingClip && (
        <ClipPlayer
          clip={playingClip}
          onClose={() => setPlayingClipId(null)}
          showNotice={showNotice}
        />
      )}
      {fixingClip && (
        <FixCaptionsEditor
          clip={fixingClip}
          onClose={() => setFixingClipId(null)}
          onProcess={onProcess}
          showNotice={showNotice}
        />
      )}
    </div>
  );
}

// ---------- Trending tab ----------

const KIND_FILTERS = [
  "All",
  "Games",
  "Podcast",
  "Just Chatting",
  "IRL",
  "Music",
  "Sports",
  "News",
] as const;

function streamKind(stream: Stream): string {
  if (stream.kind) return stream.kind;
  const hay = `${stream.category ?? ""} ${stream.title}`.toLowerCase();
  if (hay.includes("podcast") || hay.includes("talk show")) return "Podcast";
  if (hay.includes("just chatting")) return "Just Chatting";
  if (hay.includes("irl")) return "IRL";
  if (hay.includes("music") || hay.includes("lofi") || hay.includes("radio")) return "Music";
  if (hay.includes("cricket") || hay.includes("football") || hay.includes("sports")) return "Sports";
  if (hay.includes("news")) return "News";
  return "Games";
}

function gameMatches(stream: Stream, game: string): boolean {
  if (game === "All games") return true;
  const hay = `${stream.category ?? ""} ${stream.title}`.toLowerCase();
  switch (game) {
    case "GTA":
      return hay.includes("gta") || hay.includes("grand theft");
    case "BGMI":
      return hay.includes("bgmi") || hay.includes("battlegrounds mobile");
    case "PUBG Mobile":
      return hay.includes("pubg");
    case "Free Fire":
      return hay.includes("free fire");
    default:
      return hay.includes(game.toLowerCase());
  }
}

function TrendingTab({
  onClipIt,
  goCreate,
  showNotice,
}: {
  onClipIt: (url: string) => void;
  goCreate: () => void;
  showNotice: (msg: string) => void;
}) {
  const queryClient = useQueryClient();
  const [platformFilter, setPlatformFilter] = useState<"all" | "youtube" | "twitch" | "kick">("all");
  const [kind, setKind] = useState<string>("All");
  const [game, setGame] = useState<string>("All games");
  const [language, setLanguage] = useState<"all" | "hindi" | "english" | "hinglish">("all");
  const [search, setSearch] = useState("");
  const [sort, setSort] = useState<"live" | "popular" | "recent">("live");
  const autoRefreshTried = useRef(false);

  const trending = useQuery({
    queryKey: ["trending"],
    queryFn: () => api.listTrending({}),
    refetchInterval: (query) => (query.state.data?.status === "refreshing" ? 4000 : false),
  });
  const refresh = useMutation({
    mutationFn: () => api.refreshTrending({}),
    onSuccess: (data) => {
      queryClient.invalidateQueries({ queryKey: ["trending"] });
      if (!data.ok) showNotice(data.error ?? "Refresh could not start.");
    },
    onError: () => showNotice("Refresh could not start. Try again."),
  });

  const data = trending.data;
  const streams = data?.streams ?? [];
  const isRefreshing = data?.status === "refreshing" || refresh.isPending;

  // Instant suggestions: cached streams render immediately; refresh in the
  // background when stale. The app shell also prefetches on open.
  useEffect(() => {
    if (!data || autoRefreshTried.current) return;
    const stale =
      !data.updatedAt || Date.now() - new Date(data.updatedAt).getTime() > 5 * 60 * 1000;
    if ((streams.length === 0 || stale) && data.status !== "refreshing") {
      autoRefreshTried.current = true;
      refresh.mutate();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data]);

  const matches = (s: Stream, ignore?: "kind" | "game" | "platform" | "language") => {
    if (ignore !== "platform" && platformFilter !== "all" && s.platform !== platformFilter) return false;
    if (ignore !== "kind" && kind !== "All" && streamKind(s) !== kind) return false;
    if (ignore !== "game" && !gameMatches(s, game)) return false;
    if (ignore !== "language" && language !== "all") {
      const lang = (s.language ?? "").toLowerCase();
      if (language === "hindi" && !lang.includes("hindi")) return false;
      if (language === "english" && !lang.includes("english")) return false;
      if (language === "hinglish" && !lang.includes("hinglish") && !lang.includes("hindi")) return false;
    }
    if (search.trim()) {
      const hay = `${s.streamer} ${s.title} ${s.category ?? ""}`.toLowerCase();
      if (!hay.includes(search.trim().toLowerCase())) return false;
    }
    return true;
  };

  const visible = streams
    .filter((s) => matches(s))
    .sort((a, b) => {
      if (sort === "popular") return (b.viewers ?? 0) - (a.viewers ?? 0);
      if (sort === "recent") {
        const at = a.startedAt ? new Date(a.startedAt).getTime() : 0;
        const bt = b.startedAt ? new Date(b.startedAt).getTime() : 0;
        if (at !== bt) return bt - at;
        return new Date(b.fetchedAt).getTime() - new Date(a.fetchedAt).getTime();
      }
      // Live now: balanced mix, most viewers first within each platform round.
      return (b.viewers ?? 0) - (a.viewers ?? 0);
    });

  // Game chips come from the actual live data (categories + kinds present),
  // most streams first, so every chip really filters something.
  const gameFilters = useMemo(() => {
    const counts = new Map<string, number>();
    for (const s of streams) {
      const cat = s.category?.trim();
      if (cat) counts.set(cat, (counts.get(cat) ?? 0) + 1);
      const k = streamKind(s);
      if (k !== "Games") counts.set(k, (counts.get(k) ?? 0) + 1);
    }
    const sorted = [...counts.entries()]
      .filter(([, n]) => n > 0)
      .sort((a, b) => b[1] - a[1])
      .map(([name]) => name);
    const base = ["BGMI", "Free Fire", "GTA", "Valorant", "Minecraft", "PUBG Mobile", "Just Chatting"];
    const merged = [...sorted, ...base.filter((b) => !sorted.includes(b))];
    return ["All games", ...merged.slice(0, 14)];
  }, [streams]);

  const kindCount = (k: string) =>
    streams.filter((s) => (k === "All" || streamKind(s) === k) && matches(s, "kind")).length;
  const gameCount = (g: string) =>
    streams.filter((s) => gameMatches(s, g) && matches(s, "game")).length;
  const platformCount = (p: string) =>
    streams.filter((s) => (p === "all" || s.platform === p) && matches(s, "platform")).length;

  const clearFilters = () => {
    setPlatformFilter("all");
    setKind("All");
    setGame("All games");
    setLanguage("all");
    setSearch("");
  };

  const chip = (active: boolean) =>
    `shrink-0 rounded-full px-4 py-2.5 text-sm font-bold transition active:scale-95 ${
      active
        ? "bg-[var(--accent)] text-white"
        : "border border-[var(--border)] bg-[var(--surface)] text-[var(--dim)]"
    }`;

  return (
    <div className="mx-auto w-full max-w-[560px] px-4 pb-48 pt-2">
      <div className="flex items-start justify-between gap-3">
        <div>
          <h1 className="font-[family-name:var(--font-display)] text-[28px] font-extrabold leading-tight">Live now</h1>
          <p className="mt-0.5 text-sm text-[var(--dim)]">
            {streams.length > 0
              ? `${visible.length} of ${streams.length} live streams${data?.updatedAt ? ` · Updated ${timeAgo(data.updatedAt)}` : ""}${isRefreshing ? " · refreshing..." : ""}`
              : isRefreshing
                ? "Finding live streams..."
                : data?.updatedAt
                  ? `Updated ${timeAgo(data.updatedAt)}`
                  : "Finding live streams..."}
          </p>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <label className="relative">
            <span className="sr-only">Language filter</span>
            <select
              aria-label="Language filter"
              value={language}
              onChange={(e) => setLanguage(e.target.value as typeof language)}
              className="appearance-none rounded-full border border-[var(--border)] bg-[var(--surface)] py-3 pl-4 pr-9 text-sm font-semibold outline-none"
            >
              <option value="all">All languages</option>
              <option value="hindi">Hindi</option>
              <option value="hinglish">Hinglish</option>
              <option value="english">English</option>
            </select>
            <ChevronDown className="pointer-events-none absolute right-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[var(--dim)]" aria-hidden />
          </label>
          <button
            type="button"
            aria-label="Refresh live streams"
            disabled={isRefreshing}
            onClick={() => refresh.mutate()}
            className="flex h-11 w-11 items-center justify-center rounded-full border border-[var(--border)] bg-[var(--surface)] disabled:opacity-60 active:scale-90"
          >
            <RefreshCw className={`h-5 w-5 ${isRefreshing ? "animate-spin" : ""}`} aria-hidden />
          </button>
        </div>
      </div>

      <div className="mt-4">
        <Segmented
          ariaLabel="Sort live streams"
          value={sort}
          onChange={setSort}
          options={[
            { value: "live", label: "Live now" },
            { value: "popular", label: "Popular" },
            { value: "recent", label: "Recent" },
          ]}
        />
      </div>

      <div className="mt-3.5 flex items-center gap-2.5 rounded-2xl border border-[var(--border)] bg-[var(--surface)] px-3.5">
        <Search className="h-5 w-5 shrink-0 text-[var(--dim)]" aria-hidden />
        <input
          aria-label="Search streamer or game"
          placeholder="Search streamer or game"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          className="min-w-0 flex-1 bg-transparent py-3 text-base outline-none placeholder:text-[var(--dim)]/70"
        />
        {search && (
          <button
            type="button"
            aria-label="Clear search"
            onClick={() => setSearch("")}
            className="shrink-0 rounded-full p-1 text-[var(--dim)] active:scale-90"
          >
            <X className="h-5 w-5" aria-hidden />
          </button>
        )}
      </div>

      <div className="mt-3.5 rounded-3xl bg-[var(--surface)] p-1.5">
        <Segmented
          ariaLabel="Platform filter"
          value={platformFilter}
          onChange={setPlatformFilter}
          options={[
            { value: "all", label: `All (${platformCount("all")})` },
            { value: "youtube", label: `YouTube (${platformCount("youtube")})` },
            { value: "twitch", label: `Twitch (${platformCount("twitch")})` },
            { value: "kick", label: `Kick (${platformCount("kick")})` },
          ]}
        />
      </div>

      <div className="no-scrollbar -mx-4 mt-3.5 flex gap-2 overflow-x-auto px-4 pb-1" role="group" aria-label="Category filter">
        {KIND_FILTERS.map((k) => (
          <button
            key={k}
            type="button"
            aria-pressed={kind === k}
            onClick={() => setKind(k)}
            className={chip(kind === k)}
          >
            {k} ({kindCount(k)})
          </button>
        ))}
      </div>
      {(kind === "All" || kind === "Games") && (
        <div className="no-scrollbar -mx-4 mt-2 flex gap-2 overflow-x-auto px-4 pb-1" role="group" aria-label="Game filter">
          {gameFilters.map((g) => (
            <button
              key={g}
              type="button"
              aria-pressed={game === g}
              onClick={() => setGame(g)}
              className={chip(game === g)}
            >
              {g} ({gameCount(g)})
            </button>
          ))}
        </div>
      )}

      {data?.status === "error" && data.error && streams.length > 0 && (
        <div className="mt-4 flex items-start gap-2 rounded-3xl bg-[var(--alert)]/10 px-4 py-3 text-sm font-semibold text-[var(--alert)]">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
          <span className="flex-1">
            Refresh failed, so you are seeing the last saved list. {data.error}
          </span>
          <button
            type="button"
            onClick={() => refresh.mutate()}
            className="shrink-0 rounded-full bg-[var(--surface)] px-3 py-1.5 text-xs font-extrabold text-[var(--text)] active:scale-95"
          >
            Retry
          </button>
        </div>
      )}

      {trending.isPending || (streams.length === 0 && isRefreshing) ? (
        <div className="mt-5 space-y-4" aria-label="Loading live streams">
          {[0, 1, 2].map((i) => (
            <div key={i} className="overflow-hidden rounded-[1.8rem] border border-[var(--border)] bg-[var(--surface)]">
              <div className="shimmer aspect-video" aria-hidden />
              <div className="space-y-2 p-4" aria-hidden>
                <div className="shimmer h-5 w-3/4 rounded-full" />
                <div className="shimmer h-4 w-1/2 rounded-full" />
              </div>
            </div>
          ))}
          <p className="text-center text-sm text-[var(--dim)]">
            Finding live streams...
          </p>
        </div>
      ) : trending.isError ? (
        <div className="mt-10 text-center">
          <AlertTriangle className="mx-auto h-10 w-10 text-[var(--alert)]" aria-hidden />
          <p className="mt-3 font-semibold">Trending could not be loaded.</p>
          <button
            type="button"
            onClick={() => trending.refetch()}
            className="mt-4 inline-flex items-center gap-2 rounded-full bg-[var(--accent)] px-5 py-2.5 font-bold text-white active:scale-95"
          >
            <RefreshCw className="h-4 w-4" aria-hidden /> Try again
          </button>
        </div>
      ) : streams.length === 0 ? (
        <div className="mt-6 rounded-[20px] bg-[var(--surface)] px-6 py-12 text-center">
          <span className="mx-auto flex h-16 w-16 items-center justify-center rounded-full bg-[#12315e]">
            <TrendingUp className="h-8 w-8 text-[var(--accent)]" aria-hidden />
          </span>
          <p className="mt-4 font-[family-name:var(--font-display)] text-lg font-bold">
            Live streams will show here
          </p>
          <p className="mx-auto mt-1.5 max-w-sm text-sm leading-relaxed text-[var(--dim)]">
            The live fetch did not return streams this time. Tap Retry, or paste a
            stream link in Create and clip it directly.
          </p>
          {data?.error && (
            <p className="mx-auto mt-3 max-w-sm rounded-2xl bg-[var(--alert)]/10 px-3 py-2.5 text-xs leading-relaxed text-[var(--alert)]">
              {data.error}
            </p>
          )}
          <div className="mt-6 flex flex-wrap justify-center gap-2.5">
            <button
              type="button"
              disabled={isRefreshing}
              onClick={() => refresh.mutate()}
              className="inline-flex items-center gap-2 rounded-full bg-[var(--accent)] px-6 py-3 font-[family-name:var(--font-display)] font-extrabold text-white disabled:opacity-60 active:scale-95"
            >
              <RefreshCw className={`h-5 w-5 ${isRefreshing ? "animate-spin" : ""}`} aria-hidden />
              {isRefreshing ? "Fetching..." : "Retry live streams"}
            </button>
            <button
              type="button"
              onClick={goCreate}
              className="inline-flex items-center gap-2 rounded-full bg-[var(--surface-2)] px-6 py-3 font-[family-name:var(--font-display)] font-bold active:scale-95"
            >
              <Link2 className="h-5 w-5" aria-hidden /> Paste a link
            </button>
          </div>
        </div>
      ) : visible.length === 0 ? (
        <div className="mt-10 text-center">
          <p className="text-lg font-semibold text-[var(--dim)]">
            No live streams match these filters
          </p>
          <p className="mt-1 text-sm text-[var(--dim)]">
            {streams.length} streams are live in the full list — try a wider filter.
          </p>
          <button
            type="button"
            onClick={clearFilters}
            className="mt-4 rounded-full bg-[var(--surface)] px-5 py-2.5 text-sm font-bold active:scale-95"
          >
            Clear filters
          </button>
        </div>
      ) : (
        <div className="mt-5 space-y-4">
          {visible.map((stream) => (
            <article key={stream.id} className="overflow-hidden rounded-[1.8rem] border border-[var(--border)] bg-[var(--surface)]">
              <div className="relative aspect-video bg-black">
                {stream.thumbnailUrl ? (
                  <img
                    src={stream.thumbnailUrl}
                    alt={`Live thumbnail: ${stream.title}`}
                    loading="lazy"
                    className="absolute inset-0 h-full w-full object-cover"
                  />
                ) : (
                  <span className="absolute inset-0 flex items-center justify-center bg-[var(--surface-2)]">
                    <Play className="h-12 w-12 text-[var(--dim)]" aria-hidden />
                  </span>
                )}
                <span className="absolute left-3 top-3 inline-flex items-center gap-1.5 rounded-lg bg-[#ff3b30] px-2.5 py-1 text-xs font-extrabold tracking-wide text-white">
                  <span className="pulse-dot h-2 w-2 rounded-full bg-white" aria-hidden /> LIVE
                </span>
                <span className="absolute right-3 top-3">
                  <PlatformBadge platform={stream.platform} />
                </span>
              </div>
              <div className="p-4">
                <h3 className="line-clamp-2 font-[family-name:var(--font-display)] text-lg font-bold leading-snug">
                  {stream.title}
                </h3>
                <p className="mt-1.5 text-sm text-[var(--dim)]">
                  {[stream.streamer, stream.category ?? streamKind(stream), stream.language]
                    .filter(Boolean)
                    .join(" · ")}
                  {stream.startedAt ? ` · started ${timeAgo(stream.startedAt)}` : ""}
                </p>
                <div className="mt-3.5 flex items-center justify-between gap-3">
                  <span className="inline-flex items-center gap-1.5 text-sm font-medium text-[var(--dim)]">
                    <Eye className="h-4 w-4" aria-hidden />
                    {stream.viewers !== null ? fmtViewers(stream.viewers) : "Live now"}
                  </span>
                  <button
                    type="button"
                    aria-label={`Clip it: ${stream.title}`}
                    onClick={() => onClipIt(stream.url)}
                    className="inline-flex items-center gap-1.5 rounded-full bg-[var(--accent)] px-5 py-2.5 font-[family-name:var(--font-display)] text-sm font-extrabold text-white active:scale-95"
                  >
                    Clip it <ArrowRight className="h-4 w-4" aria-hidden />
                  </button>
                </div>
              </div>
            </article>
          ))}
          <p className="pb-2 text-center text-xs text-[var(--dim)]">
            Live data fetched {data?.updatedAt ? timeAgo(data.updatedAt) : ""}. Viewer counts may have changed since.
            Tap Clip it and the latest live moment is captured straight from the stream.
          </p>
        </div>
      )}
    </div>
  );
}

// ---------- App shell ----------

export function App() {
  const queryClient = useQueryClient();
  const [tab, setTab] = useState<Tab>("create");
  const [clipsView, setClipsView] = useState<"clips" | "jobs">("clips");
  const [jobFilter, setJobFilter] = useState<number | null>(null);
  const [prefill, setPrefill] = useState<{ url: string; nonce: number }>({ url: "", nonce: 0 });
  const [notice, setNotice] = useState<string | null>(null);
  const processingRef = useRef<Set<number>>(new Set());
  // Rendered parts are held here between steps and sent to joinClip.
  const partsRef = useRef<Map<number, string[]>>(new Map());
  // Uploaded source bytes for upload jobs (render while app stays open).
  const uploadRef = useRef<Map<number, string>>(new Map());

  useEffect(() => {
    if (tab === "create") return;
    try {
      window.history.pushState({ clipkaroTab: tab }, "");
    } catch {
      // History unavailable in this shell; bottom nav still works.
    }
  }, [tab]);

  useEffect(() => {
    const onPop = () => setTab("create");
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);

  useEffect(() => {
    if (!notice) return;
    const t = setTimeout(() => setNotice(null), 4200);
    return () => clearTimeout(t);
  }, [notice]);

  const jobsQuery = useQuery({
    queryKey: ["jobs"],
    queryFn: () => api.listJobs({}),
    staleTime: 4000,
    refetchInterval: (query) =>
      query.state.data?.jobs.some((j) => j.status === "queued" || j.status === "processing")
        ? 2500
        : false,
  });
  const clipsQuery = useQuery({
    queryKey: ["clips"],
    queryFn: () => api.listClips({}),
    staleTime: 4000,
    refetchInterval: (query) =>
      query.state.data?.clips.some((c) => c.status === "queued" || c.status === "processing")
        ? 2500
        : false,
  });

  const jobs = jobsQuery.data?.jobs ?? [];
  const clips = clipsQuery.data?.clips ?? [];
  const activeCount = jobs.filter((j) => j.status === "queued" || j.status === "processing").length;
  const readyCount = clips.filter((c) => c.status === "ready").length;
  const attentionCount = clips.filter(
    (c) => c.status === "needs_attention" || c.status === "failed",
  ).length;

  // Step-machine driver: each processStep call does one unit of work
  // (analyze the link, or download+render one part) inside the action time
  // budget. Rendered parts are held here and joined via joinClip.
  const queueRef = useRef<{ jobId: number; reset: boolean; clipId?: number }[]>([]);
  const laneRef = useRef<Set<string>>(new Set());
  const clipsRef = useRef<Clip[]>([]);
  clipsRef.current = clips;
  const driverIdRef = useRef(
    Math.random().toString(36).slice(2, 10) + Date.now().toString(36),
  );

  const joinRenderedClip = async (clipId: number) => {
    // Fastest join first: server joins stored parts and saves the MP4
    // itself. Chunked client join is the fallback, then background render.
    let joined = false;
    let joinError = "";
    // Direct join returns the whole MP4 in one payload: fine for short
    // clips, a slow transport failure for long ones. Skip it past 40s
    // and go straight to the chunked join.
    const clipRow = clipsRef.current.find((c) => c.id === clipId);
    const clipDur =
      clipRow && clipRow.startSec !== null && clipRow.endSec !== null
        ? clipRow.endSec - clipRow.startSec
        : 0;
    if (clipDur <= 40) {
      try {
        const direct = await api.joinClip({ clipId, partsBase64: [] });
        joined = direct.ok;
        if (!joined) joinError = direct.note;
      } catch (e) {
        joinError = e instanceof Error ? e.message : String(e);
      }
    }
    for (let attempt = 0; attempt < 3 && !joined; attempt++) {
      try {
        const chunks: Uint8Array[] = [];
        let offset = 0;
        let total = Number.POSITIVE_INFINITY;
        let poster: string | null = null;
        while (offset < total) {
          const chunk = await api.joinClipChunk({ clipId, offset, length: 1200000 });
          if (!chunk.ok || !chunk.base64) throw new Error(chunk.note);
          total = chunk.totalBytes;
          if (chunk.posterBase64) poster = chunk.posterBase64;
          const bin = atob(chunk.base64);
          const bytes = new Uint8Array(bin.length);
          for (let k = 0; k < bin.length; k++) bytes[k] = bin.charCodeAt(k);
          chunks.push(bytes);
          offset += bytes.length;
          if (bytes.length === 0) break;
        }
        const all = new Uint8Array(offset);
        let pos = 0;
        for (const c of chunks) {
          all.set(c, pos);
          pos += c.length;
        }
        const saved = await api.saveJoinedClip({
          clipId,
          videoBase64: bytesToBase64(all),
          posterBase64: poster,
        });
        joined = saved.ok;
        if (!joined) joinError = saved.note;
      } catch (e) {
        joinError = e instanceof Error ? e.message : String(e);
        await new Promise((r) => setTimeout(r, 1500));
      }
    }
    if (!joined) {
      const bg = await api
        .spawnAgentRender({ clipId })
        .catch(() => ({ ok: false, note: "" }));
      if (!bg.ok) {
        await api
          .markClipFailed({
            clipId,
            note: `The rendered parts could not be joined into one file after several tries (${joinError.slice(0, 120)}). Tap Retry to make this clip again.`,
          })
          .catch(() => undefined);
      }
    }
    queryClient.invalidateQueries({ queryKey: ["jobs"] });
    queryClient.invalidateQueries({ queryKey: ["clips"] });
  };

  const runLane = async (
    jobId: number,
    clipId: number | undefined,
    isMain: boolean,
  ) => {
    let suggestionTried = false;
    let laneSpawned = false;
    for (let i = 0; i < 500; i++) {
      const heldParts = [...partsRef.current.entries()].map(([cid, parts]) => ({
        clipId: cid,
        count: parts.filter(Boolean).length,
      }));
      let res: Awaited<ReturnType<typeof api.processStep>> | null = null;
      for (let attempt = 0; attempt < 4 && !res; attempt++) {
        try {
          res = await api.processStep({
            jobId,
            clipId,
            heldParts,
            sourceBase64: uploadRef.current.get(jobId),
            driverId: driverIdRef.current,
          });
        } catch {
          // Step hit the action time budget (slow download/render).
          // State is saved, so simply run the same step again.
          await new Promise((r) => setTimeout(r, 1500));
        }
      }
      if (!res) break;
      if (res.note.startsWith("busy:")) {
        await new Promise((r) => setTimeout(r, 3000));
        continue;
      }
      if (res.partBase64 && res.clipId && res.partIndex >= 0) {
        const parts = partsRef.current.get(res.clipId) ?? [];
        parts[res.partIndex] = res.partBase64;
        partsRef.current.set(res.clipId, parts);
      }
      queryClient.invalidateQueries({ queryKey: ["jobs"] });
      queryClient.invalidateQueries({ queryKey: ["clips"] });
      if (isMain && !suggestionTried && i >= 1) {
        suggestionTried = true;
        void api
          .generateSuggestion({ jobId })
          .then(() => {
            queryClient.invalidateQueries({ queryKey: ["jobs"] });
            queryClient.invalidateQueries({ queryKey: ["clips"] });
          })
          .catch(() => undefined);
      }
      // Second lane: once the first clip is rendering, start the next clip
      // in parallel (same driver, different focus clip).
      if (isMain && !laneSpawned && res.clipId) {
        const other = clipsRef.current.find(
          (c) =>
            c.jobId === jobId &&
            c.id !== res.clipId &&
            (c.status === "queued" || c.status === "processing"),
        );
        if (other) {
          laneSpawned = true;
          const key = `${jobId}:${other.id}`;
          if (!laneRef.current.has(key)) {
            laneRef.current.add(key);
            void runLane(jobId, other.id, false).finally(() =>
              laneRef.current.delete(key),
            );
          }
        }
      }
      if (res.needsJoin && res.clipId) await joinRenderedClip(res.clipId);
      if (res.done) break;
      if (!isMain && res.note.includes("is ready")) break;
    }
  };

  const startProcessing = (jobId: number, reset: boolean, clipId?: number) => {
    if (processingRef.current.has(jobId)) return;
    if (queueRef.current.some((q) => q.jobId === jobId)) return;
    // Up to two jobs at once; more wait in line and start automatically.
    if (processingRef.current.size >= 2) {
      queueRef.current.push({ jobId, reset, clipId });
      return;
    }
    processingRef.current.add(jobId);
    void (async () => {
      try {
        if (reset) await api.retryJob({ jobId }).catch(() => undefined);
        await runLane(jobId, clipId, true);
      } catch {
        // Connection dropped; the stuck-job rescue below resumes from
        // saved state on the next poll.
      } finally {
        processingRef.current.delete(jobId);
        queryClient.invalidateQueries({ queryKey: ["jobs"] });
        queryClient.invalidateQueries({ queryKey: ["clips"] });
        const next = queueRef.current.shift();
        if (next) startProcessing(next.jobId, next.reset, next.clipId);
      }
    })();
  };


  // Stuck-job rescue: a queued job that never started, or a processing job
  // with no heartbeat for over 2.5 minutes, is resumed automatically.
  useEffect(() => {
    for (const job of jobs) {
      if (job.status !== "queued" && job.status !== "processing") continue;
      const heartbeatAge = Date.now() - new Date(job.updatedAt).getTime();
      if (!job.startedAt || heartbeatAge > 150000) {
        startProcessing(job.id, false);
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [jobsQuery.data]);

  // Prefetch live suggestions on app open so the Trending tab is instant.
  const trendingPrefetched = useRef(false);
  useEffect(() => {
    if (trendingPrefetched.current) return;
    trendingPrefetched.current = true;
    void (async () => {
      try {
        const data = await queryClient.fetchQuery({
          queryKey: ["trending"],
          queryFn: () => api.listTrending({}),
          staleTime: 60 * 1000,
        });
        const stale =
          !data.updatedAt || Date.now() - new Date(data.updatedAt).getTime() > 5 * 60 * 1000;
        if ((data.streams.length === 0 || stale) && data.status !== "refreshing") {
          await api.refreshTrending({}).catch(() => undefined);
          queryClient.invalidateQueries({ queryKey: ["trending"] });
        }
      } catch {
        // Trending tab handles its own errors when opened.
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Auto-rescue: jobs that were parked with the old "waiting for the
  // replay/VOD" note now clip directly (live capture, or the VOD if the
  // stream has ended). Once per session per job.
  const rescuedRef = useRef<Set<number>>(new Set());
  useEffect(() => {
    for (const job of jobs) {
      if (job.status !== "needs_attention") continue;
      if (rescuedRef.current.has(job.id)) continue;
      const note = `${job.statusNote ?? ""} ${job.stage ?? ""}`.toLowerCase();
      if (note.includes("still live") || note.includes("replay") || note.includes("vod")) {
        rescuedRef.current.add(job.id);
        startProcessing(job.id, true);
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [jobsQuery.data]);

  const tabs: { value: Tab; label: string; icon: React.ReactNode; badge?: number }[] = [
    { value: "create", label: "Create", icon: <SquarePlus className="h-6 w-6" aria-hidden /> },
    {
      value: "clips",
      label: "My clips",
      icon: <Film className="h-6 w-6" aria-hidden />,
      badge: activeCount > 0 ? activeCount : readyCount > 0 ? readyCount : undefined,
    },
    { value: "trending", label: "Trending", icon: <TrendingUp className="h-6 w-6" aria-hidden /> },
  ];

  return (
    <div className="min-h-screen bg-[var(--bg)] text-[var(--text)]">
      <SafeAreaTopScrim backgroundColor="var(--bg)" />
      <AppHeader
        readyCount={readyCount}
        activeCount={activeCount}
        attentionCount={attentionCount}
        jobsCount={jobs.length}
        clipsCount={clips.length}
        onOpenJobs={() => {
          setClipsView("jobs");
          setTab("clips");
        }}
      />
      <main>
        {tab === "create" && (
          <CreateTab
            key={prefill.nonce}
            initialUrl={prefill.url}
            showNotice={setNotice}
            onCreated={(jobId, sourceBase64) => {
              if (sourceBase64) uploadRef.current.set(jobId, sourceBase64);
              startProcessing(jobId, false);
              setJobFilter(jobId);
              setClipsView("clips");
              setTab("clips");
            }}
          />
        )}
        {tab === "clips" && (
          <ClipsTab
            view={clipsView}
            setView={setClipsView}
            clips={clips}
            jobs={jobs}
            clipsLoading={clipsQuery.isPending}
            clipsError={clipsQuery.isError}
            jobsLoading={jobsQuery.isPending}
            jobsError={jobsQuery.isError}
            jobsFetching={jobsQuery.isFetching}
            onReload={() => {
              jobsQuery.refetch();
              clipsQuery.refetch();
            }}
            jobFilter={jobFilter}
            clearJobFilter={() => setJobFilter(null)}
            onViewJobClips={(jobId) => {
              setJobFilter(jobId);
              setClipsView("clips");
            }}
            onProcess={startProcessing}
            goCreate={() => setTab("create")}
            showNotice={setNotice}
          />
        )}
        {tab === "trending" && (
          <TrendingTab
            onClipIt={(url) => {
              setPrefill((p) => ({ url, nonce: p.nonce + 1 }));
              setTab("create");
              setNotice("Stream link filled in Create. Pick your settings and tap Create Clips.");
            }}
            goCreate={() => setTab("create")}
            showNotice={setNotice}
          />
        )}
      </main>

      {notice && (
        <div
          role="status"
          className="pb-safe pointer-events-none fixed inset-x-0 bottom-0 z-[60] flex justify-center px-4"
        >
          <p className="mb-[10.25rem] flex max-w-md items-center gap-2 rounded-full bg-[var(--surface-2)] px-4 py-2.5 text-center text-sm font-semibold shadow-[0_10px_36px_rgba(0,0,0,0.5)]">
            <Check className="h-4 w-4 shrink-0 text-[var(--accent)]" aria-hidden />
            {notice}
          </p>
        </div>
      )}

      {/* Android bottom navigation: icon + label, active pill, safe-area. */}
      <div className="pb-safe pointer-events-none fixed inset-x-0 bottom-0 z-30 px-3">
        <nav
          aria-label="Main"
          className="pointer-events-auto mx-auto mb-2.5 flex w-full max-w-[560px] items-stretch rounded-[20px] border border-[var(--border)] bg-[#0e1e38]/97 px-1.5 py-1.5 shadow-[0_14px_36px_rgba(0,0,0,0.55)]"
        >
          {tabs.map((t) => {
            const active = tab === t.value;
            return (
              <button
                key={t.value}
                type="button"
                aria-pressed={active}
                aria-label={t.label}
                onClick={() => setTab(t.value)}
                className={`relative flex min-h-[52px] flex-1 flex-col items-center justify-center gap-0.5 rounded-2xl text-xs font-bold transition active:scale-95 ${
                  active ? "text-white" : "text-[var(--dim)]"
                }`}
              >
                <span
                  className={`relative flex h-8 w-14 items-center justify-center rounded-full ${
                    active ? "bg-[var(--accent)] text-[var(--on-accent)]" : ""
                  }`}
                >
                  {t.icon}
                  {t.badge !== undefined && (
                    <span className="absolute -right-1 -top-1.5 flex h-5 min-w-5 items-center justify-center rounded-full bg-[var(--teal)] px-1 text-[10px] font-extrabold text-[#04241f]">
                      {t.badge}
                    </span>
                  )}
                </span>
                <span>{t.label}</span>
              </button>
            );
          })}
        </nav>
      </div>
    </div>
  );
}
