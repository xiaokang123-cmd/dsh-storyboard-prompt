import { execFile } from 'node:child_process'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { promisify } from 'node:util'

const exec = promisify(execFile)
const MAX_FRAMES = 16

function run(binary, args, timeoutMs = 60000) {
  return exec(binary, args, {
    windowsHide: true,
    maxBuffer: 8 * 1024 * 1024,
    timeout: timeoutMs,
  })
}

async function candidateBinaries(name, override) {
  const candidates = []
  if (typeof override === 'string' && override.trim() !== '') candidates.push(override.trim())
  const envKey = name === 'ffprobe' ? 'DSH_STORYBOARD_FFPROBE' : 'DSH_STORYBOARD_FFMPEG'
  const envValue = process.env[envKey]
  if (typeof envValue === 'string' && envValue.trim() !== '') candidates.push(envValue.trim())
  candidates.push(name)
  if (process.platform === 'win32') candidates.push(`${name}.exe`)
  return candidates
}

export async function resolveBinary(name, override) {
  const errors = []
  for (const candidate of await candidateBinaries(name, override)) {
    try {
      await run(candidate, ['-version'], 10000)
      return candidate
    } catch (error) {
      errors.push(`${candidate}: ${error?.message ?? String(error)}`)
    }
  }
  throw new Error(
    `找不到 ${name}。请安装 FFmpeg 并加入 PATH，或设置 ${name === 'ffprobe' ? 'DSH_STORYBOARD_FFPROBE' : 'DSH_STORYBOARD_FFMPEG'} 环境变量。(${errors.join('; ')})`,
  )
}

export function formatDuration(seconds) {
  if (!Number.isFinite(seconds) || seconds <= 0) return '未知'
  const total = Math.round(seconds)
  const h = Math.floor(total / 3600)
  const m = Math.floor((total % 3600) / 60)
  const s = total % 60
  return h > 0
    ? `${h}小时${m}分${String(s).padStart(2, '0')}秒`
    : m > 0
      ? `${m}分${String(s).padStart(2, '0')}秒`
      : `${s}秒`
}

function parseRate(rate) {
  if (typeof rate !== 'string' || rate === '' || rate === '0/0') return 0
  const [num, den] = rate.split('/').map(Number)
  if (!Number.isFinite(num) || !Number.isFinite(den) || den === 0) return Number(rate) || 0
  return num / den
}

export async function probeVideo(videoPath, { ffprobePath, ffmpegPath } = {}) {
  const file = resolve(String(videoPath ?? '').trim())
  if (file === '') throw new Error('请提供本地视频路径或视频直链。')
  let ffprobe
  try {
    ffprobe = await resolveBinary('ffprobe', ffprobePath)
  } catch (error) {
    return { ok: false, error: error.message, path: file }
  }
  const { stdout } = await run(ffprobe, [
    '-v', 'error',
    '-show_entries', 'format=duration,size:stream=index,codec_type,codec_name,width,height,r_frame_rate,avg_frame_rate',
    '-of', 'json',
    file,
  ])
  const data = JSON.parse(stdout)
  const format = data.format ?? {}
  const stream = (data.streams ?? []).find((s) => s.codec_type === 'video') ?? {}
  const duration = Number(format.duration) || 0
  const width = Number(stream.width) || 0
  const height = Number(stream.height) || 0
  const fps = parseRate(stream.avg_frame_rate) || parseRate(stream.r_frame_rate)
  const suggestedInterval = duration > 0 ? Math.max(2, Math.min(15, Math.round(duration / 10))) : 5
  const suggestedFrames = duration > 0
    ? Math.min(12, Math.max(4, Math.round(duration / suggestedInterval)))
    : 6
  let ffmpegOk = true
  try {
    await resolveBinary('ffmpeg', ffmpegPath)
  } catch {
    ffmpegOk = false
  }
  return {
    ok: true,
    path: file,
    duration,
    durationLabel: formatDuration(duration),
    bytes: Number(format.size) || 0,
    width,
    height,
    fps: Math.round(fps * 100) / 100,
    codec: typeof stream.codec_name === 'string' ? stream.codec_name : '',
    suggestedInterval,
    suggestedFrames,
    ffmpegAvailable: ffmpegOk,
  }
}

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value))
}

