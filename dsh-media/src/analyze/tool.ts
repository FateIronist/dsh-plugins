/**
 * media_analyze 工具层（media-prime.md §实现同步 analyze/tool.ts）：
 * 单入参 input（本地绝对路径 / url / data-URI base64）→ core/sniff.ts 三分 + 嗅探
 * kind → 哈希缓存命中判定 → 按「kind:厂商」取实现 → 按通道调三方法之一 →
 * 写缓存 + 顺手清理。与 napcat 旧版的差异（设计拍板）：无 type 入参、无下载
 * 句柄（media 独立，不依赖 ws-engine）、缓存集中按 input 哈希、跨厂商允许复用。
 * 下载/嗅探失败不阻塞：错误原文返回 agent，补救由 agent 决策。
 */
import { existsSync } from 'node:fs'
import { defineTool } from '@deepseek-ai/dsh-tools'
import type { LogMethods } from '@fateironist/dsh-base'
import { moduleLog } from '@fateironist/dsh-base'
import type { AnalyzeConfig, AnalyzeSlotConfig } from '../schema.ts'
import type { AnalyzeFileOptions, MediaAnalyzer, MediaKind } from '../core/types.ts'
import { classifyInput, type ClassifiedInput } from '../core/sniff.ts'
import { instantiateAnalyzer } from '../core/registry.ts'
import { cacheDirFor, readCache, sweepCache, writeCache } from './cache.ts'

export interface AnalyzeToolDeps {
  /** datahome 根（缓存落盘）；惰性 getter——apply 时 datahome 可能尚未 ready。 */
  readonly dataHome?: () => string
}

export function createMediaAnalyzeTool(
  readConfig: () => AnalyzeConfig,
  logger: LogMethods,
  deps?: AnalyzeToolDeps,
): ReturnType<typeof defineTool> {
  const log = moduleLog(logger, 'src/analyze/tool.ts')
  return defineTool({
    name: 'media_analyze',
    description: 'Analyze a media file (image/audio/video) and return a text understanding. '
      + 'Pass one String input: a local absolute path, an http(s) url, or base64 with '
      + 'data:<mime>;base64, prefix. Media kind is sniffed internally — no type param. '
      + 'A sniff/parse failure is reported as-is — you decide how to retry or fall back. '
      + 'Video accepts mode=frames for local frame extraction (ffmpeg).',
    parameters: {
      input: { type: 'string', required: true, description: '本地文件绝对路径（/ 开头）｜http(s) url｜base64（必须 data:<mime>;base64, 前缀）。媒体类型自动嗅探。' },
      prompt: { type: 'string', description: '向解析模型提出的具体问题；缺省为通用内容描述。' },
      mode: { type: 'string', description: '仅 video：file=整文件直传 | frames=本地抽帧 | auto=按体积自定（缺省）。' },
      frameIntervalMs: { type: 'number', description: '仅 video 且 mode=frames：多少毫秒抽一帧（缺省 1000）。' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: true,
        properties: {
          ok: { type: 'boolean', required: true },
          text: { type: 'string' },
        },
      },
      render: (_args, value) => [{
        type: 'text',
        text: (value as { text?: string }).text ?? JSON.stringify(value),
      }],
    },
    async execute(args) {
      const { input, prompt } = args as { input: string, prompt?: string }
      const { mode, frameIntervalMs } = args as { mode?: string, frameIntervalMs?: number }
      const question = prompt ?? ''

      // 三分 + 嗅探：非法/嗅探不出 → 原文返回 agent
      let classified: ClassifiedInput
      try {
        classified = classifyInput(input)
      } catch (error) {
        return { ok: false, text: error instanceof Error ? error.message : String(error) }
      }

      // 本地通道：文件必须存在（media 不感知下载状态——那是上游的事）
      if (classified.channel === 'local' && !existsSync(input)) {
        return { ok: false, text: `本地文件不存在：${input}。请确认路径有效，或改用 url / base64 输入。` }
      }

      const config = readConfig()
      const slot = config[classified.kind]

      // 理解缓存（media-prime.md §2）：按 input 哈希命中即复用，提醒 agent 来源
      const cacheEnabled = config.cache.enabled
      let dataHome: string | undefined
      let cacheDir: string | undefined
      if (cacheEnabled) {
        dataHome = deps?.dataHome?.()
        if (dataHome === undefined) {
          return { ok: false, text: '理解缓存已开启但 datahome 未注入（内部错误）。' }
        }
        cacheDir = cacheDirFor(dataHome, input)
        const cached = readCache(cacheDir)
        if (cached !== undefined) {
          log.info({ event: 'media.analyze.cache.hit', source: { method: 'execute' }, input: summarize(input), kind: classified.kind, provider: slot.provider })
          return { ok: true, text: `${cached}\n（来自理解缓存）` }
        }
      }

      const startedAt = Date.now()
      try {
        const cell = instantiateCell(classified.kind, slot)
        const options: AnalyzeFileOptions = {
          ...(mode !== undefined ? { mode: mode as 'auto' | 'file' | 'frames' } : {}),
          ...(frameIntervalMs !== undefined ? { frameIntervalMs } : {}),
        }
        const text = await dispatchByChannel(cell, classified, input, question, options)
        log.info({
          event: 'media.analyze.done', source: { method: 'execute' }, input: summarize(input), kind: classified.kind,
          channel: classified.channel, provider: slot.provider, durationMs: Date.now() - startedAt,
        })
        if (cacheEnabled && cacheDir !== undefined && dataHome !== undefined) {
          try {
            writeCache(cacheDir, text, {
              input,
              createdAt: new Date().toISOString(),
              kind: classified.kind,
              provider: slot.provider,
              model: slot.provider === 'aliyun' ? slot.aliyun.model : 'host',
            })
            sweepCache(dataHome, config.cache.retentionDays)
          } catch { /* 缓存写入/清理失败不影响工具结果 */ }
        }
        return { ok: true, text }
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        log.warn({
          event: 'media.analyze.failed', source: { method: 'execute' }, input: summarize(input), kind: classified.kind,
          channel: classified.channel, provider: slot.provider, durationMs: Date.now() - startedAt,
        }, error)
        return { ok: false, text: `媒体解析失败：${message}` }
      }
    },
  })
}

