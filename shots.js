/**
 * Real shot-boundary detection and cross-shot character-signature tracking.
 * Shot cuts come from ffmpeg's scene-change score, not from uniform guessing;
 * character tracking uses color-signature evidence that the model still verifies
 * against returned crops.
 */
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { clamp, resolveBinary, round2, resolveVideoInput, run, tempDir } from './media.js'
import { probeVideo } from './probe.js'
import { buildImageSheet, colorSignatureScore, decodeRgbFrame, detectActiveBounds, subtitleRegion } from './vision.js'

function parseCutTimes(stderr) {
  const times = []
  for (const match of String(stderr).matchAll(/pts_time:\s*([0-9]+(?:\.[0-9]+)?)/g)) {
    const t = Number(match[1])
    if (Number.isFinite(t) && t > 0) times.push(round2(t))
  }
  return [...new Set(times)].sort((a, b) => a - b)
}

/** Supplement luma-histogram scene detection with mean-RGB jump detection. */
async function detectColorCuts(videoPath, duration, { ffmpegPath, threshold = 90, step = 0.25, signal } = {}) {
  const cuts = []
  let prev = null
  const count = Math.min(80, Math.max(2, Math.ceil(duration / step)))
  for (let i = 0; i < count; i++) {
    const t = round2((duration * i) / count)
    const frame = await decodeRgbFrame(videoPath, t, { ffmpegPath, width: 48, signal })
    if (!frame) continue
    let r = 0
    let g = 0
    let b = 0
    const n = frame.width * frame.height
    for (let p = 0; p < frame.data.length; p += 3) {
      r += frame.data[p]; g += frame.data[p + 1]; b += frame.data[p + 2]
    }
    const mean = [r / n, g / n, b / n]
    if (prev && Math.hypot(mean[0] - prev[0], mean[1] - prev[1], mean[2] - prev[2]) > threshold) {
      cuts.push(t)
    }
    prev = mean
  }
  return cuts
}

function mergeCuts(a, b, tolerance = 0.4) {
  const all = [...a, ...b].sort((x, y) => x - y)
  const out = []
  for (const t of all) {
    if (!out.length || t - out[out.length - 1] > tolerance) out.push(t)
  }
  return out
}

function buildCutList(cuts, duration, { minShotSec, maxShots, targetShotSec }) {
  const boundaries = [0]
  let last = 0
  for (const t of cuts) {
    if (t - last >= minShotSec && duration - t >= minShotSec) {
      boundaries.push(t)
      last = t
    }
  }
  if (duration - last >= minShotSec) boundaries.push(round2(duration))
  else boundaries[boundaries.length - 1] = round2(duration)
  if (boundaries.length > maxShots + 1) return null
  if (boundaries.length <= 2 && cuts.length === 0 && duration > targetShotSec * 1.5) {
    // No scene cuts at all: split into manageable uniform shots for analysis.
    const count = clamp(Math.ceil(duration / targetShotSec), 2, maxShots)
    return Array.from({ length: count + 1 }, (_, i) => round2((duration * i) / count))
  }
  return boundaries
}

