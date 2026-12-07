/**
 * media 机制配置 schema（media-prime.md 配置节；整行 volatile 热更）。
 * 解析按「类型×厂商」分槽，analyze 槽缺省 provider=host（零配置恒可用）；
 * 生成当前仅 audio×aliyun 一格，含音色/语气/产物清理/日上限。
 */
import z from '@deepseek-ai/schemastery'

/** 解析槽的厂商枚举（media-prime.md：类型×厂商分槽）。 */
export type AnalyzeProviderName = 'aliyun' | 'host'

/** 解析 aliyun 厂商段四键——选 aliyun 时只校验这段。 */
export interface AnalyzeAliyunConfig {
  readonly enabled: boolean
  readonly model: string
  readonly baseUrl: string
  readonly apiKey: string
}

/** 解析槽（image/audio/video 同构）。 */
export interface AnalyzeSlotConfig {
  readonly provider: AnalyzeProviderName
  readonly aliyun: AnalyzeAliyunConfig
}

/** 解析缓存配置。 */
export interface AnalyzeCacheConfig {
  readonly enabled: boolean
  readonly retentionDays: number
}

/** 解析侧整段。 */
export interface AnalyzeConfig {
  readonly cache: AnalyzeCacheConfig
  readonly image: AnalyzeSlotConfig
  readonly audio: AnalyzeSlotConfig
  readonly video: AnalyzeSlotConfig
}

/** 生成侧厂商枚举（media-prime.md：当前仅 aliyun）。 */
export type GenerateProviderName = 'aliyun'

/** 生成 audio aliyun 厂商段：合成（ws）与复刻（HTTP customization）共用型号。 */
export interface GenerateAudioAliyunConfig {
  readonly enabled: boolean
  readonly model: string
  /** ws 合成端点（wss://...）。 */
  readonly baseUrl: string
  /** HTTP 复刻端点（https://...）。 */
  readonly enrollBaseUrl: string
  readonly apiKey: string
  /** 默认语气指令（instruction 缺省时用）。 */
  readonly instruction: string
  /** 复刻前是否预处理参考音频（降噪/增强/规整）。 */
  readonly preprocess: boolean
  /** 复刻前是否做参考音频音量归一化。 */
  readonly volumeNormalization: boolean
  /** 参考音频最大使用秒数（上限，不是必须达到）。 */
  readonly maxPromptAudioLength: number
  /** 该类型产物清理策略（按日期滚动，天）。 */
  readonly retentionDays: number
}

/** 生成 audio 槽。 */
export interface GenerateAudioConfig {
  readonly provider: GenerateProviderName
  readonly aliyun: GenerateAudioAliyunConfig
}

/** 每日生成上限（image/video/audio，volatile 热更）。 */
export interface GenerateCapsConfig {
  readonly image: number
  readonly video: number
  readonly audio: number
}

/** 生成侧整段。 */
export interface GenerateConfig {
  readonly caps: GenerateCapsConfig
  readonly audio: GenerateAudioConfig
}

/** media 机制配置（一级=机制名 media，二级=analyze/generate）。 */
export interface MediaConfig {
  readonly analyze: AnalyzeConfig
  readonly generate: GenerateConfig
}

const analyzeAliyunSchema = z.object({
  enabled: z.boolean().default(false),
  model: z.string().default(''),
  baseUrl: z.string().default(''),
  apiKey: z.string().default(''),
}).default({})

const analyzeSlotSchema = z.object({
  provider: z.union([z.const('aliyun'), z.const('host')]).default('host'),
  aliyun: analyzeAliyunSchema,
}).default({})

// volatile 行 schema 的注解沿用 dsh-base logSchema 先例（z<any, any>）：.volatile()
// 包装后的输出类型是 Volatile<MediaConfig>，标 z<any, MediaConfig> 会类型冲突；
// 消费侧一律 ctx.conf.get<MediaConfig>('media') 显式泛型 + readLive 解包。
export const mediaSchema: z<any, any> = z.object({
  analyze: z.object({
    cache: z.object({
      enabled: z.boolean().default(true),
      retentionDays: z.number().default(7),
    }).default({}),
    image: analyzeSlotSchema,
    audio: analyzeSlotSchema,
    video: analyzeSlotSchema,
  }).default({}),
  generate: z.object({
    caps: z.object({
      image: z.number().default(20),
      video: z.number().default(3),
      audio: z.number().default(20),
    }).default({}),
    audio: z.object({
      provider: z.const('aliyun').default('aliyun'),
      aliyun: z.object({
        enabled: z.boolean().default(false),
        model: z.string().default('qwen-audio-3.1-tts-plus'),
        baseUrl: z.string().default(''),
        enrollBaseUrl: z.string().default(''),
        apiKey: z.string().default(''),
        instruction: z.string().default(''),
        preprocess: z.boolean().default(true).description('volatile：复刻前预处理参考音频（降噪/增强/规整）'),
        volumeNormalization: z.boolean().default(true).description('volatile：复刻前参考音频音量归一化'),
        maxPromptAudioLength: z.number().min(3).max(30).default(30).description('volatile：参考音频最大使用秒数（上限）'),
        retentionDays: z.number().default(7),
      }).default({}),
    }).default({}),
  }).default({}),
}).default({}).volatile()
