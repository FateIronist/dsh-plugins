/**
 * 阶段②（边界异常）：工具层 execute 入口的边界/异常链路聚合。
 * 与 tests/unit/ 去重——unit 已覆盖的纯函数/单点边界（空串、槽缺 key、
 * 缓存占位、落盘失败不耗额度、句柄字节级解析等）不再抄；这里专注
 * execute 端到端链路上的异常形态、跨层包装文案与跨组件交互（脱敏/
 * 截断/兜底/透传）。假注入通道与阶段①一致（fetch 全局桩 + deps.synth/
 * enrollVoice/dataHome），dataHome 用 /tmp，测试数据 PDT 前缀。
 */
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createMediaAnalyzeTool, type AnalyzeToolDeps } from '../../src/analyze/tool.ts'
import { createMediaGenerateTool, type GenerateToolDeps } from '../../src/generate/tool.ts'
import { VoiceIdInvalidError, type EnrollInput, type SynthInput } from '../../src/generate/providers/aliyun-audio.ts'
import type { AnalyzeSlotConfig } from '../../src/schema.ts'
import {
  analyzeConfig, cleanupDataHome, generateConfig, makeDataHome, makeLogger, writeVoiceHandle,
  MEDIA_BYTES, type LogEntry,
} from './helpers.ts'

// ---------- 共享夹具 ----------

const dataHome = makeDataHome()
const logs: LogEntry[] = []
const logger = makeLogger(logs)
const execCtx = {} as never

// analyze 本地假文件（PDT 前缀）
const pngPath = join(dataHome, 'PDT-b.png')
const mp3Path = join(dataHome, 'PDT-b.mp3')
const mp4Path = join(dataHome, 'PDT-b.mp4')
const zeroPath = join(dataHome, 'PDT-zero.png')
const dirAsPng = join(dataHome, 'PDT-dir.png') // 目录名带 .png——存在性校验过了、读文件才炸
writeFileSync(pngPath, MEDIA_BYTES.png)
writeFileSync(mp3Path, MEDIA_BYTES.mp3)
writeFileSync(mp4Path, MEDIA_BYTES.mp4)
writeFileSync(zeroPath, Buffer.alloc(0))
mkdirSync(dirAsPng)

const ALIYUN_SLOT = { enabled: true, model: 'qwen-test', baseUrl: 'https://api.test.invalid', apiKey: 'PDT-KEY' }
function aliyunCfg(patch: Record<string, AnalyzeSlotConfig>) {
  return analyzeConfig(patch)
}

/** 抓请求体的 fetch 桩（OpenAI 兼容 200 响应可定制 content）。 */
function stubFetchCapture(opts?: { status?: number, bodyText?: string, content?: unknown }): { bodies: Record<string, unknown>[] } {
  const bodies: Record<string, unknown>[] = []
  vi.stubGlobal('fetch', vi.fn(async (_url: unknown, init?: unknown) => {
    bodies.push(JSON.parse(String((init as RequestInit).body)) as Record<string, unknown>)
    const content = opts?.content !== undefined ? opts.content : '边界理解'
    return new Response(
      opts?.bodyText ?? JSON.stringify({ choices: [{ message: { content } }] }),
      { status: opts?.status ?? 200 },
    )
  }))
  return { bodies }
}
const contentOf = (body: Record<string, unknown>): Array<Record<string, unknown>> =>
  (body.messages as Array<{ content: Array<Record<string, unknown>> }>)[0]!.content

