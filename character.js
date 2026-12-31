/**
 * Character consistency pack: stable reference descriptions, anchor images,
 * per-shot prompt fragments, and validation for cross-shot/cross-episode continuity.
 */
import { stat } from 'node:fs/promises'
import { extname } from 'node:path'

const FIELDS = ['name', 'description', 'appearance', 'hair', 'face', 'outfit', 'accessories', 'marks', 'voice', 'personality', 'negativePrompt']

export function normalizeCharacter(input) {
  const c = typeof input === 'string' ? JSON.parse(input) : (input ?? {})
  const out = { id: String(c.id ?? c.name ?? 'character'), anchorPaths: [], seed: c.seed }
  for (const key of FIELDS) {
    if (c[key] !== undefined && c[key] !== null) out[key] = String(c[key])
  }
  const rawPaths = Array.isArray(c.anchorPaths) ? c.anchorPaths
    : Array.isArray(c.referencePaths) ? c.referencePaths
      : typeof c.anchorPath === 'string' && c.anchorPath ? [c.anchorPath] : []
  out.anchorPaths = rawPaths.map((p) => String(p).trim()).filter(Boolean)
  if (out.seed !== undefined) out.seed = Number(out.seed)
  return out
}

export function normalizeCharacterPack(input) {
  const raw = Array.isArray(input) ? { characters: input } : (input ?? {})
  const chars = Array.isArray(raw.characters) ? raw.characters
    : Array.isArray(raw.roles) ? raw.roles : []
  return {
    title: String(raw.title ?? '角色一致性设定'),
    language: raw.language === 'en' ? 'en' : 'zh',
    globalStyle: String(raw.globalStyle ?? ''),
    characters: chars.map(normalizeCharacter),
  }
}

export function buildCharacterPrompt(character, { language = 'zh' } = {}) {
  const c = normalizeCharacter(character)
  const parts = []
  const prefix = language === 'en' ? `[CHARACTER LOCK: ${c.name || c.id}]` : `[角色锚定：${c.name || c.id}]`
  parts.push(prefix)
  const ordered = language === 'en'
    ? ['description', 'appearance', 'hair', 'face', 'outfit', 'accessories', 'marks', 'personality', 'voice']
    : ['description', 'appearance', 'hair', 'face', 'outfit', 'accessories', 'marks', 'personality', 'voice']
  const labels = language === 'en'
    ? { description: 'Identity', appearance: 'Appearance', hair: 'Hair', face: 'Face', outfit: 'Outfit', accessories: 'Accessories', marks: 'Distinctive marks', personality: 'Demeanor', voice: 'Voice' }
    : { description: '身份', appearance: '外貌', hair: '发型', face: '五官', outfit: '服装', accessories: '配饰', marks: '特征标记', personality: '气质', voice: '声音' }
  for (const key of ordered) {
    if (c[key]) parts.push(`${labels[key]}：${c[key]}`)
  }
  if (c.anchorPaths.length) parts.push(`参考锚定图：${c.anchorPaths.join(' / ')}（每镜保持同一人物，不改动面部与服饰特征）`)
  if (Number.isFinite(c.seed)) parts.push(`固定种子：${c.seed}`)
  if (c.negativePrompt) parts.push(`避免：${c.negativePrompt}`)
  return parts.join('\n')
}

export function renderCharacterSheet(pack, { format = 'markdown' } = {}) {
  const p = normalizeCharacterPack(pack)
  const lang = p.language
  if (format === 'json') {
    return { ok: true, format: 'json', content: JSON.stringify(p, null, 2), mimeType: 'application/json; charset=utf-8', filename: 'character-pack.json' }
  }
  if (format === 'html') {
    const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]))
    const cards = p.characters.map((c) => `<article><h2>${esc(c.name || c.id)}</h2><pre>${esc(buildCharacterPrompt(c, { language: lang }))}</pre></article>`).join('\n')
    return {
      ok: true, format: 'html', filename: 'character-sheet.html', mimeType: 'text/html; charset=utf-8',
      content: `<!doctype html><html lang="${esc(lang)}"><head><meta charset="utf-8"><title>${esc(p.title)}</title><style>body{font-family:system-ui,sans-serif;background:#f5f6f8;color:#1a1d24;margin:0;padding:32px}article{background:#fff;border:1px solid #e4e7ec;border-radius:12px;padding:16px 20px;margin-bottom:16px}h2{margin:0 0 8px;font-size:20px}pre{white-space:pre-wrap;font:14px/1.6 system-ui,sans-serif;margin:0}</style></head><body><h1>${esc(p.title)}</h1>${p.globalStyle ? `<p>${esc(p.globalStyle)}</p>` : ''}${cards}</body></html>`,
    }
  }
  const lines = [
    `# ${p.title}`,
    '',
    ...(p.globalStyle ? [`全局风格：${p.globalStyle}`, ''] : []),
    ...p.characters.flatMap((c) => [
      `## ${c.name || c.id}`,
      '',
      '```text',
      buildCharacterPrompt(c, { language: lang }),
      '```',
      '',
    ]),
  ]
  return { ok: true, format: 'markdown', filename: 'character-sheet.md', mimeType: 'text/markdown; charset=utf-8', content: lines.join('\n') }
}

export async function checkCharacterPack(input) {
  const p = normalizeCharacterPack(input)
  const warnings = []
  const checked = []
  if (!p.characters.length) warnings.push('characters 为空，至少定义 1 个角色。')
  for (const c of p.characters) {
    const refs = []
    for (const path of c.anchorPaths) {
      try {
        const st = await stat(path)
        refs.push({ path, exists: true, bytes: st.size, mime: imageMime(path) })
        if (!imageMime(path)) warnings.push(`角色「${c.name || c.id}」的参考文件不是常见图片格式：${path}`)
      } catch {
        refs.push({ path, exists: false, mime: imageMime(path) })
        warnings.push(`角色「${c.name || c.id}」的参考图不存在：${path}`)
      }
    }
    if (!c.description && !c.appearance) warnings.push(`角色「${c.name || c.id}」缺少外貌/身份描述，跨镜一致性无法锁定。`)
    if (!refs.length) warnings.push(`角色「${c.name || c.id}」无锚定参考图；建议至少给 1 张正面参考图。`)
    checked.push({ ...c, references: refs, prompt: buildCharacterPrompt(c, { language: p.language }) })
  }
  return { ok: warnings.length === 0, pack: p, characters: checked, warnings, coverage: p.characters.length ? checked.filter((c) => c.references.some((r) => r.exists)).length / p.characters.length : 0 }
}

function imageMime(path) {
  const ext = extname(path).toLowerCase()
  return ext === '.png' ? 'image/png' : ext === '.webp' ? 'image/webp' : ext === '.gif' ? 'image/gif' : ext === '.jpg' || ext === '.jpeg' ? 'image/jpeg' : ''
}

/** Attach a character pack to a storyboard document so exports and the complete prompt inherit it. */
export function attachCharacterPack(doc, pack) {
  const p = normalizeCharacterPack(pack)
  const names = p.characters.map((c) => c.name || c.id).filter(Boolean)
  const anchorText = p.characters.length
    ? p.characters.map((c) => buildCharacterPrompt(c, { language: doc.language })).join('\n\n')
    : ''
  return {
    ...doc,
    characterPack: p,
    characterPrompt: anchorText,
    shots: (doc.shots ?? []).map((s) => ({
      ...s,
      consistencyPrompt: names.length ? `[一致性锚定：${names.join('、')}]` : '',
    })),
  }
}
