import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { QQBotInboundMessage } from '@tencent-connect/qqbot-nodejs'
import type { LogMethods } from '@fateironist/dsh-base'
import { claimFolder, folderNameOf, localizeMessage, sweepExpired, type LocalizeDeps, HANDLE_FILE } from '../../src/engine/localize.ts'

const silentLog = (): LogMethods => ({ error() {}, warn() {}, info() {}, debug() {} })

const DAY = 24 * 60 * 60 * 1000
const NOW = Date.parse('2026-11-20T12:00:00')

let dirs: string[] = []
function root(): string {
  const d = mkdtempSync(join(tmpdir(), 'qq-bot-localize-'))
  dirs.push(d)
  return d
}
afterEach(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true })
  dirs = []
})

const noBody = (async () => ({ ok: true, status: 200, headers: new Headers(), body: null })) as unknown as typeof fetch

function deps(over: Partial<LocalizeDeps> = {}): LocalizeDeps {
  const r = root()
  return {
    root: r,
    readConfig: () => ({ enabled: true, maxFileMb: 100, retentionDays: 7 }),
    log: silentLog(),
    now: () => NOW,
    fetchFn: noBody,
    ...over,
  }
}

function message(attachments: unknown[], msgElements?: unknown[]): QQBotInboundMessage {
  return {
    rawEventType: 'C2C_MESSAGE_CREATE',
    kind: 'c2c',
    senderId: 'u1',
    content: 'hi',
    messageId: 'm1',
    timestamp: '0',
    attachments,
    msgElements,
    raw: {},
  } as unknown as QQBotInboundMessage
}

const handleOf = (folder: string): { status: string, timestamp?: number, originalUrl?: string } =>
  JSON.parse(readFileSync(join(folder, HANDLE_FILE), 'utf8'))

