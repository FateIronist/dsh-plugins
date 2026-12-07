/**
 * generate/providers/aliyun-audio.ts 单测：
 * - 七步自愈各分支：voice 空 / 文件夹缺 / 源音频缺 / 句柄缺→复刻 / 句柄 voiceId 空 /
 *   绑模漂移→重刻覆盖 / 正常复用 / 合成失效重刻一次重试 / 重刻再败
 * - 错误分类 classify（已分类透传 / 未分类包装）；句柄损坏（非 JSON / 非对象）
 * - 句柄原子写内容断言 + apiKey 绝不进句柄
 * - enrollViaHttp 真 HTTP 路径（全局 fetch mock + fake timers 过轮询 sleep）：
 *   配置缺失 / 网络不可达 / 远端 4xx 附 request_id / 缺 voice_id / 轮询 OK / FAILED / 超时
 * - synthViaWs 真 ws 路径（本地 ws server）：run-task 报文形状 / 二进制帧拼合 /
 *   instruction 非空才下发 / task-failed voice 失效 → VoiceIdInvalidError / 提前关闭
 */
import { AddressInfo } from 'node:net'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import WebSocket, { WebSocketServer } from 'ws'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AliyunAudioGenerator, VoiceIdInvalidError, type AliyunAudioDeps, type EnrollInput, type SynthInput } from '../../src/generate/providers/aliyun-audio.ts'
import type { GenerateAudioAliyunConfig } from '../../src/schema.ts'

const CONFIG: GenerateAudioAliyunConfig = {
  enabled: true,
  model: 'qwen-audio-3.1-tts-plus',
  baseUrl: '', // ws 测试里逐用例给（本地 server 端口）
  enrollBaseUrl: 'https://enroll.test',
  apiKey: 'SECRET-API-KEY-42',
  instruction: '默认语气：平稳',
  preprocess: true,
  volumeNormalization: true,
  maxPromptAudioLength: 30,
  retentionDays: 7,
}

const FIXED_NOW = new Date('2026-11-19T08:30:00.000Z')
const NOW = () => FIXED_NOW

let dataHome: string
let voiceDir: string
let handlePath: string

