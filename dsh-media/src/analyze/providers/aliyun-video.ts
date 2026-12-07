/**
 * video×aliyun 实现（media-prime.md §实现同步）：视频解析，含整文件直传与抽帧
 * 两分支。独立完整实现——自己的 POST {baseUrl}/chat/completions、抽帧与
 * content 段构造；三个 aliyun 不共享 helper。
 * 分流：mode=file 整文件转 base64 直传；mode=frames 本地抽帧；mode 缺省
 * （auto）按体积自定——base64 后超阈值（约 8MB，低于阿里 10MB 上限留余量）
 * 自动转抽帧。抽帧：ffmpeg 按 frameIntervalMs 均匀抽帧拼多图消息（首段文字
 * 帧序说明、中间按序帧图、末段 prompt——设计拍板：agent prompt 恒为最后一行）；
 * 帧数超模型上限时间隔自动放大到时长 ÷ 上限，返回结果注明实际间隔；
 * ffmpeg 缺失报可读错误，不静默退回整文件。
 * base64 通道只支持整文件直传（无法对 data URI 抽帧——需抽帧请落本地路径传 mode=frames）。
 * apiKey 只经 conf 进构造。
 */
import { execFile } from 'node:child_process'
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import type { AnalyzeAliyunConfig } from '../../schema.ts'
import type { AnalyzeFileOptions, MediaAnalyzer } from '../../core/types.ts'

/** auto 模式内联阈值：base64 串长度超此值转抽帧（约 8MB，低于阿里 10MB 上限留余量）。 */
export const AUTO_INLINE_LIMIT = 8 * 1024 * 1024
/** 抽帧模型上限：帧数超过时间隔自动放大（拍板留余量，密度不足在结果注明）。 */
export const MAX_FRAMES = 20
/** 抽帧缺省间隔（media-prime.md：frameIntervalMs 缺省 1000）。 */
export const DEFAULT_FRAME_INTERVAL_MS = 1000

/** 抽帧外部命令注入口（测试注入假 runner 造句柄场景，不真调 ffmpeg）。 */
export interface VideoDeps {
  readonly run?: (command: string, args: string[]) => Promise<{ stdout: string | Buffer }>
}

const execFileAsync = promisify(execFile)

/** 抽帧采样计划（纯函数，间隔回退逻辑可单测）：帧数超上限时间隔放大到
 *  时长 ÷ 上限；scaled=true 表示密度被压，结果需注明实际间隔。 */
export function planFrameSampling(
  durationMs: number,
  requestedIntervalMs: number,
  maxFrames: number = MAX_FRAMES,
): { intervalMs: number, frameCount: number, scaled: boolean } {
  const interval = Math.max(1, Math.floor(requestedIntervalMs))
  if (durationMs <= 0 || Math.ceil(durationMs / interval) <= maxFrames) {
    return { intervalMs: interval, frameCount: Math.max(1, Math.ceil(durationMs / interval)), scaled: false }
  }
  const scaledInterval = Math.max(1, Math.ceil(durationMs / maxFrames))
  return { intervalMs: scaledInterval, frameCount: maxFrames, scaled: true }
}

export class AliyunVideoAnalyzer implements MediaAnalyzer {
  private readonly run: (command: string, args: string[]) => Promise<{ stdout: string | Buffer }>

  constructor(
    private readonly config: AnalyzeAliyunConfig,
    deps?: VideoDeps,
  ) {
    this.run = deps?.run ?? ((command, args) => execFileAsync(command, args, { maxBuffer: 64 * 1024 * 1024 }))
  }

