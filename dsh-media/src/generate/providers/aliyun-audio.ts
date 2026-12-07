/**
 * audio×aliyun 实现（media-prime.md §实现同步）：语音生成——ws 合成 + HTTP 复刻
 * + 音色七步自愈状态机（拍板：自愈收在实现内，工具层薄编排不感知音色）。
 * 预建音色型厂商实现：音色资产（源文件 + handle.json）长期持有在
 * <datahome>/media/generate/voice/tone/<voice>/（新版设计拍板：tone/ 子层）；
 * handle 是参考卡 + 运行时状态：语言/描述/参考提示词/参考参数由人写，
 * voiceId/targetModel/durationMs 由本实现回写；handle 缺失直接报错，不自动创建。
 * 语言强制与调用 language 一致；复刻请求必须带 language_hints 与预处理参数。
 * 复刻音色绑死 target_model，换 model 必须重刻（句柄校验第⑤步兜住）。
 * 七步每步失败给对应可读错误，都是实现内部行为，不交给 agent 决策；
 * 实时上传型厂商实现（别家，将来）各自实现自己的音色逻辑（或无音色概念直接合成）。
 * apiKey 只经 conf 进构造，不进日志、不进句柄、不进产物。
 * 与 napcat 旧版的差异：datahome 经构造 deps 惰性 getter 注入（media 独立，无
 * getDefaultAgentDataHome 兜底），缺失即抛内部错误。
 */
import { createHash, randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import WebSocket from 'ws'
import type { GenerateAudioAliyunConfig } from '../../schema.ts'
import type { AudioGenerateInput, GenerateCellDeps, MediaGenerator, VoiceEnrollment } from '../../core/types.ts'
import {
  assertVoiceName, normalizeLanguage, durationMsOf, readVoiceHandle, sourceAudioFile,
  voiceFolder, writeVoiceHandlePatch,
} from '../voice-asset.ts'

/** 复刻入参（HTTP customization 协议面；测试注入假复刻不真发请求）。 */
export interface EnrollInput {
  readonly enrollBaseUrl: string
  readonly apiKey: string
  readonly targetModel: string
  /** 音色名前缀（远端 create_voice 必填且仅认字母数字，拒空/拒连字符——
   *  "prefix should not be empty" / "should be english letter and number"）；
   *  取音色文件夹名剥除非字母数字字符（voice-ref → voiceref）。 */
  readonly prefix: string
  /** 源音频 base64 data URI（免 OSS 直传）。 */
  readonly audioDataUri: string
  /** 参考音频/合成语言（如 ja）；强制传 language_hints。 */
  readonly language: string
  /** 参考音频预处理开关。 */
  readonly preprocess: boolean
  /** 参考音频音量归一化开关。 */
  readonly volumeNormalization: boolean
  /** 参考音频最大使用秒数。 */
  readonly maxPromptAudioLength: number
}

/** ws 合成入参（测试注入假合成不真连 wss）。instruction 挂 payload.parameters
 *  （官方 SDK 同款落点，非空才下发，SDK 文档上限 128 字）；rate/volume/pitch
 *  同挂 parameters（SDK 同款落点，aliyun 家支持，别家将来各自决定是否认）。 */
export interface SynthInput {
  readonly baseUrl: string
  readonly apiKey: string
  readonly model: string
  readonly voiceId: string
  readonly language: string
  readonly text: string
  readonly instruction: string
  /** 语速倍率（SDK 默认 1.0）。 */
  readonly rate: number
  /** 音量 0-100（SDK 默认 50）。 */
  readonly volume: number
  /** 音高倍率（SDK 默认 1.0）。 */
  readonly pitch: number
}

/** 远端指认 voiceId 失效（过期/被删）——实现内第⑥步据此自动重刻一次重试。 */
export class VoiceIdInvalidError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'VoiceIdInvalidError'
  }
}

/** 实现的运行依赖（全可选，测试注入口）：datahome/时钟/复刻/ws 合成。 */
export interface AliyunAudioDeps extends GenerateCellDeps {
  /** 复刻注入口（create_voice → 轮询 query_voice 合并为一次调用）。 */
  readonly enrollVoice?: (input: EnrollInput) => Promise<VoiceEnrollment>
  /** ws 合成注入口。 */
  readonly synth?: (input: SynthInput) => Promise<Uint8Array>
}

/** 复刻轮询：2s 步长、60s 上限。 */
const ENROLL_POLL_INTERVAL_MS = 2000
const ENROLL_POLL_TIMEOUT_MS = 60_000
/** ws 合成整体超时（连接 + 收帧）。 */
const SYNTH_TIMEOUT_MS = 60_000

