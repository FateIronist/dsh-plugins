/**
 * e2e 链路收敛 harness（只查不改：只新建本文件，不触碰 src/）。
 * 驱动 createMediaAnalyzeTool / createMediaGenerateTool 全链路：
 * vendor 远端（ws 合成 / HTTP 复刻）全部走注入口假实现。
 */
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, statSync, utimesSync, writeFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { createMediaAnalyzeTool, type AnalyzeToolDeps } from '../src/analyze/tool.ts'
import { createMediaGenerateTool, type GenerateToolDeps } from '../src/generate/tool.ts'
import type { AnalyzeConfig } from '../src/schema.ts'
import type { LogMethods } from '@fateironist/dsh-base'
import type { EnrollInput, SynthInput } from '../src/generate/providers/aliyun-audio.ts'

// ---------- 测试夹具 ----------

const dataHome = mkdtempSync(join(tmpdir(), 'dsh-media-e2e-'))
const logEntries: { level: string, fields: unknown }[] = []
const logger: LogMethods = {
  error: (fields) => logEntries.push({ level: 'error', fields }),
  warn: (fields) => logEntries.push({ level: 'warn', fields }),
  info: (fields) => logEntries.push({ level: 'info', fields }),
  debug: (fields) => logEntries.push({ level: 'debug', fields }),
}

function analyzeConfig(patch?: Partial<AnalyzeConfig>): AnalyzeConfig {
  const slot = { provider: 'host' as const, aliyun: { enabled: false, model: '', baseUrl: '', apiKey: '' } }
  return {
    cache: { enabled: true, retentionDays: 7 },
    image: { ...slot },
    audio: { ...slot },
    video: { ...slot },
    ...patch,
  } as AnalyzeConfig
}

function generateConfig(patch?: { caps?: { image: number, video: number, audio: number }, audioEnabled?: boolean, apiKey?: string, instruction?: string }) {
  return {
    caps: patch?.caps ?? { image: 20, video: 3, audio: 20 },
    audio: {
      provider: 'aliyun' as const,
      aliyun: {
        enabled: patch?.audioEnabled ?? true,
        model: 'qwen-audio-3.1-tts-plus',
        baseUrl: 'wss://fake-synth.invalid/ws',
        enrollBaseUrl: 'https://fake-enroll.invalid',
        apiKey: patch?.apiKey ?? 'SECRET-API-KEY-9f8e7d',
        instruction: patch?.instruction ?? '默认语气：平稳',
        preprocess: true,
        volumeNormalization: true,
        maxPromptAudioLength: 30,
        retentionDays: 7,
      },
    },
  }
}

// 本地假媒体文件
const fakePng = join(dataHome, 'fake.png')
const fakeMp3 = join(dataHome, 'fake.mp3')
const fakeMp4 = join(dataHome, 'fake.mp4')
writeFileSync(fakePng, Buffer.from([0x89, 0x50, 0x4e, 0x47]))
writeFileSync(fakeMp3, Buffer.from([0xff, 0xfb, 0x90, 0x00]))
writeFileSync(fakeMp4, Buffer.from([0x00, 0x00, 0x00, 0x20]))

const pngDataUri = `data:image/png;base64,${readFileSync(fakePng).toString('base64')}`
const mp3Url = 'https://cdn.example.com/audio/clip.mp3?token=abc#frag'

// 生成侧假 vendor
const synthCalls: SynthInput[] = []
const enrollCalls: EnrollInput[] = []
const genDeps: GenerateToolDeps = {
  dataHome: () => dataHome,
  synth: async (input) => { synthCalls.push(input); return new Uint8Array([1, 2, 3, 4, 5]) },
  enrollVoice: async (input) => { enrollCalls.push(input); return { voiceId: 'voice-123', targetModel: input.targetModel } },
}
// 音色资产：voice/tone/tester/ 源音频（无 handle.json → 首调触发复刻）
mkdirSync(join(dataHome, 'media', 'generate', 'voice', 'tone', 'tester'), { recursive: true })
writeFileSync(join(dataHome, 'media', 'generate', 'voice', 'tone', 'tester', 'src.wav'), Buffer.from([0x52, 0x49, 0x46, 0x46]))
writeFileSync(join(dataHome, 'media', 'generate', 'voice', 'tone', 'tester', 'handle.json'), JSON.stringify({ voiceId: null, targetModel: null, language: 'ja', durationMs: null, description: 'tester', referencePrompt: '', referenceRate: 1, referencePitch: 1, referenceVolume: 50 }))

