/**
 * image×aliyun 实现（media-prime.md §实现同步）：图片解析。独立完整实现——
 * 自己的 POST {baseUrl}/chat/completions 与 content 段构造；三个 aliyun
 * 不共享 helper（拍板：换端点自由度优先，某一个实现换专用端点只改本文件）。
 * 三通道（本地/ url / base64 直传）均转 image_url part。apiKey 只经 conf 进构造，不进日志。
 */
import { readFileSync } from 'node:fs'
import type { AnalyzeAliyunConfig } from '../../schema.ts'
import type { MediaAnalyzer } from '../../core/types.ts'

const MIME_BY_EXT: Record<string, string> = {
  '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png',
  '.gif': 'image/gif', '.webp': 'image/webp', '.bmp': 'image/bmp',
}

export class AliyunImageAnalyzer implements MediaAnalyzer {
  constructor(private readonly config: AnalyzeAliyunConfig) {}

  /** 本地文件：整文件转 base64 走 image_url（data:image/*;base64）。 */
  async analyzeFile(path: string, prompt: string): Promise<string> {
    const bytes = readFileSync(path)
    const mime = MIME_BY_EXT[extnameOf(path)] ?? 'image/png'
    return this.post(prompt, {
      type: 'image_url',
      image_url: { url: `data:${mime};base64,${bytes.toString('base64')}` },
    })
  }

  /** 原 url：image_url 直传 url（模型侧抓取，成败在模型侧）。 */
  async analyzeUrl(url: string, prompt: string): Promise<string> {
    return this.post(prompt, { type: 'image_url', image_url: { url } })
  }

  /** base64 直传：data URI 原样进 image_url（MIME 已由 data URI 声明）。 */
  async analyzeBase64(dataUri: string, prompt: string): Promise<string> {
    return this.post(prompt, { type: 'image_url', image_url: { url: dataUri } })
  }

  /** 本实现自己的调用尾程：POST {baseUrl}/chat/completions（OpenAI 兼容主面）。 */
  private async post(prompt: string, item: Record<string, unknown>): Promise<string> {
    const res = await fetch(`${trimSlash(this.config.baseUrl)}/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...this.config.apiKey !== '' ? { Authorization: `Bearer ${this.config.apiKey}` } : {},
      },
      body: JSON.stringify({
        model: this.config.model,
        messages: [{
          role: 'user',
          content: [
            { type: 'text', text: prompt === '' ? '请描述这张图片的内容。' : prompt },
            item,
          ],
        }],
      }),
    })
    if (!res.ok) {
      const detail = (await res.text()).slice(0, 200)
      throw new Error(`HTTP ${res.status}: ${detail}`)
    }
    const body = await res.json() as { choices?: Array<{ message?: { content?: string | null } }> }
    const text = body.choices?.[0]?.message?.content
    if (typeof text !== 'string' || text.trim() === '') {
      throw new Error('模型返回空 content（请检查模型名与模态是否匹配）')
    }
    return text
  }
}

function trimSlash(url: string): string {
  return url.endsWith('/') ? url.slice(0, -1) : url
}

function extnameOf(path: string): string {
  const dot = path.lastIndexOf('.')
  return dot >= 0 ? path.slice(dot).toLowerCase() : ''
}
