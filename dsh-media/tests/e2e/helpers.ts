/**
 * 阶段①（合法全链路）共享夹具：/tmp 独立 dataHome（PDT 前缀标识）、
 * 收集桩 logger、analyze/generate 配置工厂、假媒体字节、合法 mp3 帧构造器。
 * 复用 tests/e2e-convergence.harness.test.ts 的假注入写法，不改动被测代码。
 */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { LogMethods } from '@fateironist/dsh-base'
import type { AnalyzeConfig, GenerateConfig } from '../../src/schema.ts'

/** settings.json cleanup_ident_prefix：测试数据独立标识。 */
export const IDENT = 'PDT'

export interface LogEntry { level: string, fields: Record<string, unknown> & { event?: string } }

/** 收集桩 logger：阶段①要求全程零 error（warn 也不应出现在合法路径）。 */
export function makeLogger(store: LogEntry[]): LogMethods {
  const push = (level: string) => (fields: unknown) => store.push({ level, fields: fields as LogEntry['fields'] })
  return { error: push('error'), warn: push('warn'), info: push('info'), debug: push('debug') }
}

/** /tmp 独立 dataHome；测完 cleanupDataHome 清掉。 */
export function makeDataHome(): string {
  return mkdtempSync(join(tmpdir(), `dsh-media-${IDENT}-`))
}
export function cleanupDataHome(dataHome: string): void {
  rmSync(dataHome, { recursive: true, force: true })
}

const hostSlot = { provider: 'host' as const, aliyun: { enabled: false, model: '', baseUrl: '', apiKey: '' } }

export function analyzeConfig(patch?: Partial<AnalyzeConfig>): AnalyzeConfig {
  return {
    cache: { enabled: true, retentionDays: 7 },
    image: { ...hostSlot },
    audio: { ...hostSlot },
    video: { ...hostSlot },
    ...patch,
  } as AnalyzeConfig
}

export interface GeneratePatch {
  caps?: { image: number, video: number, audio: number }
  audioEnabled?: boolean
  apiKey?: string
  instruction?: string
  retentionDays?: number
}

export function generateConfig(patch: GeneratePatch = {}): GenerateConfig {
  return {
    caps: patch.caps ?? { image: 20, video: 3, audio: 20 },
    audio: {
      provider: 'aliyun' as const,
      aliyun: {
        enabled: patch.audioEnabled ?? true,
        model: 'qwen-audio-3.1-tts-plus',
        baseUrl: 'wss://fake-synth.invalid/ws',
        enrollBaseUrl: 'https://fake-enroll.invalid',
        apiKey: patch.apiKey ?? `${IDENT}-SECRET-API-KEY`,
        instruction: patch.instruction ?? '默认语气：平稳',
        preprocess: true,
        volumeNormalization: true,
        maxPromptAudioLength: 30,
        retentionDays: patch.retentionDays ?? 7,
      },
    },
  }
}

/** 写音色句柄（测试用最小参考卡；voiceId/targetModel 由脚本回写）。 */
export function writeVoiceHandle(dir: string, language = 'ja'): void {
  writeFileSync(join(dir, 'handle.json'), JSON.stringify({
    voiceId: null,
    targetModel: null,
    language,
    durationMs: null,
    description: 'test voice',
    referencePrompt: '',
    referenceRate: 1.0,
    referencePitch: 1.0,
    referenceVolume: 50,
  }))
}

/** 假媒体字节（仅需通过嗅探与读文件，无需真实编码）。 */
export const MEDIA_BYTES = {
  png: Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(92, 7)]),
  mp3: Buffer.from([0xff, 0xfb, 0x90, 0x00, 1, 2, 3, 4]),
  mp4: Buffer.from([0x00, 0x00, 0x00, 0x20, 0x66, 0x74, 0x79, 0x70]),
} as const

export interface Mp3Spec {
  /** 1 = MPEG1（144/1152），2 = MPEG2（72/576）。 */
  version: 1 | 2
  frames: number
  /** 码率表索引（V1 缺省 9=128k；V2 缺省 9=80k）。 */
  bitrateIndex?: number
  /** 采样率表索引（缺省 0）。 */
  rateIndex?: number
  padding?: 0 | 1
  /** 帧头前的垃圾字节（模拟 ID3 标签，验证同步字扫描跳过）。 */
  junkPrefix?: Uint8Array
}

export interface BuiltMp3 { bytes: Uint8Array, expectedMs: number, frameLen: number }

/** 构造最小合法 MPEG Layer III 帧序列（帧体零填充，长度按标准公式）。 */
export function buildMp3(spec: Mp3Spec): BuiltMp3 {
  const bitrateIndex = spec.bitrateIndex ?? 9
  const rateIndex = spec.rateIndex ?? 0
  const padding = spec.padding ?? 0
  const mpeg1 = spec.version === 1
  const bitrateKbps = (mpeg1
    ? [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320, 0]
    : [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160, 0])[bitrateIndex]!
  const sampleRate = (mpeg1 ? [44_100, 48_000, 32_000] : [22_050, 24_000, 16_000])[rateIndex]!
  const frameLen = Math.floor(((mpeg1 ? 144 : 72) * bitrateKbps * 1000) / sampleRate) + padding
  const samples = mpeg1 ? 1152 : 576
  // 帧头：sync(0xFFE) + version + layer(01=Layer III) + protection(1)
  const header = Buffer.from([0xff, mpeg1 ? 0xfb : 0xf3, (bitrateIndex << 4) | (rateIndex << 2) | (padding << 1), 0x00])
  const prefix = spec.junkPrefix ?? new Uint8Array(0)
  const bytes = Buffer.concat([
    Buffer.from(prefix),
    ...Array.from({ length: spec.frames }, () => Buffer.concat([header, Buffer.alloc(frameLen - 4)])),
  ])
  return { bytes, expectedMs: Math.round(spec.frames * (samples / sampleRate) * 1000), frameLen }
}
