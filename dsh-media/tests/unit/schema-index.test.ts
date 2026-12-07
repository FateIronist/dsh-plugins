/**
 * schema.ts + index.ts 单测：
 * - mediaSchema 全默认值（readLive 解 volatile 包装）、部分覆盖合并
 * - index.ts：name/inject、apply 注册 conf 行 + 两个工具、datahome 惰性注入、
 *   再导出符号（classifyInput / 注册表）可用
 */
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { readLive } from '@fateironist/dsh-base'
import { mediaSchema } from '../../src/schema.ts'
import { apply, classifyInput, name, inject, mediaSchema as reExportedSchema } from '../../src/index.ts'
import {
  ANALYZE_CELLS, GENERATE_CELLS, generateMethodOf,
  instantiateAnalyzer, instantiateGenerator, resolveAnalyzer, resolveGenerator,
} from '../../src/index.ts'
import { GENERATE_METHOD } from '../../src/core/registry.ts'
import type { MediaConfig } from '../../src/schema.ts'
import type { LogMethods } from '@fateironist/dsh-base'

describe('mediaSchema — 默认值（全缺省输入）', () => {
  it('readLive(mediaSchema({})) 给全默认配置', () => {
    const config = readLive(mediaSchema({})) as MediaConfig
    expect(config.analyze.cache).toEqual({ enabled: true, retentionDays: 7 })
    // 三槽缺省 provider=host、aliyun 段全空
    for (const kind of ['image', 'audio', 'video'] as const) {
      expect(config.analyze[kind].provider).toBe('host')
      expect(config.analyze[kind].aliyun).toEqual({ enabled: false, model: '', baseUrl: '', apiKey: '' })
    }
    expect(config.generate.caps).toEqual({ image: 20, video: 3, audio: 20 })
    expect(config.generate.audio.provider).toBe('aliyun')
    expect(config.generate.audio.aliyun).toEqual({
      enabled: false,
      model: 'qwen-audio-3.1-tts-plus',
      baseUrl: '',
      enrollBaseUrl: '',
      apiKey: '',
      instruction: '',
      preprocess: true,
      volumeNormalization: true,
      maxPromptAudioLength: 30,
      retentionDays: 7,
    })
  })

  it('mediaSchema(undefined) 同样落到全默认', () => {
    const config = readLive(mediaSchema(undefined)) as MediaConfig
    expect(config.analyze.cache.enabled).toBe(true)
    expect(config.generate.caps.audio).toBe(20)
  })

  it('部分覆盖：只改 caps.audio 与一槽 provider，其余保持默认', () => {
    const config = readLive(mediaSchema({
      generate: { caps: { audio: 99 } },
      analyze: { image: { provider: 'aliyun', aliyun: { enabled: true, model: 'm', baseUrl: 'b', apiKey: 'k' } } },
    } as never)) as MediaConfig
    expect(config.generate.caps).toEqual({ image: 20, video: 3, audio: 99 })
    expect(config.generate.audio.aliyun.model).toBe('qwen-audio-3.1-tts-plus')
    expect(config.analyze.image.provider).toBe('aliyun')
    expect(config.analyze.image.aliyun.model).toBe('m')
    expect(config.analyze.audio.provider).toBe('host') // 其余槽不受影响
    expect(config.analyze.cache.retentionDays).toBe(7)
  })

  it('volatile 包装存在（readLive 原样透传普通对象）', () => {
    const volatile = mediaSchema({})
    expect(typeof volatile).toBe('object')
    expect(readLive(volatile as never)).toHaveProperty('analyze')
  })
})

describe('index.ts — 插件元信息', () => {
  it('name = media；inject = conf/log/datahome/tools', () => {
    expect(name).toBe('media')
    expect(inject).toEqual(['conf', 'log', 'datahome', 'tools', 'systemPrompt'])
  })

  it('再导出符号可用', () => {
    expect(reExportedSchema).toBe(mediaSchema)
    expect(classifyInput('/a/b.png')).toEqual({ channel: 'local', kind: 'image' })
    expect(Object.keys(ANALYZE_CELLS)).toHaveLength(6)
    expect(Object.keys(GENERATE_CELLS)).toHaveLength(1)
    expect(resolveAnalyzer('video', 'host')).toBeDefined()
    expect(resolveGenerator('audio', 'aliyun')).toBeDefined()
    expect(GENERATE_METHOD.audio).toBe('generateAudio')
    expect(typeof generateMethodOf).toBe('function')
    expect(typeof instantiateAnalyzer).toBe('function')
    expect(typeof instantiateGenerator).toBe('function')
  })
})