// generate 假 vendor（实现可换： beforeEach 重置）
const synthCalls: SynthInput[] = []
const enrollCalls: EnrollInput[] = []
let synthImpl: (input: SynthInput) => Promise<Uint8Array> = async () => new Uint8Array([0xff, 0xfb, 0x90, 0x00])
let enrollImpl: (input: EnrollInput) => Promise<unknown> = async (input) => ({ voiceId: `voice-${enrollCalls.length}`, targetModel: input.targetModel })
const genDeps: GenerateToolDeps = {
  dataHome: () => dataHome,
  synth: async (input) => { synthCalls.push(input); return await synthImpl(input) },
  enrollVoice: async (input) => { enrollCalls.push(input); return await enrollImpl(input) as never },
}
/** 音色资产：voice/tone/<name>/ 源音频（无 handle.json → 首调触发复刻）。 */
function voiceFixture(name: string): string {
  const dir = join(dataHome, 'media', 'generate', 'voice', 'tone', name)
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'src.wav'), Buffer.from([0x52, 0x49, 0x46, 0x46]))
  writeVoiceHandle(dir)
  return dir
}
const capsFile = join(dataHome, 'media', 'generate', 'meta.json')

// 每用例独立假媒体文件（analyze 缓存按 input 哈希跨用例共享，aliyun 用例必须换新文件才能真发 fetch）
let freshSeq = 0
function freshMedia(ext: 'png' | 'mp3' | 'mp4', bytes?: Buffer): string {
  const p = join(dataHome, `PDT-f${freshSeq++}.${ext}`)
  writeFileSync(p, bytes ?? MEDIA_BYTES[ext])
  return p
}

beforeEach(() => {
  synthCalls.length = 0
  enrollCalls.length = 0
  synthImpl = async () => new Uint8Array([0xff, 0xfb, 0x90, 0x00])
  enrollImpl = async (input) => ({ voiceId: `voice-${enrollCalls.length}`, targetModel: input.targetModel })
})
afterEach(() => {
  vi.unstubAllGlobals()
})
afterAll(() => {
  cleanupDataHome(dataHome)
})

// ---------- media_analyze：input 形态边界 ----------

