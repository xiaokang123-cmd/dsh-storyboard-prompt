/**
 * Resolve short-video platform share links into a downloadable video URL plus
 * public metadata (title, author, duration, stats, cover).
 *
 * Currently supports Douyin share text / v.douyin.com / iesdouyin.com /
 * douyin.com/video/<id> links, using the public mobile share page's
 * `window._ROUTER_DATA` payload. No login cookies are required for this path.
 */
import { createHash } from 'node:crypto'

const MOBILE_UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1'
const MAX_REDIRECTS = 5
const MAX_PAGE_BYTES = 4 * 1024 * 1024
const PAGE_TIMEOUT_MS = 20000

const DOUYIN_HOSTS = new Set(['v.douyin.com', 'iesdouyin.com', 'www.iesdouyin.com', 'douyin.com', 'www.douyin.com', 'm.douyin.com'])

function isBlockedHost(hostname) {
  const host = String(hostname ?? '').toLowerCase().replace(/^\[|\]$/g, '')
  if (host === 'localhost' || host === '0.0.0.0' || host === '::' || host === '::1') return true
  if (/^127\./.test(host) || /^169\.254\./.test(host)) return true
  if (/^192\.0\.2\./.test(host) || /^198\.51\.100\./.test(host) || /^203\.0\.113\./.test(host)) return true
  if (/^fe80:/i.test(host) || /^fc/i.test(host) || /^fd/i.test(host)) return true
  if (/^::ffff:/i.test(host)) return isBlockedHost(host.slice(7))
  return false
}

function assertAllowedUrl(url, allowLocal) {
  if (!allowLocal && isBlockedHost(url.hostname)) {
    throw new Error('出于安全考虑，不允许解析本机或保留地址。')
  }
}

function parseUrl(raw) {
  try {
    return new URL(String(raw ?? '').trim())
  } catch {
    throw new Error('请提供有效的视频链接或分享口令中的网址。')
  }
}

/** Pull the first http(s) URL out of a share message such as "9.23 复制打开抖音… https://v.douyin.com/xxx/ 08/12 wse:/". */
export function extractShareUrl(value) {
  if (typeof value !== 'string') return null
  const match = value.match(/https?:\/\/[^\s\u4e00-\u9fff\u3000-\u303f\uff00-\uffef"'<>]+/i)
  if (!match) return null
  return match[0].replace(/[.,;:!?，。；：！？、）)\]】]+$/g, '')
}

