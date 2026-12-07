/**
 * media 三层重构的抽象模板层（media-prime.md §实现同步 core/types.ts）：
 * MediaAnalyzer / MediaGenerator 接口与统一类型。本层只定接口，不认厂商——
 * 具体实现是「类型×厂商」一个实现（analyze/providers/*、generate/providers/*），
 * 由 core/registry.ts 的策略注册表按「类型:厂商」键分发。
 * 解析侧输入三通道（本地文件 / url / base64 直传），接口不收类型参数——
 * 注册表键里的类型已经定死本实现处理哪一型。
 */
import type { AnalyzeAliyunConfig, GenerateAudioAliyunConfig } from '../schema.ts'

/** 解析侧类型（嗅探结果，core/sniff.ts 产出）：注册表键里的类型已经定死本实现处理哪一型。 */
export type MediaKind = 'image' | 'audio' | 'video'
/** 生成侧产物类型（工具入参 kind）：当前仅 audio 有实现，其余为扩展位。 */
export type GenerateKind = 'image' | 'audio' | 'video'
/** 解析侧厂商枚举（conf provider 字段同口径）。 */
export type AnalyzeProvider = 'aliyun' | 'host'
/** 生成侧厂商枚举（conf provider 字段同口径）。 */
export type GenerateProvider = 'aliyun'

/** analyzeFile / analyzeBase64 的可选参数（只对 video 有意义）：mode=frames 走抽帧，
 *  frameIntervalMs 多少毫秒抽一帧（缺省 1000）；mode 缺省 auto 由实现按体积自定。 */
export interface AnalyzeFileOptions {
  readonly mode?: 'auto' | 'file' | 'frames'
  readonly frameIntervalMs?: number
}

/** 解析接口。按输入通道分三个方法；接口不收类型参数——注册表键已定死本型。 */
export interface MediaAnalyzer {
  /** 吃本地文件路径。 */
  analyzeFile(path: string, prompt: string, options?: AnalyzeFileOptions): Promise<string>
  /** 吃原 url。url 模式模型服务端自行处理视频，不收抽帧参数。 */
  analyzeUrl(url: string, prompt: string): Promise<string>
  /** 吃 base64 直传（必须带 data:<mime>;base64, 前缀的完整 data URI）。 */
  analyzeBase64(dataUri: string, prompt: string, options?: AnalyzeFileOptions): Promise<string>
}

/** 解析实现类：构造吃厂商段配置（host 实现零配置，接受并忽略）。 */
export type AnalyzerCellClass = new (config: AnalyzeAliyunConfig) => MediaAnalyzer

/** 语音合成的入参：音色资产由实现内自愈（七步状态机），工具层不感知——
 *  入参带合成文本、音色文件夹名、语气指令与音效旋钮。音色每次必须指定，
 *  无默认音色；instruction 缺省由工具层用 conf 的默认值补；rate/volume/pitch
 *  是方法级入参（带默认值，不进 conf——不是每个厂家都有这组配置），由工具层
 *  在调用时补默认。 */
export interface AudioGenerateInput {
  readonly text: string
  /** 音色文件夹名（<datahome>/media/generate/voice/tone/<voice>/）；必填。 */
  readonly voice: string
  /** 合成语言（与音色句柄 language 强制一致）。 */
  readonly language: string
  /** 合成/复刻模型；必须与句柄 targetModel 一致（句柄未绑定时用于首次复刻）。 */
  readonly model: string
  readonly instruction: string
  /** 语速倍率（aliyun 协议面 rate；缺省 1.0）。 */
  readonly rate: number
  /** 音量 0-100（aliyun 协议面 volume；缺省 50）。 */
  readonly volume: number
  /** 音高倍率（aliyun 协议面 pitch；缺省 1.0）。 */
  readonly pitch: number
}

/** 生成接口。按产物类型分方法，全为可选方法——实现只实现本型方法，
 *  缺该方法由工具层抛「该厂商不支持此类型生成」。
 *  方法返回产物字节（tool 层负责产物文件夹落盘与句柄；音色自愈收在实现内，
 *  实现不感知产物路径——datahome 经构造 deps 注入，见各实现）。 */
export interface MediaGenerator {
  generateImage?(input: { readonly text: string }): Promise<Uint8Array>
  generateAudio?(input: AudioGenerateInput): Promise<Uint8Array>
  generateVideo?(input: { readonly text: string }): Promise<Uint8Array>
}

/** 复刻建音色的返回（写句柄用）；语言/时长由复刻响应带出，可空。 */
export interface VoiceEnrollment {
  readonly voiceId: string
  readonly targetModel: string
  readonly language?: string | null
  readonly durationMs?: number | null
}

/** 生成实现构造依赖（deps 全可选：datahome 由工具层注入，其余为测试注入口）。
 *  与厂商段配置分开传——配置来自 conf 槽，deps 来自工具层的运行环境。
 *  datahome 是惰性 getter：apply 时 datahome 可能尚未 ready，且 volatile 热更后路径可重取。 */
export interface GenerateCellDeps {
  /** datahome 根（音色资产与产物都在其下）。 */
  readonly dataHome?: () => string
  /** 时钟注入口（产物/句柄时间戳可单测）。 */
  readonly now?: () => Date
}

/** 生成实现类：构造吃 audio 厂商段配置 + 可选运行依赖。 */
export type GeneratorCellClass = new (config: GenerateAudioAliyunConfig, deps?: GenerateCellDeps) => MediaGenerator
