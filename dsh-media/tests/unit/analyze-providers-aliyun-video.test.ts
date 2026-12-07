/**
 * analyze/providers/aliyun-video.ts 单测：
 * - planFrameSampling 纯函数边界（零时长/上限内/超上限缩放/间隔取整）
 * - analyzeFile 三分流：file 整文件直传 / frames 抽帧（消息「首行前言+中间帧+末行 prompt」
 *   顺序、fps 与 frames:v 参数、scaled 注明）/ auto 按体积阈值分流
 * - analyzeUrl video_url 直传；analyzeBase64 整文件等价 + mode=frames 报错
 * - ffprobe 缺失（ENOENT）/输出不可解析 的可读错误，不静默退回整文件
 * - HTTP 400/413 附内联上限提醒；空 content 错误
 * run 走 VideoDeps 注入口（不真调 ffmpeg），fetch 全局 mock。
 */
import { execFile } from 'node:child_process'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  AliyunVideoAnalyzer, AUTO_INLINE_LIMIT, DEFAULT_FRAME_INTERVAL_MS, MAX_FRAMES, planFrameSampling,
} from '../../src/analyze/providers/aliyun-video.ts'
import type { AnalyzeAliyunConfig } from '../../src/schema.ts'

const CONF: AnalyzeAliyunConfig = { enabled: true, model: 'qwen-vl-video', baseUrl: 'https://dashscope.test/v1', apiKey: 'KEY-V' }

// ---------- planFrameSampling（纯函数，不依赖 mock） ----------

describe('planFrameSampling — 间隔回退逻辑', () => {
  it('正常：duration/interval ≤ 上限 → 不缩放', () => {
    expect(planFrameSampling(10_000, 1000)).toEqual({ intervalMs: 1000, frameCount: 10, scaled: false })
  })

  it('零/负时长 → 至少 1 帧、不缩放', () => {
    expect(planFrameSampling(0, 1000)).toEqual({ intervalMs: 1000, frameCount: 1, scaled: false })
    expect(planFrameSampling(-5, 1000)).toEqual({ intervalMs: 1000, frameCount: 1, scaled: false })
  })

  it('边界：恰好等于上限 → 不缩放', () => {
    expect(planFrameSampling(20_000, 1000, 20)).toEqual({ intervalMs: 1000, frameCount: 20, scaled: false })
  })

  it('超上限 → 间隔放大到 duration/maxFrames、帧数压到上限、scaled=true', () => {
    expect(planFrameSampling(100_000, 1000, 20)).toEqual({ intervalMs: 5000, frameCount: 20, scaled: true })
  })

  it('间隔取整：小数 interval 向下取整、最小 1', () => {
    // 时长/间隔 ≤ 上限才不触发缩放，故用小时长验证 intervalMs 回传值
    expect(planFrameSampling(20, 0.5).intervalMs).toBe(1) // floor(0.5)=0 → max(1,0)=1；20/1=20 帧 ≤ 上限
    expect(planFrameSampling(60, 3).intervalMs).toBe(3)
  })

  it('缩放后间隔同样最小 1（极端长视频）', () => {
    const plan = planFrameSampling(Number.MAX_SAFE_INTEGER, 1, 20)
    expect(plan.intervalMs).toBeGreaterThanOrEqual(1)
    expect(plan.frameCount).toBe(20)
    expect(plan.scaled).toBe(true)
  })

  it('默认参数 = MAX_FRAMES(20)/DEFAULT_FRAME_INTERVAL_MS(1000) 口径一致', () => {
    expect(MAX_FRAMES).toBe(20)
    expect(DEFAULT_FRAME_INTERVAL_MS).toBe(1000)
    expect(planFrameSampling(100_000, DEFAULT_FRAME_INTERVAL_MS))
      .toEqual({ intervalMs: 5000, frameCount: 20, scaled: true })
  })
})

// ---------- 类方法（mock run + mock fetch） ----------

let calls: Array<{ url: string, body: Record<string, unknown> }>

