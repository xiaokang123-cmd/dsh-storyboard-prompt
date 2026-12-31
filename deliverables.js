/**
 * Storyboard templates, parameter presets, quality tiers, language packs,
 * validation, checkpoint/resume, and multi-format deliverable rendering.
 */
import { createHash } from 'node:crypto'
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises'
import { basename, extname, join } from 'node:path'
import { attachCharacterPack } from './character.js'
import { dshHome, safeFilename } from './media.js'

export const PARAMETER_PRESETS = {
  '短视频 9:16': { aspectRatio: '9:16', fps: 30, resolution: '1080x1920', shotDurationSec: [1.5, 3], totalDurationSec: 15, look: '自然实拍', motion: '手持轻推' },
  '横版宣传 16:9': { aspectRatio: '16:9', fps: 25, resolution: '1920x1080', shotDurationSec: [2, 4], totalDurationSec: 30, look: '电影感', motion: '稳定器跟拍' },
  '方形社媒 1:1': { aspectRatio: '1:1', fps: 30, resolution: '1080x1080', shotDurationSec: [1.5, 3], totalDurationSec: 20, look: '明亮干净', motion: '定点+轻摇' },
  '电影分镜 2.39:1': { aspectRatio: '2.39:1', fps: 24, resolution: '2560x1080', shotDurationSec: [3, 6], totalDurationSec: 60, look: '胶片低饱和', motion: '轨道推拉' },
  '竖屏短剧 9:16': { aspectRatio: '9:16', fps: 25, resolution: '1080x1920', shotDurationSec: [2, 5], totalDurationSec: 90, look: '剧集质感', motion: '过肩+正反打' },
}

export const QUALITY_TIERS = {
  quick: { label: '快速预览', shotDetail: ['序号', '时长', '景别', '画面', '台词'], requireEvidence: false, maxShots: 8, attachmentBudget: 4 },
  standard: { label: '标准分镜', shotDetail: ['序号', '起止', '景别', '运镜', '画面', '台词', '音效'], requireEvidence: true, maxShots: 20, attachmentBudget: 12 },
  production: { label: '制片级', shotDetail: ['序号', '起止', '景别', '运镜', '画面', '台词', '音效', '光线', '服装/道具', '转场', '风险提示'], requireEvidence: true, maxShots: 60, attachmentBudget: 20 },
}

export const NARRATIVE_TEMPLATES = {
  '三幕式': ['建置：人物/场景/目标', '对抗：冲突升级与转折', '解决：高潮与落点'],
  '起承转合': ['起：抛出钩子', '承：铺陈信息', '转：反转/意外', '合：收束与行动号召'],
  'AIDA': ['注意：强视觉开场', '兴趣：展示痛点/价值', '欲望：证据与体验', '行动：明确 CTA'],
  '问题-方案-CTA': ['问题：痛点镜头', '方案：产品/方法演示', '证明：前后对比', 'CTA：引导互动'],
  '悬疑反转': ['异常细节', '线索递进', '误导假设', '反转揭晓', '余味收尾'],
  '教程步骤': ['成品预告', '材料/环境', '步骤 1..N', '常见错误', '成果复核'],
}

export const LANGUAGE_PACKS = {
  zh: { label: '简体中文', headers: ['镜号', '时间码', '时长', '景别', '运镜', '画面内容', '台词/旁白', '字幕', '音效/音乐', '备注'], srtNote: '中文字幕' },
  en: { label: 'English', headers: ['Shot', 'Timecode', 'Duration', 'Size', 'Camera', 'Action', 'Dialogue / VO', 'Caption', 'SFX / Music', 'Notes'], srtNote: 'English captions' },
}

function checkpointDir() {
  return join(dshHome(), 'storyboard-agent', 'checkpoints')
}

