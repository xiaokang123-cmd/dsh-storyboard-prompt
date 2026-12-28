/**
 * Tools contributed by the storyboard preset: `storyboard_import` (download a
 * video URL or Douyin share link into a local cache), `storyboard_probe` (ffprobe metadata),
 * `storyboard_frames` (ffmpeg key frames) and `storyboard_crop` (zoomed detail crops).
 *
 * Mounted from the preset's `plugins` list, so these tools are visible only to
 * agents that selected 「分镜提示词」 mode.
 */
import { importVideoUrl, looksLikeVideoUrl } from './fetch.js'
import { extractCrop, extractFrames, maxFramesFromLimits, probeVideo } from './probe.js'

export const inject = ['tools']

const IMAGE_REF = {
  type: 'object',
  additionalProperties: false,
  properties: {
    attachmentId: { type: 'string' },
    mediaType: { type: 'string' },
    bytes: { type: 'integer' },
    width: { type: 'integer' },
    height: { type: 'integer' },
    name: { type: 'string' },
  },
  required: ['attachmentId', 'mediaType', 'bytes', 'width', 'height'],
}

const FRAME = {
  type: 'object',
  additionalProperties: false,
  properties: {
    timestamp: { type: 'number' },
    label: { type: 'string' },
    path: { type: 'string' },
    image: IMAGE_REF,
  },
  required: ['timestamp', 'label', 'path'],
}

const PROBE_OUTPUT = {
  type: 'object',
  properties: {
    ok: { type: 'boolean' },
    error: { type: 'string' },
    path: { type: 'string' },
    duration: { type: 'number' },
    durationLabel: { type: 'string' },
    bytes: { type: 'integer' },
    width: { type: 'integer' },
    height: { type: 'integer' },
    fps: { type: 'number' },
    codec: { type: 'string' },
    suggestedInterval: { type: 'number' },
    suggestedFrames: { type: 'integer' },
    ffmpegAvailable: { type: 'boolean' },
  },
}

const FRAMES_OUTPUT = {
  type: 'object',
  properties: {
    ok: { type: 'boolean' },
    error: { type: 'string' },
    path: { type: 'string' },
    duration: { type: 'number' },
    durationLabel: { type: 'string' },
    width: { type: 'integer' },
    height: { type: 'integer' },
    fps: { type: 'number' },
    count: { type: 'integer' },
    dir: { type: 'string' },
    sheetPath: { type: 'string' },
    sheet: IMAGE_REF,
    frames: { type: 'array', items: FRAME },
  },
}

const CROP_OUTPUT = {
  type: 'object',
  properties: {
    ok: { type: 'boolean' },
    error: { type: 'string' },
    path: { type: 'string' },
    cropPath: { type: 'string' },
    timestamp: { type: 'number' },
    label: { type: 'string' },
    width: { type: 'integer' },
    crop: {
      type: 'object',
      properties: {
        x: { type: 'number' },
        y: { type: 'number' },
        w: { type: 'number' },
        h: { type: 'number' },
        width: { type: 'integer' },
        height: { type: 'integer' },
      },
    },
    image: IMAGE_REF,
  },
}

const IMPORT_OUTPUT = {
  type: 'object',
  properties: {
    ok: { type: 'boolean' },
    error: { type: 'string' },
    url: { type: 'string' },
    finalUrl: { type: 'string' },
    path: { type: 'string' },
    filename: { type: 'string' },
    bytes: { type: 'integer' },
    sizeLabel: { type: 'string' },
    contentType: { type: 'string' },
    cached: { type: 'boolean' },
    platform: { type: 'string' },
    shareUrl: { type: 'string' },
    videoId: { type: 'string' },
    title: { type: 'string' },
    author: { type: 'string' },
    coverUrl: { type: 'string' },
    watermarkFree: { type: 'boolean' },
    stats: {
      type: 'object',
      properties: {
        likes: { type: 'integer' },
        comments: { type: 'integer' },
        shares: { type: 'integer' },
        collects: { type: 'integer' },
      },
    },
    duration: { type: 'number' },
    durationLabel: { type: 'string' },
    width: { type: 'integer' },
    height: { type: 'integer' },
    fps: { type: 'number' },
    codec: { type: 'string' },
    suggestedInterval: { type: 'number' },
    suggestedFrames: { type: 'integer' },
    ffmpegAvailable: { type: 'boolean' },
    probeError: { type: 'string' },
  },
}

const VIDEO_INPUT = {
  type: 'string',
  description: '本地视频文件的绝对路径，或 http(s) 视频直链 / 抖音分享链接（会自动下载到本地缓存再解析）。',
}

const URL_INPUT = {
  type: 'string',
  description: '视频直链（如 https://example.com/clip.mp4），或抖音分享链接/整段分享口令（如 https://v.douyin.com/xxx/），会自动解析并下载。',
}

