/**
 * Tools contributed by the 「分镜提示词」 preset.
 *
 * Input coverage: attachmentId / local path / direct URL / Douyin, Bilibili,
 * Xiaohongshu, Kuaishou, YouTube share links / multi-image sets / text plot.
 * Visual analysis: frame sampling, scene-cut detection, motion strips,
 * character tracking, zoomed crops, caption crop OCR evidence.
 * Audio analysis: DSH speech-to-text transcription, volume/silence pacing.
 * Delivery: parameter presets, templates, quality tiers, language packs,
 * validation, checkpoint/resume, Markdown/CSV/JSON/SRT/Fountain/HTML export,
 * and a single complete zh/en storyboard prompt Markdown.
 */
import { analyzeAudio, scanCaptions, transcribeAudio } from './audio.js'
import { readFile } from 'node:fs/promises'
import { basename } from 'node:path'
import { attachCharacterPack, checkCharacterPack, renderCharacterSheet } from './character.js'
import {
  exportStoryboard, LANGUAGE_PACKS, listCheckpoints, loadCheckpoint,
  NARRATIVE_TEMPLATES, PARAMETER_PRESETS, QUALITY_TIERS,
  renderStoryboard, saveCheckpoint, validateStoryboard,
} from './deliverables.js'
import { canAttachImages, resolveVideoInput } from './media.js'
import { extractCrop, extractFrames, ffmpegSetupStatus, maxFramesFromLimits, probeVideo } from './probe.js'
import { deliverCompletePrompt } from './prompt.js'
import { detectShots, trackCharacters } from './shots.js'
import { buildImageSheet, detectActiveBounds, detectSubjectRegion, extractMotionStrip, subtitleRegion } from './vision.js'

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

const VIDEO_INPUT = {
  type: 'string',
  description: '本地视频文件的绝对路径，或 http(s) 视频直链 / 抖音·B站·小红书·快手·YouTube 分享链接。',
}
const URL_INPUT = {
  type: 'string',
  description: '视频直链或分享链接/分享口令；会自动解析并下载到本地缓存。',
}
const ATTACHMENT_INPUT = {
  attachmentId: { type: 'string', description: '用户上传的视频附件 ID（sha256:...），优先于 video/url' },
}
const BINARY_OPTIONS = {
  ffmpegPath: { type: 'string', description: '可选：ffmpeg 可执行文件路径；默认从 PATH 或 DSH_STORYBOARD_FFMPEG 查找' },
  ffprobePath: { type: 'string', description: '可选：ffprobe 可执行文件路径；默认从 PATH 或 DSH_STORYBOARD_FFPROBE 查找' },
}
const DOWNLOAD_OPTIONS = {
  allowLocal: { type: 'boolean', description: '可选：允许下载本机/内网地址，默认 false' },
  maxBytes: { type: 'integer', minimum: 1024, description: '可选：最大下载字节数，默认 512MB' },
  timeoutMs: { type: 'integer', minimum: 5000, description: '可选：下载超时毫秒数，默认 300000' },
  refresh: { type: 'boolean', description: '可选：忽略本地缓存重新下载，默认 false' },
  headers: { type: 'object', additionalProperties: { type: 'string' }, description: '可选：附加请求头（User-Agent / Referer / Origin / Accept / Accept-Language / Cookie）' },
}
const REGION = {
  type: 'object',
  description: '相对原画面的归一化区域 {x, y, w, h}，取值 0~1，原点在左上角',
  properties: { x: { type: 'number' }, y: { type: 'number' }, w: { type: 'number' }, h: { type: 'number' } },
}
const LOOSE_OBJECT = { type: 'object', additionalProperties: true }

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

function makeImageSink(ctx, exec) {
  const attachments = ctx?.get?.('attachments')
  if (!attachments) return null
  // canAttachImages is async; callers await it before calling this helper.
  return async (input, name) => normalizeImageRef(await attachments.saveImage(input), name)
}

function textBlock(text) {
  return [{ type: 'text', text }]
}

function imageOrPathBlocks(value, pathKey, label) {
  const blocks = [{ type: 'text', text: label }]
  if (value?.image !== undefined) blocks.push({ type: 'image', attachment: value.image })
  else if (value?.[pathKey]) blocks.push({ type: 'text', text: `已保存：${value[pathKey]}` })
  else if (value?.error) blocks.push({ type: 'text', text: `失败：${value.error}` })
  return blocks
}

function renderImport(value) {
  if (!value?.ok) return textBlock(`导入失败：${value?.error ?? '未知错误'}`)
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
  lines.push('下一步：用 storyboard_shots 检测切镜，或用 storyboard_frames 抽帧查看画面。')
  return textBlock(lines.join('\n'))
}