export function normalizeStoryboard(input) {
  const doc = typeof input === 'string' ? JSON.parse(input) : input
  const shotsRaw = Array.isArray(doc?.shots) ? doc.shots : Array.isArray(doc?.storyboard?.shots) ? doc.storyboard.shots : []
  const shots = shotsRaw.map((s, i) => ({
    index: Number(s.index ?? i + 1),
    start: Number(s.start ?? 0),
    end: Number(s.end ?? 0),
    duration: Number(s.duration ?? Math.max(0, Number(s.end ?? 0) - Number(s.start ?? 0))),
    size: String(s.size ?? s.shotSize ?? ''),
    camera: String(s.camera ?? s.movement ?? ''),
    action: String(s.action ?? s.description ?? s.visual ?? ''),
    dialogue: String(s.dialogue ?? s.vo ?? ''),
    caption: String(s.caption ?? s.subtitle ?? ''),
    sfx: String(s.sfx ?? s.sound ?? ''),
    lighting: String(s.lighting ?? ''),
    wardrobe: String(s.wardrobe ?? s.props ?? ''),
    transition: String(s.transition ?? ''),
    note: String(s.note ?? s.risk ?? ''),
    evidencePath: String(s.evidencePath ?? s.representativePath ?? ''),
  }))
  return {
    title: String(doc?.title ?? '分镜脚本'),
    source: String(doc?.source ?? doc?.video ?? ''),
    aspectRatio: String(doc?.aspectRatio ?? '9:16'),
    language: doc?.language in LANGUAGE_PACKS ? doc.language : 'zh',
    tier: doc?.tier in QUALITY_TIERS ? doc.tier : 'standard',
    template: String(doc?.template ?? ''),
    duration: Number(doc?.duration ?? shots.reduce((a, s) => a + s.duration, 0)),
    ...doc,
    shots,
  }
}

function withCharacterPack(doc) {
  return doc?.characterPack && !doc.characterPrompt
    ? attachCharacterPack(doc, doc.characterPack)
    : doc
}

export function validateStoryboard(input) {
  const errors = []
  const warnings = []
  let doc
  try {
    doc = normalizeStoryboard(input)
  } catch (error) {
    return { ok: false, errors: [`分镜 JSON 解析失败：${error.message}`], warnings: [] }
  }
  if (!doc.shots.length) errors.push('shots 数组为空，至少包含 1 个镜头。')
  let cursor = 0
  for (const s of doc.shots) {
    if (!Number.isFinite(s.start) || !Number.isFinite(s.end) || s.end <= s.start) {
      errors.push(`镜 ${s.index} 的起止时间无效（start=${s.start}, end=${s.end}）。`)
    } else if (s.start < cursor - 0.05) {
      warnings.push(`镜 ${s.index} 与上一镜存在时间重叠（${s.start} < ${cursor}）。`)
    }
    cursor = Math.max(cursor, s.end)
    if (!s.action.trim()) warnings.push(`镜 ${s.index} 缺少画面描述 action。`)
    if (s.duration > 12) warnings.push(`镜 ${s.index} 时长 ${s.duration}s 偏长，建议拆镜。`)
    if (doc.tier !== 'quick' && !s.evidencePath && !s.camera.trim()) {
      warnings.push(`镜 ${s.index} 缺少运镜与画面证据，无法核验镜头语言。`)
    }
  }
  if (doc.duration > 0 && cursor > doc.duration + 0.5) {
    warnings.push(`最后一个镜头结束时间 ${cursor}s 超过总时长 ${doc.duration}s。`)
  }
  return { ok: errors.length === 0, errors, warnings, storyboard: doc }
}

export async function saveCheckpoint(input, { id } = {}) {
  const validation = validateStoryboard(input)
  if (!validation.ok) return { ok: false, ...validation }
  const doc = validation.storyboard
  const dir = checkpointDir()
  await mkdir(dir, { recursive: true })
  const key = id ? String(id).replace(/[^\w\u4e00-\u9fff-]/g, '_').slice(0, 64)
    : createHash('sha1').update(JSON.stringify(doc)).digest('hex').slice(0, 12)
  const path = join(dir, `${key}.json`)
  await writeFile(path, JSON.stringify({ savedAt: new Date().toISOString(), ...doc }, null, 2), 'utf8')
  return { ok: true, id: key, path, validation }
}

export async function loadCheckpoint(id) {
  const key = String(id ?? '').replace(/[^\w\u4e00-\u9fff-]/g, '_')
  if (!key) return { ok: false, error: '请提供 checkpoint id。' }
  const path = join(checkpointDir(), `${key}.json`)
  try {
    const doc = normalizeStoryboard(await readFile(path, 'utf8'))
    return { ok: true, id: key, path, storyboard: doc }
  } catch {
    return { ok: false, error: `找不到 checkpoint：${key}` }
  }
}

export async function listCheckpoints() {
  try {
    const files = await readdir(checkpointDir())
    return files.filter((f) => f.endsWith('.json')).map((f) => ({ id: f.slice(0, -5), path: join(checkpointDir(), f) }))
  } catch {
    return []
  }
}