const results: string[] = []
function record(name: string, detail: string): void {
  results.push(`[${name}] ${detail}`)
  console.log(`[${name}] ${detail}`)
}

// ---------- 步骤一：主链路 ----------

describe('e2e 链路收敛 harness', () => {
  it('A. media_analyze 主链路（三分输入 + 嗅探 + host 自服务 + 缓存）', async () => {
    let cfg = analyzeConfig()
    const tool = createMediaAnalyzeTool(() => cfg, logger, { dataHome: () => dataHome } satisfies AnalyzeToolDeps)
    const execCtx = {} as never

    // A1 本地 png（host provider 默认）
    const a1 = await tool.execute({ input: fakePng, prompt: '图里有啥' }, execCtx) as { ok: boolean, text: string }
    expect(a1.ok).toBe(true)
    record('A1 local-png', `ok=${a1.ok} text="${a1.text.slice(0, 80)}"`)
    expect(a1.text).toContain('请自行读取图片文件')

    // A2 缓存文件形状
    const crypto = await import('node:crypto')
    const hash = crypto.createHash('sha256').update(fakePng).digest('hex')
    const cacheDir = join(dataHome, 'media', 'analyze', 'cache', hash)
    expect(existsSync(join(cacheDir, 'understanding.md'))).toBe(true)
    const handle = JSON.parse(readFileSync(join(cacheDir, 'handle.json'), 'utf8'))
    record('A2 cache-shape', `dir=${cacheDir.includes('media/analyze/cache')} handle=${JSON.stringify({ ...handle, input: handle.input.slice(-12) })}`)

    // A3 同 input 二次调用 → 缓存命中；且把 provider 切成 aliyun（若真调会走网络失败），
    //    命中短路证明「命中只看 input 哈希、不触发 provider」
    cfg = analyzeConfig({
      image: { provider: 'aliyun', aliyun: { enabled: true, model: 'm', baseUrl: 'https://unreachable.invalid', apiKey: 'k' } },
    })
    const a3 = await tool.execute({ input: fakePng }, execCtx) as { ok: boolean, text: string }
    expect(a3.ok).toBe(true)
    expect(a3.text.endsWith('（来自理解缓存）')).toBe(true)
    cfg = analyzeConfig() // 恢复 host 槽，后续用例不被 A3 的 aliyun 切换污染
    record('A3 cache-hit', `ok=${a3.ok} text="${a3.text.slice(-40)}"（provider 已切 aliyun，命中未触发网络）`)

    // A4 url 输入（带查询串/锚点，pathname 嗅探）
    const a4 = await tool.execute({ input: mp3Url }, execCtx) as { ok: boolean, text: string }
    record('A4 url-mp3', `ok=${a4.ok} text="${a4.text.slice(0, 80)}"`)
    expect(a4.ok).toBe(true)

    // A5 base64 data URI 输入
    const a5 = await tool.execute({ input: pngDataUri }, execCtx) as { ok: boolean, text: string }
    record('A5 base64-datauri', `ok=${a5.ok} text="${a5.text.slice(0, 80)}"`)
    expect(a5.ok).toBe(true)

    // A6 无前缀 base64 → 可读报错
    const a6 = await tool.execute({ input: readFileSync(fakePng).toString('base64') }, execCtx) as { ok: boolean, text: string }
    record('A6 bare-base64', `ok=${a6.ok} text="${a6.text}"`)
    expect(a6.ok).toBe(false)

    // A7 不存在的本地路径 → 可读报错
    const a7 = await tool.execute({ input: join(dataHome, 'nope.png') }, execCtx) as { ok: boolean, text: string }
    record('A7 missing-local', `ok=${a7.ok} text="${a7.text}"`)
    expect(a7.ok).toBe(false)

    // A8 嗅探不出的扩展名 → 可读报错
    const weird = join(dataHome, 'file.xyz')
    writeFileSync(weird, Buffer.from([1]))
    const a8 = await tool.execute({ input: weird }, execCtx) as { ok: boolean, text: string }
    record('A8 sniff-fail-ext', `ok=${a8.ok} text="${a8.text.slice(0, 60)}"`)
    expect(a8.ok).toBe(false)

    // A9 url 无扩展名 → 可读报错
    const a9 = await tool.execute({ input: 'https://example.com/watch?v=1' }, execCtx) as { ok: boolean, text: string }
    record('A9 sniff-fail-url', `ok=${a9.ok} text="${a9.text.slice(0, 70)}"`)
    expect(a9.ok).toBe(false)

    // A10 data URI MIME 不支持 → 可读报错
    const a10 = await tool.execute({ input: 'data:text/plain;base64,aGVsbG8=' }, execCtx) as { ok: boolean, text: string }
    record('A10 sniff-fail-mime', `ok=${a10.ok} text="${a10.text}"`)
    expect(a10.ok).toBe(false)

    // A11 audio/video host 通道（覆盖注册表六键中的另四键）
    const a11a = await tool.execute({ input: fakeMp3 }, execCtx) as { ok: boolean, text: string }
    const a11b = await tool.execute({ input: fakeMp4 }, execCtx) as { ok: boolean, text: string }
    record('A11 audio/video-host', `mp3 ok=${a11a.ok} "${a11a.text.slice(0, 50)}" | mp4 ok=${a11b.ok} "${a11b.text.slice(0, 50)}"`)
    expect(a11a.ok && a11b.ok).toBe(true)

    // A12 render（UI 替代巡检：工具返回给 agent 的文本）
    const rendered = tool.output.render({ input: fakePng }, a1 as never)
    record('A12 render', `${JSON.stringify(rendered).slice(0, 100)}`)
  })

  it('B. media_generate 主链路（音色自愈 + caps + 产物落盘）', async () => {
    let cfg = generateConfig()
    const tool = createMediaGenerateTool(() => cfg, logger, genDeps)
    const execCtx = {} as never
    const capsFile = join(dataHome, 'media', 'generate', 'meta.json')

    // B1 首次生成（无 handle.json → 触发复刻）
    const b1 = await tool.execute({ kind: 'audio', voice: 'tester', language: 'ja', text: '你好世界\n第二行' }, execCtx) as { ok: boolean, path?: string, text?: string }
    record('B1 first-gen', `ok=${b1.ok} path=${b1.path}`)
    expect(b1.ok).toBe(true)
    expect(enrollCalls.length).toBe(1)

    // B2 产物路径形状：无 temp/、时间戳-随机6
    const folder = b1.path!
    expect(folder).toMatch(/media[\\/]generate[\\/]audio[\\/]\d{8}-\d{6}-[0-9a-z]{6}$/)
    expect(folder.includes('temp')).toBe(false)
    const entries = readdirSync(folder).sort()
    expect(entries).toContain('gen.mp3')
    expect(entries).toContain('handle.json')
    const product = JSON.parse(readFileSync(join(folder, 'handle.json'), 'utf8'))
    record('B2 product-shape', `entries=${entries} handle keys=${Object.keys(product)} md5=${product.md5}`)

    // B3 handle.json 不含 apiKey
    const rawHandle = readFileSync(join(folder, 'handle.json'), 'utf8')
    expect(rawHandle.includes('SECRET-API-KEY')).toBe(false)
    record('B3 no-apikey-in-handle', `containsSecret=${rawHandle.includes('SECRET-API-KEY')}`)

    // B4 计数 +1；B5 第二次成功再 +1 且不复刻（句柄已有 voiceId）
    let caps = JSON.parse(readFileSync(capsFile, 'utf8'))
    record('B4 caps-after-1', JSON.stringify(caps))
    expect(caps.audio).toBe(1)
    const b5 = await tool.execute({ kind: 'audio', voice: 'tester', language: 'ja', text: '第二段文本' }, execCtx) as { ok: boolean, path?: string }
    expect(b5.ok).toBe(true)
    caps = JSON.parse(readFileSync(capsFile, 'utf8'))
    expect(caps.audio).toBe(2)
    expect(enrollCalls.length).toBe(1) // 复刻仍只调一次
    record('B5 caps-after-2', `audio=${caps.audio} enrollCalls=${enrollCalls.length}`)

    // B6 synth 入参校验（conf instruction 缺省下发 + 音效旋钮默认值）
    expect(synthCalls.length).toBe(2)
    expect(synthCalls[0]!.instruction).toBe('默认语气：平稳')
    expect(synthCalls[0]!.voiceId).toBe('voice-123')
    expect(synthCalls[0]!.rate).toBe(1.0)
    expect(synthCalls[0]!.volume).toBe(50)
    record('B6 synth-input', `instruction="${synthCalls[0]!.instruction}" voiceId=${synthCalls[0]!.voiceId} rate=${synthCalls[0]!.rate}`)

    // B7 caps.audio 压到当前值 → 上限拒绝且不增计数
    cfg = generateConfig({ caps: { image: 20, video: 3, audio: 2 } })
    const b7 = await tool.execute({ kind: 'audio', voice: 'tester', language: 'ja', text: '第三段' }, execCtx) as { ok: boolean, text: string }
    caps = JSON.parse(readFileSync(capsFile, 'utf8'))
    record('B7 cap-reject', `ok=${b7.ok} text="${b7.text}" caps.audio=${caps.audio}`)
    expect(b7.ok).toBe(false)
    expect(caps.audio).toBe(2)

    // B8 kind=image → 可读错误
    const b8 = await tool.execute({ kind: 'image', voice: 'tester', language: 'ja', text: 'x' }, execCtx) as { ok: boolean, text: string }
    record('B8 kind-image', `ok=${b8.ok} text="${b8.text}"`)
    expect(b8.ok).toBe(false)

    // B9 日期滚存：meta.json date 写成昨天 → 清零后再判
    const yesterday = new Date(Date.now() - 86_400_000).toISOString().slice(0, 10)
    writeFileSync(capsFile, JSON.stringify({ date: yesterday, image: 0, audio: 20, video: 3 }))
    cfg = generateConfig() // caps.audio 回到 20
    const b9 = await tool.execute({ kind: 'audio', voice: 'tester', language: 'ja', text: '新一天' }, execCtx) as { ok: boolean }
    caps = JSON.parse(readFileSync(capsFile, 'utf8'))
    record('B9 date-rollover', `ok=${b9.ok} after=${JSON.stringify(caps)}`)
    expect(b9.ok).toBe(true)
    expect(caps.audio).toBe(1)

    // B10 音色七步错误：未指定 voice
    cfg = generateConfig()
    const toolNoVoice = createMediaGenerateTool(() => cfg, logger, genDeps)
    const b10 = await toolNoVoice.execute({ kind: 'audio', voice: '', language: 'ja', text: 'x' }, execCtx) as { ok: boolean, text: string }
    record('B10 no-voice', `ok=${b10.ok} text="${b10.text}"`)
    expect(b10.ok).toBe(false)

    // B11 音色文件夹不存在
    const b11 = await toolNoVoice.execute({ kind: 'audio', voice: 'ghost', language: 'ja', text: 'x' }, execCtx) as { ok: boolean, text: string }
    record('B11 voice-folder-missing', `ok=${b11.ok} text="${b11.text.slice(0, 70)}"`)
    expect(b11.ok).toBe(false)

    // B12 generate render
    const renderTool = createMediaGenerateTool(() => generateConfig(), logger, genDeps)
    const okRendered = renderTool.output.render({ kind: 'audio' }, { ok: true, path: '/x/audio/20261119-120000-abc123' } as never)
    const failRendered = renderTool.output.render({ kind: 'audio' }, { ok: false, text: '失败原因' } as never)
    record('B12 render', `ok=${JSON.stringify(okRendered)} fail=${JSON.stringify(failRendered)}`)
  })

  it('C. 配置项影响矩阵', async () => {
    const execCtx = {} as never

    // C1 analyze.provider=aliyun 且 enabled=false → 可读错误（用未缓存的新文件，避免命中短路）
    const cfgMp3 = join(dataHome, 'cfg-case.mp3')
    writeFileSync(cfgMp3, Buffer.from([0xff, 0xfb, 0x90, 0x01]))
    let cfg = analyzeConfig({ audio: { provider: 'aliyun', aliyun: { enabled: false, model: 'm', baseUrl: 'b', apiKey: '' } } })
    const t1 = createMediaAnalyzeTool(() => cfg, logger, { dataHome: () => dataHome })
    const c1 = await t1.execute({ input: cfgMp3 }, execCtx) as { ok: boolean, text: string }
    record('C1 aliyun-disabled', `ok=${c1.ok} text="${c1.text.slice(0, 80)}"`)
    expect(c1.ok).toBe(false)

    // C2 aliyun enabled=true 但 apiKey 空 → 同类错误
    cfg = analyzeConfig({ audio: { provider: 'aliyun', aliyun: { enabled: true, model: 'm', baseUrl: 'b', apiKey: '' } } })
    writeFileSync(join(dataHome, 'cfg-case2.mp3'), Buffer.from([0xff, 0xfb, 0x90, 0x02]))
    const c2 = await t1.execute({ input: join(dataHome, 'cfg-case2.mp3') }, execCtx) as { ok: boolean, text: string }
    record('C2 aliyun-incomplete', `ok=${c2.ok} text="${c2.text.slice(0, 60)}"`)
    expect(c2.ok).toBe(false)

    // C3 cache.enabled=false → 二次调用不再命中
    cfg = analyzeConfig({ cache: { enabled: false, retentionDays: 7 } })
    const t3 = createMediaAnalyzeTool(() => cfg, logger, { dataHome: () => dataHome })
    const c3a = await t3.execute({ input: fakeMp4 }, execCtx) as { ok: boolean, text: string }
    const c3b = await t3.execute({ input: fakeMp4 }, execCtx) as { ok: boolean, text: string }
    record('C3 cache-off', `first cached?=${c3a.text.includes('（来自理解缓存）')} second cached?=${c3b.text.includes('（来自理解缓存）')}`)
    expect(c3b.text.includes('（来自理解缓存）')).toBe(false)

    // C4 cache.enabled=true 但 dataHome 未注入 → 可读错误
    const t4 = createMediaAnalyzeTool(() => analyzeConfig(), logger, {})
    const c4 = await t4.execute({ input: fakePng }, execCtx) as { ok: boolean, text: string }
    record('C4 no-datahome', `ok=${c4.ok} text="${c4.text}"`)
    expect(c4.ok).toBe(false)

    // C5 retentionDays 滚删：造一个 mtime 为 8 天前的假缓存目录，触发一次 analyze 后应被清掉
    const crypto = await import('node:crypto')
    const staleInput = 'data:image/png;base64,AAAA-stale'
    const staleDir = join(dataHome, 'media', 'analyze', 'cache', crypto.createHash('sha256').update(staleInput).digest('hex'))
    mkdirSync(staleDir, { recursive: true })
    writeFileSync(join(staleDir, 'understanding.md'), '过期理解')
    const eightDaysAgo = new Date(Date.now() - 8 * 86_400_000)
    utimesSync(staleDir, eightDaysAgo, eightDaysAgo)
    const t5 = createMediaAnalyzeTool(() => analyzeConfig(), logger, { dataHome: () => dataHome })
    const freshUri = `data:image/png;base64,${Buffer.from([9, 9, 9, 9]).toString('base64')}`
    await t5.execute({ input: freshUri }, execCtx)
    record('C5 retention-sweep', `stale-exists-after=${existsSync(staleDir)}`)
    expect(existsSync(staleDir)).toBe(false)

    // C6 generate.provider 槽未启用（enabled=false）→ 可读错误
    const gcfg = generateConfig({ audioEnabled: false })
    const t6 = createMediaGenerateTool(() => gcfg, logger, genDeps)
    const c6 = await t6.execute({ kind: 'audio', voice: 'tester', language: 'ja', text: 'x' }, execCtx) as { ok: boolean, text: string }
    record('C6 gen-not-enabled', `ok=${c6.ok} text="${c6.text.slice(0, 70)}"`)
    expect(c6.ok).toBe(false)

    // C7 instruction 入参覆盖 conf 默认
    synthCalls.length = 0
    const gcfg7 = generateConfig()
    const t7 = createMediaGenerateTool(() => gcfg7, logger, genDeps)
    await t7.execute({ kind: 'audio', voice: 'tester', language: 'ja', text: '覆盖测试', instruction: '兴奋的语气' }, execCtx)
    record('C7 instruction-override', `synth.instruction="${synthCalls[0]!.instruction}"`)
    expect(synthCalls[0]!.instruction).toBe('兴奋的语气')
  })

  it('Z. console/日志错讹汇总', () => {
    const warns = logEntries.filter((e) => e.level === 'warn' || e.level === 'error')
    record('Z log-warn/error 条数', `${warns.length}（cap 拒绝/not-configured/嗅探失败等预期路径产生）`)
    console.log('warn/error entries:', JSON.stringify(warns.map((w) => (w.fields as { event?: string }).event ?? w.level)))
    expect(results.length).toBeGreaterThan(20)
  })
})