beforeEach(() => {
  dataHome = mkdtempSync(join(tmpdir(), 'dsh-media-gen-aliyun-'))
  voiceDir = join(dataHome, 'media', 'generate', 'voice', 'tone', 'tester')
  mkdirSync(voiceDir, { recursive: true })
  writeFileSync(join(voiceDir, 'src.wav'), Buffer.from([0x52, 0x49, 0x46, 0x46]))
  handlePath = join(voiceDir, 'handle.json')
  writeFileSync(handlePath, JSON.stringify({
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
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

function makeGenerator(overrides?: {
  config?: Partial<GenerateAudioAliyunConfig>
  deps?: AliyunAudioDeps
}) {
  return new AliyunAudioGenerator(
    { ...CONFIG, ...(overrides?.config ?? {}) },
    { dataHome: () => dataHome, now: NOW, ...(overrides?.deps ?? {}) },
  )
}

const GEN_INPUT = { text: '你好', voice: 'tester', language: 'ja', model: CONFIG.model, instruction: '语气欢快', rate: 1.2, volume: 60, pitch: 0.9 }

/** 预置合法句柄（voiceId + 绑模一致 → 走正常复用） */
function writeHandle(handle?: Record<string, unknown>): void {
  writeFileSync(handlePath, JSON.stringify({
    voiceId: 'voice-existing',
    targetModel: CONFIG.model,
    language: 'ja',
    durationMs: 10000,
    description: 'tester',
    referencePrompt: '',
    referenceRate: 1.0,
    referencePitch: 1.0,
    referenceVolume: 50,
    ...(handle ?? {}),
  }))
}

function writeHandleAt(dir: string): void {
  writeFileSync(join(dir, 'handle.json'), JSON.stringify({
    voiceId: null,
    targetModel: null,
    language: 'ja',
    durationMs: null,
    description: '',
    referencePrompt: '',
    referenceRate: 1.0,
    referencePitch: 1.0,
    referenceVolume: 50,
  }))
}

describe('七步自愈 — ①②③ 前置校验', () => {
  it('① voice 为空 → 可读错误（提醒先加音色文件）', async () => {
    const gen = makeGenerator()
    await expect(gen.generateAudio({ ...GEN_INPUT, voice: '' })).rejects.toThrowError(/未指定音色/)
  })

  it('② 音色文件夹/句柄不存在 → 可读错误（含路径）', async () => {
    const gen = makeGenerator()
    await expect(gen.generateAudio({ ...GEN_INPUT, voice: 'ghost' })).rejects.toThrowError(/音色句柄不存在：.*tone[\\/]ghost[\\/]handle\.json/)
  })

  it('③ 文件夹内无源音频（只有 handle.json）→ 可读错误', async () => {
    // 独立音色文件夹：只放 handle.json、无源音频
    const emptyDir = join(dataHome, 'media', 'generate', 'voice', 'tone', 'novoice')
    mkdirSync(emptyDir, { recursive: true })
    writeFileSync(join(emptyDir, 'handle.json'), JSON.stringify({
      voiceId: 'v', targetModel: CONFIG.model, language: 'ja', durationMs: null,
      description: '', referencePrompt: '', referenceRate: 1, referencePitch: 1, referenceVolume: 50,
    }))
    const gen = makeGenerator()
    await expect(gen.generateAudio({ ...GEN_INPUT, voice: 'novoice' })).rejects.toThrowError(/音色文件夹内没有源音频素材/)
  })

  it('datahome 未注入（构造缺省）→ 内部错误', async () => {
    const gen = new AliyunAudioGenerator(CONFIG, {
      synth: async () => new Uint8Array([1]),
      now: NOW,
      // 不注入 dataHome
    })
    await expect(gen.generateAudio(GEN_INPUT)).rejects.toThrowError(/datahome 未注入（内部错误）/)
  })
})

describe('七步自愈 — ④ 句柄缺 → 复刻建音色写句柄', () => {
  it('首调触发复刻：enroll 收到四要素，句柄原子落盘，apiKey 绝不进句柄', async () => {
    const enrollCalls: EnrollInput[] = []
    const synthCalls: SynthInput[] = []
    const gen = makeGenerator({
      deps: {
        enrollVoice: async (input) => {
          enrollCalls.push(input)
          // 原子写验证：rename 后句柄立即可读
          return { voiceId: 'voice-new-1', targetModel: input.targetModel, language: 'zh', durationMs: 12000 }
        },
        synth: async (input) => { synthCalls.push(input); return new Uint8Array([9, 9]) },
      },
    })
    const bytes = await gen.generateAudio(GEN_INPUT)
    expect(Array.from(bytes)).toEqual([9, 9])
    // enroll 入参
    expect(enrollCalls[0]!.enrollBaseUrl).toBe('https://enroll.test')
    expect(enrollCalls[0]!.apiKey).toBe('SECRET-API-KEY-42')
    expect(enrollCalls[0]!.targetModel).toBe('qwen-audio-3.1-tts-plus')
    expect(enrollCalls[0]!.language).toBe('ja')
    expect(enrollCalls[0]!.preprocess).toBe(true)
    expect(enrollCalls[0]!.volumeNormalization).toBe(true)
    expect(enrollCalls[0]!.maxPromptAudioLength).toBe(30)
    expect(enrollCalls[0]!.audioDataUri).toBe(`data:audio/wav;base64,${Buffer.from([0x52, 0x49, 0x46, 0x46]).toString('base64')}`)
    // 句柄内容
    const raw = readFileSync(handlePath, 'utf8')
    expect(raw).not.toContain('SECRET-API-KEY') // apiKey 绝不进句柄
    const handle = JSON.parse(raw)
    expect(handle).toEqual({
      voiceId: 'voice-new-1', targetModel: 'qwen-audio-3.1-tts-plus',
      language: 'ja', durationMs: null, description: 'tester',
      referencePrompt: '', referenceRate: 1, referencePitch: 1, referenceVolume: 50,
    })
    // synth 用新 voiceId；instruction 用入参（非 conf 默认）
    expect(synthCalls[0]!.voiceId).toBe('voice-new-1')
    expect(synthCalls[0]!.instruction).toBe('语气欢快')
    expect(synthCalls[0]!.rate).toBe(1.2)
    expect(synthCalls[0]!.volume).toBe(60)
    expect(synthCalls[0]!.pitch).toBe(0.9)
    expect(synthCalls[0]!.baseUrl).toBe('') // CONFIG.baseUrl（此用例不连 ws）
    expect(synthCalls[0]!.model).toBe('qwen-audio-3.1-tts-plus')
    expect(synthCalls[0]!.language).toBe('ja')
    expect(synthCalls[0]!.apiKey).toBe('SECRET-API-KEY-42')
    expect(synthCalls[0]!.text).toBe('你好')
  })

  it('instruction 入参为空 → 用 conf 默认语气', async () => {
    const synthCalls: SynthInput[] = []
    const gen = makeGenerator({
      deps: {
        synth: async (i) => { synthCalls.push(i); return new Uint8Array([1]) },
        enrollVoice: async (i) => ({ voiceId: 'v-ins', targetModel: i.targetModel }), // 无句柄 → 先复刻
      },
    })
    await gen.generateAudio({ ...GEN_INPUT, instruction: '' })
    expect(synthCalls[0]!.instruction).toBe('默认语气：平稳')
  })

  it('复刻失败（未分类）→ 包装「复刻失败（未分类错误）」', async () => {
    const gen = makeGenerator({ deps: { enrollVoice: async () => { throw new Error('mystery boom') } } })
    await expect(gen.generateAudio(GEN_INPUT)).rejects.toThrowError(/复刻失败（未分类错误）：mystery boom/)
  })

  it('复刻失败（已分类）原样透传（不重复包装）', async () => {
    const gen = makeGenerator({ deps: { enrollVoice: async () => { throw new Error('网络错误：复刻请求不可达（fetch failed）。') } } })
    await expect(gen.generateAudio(GEN_INPUT)).rejects.toThrowError(/^网络错误：复刻请求不可达/)
  })
})

describe('七步自愈 — ⑤ 句柄校验', () => {
  function synthSpy() {
    const calls: SynthInput[] = []
    return { calls, synth: async (i: SynthInput) => { calls.push(i); return new Uint8Array([1]) } }
  }

  it('正常复用：句柄 voiceId + 绑模一致 → 直接合成，零复刻', async () => {
    writeHandle()
    const { calls, synth } = synthSpy()
    const gen = makeGenerator({ deps: { synth } })
    await gen.generateAudio(GEN_INPUT)
    expect(calls[0]!.voiceId).toBe('voice-existing')
    expect(readFileSync(handlePath, 'utf8')).toContain('voice-existing') // 句柄未动
  })

  it('句柄 voiceId 为空串 → 走④重刻覆盖', async () => {
    writeHandle({ voiceId: '' })
    const { calls, synth } = synthSpy()
    let enrollCount = 0
    const gen = makeGenerator({
      deps: { synth, enrollVoice: async (i) => { enrollCount++; return { voiceId: 'voice-re', targetModel: i.targetModel } } },
    })
    await gen.generateAudio(GEN_INPUT)
    expect(enrollCount).toBe(1)
    expect(calls[0]!.voiceId).toBe('voice-re')
    expect(JSON.parse(readFileSync(handlePath, 'utf8')).voiceId).toBe('voice-re')
  })

  it('句柄 voiceId 为 null → 走④重刻覆盖', async () => {
    writeHandle({ voiceId: null })
    const { calls, synth } = synthSpy()
    const gen = makeGenerator({
      deps: { synth, enrollVoice: async (i) => ({ voiceId: 'voice-re2', targetModel: i.targetModel }) },
    })
    await gen.generateAudio(GEN_INPUT)
    expect(calls[0]!.voiceId).toBe('voice-re2')
  })

  it('绑模漂移（targetModel ≠ 调用 model）→ 直接报错，不静默换模型', async () => {
    writeHandle({ targetModel: 'qwen-audio-2.0-legacy' })
    const { calls, synth } = synthSpy()
    const gen = makeGenerator({
      deps: { synth, enrollVoice: async (i) => ({ voiceId: 'voice-drift', targetModel: i.targetModel }) },
    })
    await expect(gen.generateAudio(GEN_INPUT)).rejects.toThrowError(/调用 model=.* 与音色句柄 targetModel=qwen-audio-2\.0-legacy 不一致/)
    expect(calls).toHaveLength(0)
  })

  it('句柄损坏（非 JSON）→ 「音色句柄损坏」可读错误，提示删 handle.json', async () => {
    writeFileSync(handlePath, '{corrupted')
    const gen = makeGenerator({ deps: { synth: async () => new Uint8Array([1]) } })
    await expect(gen.generateAudio(GEN_INPUT)).rejects.toThrowError(/音色句柄损坏（.*handle\.json）.*请修正 handle\.json 后重试/)
  })

  it('句柄损坏（JSON 非对象，数组）→ 「内容不是对象」可读错误', async () => {
    writeFileSync(handlePath, '[1,2,3]')
    const gen = makeGenerator({ deps: { synth: async () => new Uint8Array([1]) } })
    await expect(gen.generateAudio(GEN_INPUT)).rejects.toThrowError(/音色句柄损坏（.*）：内容不是对象/)
  })

  it('readVoiceHandle 读到 null（JSON null）→ 非对象错误', async () => {
    writeFileSync(handlePath, 'null')
    const gen = makeGenerator({ deps: { synth: async () => new Uint8Array([1]) } })
    await expect(gen.generateAudio(GEN_INPUT)).rejects.toThrowError(/内容不是对象/)
  })
})

describe('七步自愈 — ⑥ 合成失效自动重刻一次重试 / ⑦ 错误分类', () => {
  it('voiceId 失效 → 自动重刻一次并重试成功（第二个 voiceId 进 synth）', async () => {
    writeHandle()
    const synthCalls: SynthInput[] = []
    let enrollCount = 0
    const gen = makeGenerator({
      deps: {
        enrollVoice: async (i) => { enrollCount++; return { voiceId: `voice-retry-${enrollCount}`, targetModel: i.targetModel } },
        synth: async (i) => {
          synthCalls.push(i)
          if (synthCalls.length === 1) throw new VoiceIdInvalidError('远端指认音色失效：voice id expired')
          return new Uint8Array([7])
        },
      },
    })
    const bytes = await gen.generateAudio(GEN_INPUT)
    expect(Array.from(bytes)).toEqual([7])
    expect(enrollCount).toBe(1) // 只自动重刻一次
    expect(synthCalls).toHaveLength(2)
    expect(synthCalls[0]!.voiceId).toBe('voice-existing')
    expect(synthCalls[1]!.voiceId).toBe('voice-retry-1')
    expect(JSON.parse(readFileSync(handlePath, 'utf8')).voiceId).toBe('voice-retry-1')
  })

  it('重刻再败 → 报「重刻失败（未分类错误）」', async () => {
    writeHandle()
    let enrollCount = 0
    const gen = makeGenerator({
      deps: {
        enrollVoice: async () => { enrollCount++; throw new Error(`enroll down ${enrollCount}`) },
        synth: async () => { throw new VoiceIdInvalidError('远端指认音色失效：gone') },
      },
    })
    // enrollAndWriteHandle 不内包 classify——⑥ 步再败由外层 classify('重刻') 统一包装（⑦）
    await expect(gen.generateAudio(GEN_INPUT)).rejects.toThrowError(/重刻失败（未分类错误）：enroll down 1/)
  })

  it('普通合成错误（未分类）→ 「合成失败（未分类错误）」', async () => {
    writeHandle()
    const gen = makeGenerator({ deps: { synth: async () => { throw new Error('ws boom') } } })
    await expect(gen.generateAudio(GEN_INPUT)).rejects.toThrowError(/合成失败（未分类错误）：ws boom/)
  })

  it('已分类错误原样透传（网络超时/远端/配置缺失等前缀不二次包装）', async () => {
    writeHandle()
    const cases = [
      '网络超时：ws 合成 60s 未收齐音频帧。',
      '远端合成失败：quota exceeded',
      '配置缺失：media.generate.audio.aliyun.baseUrl 未配置（合成端点 wss://...）。',
      '配置错误：合成端点连接失败：bad url',
      '音色文件夹不存在：/x',
      '音色句柄损坏（/x）：bad json',
      'HTTP 401: unauthorized',
      '复刻失败：远端返回 status=FAILED',
    ]
    for (const message of cases) {
      const gen = makeGenerator({ deps: { synth: async () => { throw new Error(message) } } })
      await expect(gen.generateAudio(GEN_INPUT)).rejects.toThrowError(new RegExp(`^${message.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`))
    }
  })

  it('非 Error 抛出 → classify 归一为 Error 并包装', async () => {
    writeHandle()
    const gen = makeGenerator({ deps: { synth: async () => { throw 'string-boom' } } })
    await expect(gen.generateAudio(GEN_INPUT)).rejects.toThrowError(/合成失败（未分类错误）：string-boom/)
  })
})

describe('enrollViaHttp — 真 HTTP 复刻路径（fetch mock + fake timers）', () => {
  let fetchCalls: Array<{ url: string, body: Record<string, unknown>, headers: Record<string, string> }>
  let queue: Array<() => Promise<Response> | Response>

  function setupFetch(): void {
    fetchCalls = []
    queue = []
    vi.stubGlobal('fetch', vi.fn(async (url: unknown, init: unknown) => {
      const i = init as RequestInit
      fetchCalls.push({
        url: String(url),
        body: JSON.parse(String(i.body)) as Record<string, unknown>,
        headers: i.headers as Record<string, string>,
      })
      return queue.shift()!()
    }))
  }

  function genWithoutEnrollInject(basePatch?: Partial<GenerateAudioAliyunConfig>) {
    return makeGenerator({
      config: basePatch,
      deps: { synth: async () => new Uint8Array([1]) }, // 不注入 enrollVoice → 走真 HTTP
    })
  }

  it('enrollBaseUrl 为空 → 配置缺失错误（不发请求）', async () => {
    setupFetch()
    const gen = genWithoutEnrollInject({ enrollBaseUrl: '' })
    await expect(gen.generateAudio(GEN_INPUT)).rejects.toThrowError(/配置缺失：media\.generate\.audio\.aliyun\.enrollBaseUrl 未配置/)
    expect(fetchCalls).toHaveLength(0)
  })

  it('apiKey 为空 → 配置缺失错误', async () => {
    setupFetch()
    const gen = genWithoutEnrollInject({ apiKey: '' })
    await expect(gen.generateAudio(GEN_INPUT)).rejects.toThrowError(/配置缺失：media\.generate\.audio\.aliyun\.apiKey 未配置/)
  })

  it('create_voice 网络不可达（TypeError）→ 「网络错误：复刻请求不可达」', async () => {
    setupFetch()
    queue.push(async () => { throw new TypeError('fetch failed') })
    const gen = genWithoutEnrollInject()
    await expect(gen.generateAudio(GEN_INPUT)).rejects.toThrowError(/网络错误：复刻请求不可达（fetch failed）/)
  })

  it('create_voice 远端 4xx → 附 request_id 与响应摘要', async () => {
    setupFetch()
    queue.push(async () => new Response('invalid api key', {
      status: 401, headers: { 'x-dashscope-request-id': 'req-abc-123' },
    }))
    const gen = genWithoutEnrollInject()
    await expect(gen.generateAudio(GEN_INPUT)).rejects.toThrowError(
      /远端 401：create_voice 失败（request_id: req-abc-123）：invalid api key/,
    )
  })

  it('create_voice 响应缺 voice_id → 可读错误（附响应摘要）', async () => {
    setupFetch()
    queue.push(async () => new Response(JSON.stringify({ output: {} }), { status: 200 }))
    const gen = genWithoutEnrollInject()
    await expect(gen.generateAudio(GEN_INPUT)).rejects.toThrowError(/create_voice 响应缺 voice_id/)
  })

  it('trimSlash：enrollBaseUrl 尾斜杠不产出双斜杠 URL；请求体为官方 model+input 包装', async () => {
    vi.useFakeTimers()
    setupFetch()
    queue.push(async () => new Response(JSON.stringify({ voice_id: 'v-http-1', request_id: 'r1' }), { status: 200 }))
    queue.push(async () => new Response(JSON.stringify({ status: 'OK' }), { status: 200 }))
    const gen = genWithoutEnrollInject({ enrollBaseUrl: 'https://enroll.test/' })
    const promise = gen.generateAudio(GEN_INPUT)
    await vi.advanceTimersByTimeAsync(2000) // 过轮询 sleep
    await promise
    expect(fetchCalls[0]!.url).toBe('https://enroll.test/api/v1/services/audio/tts/customization')
    expect(fetchCalls[0]!.headers.Authorization).toBe('Bearer SECRET-API-KEY-42')
    expect(fetchCalls[0]!.body).toEqual({
      model: 'voice-enrollment',
      input: {
        action: 'create_voice',
        target_model: 'qwen-audio-3.1-tts-plus',
        prefix: 'tester',
        audio: `data:audio/wav;base64,${Buffer.from([0x52, 0x49, 0x46, 0x46]).toString('base64')}`,
        language_hints: ['ja'],
        extra_input: { enable_preprocess: true, enable_volume_normalization: true },
        max_prompt_audio_length: 30,
      },
    })
    expect(fetchCalls[1]!.body).toEqual({
      model: 'voice-enrollment',
      input: { action: 'query_voice', voice_id: 'v-http-1' },
    })

    // 句柄写回
    expect(JSON.parse(readFileSync(handlePath, 'utf8')).voiceId).toBe('v-http-1')
  })

  it('prefix 清洗：音色文件夹名含连字符（voice-ref）→ prefix 仅留字母数字（voiceref）', async () => {
    vi.useFakeTimers()
    setupFetch()
    queue.push(async () => new Response(JSON.stringify({ voice_id: 'v-hyphen', request_id: 'r2' }), { status: 200 }))
    queue.push(async () => new Response(JSON.stringify({ status: 'OK' }), { status: 200 }))
    const hyphenDir = join(dataHome, 'media', 'generate', 'voice', 'tone', 'voice-ref')
    mkdirSync(hyphenDir, { recursive: true })
    writeFileSync(join(hyphenDir, 'src.wav'), Buffer.from([0x52, 0x49, 0x46, 0x46]))
    writeHandleAt(hyphenDir)
    const gen = makeGenerator({
      deps: { synth: async () => new Uint8Array([1]) },
    })
    const promise = gen.generateAudio({ ...GEN_INPUT, voice: 'voice-ref' })
    await vi.advanceTimersByTimeAsync(2000)
    await promise
    expect((fetchCalls[0]!.body.input as { prefix: string }).prefix).toBe('voiceref')
  })

  it('prefix 兜底：中文音色文件夹名剥离后为空 → v+8位哈希（≤10 且字母数字）', async () => {
    vi.useFakeTimers()
    setupFetch()
    queue.push(async () => new Response(JSON.stringify({ voice_id: 'v-cn', request_id: 'r3' }), { status: 200 }))
    queue.push(async () => new Response(JSON.stringify({ status: 'OK' }), { status: 200 }))
    const cnVoice = '加藤惠-正常-日语'
    const cnDir = join(dataHome, 'media', 'generate', 'voice', 'tone', cnVoice)
    mkdirSync(cnDir, { recursive: true })
    writeFileSync(join(cnDir, 'src.wav'), Buffer.from([0x52, 0x49, 0x46, 0x46]))
    writeHandleAt(cnDir)
    const gen = makeGenerator({ deps: { synth: async () => new Uint8Array([1]) } })
    const promise = gen.generateAudio({ ...GEN_INPUT, voice: cnVoice })
    await vi.advanceTimersByTimeAsync(2000)
    await promise
    const prefix = (fetchCalls[0]!.body.input as { prefix: string }).prefix
    expect(prefix).toMatch(/^v[0-9a-f]{8}$/)
    expect(prefix.length).toBeLessThanOrEqual(10)
  })

  it('prefix 截断：超长 ASCII 文件夹名 → 前 6 + 4 位哈希（≤10）', async () => {
    vi.useFakeTimers()
    setupFetch()
    queue.push(async () => new Response(JSON.stringify({ voice_id: 'v-long', request_id: 'r4' }), { status: 200 }))
    queue.push(async () => new Response(JSON.stringify({ status: 'OK' }), { status: 200 }))
    const longVoice = 'averylongvoicename'
    const longDir = join(dataHome, 'media', 'generate', 'voice', 'tone', longVoice)
    mkdirSync(longDir, { recursive: true })
    writeFileSync(join(longDir, 'src.wav'), Buffer.from([0x52, 0x49, 0x46, 0x46]))
    writeHandleAt(longDir)
    const gen = makeGenerator({ deps: { synth: async () => new Uint8Array([1]) } })
    const promise = gen.generateAudio({ ...GEN_INPUT, voice: longVoice })
    await vi.advanceTimersByTimeAsync(2000)
    await promise
    const prefix = (fetchCalls[0]!.body.input as { prefix: string }).prefix
    expect(prefix).toMatch(/^averyl[0-9a-f]{4}$/)
    expect(prefix.length).toBeLessThanOrEqual(10)
  })

  it('轮询 query_voice：状态在 output 嵌套、大小写混合（output.status=succeeded）→ 收敛', async () => {
    vi.useFakeTimers()
    setupFetch()
    queue.push(async () => new Response(JSON.stringify({ output: { voice_id: 'v-nest' } }), { status: 200 }))
    queue.push(async () => new Response(JSON.stringify({ output: { status: 'Succeeded' } }), { status: 200 }))
    const gen = genWithoutEnrollInject()
    const promise = gen.generateAudio(GEN_INPUT)
    await vi.advanceTimersByTimeAsync(2000)
    await promise
    expect(JSON.parse(readFileSync(handlePath, 'utf8')).voiceId).toBe('v-nest')
  })

  it('轮询 FAILED → 「复刻失败：远端返回 status=FAILED」', async () => {
    vi.useFakeTimers()
    setupFetch()
    queue.push(async () => new Response(JSON.stringify({ voice_id: 'v-fail', request_id: 'r9' }), { status: 200 }))
    queue.push(async () => new Response(JSON.stringify({ status: 'FAILED' }), { status: 200 }))
    const gen = genWithoutEnrollInject()
    const promise = gen.generateAudio(GEN_INPUT)
    const captured = promise.then(() => null, (e: Error) => e) as Promise<Error | null>
    await vi.advanceTimersByTimeAsync(2000)
    const error = await captured
    expect(error).not.toBeNull()
    expect(error!.message).toContain('复刻失败：远端返回 status=FAILED')
    expect(error!.message).toContain('voice_id=v-fail')
    expect(error!.message).toContain('request_id=r9')
  })

  it('轮询超时（60s 不收敛）→ 「网络超时：复刻轮询 60s 未收敛」', async () => {
    vi.useFakeTimers()
    setupFetch()
    queue.push(async () => new Response(JSON.stringify({ voice_id: 'v-slow' }), { status: 200 }))
    // PENDING  forever
    for (let i = 0; i < 40; i++) queue.push(async () => new Response(JSON.stringify({ status: 'PENDING' }), { status: 200 }))
    const gen = genWithoutEnrollInject()
    const promise = gen.generateAudio(GEN_INPUT)
    const captured = promise.then(() => null, (e: Error) => e) as Promise<Error | null>
    await vi.advanceTimersByTimeAsync(65_000)
    const error = await captured
    expect(error).not.toBeNull()
    expect(error!.message).toContain('网络超时：复刻轮询 60s 未收敛')
    expect(error!.message).toContain('voice_id=v-slow')
    expect(fetchCalls.length).toBeGreaterThan(2) // create + 多次轮询
  })

  it('轮询网络中断 → 「网络错误：复刻轮询不可达」', async () => {
    vi.useFakeTimers()
    setupFetch()
    queue.push(async () => new Response(JSON.stringify({ voice_id: 'v-x' }), { status: 200 }))
    queue.push(async () => { throw new Error('socket hang up') })
    const gen = genWithoutEnrollInject()
    const promise = gen.generateAudio(GEN_INPUT)
    const captured = promise.then(() => null, (e: Error) => e) as Promise<Error | null>
    await vi.advanceTimersByTimeAsync(2000)
    const error = await captured
    expect(error).not.toBeNull()
    expect(error!.message).toContain('网络错误：复刻轮询不可达：socket hang up')
  })
})

describe('synthViaWs — 真 ws 路径（本地 ws server）', () => {
  let server: WebSocketServer
  let port: number
  let received: Array<Record<string, unknown>>
  let binaryChunks: Buffer[]

  beforeEach(async () => {
    received = []
    binaryChunks = []
    server = new WebSocketServer({ port: 0, host: '127.0.0.1' })
    await new Promise<void>((resolve) => server.on('listening', resolve))
    port = (server.address() as AddressInfo).port
    server.on('connection', (socket, req) => {
      expect(req.headers.authorization).toBe('Bearer SECRET-API-KEY-42')
      socket.on('message', (data: WebSocket.RawData, isBinary: boolean) => {
        if (isBinary) return
        received.push(JSON.parse(String(data)) as Record<string, unknown>)
        const header = received.at(-1)!.header as Record<string, unknown>
        const event = String(header.event ?? header.action) // run-task 系用 action；task-* 系用 event
        if (event === 'run-task') {
          socket.send(JSON.stringify({ header: { event: 'task-started', task_id: header.task_id } }))
        }
        if (event === 'finish-task') {
          socket.send(Buffer.from([1, 2, 3])) // 二进制音频帧
          socket.send(Buffer.from([4, 5]))
          socket.send(JSON.stringify({ header: { event: 'task-finished', task_id: header.task_id } }))
        }
      })
      socket.on('close', () => { /* 客户端收尾 */ })
    })
  })

  afterEach(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()))
  })

  function wsGen(extraDeps?: AliyunAudioDeps, configPatch?: Partial<GenerateAudioAliyunConfig>) {
    return makeGenerator({
      config: { baseUrl: `ws://127.0.0.1:${port}`, ...(configPatch ?? {}) },
      deps: extraDeps, // 不注入 synth → 走真 ws
    })
  }

  it('三段式协议：run-task 报文形状 → task-started 后发 continue/finish → 收帧拼合', async () => {
    writeHandle()
    const gen = wsGen()
    const bytes = await gen.generateAudio(GEN_INPUT)
    expect(Array.from(bytes)).toEqual([1, 2, 3, 4, 5])
    // 三条文本消息：run-task / continue-task / finish-task
    expect(received.map((m) => (m.header as Record<string, unknown>).action)).toEqual(['run-task', 'continue-task', 'finish-task'])
    // run-task 报文与 dashscope SDK 逐字段一致
    const runTask = received[0]!
    expect(runTask.header).toMatchObject({ action: 'run-task', streaming: 'duplex' })
    expect(typeof (runTask.header as Record<string, unknown>).task_id).toBe('string')
    expect(runTask.payload).toMatchObject({
      task_group: 'audio', task: 'tts', function: 'SpeechSynthesizer',
      model: 'qwen-audio-3.1-tts-plus', input: {},
    })
    expect((runTask.payload as Record<string, unknown>).parameters).toMatchObject({
      text_type: 'PlainText', voice: 'voice-existing', format: 'mp3', sample_rate: 24000,
      rate: 1.2, volume: 60, pitch: 0.9,
      instruction: '语气欢快', // 非空 instruction 挂 parameters
    })
    // continue-task / finish-task 带 task_id 与 duplex
    const ids = new Set(received.map((m) => (m.header as Record<string, unknown>).task_id))
    expect(ids.size).toBe(1) // 同一 task_id
    expect(received[1]!.payload).toEqual({ input: { text: '你好' } })
    expect(received[2]!.payload).toEqual({ input: {} })
  })

  it('instruction 为空且 conf 默认为空 → parameters 不含 instruction 键（SDK 同款：非空才下发）', async () => {
    writeHandle()
    const gen = wsGen(undefined, { instruction: '' }) // conf 默认语气也为空 → 真不下发
    await gen.generateAudio({ ...GEN_INPUT, instruction: '' })
    const params = (received[0]!.payload as Record<string, unknown>).parameters as Record<string, unknown>
    expect('instruction' in params).toBe(false)
  })

  it('baseUrl 为空 → 配置缺失错误（不连 ws）', async () => {
    writeHandle()
    const gen = makeGenerator({ deps: {} }) // 无 synth 注入且 baseUrl=''
    await expect(gen.generateAudio(GEN_INPUT)).rejects.toThrowError(/配置缺失：media\.generate\.audio\.aliyun\.baseUrl 未配置/)
  })

  it('非 JSON 文本帧被忽略，不中断收帧', async () => {
    writeHandle()
    // 在 run-task 响应前先塞一条非 JSON 文本帧
    server.removeAllListeners('connection')
    server.on('connection', (socket) => {
      socket.on('message', (data: WebSocket.RawData, isBinary: boolean) => {
        if (isBinary) return
        const msg = JSON.parse(String(data)) as Record<string, unknown>
        received.push(msg)
        const header = msg.header as Record<string, unknown>
        const event = String(header.event ?? header.action) // run-task 系用 action；task-* 系用 event
        if (event === 'run-task') {
          socket.send('not-json-text')
          socket.send(JSON.stringify({ header: { event: 'task-started' } }))
        }
        if (event === 'finish-task') {
          socket.send(JSON.stringify({ header: { event: 'task-finished' } }))
        }
      })
    })
    const gen = wsGen()
    const bytes = await gen.generateAudio(GEN_INPUT)
    expect(bytes.length).toBe(0) // 无音频帧也能收尾（空字节合法返回）
  })

  it('task-failed 含 voice → VoiceIdInvalidError（触发自动重刻重试一次）', async () => {
    writeHandle()
    let enrollCount = 0
    server.removeAllListeners('connection')
    server.on('connection', (socket) => {
      socket.on('message', (data: WebSocket.RawData, isBinary: boolean) => {
        if (isBinary) return
        const msg = JSON.parse(String(data)) as Record<string, unknown>
        const hdr = msg.header as Record<string, unknown>
        if (String(hdr.event ?? hdr.action) === 'run-task') {
          socket.send(JSON.stringify({
            header: { event: 'task-failed', error_message: 'voice id not found: voice-existing' },
          }))
        }
      })
    })
    const gen = wsGen({
      enrollVoice: async (i) => { enrollCount++; return { voiceId: 'voice-ws-re', targetModel: i.targetModel } },
      // synth 不注入 → 第二次重试仍走真 ws，会再次 task-failed；
      // 这里靠「重刻一次」断言：重试前的 enroll 已发生
    })
    await expect(gen.generateAudio(GEN_INPUT)).rejects.toThrow() // 重试仍失败（ws 仍 task-failed）……
    expect(enrollCount).toBe(1) // ……但自动重刻确实发生了一次
  })

  it('task-failed 含「音色」中文 → 同样归类 VoiceIdInvalidError', async () => {
    writeHandle()
    server.removeAllListeners('connection')
    server.on('connection', (socket) => {
      socket.on('message', (data: WebSocket.RawData, isBinary: boolean) => {
        if (isBinary) return
        const msg = JSON.parse(String(data)) as Record<string, unknown>
        const hdr = msg.header as Record<string, unknown>
        if (String(hdr.event ?? hdr.action) === 'run-task') {
          socket.send(JSON.stringify({ header: { event: 'error', message: '音色已过期' } }))
        }
      })
    })
    const gen = wsGen({
      enrollVoice: async (i) => ({ voiceId: 'v-re', targetModel: i.targetModel }),
    })
    // 重试仍失败（第二次 ws 连接同样报错），但错误原文应是「远端指认音色失效」而非「远端合成失败」
    await expect(gen.generateAudio(GEN_INPUT)).rejects.toThrowError(/远端指认音色失效/)
  })

  it('task-failed 与音色无关 → 「远端合成失败：<detail>」', async () => {
    writeHandle()
    server.removeAllListeners('connection')
    server.on('connection', (socket) => {
      socket.on('message', (data: WebSocket.RawData, isBinary: boolean) => {
        if (isBinary) return
        const msg = JSON.parse(String(data)) as Record<string, unknown>
        const hdr = msg.header as Record<string, unknown>
        if (String(hdr.event ?? hdr.action) === 'run-task') {
          socket.send(JSON.stringify({ header: { event: 'task-failed', error_message: 'quota exceeded' } }))
        }
      })
    })
    const gen = wsGen()
    await expect(gen.generateAudio(GEN_INPUT)).rejects.toThrowError(/远端合成失败：quota exceeded/)
  })

  it('连接被远端关闭（未收 task-finished）→ 可读错误', async () => {
    writeHandle()
    server.removeAllListeners('connection')
    server.on('connection', (socket) => {
      socket.on('message', (_d: WebSocket.RawData, isBinary: boolean) => {
        if (!isBinary) socket.close()
      })
    })
    const gen = wsGen()
    await expect(gen.generateAudio(GEN_INPUT)).rejects.toThrowError(/网络错误：ws 合成连接被远端关闭（未收到 task-finished）/)
  })

  it('ws 连接错误（端口未监听）→ 「网络错误：ws 合成连接失败」', async () => {
    writeHandle()
    // 找一个确定没监听的端口：server 关掉后再用其端口
    const deadPort = port
    await new Promise<void>((resolve) => server.close(() => resolve()))
    server = new WebSocketServer({ port: 0, host: '127.0.0.1' }) // 占位避免 afterEach 炸
    await new Promise<void>((resolve) => server.on('listening', resolve))
    const gen = makeGenerator({
      config: { baseUrl: `ws://127.0.0.1:${deadPort}` },
      deps: {},
    })
    await expect(gen.generateAudio(GEN_INPUT)).rejects.toThrowError(/网络错误：ws 合成连接失败/)
  })
})

describe('句柄原子写 — 写一半不可见（tmp + rename）', () => {
  it('writeVoiceHandle 经 tmp 文件 rename（目标立即可读且无 tmp 残留）', async () => {
    const gen = makeGenerator({
      deps: {
        enrollVoice: async (i) => ({ voiceId: 'v-atomic', targetModel: i.targetModel }),
        synth: async () => new Uint8Array([1]),
      },
    })
    await gen.generateAudio(GEN_INPUT)
    expect(existsSync(handlePath)).toBe(true)
    const files = (await import('node:fs')).readdirSync(voiceDir)
    expect(files.some((f) => f.endsWith('.tmp'))).toBe(false)
    // JSON 完整可读（rename 原子性：不会读到半包）
    expect(JSON.parse(readFileSync(handlePath, 'utf8')).voiceId).toBe('v-atomic')
  })

  it('手工验证 renameSync 语义存在（模拟并发读半包防护的写入路径）', () => {
    // 直接走同形状的原子写，断言 tmp → rename 后可读
    const tmp = join(voiceDir, '.handle.json.0.tmp')
    writeFileSync(tmp, JSON.stringify({ voiceId: 'v-manual' }))
    renameSync(tmp, handlePath)
    expect(JSON.parse(readFileSync(handlePath, 'utf8')).voiceId).toBe('v-manual')
    expect(existsSync(tmp)).toBe(false)
  })
})
