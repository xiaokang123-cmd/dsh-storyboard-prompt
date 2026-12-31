/**
 * Lightweight frame-level vision helpers built on ffmpeg raw RGB output.
 * No external image or ML libraries: these are deterministic heuristics that
 * supply evidence (letterbox bounds, high-detail subject region, subtitle band,
 * color-signature tracking) for the model to verify visually.
 */
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { clamp, resolveBinary, round2, run, tempDir } from './media.js'

const RGB_CHANNELS = 3

export async function decodeRgbFrame(videoPath, time, { ffmpegPath, width = 120, signal } = {}) {
  const ffmpeg = await resolveBinary('ffmpeg', ffmpegPath)
  const w = clamp(Math.round(width), 32, 480)
  const { stdout } = await run(ffmpeg, [
    '-hide_banner', '-loglevel', 'error',
    '-ss', String(time),
    '-i', videoPath,
    '-frames:v', '1',
    '-vf', `scale=${w}:-2`,
    '-f', 'rawvideo', '-pix_fmt', 'rgb24', 'pipe:1',
  ], { timeoutMs: 60000, maxBuffer: 8 * 1024 * 1024, signal })
  const expectedHeight = Math.floor(stdout.length / (w * RGB_CHANNELS))
  if (expectedHeight < 8 || stdout.length < w * expectedHeight * RGB_CHANNELS) return null
  return { width: w, height: expectedHeight, data: stdout.subarray(0, w * expectedHeight * RGB_CHANNELS) }
}

function pixel(frame, x, y) {
  const i = (y * frame.width + x) * RGB_CHANNELS
  return [frame.data[i], frame.data[i + 1], frame.data[i + 2]]
}

function luma([r, g, b]) {
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}

/** Detect near-black letterbox / pillarbox bars from a decoded frame. */
export function detectActiveBounds(frame) {
  if (!frame) return { x: 0, y: 0, w: 1, h: 1 }
  const { width, height } = frame
  let top = 0
  let bottom = height - 1
  let left = 0
  let right = width - 1
  const isBarRow = (y) => {
    let sum = 0
    let sumSq = 0
    for (let x = 0; x < width; x++) {
      const v = luma(pixel(frame, x, y))
      sum += v
      sumSq += v * v
    }
    const mean = sum / width
    const variance = sumSq / width - mean * mean
    return mean < 22 && variance < 64
  }
  const isBarCol = (x) => {
    let sum = 0
    let sumSq = 0
    for (let y = 0; y < height; y++) {
      const v = luma(pixel(frame, x, y))
      sum += v
      sumSq += v * v
    }
    const mean = sum / height
    const variance = sumSq / height - mean * mean
    return mean < 22 && variance < 64
  }
  while (top < height / 3 && isBarRow(top)) top++
  while (bottom > height * 2 / 3 && isBarRow(bottom)) bottom--
  while (left < width / 3 && isBarCol(left)) left++
  while (right > width * 2 / 3 && isBarCol(right)) right--
  return {
    x: round2(left / width),
    y: round2(top / height),
    w: round2(Math.max(0.1, (right - left + 1) / width)),
    h: round2(Math.max(0.1, (bottom - top + 1) / height)),
  }
}

/** Pick the highest local-detail window (subject / face / text proxy) in a frame. */
export function detectSubjectRegion(frame, { windowRatio = 0.42 } = {}) {
  if (!frame) return { x: 0.2, y: 0.15, w: 0.6, h: 0.7 }
  const { width, height } = frame
  const winW = Math.max(4, Math.round(width * windowRatio))
  const winH = Math.max(4, Math.round(height * windowRatio))
  // Integral-image style grid of edge energy for speed.
  const energy = new Float32Array(width * height)
  for (let y = 1; y < height - 1; y++) {
    for (let x = 1; x < width - 1; x++) {
      const c = luma(pixel(frame, x, y))
      const gx = Math.abs(luma(pixel(frame, x + 1, y)) - luma(pixel(frame, x - 1, y)))
      const gy = Math.abs(luma(pixel(frame, x, y + 1)) - luma(pixel(frame, x, y - 1)))
      energy[y * width + x] = gx + gy + Math.abs(c - 128) * 0.05
    }
  }
  let best = { score: -1, x: 0, y: 0 }
  const step = Math.max(2, Math.floor(width / 24))
  for (let y = 0; y + winH <= height; y += step) {
    for (let x = 0; x + winW <= width; x += step) {
      let sum = 0
      for (let j = y; j < y + winH; j += 2) {
        for (let i = x; i < x + winW; i += 2) sum += energy[j * width + i]
      }
      // Mild center bias: subjects in short video are usually near center.
      const cx = (x + winW / 2) / width
      const cy = (y + winH / 2) / height
      const centerBias = 1 - 0.25 * Math.hypot(cx - 0.5, cy - 0.45)
      const score = sum * centerBias
      if (score > best.score) best = { score, x, y }
    }
  }
  return {
    x: round2(best.x / width),
    y: round2(best.y / height),
    w: round2(winW / width),
    h: round2(winH / height),
  }
}

export function subtitleRegion(active = { x: 0, y: 0, w: 1, h: 1 }) {
  return {
    x: round2(active.x + active.w * 0.05),
    y: round2(active.y + active.h * 0.74),
    w: round2(active.w * 0.9),
    h: round2(active.h * 0.23),
  }
}

