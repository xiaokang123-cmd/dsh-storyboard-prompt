/** Local smoke test for all storyboard tools (no network, synthetic ffmpeg video). */
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { analyzeAudio, scanCaptions, transcribeAudio } from './audio.js'
import {
  exportStoryboard, listCheckpoints, loadCheckpoint,
  renderStoryboard, saveCheckpoint, validateStoryboard,
} from './deliverables.js'
import { run } from './exec.js'
import { resolveBinary } from './media.js'
import { apply } from './index.js'
import { extractCrop, extractFrames, probeVideo } from './probe.js'
import { detectShots, trackCharacters } from './shots.js'
import { extractMotionStrip } from './vision.js'

const dir = await mkdtemp(join(tmpdir(), 'dsh-storyboard-smoke-'))
const ffmpeg = await resolveBinary('ffmpeg')
const video = join(dir, 'sample.mp4')

const pass = (name, value) => console.log(`PASS ${name}`, value ?? '')

try {
  // 3 distinct 2-second color scenes + audio sine.
  await run(ffmpeg, [
    '-hide_banner', '-loglevel', 'error',
    '-f', 'lavfi', '-i', 'color=c=red:s=320x180:r=24:d=2',
    '-f', 'lavfi', '-i', 'color=c=green:s=320x180:r=24:d=2',
    '-f', 'lavfi', '-i', 'color=c=blue:s=320x180:r=24:d=2',
    '-f', 'lavfi', '-i', 'sine=frequency=440:duration=6',
    '-filter_complex', '[0:v][1:v][2:v]concat=n=3:v=1:a=0[v]',
    '-map', '[v]', '-map', '3:a', '-c:v', 'libx264', '-pix_fmt', 'yuv420p',
    '-c:a', 'aac', '-shortest', '-y', video,
  ], { timeoutMs: 120000 })

  const meta = await probeVideo(video)
  assert.equal(meta.ok, true)
  assert.equal(meta.hasAudio, true)
  assert.ok(meta.duration >= 5.8 && meta.duration <= 6.2)
  pass('probeVideo', `${meta.duration}s ${meta.width}x${meta.height} audio=${meta.hasAudio}`)

  const shots = await detectShots({ video, threshold: 0.1, minShotSec: 0.5, sheet: false })
  assert.equal(shots.ok, true)
  assert.ok(shots.shots.length >= 3, `expected >=3 shots, got ${shots.shots.length}`)
  assert.ok(shots.cutTimes.some((t) => t > 1.5 && t < 2.5))
  assert.ok(shots.cutTimes.some((t) => t > 3.5 && t < 4.5))
  pass('detectShots', `${shots.count} shots, method=${shots.method}, cuts=${shots.cutTimes}`)

  const motion = await extractMotionStrip({ video, start: 0, end: 2, index: 1 })
  assert.equal(motion.ok, true)
  pass('extractMotionStrip', motion.stripPath)

  const frames = await extractFrames({ video, count: 3, sheet: true })
  assert.equal(frames.ok, true)
  assert.equal(frames.frames.filter((f) => f.path).length, 3)
  assert.ok(frames.sheetPath)
  pass('extractFrames', `${frames.count} frames + sheet`)

  const crop = await extractCrop({ video, time: 0.5, detect: 'auto' })
  assert.equal(crop.ok, true)
  assert.ok(crop.crop.w > 0 && crop.crop.w <= 1)
  pass('extractCrop(auto)', JSON.stringify(crop.crop))

  const tracks = await trackCharacters({
    video, shots: shots.shots,
    tracks: [{ name: '红衣', color: '#ff0000', region: { x: 0, y: 0, w: 1, h: 1 }, tolerance: 60, threshold: 0.4 }],
  })
  assert.equal(tracks.ok, true)
  assert.equal(tracks.tracks[0].appearances.length, 1)
  assert.equal(tracks.tracks[0].appearances[0].shot, 1)
  pass('trackCharacters', JSON.stringify(tracks.tracks[0].appearances))

  const captions = await scanCaptions({ video, interval: 2, maxFrames: 3 })
  assert.equal(captions.ok, true)
  assert.equal(captions.frames.length, 3)
  pass('scanCaptions', `${captions.frames.length} crops, region=${JSON.stringify(captions.region)}`)

  const audio = await analyzeAudio({ video })
  assert.equal(audio.ok, true)
  assert.equal(audio.hasAudio, true)
  assert.ok(typeof audio.meanVolumeDb === 'number')
  pass('analyzeAudio', `${audio.meanVolumeDb}dB`)

  const asr = await transcribeAudio({ video })
  assert.equal(asr.ok, false)
  assert.ok(asr.wavPath)
  pass('transcribeAudio(no speechToText)', asr.error)

  const storyboard = {
    title: '测试分镜', source: video, aspectRatio: '16:9', language: 'zh', tier: 'standard',
    template: '三幕式', duration: 6,
    shots: [
      { index: 1, start: 0, end: 2, size: '全景', camera: '固定', action: '红色场景', dialogue: '第一句', caption: '字幕一', sfx: '环境声' },
      { index: 2, start: 2, end: 4, size: '中景', camera: '缓推', action: '绿色场景', dialogue: '第二句', caption: '字幕二' },
      { index: 3, start: 4, end: 6, size: '近景', camera: '固定', action: '蓝色场景', dialogue: '第三句', caption: '字幕三' },
    ],
  }
  const validation = validateStoryboard(storyboard)
  assert.equal(validation.ok, true)
  pass('validateStoryboard', `warnings=${validation.warnings.length}`)

  const cp = await saveCheckpoint(storyboard, { id: 'smoke-1' })
  assert.equal(cp.ok, true)
  const restored = await loadCheckpoint('smoke-1')
  assert.equal(restored.ok, true)
  assert.equal(restored.storyboard.shots.length, 3)
  assert.ok((await listCheckpoints()).some((c) => c.id === 'smoke-1'))
  pass('checkpoint/resume/list', cp.path)

  for (const format of ['markdown', 'csv', 'json', 'srt', 'fountain', 'html']) {
    const rendered = await renderStoryboard(storyboard, format)
    assert.equal(rendered.ok, true, format)
    assert.ok(rendered.content.length > 20, format)
    const exported = await exportStoryboard(storyboard, { format, outputPath: join(dir, `out.${rendered.filename.split('.').pop()}`) })
    assert.equal(exported.ok, true, format)
    const onDisk = await readFile(exported.path, 'utf8')
    assert.equal(onDisk, rendered.content)
    pass(`export ${format}`, `${rendered.filename} (${onDisk.length}ch)`)
  }

  // Tool registration smoke test via apply(ctx) mock.
  const registered = new Map()
  let saved = 0
  const mockCtx = {
    get(name) {
      if (name === 'attachments') {
        return {
          imageLimits: { maxImagesPerMessage: 20 },
          async saveImage() { saved++; return { attachmentId: 'sha256:' + 'a'.repeat(64), mediaType: 'image/jpeg', bytes: 100, width: 10, height: 10 } },
          imageHostPath(ref) { return join(dir, 'img.jpg') },
          fileHostPath(ref) { return join(dir, 'img.jpg') },
        }
      }
      if (name === 'llm') return { async resolveModelInfo() { return { inputModalities: ['image'] } } }
      return undefined
    },
    tools: { register(def) { registered.set(def.name, def) } },
  }
  apply(mockCtx)
  const expected = [
    'storyboard_import', 'storyboard_probe', 'storyboard_frames', 'storyboard_crop',
    'storyboard_shots', 'storyboard_motion', 'storyboard_characters',
    'storyboard_transcribe', 'storyboard_audio', 'storyboard_captions',
    'storyboard_image_set', 'storyboard_deliverable',
  ]
  for (const name of expected) assert.ok(registered.has(name), `missing tool ${name}`)
  pass('registered tools', expected.join(', '))

  const execMock = { agent: { session: { requestHeader: () => ({ config: {} }) } } }
  const options = await registered.get('storyboard_deliverable').execute({ action: 'options' })
  assert.ok(Object.keys(options.presets).length >= 5)
  assert.ok(Object.keys(options.templates).length >= 5)
  assert.ok(Object.keys(options.languages).length === 2)
  assert.ok(options.languages.zh && options.languages.en)
  assert.ok(!options.languages.ja && !options.languages.ko)
  pass('deliverable.options', `${Object.keys(options.presets).length} presets / ${Object.keys(options.templates).length} templates`)

  const shotTool = await registered.get('storyboard_shots').execute({ video, threshold: 0.1, minShotSec: 0.5 }, execMock)
  assert.equal(shotTool.ok, true)
  assert.ok(shotTool.sheet?.attachmentId)
  pass('tool storyboard_shots + attachment', `saved=${saved}`)

  const imgSet = await registered.get('storyboard_image_set').execute({ images: [frames.frames[0].path, frames.frames[1].path] }, execMock)
  assert.equal(imgSet.ok, true)
  assert.ok(imgSet.sheet?.attachmentId)
  pass('tool storyboard_image_set', `${imgSet.count} images`)

  const exportTool = await registered.get('storyboard_deliverable').execute({ storyboard, format: 'markdown' })
  assert.equal(exportTool.ok, true)
  assert.ok(exportTool.content.includes('测试分镜'))
  pass('tool storyboard_deliverable.export', exportTool.path)

  const completeTool = await registered.get('storyboard_deliverable').execute({ action: 'complete', storyboard }, execMock)
  assert.equal(completeTool.ok, true)
  assert.ok(completeTool.filename.endsWith('_完整提示词.md'))
  assert.ok(completeTool.content.includes('## 三、逐镜提示词'))
  assert.ok(!completeTool.content.includes('{{'))
  pass('tool storyboard_deliverable.complete', completeTool.filename)

  console.log('\nALL SMOKE TESTS PASSED')
} finally {
  await rm(dir, { recursive: true, force: true }).catch(() => {})
}
