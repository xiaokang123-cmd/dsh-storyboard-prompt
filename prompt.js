/**
 * Complete storyboard prompt delivery — faithful to the source video,
 * no slot/remix machinery. One Markdown file ready for AI video models.
 */
import { mkdir, writeFile } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { attachCharacterPack } from './character.js'
import { normalizeStoryboard } from './deliverables.js'
import { dshHome, safeFilename } from './media.js'

function joinedUnique(values) {
  return [...new Set(values.map((v) => String(v ?? '').trim()).filter(Boolean))].join('；')
}

function timecode(seconds) {
  const s = Math.max(0, Number(seconds) || 0)
  const m = Math.floor(s / 60)
  return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}:${String(Math.floor(s % 60)).padStart(2, '0')}`
}

function extractPromptFields(input) {
  const raw = normalizeStoryboard(input)
  const doc = raw.characterPack && !raw.characterPrompt ? attachCharacterPack(raw, raw.characterPack) : raw
  const shots = doc.shots ?? []
  const global = {
    style: String(doc.style ?? doc.globalStyle ?? doc.look ?? ''),
    lighting: String(doc.lightingStyle ?? doc.lightingDescription ?? '') || joinedUnique(shots.map((s) => s.lighting)),
    scene: String(doc.scene ?? doc.sceneDetail ?? doc.setting ?? ''),
    characters: String(doc.characters ?? doc.characterPrompt ?? ''),
    aspectRatio: String(doc.aspectRatio ?? '9:16'),
    duration: String(doc.duration ?? shots.reduce((a, s) => a + Number(s.duration || 0), 0)),
    audio: String(doc.audioStyle ?? doc.sound ?? '') || joinedUnique(shots.map((s) => s.sfx)),
    constraints: String(doc.constraints ?? ''),
    negative: String(doc.negativePrompt ?? doc.negative ?? ''),
  }
  const shotRows = shots.map((s) => ({
    index: s.index, start: s.start, end: s.end,
    size: String(s.size ?? ''), angle: String(s.angle ?? ''), camera: String(s.camera ?? ''),
    speed: String(s.speed ?? ''), subject: String(s.subject ?? ''), action: String(s.action ?? ''),
    expression: String(s.expression ?? ''), wardrobe: String(s.wardrobe ?? ''),
    lighting: String(s.lighting ?? ''), dialogue: String(s.dialogue ?? ''),
    caption: String(s.caption ?? ''), sfx: String(s.sfx ?? ''),
    transition: String(s.transition ?? ''), duration: String(s.duration ?? ''),
    note: String(s.note ?? ''),
  }))
  return { doc, global, shots: shotRows }
}

function renderPromptBody(global, shots) {
  const lines = [
    '## 一、全局设定',
    `### 1.1 场景细节：${global.scene || '（未填写）'}`,
    `### 1.2 角色形象与一致性：${global.characters || '（未填写）'}`,
    `### 1.3 画风/风格：${global.style || '（未填写）'}`,
    `### 1.4 光影（光源 / 方向 / 冷暖）：${global.lighting || '（未填写）'}`,
    `### 1.5 声音：${global.audio || '（未填写）'}`,
    `### 1.6 约束：${global.constraints || '（未填写）'}`,
    `### 1.7 负面提示词：${global.negative || '（未填写）'}`,
    '',
    '## 二、分镜总览',
    '| 镜号 | 时段 | 时长 | 景别 | 角度 | 运镜 | 速度 | 内容 | 声音 |',
    '| --- | --- | --- | --- | --- | --- | --- | --- | --- |',
    ...shots.map((shot) => {
      const cells = [
        shot.index, `${timecode(shot.start)}–${timecode(shot.end)}`, `${shot.duration}s`,
        shot.size, shot.angle, shot.camera, shot.speed, shot.action, shot.sfx,
      ]
      return `| ${cells.map((v) => String(v).replace(/\|/g, '\\|').replace(/\r?\n/g, ' ')).join(' | ')} |`
    }),
    '',
    '## 三、逐镜提示词',
  ]
  for (const shot of shots) {
    lines.push(
      `### 镜 ${String(shot.index).padStart(2, '0')} · ${timecode(shot.start)}–${timecode(shot.end)} · ${shot.duration}s`,
      `- 景别 / 角度 / 运镜 / 速度：${shot.size} / ${shot.angle} / ${shot.camera} / ${shot.speed}`,
      `- 主体：${shot.subject}`,
      `- 画面/动作：${shot.action}`,
      `- 表情：${shot.expression}`,
      `- 服装/道具：${shot.wardrobe}`,
      `- 光影：${shot.lighting}`,
      `- 台词/旁白：${shot.dialogue} ｜ 字幕：${shot.caption} ｜ 音效/音乐：${shot.sfx}`,
      `- 转场：${shot.transition} ｜ 备注：${shot.note}`,
      '',
    )
  }
  return lines.join('\n')
}

/** Build the single complete prompt in memory. */
export function renderCompletePrompt(input) {
  const { doc, global, shots } = extractPromptFields(input)
  return [
    `# 《${doc.title}》完整分镜提示词`,
    `> 画幅：${global.aspectRatio} ｜ 总时长：${global.duration}s ｜ 风格：${global.style || '（未填写）'} ｜ 来源：${doc.source || '原创'}`,
    '',
    ...(doc.characterPack ? ['> 角色锚定已绑定，可用于跨镜一致性。', ''] : []),
    renderPromptBody(global, shots),
  ].join('\n')
}

/** Write the complete prompt as one Markdown file. */
export async function deliverCompletePrompt(input, { outputDir, outputPath } = {}) {
  try {
    const { doc } = extractPromptFields(input)
    const content = renderCompletePrompt(doc)
    const filename = `${safeFilename(doc.title || 'storyboard')}_完整提示词.md`
    const dir = outputDir ?? dshHome() ?? process.cwd()
    const path = outputPath ?? join(dir, filename)
    await mkdir(dirnameSafe(path), { recursive: true })
    await writeFile(path, content, 'utf8')
    return {
      ok: true,
      title: doc.title,
      filename: basename(path),
      path,
      mimeType: 'text/markdown; charset=utf-8',
      bytes: Buffer.byteLength(content, 'utf8'),
      content,
    }
  } catch (error) {
    return { ok: false, error: `生成完整提示词失败：${error.message}` }
  }
}

function dirnameSafe(path) {
  const idx = Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\'))
  return idx > 0 ? path.slice(0, idx) : '.'
}