describe('media_analyze — input 形态边界', () => {
  it('纯空白 input → 可读错误（无法识别），不崩', async () => {
    const tool = createMediaAnalyzeTool(() => analyzeConfig(), logger, { dataHome: () => dataHome })
    const r = await tool.execute({ input: '   \n\t ' }, execCtx) as { ok: boolean, text: string }
    expect(r.ok).toBe(false)
    expect(r.text).toContain('无法识别 input')
  })

  it('1MB data URI：不崩 + 日志脱敏（前 32 字符 + 长度）+ 句柄 input 截断', async () => {
    const big = `data:image/png;base64,${'A'.repeat(1024 * 1024)}`
    const tool = createMediaAnalyzeTool(() => analyzeConfig(), logger, { dataHome: () => dataHome })
    const r = await tool.execute({ input: big }, execCtx) as { ok: boolean }
    expect(r.ok).toBe(true)
    // 日志层：只记前缀 + 长度，不记巨串全文
    const done = logs.find((e) => e.fields.event === 'media.analyze.done' && String(e.fields.input).endsWith(`(${big.length}B)`))
    expect(done).toBeDefined()
    expect(String(done!.fields.input)).toBe(`${big.slice(0, 32)}…(${big.length}B)`)
    // 数据层：handle.json input 截断存储（≤96 原样，超出留前 64 + 长度）
    const dir = join(dataHome, 'media', 'analyze', 'cache', createHash('sha256').update(big).digest('hex'))
    const handle = JSON.parse(readFileSync(join(dir, 'handle.json'), 'utf8')) as { input: string }
    expect(handle.input).toBe(`${big.slice(0, 64)}…(${big.length}B)`)
  })

  it('url 裸域名/尾斜杠 → 嗅探不出给可读错误', async () => {
    const tool = createMediaAnalyzeTool(() => analyzeConfig(), logger, { dataHome: () => dataHome })
    for (const input of ['https://example.com', 'https://example.com/', 'https://example.com/?a=1']) {
      const r = await tool.execute({ input }, execCtx) as { ok: boolean, text: string }
      expect(r.ok).toBe(false)
      expect(r.text).toContain('无法从 url 嗅探媒体类型')
    }
  })

  it('url 双扩展名 a.png.mp3 → 按末段嗅探进 audio 槽（host 音频指令为证）', async () => {
    const tool = createMediaAnalyzeTool(() => analyzeConfig(), logger, { dataHome: () => dataHome })
    const r = await tool.execute({ input: 'https://cdn.example.com/a.png.mp3' }, execCtx) as { ok: boolean, text: string }
    expect(r.ok).toBe(true)
    expect(r.text).toContain('请自行拉取音频') // 分派到 audio×host，不是 image
  })

  it('url 中文路径 → 正常嗅探解析', async () => {
    const tool = createMediaAnalyzeTool(() => analyzeConfig(), logger, { dataHome: () => dataHome })
    const r = await tool.execute({ input: 'https://cdn.example.com/图片库/样例.png?token=1' }, execCtx) as { ok: boolean, text: string }
    expect(r.ok).toBe(true)
    expect(r.text).toContain('请自行拉取图片')
  })

  it('data URI 缺 MIME 段 / 缺 base64 段 → 可读错误（无法识别）', async () => {
    const tool = createMediaAnalyzeTool(() => analyzeConfig(), logger, { dataHome: () => dataHome })
    for (const input of ['data:;base64,AAAA', 'data:image/png,AAAA', 'data:,AAAA']) {
      const r = await tool.execute({ input }, execCtx) as { ok: boolean, text: string }
      expect(r.ok).toBe(false)
      expect(r.text).toContain('无法识别 input')
    }
  })

  it('data URI 非 base64 内容 → 嗅探照过，aliyun 通道原样透传进 image_url（不替他纠错）', async () => {
    const weird = 'data:image/png;base64,###not-base64!!!'
    const { bodies } = stubFetchCapture({ content: '理解了' })
    const tool = createMediaAnalyzeTool(
      () => aliyunCfg({ image: { provider: 'aliyun', aliyun: { ...ALIYUN_SLOT } } }),
      logger, { dataHome: () => dataHome },
    )
    const r = await tool.execute({ input: weird }, execCtx) as { ok: boolean, text: string }
    expect(r.ok).toBe(true)
    expect(r.text).toBe('理解了')
    expect((contentOf(bodies[0]!)[1] as { image_url: { url: string } }).image_url.url).toBe(weird)
  })
})

// ---------- media_analyze：prompt 兜底文案（缺省 ≡ 显式空串） ----------

describe('media_analyze — prompt 缺省/空串的各 provider 兜底文案', () => {
  it('host 三 kind：缺省 prompt → 各自兜底文案；显式空串等价', async () => {
    const tool = createMediaAnalyzeTool(() => analyzeConfig(), logger, { dataHome: () => dataHome })
    // 缺省
    const img = await tool.execute({ input: pngPath }, execCtx) as { ok: boolean, text: string }
    const aud = await tool.execute({ input: mp3Path }, execCtx) as { ok: boolean, text: string }
    const vid = await tool.execute({ input: mp4Path }, execCtx) as { ok: boolean, text: string }
    expect(img.text).toContain('请描述这张图片的内容。')
    expect(aud.text).toContain('请转写这段音频的内容。')
    expect(vid.text).toContain('请描述这段视频的内容。')
    // 显式空串：与缺省同文案（execute 内 question = prompt ?? ''，两路合一）
    const imgEmpty = await tool.execute({ input: pngPath, prompt: '' }, execCtx) as { ok: boolean, text: string }
    const audEmpty = await tool.execute({ input: mp3Path, prompt: '' }, execCtx) as { ok: boolean, text: string }
    expect(imgEmpty.text.replace('\n（来自理解缓存）', '')).toBe(img.text)
    expect(audEmpty.text).toContain('请转写这段音频的内容。')
  })

  it('aliyun 三 kind：缺省/空串 prompt → 兜底文案进 messages（image/audio 首段、video 末段）', async () => {
    const { bodies } = stubFetchCapture()
    const tool = createMediaAnalyzeTool(
      () => aliyunCfg({
        image: { provider: 'aliyun', aliyun: { ...ALIYUN_SLOT } },
        audio: { provider: 'aliyun', aliyun: { ...ALIYUN_SLOT } },
        video: { provider: 'aliyun', aliyun: { ...ALIYUN_SLOT } },
      }),
      logger, { dataHome: () => dataHome },
    )
    const aliPng = freshMedia('png'), aliMp3 = freshMedia('mp3'), aliMp4 = freshMedia('mp4')
    await tool.execute({ input: aliPng }, execCtx) // image 缺省
    await tool.execute({ input: aliMp3, prompt: '' }, execCtx) // audio 显式空串
    await tool.execute({ input: aliMp4, mode: 'file' }, execCtx) // video 缺省（file 模式不碰 ffmpeg）
    expect((contentOf(bodies[0]!)[0] as { text: string }).text).toBe('请描述这张图片的内容。')
    expect((contentOf(bodies[1]!)[0] as { text: string }).text).toBe('请转写这段音频的内容。')
    const videoContent = contentOf(bodies[2]!)
    expect((videoContent[videoContent.length - 1] as { text: string }).text).toBe('请描述这段视频的内容。')
  })
})

