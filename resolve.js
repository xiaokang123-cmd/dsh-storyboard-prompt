/**
 * Resolve short-video platform share links into a downloadable video URL plus
 * public metadata (title, author, duration, stats, cover).
 *
 * Supported: Douyin, Bilibili, Xiaohongshu, Kuaishou, YouTube (when yt-dlp is
 * installed), and generic pages exposing og:video / an .mp4 URL. No login
 * cookies are required for the public paths; when a platform demands login or
 * anti-bot verification, the error says how to save the video locally instead.
 */
import { createHash } from 'node:crypto'
import { run } from './exec.js'

const MOBILE_UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1'
const DESKTOP_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36'
const MAX_REDIRECTS = 5
const MAX_PAGE_BYTES = 4 * 1024 * 1024
const PAGE_TIMEOUT_MS = 20000

const DOUYIN_HOSTS = new Set(['v.douyin.com', 'iesdouyin.com', 'www.iesdouyin.com', 'douyin.com', 'www.douyin.com', 'm.douyin.com'])
const BILIBILI_HOSTS = new Set(['b23.tv', 'bilibili.com', 'www.bilibili.com', 'm.bilibili.com'])
const XHS_HOSTS = new Set(['xhslink.com', 'www.xhslink.com', 'xiaohongshu.com', 'www.xiaohongshu.com'])
const KUAISHOU_HOSTS = new Set(['v.kuaishou.com', 'kuaishou.com', 'www.kuaishou.com', 'm.kuaishou.com'])
const YOUTUBE_HOSTS = new Set(['youtu.be', 'youtube.com', 'www.youtube.com', 'm.youtube.com'])
const ALL_SHARE_HOSTS = new Set([
  ...DOUYIN_HOSTS, ...BILIBILI_HOSTS, ...XHS_HOSTS, ...KUAISHOU_HOSTS, ...YOUTUBE_HOSTS,
])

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
    return ALL_SHARE_HOSTS.has(host)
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

