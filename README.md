# clipkaro — final app source

**clipkaro** turns long YouTube, Twitch and Kick videos (or a video uploaded
from your phone) into vertical 9:16 short clips. Paste a link, pick the
moment on a full-video timeline, choose a layout (GAME/CAM boxes you can drag
and resize on the real frame), style captions and a hook with a live pinned
preview, pick Original / Hindi voice / English voice audio, and export a real
MP4. Includes a post-clip "Fix captions" editor, My clips library, saved
templates, and a Trending tab with real live streams.

This is the **complete, final source code** of the app as built and approved —
frontend, server actions, clip engine, database schema and migrations.
No user data, clips, secrets or credentials are included (see "Sanitization").

- UI language: English. Theme: dark navy + Blue/Teal. Phone-first (Android).
- Stack: React 19 + TypeScript + Tailwind CSS v4 (client),
  typed server actions + Drizzle ORM + SQLite (server),
  `yt-dlp` + `ffmpeg` clip engine (host-side).

## Structure

```
client/
  index.html            Entry page (title, viewport, theme color)
  build.mjs             Client bundling (delegates to the SDK builder)
  tsconfig.json
  src/
    App.tsx             The whole UI (~9,600 lines): Create flow
                        (1 Stream → 2 Clips → 3 Layout), moment timeline,
                        16+ layouts with draggable GAME/CAM boxes, caption &
                        hook style sheets with pinned preview, audio section,
                        Done card, Fix captions editor, My clips, Trending
    api.ts              Typed RPC client; per-device ID isolation
                        (each phone/browser only sees its own clips)
    main.tsx            React root + query client
    theme.css           Blue + Teal dark theme tokens, caption animations
    globals.d.ts
server/
  tsconfig.json
  .generated/
    privileged.contract.ts   Generated type contract for the clip engine
  src/
    actions.ts          All server actions (~4,900 lines): probe/analyze a
                        link, create jobs, render clips, captions, Hindi/
                        English dub generation, templates, trending refresh,
                        per-device scoping, background-task callbacks
    privileged.ts       Host-side clip engine (~3,600 lines): yt-dlp segment
                        fetching, ffmpeg 9:16 rendering (layouts, burned
                        captions/hook, audio mix/ducking), frame extraction,
                        TTS voice generation for dubs
    schema.ts           Drizzle schema: jobs, clips, templates,
                        trending_streams, source_cache, dub_cache,
                        trending_state; layout/caption/audio enums
drizzle/                SQLite migrations 0001–0010 + meta journal
space.json              App metadata (name, entry, runtime)
package.json            Dependencies and build/typecheck scripts
bunfig.toml             Bun install config
tsconfig.base.json      Shared strict TypeScript config
icon.webp               App icon
```

## How it runs

This app was built as a **Muse Space** (TypeScript web artifact). Inside that
runtime:

1. The client is bundled with Bun (`bun run build:client`, via
   `@hatch/space-sdk/build`) and served as a phone-first web app.
2. The client calls typed **server actions** (`server/src/actions.ts`) over
   RPC (`client/src/api.ts`); every call carries a per-device ID so each
   user's jobs/clips/templates are isolated.
3. Actions read/write **SQLite** through Drizzle (`ctx.db`, schema in
   `server/src/schema.ts`, migrations in `drizzle/`) and store rendered MP4s,
   thumbnails and voice tracks as **blobs** (`ctx.blobs`).
4. Heavy work (yt-dlp fetching, ffmpeg rendering, TTS) runs host-side in
   `server/src/privileged.ts`, invoked from actions via
   `ctx.executePrivileged`.
5. Long renders and the Trending supplement run as **background agent tasks**
   (`ctx.agent.spawnTask`) that report back through token-checked callback
   actions (`saveClipResult`, `saveTrending`). Caption/SEO text and dub
   scripts use model inference (`ctx.inference.complete`).

## Muse-runtime dependencies (read before self-hosting)

The source is complete and unmodified, but parts of it depend on the Muse
Space runtime and will **not** run as-is on a plain server:

| Dependency | Where | What it provides |
|---|---|---|
| `@hatch/space-sdk` | client + server imports, `package.json` (local `file:` path) | Action framework, RPC client, query client, safe-area UI, build tooling. Not a public npm package — `bun install` will fail on this entry outside Muse. |
| `ctx.db` / `ctx.blobs` | `server/src/actions.ts` | Managed SQLite + blob storage for MP4s/thumbnails/voice tracks. |
| `ctx.executePrivileged` | actions → `server/src/privileged.ts` | Sandboxed host execution for yt-dlp/ffmpeg/TTS. |
| `ctx.agent.spawnTask` | `server/src/actions.ts` | Background render + Trending agents with callback actions. |
| `ctx.inference.complete` | `server/src/actions.ts` | Model calls for captions/SEO/dub translation. |
| `/opt/hatch/bin/tts` | `server/src/privileged.ts` | Host TTS binary used for Hindi/English dub voices. |
| Host tools | `server/src/privileged.ts` | `ffmpeg` and `yt-dlp` must exist on the host (the engine can also fetch yt-dlp itself). One fallback path references a Muse host Python site-packages directory. |

To self-host outside Muse you would need to replace those pieces: a normal
HTTP API for the actions, your own SQLite/blob storage, a job queue instead
of background agent tasks, an LLM API for inference, and a TTS service for
dubs. The UI (`client/src/App.tsx`), schema, migrations and the ffmpeg/yt-dlp
engine logic carry over unchanged.

Note: YouTube frequently blocks datacenter/hosting IPs, so link probing and
segment fetching can fail on cloud servers even with correct code; the app
surfaces that honestly instead of faking a result. A clip is only marked
**Ready** when the real MP4 has been rendered and saved.

## Sanitization

This package was prepared for publishing and contains **no**:

- secrets, API keys, tokens or credentials (the only tokens in code are
  per-job/per-callback UUIDs generated at runtime, never hardcoded),
- user data — no database (`app.db`), no rendered clips, thumbnails or
  uploads (`blobs/`), no job history,
- personal information or connector/account details,
- build output (`dist/`), `node_modules`, audit captures, or internal
  planning notes.

`bun.lock` is intentionally omitted because it referenced machine-local
package paths; regenerate it with `bun install` in an environment that has
the Muse SDK. In `package.json`, `lucide-react` and `@hatch/space-sdk`
point at local tarballs from the original build environment — replace
`lucide-react` with the public `0.469.0` release if installing elsewhere.