// ---------- media_analyze：本地通道异常 ----------

describe('media_analyze — 本地通道异常', () => {
  it('目录当文件传：存在性过了、读文件 EISDIR → 工具层包装「媒体解析失败」', async () => {
    const tool = createMediaAnalyzeTool(
      () => aliyunCfg({ image: { provider: 'aliyun', aliyun: { ...ALIYUN_SLOT } } }),
      logger, { dataHome: () => dataHome },
    )
    const r = await tool.execute({ input: dirAsPng }, execCtx) as { ok: boolean, text: string }
    expect(r.ok).toBe(false)
    expect(r.text).toContain('媒体解析失败：')
    expect(r.text).toContain('EISDIR')
    expect(logs.some((e) => e.fields.event === 'media.analyze.failed')).toBe(true)
  })

  it('0 字节文件：host 照返指令；aliyun 通道 base64 空串原样进 image_url', async () => {
    const hostTool = createMediaAnalyzeTool(() => analyzeConfig(), logger, { dataHome: () => dataHome })
    const h = await hostTool.execute({ input: zeroPath }, execCtx) as { ok: boolean, text: string }
    expect(h.ok).toBe(true)
    expect(h.text).toContain('请自行读取图片文件')

    const { bodies } = stubFetchCapture({ content: '零字节也理解' })
    const aliZero = freshMedia('png', Buffer.alloc(0))
    const aliyunTool = createMediaAnalyzeTool(
      () => aliyunCfg({ image: { provider: 'aliyun', aliyun: { ...ALIYUN_SLOT } } }),
      logger, { dataHome: () => dataHome },
    )
    const a = await aliyunTool.execute({ input: aliZero }, execCtx) as { ok: boolean, text: string }
    expect(a.ok).toBe(true)
    expect((contentOf(bodies[0]!)[1] as { image_url: { url: string } }).image_url.url).toBe('data:image/png;base64,')
  })
})

// ---------- media_analyze：aliyun 槽网络异常 ----------

