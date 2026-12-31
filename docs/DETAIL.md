![Storyboard prompt mode: storyboard_setup checks FFmpeg readiness, storyboard_probe / storyboard_shots / storyboard_frames gather visual evidence, storyboard_crop zooms into details, chunked transcription and character packs feed one complete zh/en storyboard prompt](preview.svg)

## What it does

Turns uploaded videos, local files, share links, image sets or a written plot into zh / en storyboard prompts ready for AI video models.

- **14 mode-scoped tools**: `storyboard_setup` (FFmpeg readiness + install commands), `storyboard_import` (attachment / local / direct / share links), `probe` (metadata), `frames` (sampling), `crop` (detail zoom + auto region), `shots` (real scene-cut detection), `motion` (3-frame camera-movement strip), `characters` (cross-shot color-signature tracking), `transcribe` (chunked long-video speech-to-text + shot alignment), `audio` (volume/silence pacing), `captions` (subtitle-band OCR crops), `image_set` (numbered reference sheet), `character` (character consistency pack), `deliverable` (presets/templates/tiers/languages/validation/checkpoints/complete prompt delivery and single-file exports).
- **Evidence before prose**: real cut points, motion strips, detail crops, dialogue/caption/audio cues, then global settings and per-shot prompts. Every shot specifies shot size, angle, camera movement and speed; lighting answers light source, direction and color temperature, with a reusable character lock table.
- **One complete prompt**: 5 aspect-ratio presets, 3 quality tiers, 6 narrative templates, 2 languages; `checkpoint` / `resume` for long scripts, `validate` before delivery. `storyboard_deliverable(action="complete")` writes and presents `<project>_完整提示词.md`, a complete prompt reproduced faithfully from the video (style, lighting, scene, characters, sound, constraints, negative prompts and every shot); single-file Markdown table / CSV / JSON / SRT / Fountain / portable HTML (evidence frames embedded as data URLs) remain available via `storyboard_deliverable(action="export")`.

## How to use

1. **Start a NEW session**, then select "Storyboard prompt" in the mode picker (existing sessions keep their startup plugin revision).
2. Run `storyboard_setup` first; if FFmpeg is missing, follow the printed winget / scoop / brew / apt install command or switch to image-set / keyframe mode.
3. Upload a video or images, or give a local absolute path, direct video link, or a Douyin / Bilibili / Xiaohongshu / Kuaishou / YouTube share link; the agent imports it, probes metadata, detects cuts and extracts frames.
4. Use `storyboard_motion`, `storyboard_characters`, `storyboard_transcribe` (auto-chunks long videos into 100s segments and aligns to `shots`) / `storyboard_captions` to verify camera work, character continuity and dialogue; pass a normalized region to `storyboard_crop` or `detect="auto"` for fine details.
5. For recurring characters, call `storyboard_character(action="check"|"sheet"|"attach")` to build an anchor pack and bind it to the storyboard/checkpoint; finish with `storyboard_deliverable(action="complete")` to write and present the complete prompt; use `storyboard_deliverable(action="export")` for tables/captions/visual boards.
6. With a text plot, confirm aspect-ratio preset, quality tier, narrative template and language, then generate directly.

## Privacy and boundaries

- Video links are resolved and downloaded locally to a temp cache (loopback/reserved hosts blocked by default, 512 MB and 5-minute caps); ffmpeg/ffprobe run locally, and transcription uses DSH's configured `speechToText` service.
- Attachments are scoped to this mode and only used to let the current model see the shots.
- Unseen details are never invented; uncertain details are marked as inferred; character tracking is assistive evidence verified against returned crops, and real people are not identified.
- FFmpeg lookup order: `storyboard_setup` → `DSH_STORYBOARD_FFMPEG` / `DSH_STORYBOARD_FFPROBE` → optional `ffmpeg-static` / `ffprobe-static` → `%USERPROFILE%\.dsh\storyboard-agent\bin` → PATH. No required npm dependencies.