function buildTimestamps(meta, args) {
  const duration = meta.duration
  const safeEnd = Math.max(0, duration - Math.max(0.2, 2 / (meta.fps || 24)))
  const start = clamp(Number(args.start ?? 0) || 0, 0, Math.max(0, duration - 0.1))
  const endArg = args.end === undefined ? duration : Number(args.end)
  const end = clamp(
    Number.isFinite(endArg) && endArg > start ? endArg : duration,
    start,
    Math.max(start, duration),
  )
  if (Array.isArray(args.times) && args.times.length > 0) {
    return args.times
      .map((t) => Number(t))
      .filter((t) => Number.isFinite(t) && t >= 0 && t <= duration)
      .slice(0, MAX_FRAMES)
      .map((t) => Math.round(Math.min(t, safeEnd) * 100) / 100)
  }
  const interval = Number(args.interval)
  if (Number.isFinite(interval) && interval > 0) {
    const out = []
    const limit = Math.min(end, safeEnd)
    for (let t = start; t <= limit + 0.001 && out.length < MAX_FRAMES; t += interval) {
      out.push(Math.round(t * 100) / 100)
    }
    return out
  }
  const count = clamp(Math.round(Number(args.count ?? meta.suggestedFrames) || meta.suggestedFrames), 1, MAX_FRAMES)
  if (count === 1) return [Math.round(start * 100) / 100]
  const span = Math.min(end, safeEnd) - start
  return Array.from({ length: count }, (_, index) =>
    Math.round((start + (span * index) / (count - 1)) * 100) / 100,
  )
}

export async function extractFrames(args, { onImage } = {}) {
  const meta = await probeVideo(args.video, args)
  if (!meta.ok) return meta
  if (!meta.ffmpegAvailable) {
    return { ...meta, ok: false, error: meta.error ?? 'ffmpeg 不可用，无法抽帧。' }
  }
  const ffmpeg = await resolveBinary('ffmpeg', args.ffmpegPath)
  const timestamps = buildTimestamps(meta, args)
  const width = clamp(Math.round(Number(args.width ?? 720) || 720), 320, 1280)
  const dir = await mkdtemp(join(tmpdir(), 'dsh-storyboard-'))
    const frames = []
    try {
      for (const [index, timestamp] of timestamps.entries()) {
        const okIndex = frames.filter((frame) => frame.path !== '').length + 1
        const file = join(dir, `f${String(okIndex).padStart(3, '0')}.jpg`)
        try {
          await run(ffmpeg, [
          '-hide_banner',
          '-loglevel', 'error',
          '-ss', String(timestamp),
          '-i', meta.path,
          '-frames:v', '1',
          '-vf', `scale='min(${width},iw)':-2,format=yuvj420p`,
          '-q:v', '3',
          '-y',
          file,
        ], 60000)
        const data = await readFile(file)
        const label = `t=${formatDuration(timestamp)} (${timestamp}s)`
        const image = onImage
          ? await onImage({ data, mediaType: 'image/jpeg', name: `storyboard-${String(okIndex).padStart(2, '0')}.jpg` }, label)
          : undefined
        frames.push({ timestamp, label, path: file, image })
      } catch (error) {
        frames.push({ timestamp, label: `t=${formatDuration(timestamp)} (${timestamp}s) · 抽帧失败`, path: '', error: String(error?.message ?? error) })
      }
    }
    if (frames.every((frame) => frame.path === '')) {
      await rm(dir, { recursive: true, force: true }).catch(() => {})
      return { ok: false, error: `全部抽帧失败：${frames[0]?.error ?? '未知错误'}`, path: meta.path }
    }
    let sheetPath
    let sheet
    const okFrames = frames.filter((frame) => frame.path !== '')
    if (args.sheet !== false && okFrames.length > 1) {
      sheetPath = join(dir, 'sheet.jpg')
      const cols = okFrames.length <= 4 ? 2 : 3
      const rows = Math.ceil(okFrames.length / cols)
      try {
        await run(ffmpeg, [
          '-hide_banner',
          '-loglevel', 'error',
          '-start_number', '1',
          '-i', join(dir, 'f%03d.jpg'),
          '-vf', `scale=360:-2,tile=${cols}x${rows}:padding=6:margin=6:color=white,format=yuvj420p`,
          '-frames:v', '1',
          '-y',
          sheetPath,
        ], 60000)
        const data = await readFile(sheetPath)
        if (onImage) {
          sheet = await onImage({ data, mediaType: 'image/jpeg', name: 'storyboard-sheet.jpg' }, '分镜总览')
        }
      } catch {
        sheetPath = undefined
      }
    }
    return {
      ok: true,
      path: meta.path,
      duration: meta.duration,
      durationLabel: meta.durationLabel,
      width: meta.width,
      height: meta.height,
      fps: meta.fps,
      count: okFrames.length,
      dir,
      sheetPath,
      sheet,
      frames: frames.map(({ timestamp, label, path: framePath, image }) => ({
        timestamp,
        label,
        path: framePath,
        ...(image === undefined ? {} : { image }),
      })),
    }
  } catch (error) {
    await rm(dir, { recursive: true, force: true }).catch(() => {})
    return { ok: false, error: String(error?.message ?? error), path: meta.path }
  }
}

