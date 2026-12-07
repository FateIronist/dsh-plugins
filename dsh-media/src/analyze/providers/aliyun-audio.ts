/**
 * audio×aliyun 实现（media-prime.md §实现同步）：音频解析（ASR）。独立完整实现——
 * 自己的 POST {baseUrl}/chat/completions 与 content 段构造；三个 aliyun
 * 不共享 helper。audio 协议只认 base64：url 模式现拉字节内联（现签发
 * url 会过期，拉取失败给可读错误）；内联遇 HTTP 400/413 附上限提醒。
 * 三通道（本地/ url / base64 直传）本质同一通道：input_audio part + format。
 * apiKey 只经 conf 进构造。
 */
import { readFileSync } from 'node:fs'
import type { AnalyzeAliyunConfig } from '../../schema.ts'
import type { MediaAnalyzer } from '../../core/types.ts'

export class AliyunAudioAnalyzer implements MediaAnalyzer {
  constructor(private readonly config: AnalyzeAliyunConfig) {}

  /** 本地文件：整文件 base64 内联 input_audio（data:;base64 空前缀 + format）。 */
  async analyzeFile(path: string, prompt: string): Promise<string> {
    const bytes = readFileSync(path)
    const data = `data:;base64,${bytes.toString('base64')}`
    return this.post(prompt, {
      type: 'input_audio',
      input_audio: { data, format: extnameOf(path).replace('.', '') || 'wav' },
    }, data.length)
  }

  /** 原 url：协议只认 base64——现拉字节内联；15s 超时，拉取失败抛可读错误。 */
  async analyzeUrl(url: string, prompt: string): Promise<string> {
    const bytes = await this.fetchUrlBytes(url)
    const data = `data:;base64,${bytes.toString('base64')}`
    return this.post(prompt, {
      type: 'input_audio',
      // format 取 pathname 扩展名（剥查询串/锚点，防 'aac?exp' 之类污染；无扩展名缺省 wav）
      input_audio: { data, format: extnameOf(url.split(/[?#]/, 1)[0]!).replace('.', '') || 'wav' },
    }, data.length)
  }

  /** base64 直传：data URI 原样进 input_audio（format 取 MIME 子类型，缺省 wav）。 */
  async analyzeBase64(dataUri: string, prompt: string): Promise<string> {
    return this.post(prompt, {
      type: 'input_audio',
      input_audio: { data: dataUri, format: formatOfDataUri(dataUri) },
    }, dataUri.length)
  }

  /** 现拉 url 字节：15s 超时；原 url 过期/不可达时抛可读错误。 */
  private async fetchUrlBytes(url: string): Promise<Buffer> {
    let res: Response
    try {
      res = await fetch(url, { signal: AbortSignal.timeout(15_000) })
    } catch (error) {
      throw new Error(`拉取音频失败（原 url 可能已过期，可尝试重新获取后重传）：${error instanceof Error ? error.message : String(error)}`)
    }
    if (!res.ok) throw new Error(`拉取音频失败：HTTP ${res.status}（原 url 可能已过期，可尝试重新获取后重传）`)
    return Buffer.from(await res.arrayBuffer())
  }

  /** 本实现自己的调用尾程：POST {baseUrl}/chat/completions（OpenAI 兼容主面）。
   *  inlineBytes = base64 内联串长度——HTTP 400/413 时附上限提醒。 */
  private async post(prompt: string, item: Record<string, unknown>, inlineBytes: number): Promise<string> {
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
            { type: 'text', text: prompt === '' ? '请转写这段音频的内容。' : prompt },
            item,
          ],
        }],
      }),
    })
    if (!res.ok) {
      const detail = (await res.text()).slice(0, 200)
      const limitHint = res.status === 400 || res.status === 413
        ? `（提示：本次以 base64 内联提交约 ${(inlineBytes / 1048576).toFixed(1)}MB，HTTP ${res.status} 常见原因是内联载荷超网关上限——长语音可改用公网 URL 传入，或剪辑后再试）`
        : ''
      throw new Error(`HTTP ${res.status}: ${detail}${limitHint}`)
    }
    const body = await res.json() as { choices?: Array<{ message?: { content?: string | null } }> }
    const text = body.choices?.[0]?.message?.content
    if (typeof text !== 'string' || text.trim() === '') {
      throw new Error('模型返回空 content（请检查模型名与模态是否匹配，如 ASR 专用模型仅支持 input_audio）')
    }
    return text
  }
}

/** data URI 的 format：MIME 子类型（audio/wav→wav），取不出缺省 wav。 */
function formatOfDataUri(dataUri: string): string {
  const mime = /^data:([^;,]+);base64,/.exec(dataUri)?.[1] ?? ''
  const sub = mime.split('/')[1]
  return sub === undefined || sub === '' ? 'wav' : sub
}

function trimSlash(url: string): string {
  return url.endsWith('/') ? url.slice(0, -1) : url
}

function extnameOf(path: string): string {
  // basename 上取扩展名：域名/目录点段（x.io/audio、/a.b/clip）不参与
  const name = path.split(/[\\/]/).pop() ?? ''
  const dot = name.lastIndexOf('.')
  if (dot <= 0) return ''
  return name.slice(dot).toLowerCase()
}