export function formatTimecode(seconds) {
  const s = Math.max(0, Number(seconds) || 0)
  const h = Math.floor(s / 3600)
  const m = Math.floor((s % 3600) / 60)
  const sec = Math.floor(s % 60)
  const cs = Math.floor((s - Math.floor(s)) * 100)
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')}.${String(cs).padStart(2, '0')}`
}

function srtTimestamp(seconds) {
  const s = Math.max(0, Number(seconds) || 0)
  const ms = Math.round(s * 1000)
  const h = Math.floor(ms / 3600000)
  const m = Math.floor((ms % 3600000) / 60000)
  const sec = Math.floor((ms % 60000) / 1000)
  const milli = ms % 1000
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')},${String(milli).padStart(3, '0')}`
}

function csvCell(value) {
  const s = String(value ?? '')
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
}

const MAX_EMBED_BYTES = 1.5 * 1024 * 1024

async function embeddedImage(path) {
  if (typeof path !== 'string' || path.trim() === '') return null
  try {
    const data = await readFile(path)
    if (data.length > MAX_EMBED_BYTES) return null
    const ext = extname(path).toLowerCase()
    const mime = ext === '.png' ? 'image/png'
      : ext === '.webp' ? 'image/webp'
        : ext === '.gif' ? 'image/gif'
          : 'image/jpeg'
    return `data:${mime};base64,${data.toString('base64')}`
  } catch {
    return null
  }
}

export async function renderStoryboard(input, format = 'markdown') {
  const validation = validateStoryboard(input)
  if (!validation.ok) return { ok: false, ...validation }
  const doc = withCharacterPack(validation.storyboard)
  const lang = LANGUAGE_PACKS[doc.language] ?? LANGUAGE_PACKS.zh
  const kind = String(format).toLowerCase().replace(/^\./, '')
  const base = safeFilename(doc.title || 'storyboard')
  let text = ''
  let mimeType = 'text/plain; charset=utf-8'
  let ext = kind
  if (kind === 'json') {
    text = JSON.stringify(doc, null, 2)
    mimeType = 'application/json; charset=utf-8'
  } else if (kind === 'csv') {
    const cols = lang.headers
    const rows = doc.shots.map((s) => [s.index, formatTimecode(s.start), s.duration, s.size, s.camera, s.action, s.dialogue, s.caption, s.sfx, s.note].map(csvCell).join(','))
    text = '\uFEFF' + [cols.map(csvCell).join(','), ...rows].join('\r\n')
    mimeType = 'text/csv; charset=utf-8'
  } else if (kind === 'srt') {
    const lines = doc.shots.filter((s) => (s.caption || s.dialogue).trim())
    text = lines.map((s, i) => `${i + 1}\n${srtTimestamp(s.start)} --> ${srtTimestamp(s.end)}\n${(s.caption || s.dialogue).trim()}\n`).join('\n')
    mimeType = 'application/x-subrip; charset=utf-8'
  } else if (kind === 'fountain') {
    text = ['Title: ' + doc.title, 'Credit: Storyboard Agent', '', ...doc.shots.map((s) =>
      `${s.index}. ${formatTimecode(s.start)}–${formatTimecode(s.end)} (${s.size} / ${s.camera})\n${s.action}\n${s.dialogue ? `CHARACTER\n${s.dialogue}` : ''}\n${s.sfx ? `> ${s.sfx}` : ''}\n`)].join('\n')
  } else if (kind === 'html') {
    text = await renderHtmlStoryboard(doc)
    mimeType = 'text/html; charset=utf-8'
  } else {
    const cols = lang.headers
    const lines = [
      `# ${doc.title}`,
      '',
      `来源：${doc.source || '原创'} ｜ 比例：${doc.aspectRatio} ｜ 总时长：${doc.duration}s ｜ 模板：${doc.template || '自由'} ｜ 规格：${doc.tier}`,
      '',
      `| ${cols.join(' | ')} |`,
      `| ${cols.map(() => '---').join(' | ')} |`,
      ...doc.shots.map((s) => `| ${[s.index, formatTimecode(s.start), `${s.duration}s`, s.size, s.camera, s.action, s.dialogue, s.caption, s.sfx, s.note].map((v) => String(v).replace(/\|/g, '\\|').replace(/\r?\n/g, ' ')).join(' | ')} |`),
      '',
      ...(validation.warnings.length ? ['## 校验提示', '', ...validation.warnings.map((w) => `- ${w}`)] : []),
      ...(doc.characterPrompt ? ['## 角色一致性锚定', '', '```text', doc.characterPrompt, '```'] : []),
    ]
    text = lines.join('\n')
    mimeType = 'text/markdown; charset=utf-8'
    ext = 'md'
  }
  return { ok: true, format: kind, filename: `${base}.${ext}`, mimeType, content: text, validation }
}

