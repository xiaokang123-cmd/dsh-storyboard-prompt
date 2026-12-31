# Storyboard prompt (dsh-storyboard-prompt)

A DSH agent preset plugin that turns uploaded videos, local files, share links, image sets or a written plot into zh/en storyboard prompts for AI video models, with zero-threshold FFmpeg setup, real shot-cut detection, audio/visual evidence and character consistency packs. It delivers **one complete prompt reproduced faithfully from the video**, with single-file Markdown/CSV/SRT/Fountain/portable HTML exports.

![Mode overview](docs/screenshots/overview.png)

![Prompt output example](docs/screenshots/prompt-output.png)

![Portable HTML storyboard example](docs/screenshots/html-board.png)

## Layout

- `cordis.patch.yml`: registers the "Storyboard prompt" mode and its persona, with **14 mode-scoped tools**.
- `anchor.js`: top-level entry for the plugin card (icon, locale metadata, detail page).
- `index.js`: 14 `storyboard_*` tool registrations and output rendering.
- `media.js` / `exec.js` / `probe.js` / `fetch.js` / `resolve.js`: attachment resolution, safe downloads, multi-platform link parsing, FFmpeg setup diagnostics and subprocess execution.
- `vision.js` / `shots.js` / `audio.js`: frame evidence, scene-cut detection, character tracking, chunked long-video speech-to-text, caption OCR crops and audio pacing.
- `character.js`: character consistency packs (anchor images, stable prompt fragments, cross-shot/episode reuse).
- `deliverables.js` / `prompt.js`: presets, templates, quality tiers, language packs, validation, checkpoints, portable HTML and complete-prompt Markdown delivery.
- `icon.svg`, `locale/*.json`, `docs/DETAIL*.md`, `docs/preview.svg`: plugin card and detail assets.

## Tools

| Tool | Purpose |
|---|---|
| `storyboard_setup` | Detect ffmpeg / ffprobe across PATH, env vars, optional `ffmpeg-static`/`ffprobe-static` and cache; print one-line install commands when missing |
| `storyboard_import` | Import an `attachmentId`, local path, direct URL or share link into a local cache and read metadata |
| `storyboard_probe` | ffprobe metadata (duration, resolution, fps, codec, audio track) plus suggested sampling |
| `storyboard_frames` | ffmpeg key frames as image attachments plus a contact sheet; `start`/`end`/`interval`/`count`/`times` |
| `storyboard_crop` | Crop/zoom `region` `{x, y, w, h}` or auto-locate with `detect="letterbox\|subject\|subtitle\|auto"` |
| `storyboard_shots` | ffmpeg scene + color-jump cut detection; returns per-shot boundaries, representative frames and sheet |
| `storyboard_motion` | Start / middle / end 3-frame strip for one shot to verify camera movement and subject displacement |
| `storyboard_characters` | Cross-shot color-signature tracking with appearances, continuity gaps and verification crops |
| `storyboard_transcribe` | Extract a 16 kHz mono WAV and transcribe via DSH's `speechToText`; chunks long videos into 100s segments with timecoded transcripts and optional shot alignment |
| `storyboard_audio` | Volume and silence analysis with editing pace hints |
| `storyboard_captions` | Auto-locate the subtitle band and extract sharpened crops for model OCR of burned-in captions |
| `storyboard_image_set` | Build a numbered reference contact sheet from multiple image attachments/paths |
| `storyboard_character` | `check` reference images/descriptions, `sheet` (markdown/json/html character sheet), `attach` to a checkpoint or storyboard |
| `storyboard_deliverable` | `options` (presets/templates/tiers/languages), `validate`, `checkpoint`/`resume`/`list`, `complete` (writes one complete prompt Markdown), `export` (single-file Markdown/CSV/JSON/SRT/Fountain/portable HTML) |

All video tools accept `attachmentId` from uploaded files as well as `url` or share text. All 14 tools are mounted inside the preset's `plugins` list, so they are visible only in Storyboard prompt mode.

## Inputs and platforms