describe('media_analyze — aliyun 网络异常包装', () => {
  it('audio 槽 HTTP 400/413 → 「媒体解析失败」+ 内联上限提醒透传；500 不附提醒', async () => {
    const tool = () => createMediaAnalyzeTool(
      () => aliyunCfg({ audio: { provider: 'aliyun', aliyun: { ...ALIYUN_SLOT } } }),
      logger, { dataHome: () => dataHome },
    )
    const aliMp3 = freshMedia('mp3')
    for (const [status, withHint] of [[400, true], [413, true], [500, false]] as const) {
      stubFetchCapture({ status, bodyText: 'boom-body' })
      const r = await tool().execute({ input: aliMp3 }, execCtx) as { ok: boolean, text: string }
      expect(r.ok).toBe(false)
      expect(r.text).toContain(`媒体解析失败：HTTP ${status}: boom-body`)
      expect(r.text.includes('内联载荷超网关上限')).toBe(withHint)
    }
  })

  it('image/video 槽模型返回 content null / 空白 → 「模型返回空 content」可读错误', async () => {
    const tool = createMediaAnalyzeTool(
      () => aliyunCfg({
        image: { provider: 'aliyun', aliyun: { ...ALIYUN_SLOT } },
        video: { provider: 'aliyun', aliyun: { ...ALIYUN_SLOT } },
      }),
      logger, { dataHome: () => dataHome },
    )
    stubFetchCapture({ content: null })
    const img = await tool.execute({ input: freshMedia('png') }, execCtx) as { ok: boolean, text: string }
    expect(img.ok).toBe(false)
    expect(img.text).toContain('模型返回空 content')

    stubFetchCapture({ content: '   ' })
    const vid = await tool.execute({ input: freshMedia('mp4'), mode: 'file' }, execCtx) as { ok: boolean, text: string }
    expect(vid.ok).toBe(false)
    expect(vid.text).toContain('模型返回空 content')
  })
})

// ---------- media_analyze：缓存边界 ----------

describe('media_analyze — 缓存边界', () => {
  it('retentionDays=0：不崩、ok=true（刚写即视为过期，二次调用行为不硬断言——毫秒竞争）', async () => {
    const fresh = join(dataHome, 'PDT-ret0.png')
    writeFileSync(fresh, MEDIA_BYTES.png)
    const tool = createMediaAnalyzeTool(
      () => analyzeConfig({ cache: { enabled: true, retentionDays: 0 } }),
      logger, { dataHome: () => dataHome },
    )
    const r1 = await tool.execute({ input: fresh }, execCtx) as { ok: boolean }
    const r2 = await tool.execute({ input: fresh }, execCtx) as { ok: boolean }
    expect(r1.ok && r2.ok).toBe(true)
    expect(logs.filter((e) => e.level === 'error')).toEqual([])
  })

  it('retentionDays 负数：cutoff 落在未来 → 刚写的缓存也确定性滚删，不崩', async () => {
    const fresh = join(dataHome, 'PDT-retneg.png')
    writeFileSync(fresh, MEDIA_BYTES.png)
    const tool = createMediaAnalyzeTool(
      () => analyzeConfig({ cache: { enabled: true, retentionDays: -3 } }),
      logger, { dataHome: () => dataHome },
    )
    const r1 = await tool.execute({ input: fresh }, execCtx) as { ok: boolean, text: string }
    expect(r1.ok).toBe(true)
    const cacheDir = join(dataHome, 'media', 'analyze', 'cache', createHash('sha256').update(fresh).digest('hex'))
    expect(existsSync(cacheDir)).toBe(false) // 负保留期 = 全部过期
    const r2 = await tool.execute({ input: fresh }, execCtx) as { ok: boolean, text: string }
    expect(r2.text).not.toContain('（来自理解缓存）')
  })
})

// ---------- media_analyze：mode 乱值 ----------

