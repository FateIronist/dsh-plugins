/**
 * analyze/providers/aliyun-audio.ts 单测：三通道 input_audio 组装（data:;base64
 * 空前缀 + format）、url 现拉字节（成功/失败/HTTP 非 2xx）、formatOfDataUri
 * （MIME 子类型/缺省 wav）、HTTP 400/413 附内联上限提醒、空 content 错误。
 * 全局 fetch mock（url 拉字节 + chat/completions 两次调用序列）。
 */
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AliyunAudioAnalyzer } from '../../src/analyze/providers/aliyun-audio.ts'
import type { AnalyzeAliyunConfig } from '../../src/schema.ts'

const CONF: AnalyzeAliyunConfig = { enabled: true, model: 'qwen-audio-asr', baseUrl: 'https://dashscope.test/', apiKey: 'KEY-9' }

let calls: Array<{ url: string, body: Record<string, unknown> }>
let queue: Array<() => Response>

function mockFetchQueue(): void {
  vi.stubGlobal('fetch', vi.fn(async (url: unknown, init: unknown) => {
    const rawBody = (init as RequestInit | undefined)?.body
    calls.push({ url: String(url), body: rawBody === undefined ? {} : JSON.parse(String(rawBody)) as Record<string, unknown> })
    return queue.shift()!()
  }))
}

function okResponse(text: string): () => Response {
  return () => new Response(JSON.stringify({ choices: [{ message: { content: text } }] }), { status: 200 })
}

let dir: string

beforeEach(() => {
  calls = []
  queue = []
  dir = mkdtempSync(join(tmpdir(), 'dsh-media-aliyun-audio-'))
})

afterEach(() => {
  vi.unstubAllGlobals()
})

function audioPartOf(index = 0): { type: string, input_audio: { data: string, format: string } } {
  return (calls[index]!.body.messages as Array<{ content: Array<never> }>)[0]!.content[1] as never
}
function textPartOf(index = 0): { type: string, text: string } {
  return (calls[index]!.body.messages as Array<{ content: Array<never> }>)[0]!.content[0] as never
}

describe('AliyunAudioAnalyzer — analyzeFile', () => {
  it('本地文件转 data:;base64 空前缀 + format=扩展名', async () => {
    const mp3 = join(dir, 'voice.mp3')
    writeFileSync(mp3, Buffer.from([1, 2, 3, 4]))
    queue.push(okResponse('转写结果'))
    mockFetchQueue()
    const text = await new AliyunAudioAnalyzer(CONF).analyzeFile(mp3, '转写')
    expect(text).toBe('转写结果')
    expect(calls).toHaveLength(1)
    expect(calls[0]!.url).toBe('https://dashscope.test/chat/completions')
    const part = audioPartOf()
    expect(part.type).toBe('input_audio')
    expect(part.input_audio.data).toBe(`data:;base64,${Buffer.from([1, 2, 3, 4]).toString('base64')}`)
    expect(part.input_audio.format).toBe('mp3')
    expect(textPartOf().text).toBe('转写')
  })

  it('无扩展名 → format 缺省 wav', async () => {
    const p = join(dir, 'noext')
    writeFileSync(p, Buffer.from([1]))
    queue.push(okResponse('x'))
    mockFetchQueue()
    await new AliyunAudioAnalyzer(CONF).analyzeFile(p, '')
    expect(audioPartOf().input_audio.format).toBe('wav')
  })

  it('prompt 为空 → 缺省转写文案', async () => {
    const p = join(dir, 'a.wav')
    writeFileSync(p, Buffer.from([1]))
    queue.push(okResponse('x'))
    mockFetchQueue()
    await new AliyunAudioAnalyzer(CONF).analyzeFile(p, '')
    expect(textPartOf().text).toBe('请转写这段音频的内容。')
  })
})