- **Uploaded videos / images**: pass the attachment `attachmentId` directly — no need to locate a local file.
- **Local files / direct URLs**: `.mp4`, `.mov`, `.webm`, etc. Add `headers` (`Referer` / `User-Agent`) for hotlink-protected URLs.
- **Share links / share text**: Douyin (`v.douyin.com`, `iesdouyin.com`, `douyin.com/video/...`, with title/author/duration/engagement metadata and watermark-free preference), Bilibili (BV/av, `b23.tv`), Xiaohongshu, Kuaishou, YouTube (needs `yt-dlp`).
- **Written plot**: confirms aspect ratio preset, narrative template, quality tier and language first, then writes prompts without calling video tools.

Loopback/private addresses are blocked by default (`allowLocal: true` for `127.0.0.1` streams); max 512 MB per file and 5-minute timeout; downloads are cached in `%TEMP%\dsh-storyboard-videos` and `refresh: true` forces a re-download.

## Output, character consistency and delivery

Evidence is collected first, then a complete prompt is written with global settings (scene, character image, details, expressions, wardrobe, lighting style, sound, constraints plus 3–6 negative prompts) and per-shot prompts (storyboard, camera movement, subject, action, lens; every shot specifies size, angle, movement and speed).

- **Presets**: 9:16 short video, 16:9 promo, 1:1 social, 2.39:1 cinema, 9:16 vertical drama; tiers `quick` / `standard` / `production`; templates 三幕式, 起承转合, AIDA, 问题-方案-CTA, 悬疑反转, 教程步骤; languages `zh` / `en`.
- **Character consistency**: `storyboard_character` records appearance, wardrobe, distinctive marks and anchor reference images; after `attach`, Markdown / HTML / JSON exports and the complete prompt automatically include the character lock block.
- **One complete prompt**: `storyboard_deliverable(action="complete")` writes and `present`s `<project>_完整提示词.md` — the complete prompt reproduced faithfully from the video, ready for AI video models, including style, lighting (source/direction/warmth), scene, characters, shot size, angle, camera movement, speed, action, dialogue, captions, sound and negative prompts. For tables/captions/screenplays/visual boards use `storyboard_deliverable(action="export")` (CSV, JSON, SRT, Fountain, portable HTML with embedded data URLs). Long scripts use `checkpoint` / `resume`.

## Prerequisites

Run `storyboard_setup` first: it searches PATH, `DSH_STORYBOARD_FFMPEG` / `DSH_STORYBOARD_FFPROBE`, optional `ffmpeg-static` / `ffprobe-static` and `%USERPROFILE%\.dsh\storyboard-agent\bin`, and prints winget / scoop / brew / apt install commands when missing. Image-set and text-plot modes need no FFmpeg.

Transcription uses DSH's `speechToText` service in the current session (when unavailable, the WAV is still saved and caption OCR is used instead); YouTube parsing needs `yt-dlp`. The plugin has **no required npm dependencies** and processes video/audio locally without uploading to third parties.

## Install

**Option 1: Marketplace / npm (recommended)**

Search `dsh-storyboard-prompt` in **Plugins → Marketplace**, or add `dsh-storyboard-prompt` in **Plugins → Add plugin**:

```sh
dsh plugin --profile <profile> add dsh-storyboard-prompt
```

Then restart DSH and **start a NEW session** before selecting "Storyboard prompt": existing sessions keep the plugin revision they started with.

**Option 2: Local directory / GitHub source**

1. Clone or download this repo to a local folder, e.g. `dsh-storyboard-prompt`.
2. In DSH **Plugins → Add plugin**, select that folder.
3. Restart DSH, **start a NEW session**, and select "Storyboard prompt"; the 14 tools appear only in that mode.

You can also declare `"dsh-storyboard-prompt": "link:<your local folder>"` in the profile's `package.json`, run `pnpm install`, and restart DSH.

## Tests and CI

```sh
node test-smoke.mjs
node test-regression.mjs
```

`test-smoke.mjs` synthesizes 3 colored scenes + a sine audio track with ffmpeg and exercises probe, shots, motion, frames, crops, character tracking, captions, audio, export, checkpoints and tool registration. `test-regression.mjs` runs offline on fixtures covering share-link parsing, audio chunk planning, character packs, portable HTML, complete-prompt delivery and YAML anchor consistency. GitHub Actions (`.github/workflows/ci.yml`) runs syntax checks, YAML anchor validation, both test suites and `npm pack --dry-run` on every push / PR.

## License

MIT — see [LICENSE](LICENSE).