function cleanJsonUrl(value) {
  return typeof value === 'string' && /^https?:\/\//i.test(value)
    ? value.replace(/\\\//g, '/').replace(/&amp;/g, '&')
    : ''
}

function decodeHtmlEntities(value) {
  return String(value ?? '')
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
}

function metaContent(html, property) {
  const patterns = [
    new RegExp(`<meta[^>]+(?:property|name)=["']${property}["'][^>]+content=["']([^"']*)["']`, 'i'),
    new RegExp(`<meta[^>]+content=["']([^"']*)["'][^>]+(?:property|name)=["']${property}["']`, 'i'),
  ]
  for (const pattern of patterns) {
    const match = html.match(pattern)
    if (match) return decodeHtmlEntities(match[1])
  }
  return ''
}

function unescapeJsJson(text) {
  return text.replace(/\\u002F/gi, '/').replace(/\\\//g, '/').replace(/&amp;/g, '&')
}

async function fetchPage(url, { allowLocal, timeoutMs, userAgent = MOBILE_UA, headers = {} }) {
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
          'User-Agent': userAgent,
          Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
          'Accept-Language': 'zh-CN,zh;q=0.9',
          ...headers,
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
    throw new Error('这个分享页里没有可读取的视频数据（可能是图文、已删除或需要登录/风控验证）。请改用抖音 App 保存视频后传本地路径或上传附件。')
  }
  const video = item.video ?? {}
  const candidates = collectDouyinCandidates(video)
  if (!candidates.length) {
    throw new Error('分享页里没有找到视频播放地址，请在抖音 App 中保存视频后使用本地文件或上传附件。')
  }
  const stats = item.statistics ?? {}
  return {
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
    candidates,
    directUrl: candidates[0].url,
    requestHeaders: {
      'User-Agent': MOBILE_UA,
      Referer: 'https://www.iesdouyin.com/',
    },
  }
}

async function resolveBilibili(url, options) {
  const page = await fetchPage(url, { ...options, userAgent: DESKTOP_UA })
  const final = page.finalUrl
  const bvidMatch = final.pathname.match(/\/video\/(BV[0-9A-Za-z]+)/) || page.text.match(/"bvid":"(BV[0-9A-Za-z]+)"/)
  const bvid = bvidMatch?.[1]
  if (!bvid) {
    throw new Error('无法从 B 站链接中识别 BV 号；请确认链接指向具体视频（含 /video/BV…）。')
  }
  const titleMatch = page.text.match(/<title>([^<]+)<\/title>/i)
  const title = safeText(metaContent(page.text, 'og:title') || titleMatch?.[1]?.replace(/[-_]\s*哔哩哔哩.*$/i, ''))
  const author = safeText(metaContent(page.text, 'author') || page.text.match(/"owner":\{"mid":\d+,"name":"([^"]+)"/)?.[1])
  let cid = String(page.text.match(/"cid":(\d+)/)?.[1] ?? '')
  const apiHeaders = {
    'User-Agent': DESKTOP_UA,
    Referer: 'https://www.bilibili.com/',
    Origin: 'https://www.bilibili.com',
  }
  if (!cid) {
    const view = await fetchPage(new URL(`https://api.bilibili.com/x/web-interface/view?bvid=${bvid}`), {
      ...options, userAgent: DESKTOP_UA, headers: { Referer: 'https://www.bilibili.com/' },
    })
    const data = JSON.parse(view.text)
    cid = String(data?.data?.cid ?? '')
    if (data?.data?.title) title = safeText(data.data.title)
    if (data?.data?.owner?.name) author = safeText(data.data.owner.name)
  }
  if (!cid) throw new Error('无法读取 B 站视频的 cid；该视频可能需要登录或已下架。')
  const apiUrl = `https://api.bilibili.com/x/player/playurl?bvid=${bvid}&cid=${cid}&qn=16&fnval=0&fourk=0`
  const play = await fetchPage(new URL(apiUrl), {
    ...options, userAgent: DESKTOP_UA, headers: { Referer: 'https://www.bilibili.com/' },
  })
  const data = JSON.parse(play.text)
  const durl = data?.data?.durl
  if (!Array.isArray(durl) || durl.length === 0) {
    throw new Error(`B 站播放地址不可用（code=${data?.code ?? '未知'}）；可能是会员/区域限制，请在客户端保存后上传附件。`)
  }
  return {
    platform: 'bilibili',
    shareUrl: url.toString(),
    pageUrl: final.toString(),
    videoId: bvid,
    title,
    author,
    duration: Number(data?.data?.timelength) > 0 ? Number(data.data.timelength) / 1000 : undefined,
    coverUrl: metaContent(page.text, 'og:image') || undefined,
    candidates: durl.map((d) => ({ url: String(d.url), watermarkFree: false })),
    directUrl: durl[0].url,
    requestHeaders: apiHeaders,
  }
}

function findVideoUrlsInHtml(html) {
  const urls = []
  const patterns = [
    /"masterUrl"\s*:\s*"([^"]+)"/g,
    /"playUrl"\s*:\s*"([^"]+)"/g,
    /"backupUrls"\s*:\s*\[([^\]]+)\]/g,
    /<meta[^>]+(?:property|name)=["']og:video(?::secure_url)?["'][^>]+content=["']([^"']+)["']/gi,
    /https?:\\?\/\\?\/[^"'<>\s]+?\.mp4(?:\?[^"'<>\s]*)?/gi,
  ]
  for (const pattern of patterns) {
    for (const match of html.matchAll(pattern)) {
      const raw = match[1] ?? match[0]
      const list = raw.startsWith('[') ? [...raw.matchAll(/"([^"]+)"/g)].map((m) => m[1]) : [raw]
      for (const item of list) {
        const url = cleanJsonUrl(item)
        if (url && !urls.includes(url)) urls.push(url)
      }
    }
  }
  return urls
}

async function resolveXiaohongshu(url, options) {
  const page = await fetchPage(url, options)
  const id = page.finalUrl.pathname.match(/\/explore\/([0-9a-fA-F]+)/)?.[1] ?? ''
  const urls = findVideoUrlsInHtml(unescapeJsJson(page.text))
  if (!urls.length) {
    throw new Error('小红书分享页没有暴露公开视频地址（通常需要登录或风控验证）。请在 App 保存视频后上传附件或传本地路径。')
  }
  return {
    platform: 'xiaohongshu',
    shareUrl: url.toString(),
    pageUrl: page.finalUrl.toString(),
    videoId: id,
    title: safeText(metaContent(page.text, 'og:title') || metaContent(page.text, 'description')),
    author: safeText(metaContent(page.text, 'author')),
    coverUrl: metaContent(page.text, 'og:image') || undefined,
    candidates: urls.map((u) => ({ url: u, watermarkFree: false })),
    directUrl: urls[0],
    requestHeaders: { 'User-Agent': MOBILE_UA, Referer: 'https://www.xiaohongshu.com/' },
  }
}

async function resolveKuaishou(url, options) {
  const page = await fetchPage(url, options)
  const urls = findVideoUrlsInHtml(unescapeJsJson(page.text))
  if (!urls.length) {
    throw new Error('快手分享页没有暴露公开视频地址（可能需要登录或风控验证）。请在 App 保存视频后上传附件或传本地路径。')
  }
  return {
    platform: 'kuaishou',
    shareUrl: url.toString(),
    pageUrl: page.finalUrl.toString(),
    videoId: page.finalUrl.pathname.split('/').filter(Boolean).pop() ?? '',
    title: safeText(metaContent(page.text, 'og:title') || metaContent(page.text, 'title')),
    author: safeText(metaContent(page.text, 'author')),
    coverUrl: metaContent(page.text, 'og:image') || undefined,
    candidates: urls.map((u) => ({ url: u, watermarkFree: false })),
    directUrl: urls[0],
    requestHeaders: { 'User-Agent': MOBILE_UA, Referer: 'https://www.kuaishou.com/' },
  }
}

async function resolveYoutube(url, options) {
  let ytDlp = ''
  try {
    await run('yt-dlp', ['--version'], { timeoutMs: 8000 })
    ytDlp = 'yt-dlp'
  } catch {
    try {
      await run('yt-dlp.exe', ['--version'], { timeoutMs: 8000 })
      ytDlp = 'yt-dlp.exe'
    } catch {
      throw new Error('YouTube 需要本机安装 yt-dlp 才能解析直链；也可先在浏览器/客户端下载视频后上传附件或传本地路径。')
    }
  }
  const { stdout } = await run(ytDlp, ['-f', 'best[ext=mp4][protocol^=http]/best[protocol^=http]', '-g', '--no-playlist', url.toString()], {
    timeoutMs: options.timeoutMs ?? 60000,
  })
  const candidate = String(stdout).trim().split(/\r?\n/).find((line) => /^https?:\/\//i.test(line))
  if (!candidate) throw new Error('yt-dlp 没有返回可下载的视频直链（视频可能受限或需要登录）。')
  return {
    platform: 'youtube',
    shareUrl: url.toString(),
    pageUrl: url.toString(),
    videoId: url.hostname === 'youtu.be' ? url.pathname.slice(1) : (url.searchParams.get('v') ?? ''),
    title: '',
    candidates: [{ url: candidate, watermarkFree: false }],
    directUrl: candidate,
    requestHeaders: { 'User-Agent': DESKTOP_UA },
  }
}

async function resolveGenericHtml(url, options) {
  const page = await fetchPage(url, { ...options, userAgent: DESKTOP_UA })
  const urls = findVideoUrlsInHtml(unescapeJsJson(page.text))
  if (!urls.length) {
    throw new Error(`页面 ${url.hostname} 没有暴露可下载的视频直链；请提供 .mp4/.mov/.webm 文件地址，或直接上传视频附件。`)
  }
  return {
    platform: 'web',
    shareUrl: url.toString(),
    pageUrl: page.finalUrl.toString(),
    videoId: '',
    title: safeText(metaContent(page.text, 'og:title')),
    author: safeText(metaContent(page.text, 'author')),
    coverUrl: metaContent(page.text, 'og:image') || undefined,
    candidates: urls.map((u) => ({ url: u, watermarkFree: false })),
    directUrl: urls[0],
    requestHeaders: { 'User-Agent': DESKTOP_UA, Referer: url.origin + '/' },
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
  const opts = { allowLocal, timeoutMs }
  if (DOUYIN_HOSTS.has(host)) return resolveDouyin(url, opts)
  if (BILIBILI_HOSTS.has(host)) return resolveBilibili(url, opts)
  if (XHS_HOSTS.has(host)) return resolveXiaohongshu(url, opts)
  if (KUAISHOU_HOSTS.has(host)) return resolveKuaishou(url, opts)
  if (YOUTUBE_HOSTS.has(host)) return resolveYoutube(url, opts)
  if (options.tryGenericHtml === true) return resolveGenericHtml(url, opts)
  throw new Error(`暂不支持解析 ${host} 的分享链接；可设置 tryGenericHtml=true 尝试从页面提取视频直链，或使用本地文件/上传附件。`)
}

export function shareCacheKey(resolved) {
  const base = resolved?.videoId || resolved?.shareUrl || ''
  return createHash('sha1').update(base).digest('hex').slice(0, 10)
}