export function maxFramesFromLimits(limits) {
  const perMessage = Number(limits?.maxImagesPerMessage) || 12
  return clamp(perMessage - 1, 1, MAX_FRAMES)
}

/**
 * Crop and enlarge a region of one frame so small details (face, expression,
 * clothing, props, light source) can actually be read before writing prompts.
 * `region` uses normalized 0..1 coordinates relative to the source frame.
 */
export async function extractCrop(args, { onImage } = {}) {
  const meta = await probeVideo(args.video, args)
  if (!meta.ok) return meta
  if (!meta.ffmpegAvailable) {
    return { ...meta, ok: false, error: 'ffmpeg 不可用，无法裁切画面。' }
  }
  const ffmpeg = await resolveBinary('ffmpeg', args.ffmpegPath)
  const time = clamp(Number(args.time ?? 0) || 0, 0, Math.max(0, meta.duration - 0.1))
  const region = args.region ?? {}
  const rx = clamp(Number(region.x ?? 0) || 0, 0, 0.98)
  const ry = clamp(Number(region.y ?? 0) || 0, 0, 0.98)
  const rw = clamp(Number(region.w ?? 1) || 1, 0.02, 1 - rx)
  const rh = clamp(Number(region.h ?? 1) || 1, 0.02, 1 - ry)
  const even = (n) => Math.max(2, Math.floor(n / 2) * 2)
  const cw = even(meta.width * rw)
  const ch = even(meta.height * rh)
  const cx = even(meta.width * rx)
  const cy = even(meta.height * ry)
  const width = clamp(Math.round(Number(args.width ?? 720) || 720), 320, 1280)
  const dir = await mkdtemp(join(tmpdir(), 'dsh-storyboard-crop-'))
  const file = join(dir, 'crop.jpg')
  try {
    await run(ffmpeg, [
      '-hide_banner',
      '-loglevel', 'error',
      '-ss', String(time),
      '-i', meta.path,
      '-frames:v', '1',
      '-vf', `crop=${cw}:${ch}:${cx}:${cy},scale=${width}:-2:flags=lanczos,format=yuvj420p`,
      '-q:v', '2',
      '-y',
      file,
    ], 60000)
    const data = await readFile(file)
    const label = `t=${formatDuration(time)} (${time}s) · 局部 (${rx.toFixed(2)}, ${ry.toFixed(2)}) ${rw.toFixed(2)}×${rh.toFixed(2)}`
    const image = onImage
      ? await onImage({ data, mediaType: 'image/jpeg', name: 'storyboard-crop.jpg' }, label)
      : undefined
    return {
      ok: true,
      path: meta.path,
      timestamp: time,
      label,
      cropPath: file,
      crop: { x: rx, y: ry, w: rw, h: rh, width: cw, height: ch },
      width,
      ...(image === undefined ? {} : { image }),
    }
  } catch (error) {
    await rm(dir, { recursive: true, force: true }).catch(() => {})
    return { ok: false, error: String(error?.message ?? error), path: meta.path }
  }
}