const BINARY_OPTIONS = {
  ffmpegPath: { type: 'string', description: '可选：ffmpeg 可执行文件路径；默认从 PATH 或 DSH_STORYBOARD_FFMPEG 查找' },
  ffprobePath: { type: 'string', description: '可选：ffprobe 可执行文件路径；默认从 PATH 或 DSH_STORYBOARD_FFPROBE 查找' },
}

const DOWNLOAD_OPTIONS = {
  allowLocal: { type: 'boolean', description: '可选：允许下载本机/内网地址（如 127.0.0.1、192.168.x.x），默认 false' },
  maxBytes: { type: 'integer', minimum: 1024, description: '可选：最大下载字节数，默认 512MB' },
  timeoutMs: { type: 'integer', minimum: 5000, description: '可选：下载超时毫秒数，默认 300000（5 分钟）' },
  refresh: { type: 'boolean', description: '可选：忽略本地缓存重新下载，默认 false' },
  headers: {
    type: 'object',
    description: '可选：附加请求头（仅允许 User-Agent / Referer / Origin / Accept / Accept-Language / Cookie），用于带防盗链的直链',
    additionalProperties: { type: 'string' },
  },
}

const IMPORT_DESCRIPTION = [
  '通过视频直链（http/https）或抖音分享链接/分享口令把视频下载到本地缓存，并默认读取元数据。用户发来视频链接时先用它导入，再把返回的 path 交给 storyboard_probe / storyboard_frames 抽帧。',
  '抖音（v.douyin.com / iesdouyin.com / douyin.com/video/...）会自动解析出标题、作者、时长、互动数据和无水印播放地址；其他平台目前只接受可直接下载的视频文件地址（.mp4 / .mov / .webm 等）。',
  '同一视频重复调用会命中本地缓存，不会重复下载；storyboard_probe 和 storyboard_frames 也支持直接传 url 或抖音分享口令。',
  '默认拒绝本机回环与保留地址、单文件上限 512MB、超时 5 分钟；从本机服务拉流时可传 allowLocal=true。',
].join('\n')

const PROBE_DESCRIPTION = [
  '用 ffprobe 读取本地视频（或视频直链 / 抖音分享链接）的时长、分辨率、帧率与编码，并给出建议的抽帧间隔与帧数。',
  '在拆解分镜之前先调用它，确认视频确实可读取，再决定抽帧密度。',
  '只读取元数据，不抽取画面，不修改文件。',
].join('\n')

const FRAMES_DESCRIPTION = [
  '用 ffmpeg 从本地视频（或视频直链 / 抖音分享链接）抽取关键帧，并把每一帧作为图片附件直接返回给模型查看，可选返回一张分镜总览拼图。',
  '默认按视频长度均匀取帧（最多 12 张）；可用 start/end/interval 或 times 精确取指定时刻。',
  '看不到的画面不要臆测；抽帧失败时如实说明失败时刻。',
].join('\n')

const CROP_DESCRIPTION = [
  '从视频某一时刻裁切并放大局部画面（人物面部、表情、服装、手部、道具、光源等），把裁切图作为图片附件直接返回给模型查看。',
  'region 使用相对原画面的归一化 0~1 坐标 {x, y, w, h}，原点在左上角；width 指定放大后的输出宽度（320~1280，默认 720）。',
  '在写人物细节、表情细节、服装细节或光影提示词前，先用它确认细节；看不到的不要臆测。',
].join('\n')

function renderImport(value) {
  if (!value?.ok) {
    return [{ type: 'text', text: `导入失败：${value?.error ?? '未知错误'}` }]
  }
  const lines = [
    `【视频已导入】${value.filename ?? value.path}`,
    `来源：${value.url}`,
    `本地路径：${value.path}`,
    `大小：${value.sizeLabel ?? value.bytes ?? '未知'}${value.cached ? '（命中本地缓存）' : '（新下载）'}`,
  ]
  if (value.title) lines.push(`标题：${value.title}${value.author ? ` · 作者：${value.author}` : ''}`)
  if (value.stats) {
    const parts = []
    if (value.stats.likes !== undefined) parts.push(`点赞 ${value.stats.likes}`)
    if (value.stats.comments !== undefined) parts.push(`评论 ${value.stats.comments}`)
    if (value.stats.shares !== undefined) parts.push(`转发 ${value.stats.shares}`)
    if (value.stats.collects !== undefined) parts.push(`收藏 ${value.stats.collects}`)
    if (parts.length) lines.push(`互动：${parts.join(' · ')}`)
  }
  if (value.durationLabel) {
    lines.push(`时长：${value.durationLabel}（${value.duration}s） · 分辨率：${value.width}×${value.height} · 帧率：${value.fps} fps · 编码：${value.codec || '未知'}`)
    lines.push(`建议：间隔 ${value.suggestedInterval}s 抽帧，约 ${value.suggestedFrames} 张`)
  } else if (value.probeError) {
    lines.push(`元数据读取失败：${value.probeError}`)
  }
  lines.push('下一步：用 storyboard_frames 传入上面的本地路径抽帧查看画面。')
  return [{ type: 'text', text: lines.join('\n') }]
}