describe('index.ts — apply（mock ctx）', () => {
  function makeCtx(config: MediaConfig) {
    const registered: { confName: string, schema: unknown, initial: unknown }[] = []
    const tools: Array<{ name: string, execute: (args: unknown, ctx: unknown) => Promise<unknown>, output: { render: (args: unknown, value: unknown) => unknown } }> = []
    const logEntries: unknown[] = []
    const logger: LogMethods = {
      error: (f) => logEntries.push(f),
      warn: (f) => logEntries.push(f),
      info: (f) => logEntries.push(f),
      debug: (f) => logEntries.push(f),
    }
    const holder: { current: MediaConfig } = { current: config }
    const ctx = {
      conf: {
        register: vi.fn((confName: string, schema: unknown, initial: unknown) => { registered.push({ confName, schema, initial }) }),
        get: vi.fn(() => holder.current),
      },
      setConfig: (next: MediaConfig) => { holder.current = next },
      datahome: { getPath: vi.fn(() => join(dataHome)), register: vi.fn() },
      tools: { register: vi.fn((tool: never) => { tools.push(tool) }) },
      systemPrompt: { section: vi.fn(() => vi.fn()) },
      effect: vi.fn((fn: unknown) => fn),
      logger,
    }
    return { ctx: ctx as unknown as Parameters<typeof apply>[0], registered, tools, logEntries, logger, setConfig: ctx.setConfig }
  }

  const dataHome = mkdtempSync(join(tmpdir(), 'dsh-media-index-apply-'))
  writeFileSync(join(dataHome, 'sample.png'), Buffer.from([0x89]))

  function fullConfig(): MediaConfig {
    return readLive(mediaSchema({})) as MediaConfig
  }

  it('apply 注册 media conf 行（schema 即 mediaSchema）与两个工具', () => {
    const { ctx, registered, tools } = makeCtx(fullConfig())
    apply(ctx, fullConfig())
    expect(ctx.conf.register).toHaveBeenCalledTimes(1)
    expect(registered[0]!.confName).toBe('media')
    expect(registered[0]!.schema).toBe(mediaSchema)
    expect(ctx.tools.register).toHaveBeenCalledTimes(2)
    expect(tools.map((t) => t.name).sort()).toEqual(['media_analyze', 'media_generate'])
  })

  it('注册的工具可执行：media_analyze 走 host 槽（datahome 惰性注入生效）', async () => {
    const { ctx, tools } = makeCtx(fullConfig())
    apply(ctx, fullConfig())
    const analyze = tools.find((t) => t.name === 'media_analyze')!
    const result = await analyze.execute({ input: join(dataHome, 'sample.png'), prompt: 'p' }, {}) as { ok: boolean, text: string }
    expect(result.ok).toBe(true)
    expect(result.text).toContain('请自行读取图片文件')
    // render 通道
    const rendered = analyze.output.render({}, result)
    expect((rendered as Array<{ text: string }>)[0]!.text).toBe(result.text)
  })

  it('media_generate 注册后可执行（默认槽未启用 → 未配齐可读错误）', async () => {
    const voiceDir = join(dataHome, 'media', 'generate', 'voice', 'tone', 'tester')
    mkdirSync(voiceDir, { recursive: true })
    writeFileSync(join(voiceDir, 'src.wav'), Buffer.from([0x52, 0x49]))
    writeFileSync(join(voiceDir, 'handle.json'), JSON.stringify({
      voiceId: null, targetModel: null, language: 'ja', durationMs: null,
      description: 'tester', referencePrompt: '', referenceRate: 1, referencePitch: 1, referenceVolume: 50,
    }))
    const { ctx, tools } = makeCtx(fullConfig())
    apply(ctx, fullConfig())
    const generate = tools.find((t) => t.name === 'media_generate')!
    const result = await generate.execute({ kind: 'audio', voice: 'tester', language: 'ja', text: 'x' }, {}) as { ok: boolean, text: string }
    // 默认配置 enabled=false → 走「未配齐」可读错误（证明 conf 读通 + datahome 注入）
    expect(result.ok).toBe(false)
    expect(result.text).toContain('未启用或配置未配齐')
  })

  it('readMedia 经 ctx.conf.get 现读（volatile 热更后 readLive 解包）', async () => {
    const config = fullConfig()
    const { ctx, tools, setConfig } = makeCtx(config)
    apply(ctx, config)
    const analyze = tools.find((t) => t.name === 'media_analyze')!
    // 热更：把 image 槽切 aliyun 但未配齐 → 错误从 host 自服务变为「未配齐」
    setConfig({
      ...config,
      analyze: {
        ...config.analyze,
        cache: { enabled: false, retentionDays: 7 }, // 关缓存：同 input 此前已被 host 槽解析过，命中会短路
        image: { provider: 'aliyun', aliyun: { enabled: false, model: '', baseUrl: '', apiKey: '' } },
      },
    })
    const result = await analyze.execute({ input: join(dataHome, 'sample.png') }, {}) as { ok: boolean, text: string }
    expect(result.ok).toBe(false)
    expect(result.text).toContain('未启用或配置未配齐')
  })
})
