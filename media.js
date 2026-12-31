/**
 * Shared media/input helpers for the storyboard tool family.
 * Everything here uses Node built-ins plus the ffmpeg/ffprobe binaries already
 * required by the plugin — no extra npm dependencies.
 */
import { existsSync } from 'node:fs'
import { readdir, stat } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { basename, extname, join, resolve } from 'node:path'
import { run } from './exec.js'
import { importVideoUrl, looksLikeVideoUrl } from './fetch.js'
import { formatDuration, resolveBinary } from './probe.js'

export { formatDuration, resolveBinary, run }

export function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value))
}

export function round2(value) {
  return Math.round(Number(value) * 100) / 100
}

export function dshHome() {
  return String(process.env.DSH_HOME || '').trim() || join(homedir(), '.dsh')
}

export function isSha256AttachmentId(value) {
  const match = /^sha256:([a-f0-9]{64})$/i.exec(String(value ?? '').trim())
  return match ? match[1].toLowerCase() : null
}

/**
 * Resolve a DSH attachment reference (`sha256:<hex>`) to a host-readable path.
 * Works for both image attachments (normalized objects) and verbatim file
 * attachments (uploaded videos, SRT/VTT, image sets), including when only the
 * digest is known rather than a full FileAttachmentRef.
 */
export async function resolveAttachmentPath(ctx, attachmentId) {
  const hex = isSha256AttachmentId(attachmentId)
  if (!hex) return null
  const attachments = ctx?.get?.('attachments')
  if (attachments !== undefined) {
    const candidates = [
      () => attachments.fileHostPath?.({ attachmentId, name: 'file', bytes: 0 }),
      () => attachments.imageHostPath?.({ attachmentId, mediaType: 'image/jpeg', bytes: 0, width: 0, height: 0 }),
    ]
    for (const candidate of candidates) {
      try {
        const p = candidate()
        if (typeof p === 'string' && existsSync(p)) return p
      } catch { /* Fall through to direct content-addressed lookup. */ }
    }
  }
  const root = join(dshHome(), 'attachments', 'v1')
  const direct = [
    join(root, 'objects', hex.slice(0, 2), hex),
    join(root, 'file-objects', hex.slice(0, 2), hex),
  ]
  for (const p of direct) if (existsSync(p)) return p
  const aliasDir = join(root, 'files', hex.slice(0, 2), hex)
  try {
    const entries = await readdir(aliasDir)
    for (const name of entries) {
      const p = join(aliasDir, name)
      if (existsSync(p) && (await stat(p)).isFile()) return p
    }
  } catch { /* Not a file attachment. */ }
  return null
}

/** Resolve a video from an attachmentId, local path, or URL/share link. */
export async function resolveVideoInput(ctx, args = {}) {
  if (args.attachmentId) {
    const path = await resolveAttachmentPath(ctx, args.attachmentId)
    if (!path) {
      throw new Error(`找不到附件 ${args.attachmentId}；请确认已在对话中上传该文件，或改用本地绝对路径。`)
    }
    return { video: path, attachmentId: args.attachmentId }
  }
  const raw = String(args.url ?? args.video ?? '').trim()
  if (looksLikeVideoUrl(raw)) {
    const imported = await importVideoUrl(raw, args)
    return { video: imported.path, imported }
  }
  if (args.url !== undefined && raw === '') throw new Error('请提供视频链接、附件 ID 或本地路径。')
  if (raw === '') throw new Error('请提供视频本地路径、附件 ID 或视频链接。')
  const path = resolve(raw)
  if (!existsSync(path)) throw new Error(`找不到视频文件：${path}`)
  return { video: path }
}

/** Resolve a model's image-attachment capability once per tool call. */
export async function canAttachImages(ctx, exec) {
  const llm = ctx?.get?.('llm')
  const header = exec?.agent?.session?.requestHeader?.()
  const provider = header?.config?.provider ?? exec?.agent?.options?.provider
  const model = header?.config?.model ?? exec?.agent?.options?.model
  if (llm === undefined || provider === undefined || model === undefined) return true
  try {
    const info = await llm.resolveModelInfo(provider, model, exec.signal)
    return info.inputModalities === undefined || info.inputModalities.includes('image')
  } catch {
    return true
  }
}

export async function saveImageAttachment(attachments, ctx, exec, data, name) {
  if (attachments === undefined || !(await canAttachImages(ctx, exec))) return undefined
  const ref = await attachments.saveImage({ data, mediaType: 'image/jpeg', name })
  return {
    attachmentId: ref.attachmentId,
    mediaType: ref.mediaType,
    bytes: ref.bytes,
    width: ref.width,
    height: ref.height,
    ...(ref.name ?? name ? { name: ref.name ?? name } : {}),
  }
}

export function safeFilename(value, fallback = 'storyboard') {
  const clean = String(value ?? '')
    .replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_')
    .replace(/\s+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 80)
  return clean || fallback
}

export function imageExtFromRef(ref) {
  const type = String(ref?.mediaType ?? '')
  if (type.includes('png')) return '.png'
  if (type.includes('webp')) return '.webp'
  if (type.includes('gif')) return '.gif'
  return '.jpg'
}

export function tempDir(prefix = 'dsh-storyboard-') {
  return join(tmpdir(), prefix)
}

export function describePath(path) {
  return basename(String(path ?? ''))
}

export function extensionOf(path) {
  return extname(String(path ?? '')).toLowerCase()
}

export function isImagePath(path) {
  return ['.jpg', '.jpeg', '.png', '.webp', '.gif', '.bmp'].includes(extensionOf(path))
}