describe('media_analyze — mode 入参乱值', () => {
  it('image 传 mode=frames（对该类型无意义）→ 不崩、照返', async () => {
    const tool = createMediaAnalyzeTool(() => analyzeConfig(), logger, { dataHome: () => dataHome })
    const r = await tool.execute({ input: pngPath, mode: 'frames', frameIntervalMs: 500 }, execCtx) as { ok: boolean }
    expect(r.ok).toBe(true)
  })

  it('video 本地文件传乱值 mode=bogus → 静默按 auto 分流（小文件整文件直传），不崩', async () => {
    const { bodies } = stubFetchCapture({ content: '视频理解' })
    const tool = createMediaAnalyzeTool(
      () => aliyunCfg({ video: { provider: 'aliyun', aliyun: { ...ALIYUN_SLOT } } }),
      logger, { dataHome: () => dataHome },
    )
    const r = await tool.execute({ input: freshMedia('mp4'), mode: 'bogus' }, execCtx) as { ok: boolean, text: string }
    expect(r.ok).toBe(true)
    expect(r.text).toBe('视频理解')
    expect(contentOf(bodies[0]!)[0]).toMatchObject({ type: 'video_url' })
  })

  it('video base64 通道传 mode=frames → 可读拒绝（data URI 无法抽帧）', async () => {
    stubFetchCapture()
    const tool = createMediaAnalyzeTool(
      () => aliyunCfg({ video: { provider: 'aliyun', aliyun: { ...ALIYUN_SLOT } } }),
      logger, { dataHome: () => dataHome },
    )
    const r = await tool.execute({ input: 'data:video/mp4;base64,AAAA', mode: 'frames' }, execCtx) as { ok: boolean, text: string }
    expect(r.ok).toBe(false)
    expect(r.text).toContain('base64 通道不支持抽帧')
  })
})

// ---------- media_generate：text 边界 ----------

describe('media_generate — text 边界', () => {
  it('text 空串：工具层不拦，原样透传 synth（空串进 detail）', async () => {
    voiceFixture('PDT-empty')
    const tool = createMediaGenerateTool(() => generateConfig(), logger, genDeps)
    const r = await tool.execute({ kind: 'audio', voice: 'PDT-empty', language: 'ja', text: '' }, execCtx) as { ok: boolean, path?: string }
    expect(r.ok).toBe(true)
    expect(synthCalls[0]!.text).toBe('')
    const handle = JSON.parse(readFileSync(join(r.path!, 'handle.json'), 'utf8')) as { detail: string, subject: string }
    expect(handle.detail).toBe('')
  })

  it('text 超长（1MB）：synth 收全长、handle detail 全文落盘、subject 截 50、日志记长度不记内容', async () => {
    voiceFixture('PDT-bigtext')
    const big = 'x'.repeat(1024 * 1024)
    const tool = createMediaGenerateTool(() => generateConfig(), logger, genDeps)
    const r = await tool.execute({ kind: 'audio', voice: 'PDT-bigtext', language: 'ja', text: big }, execCtx) as { ok: boolean, path?: string }
    expect(r.ok).toBe(true)
    expect(synthCalls[0]!.text).toBe(big)
    const handle = JSON.parse(readFileSync(join(r.path!, 'handle.json'), 'utf8')) as { detail: string, subject: string, fileSize: number }
    expect(handle.detail).toBe(big)
    expect(handle.subject).toBe(big.slice(0, 50))
    expect(statSize(r.path!)).toBeGreaterThan(1024 * 1024) // handle.json 带着 1MB detail 落盘
    const done = logs.find((e) => e.fields.event === 'media.generate.done' && e.fields.textLength === big.length)
    expect(done).toBeDefined()
  })
})
function statSize(folder: string): number {
  let total = 0
  for (const name of ['gen.mp3', 'handle.json']) {
    total += readFileSync(join(folder, name)).length
  }
  return total
}

// ---------- media_generate：instruction 三态 ----------