export async function detectShots(args, { ctx, exec, onImage } = {}) {
  const { video } = await resolveVideoInput(ctx, args)
  const meta = await probeVideo(video, args)
  if (!meta.ok) return meta
  if (!meta.ffmpegAvailable) return { ...meta, ok: false, error: 'ffmpeg 不可用，无法检测镜头切点。' }
  const ffmpeg = await resolveBinary('ffmpeg', args.ffmpegPath)
  const minShotSec = clamp(Number(args.minShotSec ?? 1.2) || 1.2, 0.3, 30)
  const maxShots = clamp(Math.round(Number(args.maxShots ?? 30) || 30), 2, 80)
  const targetShotSec = clamp(Number(args.targetShotSec ?? 4) || 4, 1, 20)
  let threshold = clamp(Number(args.threshold ?? 0.28) || 0.28, 0.05, 0.9)
  let boundaries = null
  let rawCuts = []
  let method = 'scene-detect'
  for (let attempt = 0; attempt < 4; attempt++) {
    const { stderr } = await run(ffmpeg, [
      '-hide_banner',
      '-i', meta.path,
      '-vf', `select='gt(scene,${threshold})',showinfo`,
      '-an', '-f', 'null', '-',
    ], { timeoutMs: 600000, signal: exec?.signal })
    rawCuts = parseCutTimes(stderr)
    boundaries = buildCutList(rawCuts, meta.duration, { minShotSec, maxShots, targetShotSec })
    if (boundaries) break
    threshold = Math.min(0.9, round2(threshold * 1.5))
  }
  if (rawCuts.length < 2 && meta.duration > 1.5) {
    const colorCuts = await detectColorCuts(meta.path, meta.duration, {
      ffmpegPath: args.ffmpegPath,
      threshold: rawCuts.length === 0 ? 60 : 95,
      signal: exec?.signal,
    })
    rawCuts = mergeCuts(rawCuts, colorCuts)
    boundaries = buildCutList(rawCuts, meta.duration, { minShotSec, maxShots, targetShotSec })
    if (rawCuts.length) method = 'scene+color-detect'
  }
  if (!boundaries) {
    const count = maxShots
    boundaries = Array.from({ length: count + 1 }, (_, i) => round2((meta.duration * i) / count))
    method = 'uniform-capped'
  } else if (rawCuts.length === 0) {
    method = 'uniform-fallback'
  }
  const dir = await mkdtemp(tempDir('dsh-storyboard-shots-'))
  const shots = []
  const files = []
  const maxExtract = clamp(Math.round(Number(args.maxRepresentatives ?? 24) || 24), 1, 48)
  try {
    for (let i = 0; i < boundaries.length - 1; i++) {
      const start = boundaries[i]
      const end = boundaries[i + 1]
      const duration = round2(end - start)
      const representativeTime = round2(start + Math.min(0.35, duration * 0.35))
      let representativePath = ''
      let error
      if (shots.length < maxExtract) {
        const file = join(dir, `shot${String(i + 1).padStart(3, '0')}.jpg`)
        try {
          await run(ffmpeg, [
            '-hide_banner', '-loglevel', 'error',
            '-ss', String(representativeTime), '-i', meta.path,
            '-frames:v', '1',
            '-vf', `scale='min(720,iw)':-2,format=yuvj420p`,
            '-q:v', '3', '-y', file,
          ], { timeoutMs: 60000, signal: exec?.signal })
          await readFile(file)
          representativePath = file
          files.push(file)
        } catch (e) {
          error = String(e?.message ?? e)
        }
      }
      shots.push({
        index: i + 1,
        start,
        end,
        duration,
        representativeTime,
        representativePath,
        ...(error ? { error } : {}),
      })
    }
    const sheetInfo = args.sheet === false || files.length < 2
      ? { sheetPath: undefined, sheet: undefined }
      : await buildImageSheet(files, {
        outputDir: dir,
        name: 'shots-sheet.jpg',
        cols: args.cols,
        onImage,
        label: `镜头切分总览（${shots.length} 镜，${method}）`,
      })
    return {
      ok: true,
      video: meta.path,
      duration: meta.duration,
      durationLabel: meta.durationLabel,
      width: meta.width,
      height: meta.height,
      fps: meta.fps,
      method,
      threshold,
      cutTimes: boundaries.slice(1, -1),
      count: shots.length,
      shots,
      dir,
      sheetPath: sheetInfo.sheetPath,
      ...(sheetInfo.sheet === undefined ? {} : { sheet: sheetInfo.sheet }),
    }
  } catch (error) {
    await rm(dir, { recursive: true, force: true }).catch(() => {})
    return { ok: false, error: String(error?.message ?? error), video: meta.path }
  }
}

/**
 * Track a character's color/region signature across shots and return crops for
 * the model to confirm, plus a continuity table (first/last shot, gaps).
 */
