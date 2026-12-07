/**
 * generate/tool.ts 单测：numberArg 非有限数落默认、slotReady、未知 kind、
 * datahome 未注入、上限拒绝、产物路径形状（时间戳-随机6、无 temp/）、
 * 落盘成功才计数（落盘失败不耗额度）、handle.json 形状与 md5、
 * instruction 缺省取 conf、音效旋钮透传、顺手清理、render、synth 失败路径。
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createMediaGenerateTool, type GenerateToolDeps } from '../../src/generate/tool.ts'
import type { GenerateConfig } from '../../src/schema.ts'
import type { LogMethods } from '@fateironist/dsh-base'
import type { EnrollInput, SynthInput } from '../../src/generate/providers/aliyun-audio.ts'

const FIXED_NOW = new Date('2026-11-19T10:20:30') // 本地时间戳由 stampOf 本地时区格式化

function generateConfig(patch?: { caps?: { image: number, video: number, audio: number }, slot?: (aliyun: Record<string, unknown>) => Record<string, unknown> }): GenerateConfig {
  const base = {
    enabled: true,
    model: 'qwen-audio-3.1-tts-plus',
    baseUrl: 'wss://fake.invalid/ws',
    enrollBaseUrl: 'https://fake-enroll.invalid',
    apiKey: 'SECRET-KEY-7f6e5d',
    instruction: '默认语气：平稳',
    preprocess: true,
    volumeNormalization: true,
    maxPromptAudioLength: 30,
    retentionDays: 7,
  }
  const aliyun = { ...base, ...(patch?.slot?.(base) ?? {}) }
  return {
    caps: patch?.caps ?? { image: 20, video: 3, audio: 20 },
    audio: { provider: 'aliyun', aliyun: aliyun as never },
  }
}

const logEntries: Array<{ level: string, fields: Record<string, unknown> }> = []
const logger: LogMethods = {
  error: (f) => logEntries.push({ level: 'error', fields: f as Record<string, unknown> }),
  warn: (f) => logEntries.push({ level: 'warn', fields: f as Record<string, unknown> }),
  info: (f) => logEntries.push({ level: 'info', fields: f as Record<string, unknown> }),
  debug: (f) => logEntries.push({ level: 'debug', fields: f as Record<string, unknown> }),
}

let dataHome: string
let voiceDir: string
let synthCalls: SynthInput[]
let enrollCalls: EnrollInput[]
let deps: GenerateToolDeps

beforeEach(() => {
  logEntries.length = 0
  synthCalls = []
  enrollCalls = []
  dataHome = mkdtempSync(join(tmpdir(), 'dsh-media-generate-tool-'))
  voiceDir = join(dataHome, 'media', 'generate', 'voice', 'tone', 'tester')
  mkdirSync(voiceDir, { recursive: true })
  writeFileSync(join(voiceDir, 'src.wav'), Buffer.from([0x52, 0x49]))
  writeFileSync(join(voiceDir, 'handle.json'), JSON.stringify({
    voiceId: null,
    targetModel: null,
    language: 'ja',
    durationMs: null,
    description: 'tester',
    referencePrompt: '',
    referenceRate: 1.0,
    referencePitch: 1.0,
    referenceVolume: 50,
  }))
  deps = {
    dataHome: () => dataHome,
    now: () => FIXED_NOW,
    synth: async (input) => { synthCalls.push(input); return new Uint8Array([0xFF, 0xFB, 0x90, 0x00]) },
    enrollVoice: async (input) => { enrollCalls.push(input); return { voiceId: `voice-${enrollCalls.length}`, targetModel: input.targetModel, language: 'zh', durationMs: 12345 } },
  }
})

afterEach(() => {
  vi.unstubAllGlobals()
})

const execCtx = {} as never
const capsFile = (): string => join(dataHome, 'media', 'generate', 'meta.json')
const readCaps = (): { date: string, image: number, audio: number, video: number } =>
  JSON.parse(readFileSync(capsFile(), 'utf8'))

describe('media_generate — 入参校验与槽判定', () => {
  it('未知 kind（image/video 扩展位）→ 可读错误', async () => {
    const tool = createMediaGenerateTool(() => generateConfig(), logger, deps)
    const r = await tool.execute({ kind: 'image', voice: 'tester', language: 'ja', text: 'x' }, execCtx) as { ok: boolean, text: string }
    expect(r.ok).toBe(false)
    expect(r.text).toBe('该类型不支持生成：image（当前仅 audio）。')
    expect(logEntries.some((e) => e.fields.reason === 'unknown-kind')).toBe(true)
  })

  it('language 与句柄不一致 → 可读错误', async () => {
    const tool = createMediaGenerateTool(() => generateConfig(), logger, deps)
    const r = await tool.execute({ kind: 'audio', voice: 'tester', language: 'zh', text: 'x' }, execCtx) as { ok: boolean, text: string }
    expect(r.ok).toBe(false)
    expect(r.text).toContain('language=zh')
    expect(r.text).toContain('language=ja')
  })

  it('句柄缺失 → 可读错误，不自动创建', async () => {
    rmSync(join(voiceDir, 'handle.json'))
    const tool = createMediaGenerateTool(() => generateConfig(), logger, deps)
    const r = await tool.execute({ kind: 'audio', voice: 'tester', language: 'ja', text: 'x' }, execCtx) as { ok: boolean, text: string }
    expect(r.ok).toBe(false)
    expect(r.text).toContain('音色句柄不存在')
  })

  it('调用 model 与句柄 targetModel 不一致 → 可读错误', async () => {
    const path = join(voiceDir, 'handle.json')
    const handle = JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>
    writeFileSync(path, JSON.stringify({ ...handle, targetModel: 'legacy-model' }))
    const tool = createMediaGenerateTool(() => generateConfig(), logger, deps)
    const r = await tool.execute({ kind: 'audio', voice: 'tester', language: 'ja', model: 'qwen-audio-3.1-tts-plus', text: 'x' }, execCtx) as { ok: boolean, text: string }
    expect(r.ok).toBe(false)
    expect(r.text).toContain('model=qwen-audio-3.1-tts-plus')
    expect(r.text).toContain('targetModel=legacy-model')
  })

  it('参数缺省时用句柄参考值（prompt/rate/pitch/volume）', async () => {
    const path = join(voiceDir, 'handle.json')
    const handle = JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>
    writeFileSync(path, JSON.stringify({
      ...handle,
      referencePrompt: '参考提示词',
      referenceRate: 0.8,
      referencePitch: 0.9,
      referenceVolume: 40,
    }))
    const tool = createMediaGenerateTool(() => generateConfig(), logger, deps)
    const r = await tool.execute({ kind: 'audio', voice: 'tester', language: 'ja', text: 'x' }, execCtx) as { ok: boolean }
    expect(r.ok).toBe(true)
    expect(synthCalls[0]!.instruction).toBe('参考提示词')
    expect(synthCalls[0]!.rate).toBe(0.8)
    expect(synthCalls[0]!.pitch).toBe(0.9)
    expect(synthCalls[0]!.volume).toBe(40)
  })

  it('datahome 未注入 → 内部错误', async () => {
    const tool = createMediaGenerateTool(() => generateConfig(), logger, { synth: deps.synth })
    const r = await tool.execute({ kind: 'audio', voice: 'tester', language: 'ja', text: 'x' }, execCtx) as { ok: boolean, text: string }
    expect(r.ok).toBe(false)
    expect(r.text).toContain('datahome 未注入')
  })

  it('达到日上限 → 拒绝并给调整 conf 的建议', async () => {
    mkdirSync(join(dataHome, 'media', 'generate'), { recursive: true })
    writeFileSync(capsFile(), JSON.stringify({ date: FIXED_NOW.toISOString().slice(0, 10), image: 0, audio: 20, video: 0 }))
    const tool = createMediaGenerateTool(() => generateConfig(), logger, deps)
    const r = await tool.execute({ kind: 'audio', voice: 'tester', language: 'ja', text: 'x' }, execCtx) as { ok: boolean, text: string }
    expect(r.ok).toBe(false)
    expect(r.text).toContain('今日 audio 生成次数达到上限（20 次/日）')
    expect(r.text).toContain('media.generate.caps.audio')
    expect(logEntries.some((e) => e.fields.reason === 'cap-reached')).toBe(true)
  })

  it('恰等于上限拒绝；上限-1 仍可通过', async () => {
    mkdirSync(join(dataHome, 'media', 'generate'), { recursive: true })
    const today = FIXED_NOW.toISOString().slice(0, 10)
    writeFileSync(capsFile(), JSON.stringify({ date: today, image: 0, audio: 19, video: 0 }))
    const tool = createMediaGenerateTool(() => generateConfig(), logger, deps)
    const r = await tool.execute({ kind: 'audio', voice: 'tester', language: 'ja', text: 'x' }, execCtx) as { ok: boolean }
    expect(r.ok).toBe(true)
  })

  it('槽 enabled 关 → 未配齐错误（含补素材提示）', async () => {
    const cfg = generateConfig()
    const patched: GenerateConfig = { ...cfg, audio: { provider: 'aliyun', aliyun: { ...cfg.audio.aliyun, enabled: false } } }
    const tool = createMediaGenerateTool(() => patched, logger, deps)
    const r = await tool.execute({ kind: 'audio', voice: 'tester', language: 'ja', text: 'x' }, execCtx) as { ok: boolean, text: string }
    expect(r.ok).toBe(false)
    expect(r.text).toContain('未启用或配置未配齐')
    expect(r.text).toContain('media.generate.audio.aliyun')
    expect(logEntries.some((e) => e.fields.reason === 'not-configured')).toBe(true)
  })

  it('baseUrl/enrollBaseUrl/apiKey 任一为空 → 未配齐', async () => {
    for (const key of ['baseUrl', 'enrollBaseUrl', 'apiKey'] as const) {
      logEntries.length = 0
      const cfg = generateConfig()
      const patched: GenerateConfig = { ...cfg, audio: { provider: 'aliyun', aliyun: { ...cfg.audio.aliyun, [key]: '' } } }
      const tool = createMediaGenerateTool(() => patched, logger, deps)
      const r = await tool.execute({ kind: 'audio', voice: 'tester', language: 'ja', text: 'x' }, execCtx) as { ok: boolean }
      expect(r.ok).toBe(false)
    }
  })
})

describe('media_generate — 成功主链路', () => {
  it('产物路径形状：<datahome>/media/generate/audio/<yyyyMMdd-HHmmss>-<随机6>/，无 temp/', async () => {
    const tool = createMediaGenerateTool(() => generateConfig(), logger, deps)
    const r = await tool.execute({ kind: 'audio', voice: 'tester', language: 'ja', text: '你好' }, execCtx) as { ok: boolean, path?: string }
    expect(r.ok).toBe(true)
    expect(r.path).toMatch(/media[\\/]generate[\\/]audio[\\/]\d{8}-\d{6}-[0-9a-z]{6}$/)
    expect(r.path).not.toContain('temp')
    expect(existsSync(r.path!)).toBe(true)
    expect(readdirSync(r.path!).sort()).toEqual(['gen.mp3', 'handle.json'])
  })

  it('handle.json 形状：主题=首行截断、detail=全文、md5、时长、apiKey 绝不进句柄', async () => {
    const tool = createMediaGenerateTool(() => generateConfig(), logger, deps)
    const r = await tool.execute({ kind: 'audio', voice: 'tester', language: 'ja', text: '第一行主题\n第二行详情' }, execCtx) as { ok: boolean, path?: string }
    const handle = JSON.parse(readFileSync(join(r.path!, 'handle.json'), 'utf8'))
    expect(handle.kind).toBe('audio')
    expect(handle.vendor).toBe('aliyun')
    expect(handle.model).toBe('qwen-audio-3.1-tts-plus')
    expect(handle.voice).toBe('tester')
    expect(handle.instruction).toBe('默认语气：平稳') // conf 缺省
    expect(handle.subject).toBe('第一行主题')
    expect(handle.detail).toBe('第一行主题\n第二行详情')
    expect(handle.file).toBe('gen.mp3')
    expect(handle.fileSize).toBe(4)
    expect(handle.md5).toMatch(/^[0-9a-f]{32}$/)
    expect(handle.durationMs).toBe(Math.round(1152 / 44100 * 1000)) // mp3 帧头解析（0xFF 0xFB 0x90 单帧）
    expect(handle.createdAt).toBe(FIXED_NOW.toISOString())
    const raw = readFileSync(join(r.path!, 'handle.json'), 'utf8')
    expect(raw).not.toContain('SECRET-KEY')
  })

  it('落盘成功才 +1（caps 从 0 → 1）；instruction 入参覆盖 conf', async () => {
    const tool = createMediaGenerateTool(() => generateConfig(), logger, deps)
    await tool.execute({ kind: 'audio', voice: 'tester', language: 'ja', text: 'x', instruction: '开心的语气' }, execCtx)
    expect(readCaps().audio).toBe(1)
    expect(synthCalls[0]!.instruction).toBe('开心的语气')
    expect(logEntries.some((e) => e.fields.event === 'media.generate.done')).toBe(true)
  })

  it('音效旋钮：正常有限值透传；异常类型在 defineTool 参数校验层被拒（到不了 numberArg）', async () => {
    const tool = createMediaGenerateTool(() => generateConfig(), logger, deps)
    // 合法有限值 → 原样进 synth
    await tool.execute({ kind: 'audio', voice: 'tester', language: 'ja', text: 'x', rate: 1.5, volume: 80, pitch: 0.8 }, execCtx)
    expect(synthCalls[0]!.rate).toBe(1.5)
    expect(synthCalls[0]!.volume).toBe(80)
    expect(synthCalls[0]!.pitch).toBe(0.8)
    // agent 乱传（字符串/NaN/Infinity）→ defineTool 校验先抛 ToolArgsError，进不了 execute
    await expect(tool.execute({ kind: 'audio', voice: 'tester', language: 'ja', text: 'x', rate: 'fast' } as never, execCtx))
      .rejects.toThrowError(/"rate" must be a number/)
    await expect(tool.execute({ kind: 'audio', voice: 'tester', language: 'ja', text: 'x', volume: NaN }, execCtx))
      .rejects.toThrowError(/"volume" must be a finite JSON number/)
    await expect(tool.execute({ kind: 'audio', voice: 'tester', language: 'ja', text: 'x', pitch: Infinity }, execCtx))
      .rejects.toThrowError(/"pitch" must be a finite JSON number/)
    // numberArg 的 fallback 分支是校验层之外的纵深防御，工具边界不可达（见报告未覆盖清单）
  })

  it('第二次调用复用句柄（不再复刻）；enroll 只发生一次', async () => {
    const tool = createMediaGenerateTool(() => generateConfig(), logger, deps)
    await tool.execute({ kind: 'audio', voice: 'tester', language: 'ja', text: '一' }, execCtx)
    await tool.execute({ kind: 'audio', voice: 'tester', language: 'ja', text: '二' }, execCtx)
    expect(enrollCalls).toHaveLength(1)
    expect(readCaps().audio).toBe(2)
    expect(synthCalls[1]!.voiceId).toBe('voice-1') // 复用首个 voiceId
  })

  it('synth 失败 → ok=false，不计数', async () => {
    const failDeps: GenerateToolDeps = { ...deps, synth: async () => { throw new Error('合成炸了') } }
    const tool = createMediaGenerateTool(() => generateConfig(), logger, failDeps)
    const r = await tool.execute({ kind: 'audio', voice: 'tester', language: 'ja', text: 'x' }, execCtx) as { ok: boolean, text: string }
    expect(r.ok).toBe(false)
    // synth 错误经实现内 classify 包装（未分类 → 「合成失败（未分类错误）」）
    expect(r.text).toBe('媒体生成失败：合成失败（未分类错误）：合成炸了')
    expect(logEntries.some((e) => e.fields.event === 'media.generate.failed')).toBe(true)
    expect(existsSync(capsFile())).toBe(false) // 未计数
  })

  it('落盘失败 → ok=false 且不耗日额度（计数文件不存在）', async () => {
    // 让 media/generate/audio 成为已存在的文件 → mkdirSync 抛 ENOTDIR
    mkdirSync(join(dataHome, 'media', 'generate'), { recursive: true })
    writeFileSync(join(dataHome, 'media', 'generate', 'audio'), 'occupied')
    const tool = createMediaGenerateTool(() => generateConfig(), logger, deps)
    const r = await tool.execute({ kind: 'audio', voice: 'tester', language: 'ja', text: 'x' }, execCtx) as { ok: boolean, text: string }
    expect(r.ok).toBe(false)
    expect(r.text).toContain('媒体生成失败：')
    expect(existsSync(capsFile())).toBe(false) // 落盘失败不 +1（闸口 2 拍板）
  })

  it('计数写失败不阻断结果（meta.json 被目录占位）', async () => {
    mkdirSync(join(dataHome, 'media', 'generate', 'meta.json'), { recursive: true })
    const tool = createMediaGenerateTool(() => generateConfig(), logger, deps)
    const r = await tool.execute({ kind: 'audio', voice: 'tester', language: 'ja', text: 'x' }, execCtx) as { ok: boolean, path?: string }
    expect(r.ok).toBe(true) // 结果照常返回
    expect(existsSync(r.path!)).toBe(true)
  })

  it('生成后顺手清理：过期产物文件夹滚删、当日保留', async () => {
    const tool = createMediaGenerateTool(() => generateConfig(), logger, deps)
    const oldFolder = join(dataHome, 'media', 'generate', 'audio', '20200101-000000-abc123')
    mkdirSync(oldFolder, { recursive: true })
    const past = new Date(FIXED_NOW.getTime() - 10 * 86_400_000)
    utimesSync(oldFolder, past, past)
    const r = await tool.execute({ kind: 'audio', voice: 'tester', language: 'ja', text: 'x' }, execCtx) as { ok: boolean, path?: string }
    expect(r.ok).toBe(true)
    expect(existsSync(oldFolder)).toBe(false)
    expect(existsSync(r.path!)).toBe(true) // 新产物保留
  })

  it('handle 时长：非 mp3 字节 → durationMs null', async () => {
    const nonMp3Deps: GenerateToolDeps = { ...deps, synth: async () => new Uint8Array([1, 2, 3]) }
    const tool = createMediaGenerateTool(() => generateConfig(), logger, nonMp3Deps)
    const r = await tool.execute({ kind: 'audio', voice: 'tester', language: 'ja', text: 'x' }, execCtx) as { ok: boolean, path?: string }
    const handle = JSON.parse(readFileSync(join(r.path!, 'handle.json'), 'utf8'))
    expect(handle.durationMs).toBeNull()
  })
})

describe('media_generate — render', () => {
  it('成功：ok + 产物文件夹 + 产物文件路径', async () => {
    const tool = createMediaGenerateTool(() => generateConfig(), logger, deps)
    const value = { ok: true, path: '/dh/media/generate/audio/20261119-102030-a1b2c3' }
    const text = (tool.output.render({ kind: 'audio' }, value as never)[0] as { text: string }).text
    expect(text).toBe('ok\n产物文件夹：/dh/media/generate/audio/20261119-102030-a1b2c3\n'
      + '产物文件：/dh/media/generate/audio/20261119-102030-a1b2c3/gen.mp3')
  })

  it('成功但 kind 缺省 → 默认 gen.mp3', () => {
    const tool = createMediaGenerateTool(() => generateConfig(), logger, deps)
    const text = (tool.output.render({}, { ok: true, path: '/p' } as never)[0] as { text: string }).text
    expect(text).toContain('gen.mp3')
  })

  it('失败：回退 text / JSON', () => {
    const tool = createMediaGenerateTool(() => generateConfig(), logger, deps)
    expect((tool.output.render({}, { ok: false, text: '失败原因' } as never)[0] as { text: string }).text).toBe('失败原因')
    expect(JSON.parse(String((tool.output.render({}, { ok: false } as never)[0] as { text: string }).text))).toEqual({ ok: false })
  })
})

describe('media_generate — 集成：复刻注入口的请求形状', () => {
  it('enrollVoice 收到 enrollBaseUrl/apiKey/targetModel/audioDataUri 四要素', async () => {
    const tool = createMediaGenerateTool(() => generateConfig(), logger, deps)
    await tool.execute({ kind: 'audio', voice: 'tester', language: 'ja', text: 'x' }, execCtx)
    expect(enrollCalls[0]!.enrollBaseUrl).toBe('https://fake-enroll.invalid')
    expect(enrollCalls[0]!.apiKey).toBe('SECRET-KEY-7f6e5d')
    expect(enrollCalls[0]!.targetModel).toBe('qwen-audio-3.1-tts-plus')
    expect(enrollCalls[0]!.audioDataUri).toBe(`data:audio/wav;base64,${Buffer.from([0x52, 0x49]).toString('base64')}`)
  })
})
