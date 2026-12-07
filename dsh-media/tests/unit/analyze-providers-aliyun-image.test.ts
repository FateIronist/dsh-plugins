/**
 * analyze/providers/aliyun-image.ts 单测：三通道 image_url 组装、消息形状
 * （text part 在前）、prompt 缺省回退、MIME 映射、baseUrl 去尾斜杠、
 * apiKey 为空不带 Authorization、HTTP 错误与空 content 的可读错误。全局 fetch mock。
 */
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AliyunImageAnalyzer } from '../../src/analyze/providers/aliyun-image.ts'
import type { AnalyzeAliyunConfig } from '../../src/schema.ts'

const CONF: AnalyzeAliyunConfig = { enabled: true, model: 'qwen-vl-test', baseUrl: 'https://dashscope.test/compatible-mode/', apiKey: 'KEY-123' }

interface FetchCall { url: string, init: RequestInit | undefined, body: Record<string, unknown> }

let calls: FetchCall[]

function mockFetchOnce(handler: (call: FetchCall) => Response): void {
  vi.stubGlobal('fetch', vi.fn(async (url: unknown, init: unknown) => {
    const call = { url: String(url), init: init as RequestInit | undefined, body: JSON.parse(String((init as RequestInit).body)) as Record<string, unknown> }
    calls.push(call)
    return handler(call)
  }))
}

function okResponse(text: string): Response {
  return new Response(JSON.stringify({ choices: [{ message: { content: text } }] }), { status: 200 })
}

let dir: string