function renderProbe(value) {
  if (!value?.ok) {
    return [{ type: 'text', text: `探测失败：${value?.error ?? '未知错误'}` }]
  }
  const lines = [
    `【视频元数据】${value.path}`,
    `时长：${value.durationLabel}（${value.duration}s） · 分辨率：${value.width}×${value.height} · 帧率：${value.fps} fps · 编码：${value.codec || '未知'}`,
    `建议：间隔 ${value.suggestedInterval}s 抽帧，约 ${value.suggestedFrames} 张`,
  ]
  if (!value.ffmpegAvailable) lines.push('注意：ffmpeg 不可用，无法调用 storyboard_frames。')
  return [{ type: 'text', text: lines.join('\n') }]
}

function renderFrames(value) {
  if (!value?.ok) {
    return [{ type: 'text', text: `抽帧失败：${value?.error ?? '未知错误'}` }]
  }
  const blocks = [{
    type: 'text',
    text: `【分镜关键帧】${value.path}\n时长 ${value.durationLabel} · ${value.width}×${value.height} · ${value.fps} fps · 共 ${value.count} 帧`,
  }]
  if (value.sheet !== undefined) {
    blocks.push({ type: 'text', text: '—— 分镜总览 ——' })
    blocks.push({ type: 'image', attachment: value.sheet })
  }
  for (const frame of value.frames ?? []) {
    blocks.push({ type: 'text', text: `—— ${frame.label} ——` })
    if (frame.image !== undefined) {
      blocks.push({ type: 'image', attachment: frame.image })
    } else {
      blocks.push({ type: 'text', text: `已保存：${frame.path}` })
    }
  }
  return blocks
}

function renderCrop(value) {
  if (!value?.ok) {
    return [{ type: 'text', text: `裁切失败：${value?.error ?? '未知错误'}` }]
  }
  const blocks = [{ type: 'text', text: `【局部放大】${value.label}` }]
  if (value.image !== undefined) {
    blocks.push({ type: 'image', attachment: value.image })
  } else {
    blocks.push({ type: 'text', text: `已保存：${value.cropPath}` })
  }
  return blocks
}

function normalizeImageRef(ref, name) {
  return {
    attachmentId: ref.attachmentId,
    mediaType: ref.mediaType,
    bytes: ref.bytes,
    width: ref.width,
    height: ref.height,
    ...(ref.name ?? name ? { name: ref.name ?? name } : {}),
  }
}

async function canAttachImages(ctx, exec) {
  const llm = ctx.get('llm')
  const header = exec.agent?.session?.requestHeader?.()
  const provider = header?.config?.provider ?? exec.agent?.options?.provider
  const model = header?.config?.model ?? exec.agent?.options?.model
  if (llm === undefined || provider === undefined || model === undefined) return true
  try {
    const info = await llm.resolveModelInfo(provider, model, exec.signal)
    return info.inputModalities === undefined || info.inputModalities.includes('image')
  } catch {
    return true
  }
}

async function resolveVideoInput(args) {
  const raw = args?.url ?? args?.video ?? ''
  const value = String(raw).trim()
  if (looksLikeVideoUrl(value)) {
    const imported = await importVideoUrl(value, args)
    return { video: imported.path, imported }
  }
  if (args?.url !== undefined && value === '') throw new Error('请提供视频链接或抖音分享口令。')
  return { video: value }
}