describe('AliyunAudioAnalyzer — analyzeUrl（现拉字节内联）', () => {
  // BUG 回归锚已翻转（analyzeUrl 剥查询串后取 pathname 扩展名）。
  it('url 带查询串时 format 只取 pathname 扩展名', async () => {
    queue.push(() => new Response(Buffer.from([5]), { status: 200 }))
    queue.push(okResponse('x'))
    mockFetchQueue()
    await new AliyunAudioAnalyzer(CONF).analyzeUrl('https://oss.x.io/a/clip.aac?expired-soon', 'p')
    expect(audioPartOf(1).input_audio.format).toBe('aac')
  })

  it('先拉 url 字节再内联 input_audio（两次调用序列）', async () => {
    const audioBytes = Buffer.from([5, 6, 7])
    queue.push(() => new Response(audioBytes, { status: 200 }))
    queue.push(okResponse('url 转写'))
    mockFetchQueue()
    const text = await new AliyunAudioAnalyzer(CONF).analyzeUrl('https://oss.x.io/a/clip.aac', 'p')
    expect(text).toBe('url 转写')
    expect(calls).toHaveLength(2)
    expect(calls[0]!.url).toBe('https://oss.x.io/a/clip.aac') // 现拉
    expect(calls[1]!.url).toBe('https://dashscope.test/chat/completions')
    const part = audioPartOf(1)
    expect(part.input_audio.data).toBe(`data:;base64,${audioBytes.toString('base64')}`)
    expect(part.input_audio.format).toBe('aac')
  })

  // BUG 回归锚已翻转（同上修复：'https://x.io/audio' 的 .io 不再污染 format）。
  it('url 无路径扩展名时 format 缺省 wav（域名点段不参与）', async () => {
    queue.push(() => new Response(Buffer.from([1]), { status: 200 }))
    queue.push(okResponse('x'))
    mockFetchQueue()
    await new AliyunAudioAnalyzer(CONF).analyzeUrl('https://x.io/audio', 'p')
    expect(audioPartOf(1).input_audio.format).toBe('wav')
  })

  it('url 无扩展名 → format 缺省 wav（host 无点段时路径无扩展名的正常形态）', async () => {
    queue.push(() => new Response(Buffer.from([1]), { status: 200 }))
    queue.push(okResponse('x'))
    mockFetchQueue()
    await new AliyunAudioAnalyzer(CONF).analyzeUrl('http://localhost/audio', 'p')
    expect(audioPartOf(1).input_audio.format).toBe('wav')
  })

  it('拉取失败（fetch reject）→ 可读错误（提示 url 可能过期）', async () => {
    queue.push(() => { throw new TypeError('fetch failed') })
    mockFetchQueue()
    await expect(new AliyunAudioAnalyzer(CONF).analyzeUrl('https://x.io/a.mp3', 'p'))
      .rejects.toThrowError(/拉取音频失败（原 url 可能已过期/)
  })

  it('拉取 HTTP 非 2xx → 可读错误', async () => {
    queue.push(() => new Response('gone', { status: 403 }))
    mockFetchQueue()
    await expect(new AliyunAudioAnalyzer(CONF).analyzeUrl('https://x.io/a.mp3', 'p'))
      .rejects.toThrowError(/拉取音频失败：HTTP 403/)
  })
})

describe('AliyunAudioAnalyzer — analyzeBase64', () => {
  it('data URI 原样进 input_audio，format 取 MIME 子类型', async () => {
    queue.push(okResponse('x'))
    mockFetchQueue()
    await new AliyunAudioAnalyzer(CONF).analyzeBase64('data:audio/mp4;base64,QUJD', 'p')
    const part = audioPartOf()
    expect(part.input_audio.data).toBe('data:audio/mp4;base64,QUJD')
    expect(part.input_audio.format).toBe('mp4')
  })

  it('format 缺省 wav 的各种形态', async () => {
    const uris = ['data:;base64,QUJD', 'data:audio;base64,QUJD', 'not-a-data-uri']
    for (const uri of uris) {
      calls = []
      queue = [okResponse('x')]
      mockFetchQueue()
      await new AliyunAudioAnalyzer(CONF).analyzeBase64(uri, 'p')
      expect(audioPartOf().input_audio.format).toBe('wav')
    }
  })
})

describe('AliyunAudioAnalyzer — post 错误路径', () => {
  it('HTTP 400 → 附内联载荷上限提醒（含 MB 估算）', async () => {
    queue.push(() => new Response('too large', { status: 400 }))
    mockFetchQueue()
    const big = Buffer.alloc(1024) // base64 后约 1.4KB → 0.0MB
    const p = join(dir, 'big.mp3')
    writeFileSync(p, big)
    await expect(new AliyunAudioAnalyzer(CONF).analyzeFile(p, 'p'))
      .rejects.toThrowError(/HTTP 400: too large（提示：本次以 base64 内联提交约 0\.0MB/)
  })

  it('HTTP 413 → 附上限提醒；其他状态码不附', async () => {
    queue.push(() => new Response('entity', { status: 413 }))
    mockFetchQueue()
    await expect(new AliyunAudioAnalyzer(CONF).analyzeBase64('data:audio/wav;base64,QUJD', 'p'))
      .rejects.toThrowError(/HTTP 413: entity（提示：/)
    calls = []
    queue = [() => new Response('server err', { status: 500 })]
    mockFetchQueue()
    await expect(new AliyunAudioAnalyzer(CONF).analyzeBase64('data:audio/wav;base64,QUJD', 'p'))
      .rejects.toThrowError(/^HTTP 500: server err$/)
  })

  it('空 content → 可读错误（提示 ASR 模型仅支持 input_audio）', async () => {
    queue.push(() => new Response(JSON.stringify({ choices: [{ message: { content: '' } }] }), { status: 200 }))
    mockFetchQueue()
    await expect(new AliyunAudioAnalyzer(CONF).analyzeBase64('data:audio/wav;base64,QUJD', 'p'))
      .rejects.toThrowError(/模型返回空 content.*ASR/)
  })

  it('apiKey 为空 → 不带 Authorization 头', async () => {
    queue.push(okResponse('x'))
    mockFetchQueue()
    await new AliyunAudioAnalyzer({ ...CONF, apiKey: '' }).analyzeBase64('data:audio/wav;base64,QUJD', 'p')
    const headers = (vi.mocked(fetch).mock.calls[0]![1] as RequestInit).headers as Record<string, string>
    expect(headers.Authorization).toBeUndefined()
  })
})