beforeEach(() => {
  calls = []
  dir = mkdtempSync(join(tmpdir(), 'dsh-media-aliyun-image-'))
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('AliyunImageAnalyzer — analyzeFile（本地整文件转 data URI）', () => {
  it('image_url 带正确 MIME（png），消息 = [text, image_url]，prompt 在 text part', async () => {
    const png = join(dir, 'pic.png')
    writeFileSync(png, Buffer.from([1, 2, 3]))
    mockFetchOnce(() => okResponse('一张图'))
    const text = await new AliyunImageAnalyzer(CONF).analyzeFile(png, '描述它')
    expect(text).toBe('一张图')
    expect(calls).toHaveLength(1)
    const call = calls[0]!
    // baseUrl 尾斜杠已去
    expect(call.url).toBe('https://dashscope.test/compatible-mode/chat/completions')
    expect(call.init?.headers).toMatchObject({ Authorization: 'Bearer KEY-123' })
    expect(call.body.model).toBe('qwen-vl-test')
    const content = (call.body.messages as Array<{ role: string, content: Array<Record<string, unknown>> }>)[0]!
    expect(content.role).toBe('user')
    expect(content.content[0]).toEqual({ type: 'text', text: '描述它' })
    const item = content.content[1] as { type: string, image_url: { url: string } }
    expect(item.type).toBe('image_url')
    expect(item.image_url.url).toBe(`data:image/png;base64,${Buffer.from([1, 2, 3]).toString('base64')}`)
  })

  it('MIME 按扩展名映射（jpg/jpeg/gif/webp/bmp）', async () => {
    const cases: Array<[string, string]> = [
      ['a.jpg', 'image/jpeg'], ['a.jpeg', 'image/jpeg'], ['a.gif', 'image/gif'],
      ['a.webp', 'image/webp'], ['a.bmp', 'image/bmp'],
    ]
    for (const [name, mime] of cases) {
      calls = []
      const p = join(dir, name)
      writeFileSync(p, Buffer.from([9]))
      mockFetchOnce(() => okResponse('ok'))
      await new AliyunImageAnalyzer(CONF).analyzeFile(p, '')
      const item = (calls[0]!.body.messages as Array<{ content: Array<{ image_url: { url: string } }> }>)[0]!.content[1]!
      expect(item.image_url.url.startsWith(`data:${mime};base64,`)).toBe(true)
    }
  })

  it('未知扩展名 → 默认 image/png', async () => {
    const p = join(dir, 'a.xyz')
    writeFileSync(p, Buffer.from([9]))
    mockFetchOnce(() => okResponse('ok'))
    await new AliyunImageAnalyzer(CONF).analyzeFile(p, '')
    const item = (calls[0]!.body.messages as Array<{ content: Array<{ image_url: { url: string } }> }>)[0]!.content[1]!
    expect(item.image_url.url.startsWith('data:image/png;base64,')).toBe(true)
  })

  it('prompt 为空 → 缺省通用描述', async () => {
    const p = join(dir, 'a.png')
    writeFileSync(p, Buffer.from([1]))
    mockFetchOnce(() => okResponse('ok'))
    await new AliyunImageAnalyzer(CONF).analyzeFile(p, '')
    const content = (calls[0]!.body.messages as Array<{ content: Array<{ text?: string }> }>)[0]!.content
    expect(content[0]!.text).toBe('请描述这张图片的内容。')
  })
})

describe('AliyunImageAnalyzer — analyzeUrl / analyzeBase64', () => {
  it('analyzeUrl：原 url 直进 image_url', async () => {
    mockFetchOnce(() => okResponse('ok'))
    await new AliyunImageAnalyzer(CONF).analyzeUrl('https://cdn.x.io/a.png?tok=1', 'p')
    const item = (calls[0]!.body.messages as Array<{ content: Array<{ image_url: { url: string } }> }>)[0]!.content[1]!
    expect(item.image_url.url).toBe('https://cdn.x.io/a.png?tok=1')
  })

  it('analyzeBase64：data URI 原样进 image_url', async () => {
    mockFetchOnce(() => okResponse('ok'))
    const uri = 'data:image/webp;base64,QUJD'
    await new AliyunImageAnalyzer(CONF).analyzeBase64(uri, 'p')
    const item = (calls[0]!.body.messages as Array<{ content: Array<{ image_url: { url: string } }> }>)[0]!.content[1]!
    expect(item.image_url.url).toBe(uri)
  })

  it('apiKey 为空 → 不带 Authorization 头', async () => {
    mockFetchOnce(() => okResponse('ok'))
    await new AliyunImageAnalyzer({ ...CONF, apiKey: '' }).analyzeUrl('https://x.io/a.png', 'p')
    const headers = calls[0]!.init!.headers as Record<string, string>
    expect(headers.Authorization).toBeUndefined()
    expect(headers['Content-Type']).toBe('application/json')
  })
})

describe('AliyunImageAnalyzer — 错误路径', () => {
  it('HTTP 非 2xx → 「HTTP <status>: <detail>」', async () => {
    mockFetchOnce(() => new Response('bad request detail', { status: 400 }))
    await expect(new AliyunImageAnalyzer(CONF).analyzeUrl('https://x.io/a.png', 'p'))
      .rejects.toThrowError(/^HTTP 400: bad request detail/)
  })

  it('模型返回空 content → 可读错误', async () => {
    mockFetchOnce(() => new Response(JSON.stringify({ choices: [{ message: { content: '  ' } }] }), { status: 200 }))
    await expect(new AliyunImageAnalyzer(CONF).analyzeUrl('https://x.io/a.png', 'p'))
      .rejects.toThrowError(/模型返回空 content/)
  })

  it('content 为 null / choices 缺省 → 可读错误', async () => {
    mockFetchOnce(() => new Response(JSON.stringify({ choices: [{ message: { content: null } }] }), { status: 200 }))
    await expect(new AliyunImageAnalyzer(CONF).analyzeUrl('https://x.io/a.png', 'p'))
      .rejects.toThrowError(/模型返回空 content/)
    calls = []
    mockFetchOnce(() => new Response(JSON.stringify({}), { status: 200 }))
    await expect(new AliyunImageAnalyzer(CONF).analyzeUrl('https://x.io/a.png', 'p'))
      .rejects.toThrowError(/模型返回空 content/)
  })

  it('detail 超长截断到 200 字符', async () => {
    mockFetchOnce(() => new Response('x'.repeat(500), { status: 500 }))
    await expect(new AliyunImageAnalyzer(CONF).analyzeUrl('https://x.io/a.png', 'p'))
      .rejects.toThrowError(new RegExp(`HTTP 500: ${'x'.repeat(200)}$`))
  })
})
