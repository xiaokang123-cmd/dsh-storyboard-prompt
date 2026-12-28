# Storyboard prompt (dsh-storyboard-prompt)

A DSH agent preset plugin that turns videos, stills, or a written plot into bilingual Chinese/English storyboard prompts for AI video models.

![Mode overview](docs/screenshots/overview.png)

![Prompt output example](docs/screenshots/prompt-output.png)

## Layout

- `cordis.patch.yml`: registers the "Storyboard prompt" mode and its persona, with mode-scoped tools.
- `anchor.js`: top-level entry for the plugin card (icon, locale metadata, detail page).
- `fetch.js` / `resolve.js` / `index.js` / `probe.js`: `storyboard_import`, `storyboard_probe`, `storyboard_frames` and `storyboard_crop` tools.
- `icon.svg`, `locale/*.json`, `docs/DETAIL*.md`, `docs/preview.svg`: plugin card and detail assets.

## Tools

| Tool | Purpose |
|---|---|
| `storyboard_import` | Download a direct http(s) video URL or Douyin share link into a local cache (size/timeout/safety checks, cached reuse) and read metadata |
| `storyboard_probe` | ffprobe metadata (duration, resolution, fps, codec) plus suggested sampling |
| `storyboard_frames` | ffmpeg key frames as image attachments plus a contact sheet; supports `start`/`end`/`interval`/`count`/`times` |
| `storyboard_crop` | ffmpeg crop/zoom of a normalized `region` `{x, y, w, h}` (0~1, origin top-left) at a given `time` for faces, expressions, fabric texture, hands and props |

`storyboard_probe`, `storyboard_frames` and `storyboard_crop` also accept `url` (direct link or Douyin share text) and download/cache automatically. All tools are mounted inside the preset's `plugins` list, so they are visible only in Storyboard prompt mode.

## Prompt structure

Three-pass visual inspection first (probe → contact sheet & per-shot frames → cropped details), then 13 prompt categories:

- **Global (8)**: scene details, character profile, character details, facial expressions, wardrobe details, style (light source / direction / color temperature), sound, constraints, plus a short, accurate negative prompt list (3–6 items).
- **Per shot (5)**: shot breakdown, camera movement, subject, action, lens/composition. Every shot must specify all four of shot size, angle, camera movement and speed; lighting answers source, direction and color temperature both globally and per shot.

## Video URL import

Users can paste a direct video link (e.g. `https://example.com/clip.mp4`) or a full Douyin share message containing `https://v.douyin.com/...`; the agent imports it to `%TEMP%\dsh-storyboard-videos` and extracts frames.

- Douyin (`v.douyin.com`, `iesdouyin.com`, `www.douyin.com/video/...`): the public mobile share page is resolved locally for title, author, duration, engagement stats and a watermark-free play URL (with the original URL as fallback). No login cookies required.
- Other platforms: direct downloadable video files only; share pages, login-gated or hotlink-protected URLs are rejected with an actionable message. Use `headers` to pass `Referer` / `User-Agent` for hotlink-protected direct links.
- Loopback/reserved hosts are blocked by default; set `allowLocal: true` for a local server or NAS. Default cap is 512 MB and 5 minutes; repeated calls for the same video reuse the cache unless `refresh: true`.

## Requirements

FFmpeg on PATH, or `DSH_STORYBOARD_FFMPEG` / `DSH_STORYBOARD_FFPROBE` pointing to the binaries.

## Install

**Option 1: Plugin market / npm (recommended)**

Search `dsh-storyboard-prompt` in DSH **Plugins → Plugin market** to install with one click, or enter `dsh-storyboard-prompt` in **Plugins → Add plugin**; from the CLI:

```sh
dsh plugin --profile <profile> add dsh-storyboard-prompt
```

Restart DSH and choose "Storyboard prompt" in the mode picker.

**Option 2: Local folder / GitHub source**

1. Clone or download this repository to a local folder (for example `dsh-storyboard-prompt`).
2. In DSH open **Plugins** → **Add plugin** and select that folder.
3. Restart DSH, then choose "Storyboard prompt" in the mode picker; the four tools appear only in that mode.

Alternatively declare `"dsh-storyboard-prompt": "link:<your local folder>"` in the profile's `package.json`, run `pnpm install`, and restart DSH.

No extra npm dependencies are required and videos are never uploaded to third parties.

## License

MIT, see [LICENSE](LICENSE).