/** 按通道分派三方法之一。 */
function dispatchByChannel(
  cell: MediaAnalyzer,
  classified: ClassifiedInput,
  input: string,
  prompt: string,
  options: AnalyzeFileOptions,
): Promise<string> {
  if (classified.channel === 'local') return cell.analyzeFile(input, prompt, options)
  if (classified.channel === 'url') return cell.analyzeUrl(input, prompt)
  return cell.analyzeBase64(input, prompt, options)
}

/** 按嗅探 kind + 槽 provider 取实现并实例化。aliyun 槽 enabled 关或
 *  model/baseUrl/apiKey 未配齐：给可读错误，建议配置或切 provider: host。 */
function instantiateCell(kind: MediaKind, slot: AnalyzeSlotConfig): MediaAnalyzer {
  if (slot.provider === 'aliyun') {
    const aliyun = slot.aliyun
    if (!aliyun.enabled || aliyun.baseUrl === '' || aliyun.model === '' || aliyun.apiKey === '') {
      throw new Error(`media_analyze 该类型未启用或配置未配齐（provider: aliyun）。`
        + '请在 conf 配置该槽 media.analyze.<kind>.aliyun（enabled/model/baseUrl/apiKey），或将该槽 provider 改为 host 让模型自行读取。')
    }
  }
  return instantiateAnalyzer(kind, slot.provider, slot.provider === 'aliyun' ? slot.aliyun : EMPTY_PROVIDER_CONFIG)
}

const EMPTY_PROVIDER_CONFIG = { enabled: false, model: '', baseUrl: '', apiKey: '' }

/** 日志脱敏：input 可能是 base64 巨串，只记长度与前缀。 */
function summarize(input: string): string {
  return input.length <= 120 ? input : `${input.slice(0, 32)}…(${input.length}B)`
}