export async function renderHtmlStoryboard(doc) {
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]))
  const lang = LANGUAGE_PACKS[doc.language] ?? LANGUAGE_PACKS.zh
  const rows = await Promise.all(doc.shots.map(async (s) => {
    const thumb = await embeddedImage(s.evidencePath ?? s.firstFramePath)
    const lastThumb = await embeddedImage(s.lastFramePath)
    const visual = thumb
      ? `<img src="${thumb}" alt="镜 ${esc(s.index)} 证据帧">`
      : '<div class="placeholder">画面证据帧</div>'
    const lastVisual = lastThumb ? `<img src="${lastThumb}" alt="镜 ${esc(s.index)} 尾帧">` : ''
    return `
    <article class="shot">
      <div class="shot-head"><span class="num">#${esc(s.index)}</span><span class="tc">${formatTimecode(s.start)} → ${formatTimecode(s.end)}</span><span class="meta">${esc(s.size)} · ${esc(s.camera)}</span></div>
      <div class="shot-body">
        <div class="visual">${visual}${lastVisual}</div>
        <div class="detail">
          <p><b>${esc(lang.headers[5])}</b>：${esc(s.action)}</p>
          <p><b>${esc(lang.headers[6])}</b>：${esc(s.dialogue)}</p>
          <p><b>${esc(lang.headers[8])}</b>：${esc(s.sfx)}</p>
          ${s.note ? `<p><b>备注</b>：${esc(s.note)}</p>` : ''}
        </div>
      </div>
    </article>`
  }))
  return `<!doctype html><html lang="${esc(doc.language)}"><head><meta charset="utf-8"><title>${esc(doc.title)}</title>
<style>body{font-family:system-ui,sans-serif;background:#f5f6f8;color:#1a1d24;margin:0;padding:32px}
h1{font-size:28px;margin:0 0 8px}.sub{color:#5b6472;margin-bottom:24px}
.shot{background:#fff;border:1px solid #e4e7ec;border-radius:12px;margin-bottom:16px;overflow:hidden}
.shot-head{display:flex;gap:16px;align-items:center;background:#fafbfc;padding:10px 16px;border-bottom:1px solid #eef0f3;font-size:13px}
.num{font-weight:700;color:#2563eb}.tc{font-variant-numeric:tabular-nums;color:#374151}.meta{color:#6b7280;margin-left:auto}
.shot-body{display:grid;grid-template-columns:minmax(220px,34%) 1fr;gap:16px;padding:16px}
.visual img{width:100%;border-radius:8px;display:block}.placeholder{aspect-ratio:16/9;background:#eef1f5;border-radius:8px;display:grid;place-items:center;color:#9ca3af}
.detail p{margin:0 0 10px;line-height:1.6;font-size:14px}b{color:#374151}</style></head><body>
<h1>${esc(doc.title)}</h1><div class="sub">来源：${esc(doc.source || '原创')} ｜ 比例：${esc(doc.aspectRatio)} ｜ 时长：${doc.duration}s ｜ ${esc(doc.tier)} ｜ ${esc(doc.template || '自由')}</div>
${doc.characterPrompt ? `<section style="background:#fff;border:1px solid #e4e7ec;border-radius:12px;padding:14px 18px;margin-bottom:16px"><h2 style="font-size:16px;margin:0 0 8px">角色一致性锚定</h2><pre style="white-space:pre-wrap;font:13px/1.6 system-ui,sans-serif;margin:0">${esc(doc.characterPrompt)}</pre></section>` : ''}
${rows.join('\n')}</body></html>`
}

export async function exportStoryboard(input, { format = 'markdown', outputPath } = {}) {
  const result = await renderStoryboard(input, format)
  if (!result.ok) return result
  const path = outputPath ?? join(dshHome(), 'storyboard-agent', 'exports', result.filename)
  await mkdir(join(path, '..'), { recursive: true })
  await writeFile(path, result.content, 'utf8')
  return { ok: true, ...result, path, filename: basename(path) }
}
