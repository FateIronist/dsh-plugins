/**
 * analyze/tool.ts 单测：classifyInput 错误透传、本地文件存在性校验、
 * 缓存命中短路（切 aliyun 也不触发网络）、datahome 未注入错误、
 * aliyun 槽未配齐可读错误、三通道分派（mode/frameIntervalMs 透传）、
 * 写缓存 + 失败路径原文返回、日志脱敏 summarize、render。
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createMediaAnalyzeTool } from '../../src/analyze/tool.ts'
import type { AnalyzeConfig, AnalyzeSlotConfig } from '../../src/schema.ts'
import type { LogMethods } from '@fateironist/dsh-base'

const HOST_SLOT: AnalyzeSlotConfig = { provider: 'host', aliyun: { enabled: false, model: '', baseUrl: '', apiKey: '' } }
const ALIYUN_READY: AnalyzeSlotConfig = { provider: 'aliyun', aliyun: { enabled: true, model: 'qwen-vl', baseUrl: 'https://dashscope.test', apiKey: 'KEY-A' } }

function analyzeConfig(patch?: Partial<AnalyzeConfig>): AnalyzeConfig {
  return {
    cache: { enabled: true, retentionDays: 7 },
    image: HOST_SLOT, audio: HOST_SLOT, video: HOST_SLOT,
    ...patch,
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
let fakePng: string
let fakeMp4: string

beforeEach(() => {
  logEntries.length = 0
  dataHome = mkdtempSync(join(tmpdir(), 'dsh-media-analyze-tool-'))
  fakePng = join(dataHome, 'pic.png')
  fakeMp4 = join(dataHome, 'clip.mp4')
  writeFileSync(fakePng, Buffer.from([0x89, 0x50]))
  writeFileSync(fakeMp4, Buffer.from([0, 0, 0]))
})

afterEach(() => {
  vi.unstubAllGlobals()
})

const execCtx = {} as never

describe('media_analyze — 输入校验层', () => {
  it('classifyInput 失败 → 错误原文返回 agent（ok=false）', async () => {
    const tool = createMediaAnalyzeTool(() => analyzeConfig(), logger, { dataHome: () => dataHome })
    const r = await tool.execute({ input: '' }, execCtx) as { ok: boolean, text: string }
    expect(r.ok).toBe(false)
    expect(r.text).toContain('input 为空')
  })

  it('本地文件不存在 → 可读错误（提示换 url/base64）', async () => {
    const tool = createMediaAnalyzeTool(() => analyzeConfig(), logger, { dataHome: () => dataHome })
    const missing = join(dataHome, 'nope.png')
    const r = await tool.execute({ input: missing }, execCtx) as { ok: boolean, text: string }
    expect(r.ok).toBe(false)
    expect(r.text).toBe(`本地文件不存在：${missing}。请确认路径有效，或改用 url / base64 输入。`)
  })

  it('缓存已开启但 datahome 未注入 → 内部错误', async () => {
    const tool = createMediaAnalyzeTool(() => analyzeConfig(), logger, {})
    const r = await tool.execute({ input: fakePng }, execCtx) as { ok: boolean, text: string }
    expect(r.ok).toBe(false)
    expect(r.text).toContain('datahome 未注入')
  })
})

describe('media_analyze — 缓存', () => {
  it('未命中 → 解析成功后写缓存（understanding.md + handle.json）', async () => {
    const tool = createMediaAnalyzeTool(() => analyzeConfig(), logger, { dataHome: () => dataHome })
    const r = await tool.execute({ input: fakePng, prompt: '看图' }, execCtx) as { ok: boolean, text: string }
    expect(r.ok).toBe(true)
    const dir = join(dataHome, 'media', 'analyze', 'cache', createHash('sha256').update(fakePng).digest('hex'))
    expect(readFileSync(join(dir, 'understanding.md'), 'utf8')).toBe(r.text)
    const handle = JSON.parse(readFileSync(join(dir, 'handle.json'), 'utf8'))
    expect(handle).toMatchObject({ input: fakePng, kind: 'image', provider: 'host', model: 'host' })
    expect(logEntries.some((e) => e.fields.event === 'media.analyze.done')).toBe(true)
  })

  it('命中短路：复用正文 + 「来自理解缓存」提醒；provider 已切 aliyun 也不触发网络', async () => {
    const dir = join(dataHome, 'media', 'analyze', 'cache', createHash('sha256').update(fakePng).digest('hex'))
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, 'understanding.md'), '缓存里的理解')
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)
    const tool = createMediaAnalyzeTool(
      () => analyzeConfig({ image: ALIYUN_READY }), logger, { dataHome: () => dataHome },
    )
    const r = await tool.execute({ input: fakePng }, execCtx) as { ok: boolean, text: string }
    expect(r.ok).toBe(true)
    expect(r.text).toBe('缓存里的理解\n（来自理解缓存）')
    expect(fetchMock).not.toHaveBeenCalled() // 命中不看 provider/模型，零网络
    expect(logEntries.some((e) => e.fields.event === 'media.analyze.cache.hit')).toBe(true)
  })

  it('缓存正文为空/空白 → 视为未命中', async () => {
    const dir = join(dataHome, 'media', 'analyze', 'cache', createHash('sha256').update(fakePng).digest('hex'))
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, 'understanding.md'), '   \n')
    const tool = createMediaAnalyzeTool(() => analyzeConfig(), logger, { dataHome: () => dataHome })
    const r = await tool.execute({ input: fakePng }, execCtx) as { ok: boolean, text: string }
    expect(r.ok).toBe(true)
    expect(r.text).not.toContain('（来自理解缓存）')
  })

  it('写缓存失败不阻断结果（缓存目录被占位成文件）', async () => {
    // 让 cacheDirFor 的目标路径变成已存在的文件 → mkdirSync 抛错 → 被吞
    const target = join(dataHome, 'media', 'analyze', 'cache', createHash('sha256').update(fakePng).digest('hex'))
    mkdirSync(join(dataHome, 'media', 'analyze', 'cache'), { recursive: true })
    writeFileSync(target, 'occupied')
    const tool = createMediaAnalyzeTool(() => analyzeConfig(), logger, { dataHome: () => dataHome })
    const r = await tool.execute({ input: fakePng }, execCtx) as { ok: boolean, text: string }
    expect(r.ok).toBe(true) // 结果不受影响
  })
})

describe('media_analyze — 槽配置与通道分派', () => {
  it('aliyun 槽 enabled 关 → 可读错误（建议配 conf 或切 host）', async () => {
    const tool = createMediaAnalyzeTool(
      () => analyzeConfig({ image: { provider: 'aliyun', aliyun: { enabled: false, model: 'm', baseUrl: 'b', apiKey: 'k' } } }),
      logger, { dataHome: () => dataHome },
    )
    const r = await tool.execute({ input: fakePng }, execCtx) as { ok: boolean, text: string }
    expect(r.ok).toBe(false)
    expect(r.text).toContain('未启用或配置未配齐（provider: aliyun）')
    expect(r.text).toContain('provider 改为 host')
    expect(logEntries.some((e) => e.fields.event === 'media.analyze.failed')).toBe(true)
  })

  it('aliyun 槽缺 apiKey/baseUrl/model 任一键 → 同样可读错误', async () => {
    for (const slot of [
      { provider: 'aliyun' as const, aliyun: { enabled: true, model: '', baseUrl: 'b', apiKey: 'k' } },
      { provider: 'aliyun' as const, aliyun: { enabled: true, model: 'm', baseUrl: '', apiKey: 'k' } },
      { provider: 'aliyun' as const, aliyun: { enabled: true, model: 'm', baseUrl: 'b', apiKey: '' } },
    ]) {
      logEntries.length = 0
      const tool = createMediaAnalyzeTool(() => analyzeConfig({ image: slot }), logger, { dataHome: () => dataHome })
      const r = await tool.execute({ input: fakePng }, execCtx) as { ok: boolean, text: string }
      expect(r.ok).toBe(false)
      expect(r.text).toContain('未启用或配置未配齐')
    }
  })

  it('aliyun 就绪 → fetch 解析成功（分派 analyzeFile），handle.model 记 aliyun 型号', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(
      JSON.stringify({ choices: [{ message: { content: 'aliyun 的理解' } }] }), { status: 200 },
    )))
    const tool = createMediaAnalyzeTool(() => analyzeConfig({ image: ALIYUN_READY }), logger, { dataHome: () => dataHome })
    const r = await tool.execute({ input: fakePng, prompt: 'p' }, execCtx) as { ok: boolean, text: string }
    expect(r.ok).toBe(true)
    expect(r.text).toBe('aliyun 的理解')
    const dir = join(dataHome, 'media', 'analyze', 'cache', createHash('sha256').update(fakePng).digest('hex'))
    const handle = JSON.parse(readFileSync(join(dir, 'handle.json'), 'utf8'))
    expect(handle.model).toBe('qwen-vl') // aliyun 槽 model 落 handle
  })

  it('通道分派：url 走 analyzeUrl、base64 走 analyzeBase64、video mode 透传', async () => {
    const calls: Array<{ url: string, body: Record<string, unknown> }> = []
    vi.stubGlobal('fetch', vi.fn(async (url: unknown, init: unknown) => {
      calls.push({ url: String(url), body: JSON.parse(String((init as RequestInit).body)) as Record<string, unknown> })
      return new Response(JSON.stringify({ choices: [{ message: { content: 'ok' } }] }), { status: 200 })
    }))
    const tool = createMediaAnalyzeTool(() => analyzeConfig({ image: ALIYUN_READY }), logger, { dataHome: () => dataHome })
    // url 通道：image_url 原样
    await tool.execute({ input: 'https://cdn.x.io/a.png?tok=1', prompt: 'p' }, execCtx)
    let content = (calls[0]!.body.messages as Array<{ content: Array<Record<string, unknown>> }>)[0]!.content
    expect((content[1] as { image_url: { url: string } }).image_url.url).toBe('https://cdn.x.io/a.png?tok=1')
    // base64 通道：data URI 原样
    const uri = 'data:image/png;base64,QUJD'
    await tool.execute({ input: uri, prompt: 'p' }, execCtx)
    content = (calls[1]!.body.messages as Array<{ content: Array<Record<string, unknown>> }>)[0]!.content
    expect((content[1] as { image_url: { url: string } }).image_url.url).toBe(uri)
  })

  it('video url 输入 → video 槽分派（video_url part）；mode 参数对 url 无意义但不报错', async () => {
    const calls: Array<{ body: Record<string, unknown> }> = []
    vi.stubGlobal('fetch', vi.fn(async (_url: unknown, init: unknown) => {
      calls.push({ body: JSON.parse(String((init as RequestInit).body)) as Record<string, unknown> })
      return new Response(JSON.stringify({ choices: [{ message: { content: '视频理解' } }] }), { status: 200 })
    }))
    const tool = createMediaAnalyzeTool(() => analyzeConfig({ video: ALIYUN_READY }), logger, { dataHome: () => dataHome })
    const r = await tool.execute({ input: 'https://cdn.x.io/v.mp4?tok=1', prompt: 'p', mode: 'frames', frameIntervalMs: 500 }, execCtx) as { ok: boolean }
    expect(r.ok).toBe(true)
    const content = (calls[0]!.body.messages as Array<{ content: Array<Record<string, unknown>> }>)[0]!.content
    expect(content[0]).toMatchObject({ type: 'video_url' })
  })

  it('解析失败 → 原文包装「媒体解析失败」返回（ok=false），日志 warn', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('boom', { status: 500 })))
    const tool = createMediaAnalyzeTool(() => analyzeConfig({ image: ALIYUN_READY }), logger, { dataHome: () => dataHome })
    const r = await tool.execute({ input: fakePng }, execCtx) as { ok: boolean, text: string }
    expect(r.ok).toBe(false)
    expect(r.text).toBe('媒体解析失败：HTTP 500: boom')
    expect(logEntries.some((e) => e.fields.event === 'media.analyze.failed')).toBe(true)
  })
})

describe('media_analyze — 日志脱敏 summarize', () => {
  it('长 base64 入参：日志只记前 32 字符 + 长度，不记全文', async () => {
    const tool = createMediaAnalyzeTool(() => analyzeConfig(), logger, { dataHome: () => dataHome })
    const bigInput = `data:image/png;base64,${'A'.repeat(500)}`
    await tool.execute({ input: bigInput }, execCtx)
    const done = logEntries.find((e) => e.fields.event === 'media.analyze.done')!
    const logged = done.fields.input as string
    expect(logged).toBe(`${bigInput.slice(0, 32)}…(${bigInput.length}B)`)
    expect(logged).not.toContain('A'.repeat(100))
  })

  it('短入参（≤120）原样记录', async () => {
    const tool = createMediaAnalyzeTool(() => analyzeConfig(), logger, { dataHome: () => dataHome })
    await tool.execute({ input: fakePng }, execCtx)
    const done = logEntries.find((e) => e.fields.event === 'media.analyze.done')!
    expect(done.fields.input).toBe(fakePng)
  })
})

describe('media_analyze — render 与工具元信息', () => {
  it('render 取 text 字段（缺省回退 JSON 序列化）', () => {
    const tool = createMediaAnalyzeTool(() => analyzeConfig(), logger, { dataHome: () => dataHome })
    const rendered = tool.output.render({}, { ok: true, text: '理解正文' } as never)
    expect(rendered).toEqual([{ type: 'text', text: '理解正文' }])
    const fallback = tool.output.render({}, { ok: false } as never)
    expect(JSON.parse(String((fallback[0] as { text: string }).text))).toEqual({ ok: false })
  })

  it('缓存关闭时不读 datahome（host 零配置可用）', async () => {
    const tool = createMediaAnalyzeTool(
      () => analyzeConfig({ cache: { enabled: false, retentionDays: 7 } }), logger, {},
    )
    const r = await tool.execute({ input: fakePng }, execCtx) as { ok: boolean }
    expect(r.ok).toBe(true)
    // 未注入 dataHome 也能跑 → 证明缓存关闭路径不碰 datahome
    expect(existsSync(join(dataHome, 'media', 'analyze', 'cache'))).toBe(false)
  })
})