export function apply(ctx) {
  ctx.tools.register({
    name: 'storyboard_import',
    description: IMPORT_DESCRIPTION,
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        url: URL_INPUT,
        probe: { type: 'boolean', description: '下载后是否用 ffprobe 读取元数据，默认 true' },
        ...DOWNLOAD_OPTIONS,
        ...BINARY_OPTIONS,
      },
      required: ['url'],
    },
    output: {
      schema: IMPORT_OUTPUT,
      render: (_args, value) => renderImport(value),
    },
    timeoutMs: 600000,
    isConcurrencySafe: () => false,
    async execute(args) {
      try {
        const imported = await importVideoUrl(args?.url, args)
        if (args?.probe === false) return imported
        const meta = await probeVideo(imported.path, args)
        return {
          ...imported,
          ...(meta.ok
            ? {
              duration: meta.duration,
              durationLabel: meta.durationLabel,
              width: meta.width,
              height: meta.height,
              fps: meta.fps,
              codec: meta.codec,
              suggestedInterval: meta.suggestedInterval,
              suggestedFrames: meta.suggestedFrames,
              ffmpegAvailable: meta.ffmpegAvailable,
            }
            : { probeError: meta.error }),
        }
      } catch (error) {
        return { ok: false, error: String(error?.message ?? error), url: String(args?.url ?? '') }
      }
    },
  })

  ctx.tools.register({
    name: 'storyboard_probe',
    description: PROBE_DESCRIPTION,
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        video: VIDEO_INPUT,
        url: URL_INPUT,
        ...DOWNLOAD_OPTIONS,
        ...BINARY_OPTIONS,
      },
      required: [],
    },
    output: {
      schema: PROBE_OUTPUT,
      render: (_args, value) => renderProbe(value),
    },
    timeoutMs: 120000,
    isConcurrencySafe: () => true,
    async execute(args) {
      try {
        const { video } = await resolveVideoInput(args)
        return await probeVideo(video, args)
      } catch (error) {
        return { ok: false, error: String(error?.message ?? error), path: String(args?.video ?? args?.url ?? '') }
      }
    },
  })

  ctx.tools.register({
    name: 'storyboard_frames',
    description: FRAMES_DESCRIPTION,
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        video: VIDEO_INPUT,
        url: URL_INPUT,
        start: { type: 'number', description: '起始秒数，默认 0' },
        end: { type: 'number', description: '结束秒数，默认视频末尾' },
        interval: { type: 'number', description: '每隔多少秒抽一帧；与 count 二选一' },
        count: { type: 'integer', minimum: 1, maximum: 16, description: '均匀抽帧数量；与 interval 二选一' },
        times: { type: 'array', items: { type: 'number' }, description: '精确抽帧时刻列表（秒），优先于其他参数' },
        width: { type: 'integer', minimum: 320, maximum: 1280, description: '单帧缩放宽度，默认 720' },
        sheet: { type: 'boolean', description: '是否附加一张分镜总览拼图，默认 true' },
        ...DOWNLOAD_OPTIONS,
        ...BINARY_OPTIONS,
      },
      required: [],
    },
    output: {
      schema: FRAMES_OUTPUT,
      render: (_args, value) => renderFrames(value),
    },
    timeoutMs: 600000,
    isConcurrencySafe: () => false,
    async execute(args, exec) {
      const attachments = ctx.get('attachments')
      const images = attachments !== undefined && (await canAttachImages(ctx, exec))
      const cap = images ? maxFramesFromLimits(attachments.imageLimits) : 16
      const requested = Array.isArray(args?.times)
        ? args.times.length
        : Number(args?.count ?? 0) > 0
          ? Number(args.count)
          : 16
      const effective = {
        ...args,
        count: Math.min(cap, Math.max(1, requested)),
        times: Array.isArray(args?.times) ? args.times.slice(0, cap) : undefined,
        sheet: args?.sheet !== false && images,
      }
      try {
        const { video } = await resolveVideoInput(effective)
        return await extractFrames({ ...effective, video }, {
          onImage: images
            ? async (input, name) => normalizeImageRef(await attachments.saveImage(input), name)
            : undefined,
        })
      } catch (error) {
        return { ok: false, error: String(error?.message ?? error), path: String(args?.video ?? args?.url ?? '') }
      }
    },
  })

  ctx.tools.register({
    name: 'storyboard_crop',
    description: CROP_DESCRIPTION,
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        video: VIDEO_INPUT,
        url: URL_INPUT,
        time: { type: 'number', description: '取帧时刻（秒），默认 0' },
        region: {
          type: 'object',
          description: '相对原画面的归一化区域 {x, y, w, h}，取值 0~1，原点在左上角；省略则取全画面',
          properties: {
            x: { type: 'number' },
            y: { type: 'number' },
            w: { type: 'number' },
            h: { type: 'number' },
          },
        },
        width: { type: 'integer', minimum: 320, maximum: 1280, description: '放大后的输出宽度，默认 720' },
        ...DOWNLOAD_OPTIONS,
        ...BINARY_OPTIONS,
      },
      required: [],
    },
    output: {
      schema: CROP_OUTPUT,
      render: (_args, value) => renderCrop(value),
    },
    timeoutMs: 600000,
    isConcurrencySafe: () => false,
    async execute(args, exec) {
      const attachments = ctx.get('attachments')
      const images = attachments !== undefined && (await canAttachImages(ctx, exec))
      try {
        const { video } = await resolveVideoInput(args)
        return await extractCrop({ ...args, video }, {
          onImage: images
            ? async (input, name) => normalizeImageRef(await attachments.saveImage(input), name)
            : undefined,
        })
      } catch (error) {
        return { ok: false, error: String(error?.message ?? error), path: String(args?.video ?? args?.url ?? '') }
      }
    },
  })
}