export class AliyunAudioGenerator implements MediaGenerator {
  private readonly dataHomeFn: () => string
  private readonly enrollVoiceFn: (input: EnrollInput) => Promise<VoiceEnrollment>
  private readonly synthFn: (input: SynthInput) => Promise<Uint8Array>

  constructor(
    private readonly config: GenerateAudioAliyunConfig,
    deps?: AliyunAudioDeps,
  ) {
    // datahome 是惰性 getter：apply 时可能尚未 ready，且 volatile 热更后路径可重取
    this.dataHomeFn = deps?.dataHome ?? (() => {
      throw new Error('datahome 未注入（内部错误）：无法定位音色资产目录。')
    })
    this.enrollVoiceFn = deps?.enrollVoice ?? ((input) => this.enrollViaHttp(input))
    this.synthFn = deps?.synth ?? ((input) => this.synthViaWs(input))
  }

  /** 七步自愈（实现内）：
   *  ① voice/language 合法 → ② 音色文件夹存在 → ③ 源音频存在 → ④ handle 必须存在
   *  （缺失直接报错，不自动创建）→ ⑤ handle 校验（language 一致 / voiceId 空 /
   *  绑模漂移 → 重刻覆盖）→ ⑥ ws 合成（voiceId 失效自动重刻一次重试，再败报错）
   *  → ⑦ 其他错误分类包装（配置缺失/句柄损坏/远端 4xx 附 request_id/网络超时，
   *  各附建议动作）。音色每次由入参 voice 指定，无默认；语言强制与 handle 一致。 */
  async generateAudio(input: AudioGenerateInput): Promise<Uint8Array> {
    assertVoiceName(input.voice)
    const language = normalizeLanguage(input.language)
    const model = input.model !== '' ? input.model : this.config.model
    const voiceId = await this.ensureVoiceId(input.voice, language, model)
    const synthInput: SynthInput = {
      baseUrl: this.config.baseUrl,
      apiKey: this.config.apiKey,
      model,
      voiceId,
      language,
      text: input.text,
      instruction: input.instruction === '' ? this.config.instruction : input.instruction,
      rate: input.rate,
      volume: input.volume,
      pitch: input.pitch,
    }
    try {
      return await this.synthFn(synthInput)
    } catch (error) {
      if (!(error instanceof VoiceIdInvalidError)) throw this.classify(error, '合成')
      // ⑥ 远端指认 voiceId 失效：自动重刻一次重试；再败报错（⑦）
      const renewed = await this.enrollAndWriteHandle(input.voice, language, model).catch((enrollError) => {
        throw this.classify(enrollError, '重刻')
      })
      return await this.synthFn({ ...synthInput, voiceId: renewed.voiceId })
    }
  }

  /** ①–⑤：读 handle、校验语言、拿到可用 voiceId。 */
  private async ensureVoiceId(voice: string, language: string, model: string): Promise<string> {
    const dataHome = this.dataHomeFn()
    // ④ handle 必须存在；缺失直接报错，不自动创建
    const handle = readVoiceHandle(dataHome, voice)
    if (handle.language !== language) {
      throw new Error(`调用 language=${language} 与音色句柄 language=${handle.language} 不一致：该音色只接受 ${handle.language}。`)
    }
    if (handle.targetModel !== null && handle.targetModel !== model) {
      throw new Error(`调用 model=${model} 与音色句柄 targetModel=${handle.targetModel} 不一致：该音色只接受 ${handle.targetModel}。`)
    }
    // ②③ 源音频
    const source = sourceAudioFile(dataHome, voice)
    if (source === undefined) {
      throw new Error(`音色文件夹内没有源音频素材：${voiceFolder(dataHome, voice)}。请放入音色源文件（wav/mp3/m4a 等）。`)
    }
    const durationMs = durationMsOf(source)
    // ⑤ voiceId 可用且绑模一致 → 复用；否则重刻
    if (handle.voiceId !== null && handle.targetModel === model) {
      if (durationMs !== null && handle.durationMs !== durationMs) {
        writeVoiceHandlePatch(dataHome, voice, { durationMs })
      }
      return handle.voiceId
    }
    const enrollment = await this.enrollVoice(voice, language, model).catch((error) => { throw this.classify(error, '复刻') })
    writeVoiceHandlePatch(dataHome, voice, {
      voiceId: enrollment.voiceId,
      targetModel: enrollment.targetModel,
      durationMs,
    })
    return enrollment.voiceId
  }

