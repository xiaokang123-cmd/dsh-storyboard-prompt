/**
 * Import a video from an http(s) URL or a short-video platform share link into
 * a local cache file so that the storyboard probe/frame tools can work on it
 * like any local video.
 *
 * Direct video file links are downloaded as-is; Douyin share links are first
 * resolved via their public mobile share page into a direct video URL.
 * Non-video HTML pages are rejected with an actionable message.
 */
import { createHash } from 'node:crypto'
import { createWriteStream } from 'node:fs'
import { mkdir, rename, rm, stat, unlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, extname, join } from 'node:path'
import { once } from 'node:events'
import { extractShareUrl, looksLikeShareLink, resolveShareLink, shareCacheKey } from './resolve.js'

const DEFAULT_MAX_BYTES = 512 * 1024 * 1024
const DEFAULT_TIMEOUT_MS = 300000
const MAX_REDIRECTS = 5

const EXTS = new Set(['.mp4', '.m4v', '.mov', '.webm', '.mkv', '.avi', '.mpeg', '.mpg', '.3gp', '.ts', '.flv', '.wmv'])
const MIME_EXT = {
  'video/mp4': '.mp4',
  'application/mp4': '.mp4',
  'video/quicktime': '.mov',
  'video/webm': '.webm',
  'video/x-matroska': '.mkv',
  'video/x-msvideo': '.avi',
  'video/mpeg': '.mpeg',
  'video/3gpp': '.3gp',
  'video/mp2t': '.ts',
  'video/x-flv': '.flv',
  'video/x-ms-wmv': '.wmv',
}
const TEXTUAL_TYPES = /^(text\/|application\/(json|xml|xhtml|javascript)|.*\+xml)/i
const ALLOWED_HEADERS = new Set(['user-agent', 'referer', 'origin', 'accept', 'accept-language', 'cookie'])

