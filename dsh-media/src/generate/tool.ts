/**
 * media_generate 工具层（media-prime.md §实现同步 generate/tool.ts）：
 * 薄编排——日上限判定 → 取实现 → 调实现 → 产物落盘 → 落盘成功才计数 → 顺手清理。
 * 不感知音色（音色七步自愈在厂商实现内）。产物路径新版设计拍板：
 * <datahome>/media/generate/<kind>/<yyyyMMdd-HHmmss>-<随机6位>/（无 temp/ 前缀，
 * 不复用仅审计）。handle 的时长（audio）走 mp3 帧头零依赖解析（mp3-duration.ts），
 * 解析不出置 null。审计双通道：句柄记完整合成文本（数据层）；文件日志只记
 * 文本长度、字节数、耗时（日志层不落聊天内容）。
 */
import { createHash, randomBytes } from 'node:crypto'
import { mkdirSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { defineTool } from '@deepseek-ai/dsh-tools'
import type { LogMethods } from '@fateironist/dsh-base'
import { moduleLog } from '@fateironist/dsh-base'
import type { GenerateAudioConfig, GenerateConfig } from '../schema.ts'
import type { GenerateCellDeps, GenerateKind } from '../core/types.ts'
import { generateMethodOf, instantiateGenerator } from '../core/registry.ts'
import { incrementCaps, loadCaps, underCap } from './caps.ts'
import { mp3DurationMs } from './mp3-duration.ts'
import type { EnrollInput, SynthInput } from './providers/aliyun-audio.ts'
import { readVoiceHandle, sourceAudioFile, type VoiceAssetHandle } from './voice-asset.ts'

/** 各产物类型的产物文件名（生成实现只返回字节，文件名是工具层的家事）。 */
const PRODUCT_FILE: Readonly<Record<GenerateKind, string>> = {
  audio: 'gen.mp3',
  image: 'gen.png',
  video: 'gen.mp4',
}

export interface GenerateToolDeps extends GenerateCellDeps {
  /** datahome 根（产物与音色资产都在其下）；惰性 getter。 */
  readonly dataHome?: () => string
  /** 实现注入口透传（测试用，运行期不注入）：ws 合成 / HTTP 复刻。 */
  readonly synth?: (input: SynthInput) => Promise<Uint8Array>
  readonly enrollVoice?: (input: EnrollInput) => Promise<unknown>
}

export function createMediaGenerateTool(
  readConfig: () => GenerateConfig,
  logger: LogMethods,
  deps?: GenerateToolDeps,
): ReturnType<typeof defineTool> {
  const log = moduleLog(logger, 'src/generate/tool.ts')
  const now = deps?.now ?? (() => new Date())
  return defineTool({
    name: 'media_generate',
    description: 'Generate media (currently audio/voice only). Pass voice = the voice folder name '
      + 'under media/generate/voice/tone/ and language matching its handle.json. Read the handle for '
      + 'description/referencePrompt/referenceRate/referencePitch/referenceVolume. The voice asset '
      + 'lifecycle (enroll, self-healing) is handled inside the provider cell. '
      + 'Product lands in a fresh timestamped folder under media/generate/.',
    parameters: {
      kind: { type: 'string', required: true, description: '产物类型：audio（当前唯一）。' },
      text: { type: 'string', required: true, description: '要合成的文本（跟语气指令同语言）。' },
      voice: { type: 'string', required: true, description: '音色文件夹名（$datahome/media/generate/voice/tone/<文件夹>）；每次必填，无默认。' },
      language: { type: 'string', required: true, description: '合成语言（如 ja），必须与音色句柄 language 完全一致。' },
      model: { type: 'string', description: '合成模型；省略时用句柄 targetModel，再省略用 conf model。传了必须与句柄 targetModel 一致。' },
      instruction: { type: 'string', description: '控制提示词（中文）；缺省用句柄 referencePrompt，再缺省用 conf instruction。' },
      rate: { type: 'number', description: '语速倍率；缺省用句柄 referenceRate，再缺省 1.0。' },
      volume: { type: 'number', description: '音量 0-100；缺省用句柄 referenceVolume，再缺省 50。' },
      pitch: { type: 'number', description: '音高倍率；缺省用句柄 referencePitch，再缺省 1.0。' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: true,
        properties: {
          ok: { type: 'boolean', required: true },
          path: { type: 'string' },
          text: { type: 'string' },
        },
      },
      render: (_args, value) => [{
        type: 'text',
        text: renderGenerate(value as { ok?: boolean, path?: string, text?: string }, _args as { kind?: string }),
      }],
    },
    async execute(args): Promise<{ ok: boolean, path?: string, text?: string }> {
      const { kind, text, instruction } = args as { kind: GenerateKind, text: string, instruction?: string }
      const voice = typeof (args as { voice?: unknown }).voice === 'string'
        ? (args as { voice: string }).voice.trim()
        : ''
      const language = typeof (args as { language?: unknown }).language === 'string'
        ? (args as { language: string }).language.trim().toLowerCase()
        : ''
      if (voice === '') return { ok: false, text: '未指定音色：请先选择 tone/ 下的音色文件夹，再传 voice。' }
      if (language === '') return { ok: false, text: '未指定 language：请传与音色句柄 language 一致的语言，如 "ja"。' }
      const startedAt = Date.now()
      const config = readConfig()
      // 当前 conf 仅 audio 一档；其余 kind 是未来扩展位——取不到槽给可读错误
      const slots = config as unknown as Record<GenerateKind, GenerateAudioConfig | undefined>
      const slot = slots[kind]

      if (slot === undefined) {
        const failure = `该类型不支持生成：${kind}（当前仅 audio）。`
        log.warn({ event: 'media.generate.failed', source: { method: 'execute' }, kind, reason: 'unknown-kind', textLength: text.length, durationMs: Date.now() - startedAt })
        return { ok: false, text: failure }
      }

      // 生成次数限制（按日）：成功才计数——上限判定在调用前
      const dataHome = deps?.dataHome?.()
      if (dataHome === undefined) {
        return { ok: false, text: 'media_generate 运行依赖缺失：datahome 未注入（内部错误）。' }
      }
      // 音色参考卡：handle 必须存在；语言强制与调用一致；源音频必须存在
      let handle: VoiceAssetHandle
      try {
        handle = readVoiceHandle(dataHome, voice)
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        log.warn({ event: 'media.generate.failed', source: { method: 'execute' }, kind, reason: 'voice-handle', textLength: text.length, durationMs: Date.now() - startedAt })
        return { ok: false, text: `媒体生成失败：${message}` }
      }
      if (handle.language !== language) {
        const failure = `调用 language=${language} 与音色句柄 language=${handle.language} 不一致：该音色只接受 ${handle.language}。`
        log.warn({ event: 'media.generate.failed', source: { method: 'execute' }, kind, reason: 'language-mismatch', textLength: text.length, durationMs: Date.now() - startedAt })
        return { ok: false, text: failure }
      }
      const requestedModel = typeof (args as { model?: unknown }).model === 'string'
        ? (args as { model: string }).model.trim()
        : ''
      if (handle.targetModel !== null && requestedModel !== '' && requestedModel !== handle.targetModel) {
        const failure = `调用 model=${requestedModel} 与音色句柄 targetModel=${handle.targetModel} 不一致：该音色只接受 ${handle.targetModel}。`
        log.warn({ event: 'media.generate.failed', source: { method: 'execute' }, kind, reason: 'model-mismatch', textLength: text.length, durationMs: Date.now() - startedAt })
        return { ok: false, text: failure }
      }
      const model = handle.targetModel ?? (requestedModel !== '' ? requestedModel : slot.aliyun.model)
      if (sourceAudioFile(dataHome, voice) === undefined) {
        const failure = `音色文件夹内没有源音频素材：${voice}。请让用户先放入音色源文件（wav/mp3/m4a 等）。`
        log.warn({ event: 'media.generate.failed', source: { method: 'execute' }, kind, reason: 'source-missing', textLength: text.length, durationMs: Date.now() - startedAt })
        return { ok: false, text: failure }
      }
      const today = now().toISOString().slice(0, 10)
      const capsState = loadCaps(dataHome, today)
      if (!underCap(capsState, kind, config.caps)) {
        const failure = `今日 ${kind} 生成次数达到上限（${config.caps[kind]} 次/日）。请明日再试或调整 conf 的 media.generate.caps.${kind}。`
        log.warn({ event: 'media.generate.failed', source: { method: 'execute' }, kind, reason: 'cap-reached', textLength: text.length, durationMs: Date.now() - startedAt })
        return { ok: false, text: failure }
      }

      // 按入参 kind + 该槽 provider 取实现；槽未启用或配置未配齐给可读错误
      if (slot.provider === 'aliyun' && !slotReady(slot)) {
        const failure = 'media_generate 未启用或配置未配齐（provider: aliyun）。'
          + '请在 conf 配置 media.generate.audio.aliyun（enabled/baseUrl(wss)/enrollBaseUrl/apiKey），'
          + '音色由 voice 参数指定，源文件放 media/generate/voice/tone/<voice>/。'
        log.warn({ event: 'media.generate.failed', source: { method: 'execute' }, kind, reason: 'not-configured', textLength: text.length, durationMs: Date.now() - startedAt })
        return { ok: false, text: failure }
      }

      try {
        const cell = instantiateGenerator(kind, slot.provider, slot.aliyun, deps)
        const method = generateMethodOf(cell, kind)
        // 参考参数：调用 > 句柄参考 > 代码默认；提示词多一层 conf 兜底
        const effectiveInstruction = instruction
          ?? (handle.referencePrompt !== '' ? handle.referencePrompt : slot.aliyun.instruction)
        const rate = numberArg(args, 'rate', handle.referenceRate)
        const volume = numberArg(args, 'volume', handle.referenceVolume)
        const pitch = numberArg(args, 'pitch', handle.referencePitch)
        const bytes = await method({ text, voice, language, model, instruction: effectiveInstruction, rate, volume, pitch })
        // 先落盘成功才 +1（闸口 2 拍板：落盘失败不消耗日额度）；计数写失败不阻断结果
        const product = writeProduct({ dataHome, now, kind, slot, text, voice, instruction: effectiveInstruction, bytes })
        incrementCaps(dataHome, capsState, kind)
        log.info({
          event: 'media.generate.done', source: { method: 'execute' }, kind,
          provider: slot.provider, path: product.folder, fileSize: bytes.length,
          textLength: text.length, durationMs: Date.now() - startedAt,
        })
        // 生成完成后顺手清理（按类型独立的 retentionDays）
        sweepProducts({ dataHome, kind, retentionDays: slot.aliyun.retentionDays, now })
        return { ok: true, path: product.folder }
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        log.warn({
          event: 'media.generate.failed', source: { method: 'execute' }, kind,
          provider: slot.provider, textLength: text.length, durationMs: Date.now() - startedAt,
        }, error)
        return { ok: false, text: `媒体生成失败：${message}` }
      }
    },
  })
}

/** aliyun 槽就绪判定：开关 + 合成/复刻端点 + 凭证配齐。 */
function slotReady(slot: GenerateAudioConfig): boolean {
  const aliyun = slot.aliyun
  return aliyun.enabled && aliyun.baseUrl !== '' && aliyun.enrollBaseUrl !== '' && aliyun.apiKey !== ''
}

/** 音效旋钮取参：有限数用之，否则落默认（agent 可能乱传字符串/NaN）。 */
function numberArg(args: unknown, key: 'rate' | 'volume' | 'pitch', fallback: number): number {
  const value = (args as Record<string, unknown>)[key]
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback
}

/** 产物落盘：新建 <datahome>/media/generate/<kind>/<yyyyMMdd-HHmmss>-<随机6位>/，
 *  写 gen.<ext> + handle.json 句柄（kind/vendor/model/voice/instruction/subject/
 *  detail/file/fileSize/durationMs(nullable)/md5/createdAt）。 */
function writeProduct(input: {
  dataHome: string
  now: () => Date
  kind: GenerateKind
  slot: GenerateAudioConfig
  text: string
  voice: string
  instruction: string
  bytes: Uint8Array
}): { folder: string } {
  const folder = join(input.dataHome, 'media', 'generate', input.kind, `${stampOf(input.now())}-${randomSuffix()}`)
  mkdirSync(folder, { recursive: true })
  const file = PRODUCT_FILE[input.kind]
  writeFileSync(join(folder, file), input.bytes)
  const aliyun = input.slot.aliyun
  const handle = {
    kind: input.kind,
    vendor: input.slot.provider,
    model: aliyun.model,
    voice: input.voice,
    instruction: input.instruction,
    // 主题 = 合成文本首行截断；detail = 全文（数据层审计通道）
    subject: input.text.split('\n', 1)[0]!.slice(0, 50),
    detail: input.text,
    file,
    fileSize: input.bytes.length,
    // 时长：audio 走 mp3 帧头零依赖解析（解析不出置 null）；image/video 暂无来源
    durationMs: input.kind === 'audio' ? mp3DurationMs(input.bytes) : null,
    md5: createHash('md5').update(input.bytes).digest('hex'),
    createdAt: input.now().toISOString(),
  }
  writeFileSync(join(folder, 'handle.json'), JSON.stringify(handle, null, 2))
  return { folder }
}

/** 顺手清理：扫 <datahome>/media/generate/<kind>/，mtime 超 retentionDays 的
 *  文件夹滚删。清理失败不阻断工具结果。 */
function sweepProducts(input: { dataHome: string, kind: GenerateKind, retentionDays: number, now: () => Date }): void {
  const root = join(input.dataHome, 'media', 'generate', input.kind)
  let entries: string[]
  try {
    entries = readdirSync(root)
  } catch {
    return
  }
  const cutoff = input.now().getTime() - input.retentionDays * 86_400_000
  for (const entry of entries) {
    const dir = join(root, entry)
    try {
      if (statSync(dir).mtimeMs < cutoff) rmSync(dir, { recursive: true, force: true })
    } catch { /* 单个目录清理失败跳过 */ }
  }
}

/** 本地时间时间戳 <yyyyMMdd-HHmmss>。 */
function stampOf(now: Date): string {
  const pad = (n: number): string => String(n).padStart(2, '0')
  return `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`
}

/** 随机 6 位 base36（crypto.randomBytes 逐字节取模，防同秒并发撞名）。 */
function randomSuffix(): string {
  return Array.from(randomBytes(6), (byte) => (byte % 36).toString(36)).join('')
}

function renderGenerate(value: { ok?: boolean, path?: string, text?: string }, args: { kind?: string }): string {
  if (value.ok === true && value.path !== undefined) {
    const file = PRODUCT_FILE[(args.kind ?? 'audio') as GenerateKind] ?? 'gen.mp3'
    return `ok\n产物文件夹：${value.path}\n产物文件：${join(value.path, file)}`
  }
  return value.text ?? JSON.stringify(value)
}