/** Compute a 0..1 color-signature similarity within a normalized region. */
export function colorSignatureScore(frame, region, hexColor, tolerance = 75) {
  if (!frame) return 0
  const target = parseHexColor(hexColor)
  if (!target) return 0
  const x0 = clamp(Math.floor(region.x * frame.width), 0, frame.width - 1)
  const y0 = clamp(Math.floor(region.y * frame.height), 0, frame.height - 1)
  const x1 = clamp(Math.ceil((region.x + region.w) * frame.width), x0 + 1, frame.width)
  const y1 = clamp(Math.ceil((region.y + region.h) * frame.height), y0 + 1, frame.height)
  let hits = 0
  let total = 0
  for (let y = y0; y < y1; y += 2) {
    for (let x = x0; x < x1; x += 2) {
      const [r, g, b] = pixel(frame, x, y)
      const dist = Math.hypot(r - target[0], g - target[1], b - target[2])
      if (dist <= tolerance) hits++
      total++
    }
  }
  return total > 0 ? round2(hits / total) : 0
}

function parseHexColor(value) {
  const m = /^#?([0-9a-f]{6})$/i.exec(String(value ?? '').trim())
  return m ? [0, 2, 4].map((i) => parseInt(m[1].slice(i, i + 2), 16)) : null
}

/** Extract a horizontal 3-frame motion strip (start / middle / end) for one shot. */
export async function extractMotionStrip(args, { onImage } = {}) {
  const { video, start, end, index, label } = args
  const ffmpeg = await resolveBinary('ffmpeg', args.ffmpegPath)
  const duration = Math.max(0, Number(end) - Number(start))
  const times = [
    round2(Number(start) + duration * 0.12),
    round2(Number(start) + duration * 0.5),
    round2(Number(start) + duration * 0.88),
  ]
  const dir = await mkdtemp(tempDir('dsh-storyboard-motion-'))
  const width = clamp(Math.round(Number(args.width ?? 480) || 480), 240, 960)
  const files = []
  try {
    for (const [i, t] of times.entries()) {
      const file = join(dir, `m${i}.jpg`)
      await run(ffmpeg, [
        '-hide_banner', '-loglevel', 'error',
        '-ss', String(t), '-i', video, '-frames:v', '1',
        '-vf', `scale=${width}:-2,format=yuvj420p`,
        '-q:v', '3', '-y', file,
      ], { timeoutMs: 60000 })
      files.push(file)
    }
    const strip = join(dir, 'strip.jpg')
    await run(ffmpeg, [
      '-hide_banner', '-loglevel', 'error',
      '-i', join(dir, 'm%d.jpg'),
      '-vf', 'tile=3x1:padding=6:margin=6:color=white,format=yuvj420p',
      '-frames:v', '1', '-y', strip,
    ], { timeoutMs: 60000 })
    const data = await readFile(strip)
    const shotLabel = label ?? `镜 ${index ?? '?'} 运镜证据（${round2(start)}s → ${round2(end)}s，左/中/右）`
    const image = onImage ? await onImage({ data, mediaType: 'image/jpeg', name: 'motion-strip.jpg' }, shotLabel) : undefined
    return {
      ok: true,
      video,
      index,
      start: round2(start),
      end: round2(end),
      times,
      frames: files,
      stripPath: strip,
      dir,
      label: shotLabel,
      ...(image === undefined ? {} : { image }),
    }
  } catch (error) {
    await rm(dir, { recursive: true, force: true }).catch(() => {})
    return { ok: false, error: String(error?.message ?? error), video }
  }
}

export async function buildImageSheet(files, { outputDir, name = 'sheet.jpg', cols, cellWidth = 360, onImage, label = '分镜总览' } = {}) {
  if (!files.length) return { sheetPath: undefined, sheet: undefined }
  const ffmpeg = await resolveBinary('ffmpeg')
  const colsValue = clamp(Math.round(cols ?? (files.length <= 4 ? 2 : files.length <= 9 ? 3 : 4)), 1, 6)
  const rows = Math.ceil(files.length / colsValue)
  const dir = outputDir ?? await mkdtemp(join(tempDir('dsh-storyboard-'), ''))
  const sheetPath = join(dir, name)
  // Use concat demuxer so arbitrary filenames work without %03d numbering.
  const listPath = join(dir, `${name}.txt`)
  const lines = files.map((f) => `file '${String(f).replace(/'/g, "'\\''")}'`)
  await writeFile(listPath, lines.join('\n'), 'utf8')
  await run(ffmpeg, [
    '-hide_banner', '-loglevel', 'error',
    '-f', 'concat', '-safe', '0', '-i', listPath,
    '-vf', `scale=${cellWidth}:-2,tile=${colsValue}x${rows}:padding=6:margin=6:color=white,format=yuvj420p`,
    '-frames:v', '1', '-y', sheetPath,
  ], { timeoutMs: 120000 })
  const data = await readFile(sheetPath)
  const image = onImage ? await onImage({ data, mediaType: 'image/jpeg', name }, label) : undefined
  return { sheetPath, sheet: image, cols: colsValue, rows }
}