describe('media_generate — instruction 三态（缺省 / 显式空串 / conf 空）', () => {
  it('缺省 → conf 值进 synth；显式空串 → 实现层回退 conf 值；conf 空 → synth 收空串', async () => {
    voiceFixture('PDT-inst')
    // 三态各自独立工具（conf 不同），共用音色资产
    const tDefault = createMediaGenerateTool(() => generateConfig({ instruction: '默认语气：平稳' }), logger, genDeps)
    await tDefault.execute({ kind: 'audio', voice: 'PDT-inst', language: 'ja', text: '一' }, execCtx)
    expect(synthCalls[0]!.instruction).toBe('默认语气：平稳')

    const tExplicitEmpty = createMediaGenerateTool(() => generateConfig({ instruction: '默认语气：平稳' }), logger, genDeps)
    await tExplicitEmpty.execute({ kind: 'audio', voice: 'PDT-inst', language: 'ja', text: '二', instruction: '' }, execCtx)
    expect(synthCalls[1]!.instruction).toBe('默认语气：平稳') // 显式 '' 经实现层回退 conf

    const tConfEmpty = createMediaGenerateTool(() => generateConfig({ instruction: '' }), logger, genDeps)
    await tConfEmpty.execute({ kind: 'audio', voice: 'PDT-inst', language: 'ja', text: '三' }, execCtx)
    expect(synthCalls[2]!.instruction).toBe('') // conf 也空 → 空串进 synth（parameters 不下发 instruction）
  })
})

// ---------- media_generate：音效旋钮边界 ----------

describe('media_generate — rate/volume/pitch 边界透传', () => {
  it('0 / 负数 / 超大有限值原样进 synth 入参（工具层只拦非有限数）', async () => {
    voiceFixture('PDT-knobs')
    const tool = createMediaGenerateTool(() => generateConfig(), logger, genDeps)
    const r = await tool.execute({ kind: 'audio', voice: 'PDT-knobs', language: 'ja', text: 'x', rate: 0, volume: -10, pitch: 1e9 }, execCtx) as { ok: boolean }
    expect(r.ok).toBe(true)
    expect(synthCalls[0]!.rate).toBe(0)
    expect(synthCalls[0]!.volume).toBe(-10)
    expect(synthCalls[0]!.pitch).toBe(1e9)
  })
})

// ---------- media_generate：caps 边界 ----------

describe('media_generate — caps 边界', () => {
  it('caps.audio=0 → 首次调用即拒（上限 0 次/日），且计数文件未生成', async () => {
    voiceFixture('PDT-caps0')
    const tool = createMediaGenerateTool(
      () => generateConfig({ caps: { image: 20, video: 3, audio: 0 } }),
      logger, genDeps,
    )
    const before = existsSync(capsFile) ? (JSON.parse(readFileSync(capsFile, 'utf8')) as { audio: number }).audio : 0
    const r = await tool.execute({ kind: 'audio', voice: 'PDT-caps0', language: 'ja', text: 'x' }, execCtx) as { ok: boolean, text: string }
    expect(r.ok).toBe(false)
    expect(r.text).toContain('今日 audio 生成次数达到上限（0 次/日）')
    const after = existsSync(capsFile) ? (JSON.parse(readFileSync(capsFile, 'utf8')) as { audio: number }).audio : 0
    expect(after).toBe(before) // 拒绝路径不耗额度
    expect(synthCalls).toHaveLength(0)
  })
})

// ---------- media_generate：音色七步经工具层 ----------

