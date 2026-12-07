/**
 * e2e 阶段①：media_generate 合法全链路。
 * 覆盖 prime 设计节：
 *  - line 30  产物落盘 <datahome>/media/generate/<kind>/<时间戳-6位随机>/（无 temp/），
 *             handle.json 句柄字段齐全（主题/内容/md5/大小/时长），按日期滚动清理
 *  - line 31  日限额：meta.json 只记一天 {date,image,audio,video}，成功才 +1，
 *             日期非当天重写清零后再判
 *  - line 32  音色资产 voice/tone/<文件夹>/ 源文件 + 句柄（语言/时长/音色 id）
 *  - line 33  七步主路径：无句柄 → 复刻建音色写句柄；有句柄 voiceId 直接复用不再复刻
 *  - line 58  audio 时长走 mp3 帧头真实解析（假 synth 返回合法帧字节）
 */
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, readdirSync, utimesSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { createMediaGenerateTool, type GenerateToolDeps } from '../../src/generate/tool.ts'
import type { EnrollInput, SynthInput } from '../../src/generate/providers/aliyun-audio.ts'
import {
  buildMp3, cleanupDataHome, generateConfig, IDENT, makeDataHome, makeLogger, writeVoiceHandle,
  type LogEntry,
} from './helpers.ts'

const dataHome = makeDataHome()
afterAll(() => cleanupDataHome(dataHome))
const logs: LogEntry[] = []
const logger = makeLogger(logs)
const execCtx = {} as never

// 固定时钟：产物文件夹时间戳与 caps 日期可断言
const NOW = new Date('2026-11-19T12:34:56.789Z')
const TODAY = NOW.toISOString().slice(0, 10)

// 合法合成产物字节：10 帧 MPEG1 L3 128k/44.1k → 261ms
const MP3 = buildMp3({ version: 1, frames: 10 })

const enrollCalls: EnrollInput[] = []
const synthCalls: SynthInput[] = []
const deps: GenerateToolDeps = {
  dataHome: () => dataHome,
  now: () => NOW,
  enrollVoice: async (input) => {
    enrollCalls.push(input)
    return { voiceId: `${IDENT}-voice-001`, targetModel: input.targetModel, language: 'zh', durationMs: 15_000 }
  },
  synth: async (input) => {
    synthCalls.push(input)
    return MP3.bytes
  },
}

// 音色资产：voice/tone/PDT-tester/ 源音频（无 handle.json → 首调触发复刻）
const voiceFolder = join(dataHome, 'media', 'generate', 'voice', 'tone', `${IDENT}-tester`)
mkdirSync(voiceFolder, { recursive: true })
writeFileSync(join(voiceFolder, 'src.wav'), Buffer.from([0x52, 0x49, 0x46, 0x46, 1, 2, 3]))
writeVoiceHandle(voiceFolder)

const capsFile = join(dataHome, 'media', 'generate', 'meta.json')