export async function trackCharacters(args, { ctx, onImage } = {}) {
  const { video } = await resolveVideoInput(ctx, args)
  const meta = await probeVideo(video, args)
  if (!meta.ok) return meta
  const tracks = Array.isArray(args.tracks) ? args.tracks : []
  if (!tracks.length) return { ok: false, error: '请提供 tracks 数组，例如 [{name:"女主", color:"#c02030", region:{x:0.35,y:0.1,w:0.3,h:0.6}}]。', video: meta.path }
  let shots = Array.isArray(args.shots)
    ? args.shots.map((s, i) => ({
      index: Number(s.index ?? i + 1),
      start: Number(s.start ?? 0),
      end: Number(s.end ?? meta.duration),
      representativeTime: Number(s.representativeTime ?? (Number(s.start ?? 0) + Number(s.end ?? meta.duration)) / 2),
    }))
    : (await detectShots({ ...args, video, sheet: false })).shots
  if (!shots.length) return { ok: false, error: '没有可分析的镜头区间。', video: meta.path }
  const dir = await mkdtemp(tempDir('dsh-storyboard-tracks-'))
  const ffmpeg = await resolveBinary('ffmpeg', args.ffmpegPath)
  const defaultThreshold = clamp(Number(args.threshold ?? 0.12) || 0.12, 0.01, 0.9)
  const results = []
  try {
    for (const track of tracks) {
      const name = String(track?.name ?? '角色').slice(0, 80)
      const color = String(track?.color ?? '').trim()
      const region = track?.region ?? { x: 0.2, y: 0.1, w: 0.6, h: 0.8 }
      const tolerance = clamp(Number(track?.tolerance ?? 75) || 75, 10, 180)
      const threshold = clamp(Number(track?.threshold ?? defaultThreshold), 0.01, 0.9)
      const appearances = []
      const cropFiles = []
      for (const shot of shots) {
        const frame = await decodeRgbFrame(meta.path, shot.representativeTime, { ffmpegPath: args.ffmpegPath, width: 120 })
        const score = colorSignatureScore(frame, region, color, tolerance)
        if (score >= threshold) appearances.push({ shot: shot.index, time: shot.representativeTime, score })
        if (score >= threshold && cropFiles.length < 6) {
          const file = join(dir, `${name.replace(/[^\w\u4e00-\u9fff-]/g, '_')}-${shot.index}.jpg`)
          const rx = clamp(Number(region.x ?? 0.2), 0, 0.98)
          const ry = clamp(Number(region.y ?? 0.1), 0, 0.98)
          const rw = clamp(Number(region.w ?? 0.6), 0.02, 1 - rx)
          const rh = clamp(Number(region.h ?? 0.8), 0.02, 1 - ry)
          const even = (n) => Math.max(2, Math.floor(n / 2) * 2)
          try {
            await run(ffmpeg, [
              '-hide_banner', '-loglevel', 'error',
              '-ss', String(shot.representativeTime), '-i', meta.path, '-frames:v', '1',
              '-vf', `crop=${even(meta.width * rw)}:${even(meta.height * rh)}:${even(meta.width * rx)}:${even(meta.height * ry)},scale=480:-2,format=yuvj420p`,
              '-q:v', '3', '-y', file,
            ], { timeoutMs: 60000 })
            cropFiles.push(file)
          } catch { /* Keep the numeric evidence even if a crop fails. */ }
        }
      }
      const shotNumbers = appearances.map((a) => a.shot)
      const gaps = shotNumbers.length > 1
        ? shotNumbers.slice(1).map((n, i) => n - shotNumbers[i] - 1).reduce((a, b) => a + b, 0)
        : 0
      const sheetInfo = cropFiles.length
        ? await buildImageSheet(cropFiles, {
          outputDir: dir, name: `${name}-sheet.jpg`, cols: 3, cellWidth: 320,
          onImage, label: `角色「${name}」出现镜头核验`,
        })
        : { sheetPath: undefined, sheet: undefined }
      results.push({
        name,
        color,
        region,
        tolerance,
        threshold,
        shotsAnalyzed: shots.length,
        appearances,
        firstShot: shotNumbers[0],
        lastShot: shotNumbers[shotNumbers.length - 1],
        gapShots: gaps,
        sheetPath: sheetInfo.sheetPath,
        ...(sheetInfo.sheet === undefined ? {} : { sheet: sheetInfo.sheet }),
      })
    }
    return { ok: true, video: meta.path, shotsAnalyzed: shots.length, tracks: results, dir }
  } catch (error) {
    await rm(dir, { recursive: true, force: true }).catch(() => {})
    return { ok: false, error: String(error?.message ?? error), video: meta.path }
  }
}

export { detectActiveBounds, subtitleRegion }
