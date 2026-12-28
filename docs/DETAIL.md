![Storyboard prompt mode: storyboard_probe reads metadata, storyboard_frames returns a contact sheet plus key frames, storyboard_crop zooms into details, then 13 categories of bilingual prompts are written](preview.svg)

## What it does

Turns a local video, a direct video URL, a Douyin share link, a set of stills, or a written plot into bilingual Chinese/English storyboard prompts ready for AI video models.

- **Inspect the frames first**: built-in `storyboard_import`, `storyboard_probe`, `storyboard_frames` and `storyboard_crop` import direct video URLs or Douyin share links and use ffprobe/ffmpeg to read metadata, extract key frames and zoom into regions (faces, expressions, fabric, hands, props), attaching images directly to the tool result.
- **13 prompt categories**: global scene details, character profile, character details, facial expressions, wardrobe details, style, sound, constraints plus a short negative prompt list; per-shot breakdown, camera movement, subject, action and lens/composition. Every shot specifies shot size, angle, camera movement and speed; lighting answers light source, direction and color temperature, with a reusable character lock table.
- **Deliverable**: saves `<project>_<segment>_分镜提示词.md` and hands it over with `present`, or answers inline when you only want the text.

## How to use

1. Select "Storyboard prompt" in the mode picker.
2. Give an absolute path to a local video, a direct video file link (.mp4/.mov/.webm, etc.), or a Douyin share link / full share message; the agent imports it, probes metadata, then extracts a contact sheet plus evenly spaced key frames.
3. Ask for a specific time range or exact timestamps to inspect a shot up close, or pass a normalized region to `storyboard_crop` to zoom into fine details.
4. With text or a share page from another platform (Bilibili, Xiaohongshu, Kuaishou, etc.), the agent states that it cannot see the footage and asks for exported frames, a shot description, a script, or a direct downloadable video link.

## Privacy and boundaries

- Video links are resolved and downloaded locally to a temp cache (loopback/reserved hosts blocked by default, 512 MB and 5-minute caps); ffmpeg/ffprobe run locally, videos are never uploaded to third parties, and no extra model requests are made.
- Frame attachments are scoped to this mode and only used to let the current model see the shots.
- Unseen details are never invented; uncertain details are marked as inferred, and real people are not identified.
- Requires FFmpeg on PATH, or `DSH_STORYBOARD_FFMPEG` / `DSH_STORYBOARD_FFPROBE` environment variables.