function mockFetchOnce(handler?: (body: Record<string, unknown>) => Response): void {
  vi.stubGlobal('fetch', vi.fn(async (url: unknown, init: unknown) => {
    const body = JSON.parse(String((init as RequestInit).body)) as Record<string, unknown>
    calls.push({ url: String(url), body })
    return handler ? handler(body) : new Response(JSON.stringify({ choices: [{ message: { content: '视频理解结果' } }] }), { status: 200 })
  }))
}

function userContent(): Array<Record<string, unknown>> {
  return (calls[0]!.body.messages as Array<{ content: Array<Record<string, unknown>> }>)[0]!.content
}

/** 假抽帧 runner：ffprobe 给时长，ffmpeg 在帧目录造 2 张假帧。 */
function fakeRunner(durationSec: string) {
  return async (command: string, args: string[]): Promise<{ stdout: string }> => {
    if (command === 'ffprobe') {
      return { stdout: JSON.stringify({ format: { duration: durationSec } }) }
    }
    // ffmpeg：args 末位是帧输出 pattern 所在目录
    const framesDir = join(String(args[args.length - 1]), '..')
    writeFileSync(join(framesDir, 'frame-0001.jpg'), Buffer.from([0xFF, 0xD8, 1]))
    writeFileSync(join(framesDir, 'frame-0002.jpg'), Buffer.from([0xFF, 0xD8, 2]))
    return { stdout: '' }
  }
}

let dir: string