  /** 本地文件：按 mode 分流（file 直传 / frames 抽帧 / auto 按体积自定）。 */
  async analyzeFile(path: string, prompt: string, options?: AnalyzeFileOptions): Promise<string> {
    const mode = options?.mode ?? 'auto'
    if (mode === 'file') return this.analyzeInlineFile(path, prompt)
    if (mode === 'frames') return this.analyzeFrames(path, prompt, options?.frameIntervalMs)
    // auto：base64 后超阈值自动转抽帧
    const inlineBytes = Math.ceil(readFileSync(path).length * 4 / 3)
    return inlineBytes > AUTO_INLINE_LIMIT
      ? this.analyzeFrames(path, prompt, options?.frameIntervalMs)
      : this.analyzeInlineFile(path, prompt)
  }

  /** 原 url：video_url 直传（url 模式模型服务端自行处理视频，不收抽帧参数）。 */
  async analyzeUrl(url: string, prompt: string): Promise<string> {
    return this.post(prompt, [{ type: 'video_url', video_url: { url } }], null)
  }

  /** base64 直传：整文件等价——data URI 进 video_url；mode=frames 不支持
   *  （data URI 无法抽帧，需抽帧请落本地路径后走 analyzeFile mode=frames）。 */
  async analyzeBase64(dataUri: string, prompt: string, options?: AnalyzeFileOptions): Promise<string> {
    if (options?.mode === 'frames') {
      throw new Error('base64 通道不支持抽帧：请将视频保存为本地路径后传 mode=frames。')
    }
    return this.post(prompt, [{ type: 'video_url', video_url: { url: dataUri } }], dataUri.length)
  }

  /** 整文件分支：base64 内联 video_url（data:;base64 空前缀）。 */
  private async analyzeInlineFile(path: string, prompt: string): Promise<string> {
    const bytes = readFileSync(path)
    const data = `data:;base64,${bytes.toString('base64')}`
    return this.post(prompt, [{ type: 'video_url', video_url: { url: data } }], data.length)
  }

  /** 抽帧分支：ffprobe 取时长 → 定间隔（超上限自动放大）→ ffmpeg 均匀抽帧
   *  → 拼多图消息（首段帧序说明、中间按序帧图、末段 prompt——设计拍板）→ 调用 →
   *  清理临时帧目录。ffmpeg/ffprobe 缺失报可读错误，不静默退回整文件。 */
  private async analyzeFrames(path: string, prompt: string, frameIntervalMs?: number): Promise<string> {
    const durationMs = await this.probeDuration(path)
    const plan = planFrameSampling(durationMs, frameIntervalMs ?? DEFAULT_FRAME_INTERVAL_MS)
    const framesDir = mkdtempSync(join(tmpdir(), 'dsh-media-frames-'))
    try {
      const fps = (1000 / plan.intervalMs).toFixed(6)
      await this.run('ffmpeg', [
        '-y', '-i', path, '-vf', `fps=${fps}`, '-frames:v', `${plan.frameCount}`,
        join(framesDir, 'frame-%04d.jpg'),
      ])
      const frames = readdirSync(framesDir).filter((name) => name.endsWith('.jpg')).sort()
      if (frames.length === 0) throw new Error('抽帧完成但未产出任何帧图片（请检查视频文件是否可读）')
      const intro = `以下是从视频中均匀抽取的 ${frames.length} 帧图片`
        + `（每帧间隔约 ${plan.intervalMs} 毫秒`
        + `${plan.scaled ? `，因帧数超模型上限已从请求值 ${frameIntervalMs ?? DEFAULT_FRAME_INTERVAL_MS} 毫秒放大，密度未给足` : ''}）。请结合这些帧理解视频内容。`
      const items: Record<string, unknown>[] = [
        { type: 'text', text: intro },
        ...frames.map((name) => ({
          type: 'image_url',
          image_url: { url: `data:image/jpeg;base64,${readFileSync(join(framesDir, name)).toString('base64')}` },
        })),
      ]
      const text = await this.post(prompt, items, null)
      return plan.scaled ? `${text}\n（抽帧实际间隔 ${plan.intervalMs} 毫秒——帧数超模型上限，密度未给足）` : text
    } finally {
      rmSync(framesDir, { recursive: true, force: true })
    }
  }

