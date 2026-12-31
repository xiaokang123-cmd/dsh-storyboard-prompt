/**
 * Fixture-based regression tests for the storyboard tool family.
 * Runs offline with Node built-ins only; no network or ffmpeg required.
 */
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { extractShareUrl, looksLikeShareLink, shareCacheKey } from './resolve.js'
import { exportStoryboard, renderHtmlStoryboard, renderStoryboard, saveCheckpoint, loadCheckpoint, listCheckpoints, validateStoryboard } from './deliverables.js'
import { deliverCompletePrompt, renderCompletePrompt } from './prompt.js'
import { installCommands, binaryCacheDir } from './probe.js'
import { alignTranscriptToShots, planAudioChunks } from './audio.js'
import { attachCharacterPack, checkCharacterPack, renderCharacterSheet } from './character.js'
import { apply } from './index.js'

const root = await mkdtemp(join(tmpdir(), 'dsh-storyboard-test-'))
process.env.DSH_HOME = root

const failures = []
async function test(name, fn) {
  try {
    await fn()
    console.log(`PASS ${name}`)
  } catch (error) {
    failures.push({ name, error })
    console.error(`FAIL ${name}: ${error?.message ?? error}`)
  }
}

const FIXTURE_IMAGE = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
)
const evidencePath = join(root, 'evidence-1.png')
await writeFile(evidencePath, FIXTURE_IMAGE)

const FIXTURE_STORYBOARD = {
  title: 'Regression Fixture',
  source: 'fixture',
  aspectRatio: '9:16',
  duration: 6,
  language: 'zh',
  tier: 'standard',
  template: '起承转合',
  shots: [
    { index: 1, start: 0, end: 3, duration: 3, size: '中景', camera: '缓推', action: '主角走进雨中的街巷', dialogue: '「我来晚了。」', caption: '我来晚了', sfx: '雨声', note: '保持冷暖对比', evidencePath },
    { index: 2, start: 3, end: 6, duration: 3, size: '特写', camera: '固定', action: '伞沿的水滴落下', dialogue: '', caption: '', sfx: '水滴', note: '', evidencePath },
  ],
}

await test('share-link fixtures extract URLs across platforms', () => {
  const cases = [
    ['9.23 复制打开抖音，看看 https://v.douyin.com/AbCdEf/ 08/12 wse:/', 'https://v.douyin.com/AbCdEf/', true],
    ['【B站】https://b23.tv/abc123 复制这段内容', 'https://b23.tv/abc123', true],
    ['小红书：http://xhslink.com/a/xyz999', 'http://xhslink.com/a/xyz999', true],
    ['快手 https://v.kuaishou.com/7abc', 'https://v.kuaishou.com/7abc', true],
    ['https://youtu.be/dQw4w9WgXcQ', 'https://youtu.be/dQw4w9WgXcQ', true],
    ['纯文字剧情没有链接', null, false],
  ]
  for (const [text, expected, share] of cases) {
    assert.equal(extractShareUrl(text), expected, text)
    assert.equal(looksLikeShareLink(text), share, text)
  }
  assert.equal(shareCacheKey({ shareUrl: 'https://v.douyin.com/AbCdEf/' }), shareCacheKey({ shareUrl: 'https://v.douyin.com/AbCdEf/' }))
  assert.notEqual(shareCacheKey({ shareUrl: 'https://v.douyin.com/AbCdEf/' }), shareCacheKey({ shareUrl: 'https://b23.tv/abc123' }))
})

await test('storyboard validation accepts fixture and rejects bad timing', () => {
  const ok = validateStoryboard(FIXTURE_STORYBOARD)
  assert.equal(ok.ok, true)
  const bad = validateStoryboard({ ...FIXTURE_STORYBOARD, shots: [{ ...FIXTURE_STORYBOARD.shots[0], start: 4, end: 2 }] })
  assert.equal(bad.ok, false)
})

await test('all export formats render deterministic content', async () => {
  for (const format of ['markdown', 'csv', 'json', 'srt', 'fountain', 'html']) {
    const result = await renderStoryboard(FIXTURE_STORYBOARD, format)
    assert.equal(result.ok, true, format)
    assert.ok(result.content.length > 20, format)
    if (format === 'csv') assert.ok(result.content.startsWith('\uFEFF'))
    if (format === 'json') assert.deepEqual(JSON.parse(result.content).shots.length, 2)
    if (format === 'html') assert.ok(result.content.includes('Regression Fixture'))
  }
})

await test('HTML export embeds evidence images as data URLs (portable)', async () => {
  const html = await renderHtmlStoryboard(FIXTURE_STORYBOARD)
  assert.ok(html.includes('data:image/png;base64,'), 'expected embedded evidence thumbnail')
  assert.ok(!html.includes(`src="${evidencePath}"`), 'local absolute path should not leak into HTML')
})

