/**
 * Audio transcription (via DSH's speechToText service), audio pacing analysis,
 * and subtitle-crop extraction for caption OCR by the reading model.
 */
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { clamp, resolveBinary, resolveVideoInput, round2, run, tempDir } from './media.js'
import { probeVideo } from './probe.js'
import { buildImageSheet, decodeRgbFrame, detectActiveBounds, subtitleRegion } from './vision.js'

/** Split a long audio timeline into STT-friendly chunks (<=120s each). */
export function planAudioChunks(duration, { maxSeconds = 3600, chunkSeconds = 100 } = {}) {
  const total = clamp(Number(duration) || 0, 0, clamp(Number(maxSeconds) || 3600, 1, 3600))
  const size = clamp(Number(chunkSeconds) || 100, 10, 120)
  const chunks = []
  for (let start = 0; start < total - 0.001; start += size) {
    const length = round2(Math.min(size, total - start))
    chunks.push({ start: round2(start), end: round2(start + length), duration: length })
  }
  return chunks
}

export async function extractAudioWav(videoPath, { ffmpegPath, wavPath, maxSeconds = 120, start = 0, sampleRate = 16000 } = {}) {
  const ffmpeg = await resolveBinary('ffmpeg', ffmpegPath)
  const offset = Math.max(0, Number(start) || 0)
  const seconds = clamp(Number(maxSeconds) || 120, 1, 120)
  const rate = Number(sampleRate) === 24000 ? 24000 : 16000
  const args = ['-hide_banner', '-loglevel', 'error']
  if (offset > 0) args.push('-ss', String(offset))
  args.push(
    '-i', videoPath,
    '-t', String(seconds),
    '-vn', '-ac', '1', '-ar', String(rate), '-c:a', 'pcm_s16le',
    '-y', wavPath,
  )
  await run(ffmpeg, args, { timeoutMs: 120000 })
  const data = await readFile(wavPath)
  return { wavPath, bytes: data.length, start: offset, seconds, sampleRate: rate, data }
}

function parseAudioStats(stderr) {
  const text = String(stderr)
  const mean = /mean_volume:\s*(-?[0-9.]+)\s*dB/.exec(stderr)
  const max = /max_volume:\s*(-?[0-9.]+)\s*dB/.exec(stderr)
  const silences = []
  for (const m of text.matchAll(/silence_(start|end):\s*([0-9.]+)/g)) {
    silences.push({ kind: m[1], time: round2(Number(m[2])) })
  }
  const intervals = []
  let start = null
  for (const item of silences) {
    if (item.kind === 'start') start = item.time
    else if (start !== null) {
      intervals.push({ start, end: item.time, duration: round2(item.time - start) })
      start = null
    }
  }
  return {
    meanVolumeDb: mean ? Number(mean[1]) : undefined,
    maxVolumeDb: max ? Number(max[1]) : undefined,
    silenceIntervals: intervals,
  }
}

export async function analyzeAudio(args, { ctx } = {}) {
  const { video } = await resolveVideoInput(ctx, args)
  const meta = await probeVideo(video, args)
  if (!meta.ok) return meta
  if (!meta.ffmpegAvailable || !meta.hasAudio) {
    return { ok: true, video: meta.path, hasAudio: false, note: '无音轨或 ffmpeg 不可用，仅做画面分析。' }
  }
  const ffmpeg = await resolveBinary('ffmpeg', args.ffmpegPath)
  const { stderr } = await run(ffmpeg, [
    '-hide_banner', '-i', meta.path,
    '-af', 'volumedetect,silencedetect=noise=-35dB:d=0.4',
    '-f', 'null', '-',
  ], { timeoutMs: 600000 })
  const stats = parseAudioStats(stderr)
  return {
    ok: true,
    video: meta.path,
    duration: meta.duration,
    hasAudio: true,
    ...stats,
    pacingHint: stats.silenceIntervals.length > 3
      ? '存在较多停顿，分镜时长可适当拉长以容纳留白。'
      : '音轨连续，适合按节拍/语义切分镜头。',
  }
}