beforeEach(() => {
  calls = []
  dir = mkdtempSync(join(tmpdir(), 'dsh-media-aliyun-video-'))
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('AliyunVideoAnalyzer — analyzeFile mode=file（整文件直传）', () => {
  it('base64 内联 video_url（data:;base64 空前缀）+ prompt 恒为末段', async () => {
    const mp4 = join(dir, 'clip.mp4')
    writeFileSync(mp4, Buffer.from([1, 2, 3]))
    mockFetchOnce()
    const text = await new AliyunVideoAnalyzer(CONF).analyzeFile(mp4, '讲下剧情', { mode: 'file' })
    expect(text).toBe('视频理解结果')
    expect(calls[0]!.url).toBe('https://dashscope.test/v1/chat/completions')
    const content = userContent()
    expect(content).toHaveLength(2)
    expect(content[0]).toMatchObject({ type: 'video_url' })
    expect((content[0] as { video_url: { url: string } }).video_url.url)
      .toBe(`data:;base64,${Buffer.from([1, 2, 3]).toString('base64')}`)
    expect(content[1]).toEqual({ type: 'text', text: '讲下剧情' }) // prompt 恒为最后一行
  })

  it('prompt 缺省 → 通用描述作末段', async () => {
    const mp4 = join(dir, 'clip.mp4')
    writeFileSync(mp4, Buffer.from([1]))
    mockFetchOnce()
    await new AliyunVideoAnalyzer(CONF).analyzeFile(mp4, '', { mode: 'file' })
    expect(userContent().at(-1)).toEqual({ type: 'text', text: '请描述这段视频的内容。' })
  })

  it('整文件 HTTP 400 → 附内联上限提醒（video 版文案）', async () => {
    const mp4 = join(dir, 'clip.mp4')
    writeFileSync(mp4, Buffer.from([1]))
    mockFetchOnce(() => new Response('large', { status: 400 }))
    await expect(new AliyunVideoAnalyzer(CONF).analyzeFile(mp4, 'p', { mode: 'file' }))
      .rejects.toThrowError(/HTTP 400: large（提示：.*抽帧\/剪辑后再试）/)
  })
})

describe('AliyunVideoAnalyzer — analyzeFile mode=frames（本地抽帧）', () => {
  it('消息形状：首行前言 + 中间帧图 + 末行 prompt（设计拍板顺序）', async () => {
    const mp4 = join(dir, 'clip.mp4')
    writeFileSync(mp4, Buffer.from([1]))
    mockFetchOnce()
    const runArgs: Array<[string, string[]]> = []
    const run = async (command: string, args: string[]): Promise<{ stdout: string }> => {
      runArgs.push([command, args])
      return fakeRunner('20')(command, args)
    }
    const text = await new AliyunVideoAnalyzer(CONF, { run }).analyzeFile(mp4, '发生了什么', { mode: 'frames', frameIntervalMs: 10000 })
    expect(text).toBe('视频理解结果')
    expect(runArgs[0]![0]).toBe('ffprobe')
    expect(runArgs[1]![0]).toBe('ffmpeg')
    // fps = 1000/interval，frames:v = 帧数
    expect(runArgs[1]![1]).toContain('fps=0.100000')
    expect(runArgs[1]![1]).toContain('2') // frames:v 2（20s ÷ 10s）
    const content = userContent()
    expect(content).toHaveLength(4) // 前言 + 2 帧 + prompt
    expect(content[0]).toMatchObject({ type: 'text' })
    expect(String((content[0] as { text: string }).text)).toContain('均匀抽取的 2 帧图片')
    expect(String((content[0] as { text: string }).text)).toContain('每帧间隔约 10000 毫秒')
    expect(content[1]).toMatchObject({ type: 'image_url' })
    expect((content[1] as { image_url: { url: string } }).image_url.url.startsWith('data:image/jpeg;base64,')).toBe(true)
    expect(content[2]).toMatchObject({ type: 'image_url' })
    expect(content[3]).toEqual({ type: 'text', text: '发生了什么' }) // agent prompt 恒为最后一行
  })

  it('帧数超上限 → 间隔自动放大，结果注明实际间隔', async () => {
    const mp4 = join(dir, 'long.mp4')
    writeFileSync(mp4, Buffer.from([1]))
    mockFetchOnce()
    const run = fakeRunner('100') // 100s
    const text = await new AliyunVideoAnalyzer(CONF, { run }).analyzeFile(mp4, 'p', { mode: 'frames', frameIntervalMs: 1000 })
    expect(text).toBe('视频理解结果\n（抽帧实际间隔 5000 毫秒——帧数超模型上限，密度未给足）')
    const intro = String((userContent()[0] as { text: string }).text)
    expect(intro).toContain('均匀抽取的 2 帧图片')
    expect(intro).toContain('每帧间隔约 5000 毫秒')
    expect(intro).toContain('已从请求值 1000 毫秒放大')
  })

  it('frameIntervalMs 缺省用 1000', async () => {
    const mp4 = join(dir, 'clip.mp4')
    writeFileSync(mp4, Buffer.from([1]))
    mockFetchOnce()
    const run = fakeRunner('2')
    await new AliyunVideoAnalyzer(CONF, { run }).analyzeFile(mp4, 'p', { mode: 'frames' })
    expect(String((userContent()[0] as { text: string }).text)).toContain('每帧间隔约 1000 毫秒')
  })

  it('抽帧零产出 → 可读错误', async () => {
    const mp4 = join(dir, 'clip.mp4')
    writeFileSync(mp4, Buffer.from([1]))
    mockFetchOnce()
    const run = async (command: string): Promise<{ stdout: string }> => {
      if (command === 'ffprobe') return { stdout: JSON.stringify({ format: { duration: '5' } }) }
      return { stdout: '' } // ffmpeg 不造帧
    }
    await expect(new AliyunVideoAnalyzer(CONF, { run }).analyzeFile(mp4, 'p', { mode: 'frames' }))
      .rejects.toThrowError(/抽帧完成但未产出任何帧图片/)
  })

  it('ffprobe 缺失（ENOENT）→ 可读错误 + 安装提示，不静默退回整文件', async () => {
    const mp4 = join(dir, 'clip.mp4')
    writeFileSync(mp4, Buffer.from([1]))
    mockFetchOnce()
    const err = new Error('spawn ffprobe ENOENT') as Error & { code: string }
    err.code = 'ENOENT'
    const run = async (): Promise<{ stdout: string }> => { throw err }
    await expect(new AliyunVideoAnalyzer(CONF, { run }).analyzeFile(mp4, 'p', { mode: 'frames' }))
      .rejects.toThrowError(/视频抽帧需要 ffprobe（部署环境自备，未静默退回整文件.*apt install ffmpeg/)
  })

  it('ffprobe 非缺失类失败 → 「执行失败」可读错误', async () => {
    const mp4 = join(dir, 'clip.mp4')
    writeFileSync(mp4, Buffer.from([1]))
    mockFetchOnce()
    const run = async (): Promise<{ stdout: string }> => { throw new Error('exit code 1: bad file') }
    await expect(new AliyunVideoAnalyzer(CONF, { run }).analyzeFile(mp4, 'p', { mode: 'frames' }))
      .rejects.toThrowError(/ffprobe 执行失败：Error: exit code 1: bad file（未静默退回整文件/)
  })

  it('ffprobe 输出不可解析 → 可读错误（含原输出摘要）', async () => {
    const mp4 = join(dir, 'clip.mp4')
    writeFileSync(mp4, Buffer.from([1]))
    mockFetchOnce()
    const run = async (command: string): Promise<{ stdout: string }> => {
      if (command === 'ffprobe') return { stdout: 'garbage-not-json' }
      return { stdout: '' }
    }
    await expect(new AliyunVideoAnalyzer(CONF, { run }).analyzeFile(mp4, 'p', { mode: 'frames' }))
      .rejects.toThrowError(/ffprobe 解析视频时长失败.*未静默退回整文件/)
  })

  it('ffprobe duration 非正数 → 「duration 非法」错误', async () => {
    const mp4 = join(dir, 'clip.mp4')
    writeFileSync(mp4, Buffer.from([1]))
    mockFetchOnce()
    const run = async (command: string): Promise<{ stdout: string }> => {
      if (command === 'ffprobe') return { stdout: JSON.stringify({ format: { duration: '-3' } }) }
      return { stdout: '' }
    }
    await expect(new AliyunVideoAnalyzer(CONF, { run }).analyzeFile(mp4, 'p', { mode: 'frames' }))
      .rejects.toThrowError(/ffprobe 解析视频时长失败.*duration 非法/)
  })
})

describe('AliyunVideoAnalyzer — auto 模式按体积分流', () => {
  it('小文件（base64 ≤8MB）→ 整文件直传', async () => {
    const small = join(dir, 'small.mp4')
    writeFileSync(small, Buffer.alloc(100))
    mockFetchOnce()
    const run = vi.fn()
    await new AliyunVideoAnalyzer(CONF, { run }).analyzeFile(small, 'p')
    expect(run).not.toHaveBeenCalled() // 未抽帧
    expect(userContent()[0]).toMatchObject({ type: 'video_url' })
  })

  it('大文件（base64 >8MB）→ 自动转抽帧', async () => {
    const big = join(dir, 'big.mp4')
    // len*4/3 > 8MB → len > 6MB
    writeFileSync(big, Buffer.alloc(Math.ceil(AUTO_INLINE_LIMIT * 3 / 4) + 1024))
    mockFetchOnce()
    const run = fakeRunner('3')
    const text = await new AliyunVideoAnalyzer(CONF, { run }).analyzeFile(big, 'p')
    expect(text).toBe('视频理解结果')
    expect(userContent()[0]).toMatchObject({ type: 'text' }) // 抽帧消息以帧序前言开头
  })

  it('auto 模式显式传 mode=auto 同样分流', async () => {
    const small = join(dir, 'small2.mp4')
    writeFileSync(small, Buffer.alloc(64))
    mockFetchOnce()
    await new AliyunVideoAnalyzer(CONF).analyzeFile(small, 'p', { mode: 'auto' })
    expect(userContent()[0]).toMatchObject({ type: 'video_url' })
  })
})

describe('AliyunVideoAnalyzer — analyzeUrl / analyzeBase64', () => {
  it('analyzeUrl：video_url 直传原 url，prompt 补末段', async () => {
    mockFetchOnce()
    const text = await new AliyunVideoAnalyzer(CONF).analyzeUrl('https://cdn.x.io/v.mp4?tok=1', '总结')
    expect(text).toBe('视频理解结果')
    const content = userContent()
    expect(content).toHaveLength(2)
    expect(content[0]).toMatchObject({ type: 'video_url' })
    expect((content[0] as { video_url: { url: string } }).video_url.url).toBe('https://cdn.x.io/v.mp4?tok=1')
    expect(content[1]).toEqual({ type: 'text', text: '总结' })
  })

  it('analyzeBase64：data URI 进 video_url（整文件等价）', async () => {
    mockFetchOnce()
    const uri = 'data:video/mp4;base64,QUJDRA=='
    await new AliyunVideoAnalyzer(CONF).analyzeBase64(uri, 'p')
    expect((userContent()[0] as { video_url: { url: string } }).video_url.url).toBe(uri)
  })

  it('analyzeBase64 + mode=frames → 报错（data URI 无法抽帧）', async () => {
    mockFetchOnce()
    await expect(new AliyunVideoAnalyzer(CONF).analyzeBase64('data:video/mp4;base64,QUJD', 'p', { mode: 'frames' }))
      .rejects.toThrowError(/base64 通道不支持抽帧/)
  })

  it('analyzeBase64 HTTP 413 → 附内联上限提醒', async () => {
    mockFetchOnce(() => new Response('entity too large', { status: 413 }))
    await expect(new AliyunVideoAnalyzer(CONF).analyzeBase64('data:video/mp4;base64,QUJD', 'p'))
      .rejects.toThrowError(/HTTP 413: entity too large（提示：/)
  })

  it('analyzeUrl HTTP 500 → 不附上限提醒（inlineBytes=null）', async () => {
    mockFetchOnce(() => new Response('oops', { status: 500 }))
    await expect(new AliyunVideoAnalyzer(CONF).analyzeUrl('https://x.io/v.mp4', 'p'))
      .rejects.toThrowError(/^HTTP 500: oops$/)
  })
})

describe('AliyunVideoAnalyzer — 空 content / apiKey 头', () => {
  it('空 content → 可读错误（提示视频理解模型仅支持 video_url）', async () => {
    mockFetchOnce(() => new Response(JSON.stringify({ choices: [{ message: { content: null } }] }), { status: 200 }))
    await expect(new AliyunVideoAnalyzer(CONF).analyzeUrl('https://x.io/v.mp4', 'p'))
      .rejects.toThrowError(/模型返回空 content.*video_url/)
  })

  it('apiKey 为空 → 不带 Authorization 头', async () => {
    mockFetchOnce()
    await new AliyunVideoAnalyzer({ ...CONF, apiKey: '' }).analyzeUrl('https://x.io/v.mp4', 'p')
    const headers = (vi.mocked(fetch).mock.calls[0]![1] as RequestInit).headers as Record<string, string>
    expect(headers.Authorization).toBeUndefined()
  })

  it('默认 run 走 execFile（真 ffprobe 分支只验证接线：非 ENOENT 错误包装）', async () => {
    const mp4 = join(dir, 'clip.mp4')
    writeFileSync(mp4, Buffer.from([1]))
    mockFetchOnce()
    // 真跑 ffprobe —— 若环境装了 ffprobe 会因假文件失败走「执行失败」；没装走 ENOENT；
    // 两者都是可读错误，不断言具体分支，只断言行否为可读包装且不含未捕获异常。
    const analyzer = new AliyunVideoAnalyzer(CONF) // 不注入 run
    await expect(analyzer.analyzeFile(mp4, 'p', { mode: 'frames' }))
      .rejects.toThrowError(/视频抽帧需要 ffprobe|ffprobe 执行失败|ffprobe 解析视频时长失败/)
    // execFile 已 import（promisify 包装存在）
    expect(typeof execFile).toBe('function')
  })
})