  /** ④⑤⑥ 共用的重刻 + 写句柄（复刻音色绑死 target_model，重刻即覆盖）。
   *  此处不 classify——⑥ 步再败由调用方 classify('重刻') 统一包装（⑦），
   *  避免先包「复刻」后外层「重刻」被前缀正则透传导致文案不一致。 */
  private async enrollAndWriteHandle(voice: string, language: string, model: string): Promise<VoiceEnrollment> {
    const enrollment = await this.enrollVoice(voice, language, model)
    const dataHome = this.dataHomeFn()
    const source = sourceAudioFile(dataHome, voice)
    const durationMs = source === undefined ? null : durationMsOf(source)
    writeVoiceHandlePatch(dataHome, voice, {
      voiceId: enrollment.voiceId,
      targetModel: enrollment.targetModel,
      durationMs,
    })
    return enrollment
  }

  /** enroll（复刻）：官方协议——
   *  POST {enrollBaseUrl}/api/v1/services/audio/tts/customization，
   *  请求体为 model + input 包装：{ model: 'voice-enrollment',
   *  input: { action: 'create_voice', target_model, prefix, audio(data URI) } }
   *  → 轮询同端点，input.action='query_voice' 至 status=OK。
   *  target_model 取 conf model；prefix 取音色文件夹名剥除非字母数字（远端仅认
   *  字母数字）；audio 用源音频 base64 data URI 直传（免 OSS）。早期私协议（扁平 {action,...}）已被官方拒：Missing model。 */
  private async enrollViaHttp(input: EnrollInput): Promise<VoiceEnrollment> {
    const enrollInput = input
    if (enrollInput.enrollBaseUrl === '') {
      throw new Error('配置缺失：media.generate.audio.aliyun.enrollBaseUrl 未配置（复刻端点 https://...）。')
    }
    if (enrollInput.apiKey === '') {
      throw new Error('配置缺失：media.generate.audio.aliyun.apiKey 未配置。')
    }
    const base = trimSlash(enrollInput.enrollBaseUrl)
    // create_voice
    let created: { voiceId: string, requestId?: string }
    try {
      const res = await fetch(`${base}/api/v1/services/audio/tts/customization`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${enrollInput.apiKey}`,
        },
        body: JSON.stringify({
          model: 'voice-enrollment',
          input: {
            action: 'create_voice',
            target_model: enrollInput.targetModel,
            prefix: enrollInput.prefix,
            audio: enrollInput.audioDataUri,
            language_hints: [enrollInput.language],
            extra_input: {
              enable_preprocess: enrollInput.preprocess,
              enable_volume_normalization: enrollInput.volumeNormalization,
            },
            max_prompt_audio_length: enrollInput.maxPromptAudioLength,
          },
        }),
      })
      if (!res.ok) throw httpError('create_voice', res.status, await res.text(), requestIdOf(res))
      const body = await res.json() as Record<string, unknown>
      const voiceId = pickString(body, ['voice_id', 'voiceId']) ?? pickString(body.output as Record<string, unknown> ?? {}, ['voice_id', 'voiceId'])
      if (voiceId === undefined) throw new Error(`create_voice 响应缺 voice_id：${JSON.stringify(body).slice(0, 200)}`)
      created = { voiceId, requestId: pickString(body, ['request_id', 'requestId']) }
    } catch (error) {
      if (error instanceof Error && (error.message.startsWith('HTTP ') || error.message.startsWith('配置缺失'))) throw error
      if (error instanceof TypeError) throw new Error(`网络错误：复刻请求不可达（${error.message}）。请检查 enrollBaseUrl 与网络。`)
      throw error
    }
    // 轮询 query_voice 至 status=OK
    const deadline = Date.now() + ENROLL_POLL_TIMEOUT_MS
    for (;;) {
      if (Date.now() > deadline) throw new Error(`网络超时：复刻轮询 ${ENROLL_POLL_TIMEOUT_MS / 1000}s 未收敛（voice_id=${created.voiceId}）。可稍后重试。`)
      await sleep(ENROLL_POLL_INTERVAL_MS)
      let res: Response
      try {
        res = await fetch(`${base}/api/v1/services/audio/tts/customization`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${enrollInput.apiKey}`,
          },
          body: JSON.stringify({
            model: 'voice-enrollment',
            input: { action: 'query_voice', voice_id: created.voiceId },
          }),
        })
      } catch (error) {
        throw new Error(`网络错误：复刻轮询不可达：${error instanceof Error ? error.message : String(error)}`)
      }
      if (!res.ok) throw httpError('query_voice', res.status, await res.text(), requestIdOf(res))
      const body = await res.json() as Record<string, unknown>
      const status = (pickString(body, ['status', 'voice_status']) ?? pickString(body.output as Record<string, unknown> ?? {}, ['status', 'voice_status']) ?? '').toUpperCase()
      if (status === 'OK' || status === 'SUCCESS' || status === 'SUCCEEDED') {
        return {
          voiceId: created.voiceId,
          targetModel: enrollInput.targetModel,
        }
      }
      if (status === 'FAILED' || status === 'ERROR') {
        throw new Error(`复刻失败：远端返回 status=${status}（voice_id=${created.voiceId}，request_id=${created.requestId ?? 'unknown'}）。请检查源音频质量后重试。`)
      }
      // PENDING/RUNNING：继续轮询
    }
  }

  /** ws 合成：官方三段式协议（报文与 dashscope SDK tts_v2 SpeechSynthesizer
   *  源码逐字段核对一致）——
   *  ① run-task：header.action='run-task'，payload 带 task_group='audio'、
   *    task='tts'、function='SpeechSynthesizer'、model 与 parameters
   *    （text_type/voice/format/sample_rate/rate/volume/pitch，instruction 非空时同挂
   *    parameters，SDK 上限 128 字）；
   *  ② 收到 task-started 后连发 continue-task（payload.input.text = 正文）
   *    与 finish-task（payload.input 空）；
   *  ③ 收二进制音频帧拼合，task-finished 收尾，关闭连接返回字节。
   *  合成只走 websocket：qwen-audio-3.1-tts-plus 不在工作区 HTTP 模型列表，
   *  HTTP 端点报「模型与端点不匹配」。 */
  private async synthViaWs(input: SynthInput): Promise<Uint8Array> {
    if (input.baseUrl === '') throw new Error('配置缺失：media.generate.audio.aliyun.baseUrl 未配置（合成端点 wss://...）。')
    return await new Promise<Uint8Array>((resolve, reject) => {
      const chunks: Buffer[] = []
      let settled = false
      const finish = (error: Error | null, bytes?: Uint8Array): void => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        ws.off('message', onMessage)
        ws.off('error', onError)
        ws.off('close', onClose)
        try { ws.close() } catch { /* 连接可能已断 */ }
        if (error === null && bytes !== undefined) resolve(bytes)
        else reject(error ?? new Error('ws 合成未产出音频帧'))
      }
      let ws: WebSocket
      try {
        ws = new WebSocket(input.baseUrl, {
          headers: input.apiKey !== '' ? { Authorization: `Bearer ${input.apiKey}` } : {},
        })
      } catch (error) {
        reject(new Error(`配置错误：合成端点连接失败：${error instanceof Error ? error.message : String(error)}`))
        return
      }
      const timer = setTimeout(() => {
        finish(new Error(`网络超时：ws 合成 ${SYNTH_TIMEOUT_MS / 1000}s 未收齐音频帧。请检查 baseUrl 与网络后重试。`))
      }, SYNTH_TIMEOUT_MS)
      const taskId = randomUUID()
      const onError = (error: Error): void => {
        finish(new Error(`网络错误：ws 合成连接失败：${error.message}`))
      }
      const onClose = (): void => {
        finish(new Error('网络错误：ws 合成连接被远端关闭（未收到 task-finished）。请检查 baseUrl/token 后重试。'))
      }
      const onMessage = (data: WebSocket.RawData, isBinary: boolean): void => {
        if (isBinary) {
          chunks.push(Buffer.from(data as Buffer))
          return
        }
        let message: Record<string, unknown>
        try {
          message = JSON.parse(String(data)) as Record<string, unknown>
        } catch {
          return // 非 JSON 文本帧忽略
        }
        const header = (message.header ?? {}) as Record<string, unknown>
        const event = String(header.event ?? '')
        if (event === 'task-started') {
          ws.send(JSON.stringify({ header: { action: 'continue-task', task_id: taskId, streaming: 'duplex' }, payload: { input: { text: input.text } } }))
          ws.send(JSON.stringify({ header: { action: 'finish-task', task_id: taskId, streaming: 'duplex' }, payload: { input: {} } }))
          return
        }
        if (event === 'task-finished') {
          finish(null, new Uint8Array(Buffer.concat(chunks)))
          return
        }
        if (event === 'task-failed' || event === 'error') {
          const detail = String(header.error_message ?? header.message ?? JSON.stringify(message).slice(0, 200))
          if (/voice|音色/i.test(detail)) {
            finish(new VoiceIdInvalidError(`远端指认音色失效：${detail}`))
          } else {
            finish(new Error(`远端合成失败：${detail}`))
          }
        }
        // result-generated 等：继续收帧
      }
      ws.on('message', onMessage)
      ws.on('error', onError)
      ws.on('close', onClose)
      ws.on('open', () => {
        ws.send(JSON.stringify({
          header: { action: 'run-task', task_id: taskId, streaming: 'duplex' },
          payload: {
            task_group: 'audio',
            task: 'tts',
            function: 'SpeechSynthesizer',
            model: input.model,
            parameters: {
              text_type: 'PlainText',
              voice: input.voiceId,
              format: 'mp3',
              sample_rate: 24000,
              rate: input.rate,
              volume: input.volume,
              pitch: input.pitch,
              language_hints: [input.language],
              ...(input.instruction !== '' ? { instruction: input.instruction } : {}),
            },
            input: {},
          },
        }))
      })
    })
  }

  /** ⑦ 错误分类包装：配置缺失 / 句柄损坏 / 远端 4xx（附 request_id）/ 网络超时，
   *  各附建议动作。已是分类错误（本实现发出）的原样透传。 */
  private classify(error: unknown, phase: string): Error {
    if (error instanceof VoiceIdInvalidError) return error
    const message = error instanceof Error ? error.message : String(error)
    if (/^(配置缺失|配置错误|音色文件夹|音色句柄|网络错误|网络超时|远端|复刻失败|HTTP )/.test(message)) return error instanceof Error ? error : new Error(message)
    return new Error(`${phase}失败（未分类错误）：${message}`)
  }

  private buildEnrollInput(voice: string, language: string, model: string): EnrollInput {
    const dataHome = this.dataHomeFn()
    const source = sourceAudioFile(dataHome, voice)
    if (source === undefined) {
      throw new Error(`音色文件夹内没有源音频素材：${voiceFolder(dataHome, voice)}。请放入音色源文件后重试。`)
    }
    // 远端 prefix 只认英文字母数字且 ≤10；中文文件夹名剥离后可能为空，用 v+8 位哈希兜底；
    // 超长 ASCII 名截前 6 + 4 位哈希，既压到 10 又降低不同文件夹撞前缀的概率。
    const asciiPrefix = voice.replace(/[^a-zA-Z0-9]/g, '')
    const hash = createHash('sha256').update(voice).digest('hex')
    const prefix = asciiPrefix === ''
      ? `v${hash.slice(0, 8)}`
      : asciiPrefix.length <= 10 ? asciiPrefix : `${asciiPrefix.slice(0, 6)}${hash.slice(0, 4)}`
    return {
      enrollBaseUrl: this.config.enrollBaseUrl,
      apiKey: this.config.apiKey,
      targetModel: model,
      prefix,
      audioDataUri: `data:${mimeOf(source)};base64,${readFileSync(source).toString('base64')}`,
      language,
      preprocess: this.config.preprocess,
      volumeNormalization: this.config.volumeNormalization,
      maxPromptAudioLength: this.config.maxPromptAudioLength,
    }
  }

  /** enroll（④⑤⑥共用）：源音频 base64 data URI 直传。 */
  private enrollVoice(voice: string, language: string, model: string): Promise<VoiceEnrollment> {
    return this.enrollVoiceFn(this.buildEnrollInput(voice, language, model))
  }
}

/** 参考音频 MIME：data URI 用；未知扩展名按 wav。 */
function mimeOf(path: string): string {
  const ext = path.split('.').pop()?.toLowerCase()
  switch (ext) {
    case 'mp3': return 'audio/mpeg'
    case 'm4a': return 'audio/mp4'
    case 'flac': return 'audio/flac'
    case 'ogg':
    case 'opus': return 'audio/ogg'
    case 'aac': return 'audio/aac'
    default: return 'audio/wav'
  }
}

/** 远端 4xx 可读错误（附 request_id 与响应摘要）。 */
function httpError(action: string, status: number, body: string, requestId?: string): Error {
  return new Error(`远端 ${status}：${action} 失败${requestId !== undefined ? `（request_id: ${requestId}）` : ''}：${body.slice(0, 200)}`)
}

function requestIdOf(res: Response): string | undefined {
  return res.headers.get('x-dashscope-request-id') ?? undefined
}

function pickString(body: Record<string, unknown>, keys: string[]): string | undefined {
  for (const key of keys) {
    const value = body[key]
    if (typeof value === 'string' && value !== '') return value
  }
  return undefined
}

function trimSlash(url: string): string {
  return url.endsWith('/') ? url.slice(0, -1) : url
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}
