/**
 * image×host 实现（media-prime.md §实现同步）：自然语言自服务——不发起任何
 * 调用，返回一句自然语言指令让调用方模型自己读文件/自己分析（主模型模态
 * 未知且类型众多无法适配）。host 三个同形各一份，不共享（拍板）。
 */
import type { MediaAnalyzer } from '../../core/types.ts'

export class HostImageAnalyzer implements MediaAnalyzer {
  /** 本地路径：返回自服务指令。 */
  async analyzeFile(path: string, prompt: string): Promise<string> {
    return instruction(`请自行读取图片文件 ${path}`, prompt, '请描述这张图片的内容。')
  }

  /** 原 url：返回自服务指令。 */
  async analyzeUrl(url: string, prompt: string): Promise<string> {
    return instruction(`请自行拉取图片 ${url}`, prompt, '请描述这张图片的内容。')
  }

  /** base64 直传：巨串不进指令，只点明存在与 MIME。 */
  async analyzeBase64(dataUri: string, prompt: string): Promise<string> {
    const mime = /^data:([^;,]+);base64,/.exec(dataUri)?.[1] ?? 'image/*'
    return instruction(`收到一张 base64 内联图片（MIME: ${mime}，data URI 在入参 input 中），请自行解码查看`, prompt, '请描述这张图片的内容。')
  }
}

/** 自然语言指令：调用方模型用自己的工具链完成分析。 */
function instruction(action: string, prompt: string, fallback: string): string {
  return `${action} 并回答：${prompt === '' ? fallback : prompt}`
}