function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes < 0) return '未知'
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`
}

function parseUrl(raw) {
  let url
  try {
    url = new URL(String(raw ?? '').trim())
  } catch {
    throw new Error('请提供有效的视频直链或分享链接，例如 https://example.com/clip.mp4')
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error('只支持 http:// 或 https:// 视频链接；本地文件请直接传绝对路径。')
  }
  return url
}

function isBlockedHost(hostname) {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, '')
  if (host === 'localhost' || host === '0.0.0.0' || host === '::' || host === '::1') return true
  if (/^127\./.test(host) || /^169\.254\./.test(host)) return true
  if (/^192\.0\.2\./.test(host) || /^198\.51\.100\./.test(host) || /^203\.0\.113\./.test(host)) return true
  if (/^fe80:/i.test(host) || /^fc/i.test(host) || /^fd/i.test(host)) return true
  if (/^::ffff:/i.test(host)) {
    const mapped = host.slice(7)
    return isBlockedHost(mapped)
  }
  return false
}

function assertAllowedUrl(url, allowLocal) {
  if (!allowLocal && isBlockedHost(url.hostname)) {
    throw new Error('出于安全考虑，不允许下载本机或保留地址；如需从本地服务器/NAS 拉取，请设置 allowLocal=true。')
  }
}

function safeHeaders(input) {
  const out = {}
  if (!input || typeof input !== 'object') return out
  for (const [key, value] of Object.entries(input)) {
    if (!ALLOWED_HEADERS.has(key.toLowerCase())) continue
    const text = String(value ?? '').trim()
    if (text) out[key] = text.slice(0, 2000)
  }
  return out
}

function cleanSlug(value) {
  return String(value ?? '')
    .replace(/\.[^.]+$/, '')
    .replace(/[^\w.\-一-龥]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 48) || 'video'
}

function pickExtension(url, contentType) {
  const ext = extname(url.pathname).toLowerCase()
  if (EXTS.has(ext)) return ext
  const mime = String(contentType ?? '').split(';')[0].trim().toLowerCase()
  if (MIME_EXT[mime]) return MIME_EXT[mime]
  if (mime.startsWith('video/')) {
    const sub = mime.slice(6).replace(/[^a-z0-9]/g, '')
    return sub ? `.${sub}` : '.mp4'
  }
  return ''
}

function looksLikeVideo(bytes) {
  if (!bytes || bytes.length < 12) return false
  const ascii = (start, end) => Buffer.from(bytes.subarray(start, end)).toString('latin1')
  if (ascii(4, 8) === 'ftyp') return true
  if (bytes[0] === 0x1a && bytes[1] === 0x45 && bytes[2] === 0xdf && bytes[3] === 0xa3) return true // Matroska/WebM
  if (ascii(0, 4) === 'RIFF' && ascii(8, 12) === 'AVI ') return true
  if (ascii(0, 3) === 'FLV') return true
  if (bytes[0] === 0x47 && bytes[188] === 0x47) return true // MPEG-TS
  if (bytes[0] === 0x00 && bytes[1] === 0x00 && bytes[2] === 0x01 && (bytes[3] === 0xba || bytes[3] === 0xb3)) return true // MPEG-PS / ES
  if (bytes[0] === 0x30 && bytes[1] === 0x26 && bytes[2] === 0xb2 && bytes[3] === 0x75) return true // ASF/WMV
  return false
}

function validateContentType(contentType, ext) {
  const mime = String(contentType ?? '').split(';')[0].trim().toLowerCase()
  if (TEXTUAL_TYPES.test(mime) || /x-mpegurl|mpd|m3u8/i.test(mime)) {
    throw new Error(
      `这个链接返回的是 ${mime || '网页'}，不是视频文件直链。请提供 .mp4/.mov/.webm 等可直接下载的视频地址，或先把视频上传到网盘后复制「直链」。`,
    )
  }
  if (mime && !mime.startsWith('video/') && mime !== 'application/octet-stream' && mime !== 'application/mp4' && !EXTS.has(ext)) {
    throw new Error(`链接返回的是 ${mime}，无法确认是视频文件。`)
  }
}

async function fetchWithRedirects(url, { signal, allowLocal, headers }) {
  let current = url
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    assertAllowedUrl(current, allowLocal)
    const response = await fetch(current, { redirect: 'manual', signal, headers })
    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get('location')
      if (!location) throw new Error(`服务器返回 ${response.status}，但没有 Location 跳转地址。`)
      current = new URL(location, current)
      if (hop === MAX_REDIRECTS) throw new Error('视频链接跳转次数过多。')
      continue
    }
    if (!response.ok || !response.body) {
      throw new Error(`下载失败：HTTP ${response.status} ${response.statusText || ''}`.trim())
    }
    return { response, finalUrl: current }
  }
  throw new Error('下载失败：重定向过多。')
}

async function writeStreamToFile(stream, partPath, maxBytes, signal, firstChunkCheck) {
  const output = createWriteStream(partPath)
  let received = 0
  let checked = false
  try {
    for await (const chunk of stream) {
      if (signal.aborted) throw new Error('下载超时或已取消。')
      received += chunk.length
      if (received > maxBytes) {
        throw new Error(`视频超过大小上限 ${formatBytes(maxBytes)}，已中止下载。`)
      }
      if (!checked) {
        checked = true
        firstChunkCheck(chunk)
      }
      if (!output.write(chunk)) await once(output, 'drain')
    }
    output.end()
    await once(output, 'finish')
    return received
  } catch (error) {
    output.destroy()
    await rm(partPath, { force: true }).catch(() => {})
    throw error
  }
}

async function downloadDirect(url, options = {}) {
  const allowLocal = options.allowLocal === true
  const maxBytes = Math.max(1024, Math.min(Number(options.maxBytes) || DEFAULT_MAX_BYTES, 2 * 1024 * 1024 * 1024))
  const timeoutMs = Math.max(5000, Math.min(Number(options.timeoutMs) || DEFAULT_TIMEOUT_MS, 900000))
  const headers = safeHeaders(options.headers)
  const cacheDir = join(tmpdir(), 'dsh-storyboard-videos')
  const hash = options.cacheKey || createHash('sha1').update(url.toString()).digest('hex').slice(0, 10)
  const slug = cleanSlug(options.slug || decodeURIComponent(url.pathname || url.hostname))
  const urlExt = extname(url.pathname).toLowerCase()
  const target = join(cacheDir, `${slug}-${hash}${EXTS.has(urlExt) ? urlExt : '.mp4'}`)
  const partPath = `${target}.part`

  if (options.refresh !== true) {
    try {
      const info = await stat(target)
      if (info.size > 0) {
        return {
          ok: true,
          url: url.toString(),
          finalUrl: url.toString(),
          path: target,
          filename: basename(target),
          bytes: info.size,
          sizeLabel: formatBytes(info.size),
          contentType: '',
          cached: true,
        }
      }
    } catch {
      // Not cached yet.
    }
  }

  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    const { response, finalUrl } = await fetchWithRedirects(url, { signal: controller.signal, allowLocal, headers })
    const contentType = response.headers.get('content-type') ?? ''
    const initialExt = pickExtension(finalUrl, contentType)
    validateContentType(contentType, initialExt)
    const declared = Number(response.headers.get('content-length'))
    if (Number.isFinite(declared) && declared > maxBytes) {
      throw new Error(`视频大小 ${formatBytes(declared)} 超过上限 ${formatBytes(maxBytes)}。`)
    }

    await mkdir(cacheDir, { recursive: true })
    await unlink(partPath).catch(() => {})
    let bytes = 0
    const firstChunk = []
    bytes = await writeStreamToFile(response.body, partPath, maxBytes, controller.signal, (chunk) => {
      for (const byte of chunk) {
        firstChunk.push(byte)
        if (firstChunk.length >= 32) break
      }
      if (!looksLikeVideo(Buffer.from(firstChunk)) && !EXTS.has(initialExt)) {
        throw new Error('下载内容不是可识别的视频文件（可能仍是网页或需要登录的地址）。')
      }
    })
    if (bytes === 0) throw new Error('下载到的文件为空。')

    // Re-derive the target extension from the final URL / content type if the
    // original link had none (e.g. a signed CDN endpoint).
    const ext = initialExt || pickExtension(finalUrl, contentType) || '.mp4'
    const finalPath = ext === extname(target).toLowerCase()
      ? target
      : join(cacheDir, `${slug}-${hash}${ext}`)
    await rm(finalPath, { force: true }).catch(() => {})
    await rename(partPath, finalPath)
    return {
      ok: true,
      url: url.toString(),
      finalUrl: finalUrl.toString(),
      path: finalPath,
      filename: basename(finalPath),
      bytes,
      sizeLabel: formatBytes(bytes),
      contentType,
      cached: false,
    }
  } catch (error) {
    if (controller.signal.aborted && !/超时|取消/.test(String(error?.message ?? error))) {
      throw new Error(`下载超时（${Math.round(timeoutMs / 1000)} 秒），请检查链接是否有效或调大 timeoutMs。`)
    }
    throw error
  } finally {
    clearTimeout(timer)
    await rm(partPath, { force: true }).catch(() => {})
  }
}

export async function importVideoUrl(rawUrl, options = {}) {
  const input = typeof rawUrl === 'string' ? rawUrl.trim() : ''
  const shareUrl = extractShareUrl(input)
  const url = parseUrl(shareUrl ?? input)
  const baseHeaders = safeHeaders(options.headers)

  if (shareUrl && looksLikeShareLink(shareUrl)) {
    const resolved = await resolveShareLink(shareUrl, { ...options, tryGenericHtml: options.tryGenericHtml === true })
    const source = {
      platform: resolved.platform,
      shareUrl: resolved.shareUrl,
      pageUrl: resolved.pageUrl,
      videoId: resolved.videoId,
      title: resolved.title,
      author: resolved.author,
      duration: resolved.duration,
      stats: resolved.stats,
      coverUrl: resolved.coverUrl,
      watermarkFree: resolved.watermarkFree,
    }
    const downloadOptions = {
      ...options,
      cacheKey: shareCacheKey(resolved),
      slug: resolved.title || resolved.videoId || 'video',
      headers: { ...resolved.requestHeaders, ...baseHeaders },
    }
    const errors = []
    for (const candidate of resolved.candidates) {
      try {
        const result = await downloadDirect(new URL(candidate.url), {
          ...downloadOptions,
          // Only the first candidate is appended as .mp4; fallbacks reuse the
          // same cache key so a failed watermark-free attempt doesn't leave a
          // stale partial target.
        })
        return { ...result, ...source, url: resolved.shareUrl }
      } catch (error) {
        errors.push(`${candidate.watermarkFree ? '无水印地址' : '备用地址'}：${String(error?.message ?? error)}`)
      }
    }
    throw new Error(`已解析到视频《${resolved.title || resolved.videoId}》，但下载失败。${errors.join('；')}`)
  }

  const result = await downloadDirect(url, { ...options, headers: baseHeaders })
  return { ...result, platform: 'direct' }
}

export function looksLikeVideoUrl(value) {
  if (typeof value !== 'string') return false
  const shareUrl = extractShareUrl(value)
  return /^https?:\/\//i.test((shareUrl ?? value).trim())
}