function renderProbe(value) {
  if (!value?.ok) return textBlock(`探测失败：${value?.error ?? '未知错误'}`)
  const lines = [
    `【视频元数据】${value.path}`,
    `时长：${value.durationLabel}（${value.duration}s） · 分辨率：${value.width}×${value.height} · 帧率：${value.fps} fps · 编码：${value.codec || '未知'}`,
    `音轨：${value.hasAudio === false ? '无' : '有'} ｜ 建议：间隔 ${value.suggestedInterval}s 抽帧，约 ${value.suggestedFrames} 张`,
  ]
  if (!value.ffmpegAvailable) lines.push('注意：ffmpeg 不可用，无法调用画面分析工具。')
  return textBlock(lines.join('\n'))
}

function renderFrames(value) {
  if (!value?.ok) return textBlock(`抽帧失败：${value?.error ?? '未知错误'}`)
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
    if (frame.image !== undefined) blocks.push({ type: 'image', attachment: frame.image })
    else blocks.push({ type: 'text', text: frame.error ? `失败：${frame.error}` : `已保存：${frame.path}` })
  }
  return blocks
}

export function apply(ctx) {
  // 0. Zero-threshold FFmpeg setup / diagnostics.
  ctx.tools.register({
    name: 'storyboard_setup',
    description: [
      '检测 ffmpeg / ffprobe 是否可用及其来源（PATH、环境变量、可选静态依赖 ffmpeg-static/ffprobe-static、缓存目录），并在缺失时给出当前系统的一键安装命令。',
      '建议首次使用视频分析前调用；图片组与文字剧情模式无需 FFmpeg。',
    ].join('\n'),
    parameters: {
      type: 'object', additionalProperties: false,
      properties: { ...BINARY_OPTIONS },
      required: [],
    },
    output: {
      schema: LOOSE_OBJECT,
      render: (_args, value) => textBlock(value?.ok
        ? `【FFmpeg 就绪】ffmpeg: ${value.ffmpeg.binary}（${value.ffmpeg.source}）\nffprobe: ${value.ffprobe.binary}（${value.ffprobe.source}）`
        : `【FFmpeg 未就绪】\n${Object.entries(value ?? {}).filter(([k]) => k === 'ffmpeg' || k === 'ffprobe').map(([k, v]) => `${k}: ${v.error ?? '不可用'}`).join('\n')}\n安装方式：\n${(value?.installCommands ?? []).map((c) => `- ${c}`).join('\n')}\n也可把可执行文件放到 ${value?.cacheDir ?? ''}`),
    },
    timeoutMs: 120000,
    isConcurrencySafe: () => true,
    async execute(args) {
      try {
        return await ffmpegSetupStatus(args)
      } catch (error) {
        return { ok: false, error: String(error?.message ?? error) }
      }
    },
  })

  // 0b. Character consistency pack (reference images + stable prompt fragments).
  ctx.tools.register({
    name: 'storyboard_character',
    description: [
      '管理角色一致性设定：校验参考图是否存在、生成可复用的角色锚定提示词与角色设定表（markdown/json/html），并可把角色包绑定到分镜 checkpoint 或 storyboard 对象。',
      '绑定后，导出的 Markdown/HTML 与 storyboard_deliverable(action="complete") 生成的完整提示词会自动包含角色锚定段。',
    ].join('\n'),
    parameters: {
      type: 'object', additionalProperties: false,
      properties: {
        action: { type: 'string', enum: ['check', 'sheet', 'attach'], description: 'check：校验参考图与描述覆盖；sheet：生成角色设定表；attach：绑定到 checkpoint 或 storyboard' },
        characters: { type: 'array', items: LOOSE_OBJECT, description: '角色数组：[{name, description, appearance, hair, face, outfit, accessories, marks, voice, personality, negativePrompt, seed, anchorPaths: [图片路径]}]' },
        title: { type: 'string', description: '角色包标题' },
        globalStyle: { type: 'string', description: '全局画风/一致性风格说明' },
        language: { type: 'string', enum: ['zh', 'en'], description: '角色提示词语言，默认 zh' },
        format: { type: 'string', enum: ['markdown', 'json', 'html'], description: 'sheet 输出的格式，默认 markdown' },
        checkpointId: { type: 'string', description: 'attach 时：要绑定的 checkpoint id' },
        storyboard: LOOSE_OBJECT,
        outputPath: { type: 'string', description: '可选：把 sheet 写入指定路径' },
      },
      required: ['action'],
    },
    output: {
      schema: LOOSE_OBJECT,
      render: (_args, value) => textBlock(value?.ok === false || value?.ok === true && value?.warnings?.length
        ? `【角色一致性】${value?.warnings?.length ? `需补全 ${value.warnings.length} 项：\n${value.warnings.map((w) => `- ${w}`).join('\n')}` : '全部通过'}`
        : `【角色一致性】${value?.content ? value.content.slice(0, 1200) : JSON.stringify(value, null, 2)}`),
    },
    timeoutMs: 120000,
    isConcurrencySafe: () => true,
    async execute(args) {
      try {
        const action = args?.action ?? 'check'
        const pack = { title: args?.title, globalStyle: args?.globalStyle, language: args?.language, characters: args?.characters ?? [] }
        if (action === 'check') return await checkCharacterPack(pack)
        if (action === 'sheet') {
          const rendered = renderCharacterSheet(pack, { format: args?.format ?? 'markdown' })
          if (args?.outputPath) {
            const { mkdir, writeFile } = await import('node:fs/promises')
            const { dirname } = await import('node:path')
            await mkdir(dirname(args.outputPath), { recursive: true })
            await writeFile(args.outputPath, rendered.content, 'utf8')
            return { ...rendered, path: args.outputPath }
          }
          return rendered
        }
        if (action === 'attach') {
          let doc = args?.storyboard
          if (args?.checkpointId) {
            const loaded = await loadCheckpoint(args.checkpointId)
            if (!loaded.ok) return loaded
            doc = loaded.storyboard
          }
          if (!doc) return { ok: false, error: '请提供 checkpointId 或 storyboard 对象。' }
          const attached = attachCharacterPack(doc, pack)
          if (args?.checkpointId) {
            const saved = await saveCheckpoint(attached, { id: args.checkpointId })
            return { ...saved, storyboard: attached, checks: (await checkCharacterPack(pack)).warnings }
          }
          return { ok: true, storyboard: attached, warnings: (await checkCharacterPack(pack)).warnings }
        }
        return { ok: false, error: `未知 action：${action}` }
      } catch (error) {
        return { ok: false, error: String(error?.message ?? error) }
      }
    },
  })

  // 1. Import / resolve video from attachment, local path, or share link.
  ctx.tools.register({
    name: 'storyboard_import',
    description: [
      '把视频导入本地缓存并读取元数据。支持用户上传的视频附件 ID、本地路径、http(s) 直链，以及抖音、B站（BV/av）、小红书、快手、YouTube 分享链接/口令。',
      '同一视频重复调用会命中本地缓存；返回的 path 可直接传给其他 storyboard_* 工具。',
      '默认拒绝本机回环与保留地址、单文件上限 512MB、超时 5 分钟；从本机服务拉流时可传 allowLocal=true。',
    ].join('\n'),
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        ...ATTACHMENT_INPUT,
        url: URL_INPUT,
        probe: { type: 'boolean', description: '下载后是否用 ffprobe 读取元数据，默认 true' },
        ...DOWNLOAD_OPTIONS,
        ...BINARY_OPTIONS,
      },
      required: [],
    },
    output: { schema: LOOSE_OBJECT, render: (_args, value) => renderImport(value) },
    timeoutMs: 600000,
    isConcurrencySafe: () => false,
    async execute(args, exec) {
      try {
        const { video, imported } = await resolveVideoInput(ctx, args)
        if (imported) {
          if (args?.probe === false) return imported
          const meta = await probeVideo(imported.path, args)
          return {
            ...imported,
            ...(meta.ok
              ? {
                duration: meta.duration, durationLabel: meta.durationLabel, width: meta.width,
                height: meta.height, fps: meta.fps, codec: meta.codec,
                suggestedInterval: meta.suggestedInterval, suggestedFrames: meta.suggestedFrames,
                ffmpegAvailable: meta.ffmpegAvailable,
              }
              : { probeError: meta.error }),
          }
        }
        if (args?.probe === false) return { ok: true, path: video }
        return await probeVideo(video, args)
      } catch (error) {
        return { ok: false, error: String(error?.message ?? error), url: String(args?.url ?? args?.video ?? '') }
      }
    },
  })

  // 2. Probe metadata.
  ctx.tools.register({
    name: 'storyboard_probe',
    description: '用 ffprobe 读取视频（附件 ID / 本地路径 / 分享链接）的时长、分辨率、帧率、编码与音轨，并给出建议抽帧密度。拆解分镜前先调用。',
    parameters: {
      type: 'object', additionalProperties: false,
      properties: { ...ATTACHMENT_INPUT, video: VIDEO_INPUT, url: URL_INPUT, ...DOWNLOAD_OPTIONS, ...BINARY_OPTIONS },
      required: [],
    },
    output: { schema: LOOSE_OBJECT, render: (_args, value) => renderProbe(value) },
    timeoutMs: 120000,
    isConcurrencySafe: () => true,
    async execute(args) {
      try {
        const { video } = await resolveVideoInput(ctx, args)
        return await probeVideo(video, args)
      } catch (error) {
        return { ok: false, error: String(error?.message ?? error), path: String(args?.video ?? args?.url ?? '') }
      }
    },
  })

  // 3. Uniform / timed frame extraction.
  ctx.tools.register({
    name: 'storyboard_frames',
    description: [
      '用 ffmpeg 按时间均匀或精确抽帧，并把每帧与总览拼图作为图片附件直接返回给模型查看。',
      '默认均匀取帧（最多 12 张）；支持 start/end/interval/count/times。看不到的画面不要臆测；抽帧失败时如实说明失败时刻。',
    ].join('\n'),
    parameters: {
      type: 'object', additionalProperties: false,
      properties: {
        ...ATTACHMENT_INPUT, video: VIDEO_INPUT, url: URL_INPUT,
        start: { type: 'number' }, end: { type: 'number' }, interval: { type: 'number' },
        count: { type: 'integer', minimum: 1, maximum: 16 },
        times: { type: 'array', items: { type: 'number' } },
        width: { type: 'integer', minimum: 320, maximum: 1280 },
        sheet: { type: 'boolean' },
        ...DOWNLOAD_OPTIONS, ...BINARY_OPTIONS,
      },
      required: [],
    },
    output: { schema: LOOSE_OBJECT, render: (_args, value) => renderFrames(value) },
    timeoutMs: 600000,
    isConcurrencySafe: () => false,
    async execute(args, exec) {
      const images = ctx.get('attachments') !== undefined && (await canAttachImages(ctx, exec))
      const cap = images ? maxFramesFromLimits(ctx.get('attachments').imageLimits) : 16
      const requested = Array.isArray(args?.times) ? args.times.length : Number(args?.count ?? 0) > 0 ? Number(args.count) : 16
      const effective = {
        ...args,
        count: Math.min(cap, Math.max(1, requested)),
        times: Array.isArray(args?.times) ? args.times.slice(0, cap) : undefined,
        sheet: args?.sheet !== false && images,
      }
      try {
        const { video } = await resolveVideoInput(ctx, effective)
        return await extractFrames({ ...effective, video }, {
          onImage: images ? makeImageSink(ctx, exec) : undefined,
        })
      } catch (error) {
        return { ok: false, error: String(error?.message ?? error) }
      }
    },
  })

  // 4. Detail crop (with automatic region detection).
  ctx.tools.register({
    name: 'storyboard_crop',
    description: [
      '裁切并放大局部画面（人物面部、表情、服装、手部、道具、光源、字幕区域），作为图片附件返回给模型核验。',
      'region 使用归一化 0~1 坐标 {x,y,w,h}；省略 region 时可传 detect="letterbox|subject|subtitle|auto" 自动定位：letterbox 去黑边、subject 找高细节主体、subtitle 取字幕带、auto 三者综合。',
    ].join('\n'),
    parameters: {
      type: 'object', additionalProperties: false,
      properties: {
        ...ATTACHMENT_INPUT, video: VIDEO_INPUT, url: URL_INPUT,
        time: { type: 'number' },
        region: REGION,
        detect: { type: 'string', enum: ['auto', 'letterbox', 'subject', 'subtitle'], description: '未传 region 时的自动定位方式，默认 auto' },
        width: { type: 'integer', minimum: 320, maximum: 1280 },
        ...DOWNLOAD_OPTIONS, ...BINARY_OPTIONS,
      },
      required: [],
    },
    output: { schema: LOOSE_OBJECT, render: (_args, value) => imageOrPathBlocks(value, 'cropPath', `【局部放大】${value?.label ?? ''}`) },
    timeoutMs: 600000,
    isConcurrencySafe: () => false,
    async execute(args, exec) {
      const images = ctx.get('attachments') !== undefined && (await canAttachImages(ctx, exec))
      const onImage = images ? makeImageSink(ctx, exec) : undefined
      try {
        const { video } = await resolveVideoInput(ctx, args)
        const effective = { ...args, video }
        if (!effective.region) {
          const { decodeRgbFrame } = await import('./vision.js')
          const probe = await probeVideo(video, args)
          const frame = probe.ok
            ? await decodeRgbFrame(video, Number(args.time ?? 0), { ffmpegPath: args.ffmpegPath, width: 120 })
            : null
          const active = detectActiveBounds(frame)
          const mode = args.detect ?? 'auto'
          effective.region = mode === 'letterbox' ? active
            : mode === 'subtitle' ? subtitleRegion(active)
              : mode === 'subject' ? detectSubjectRegion(frame)
                : (() => {
                  const s = detectSubjectRegion(frame)
                  return { x: Math.min(s.x, active.x), y: Math.min(s.y, active.y), w: Math.max(s.w, active.w), h: Math.max(s.h, active.h) }
                })()
        }
        return await extractCrop(effective, { onImage })
      } catch (error) {
        return { ok: false, error: String(error?.message ?? error) }
      }
    },
  })

  // 5. Scene-cut detection (real cut points + contact sheet).
  ctx.tools.register({
    name: 'storyboard_shots',
    description: [
      '用 ffmpeg 场景变化检测找出真实镜头切点，返回每个镜头的起止时间、时长、代表帧路径及总览拼图，用于「按原片镜头结构拆镜」。',
      'threshold 越高越只抓明显切镜（默认 0.28）；minShotSec 合并过短镜头；若没有明显切镜则自动退回均匀分镜并标明 method。',
    ].join('\n'),
    parameters: {
      type: 'object', additionalProperties: false,
      properties: {
        ...ATTACHMENT_INPUT, video: VIDEO_INPUT, url: URL_INPUT,
        threshold: { type: 'number', description: '场景切变阈值 0.05~0.9，默认 0.28' },
        minShotSec: { type: 'number', description: '最短镜头时长，默认 1.2s' },
        maxShots: { type: 'integer', minimum: 2, maximum: 80, description: '最多镜头数，默认 30' },
        targetShotSec: { type: 'number', description: '无切镜时的均匀分镜目标时长，默认 4s' },
        maxRepresentatives: { type: 'integer', minimum: 1, maximum: 48 },
        sheet: { type: 'boolean', description: '是否附加镜头代表帧总览拼图，默认 true' },
        ...DOWNLOAD_OPTIONS, ...BINARY_OPTIONS,
      },
      required: [],
    },
    output: { schema: LOOSE_OBJECT, render: (_args, value) => {
      if (!value?.ok) return textBlock(`镜头检测失败：${value?.error ?? '未知错误'}`)
      const blocks = [{
        type: 'text',
        text: `【镜头切分】${value.path}\n方式：${value.method}（阈值 ${value.threshold}）· 共 ${value.count} 镜 · 时长 ${value.duration}s\n切点：${(value.cutTimes ?? []).join(', ') || '无'}\n${(value.shots ?? []).map((s) => `镜 ${s.index}: ${s.start}s–${s.end}s (${s.duration}s)`).join('\n')}`,
      }]
      if (value.sheet !== undefined) blocks.push({ type: 'image', attachment: value.sheet })
      return blocks
    } },
    timeoutMs: 600000,
    isConcurrencySafe: () => false,
    async execute(args, exec) {
      const images = ctx.get('attachments') !== undefined && (await canAttachImages(ctx, exec))
      try {
        return await detectShots(args, { ctx, exec, onImage: images ? makeImageSink(ctx, exec) : undefined })
      } catch (error) {
        return { ok: false, error: String(error?.message ?? error) }
      }
    },
  })

  // 6. Motion evidence strip for a single shot.
  ctx.tools.register({
    name: 'storyboard_motion',
    description: '抽取单个镜头的首/中/尾三帧拼成一条横向运镜证据图，帮助判断推拉摇移跟、主体位移和转场，避免凭空写运镜。',
    parameters: {
      type: 'object', additionalProperties: false,
      properties: {
        ...ATTACHMENT_INPUT, video: VIDEO_INPUT, url: URL_INPUT,
        start: { type: 'number', description: '镜头起始秒' },
        end: { type: 'number', description: '镜头结束秒' },
        index: { type: 'integer', description: '镜号，仅用于标注' },
        label: { type: 'string' },
        width: { type: 'integer', minimum: 240, maximum: 960 },
        ...DOWNLOAD_OPTIONS, ...BINARY_OPTIONS,
      },
      required: ['start', 'end'],
    },
    output: { schema: LOOSE_OBJECT, render: (_args, value) => imageOrPathBlocks(value, 'stripPath', `【运镜证据】${value?.label ?? ''}`) },
    timeoutMs: 300000,
    isConcurrencySafe: () => false,
    async execute(args, exec) {
      const images = ctx.get('attachments') !== undefined && (await canAttachImages(ctx, exec))
      try {
        const { video } = await resolveVideoInput(ctx, args)
        return await extractMotionStrip({ ...args, video }, { onImage: images ? makeImageSink(ctx, exec) : undefined })
      } catch (error) {
        return { ok: false, error: String(error?.message ?? error) }
      }
    },
  })

  // 7. Cross-shot character color/region tracking.
  ctx.tools.register({
    name: 'storyboard_characters',
    description: [
      '跨镜头追踪角色/道具的颜色特征：按 shots（可直接使用 storyboard_shots 的结果）逐镜计算指定区域内与目标颜色的匹配分，输出出现镜头表、连续性缺口与核验裁切图。',
      '这是辅助证据而非绝对结论：请结合返回的裁切图确认是否同一人物，避免把同色物体误判为角色。tracks 示例：[{name:"女主", color:"#c02030", region:{x:0.35,y:0.1,w:0.3,h:0.6}}]。',
    ].join('\n'),
    parameters: {
      type: 'object', additionalProperties: false,
      properties: {
        ...ATTACHMENT_INPUT, video: VIDEO_INPUT, url: URL_INPUT,
        shots: { type: 'array', items: LOOSE_OBJECT, description: '镜头数组（含 index/start/end），省略则内部自动检测镜头' },
        tracks: { type: 'array', items: LOOSE_OBJECT, description: '要追踪的角色/道具列表，每项含 name、color(#RRGGBB)、可选 region/tolerance/threshold' },
        threshold: { type: 'number', description: '默认匹配分阈值 0.12' },
        ...DOWNLOAD_OPTIONS, ...BINARY_OPTIONS,
      },
      required: ['tracks'],
    },
    output: { schema: LOOSE_OBJECT, render: (_args, value) => {
      if (!value?.ok) return textBlock(`角色追踪失败：${value?.error ?? '未知错误'}`)
      const blocks = [{
        type: 'text',
        text: `【角色追踪】共分析 ${value.shotsAnalyzed} 镜\n` + (value.tracks ?? []).map((t) =>
          `${t.name}（${t.color}）：出现镜 ${t.appearances.map((a) => `${a.shot}(${a.score})`).join(', ') || '无'}；首现 ${t.firstShot ?? '-'} / 末现 ${t.lastShot ?? '-'} / 间隔缺镜 ${t.gapShots ?? 0}`).join('\n'),
      }]
      for (const t of value.tracks ?? []) {
        if (t.sheet !== undefined) blocks.push({ type: 'image', attachment: t.sheet })
      }
      return blocks
    } },
    timeoutMs: 600000,
    isConcurrencySafe: () => false,
    async execute(args) {
      const images = ctx.get('attachments') !== undefined && (await canAttachImages(ctx, exec))
      try {
        return await trackCharacters(args, { ctx, onImage: images ? makeImageSink(ctx, exec) : undefined })
      } catch (error) {
        return { ok: false, error: String(error?.message ?? error) }
      }
    },
  })

  // 8. Speech-to-text transcription via DSH's speechToText service.
  ctx.tools.register({
    name: 'storyboard_transcribe',
    description: [
      '提取视频音轨为 16kHz 单声道 WAV，并调用 DSH 当前会话的 speechToText 服务转写台词/旁白；长视频会自动按 100 秒分块转写并拼回带时间码的逐字稿（覆盖至多 3600 秒）。',
      '传入 shots 数组可同时返回按镜头时间对齐的台词建议；若当前会话未启用语音转写服务，会保留 WAV 路径并如实说明，此时改用 storyboard_captions 读取画面字幕。',
    ].join('\n'),
    parameters: {
      type: 'object', additionalProperties: false,
      properties: {
        ...ATTACHMENT_INPUT, video: VIDEO_INPUT, url: URL_INPUT,
        language: { type: 'string', description: '可选语言提示，如 zh / en' },
        providerId: { type: 'string', description: '可选：指定语音转写提供方' },
        maxSeconds: { type: 'integer', minimum: 1, maximum: 3600, description: '最多转写前多少秒，默认转写整段（上限 3600）' },
        chunkSeconds: { type: 'integer', minimum: 10, maximum: 120, description: '分块时长，默认 100 秒（须 <=120）' },
        shots: { type: 'array', items: LOOSE_OBJECT, description: '可选：分镜数组 [{index,start,end}]，返回按时间对齐的台词建议' },
        wavPath: { type: 'string', description: '可选：WAV 输出路径（仅单块时生效）' },
        ...DOWNLOAD_OPTIONS, ...BINARY_OPTIONS,
      },
      required: [],
    },
    output: { schema: LOOSE_OBJECT, render: (_args, value) => textBlock(value?.ok
      ? `【语音转写】${value.providerId ?? '默认服务'}（${value.language ?? '自动'}）${value.chunkCount > 1 ? ` · ${value.chunkCount} 分块 / ${value.coveredSeconds}s` : ''}\n${value.text || '（未识别到语音）'}${value.shotDialogue?.length ? `\n已按 ${value.shotDialogue.length} 个镜头对齐台词` : ''}\nWAV：${value.wavPath}`
      : `转写失败：${value?.error ?? '未知错误'}${value?.wavPath ? `\nWAV 已保存：${value.wavPath}` : ''}`) },
    timeoutMs: 600000,
    isConcurrencySafe: () => false,
    async execute(args, exec) {
      try {
        return await transcribeAudio(args, { ctx, exec })
      } catch (error) {
        return { ok: false, error: String(error?.message ?? error) }
      }
    },
  })

  // 9. Audio pacing / silence analysis.
  ctx.tools.register({
    name: 'storyboard_audio',
    description: '分析音轨平均/最大音量与静音停顿区间，输出节奏提示，帮助决定镜头时长与剪辑节拍；无音轨时如实说明。',
    parameters: {
      type: 'object', additionalProperties: false,
      properties: { ...ATTACHMENT_INPUT, video: VIDEO_INPUT, url: URL_INPUT, ...DOWNLOAD_OPTIONS, ...BINARY_OPTIONS },
      required: [],
    },
    output: { schema: LOOSE_OBJECT, render: (_args, value) => textBlock(!value?.ok
      ? `音频分析失败：${value?.error ?? '未知错误'}`
      : `【音频节奏】${value.hasAudio === false ? '无音轨' : `均音量 ${value.meanVolumeDb ?? '?'} dB / 峰值 ${value.maxVolumeDb ?? '?'} dB，静音段 ${(value.silenceIntervals ?? []).length} 处`}\n${value.pacingHint ?? value.note ?? ''}`) },
    timeoutMs: 600000,
    isConcurrencySafe: () => false,
    async execute(args) {
      try {
        return await analyzeAudio(args, { ctx })
      } catch (error) {
        return { ok: false, error: String(error?.message ?? error) }
      }
    },
  })

  // 10. Subtitle crop sheet for OCR.
  ctx.tools.register({
    name: 'storyboard_captions',
    description: [
      '自动定位字幕带（先检测黑边，再取底部 23% 区域），按 interval 抽取高分辨率锐化字幕裁切图并拼图返回，供模型直接 OCR 读取画面内字幕。',
      '无字幕时返回裁切证据并说明应改用 storyboard_transcribe；region 可手动覆盖字幕位置。',
    ].join('\n'),
    parameters: {
      type: 'object', additionalProperties: false,
      properties: {
        ...ATTACHMENT_INPUT, video: VIDEO_INPUT, url: URL_INPUT,
        region: REGION,
        interval: { type: 'number', description: '抽样间隔秒，默认 2' },
        maxFrames: { type: 'integer', minimum: 1, maximum: 24, description: '最多抽几帧，默认 12' },
        width: { type: 'integer', minimum: 320, maximum: 1920, description: '字幕裁切缩放宽度，默认 960' },
        ...DOWNLOAD_OPTIONS, ...BINARY_OPTIONS,
      },
      required: [],
    },
    output: { schema: LOOSE_OBJECT, render: (_args, value) => {
      if (!value?.ok) return textBlock(`字幕提取失败：${value?.error ?? '未知错误'}`)
      const blocks = [{
        type: 'text',
        text: `【字幕区域证据】${value.path}\n区域：${JSON.stringify(value.region)} · 抽样 ${value.frames.length} 帧（间隔 ${value.interval}s）\n${value.ocrHint}`,
      }]
      if (value.sheet !== undefined) blocks.push({ type: 'image', attachment: value.sheet })
      return blocks
    } },
    timeoutMs: 600000,
    isConcurrencySafe: () => false,
    async execute(args, exec) {
      const images = ctx.get('attachments') !== undefined && (await canAttachImages(ctx, exec))
      try {
        return await scanCaptions(args, { ctx, onImage: images ? makeImageSink(ctx, exec) : undefined, exec })
      } catch (error) {
        return { ok: false, error: String(error?.message ?? error) }
      }
    },
  })

  // 11. Multi-image reference set (image-to-storyboard).
  ctx.tools.register({
    name: 'storyboard_image_set',
    description: [
      '把多张用户上传的图片附件（或本地图片路径）组成带序号的参考图集拼图并返回给模型逐张查看，用于「按图片组生成分镜」或多图角色/场景连续性参考。',
      'images 传 attachmentId 数组或本地路径数组；也可以只传拼图路径。',
    ].join('\n'),
    parameters: {
      type: 'object', additionalProperties: false,
      properties: {
        images: { type: 'array', items: { type: 'string' }, description: '图片附件 ID（sha256:...）或本地图片绝对路径' },
        cols: { type: 'integer', minimum: 1, maximum: 6 },
        cellWidth: { type: 'integer', minimum: 160, maximum: 960 },
      },
      required: [],
    },
    output: { schema: LOOSE_OBJECT, render: (_args, value) => {
      if (!value?.ok) return textBlock(`参考图集失败：${value?.error ?? '未知错误'}`)
      const blocks = [{ type: 'text', text: `【参考图集】共 ${value.count} 张\n${value.items.map((it) => `${it.index}. ${it.path}`).join('\n')}` }]
      if (value.sheet !== undefined) blocks.push({ type: 'image', attachment: value.sheet })
      return blocks
    } },
    timeoutMs: 300000,
    isConcurrencySafe: () => false,
    async execute(args, exec) {
      const images = ctx.get('attachments') !== undefined && (await canAttachImages(ctx, exec))
      const { resolveAttachmentPath, isImagePath } = await import('./media.js')
      const items = []
      for (const [i, raw] of (Array.isArray(args?.images) ? args.images : []).entries()) {
        const path = String(raw).startsWith('sha256:') ? resolveAttachmentPath(ctx, String(raw)) : String(raw)
        if (path && isImagePath(path)) items.push({ index: i + 1, path })
      }
      if (!items.length) return { ok: false, error: '请将图片作为附件上传，或在 images 中提供图片附件 ID / 本地图片路径。' }
      const files = items.map((it) => it.path)
      const sheetInfo = await buildImageSheet(files, {
        cols: args?.cols, cellWidth: args?.cellWidth ?? 360,
        onImage: images ? makeImageSink(ctx, exec) : undefined,
        label: `参考图集（${items.length} 张）`,
      })
      return { ok: true, count: items.length, items, sheetPath: sheetInfo.sheetPath, ...(sheetInfo.sheet === undefined ? {} : { sheet: sheetInfo.sheet }) }
    },
  })

  // 12. Tables, templates, validation, checkpoint, export.
  ctx.tools.register({
    name: 'storyboard_deliverable',
    description: [
      '分镜产出与校验中枢：action="options" 列出画幅预设/质量档位/叙事模板/支持语言；action="validate" 校验分镜 JSON 的时间连续性与必填项；action="checkpoint"/"resume"/"list" 保存或恢复检查点；action="complete" 生成并落盘根据原视频完整还原的《项目》完整提示词.md；action="export" 输出 Markdown 表格、CSV（带 BOM）、JSON、SRT 字幕、Fountain 剧本或 HTML 分镜板并写入文件。',
      'HTML 分镜板会把证据帧内嵌为 data URL，可离线打开或发给他人；storyboard 为完整分镜对象（含 shots 数组）。长任务建议先 checkpoint，再分批推进后 resume。',
    ].join('\n'),
    parameters: {
      type: 'object', additionalProperties: false,
      properties: {
        action: { type: 'string', enum: ['options', 'validate', 'checkpoint', 'resume', 'list', 'complete', 'export'], description: '默认 export；complete 交付完整提示词 Markdown' },
        storyboard: LOOSE_OBJECT,
        format: { type: 'string', enum: ['markdown', 'md', 'csv', 'json', 'srt', 'fountain', 'html'], description: '导出格式，默认 markdown' },
        outputPath: { type: 'string', description: '可选：指定导出文件绝对路径（complete 时默认 DSH_HOME/storyboard-agent/exports/<项目>_完整提示词.md）' },
        outputDir: { type: 'string', description: '可选：complete 时的输出目录' },
        id: { type: 'string', description: 'checkpoint / resume 使用的检查点 ID' },
        attach: { type: 'boolean', description: '可选：若宿主支持文件附件服务，同时附加生成的文件，默认 false' },
      },
      required: [],
    },
    output: { schema: LOOSE_OBJECT, render: (_args, value) => textBlock(JSON.stringify(value, null, 2)) },
    timeoutMs: 120000,
    isConcurrencySafe: () => false,
    async execute(args) {
      const action = args?.action ?? 'export'
      try {
        if (action === 'options') {
          return {
            ok: true,
            presets: PARAMETER_PRESETS,
            tiers: QUALITY_TIERS,
            templates: NARRATIVE_TEMPLATES,
            languages: Object.fromEntries(Object.entries(LANGUAGE_PACKS).map(([k, v]) => [k, v.label])),
            formats: ['markdown', 'csv', 'json', 'srt', 'fountain', 'html'],
          }
        }
        if (action === 'validate') return validateStoryboard(args?.storyboard)
        if (action === 'checkpoint') return await saveCheckpoint(args?.storyboard, { id: args?.id })
        if (action === 'resume') return await loadCheckpoint(args?.id)
        if (action === 'list') return { ok: true, checkpoints: await listCheckpoints() }
        if (!args?.storyboard) return { ok: false, error: '请提供 storyboard 对象（含 shots 数组）。' }
        const attachments = args.attach ? ctx.get?.('attachments') : undefined
        const attachFile = async (path, mimeType) => {
          if (!attachments?.saveFile) return undefined
          try {
            return await attachments.saveFile({ data: await readFile(path), name: basename(path), mediaType: mimeType })
          } catch {
            return undefined
          }
        }
        if (action === 'complete') {
          const delivered = await deliverCompletePrompt(args.storyboard, { outputDir: args.outputDir, outputPath: args.outputPath })
          if (!delivered.ok) return delivered
          return { ...delivered, attachment: await attachFile(delivered.path, delivered.mimeType) }
        }
        const result = await exportStoryboard(args.storyboard, { format: args.format ?? 'markdown', outputPath: args.outputPath })
        if (!result.ok) return result
        return {
          ok: true,
          format: result.format,
          path: result.path,
          filename: result.filename,
          mimeType: result.mimeType,
          bytes: Buffer.byteLength(result.content, 'utf8'),
          content: args.format === 'json' ? undefined : result.content,
          attachment: await attachFile(result.path, result.mimeType),
          warnings: result.validation.warnings,
        }
      } catch (error) {
        return { ok: false, error: String(error?.message ?? error) }
      }
    },
  })
}