describe('localize', () => {
  it('folderNameOf：url encode 为单一层级文件夹名', () => {
    const url = 'https://a.b/c/d.png?x=1'
    expect(folderNameOf(url)).toBe(encodeURIComponent(url))
    expect(folderNameOf(url)).not.toContain('/')
  })

  it('首次 claim：建今天目录 + 句柄 downloading + 返回文件夹路径', () => {
    const d = deps()
    const folder = claimFolder('https://a.b/x.png', NOW, d)
    expect(folder).toBe(join(d.root, '2026-11-20', folderNameOf('https://a.b/x.png')))
    expect(handleOf(folder).status).toBe('downloading')
  })

  it('同日判重复用：不重复下载，句柄时间刷新', async () => {
    const fetchFn = vi.fn(noBody)
    const d = deps({ fetchFn: fetchFn as unknown as typeof fetch })
    const first = claimFolder('https://a.b/x.png', NOW, d)
    await vi.waitFor(() => expect(handleOf(first).status).toBe('failed'))
    const second = claimFolder('https://a.b/x.png', NOW + 1000, d)
    expect(second).toBe(first)
    expect(handleOf(second).timestamp).toBe(NOW + 1000)
    expect(fetchFn).toHaveBeenCalledTimes(2) // 首次 HEAD + GET，复用不再下载
  })

  it('跨日期判重：命中旧日期文件夹则搬到今天并 touch 句柄（保热）', () => {
    const d = deps()
    const name = folderNameOf('https://a.b/x.png')
    const oldFolder = join(d.root, '2026-11-13', name)
    mkdirSync(oldFolder, { recursive: true })
    writeFileSync(join(oldFolder, HANDLE_FILE), JSON.stringify({ status: 'done', originalUrl: 'https://a.b/x.png', timestamp: NOW - 7 * DAY }), 'utf8')

    const folder = claimFolder('https://a.b/x.png', NOW, d)
    expect(folder).toBe(join(d.root, '2026-11-20', name))
    expect(existsSync(oldFolder)).toBe(false)
    expect(handleOf(folder).timestamp).toBe(NOW)
    expect(handleOf(folder).status).toBe('done')
  })

  it('localizeMessage：即时改写 url 为 本地路径（原 url），顶层与引用消息都覆盖', async () => {
    const d = deps()
    const top = { content_type: 'image/png', url: 'https://a.b/pic.png' }
    const quoted = { content_type: 'image/png', url: 'https://a.b/quoted.png' }
    const msg = message([top], [{ attachments: [quoted] }])
    await localizeMessage(msg, d)
    expect(top.url).toContain('（https://a.b/pic.png）')
    expect(top.url.startsWith(join(d.root, '2026-11-20'))).toBe(true)
    expect(quoted.url).toContain('（https://a.b/quoted.png）')
  })

  it('同一 url 多处出现：每处都改写，只 claim/下载一次', async () => {
    const fetchFn = vi.fn(noBody)
    const d = deps({ fetchFn: fetchFn as unknown as typeof fetch })
    const top = { content_type: 'image/png', url: 'https://a.b/same.png' }
    const quoted = { content_type: 'image/png', url: 'https://a.b/same.png' }
    const msg = message([top], [{ attachments: [quoted] }])
    await localizeMessage(msg, d)
    expect(top.url).toContain('（https://a.b/same.png）')
    expect(quoted.url).toBe(top.url)
    await vi.waitFor(() => expect(handleOf(claimFolder('https://a.b/same.png', NOW, d)).status).toBe('failed'))
    expect(fetchFn).toHaveBeenCalledTimes(2) // 仅首处 HEAD + GET
  })

  it('content_type 缺失不抛，按普通 url 本地化', async () => {
    const d = deps()
    const att: { url: string } = { url: 'https://a.b/no-type.bin' }
    await localizeMessage(message([att]), d)
    expect(att.url).toContain('（https://a.b/no-type.bin）')
  })

  it('语音优先 voice_wav_url，asr_refer_text 原样保留', async () => {
    const d = deps()
    const voice = {
      content_type: 'voice',
      url: 'https://a.b/v.amr',
      voice_wav_url: 'https://a.b/v.wav',
      asr_refer_text: '你好',
    }
    const msg = message([voice])
    await localizeMessage(msg, d)
    expect(voice.voice_wav_url).toContain('（https://a.b/v.wav）')
    expect(voice.url).toBe('https://a.b/v.amr')
    expect(voice.asr_refer_text).toBe('你好')
  })

  it('localize 开关关闭时消息原样不动', async () => {
    const d = deps({ readConfig: () => ({ enabled: false, maxFileMb: 100, retentionDays: 7 }) })
    const att = { content_type: 'image/png', url: 'https://a.b/pic.png' }
    await localizeMessage(message([att]), d)
    expect(att.url).toBe('https://a.b/pic.png')
  })

  it('HEAD 超单文件上限：句柄 size-overflow，不 GET', async () => {
    const fetchFn = vi.fn(async () => ({
      ok: true,
      status: 200,
      headers: new Headers({ 'content-length': String(200 * 1024 * 1024) }),
      body: null,
    })) as unknown as typeof fetch
    const d = deps({ fetchFn, readConfig: () => ({ enabled: true, maxFileMb: 100, retentionDays: 7 }) })
    const folder = claimFolder('https://a.b/huge.bin', NOW, d)
    await vi.waitFor(() => expect(handleOf(folder).status).toBe('size-overflow'))
    expect(handleOf(folder).originalUrl).toBe('https://a.b/huge.bin')
  })

  it('sweepExpired：根下散文件不抛、不影响日期目录清理', () => {
    const d = deps()
    writeFileSync(join(d.root, 'stray.txt'), 'x', 'utf8')
    expect(() => sweepExpired(d)).not.toThrow()
  })

  it('sweepExpired：保留期内留、期外删', () => {
    const d = deps()
    const fresh = join(d.root, '2026-11-19', folderNameOf('https://a.b/fresh'))
    const stale = join(d.root, '2026-11-10', folderNameOf('https://a.b/stale'))
    for (const [folder, ts] of [[fresh, NOW - DAY], [stale, NOW - 10 * DAY]] as const) {
      mkdirSync(folder, { recursive: true })
      writeFileSync(join(folder, HANDLE_FILE), JSON.stringify({ status: 'done', originalUrl: '', timestamp: ts }), 'utf8')
    }
    sweepExpired(d)
    expect(existsSync(fresh)).toBe(true)
    expect(existsSync(stale)).toBe(false)
    expect(readdirSync(join(d.root, '2026-11-10'))).toEqual([])
  })
})
