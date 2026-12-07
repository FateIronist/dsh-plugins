/**
 * media 三层重构的策略层（media-prime.md §实现同步 core/registry.ts）：
 * 「类型:厂商」二维注册表、取实现、生成侧 kind→方法名分发。键不存在抛可读错误。
 * 六个 aliyun/host 解析实现同形各一份——换端点自由度优先（沿袭拍板）。
 */
import type {
  AnalyzerCellClass, AudioGenerateInput, GeneratorCellClass, GenerateCellDeps, GenerateKind, MediaGenerator, MediaKind, MediaAnalyzer,
} from './types.ts'
import { AliyunImageAnalyzer } from '../analyze/providers/aliyun-image.ts'
import { AliyunAudioAnalyzer } from '../analyze/providers/aliyun-audio.ts'
import { AliyunVideoAnalyzer } from '../analyze/providers/aliyun-video.ts'
import { HostImageAnalyzer } from '../analyze/providers/host-image.ts'
import { HostAudioAnalyzer } from '../analyze/providers/host-audio.ts'
import { HostVideoAnalyzer } from '../analyze/providers/host-video.ts'
import { AliyunAudioGenerator } from '../generate/providers/aliyun-audio.ts'

/** 解析侧注册表：键「类型:厂商」，当前六键。值是实现类（构造吃厂商段配置）。 */
export const ANALYZE_CELLS: Readonly<Record<string, AnalyzerCellClass>> = {
  'image:aliyun': AliyunImageAnalyzer,
  'audio:aliyun': AliyunAudioAnalyzer,
  'video:aliyun': AliyunVideoAnalyzer,
  'image:host': HostImageAnalyzer,
  'audio:host': HostAudioAnalyzer,
  'video:host': HostVideoAnalyzer,
}

/** 生成侧注册表：键「类型:厂商」，当前一键 audio:aliyun。 */
export const GENERATE_CELLS: Readonly<Record<string, GeneratorCellClass>> = {
  'audio:aliyun': AliyunAudioGenerator,
}

/** 按键取解析实现。键不存在抛「该类型不支持此厂商」。 */
export function resolveAnalyzer(type: MediaKind, provider: string): AnalyzerCellClass {
  const cell = ANALYZE_CELLS[`${type}:${provider}`]
  if (cell === undefined) throw new Error(`该类型不支持此厂商：${type}:${provider}`)
  return cell
}

/** 按键取生成实现。键不存在抛「该类型不支持此厂商」。 */
export function resolveGenerator(kind: GenerateKind, provider: string): GeneratorCellClass {
  const cell = GENERATE_CELLS[`${kind}:${provider}`]
  if (cell === undefined) throw new Error(`该类型不支持此厂商：${kind}:${provider}`)
  return cell
}

/** 生成侧 kind→方法名分发表（工具层按此查实现的方法并调用）。 */
export const GENERATE_METHOD: Readonly<Record<GenerateKind, 'generateImage' | 'generateAudio' | 'generateVideo'>> = {
  image: 'generateImage',
  audio: 'generateAudio',
  video: 'generateVideo',
}

/** 取实现上对应 kind 的生成方法；实现缺该方法抛「该厂商不支持此类型生成」。
 *  调用统一以 AudioGenerateInput 入参分发（实现只读本型用到的字段）。 */
export function generateMethodOf(cell: MediaGenerator, kind: GenerateKind): (input: AudioGenerateInput) => Promise<Uint8Array> {
  const method = cell[GENERATE_METHOD[kind]]
  if (method === undefined) throw new Error(`该厂商不支持此类型生成：${kind}`)
  return method.bind(cell) as (input: AudioGenerateInput) => Promise<Uint8Array>
}

/** 解析实现取实现即实例化的便捷口（工具层主用）：按键取实现 + new 厂商段配置。 */
export function instantiateAnalyzer(type: MediaKind, provider: string, config: ConstructorParameters<AnalyzerCellClass>[0]): MediaAnalyzer {
  return new (resolveAnalyzer(type, provider))(config)
}

/** 生成实现取实现即实例化的便捷口（工具层主用）：按键取实现 + new 厂商段配置 + 运行依赖。 */
export function instantiateGenerator(
  kind: GenerateKind,
  provider: string,
  config: ConstructorParameters<GeneratorCellClass>[0],
  deps?: GenerateCellDeps,
): MediaGenerator {
  return new (resolveGenerator(kind, provider))(config, deps)
}