export function looksLikeShareLink(value) {
  const urlText = extractShareUrl(value) ?? value
  if (typeof urlText !== 'string' || !/^https?:\/\//i.test(urlText.trim())) return false
  try {
    const host = new URL(urlText.trim()).hostname.toLowerCase()
    return DOUYIN_HOSTS.has(host)
  } catch {
    return false
  }
}

function safeText(value) {
  return typeof value === 'string' ? value.trim() : ''
}

function firstUrl(list) {
  if (!Array.isArray(list)) return ''
  for (const item of list) {
    if (typeof item === 'string' && /^https?:\/\//i.test(item)) return item
  }
  return ''
}

async function fetchPage(url, { allowLocal, timeoutMs }) {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  let current = url
  try {
    for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
      assertAllowedUrl(current, allowLocal)
      const response = await fetch(current, {
        redirect: 'manual',
        signal: controller.signal,
        headers: {
          'User-Agent': MOBILE_UA,
          Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
          'Accept-Language': 'zh-CN,zh;q=0.9',
        },
      })
      if (response.status >= 300 && response.status < 400) {
        const location = response.headers.get('location')
        if (!location) throw new Error(`页面跳转 ${response.status} 缺少 Location。`)
        current = new URL(location, current)
        if (hop === MAX_REDIRECTS) throw new Error('分享链接跳转次数过多。')
        continue
      }
      if (!response.ok || !response.body) {
        throw new Error(`打开分享页失败：HTTP ${response.status} ${response.statusText || ''}`.trim())
      }
      const reader = response.body.getReader()
      const chunks = []
      let total = 0
      while (true) {
        const { done, value } = await reader.read()
        if (done) break
        total += value.length
        if (total > MAX_PAGE_BYTES) {
          await reader.cancel()
          throw new Error('分享页内容过大，无法解析。')
        }
        chunks.push(value)
      }
      return { text: Buffer.concat(chunks).toString('utf-8'), finalUrl: current }
    }
    throw new Error('分享链接跳转次数过多。')
  } catch (error) {
    if (controller.signal.aborted && !/超时|取消/.test(String(error?.message ?? error))) {
      throw new Error('解析分享页超时，请稍后重试。')
    }
    throw error
  } finally {
    clearTimeout(timer)
  }
}

function parseRouterData(html) {
  const match = html.match(/window\._ROUTER_DATA\s*=\s*(\{[\s\S]*?\});?\s*<\/script>/)
  if (!match) return null
  try {
    return JSON.parse(match[1])
  } catch {
    return null
  }
}

function collectDouyinCandidates(video) {
  const candidates = []
  const seen = new Set()
  const add = (url, watermarkFree = false) => {
    if (!url || seen.has(url)) return
    seen.add(url)
    candidates.push({ url, watermarkFree })
  }
  const playAddr = firstUrl(video?.play_addr?.url_list)
  if (playAddr) {
    // The mobile share page returns /playwm/ (watermarked). Switching to /play/
    // yields the clean version on the same signed video_id endpoint; if that
    // ever fails, the original URL remains as fallback.
    const clean = playAddr.includes('/playwm/') ? playAddr.replace('/playwm/', '/play/') : ''
    if (clean) add(clean, true)
    add(playAddr, false)
    for (const extra of video?.play_addr?.url_list ?? []) add(extra, false)
  }
  for (const variant of video?.bit_rate ?? []) {
    add(firstUrl(variant?.play_addr?.url_list))
    add(firstUrl(variant?.download_addr?.url_list))
  }
  add(firstUrl(video?.download_addr?.url_list))
  return candidates
}

async function resolveDouyin(url, options) {
  const page = await fetchPage(url, options)
  const router = parseRouterData(page.text)
  const loader = router?.loaderData?.['video_(id)/page']
  const item = loader?.videoInfoRes?.item_list?.[0]
  if (!item) {
    throw new Error('这个分享页里没有可读取的视频数据（可能是图文、已删除或需要登录/风控验证）。请改用抖音 App 保存视频后传本地路径。')
  }
  const video = item.video ?? {}
  const candidates = collectDouyinCandidates(video)
  if (!candidates.length) {
    throw new Error('分享页里没有找到视频播放地址，请在抖音 App 中保存视频后使用本地文件路径。')
  }
  const stats = item.statistics ?? {}
  const detail = {
    platform: 'douyin',
    shareUrl: url.toString(),
    pageUrl: page.finalUrl.toString(),
    videoId: String(item.aweme_id ?? loader?.itemId ?? ''),
    title: safeText(item.desc),
    author: safeText(item.author?.nickname),
    duration: Number(video.duration) > 0 ? Number(video.duration) / 1000 : undefined,
    stats: {
      likes: stats.digg_count ?? undefined,
      comments: stats.comment_count ?? undefined,
      shares: stats.share_count ?? undefined,
      collects: stats.collect_count ?? undefined,
    },
    coverUrl: firstUrl(video.cover?.url_list) || undefined,
    watermarkFree: candidates[0]?.watermarkFree === true,
  }
  return {
    ...detail,
    candidates,
    directUrl: candidates[0].url,
    requestHeaders: {
      'User-Agent': MOBILE_UA,
      Referer: 'https://www.iesdouyin.com/',
    },
  }
}

/**
 * @param {string} rawText  Full share text or bare URL.
 * @returns {Promise<object>} Resolved metadata + ordered direct URL candidates.
 */
export async function resolveShareLink(rawText, options = {}) {
  const urlText = extractShareUrl(rawText) ?? String(rawText ?? '').trim()
  const url = parseUrl(urlText)
  const allowLocal = options.allowLocal === true
  const timeoutMs = Math.max(5000, Math.min(Number(options.timeoutMs) || PAGE_TIMEOUT_MS, 90000))
  assertAllowedUrl(url, allowLocal)
  const host = url.hostname.toLowerCase()
  if (DOUYIN_HOSTS.has(host)) return resolveDouyin(url, { allowLocal, timeoutMs })
  throw new Error(`暂不支持解析 ${host} 的分享链接；目前支持抖音分享链接，其他平台请提供视频直链或本地文件。`)
}

export function shareCacheKey(resolved) {
  const base = resolved?.videoId || resolved?.shareUrl || ''
  return createHash('sha1').update(base).digest('hex').slice(0, 10)
}