describe('media_generate · 音色七步主路径（设计 line 32/33）', () => {
  it('首次生成：无句柄 → 复刻建音色 → 句柄落盘 → 合成 → 产物落盘 → 计数 +1', async () => {
    const tool = createMediaGenerateTool(() => generateConfig(), logger, deps)
    const res = await tool.execute({ kind: 'audio', voice: `${IDENT}-tester`, language: 'ja', text: `你好世界\n第二行（${IDENT}）` }, execCtx) as { ok: boolean, path?: string }

    // ① 接口返回
    expect(res.ok).toBe(true)
    expect(typeof res.path).toBe('string')

    // ② 复刻只发生一次，入参来自 conf + 源音频 data URI
    expect(enrollCalls).toHaveLength(1)
    expect(enrollCalls[0]!.targetModel).toBe('qwen-audio-3.1-tts-plus')
    expect(enrollCalls[0]!.enrollBaseUrl).toBe('https://fake-enroll.invalid')
    expect(enrollCalls[0]!.apiKey).toContain(IDENT)
    expect(enrollCalls[0]!.audioDataUri.startsWith('data:audio/wav;base64,')).toBe(true)

    // ③ 音色句柄落盘：字段齐全、绑死 targetModel、不含 apiKey
    const voiceHandle = JSON.parse(readFileSync(join(voiceFolder, 'handle.json'), 'utf8'))
    expect(voiceHandle).toMatchObject({
      voiceId: `${IDENT}-voice-001`,
      targetModel: 'qwen-audio-3.1-tts-plus',
      language: 'ja',
      durationMs: null,
      referenceRate: 1.0,
      referencePitch: 1.0,
      referenceVolume: 50,
    })
    expect(readFileSync(join(voiceFolder, 'handle.json'), 'utf8')).not.toContain('SECRET')

    // ④ 合成入参：voiceId 走复刻结果，instruction 落 conf 默认，音效旋钮落默认
    expect(synthCalls).toHaveLength(1)
    expect(synthCalls[0]!).toMatchObject({
      voiceId: `${IDENT}-voice-001`,
      model: 'qwen-audio-3.1-tts-plus',
      instruction: '默认语气：平稳',
      rate: 1.0,
      volume: 50,
      pitch: 1.0,
      text: `你好世界\n第二行（${IDENT}）`,
    })

    // ⑤ 产物落盘形状（line 30）：无 temp/、时间戳-随机6、gen.mp3 + handle.json
    const folder = res.path!
    expect(folder).toMatch(new RegExp(`media[\\\\/]generate[\\\\/]audio[\\\\/]\\d{8}-\\d{6}-[0-9a-z]{6}$`))
    expect(folder.includes('temp')).toBe(false)
    expect(readdirSync(folder).sort()).toEqual(['gen.mp3', 'handle.json'])

    // ⑥ 产物句柄字段齐全；durationMs = mp3 帧头真实解析值；md5/大小与字节一致
    const product = JSON.parse(readFileSync(join(folder, 'handle.json'), 'utf8'))
    expect(product).toMatchObject({
      kind: 'audio',
      vendor: 'aliyun',
      model: 'qwen-audio-3.1-tts-plus',
      voice: `${IDENT}-tester`,
      instruction: '默认语气：平稳',
      subject: '你好世界',
      detail: `你好世界\n第二行（${IDENT}）`,
      file: 'gen.mp3',
      fileSize: MP3.bytes.length,
      durationMs: MP3.expectedMs,
      createdAt: NOW.toISOString(),
    })
    expect(product.durationMs).toBe(261) // 10 × 1152/44100s，真实帧解析值
    expect(product.md5).toBe(createHash('md5').update(MP3.bytes).digest('hex'))
    expect(readFileSync(join(folder, 'gen.mp3'))).toEqual(Buffer.from(MP3.bytes))

    // ⑦ caps 计数：成功才 +1，meta.json 四字段齐全
    expect(JSON.parse(readFileSync(capsFile, 'utf8'))).toEqual({ date: TODAY, image: 0, audio: 1, video: 0 })
  })

  it('二次生成：句柄已有 voiceId → 直接复用不再复刻；产物不复用（新文件夹）', async () => {
    const tool = createMediaGenerateTool(() => generateConfig(), logger, deps)
    const res = await tool.execute({ kind: 'audio', voice: `${IDENT}-tester`, language: 'ja', text: '第二段文本' }, execCtx) as { ok: boolean, path?: string }
    expect(res.ok).toBe(true)

    // 复刻仍只调一次（首调用例已刻过）；合成 voiceId 复用句柄值
    expect(enrollCalls).toHaveLength(1)
    expect(synthCalls).toHaveLength(2)
    expect(synthCalls[1]!.voiceId).toBe(`${IDENT}-voice-001`)

    // 产物不复用：新随机串文件夹，两个产物并存
    const audioRoot = join(dataHome, 'media', 'generate', 'audio')
    const folders = readdirSync(audioRoot)
    expect(folders).toHaveLength(2)
    expect(folders[0]).not.toBe(folders[1])

    // 计数 1 → 2
    expect(JSON.parse(readFileSync(capsFile, 'utf8'))).toEqual({ date: TODAY, image: 0, audio: 2, video: 0 })
  })

  it('语气/音效入参合法透传：instruction 覆盖 conf 默认，rate/volume/pitch 直达 synth', async () => {
    const tool = createMediaGenerateTool(() => generateConfig(), logger, deps)
    await tool.execute({ kind: 'audio', voice: `${IDENT}-tester`, language: 'ja', text: '旋钮测试', instruction: '兴奋的语气', rate: 1.5, volume: 80, pitch: 0.8 }, execCtx)
    const last = synthCalls.at(-1)!
    expect(last.instruction).toBe('兴奋的语气')
    expect(last.rate).toBe(1.5)
    expect(last.volume).toBe(80)
    expect(last.pitch).toBe(0.8)
    // 产物句柄记生效后的 instruction
    const folder = (await tool.execute({ kind: 'audio', voice: `${IDENT}-tester`, language: 'ja', text: 'x' }, execCtx)) as { path: string }
    const product = JSON.parse(readFileSync(join(folder.path, 'handle.json'), 'utf8'))
    expect(product.instruction).toBe('默认语气：平稳')
  })

  it('日限额滚动：meta.json 日期为昨天 → 清零后再计数（设计 line 31）', async () => {
    writeFileSync(capsFile, JSON.stringify({ date: '2026-11-18', image: 20, audio: 20, video: 3 }))
    const tool = createMediaGenerateTool(() => generateConfig(), logger, deps)
    const res = await tool.execute({ kind: 'audio', voice: `${IDENT}-tester`, language: 'ja', text: '新一天的第一次' }, execCtx) as { ok: boolean }
    expect(res.ok).toBe(true)
    // 昨天的额度不继承：清零后本次 +1
    expect(JSON.parse(readFileSync(capsFile, 'utf8'))).toEqual({ date: TODAY, image: 0, audio: 1, video: 0 })
  })

  it('产物按日期滚动清理：生成完成顺手删掉超保留期的旧产物，新产物保留（设计 line 30）', async () => {
    const audioRoot = join(dataHome, 'media', 'generate', 'audio')
    const stale = join(audioRoot, '20261101-000000-stale1')
    mkdirSync(stale, { recursive: true })
    writeFileSync(join(stale, 'gen.mp3'), Buffer.from([9]))
    const eightDaysAgo = new Date(NOW.getTime() - 8 * 86_400_000)
    utimesSync(stale, eightDaysAgo, eightDaysAgo)
    const before = readdirSync(audioRoot).length

    const tool = createMediaGenerateTool(() => generateConfig(), logger, deps)
    const res = await tool.execute({ kind: 'audio', voice: `${IDENT}-tester`, language: 'ja', text: '触发顺手清理' }, execCtx) as { ok: boolean }
    expect(res.ok).toBe(true)
    expect(existsSync(stale)).toBe(false)
    expect(readdirSync(audioRoot).length).toBe(before) // 删 1 个旧 + 新增 1 个
  })

  it('render 输出合法路径：ok 给产物文件路径，fail 给原因文本', async () => {
    const tool = createMediaGenerateTool(() => generateConfig(), logger, deps)
    const okRendered = tool.output.render({ kind: 'audio' }, { ok: true, path: `/x/media/generate/audio/${TODAY.replaceAll('-', '')}-120000-abc123` } as never) as Array<{ type: string, text: string }>
    expect(okRendered[0]!.text).toContain('产物文件夹：')
    expect(okRendered[0]!.text).toContain('产物文件：')
    expect(okRendered[0]!.text).toContain('gen.mp3')

    const failRendered = tool.output.render({ kind: 'audio' }, { ok: false, text: '失败原因样例' } as never) as Array<{ type: string, text: string }>
    expect(failRendered[0]!.text).toBe('失败原因样例')
  })
})

describe('收口 · 日志巡检', () => {
  it('阶段①全程零 error、零 warn', () => {
    const bad = logs.filter((e) => e.level === 'error' || e.level === 'warn')
    expect(bad).toEqual([])
  })
})