await test('complete prompt reproduces the source video faithfully in one Markdown', async () => {
  const content = renderCompletePrompt(FIXTURE_STORYBOARD)
  assert.ok(content.includes('主角走进雨中的街巷'))
  assert.ok(content.includes('伞沿的水滴落下'))
  assert.ok(content.includes('## 一、全局设定'))
  assert.ok(content.includes('## 二、分镜总览'))
  assert.ok(content.includes('## 三、逐镜提示词'))
  assert.ok(!content.includes('{{'))
  const delivered = await deliverCompletePrompt(FIXTURE_STORYBOARD)
  assert.equal(delivered.ok, true)
  assert.ok(delivered.filename.endsWith('_完整提示词.md'))
  const written = await readFile(delivered.path, 'utf8')
  assert.equal(written, content)
})

await test('export writes file and checkpoint round-trips', async () => {
  const exported = await exportStoryboard(FIXTURE_STORYBOARD, { format: 'markdown' })
  assert.equal(exported.ok, true)
  const content = await readFile(exported.path, 'utf8')
  assert.ok(content.includes('主角走进雨中的街巷'))
  const saved = await saveCheckpoint(FIXTURE_STORYBOARD, { id: 'fixture-1' })
  assert.equal(saved.ok, true)
  const list = await listCheckpoints()
  assert.ok(list.some((item) => item.id === 'fixture-1'))
  const loaded = await loadCheckpoint('fixture-1')
  assert.equal(loaded.ok, true)
  assert.equal(loaded.storyboard.shots.length, 2)
})

await test('ffmpeg setup diagnostics expose install commands and cache dir', () => {
  assert.equal(binaryCacheDir(), join(root, 'storyboard-agent', 'bin'))
  assert.ok(installCommands().length >= 2)
})

await test('long audio chunk planning and shot alignment', () => {
  const chunks = planAudioChunks(325, { chunkSeconds: 100 })
  assert.equal(chunks.length, 4)
  assert.equal(chunks[0].start, 0)
  assert.equal(chunks[3].end, 325)
  assert.ok(chunks.every((c) => c.duration <= 120))
  const aligned = alignTranscriptToShots(
    [{ start: 0, end: 100, text: '第一句' }, { start: 100, end: 200, text: '第二句' }],
    [{ index: 1, start: 0, end: 50 }, { index: 2, start: 150, end: 190 }],
  )
  assert.equal(aligned[0].text, '第一句')
  assert.equal(aligned[1].text, '第二句')
})

await test('character pack validation, sheet and complete prompt integration', async () => {
  const pack = { title: '角色包', language: 'zh', characters: [{ name: '林晚', appearance: '黑色长风衣', anchorPaths: [evidencePath], seed: 42 }] }
  const checks = await checkCharacterPack(pack)
  assert.equal(checks.ok, true)
  assert.equal(checks.coverage, 1)
  const sheet = renderCharacterSheet(pack, { format: 'markdown' })
  assert.ok(sheet.content.includes('[角色锚定：林晚]'))
  assert.ok(sheet.content.includes('固定种子：42'))
  const attached = attachCharacterPack(FIXTURE_STORYBOARD, pack)
  assert.ok(attached.characterPrompt.includes('黑色长风衣'))
  assert.ok(attached.shots[0].consistencyPrompt.includes('林晚'))
  const content = renderCompletePrompt(attached)
  assert.ok(content.includes('黑色长风衣'))
  assert.ok(content.includes('林晚'))
})

await test('all 14 preset tools register with valid schemas', () => {
  const registered = []
  apply({ tools: { register: (tool) => registered.push(tool) } })
  assert.equal(registered.length, 14)
  for (const tool of registered) {
    assert.ok(/^storyboard_/.test(tool.name), tool.name)
    assert.ok(tool.parameters && typeof tool.parameters === 'object', tool.name)
    assert.equal(typeof tool.execute, 'function', tool.name)
  }
  const deliverable = registered.find((t) => t.name === 'storyboard_deliverable')
  assert.ok(!deliverable.parameters.properties.action.enum.includes('bundle'), 'ZIP bundle action must be removed')
  assert.ok(deliverable.parameters.properties.action.enum.includes('complete'))
  assert.ok(!registered.some((t) => t.name === 'storyboard_remix'), 'remix tool must be removed')
})

await test('persona patch contains no DSH prompt variable syntax', async () => {
  const yaml = await readFile(new URL('./cordis.patch.yml', import.meta.url), 'utf8')
  assert.ok(!yaml.includes('{{'), 'persona must not contain {{...}} (DSH parses it as a prompt variable reference)')
})

await rm(root, { recursive: true, force: true })

if (failures.length) {
  console.error(`\n${failures.length} regression test(s) failed`)
  process.exit(1)
}
console.log('\nAll regression tests passed.')