async function getSpeechToText(ctx) {
  if (!ctx) return null
  try {
    if (typeof ctx.optional === 'function') return ctx.optional('speechToText')
    if (typeof ctx.get === 'function') return ctx.get('speechToText')
  } catch { /* Service not installed in this session. */ }
  return null
}

function timecode(seconds) {
  const s = Math.max(0, Math.round(Number(seconds) || 0))
  return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`
}

/** Map timestamped transcript chunks onto storyboard shots by time overlap. */
export function alignTranscriptToShots(segments, shots = []) {
  if (!Array.isArray(shots) || shots.length === 0) return []
  return shots.map((shot) => {
    const start = Number(shot.start) || 0
    const end = Number(shot.end ?? start + (Number(shot.duration) || 0)) || start
    const parts = (segments ?? [])
      .filter((seg) => seg.start < end && seg.end > start)
      .map((seg) => String(seg.text ?? '').trim())
      .filter(Boolean)
    return { index: shot.index, start, end, text: parts.join(' ').trim() }
  })
}

export async function transcribeAudio(args, { ctx, exec } = {}) {
  const { video } = await resolveVideoInput(ctx, args)
  const meta = await probeVideo(video, args)
  if (!meta.ok) return meta
  if (!meta.ffmpegAvailable) return { ...meta, ok: false, error: 'ffmpeg 不可用，无法提取音轨。' }
  if (!meta.hasAudio) return { ok: true, video: meta.path, hasAudio: false, text: '', segments: [], note: '视频无音轨，跳过语音转写。' }
  const stt = await getSpeechToText(ctx)
  const dir = args.wavPath ? undefined : await mkdtemp(tempDir('dsh-storyboard-audio-'))
  const chunks = planAudioChunks(meta.duration, {
    maxSeconds: args.maxSeconds ?? meta.duration,
    chunkSeconds: args.chunkSeconds ?? 100,
  })
  const sampleRate = args.sampleRate ?? 16000
  const wavPaths = []
  try {
    if (!stt || typeof stt.transcribe !== 'function') {
      const first = chunks[0] ?? { start: 0, duration: 120 }
      const wavPath = args.wavPath ?? join(dir, 'audio.wav')
      const wav = await extractAudioWav(meta.path, {
        ffmpegPath: args.ffmpegPath, wavPath, start: first.start, maxSeconds: first.duration, sampleRate,
      })
      return {
        ok: false,
        video: meta.path,
        wavPath,
        wavBytes: wav.bytes,
        error: '当前会话没有 speechToText 服务；已生成 16kHz 单声道 WAV，可手动转写或安装语音转写插件。',
      }
    }
    const segments = []
    let providerId
    let language = args.language
    let inferenceSeconds = 0
    for (const [index, chunk] of chunks.entries()) {
      const wavPath = args.wavPath && chunks.length === 1
        ? args.wavPath
        : join(dir, `chunk-${String(index + 1).padStart(3, '0')}.wav`)
      const wav = await extractAudioWav(meta.path, {
        ffmpegPath: args.ffmpegPath,
        wavPath,
        start: chunk.start,
        maxSeconds: chunk.duration,
        sampleRate,
      })
      wavPaths.push(wavPath)
      const spec = await stt.resolve({ audio: wav.data, providerId: args.providerId, language })
      const result = await stt.transcribe(spec, exec?.signal)
      providerId = spec.providerId
      language = spec.language
      inferenceSeconds += Number(result.inferenceSeconds) || 0
      segments.push({
        index: index + 1,
        start: chunk.start,
        end: chunk.end,
        text: String(result.text ?? '').trim(),
        wavPath,
      })
    }
    const text = chunks.length > 1
      ? segments.map((seg) => `[${timecode(seg.start)}–${timecode(seg.end)}] ${seg.text}`).join('\n')
      : (segments[0]?.text ?? '')
    return {
      ok: true,
      video: meta.path,
      wavPath: wavPaths[0],
      wavPaths,
      wavBytes: wavPaths.length,
      providerId,
      language,
      text,
      segments,
      shotDialogue: alignTranscriptToShots(segments, args.shots),
      inferenceSeconds: round2(inferenceSeconds),
      chunkCount: chunks.length,
      coveredSeconds: round2(chunks.at(-1)?.end ?? 0),
      duration: meta.duration,
    }
  } catch (error) {
    const message = String(error?.message ?? error)
    if (dir) await rm(dir, { recursive: true, force: true }).catch(() => {})
    return { ok: false, video: meta.path, wavPath: wavPaths[0], error: message }
  }
}

/** Extract subtitle-band crops as high-resolution images for model OCR. */
export async function scanCaptions(args, { ctx, onImage, exec } = {}) {
  const { video } = await resolveVideoInput(ctx, args)
  const meta = await probeVideo(video, args)
  if (!meta.ok) return meta
  if (!meta.ffmpegAvailable) return { ...meta, ok: false, error: 'ffmpeg 不可用，无法提取字幕帧。' }
  const ffmpeg = await resolveBinary('ffmpeg', args.ffmpegPath)
  const interval = clamp(Number(args.interval ?? 2) || 2, 0.2, 30)
  const maxFrames = clamp(Math.round(Number(args.maxFrames ?? 12) || 12), 1, 24)
  const dir = await mkdtemp(tempDir('dsh-storyboard-captions-'))
  try {
    const probeFrame = await decodeRgbFrame(meta.path, Math.min(0.5, meta.duration / 2), { ffmpegPath: args.ffmpegPath, width: 120 })
    const active = detectActiveBounds(probeFrame)
    const region = args.region ?? (args.auto !== false ? subtitleRegion(active) : { x: 0, y: 0, w: 1, h: 1 })
    const rx = clamp(Number(region.x ?? 0), 0, 0.98)
    const ry = clamp(Number(region.y ?? 0.74), 0, 0.98)
    const rw = clamp(Number(region.w ?? 0.9), 0.02, 1 - rx)
    const rh = clamp(Number(region.h ?? 0.23), 0.02, 1 - ry)
    const even = (n) => Math.max(2, Math.floor(n / 2) * 2)
    const cropW = even(meta.width * rw)
    const cropH = even(meta.height * rh)
    const cropX = even(meta.width * rx)
    const cropY = even(meta.height * ry)
    const targetWidth = clamp(Math.round(Number(args.width ?? 960) || 960), 320, 1920)
    const files = []
    const frames = []
    const times = []
    for (let t = 0; t < meta.duration && times.length < maxFrames; t += interval) times.push(round2(t))
    for (const t of times) {
      const file = join(dir, `cap${String(frames.length + 1).padStart(3, '0')}.jpg`)
      await run(ffmpeg, [
        '-hide_banner', '-loglevel', 'error',
        '-ss', String(t), '-i', meta.path, '-frames:v', '1',
        '-vf', `crop=${cropW}:${cropH}:${cropX}:${cropY},scale=${targetWidth}:-2,unsharp=5:5:1.0:5:5:0.0,format=yuvj420p`,
        '-q:v', '2', '-y', file,
      ], { timeoutMs: 60000, signal: exec?.signal })
      files.push(file)
      frames.push({ time: t, path: file })
    }
    const sheetInfo = files.length > 1
      ? await buildImageSheet(files, {
        outputDir: dir, name: 'captions-sheet.jpg', cols: 1, cellWidth: targetWidth,
        onImage, label: '字幕区域逐帧 OCR 证据',
      })
      : { sheetPath: undefined, sheet: undefined }
    await writeFile(join(dir, 'captions.json'), JSON.stringify({ region, frames }, null, 2), 'utf8')
    return {
      ok: true,
      video: meta.path,
      duration: meta.duration,
      region,
      activeBounds: active,
      interval,
      frames,
      sheetPath: sheetInfo.sheetPath,
      ...(sheetInfo.sheet === undefined ? {} : { sheet: sheetInfo.sheet }),
      ocrHint: '请直接读取附图中每帧的中/英文字幕，按时间顺序去重后写入分镜台词与旁白；若画面无字幕，结合 storyboard_transcribe 的语音转写结果。',
      dir,
    }
  } catch (error) {
    await rm(dir, { recursive: true, force: true }).catch(() => {})
    return { ok: false, error: String(error?.message ?? error), video: meta.path }
  }
}
