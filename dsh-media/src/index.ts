/**
 * dsh-media 插件入口（media-prime.md §实现同步 index.ts）：
 * inject conf/log/datahome（dsh-base 三服务）+ tools（dsh-agent）+ systemPrompt
 * （media-analyze 段注入）。apply 做四件事：注册 media conf 行（整行 volatile）、
 * 登记 seed 目录、注册两个工具、注册 media-analyze 系统提示词段。
 * 工具工厂与段渲染是纯函数，可单测。
 */
import type { Context } from '@deepseek-ai/cordis'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { resolve, sep } from 'node:path'
// pulls in the `Context.systemPrompt` declaration augmentation
import type {} from '@deepseek-ai/dsh-system-prompt'
import { readLive, moduleLog, type LogMethods } from '@fateironist/dsh-base'
import { mediaSchema, type MediaConfig } from './schema.ts'
import { createMediaAnalyzeTool } from './analyze/tool.ts'
import { createMediaGenerateTool } from './generate/tool.ts'

export const name = 'media'
export const inject = ['conf', 'log', 'datahome', 'tools', 'systemPrompt'] as const

/** 系统提示词入口文件（seed 原样物化到 $datahome/companion-bot/system/，用户可改，改完即生效）。 */
const PROMPT_FILE = 'companion-bot/system/media-analyze.md'
const PROMPT_SECTION = 'media:media-analyze'
/** 段位置：与 companion-bot 清单（0~420）同刻度，居于 message-format(412) 之后。 */
const PROMPT_ORDER = 415

export { mediaSchema }
export type { MediaConfig, AnalyzeConfig, GenerateConfig, AnalyzeSlotConfig, GenerateAudioConfig } from './schema.ts'
export { classifyInput } from './core/sniff.ts'
export type { InputChannel, ClassifiedInput } from './core/sniff.ts'
export type {
  MediaKind, GenerateKind, AnalyzeProvider, GenerateProvider,
  AnalyzeFileOptions, MediaAnalyzer, MediaGenerator, AudioGenerateInput,
  VoiceEnrollment, GenerateCellDeps,
} from './core/types.ts'
export {
  ANALYZE_CELLS, GENERATE_CELLS, resolveAnalyzer, resolveGenerator,
  generateMethodOf, instantiateAnalyzer, instantiateGenerator,
} from './core/registry.ts'

export function apply(ctx: Context, config: MediaConfig): void {
  ctx.conf.register('media', mediaSchema, config)

  // src/ 与 lib/ 同为包根下一层，../seed 两种形态都指到包根 seed 树
  ctx.datahome.register(fileURLToPath(new URL('../seed', import.meta.url)))

  const readMedia = (): MediaConfig => readLive(ctx.conf.get<MediaConfig>('media'))
  const dataHome = (): string => ctx.datahome.getPath()

  ctx.tools.register(createMediaAnalyzeTool(() => readMedia().analyze, ctx.logger, { dataHome }))
  ctx.tools.register(createMediaGenerateTool(() => readMedia().generate, ctx.logger, { dataHome }))

  // 系统提示词注入：正文每次组装现读（改 md 即生效，无需重挂）。
  const disposePrompt = ctx.systemPrompt.section({
    name: PROMPT_SECTION,
    order: PROMPT_ORDER,
    text: () => renderPromptSection(dataHome(), moduleLog(ctx.logger, 'src/index.ts')),
  })
  ctx.effect(() => disposePrompt, 'media.media-analyze.prompt-section')
}

export function renderPromptSection(dataHome: string, log: LogMethods): string {
  const full = resolve(dataHome, PROMPT_FILE)
  if (full !== dataHome && !full.startsWith(dataHome + sep)) {
    log.error({ event: 'system.section.path.escaped', source: { method: 'renderPromptSection' }, file: PROMPT_FILE })
    return ''
  }
  try {
    const body = readFileSync(full, 'utf8')
    return `<${PROMPT_SECTION}>\n${body}\n</${PROMPT_SECTION}>`
  } catch (error) {
    log.error({ event: 'system.section.read.failed', source: { method: 'renderPromptSection' }, file: PROMPT_FILE }, error)
    return ''
  }
}