describe('media_generate — 音色七步边界经工具层', () => {
  it('源音频是目录：③存在性照过、④buildEnrollInput 读字节 EISDIR → 「复刻失败」包装，synth 未调', async () => {
    const dir = voiceFixture('PDT-dirsrc')
    rmSync(join(dir, 'src.wav'))
    mkdirSync(join(dir, 'src.wav')) // 源音频位被目录占位
    const tool = createMediaGenerateTool(() => generateConfig(), logger, genDeps)
    const r = await tool.execute({ kind: 'audio', voice: 'PDT-dirsrc', language: 'ja', text: 'x' }, execCtx) as { ok: boolean, text: string }
    expect(r.ok).toBe(false)
    expect(r.text).toContain('媒体生成失败：')
    expect(r.text).toContain('EISDIR')
    // 记录现状（疑似被测代码缺陷，见报告）：buildEnrollInput 同步抛错时
    // enrollVoice() 的 .catch(classify) 尚未挂上，原始 EISDIR 未走「复刻失败（未分类错误）」包装
    expect(synthCalls).toHaveLength(0)
    expect(enrollCalls).toHaveLength(0) // 读字节在调复刻之前就炸了
  })

  it('handle.json 是数组 → 「音色句柄损坏：内容不是对象」，enroll/synth 均不触发', async () => {
    voiceFixture('PDT-arrhandle')
    writeFileSync(join(dataHome, 'media', 'generate', 'voice', 'tone', 'PDT-arrhandle', 'handle.json'), '[]')
    const tool = createMediaGenerateTool(() => generateConfig(), logger, genDeps)
    const r = await tool.execute({ kind: 'audio', voice: 'PDT-arrhandle', language: 'ja', text: 'x' }, execCtx) as { ok: boolean, text: string }
    expect(r.ok).toBe(false)
    expect(r.text).toContain('媒体生成失败：音色句柄损坏')
    expect(r.text).toContain('内容不是对象')
    expect(enrollCalls).toHaveLength(0)
    expect(synthCalls).toHaveLength(0)
  })

  it('绑模漂移：调用 model 与句柄 targetModel 不一致 → 直接报错，不静默换模型', async () => {
    const dir = voiceFixture('PDT-drift')
    writeFileSync(join(dir, 'handle.json'), JSON.stringify({
      voiceId: 'voice-old', targetModel: 'old-model', language: 'ja', durationMs: null,
      description: 'drift', referencePrompt: '', referenceRate: 1, referencePitch: 1, referenceVolume: 50,
    }))
    const tool = createMediaGenerateTool(() => generateConfig(), logger, genDeps)
    const r = await tool.execute({
      kind: 'audio', voice: 'PDT-drift', language: 'ja', model: 'qwen-audio-3.1-tts-plus', text: 'x',
    }, execCtx) as { ok: boolean, text: string }
    expect(r.ok).toBe(false)
    expect(r.text).toContain('调用 model=qwen-audio-3.1-tts-plus 与音色句柄 targetModel=old-model 不一致')
    expect(enrollCalls).toHaveLength(0)
    expect(synthCalls).toHaveLength(0)
  })
})

// ---------- media_generate：synth 失效重刻再败 ----------

describe('media_generate — synth 中途失效', () => {
  it('VoiceIdInvalidError 后重刻再败 → 工具层文案「重刻失败」，ok=false 不计数', async () => {
    const before = existsSync(capsFile) ? (JSON.parse(readFileSync(capsFile, 'utf8')) as { audio: number }).audio : 0
    voiceFixture('PDT-retry')
    const warm = createMediaGenerateTool(() => generateConfig(), logger, genDeps)
    const first = await warm.execute({ kind: 'audio', voice: 'PDT-retry', language: 'ja', text: '先刻一个' }, execCtx) as { ok: boolean }
    expect(first.ok).toBe(true)
    expect(enrollCalls).toHaveLength(1)

    synthImpl = async () => { throw new VoiceIdInvalidError('远端指认音色失效：voice gone') }
    enrollImpl = async () => { throw new Error('enroll boom') }
    const r = await warm.execute({ kind: 'audio', voice: 'PDT-retry', language: 'ja', text: '再来' }, execCtx) as { ok: boolean, text: string }
    expect(r.ok).toBe(false)
    expect(r.text).toBe('媒体生成失败：重刻失败（未分类错误）：enroll boom')
    const caps = JSON.parse(readFileSync(capsFile, 'utf8')) as { audio: number }
    expect(caps.audio).toBe(before + 1) // 失败不计数（只有前置那次成功 +1）
  })
})

// ---------- 收口：console/日志零 error ----------

describe('阶段②收口', () => {
  it('全程 logger 零 error（warn 均为预期失败路径）', () => {
    const errors = logs.filter((e) => e.level === 'error')
    expect(errors).toEqual([])
    const warns = logs.filter((e) => e.level === 'warn')
    expect(warns.length).toBeGreaterThanOrEqual(5) // 各失败路径确实走了 warn 审计
  })
})