  /** ffprobe 取视频时长（毫秒）；命令缺失/解析失败抛可读错误（含「未静默退回整文件」提示）。 */
  private async probeDuration(path: string): Promise<number> {
    let stdout: string | Buffer
    try {
      const result = await this.run('ffprobe', [
        '-v', 'error', '-show_entries', 'format=duration', '-of', 'json', path,
      ])
      stdout = result.stdout
    } catch (error) {
      throw frameToolError('ffprobe', error)
    }
    try {
      const duration = Number((JSON.parse(String(stdout)) as { format?: { duration?: string } }).format?.duration)
      if (!Number.isFinite(duration) || duration <= 0) throw new Error(`duration 非法：${String(stdout).slice(0, 80)}`)
      return Math.round(duration * 1000)
    } catch (error) {
      if (error instanceof Error && error.message.startsWith('视频抽帧')) throw error
      throw new Error(`ffprobe 解析视频时长失败：${error instanceof Error ? error.message : String(error)}（未静默退回整文件——如确认要整文件解析可传 mode=file）`)
    }
  }

  /** 本实现自己的调用尾程：POST {baseUrl}/chat/completions（OpenAI 兼容主面）。
   *  items 为媒体/帧序段，prompt 恒补在末段（缺省通用描述——设计拍板：agent
   *  prompt 仅为最后一行，第一行脚本生成）。
   *  inlineBytes = base64 内联串长度——整文件分支遇 HTTP 400/413 时附上限提醒。 */
  private async post(prompt: string, items: Record<string, unknown>[], inlineBytes: number | null): Promise<string> {
    const content = [
      ...items,
      { type: 'text', text: prompt === '' ? '请描述这段视频的内容。' : prompt },
    ]
    const res = await fetch(`${trimSlash(this.config.baseUrl)}/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...this.config.apiKey !== '' ? { Authorization: `Bearer ${this.config.apiKey}` } : {},
      },
      body: JSON.stringify({
        model: this.config.model,
        messages: [{ role: 'user', content }],
      }),
    })
    if (!res.ok) {
      const detail = (await res.text()).slice(0, 200)
      const limitHint = inlineBytes !== null && (res.status === 400 || res.status === 413)
        ? `（提示：本次以 base64 内联提交约 ${(inlineBytes / 1048576).toFixed(1)}MB，HTTP ${res.status} 常见原因是内联载荷超网关上限——大视频可改用公网 URL 传入，或抽帧/剪辑后再试）`
        : ''
      throw new Error(`HTTP ${res.status}: ${detail}${limitHint}`)
    }
    const body = await res.json() as { choices?: Array<{ message?: { content?: string | null } }> }
    const text = body.choices?.[0]?.message?.content
    if (typeof text !== 'string' || text.trim() === '') {
      throw new Error('模型返回空 content（请检查模型名与模态是否匹配，如视频理解模型仅支持 video_url）')
    }
    return text
  }
}

/** ffmpeg/ffprobe  spawn 失败的统一可读错误（ENOENT = 未安装）。 */
function frameToolError(tool: 'ffmpeg' | 'ffprobe', error: unknown): Error {
  const raw = error instanceof Error ? `${error.name}: ${error.message}` : String(error)
  if (/ENOENT/.test(raw)) {
    return new Error(`视频抽帧需要 ${tool}（部署环境自备，未静默退回整文件——缺失可 bash 安装：Debian/Ubuntu apt install ffmpeg；CentOS/AlibabaCloudLinux dnf install -y ffmpeg。装完即生效，无需重启。如确认要整文件解析可传 mode=file）`)
  }
  return new Error(`${tool} 执行失败：${raw}（未静默退回整文件——如确认要整文件解析可传 mode=file）`)
}

function trimSlash(url: string): string {
  return url.endsWith('/') ? url.slice(0, -1) : url
}
