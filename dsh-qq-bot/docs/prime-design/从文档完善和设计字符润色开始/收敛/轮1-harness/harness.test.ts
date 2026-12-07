/**
 * 轮1 e2e 链路收敛 harness（in-process，不连外网 QQ）。
 *
 * 手法：
 * - 部分替换 @tencent-connect/qqbot-nodejs：保留真实 messageFilter/mentionGate/typingIndicator/
 *   runMiddlewareChain，只把 QQBot 门面换成 FakeQQBot（记录 use/on/start/stop，提供 sendTyping/appId，
 *   并用真实 runMiddlewareChain 复刻 handleInboundMessage 的分发）。
 * - 假 cordis ctx：conf/datahome/effect/logger/eventCenter 全部本地替身，conf 可变即现读。
 * - 媒体下载走本地 http server（真实 fetch + 真实 pipeline 落盘）。
 *
 * 只查不改被测代码；被测源码全部从 ../../../../../src 引入。
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// ---------------------------------------------------------------------------
// 可变共享状态（vi.mock 工厂与测试共用）
// ---------------------------------------------------------------------------
const H = vi.hoisted(() => {
  const state: {
    bots: any[]
  } = { bots: [] }
  return state
})

// ---------------------------------------------------------------------------
// SDK 部分替换：只换 QQBot，其余（middleware / ApiError / runMiddlewareChain）保留真货
// ---------------------------------------------------------------------------
vi.mock('@tencent-connect/qqbot-nodejs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@tencent-connect/qqbot-nodejs')>()
  const { runMiddlewareChain } = actual

  function createMiddlewareContext(params: { bot: any, message: any, log: any }) {
    const receivedAt = Date.now()
    let stopped = false
    let stopReason: string | undefined
    const ac = new AbortController()
    const ctx: any = {
      bot: params.bot,
      message: params.message,
      replyTarget: params.message.replyTarget,
      state: {},
      log: params.log,
      stop(reason?: string) { stopped = true; stopReason = reason },
      get stopped() { return stopped },
      get stopReason() { return stopReason },
      get signal() { return ac.signal },
      abort(reason?: string) { ac.abort(reason); stopped = true; stopReason = reason ?? 'aborted' },
      get aborted() { return ac.signal.aborted },
      receivedAt,
    }
    return ctx
  }

  class FakeQQBot {
    middlewares: any[] = []
    handlers: Record<string, Set<(...a: any[]) => any>> = { message: new Set() }
    typing: { target: any, sec?: number }[] = []
    started = false
    stopped = false
    private readonly opts: any
    private readonly logger: any

    constructor(opts: any) {
      this.opts = opts
      this.logger = opts?.logger ?? { info() {}, error() {}, warn() {}, debug() {} }
      H.bots.push(this)
    }

    get appId(): string { return this.opts?.appId ?? '' }

    use(...mw: any[]) { for (const m of mw) this.middlewares.push(m); return this }
    getMiddlewares() { return this.middlewares }
    on(event: string, handler: (...a: any[]) => any) { (this.handlers[event] ??= new Set()).add(handler); return this }
    off(event: string, handler: (...a: any[]) => any) { this.handlers[event]?.delete(handler); return this }
    start() { this.started = true; void this.emit('connection', 'connected'); return Promise.resolve() }
    stop() { this.stopped = true }
    sendTyping(target: any, sec?: number) { this.typing.push({ target, sec }); return Promise.resolve({}) }

    async emit(event: string, ...args: any[]) {
      for (const handler of this.handlers[event] ?? []) {
        try { await Promise.resolve(handler(...args)) }
        catch (err) { this.logger.error?.(`[fake] handler for ${event} threw: ${err instanceof Error ? err.message : String(err)}`) }
      }
    }

    /** 复刻 QQBot.handleInboundMessage：派生 replyTarget → 建 ctx → 跑中间件链 + emit。 */
    async dispatch(raw: any): Promise<void> {
      const replyTarget = this.deriveReplyTarget(raw)
      if (!replyTarget) return
      const augmented = { ...raw, replyTarget }
      const ctx = createMiddlewareContext({ bot: this, message: augmented, log: this.logger })
      const downstream = async () => { await this.emit('message', ctx, ctx.message) }
      const chain = [...this.middlewares, downstream]
      try {
        await runMiddlewareChain(chain, ctx)
      } catch (err) {
        this.logger.error?.(`[fake] middleware chain threw: ${err instanceof Error ? err.message : String(err)}`)
      }
    }

    private deriveReplyTarget(raw: any) {
      if (raw.kind === 'c2c') return { scope: 'c2c', targetId: raw.senderId, msgId: raw.messageId }
      if (raw.kind === 'group' && raw.groupOpenid) return { scope: 'group', targetId: raw.groupOpenid, msgId: raw.messageId }
      return null
    }
  }

  return { ...actual, QQBot: FakeQQBot }
})

// 被测源码
import { apply } from '../../../../../src/index.ts'
import { dispatchSend } from '../../../../../src/engine/send.ts'
import { ApiError } from '@tencent-connect/qqbot-nodejs'
import type { LogMethods } from '@fateironist/dsh-base'

// ---------------------------------------------------------------------------
// 本地媒体 http server
// ---------------------------------------------------------------------------
let server: Server
let baseUrl = ''
let mediaBody = Buffer.from('PNG-FAKE-BYTES')
let failDownloads = false
let headLengthOverride: number | null = null

beforeAll(async () => {
  server = createServer((req, res) => {
    if (failDownloads) { res.statusCode = 500; res.end('boom'); return }
    if (req.method === 'HEAD') {
      res.setHeader('content-length', String(headLengthOverride ?? mediaBody.length))
      res.end()
      return
    }
    res.setHeader('content-length', String(mediaBody.length))
    res.statusCode = 200
    res.end(mediaBody)
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()))
})

beforeEach(() => {
  mediaBody = Buffer.from('PNG-FAKE-BYTES')
  failDownloads = false
  headLengthOverride = null
})

// ---------------------------------------------------------------------------
// 假 cordis ctx
// ---------------------------------------------------------------------------
interface HarnessState {
  conf: any
  published: any[]
  logs: { level: string, fields: any }[]
  disposers: (() => unknown)[]
  registered: string[]
  datahome: string
}

const CLIENT_ID = 'c1'
const CLIENT_NOTIFY = `touchpoint.client.${CLIENT_ID}.notify`

function makeConfig(over: any = {}): any {
  return {
    appId: 'test-app',
    appSecret: 'test-secret',
    touchpoint: { clientId: CLIENT_ID, requestTimeoutMs: 500, ...(over.touchpoint ?? {}) },
    localize: { enabled: true, maxFileMb: 100, retentionDays: 7, ...(over.localize ?? {}) },
    whitelist: { private: [], group: [], ...(over.whitelist ?? {}) },
    gate: { requireMentionInGroup: false, ignoreOtherMentions: false, ...(over.gate ?? {}) },
  }
}

function makeCtx(initialConfig: any): { ctx: any, state: HarnessState } {
  const state: HarnessState = {
    conf: initialConfig,
    published: [],
    logs: [],
    disposers: [],
    registered: [],
    datahome: mkdtempSync(join(tmpdir(), 'qq-e2e-')),
  }
  const record = (level: string) => (fields: any) => { state.logs.push({ level, fields }) }
  const logger = { info: record('info'), error: record('error'), warn: record('warn'), debug: record('debug') }
  const ctx = {
    logger,
    conf: {
      register: (name: string, _schema: any, config: any) => { state.registered.push(name); state.conf = config; return () => {} },
      whenReady: () => Promise.resolve(),
      get: (_name: string) => state.conf,
    },
    datahome: { register: () => {}, getPath: () => state.datahome },
    effect: (cb: () => unknown) => { const d = cb(); if (typeof d === 'function') state.disposers.push(d as any) },
    touchpointRegistry: { registerServer: () => () => {} },
    eventCenter: {
      publish: (name: string, payload: any, meta: any) => {
        const event = { id: 'evt', name, payload, source: meta.source, meta: { ...meta, timestamp: Date.now() } }
        state.published.push(event)
        return event
      },
      subscribe: () => () => {},
    },
  }
  return { ctx, state }
}

const tmpDirs: string[] = []
afterEach(() => {
  for (const d of tmpDirs.splice(0)) rmSync(d, { recursive: true, force: true })
})

interface Harness {
  ctx: any
  state: HarnessState
  bot: any
  datahome: string
  config: any
}

/** 起一轮：建 ctx → apply → 等 FakeQQBot 落地。 */
async function setup(over: any = {}): Promise<Harness> {
  H.bots.length = 0
  const config = makeConfig(over)
  const { ctx, state } = makeCtx(config)
  tmpDirs.push(state.datahome)
  apply(ctx, config)
  await vi.waitFor(() => expect(H.bots.length).toBe(1))
  await vi.waitFor(() => expect(endpointOnline(state)).toBe(true))
  return { ctx, state, bot: H.bots[0], datahome: state.datahome, config }
}

// ---------------------------------------------------------------------------
// 断言辅助
// ---------------------------------------------------------------------------
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

function dateDirOf(now = Date.now()): string {
  const d = new Date(now)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

const today = () => dateDirOf()
const localizeRoot = (datahome: string) => join(datahome, 'qq-bot', 'localize')
const folderOf = (datahome: string, url: string, date = today()) => join(localizeRoot(datahome), date, encodeURIComponent(url))
const handlePath = (folder: string) => join(folder, 'handle.json')

async function pollHandle(folder: string, predicate: (h: any) => boolean, timeout = 4000): Promise<any> {
  const start = Date.now()
  let last: any
  while (Date.now() - start < timeout) {
    try {
      last = JSON.parse(readFileSync(handlePath(folder), 'utf8'))
      if (predicate(last)) return last
    } catch { /* 尚未落盘 */ }
    await sleep(20)
  }
  throw new Error(`等待句柄超时：${folder}；最后状态=${JSON.stringify(last)}`)
}

function endpointOnline(state: HarnessState): boolean {
  return state.published.some((e) => e.name === CLIENT_NOTIFY
    && e.payload?.capacity_name === 'capacity.perceive.online'
    && e.payload?.source?.identity === 'Endpoint')
}

function messageEvents(state: HarnessState): any[] {
  return state.published
    .filter((e) => e.name === CLIENT_NOTIFY)
    .map((e) => e.payload)
    .filter((m) => m?.capacity_name === 'capacity.notify.agent' && m?.source?.identity === 'Endpoint')
    .map((m) => m.output)
}

async function waitMessageEvent(state: HarnessState, count = 1, timeout = 3000): Promise<any[]> {
  const start = Date.now()
  while (Date.now() - start < timeout) {
    const hits = messageEvents(state)
    if (hits.length >= count) return hits
    await sleep(20)
  }
  return messageEvents(state)
}

function c2cImage(url: string, over: any = {}): any {
  return {
    rawEventType: 'C2C_MESSAGE_CREATE',
    kind: 'c2c',
    senderId: 'user-1',
    content: '看图',
    messageId: 'm-c2c-1',
    timestamp: String(Date.now()),
    senderIsBot: false,
    attachments: [{ content_type: 'image/png', url, filename: 'pic.png' }],
    raw: {},
    ...over,
  }
}

function groupImage(url: string, over: any = {}): any {
  return {
    rawEventType: 'GROUP_MESSAGE_CREATE',
    kind: 'group',
    senderId: 'user-2',
    groupOpenid: 'grp-1',
    content: '群里看图',
    messageId: 'm-group-1',
    timestamp: String(Date.now()),
    senderIsBot: false,
    attachments: [{ content_type: 'image/png', url, filename: 'g.png' }],
    raw: {},
    ...over,
  }
}

// ===========================================================================
// 步骤一：最小输入集主链路
// ===========================================================================
describe('步骤一 主链路', () => {
  it('私聊 c2c 图片：白名单/自消息/门控/typing → 本地化(done) → wake → 发布 payload', async () => {
    const h = await setup()
    const url = `${baseUrl}/c2c.png`
    await h.bot.dispatch(c2cImage(url))

    // typingIndicator 对 c2c 自动发 typing（replyTarget 指向发送者）
    expect(h.bot.typing.length).toBeGreaterThanOrEqual(1)
    expect(h.bot.typing[0].target).toMatchObject({ scope: 'c2c', targetId: 'user-1', msgId: 'm-c2c-1' })

    // 本地化：建今天日期目录 + 句柄 done + url 改写为「本地路径（原 url）」
    const folder = folderOf(h.datahome, url)
    const handle = await pollHandle(folder, (x) => x.status === 'done')
    expect(handle.originalUrl).toBe(url)
    expect(existsSync(join(folder, 'file'))).toBe(true)

    // 投递：入站消息作为 notify.qq-bot.chat.message 交给 client
    const events = await waitMessageEvent(h.state)
    expect(events).toHaveLength(1)
    const payload = events[0]
    expect(payload.messageId).toBe('m-c2c-1')
    expect(payload.replyTarget).toMatchObject({ scope: 'c2c', targetId: 'user-1' })
    expect(payload.attachments[0].url).toBe(`${folder}（${url}）`)
  })

  it('群聊 group：同样链路（typing 仅 c2c，群聊跳过）', async () => {
    const h = await setup()
    const url = `${baseUrl}/group.png`
    await h.bot.dispatch(groupImage(url))

    expect(h.bot.typing).toHaveLength(0) // typingIndicator 仅 c2c
    const folder = folderOf(h.datahome, url)
    await pollHandle(folder, (x) => x.status === 'done')

    const events = await waitMessageEvent(h.state)
    expect(events).toHaveLength(1)
    expect(events[0].replyTarget).toMatchObject({ scope: 'group', targetId: 'grp-1' })
    expect(events[0].attachments[0].url).toContain(`（${url}）`)
  })

  it('语音附件：voice_wav_url 本地化、asr_refer_text 原样、原 url 不动', async () => {
    const h = await setup()
    const wav = `${baseUrl}/voice.wav`
    const msg: any = {
      rawEventType: 'C2C_MESSAGE_CREATE',
      kind: 'c2c',
      senderId: 'user-1',
      content: '',
      messageId: 'm-voice-1',
      timestamp: String(Date.now()),
      senderIsBot: false,
      attachments: [{ content_type: 'voice', url: 'https://example.invalid/v.amr', voice_wav_url: wav, asr_refer_text: '你好' }],
      raw: {},
    }
    await h.bot.dispatch(msg)

    const folder = folderOf(h.datahome, wav)
    await pollHandle(folder, (x) => x.status === 'done')

    const events = await waitMessageEvent(h.state)
    const att = events[0].attachments[0]
    expect(att.voice_wav_url).toBe(`${folder}（${wav}）`)
    expect(att.url).toBe('https://example.invalid/v.amr')
    expect(att.asr_refer_text).toBe('你好')
  })

  it('下载失败：句柄 failed，消息仍投递不阻塞', async () => {
    const h = await setup()
    failDownloads = true
    const url = `${baseUrl}/missing.png`
    await h.bot.dispatch(c2cImage(url))

    const folder = folderOf(h.datahome, url)
    const handle = await pollHandle(folder, (x) => x.status === 'failed')
    expect(handle.originalUrl).toBe(url)

    const events = await waitMessageEvent(h.state)
    expect(events).toHaveLength(1)
    expect(events[0].attachments[0].url).toBe(`${folder}（${url}）`)
  })

  it('自消息屏蔽：senderIsBot=true 不进链、不投递', async () => {
    const h = await setup()
    await h.bot.dispatch(c2cImage(`${baseUrl}/self.png`, { senderIsBot: true }))
    await sleep(150)
    expect(messageEvents(h.state)).toHaveLength(0)
    expect(existsSync(localizeRoot(h.datahome))).toBe(false)
  })
})

// ===========================================================================
// 步骤二：配置项影响矩阵
// ===========================================================================
describe('步骤二 配置项影响', () => {
  it('whitelist.private 空数组全允许（主链路已覆盖，这里再显式验证非空命中/未命中）', async () => {
    const h = await setup({ whitelist: { private: ['user-1'] } })
    await h.bot.dispatch(c2cImage(`${baseUrl}/wl-ok.png`))
    expect(await waitMessageEvent(h.state)).toHaveLength(1)

    const h2 = await setup({ whitelist: { private: ['someone-else'] } })
    await h2.bot.dispatch(c2cImage(`${baseUrl}/wl-miss.png`))
    await sleep(150)
    expect(messageEvents(h2.state)).toHaveLength(0)
    // 未命中截断并记 debug
    const rejected = h2.state.logs.filter((l) => l.level === 'debug' && l.fields?.event === 'qqbot.whitelist.rejected')
    expect(rejected.length).toBe(1)
    expect(rejected[0].fields).toMatchObject({ kind: 'c2c', senderId: 'user-1' })
  })

  it('whitelist.group 命中放行、未命中截断', async () => {
    const hit = await setup({ whitelist: { group: ['grp-1'] } })
    await hit.bot.dispatch(groupImage(`${baseUrl}/gl-ok.png`))
    expect(await waitMessageEvent(hit.state)).toHaveLength(1)

    const miss = await setup({ whitelist: { group: ['grp-other'] } })
    await miss.bot.dispatch(groupImage(`${baseUrl}/gl-miss.png`))
    await sleep(150)
    expect(messageEvents(miss.state)).toHaveLength(0)
    const rejected = miss.state.logs.filter((l) => l.level === 'debug' && l.fields?.event === 'qqbot.whitelist.rejected')
    expect(rejected.length).toBe(1)
  })

  it('gate.requireMentionInGroup=false（默认）群消息全进', async () => {
    const h = await setup() // 默认 false
    await h.bot.dispatch(groupImage(`${baseUrl}/gate-def.png`))
    expect(await waitMessageEvent(h.state)).toHaveLength(1)
  })

  it('gate.requireMentionInGroup=true：无 @ 被门控截断，带 @bot 放行', async () => {
    const h = await setup({ gate: { requireMentionInGroup: true } })
    await h.bot.dispatch(groupImage(`${baseUrl}/gate-noat.png`))
    await sleep(150)
    expect(messageEvents(h.state)).toHaveLength(0)

    const atContent = ` <@!test-app> 在吗`
    await h.bot.dispatch(groupImage(`${baseUrl}/gate-at.png`, { content: atContent, rawEventType: 'GROUP_AT_MESSAGE_CREATE' }))
    expect(await waitMessageEvent(h.state)).toHaveLength(1)
  })

  it('gate.ignoreOtherMentions=true（配 requireMention=true）：@别人没 @bot 被跳过', async () => {
    const h = await setup({ gate: { requireMentionInGroup: true, ignoreOtherMentions: true } })
    await h.bot.dispatch(groupImage(`${baseUrl}/gate-other.png`, {
      content: '@小明 看这个',
      mentions: [{ is_you: false, id: 'other' }],
    }))
    await sleep(150)
    expect(messageEvents(h.state)).toHaveLength(0)
  })

  it('localize.enabled=false：不建目录不改写，消息照常投递', async () => {
    const h = await setup({ localize: { enabled: false } })
    const url = `${baseUrl}/off.png`
    await h.bot.dispatch(c2cImage(url))
    const events = await waitMessageEvent(h.state)
    expect(events).toHaveLength(1)
    expect(events[0].attachments[0].url).toBe(url)
    expect(existsSync(localizeRoot(h.datahome))).toBe(false)
  })

  it('localize.maxFileMb 小值 → HEAD 超限 size-overflow，不下载、消息仍投递', async () => {
    const h = await setup({ localize: { maxFileMb: 0.0001 } }) // ≈104B
    headLengthOverride = 10 * 1024 * 1024
    const url = `${baseUrl}/huge.bin`
    await h.bot.dispatch(c2cImage(url))

    const folder = folderOf(h.datahome, url)
    const handle = await pollHandle(folder, (x) => x.status === 'size-overflow')
    expect(handle.fileSize).toBe(10 * 1024 * 1024)
    expect(existsSync(join(folder, 'file'))).toBe(false)

    expect(await waitMessageEvent(h.state)).toHaveLength(1)
  })

  it('localize.retentionDays 过期清理：旧日期的句柄在下载完成后被清掉，新目录留存', async () => {
    const h = await setup({ localize: { retentionDays: 7 } })
    // 预埋一个 30 天前的过期文件夹
    const staleUrl = 'https://old.example/stale.bin'
    const staleFolder = join(localizeRoot(h.datahome), '2020-01-01', encodeURIComponent(staleUrl))
    mkdirSync(staleFolder, { recursive: true })
    writeFileSync(handlePath(staleFolder), JSON.stringify({ status: 'done', originalUrl: staleUrl, timestamp: Date.now() - 30 * 86400000 }), 'utf8')

    const url = `${baseUrl}/sweep.png`
    await h.bot.dispatch(c2cImage(url))
    // 下载完成触发 sweepExpired
    await pollHandle(folderOf(h.datahome, url), (x) => x.status === 'done')
    await vi.waitFor(() => expect(existsSync(staleFolder)).toBe(false))
  })
})

// ===========================================================================
// 步骤二：工具 dispatchSend（八类 + stream 约束 + 错误映射）
// ===========================================================================
describe('步骤二 dispatchSend 工具', () => {
  function fakeSender() {
    const stream = { update: vi.fn(async () => {}), complete: vi.fn(async () => ({ id: 'stream-msg', timestamp: 0 })) }
    const bot: any = {
      sendText: vi.fn(async () => ({ id: 't1', timestamp: 0 })),
      sendMarkdown: vi.fn(async () => ({ id: 'md1', timestamp: 0 })),
      sendTextWithKeyboard: vi.fn(async () => ({ id: 'kb1', timestamp: 0 })),
      sendImage: vi.fn(async () => ({ upload: {}, message: { id: 'img1', timestamp: 0 } })),
      sendVoice: vi.fn(async () => ({ upload: {}, message: { id: 'vo1', timestamp: 0 } })),
      sendVideo: vi.fn(async () => ({ upload: {}, message: { id: 'vi1', timestamp: 0 } })),
      sendFile: vi.fn(async () => ({ upload: {}, message: { id: 'fi1', timestamp: 0 } })),
      openStream: vi.fn(() => stream),
    }
    return { bot, stream }
  }
  const tgt = { scope: 'c2c' as const, id: 'u1', msgId: 'in1' }

  it('text → sendText', async () => {
    const { bot } = fakeSender()
    const r = await dispatchSend(bot, { target: tgt, type: 'text', content: 'hi' })
    expect(r).toEqual({ ok: true, messageId: 't1' })
    expect(bot.sendText).toHaveBeenCalledWith({ scope: 'c2c', targetId: 'u1', msgId: 'in1' }, 'hi')
  })

  it('markdown → sendMarkdown（带 keyboard）', async () => {
    const { bot } = fakeSender()
    const keyboard = { content: { rows: [] } }
    const r = await dispatchSend(bot, { target: tgt, type: 'markdown', content: '# hi', keyboard })
    expect(r).toEqual({ ok: true, messageId: 'md1' })
    expect(bot.sendMarkdown).toHaveBeenCalledWith({ scope: 'c2c', targetId: 'u1', msgId: 'in1' }, '# hi', { keyboard })
  })

  it('keyboard → sendTextWithKeyboard', async () => {
    const { bot } = fakeSender()
    const keyboard = { content: { rows: [] } }
    const r = await dispatchSend(bot, { target: tgt, type: 'keyboard', content: 'x', keyboard })
    expect(r).toEqual({ ok: true, messageId: 'kb1' })
    expect(bot.sendTextWithKeyboard).toHaveBeenCalledWith({ scope: 'c2c', targetId: 'u1', msgId: 'in1' }, 'x', keyboard)
  })

  it('image/voice/video/file 四类媒体 → 对应 send*，messageId 取 message.id', async () => {
    const { bot } = fakeSender()
    expect(await dispatchSend(bot, { target: tgt, type: 'image', media: { localPath: '/l/a.png' } })).toEqual({ ok: true, messageId: 'img1' })
    expect(await dispatchSend(bot, { target: tgt, type: 'voice', media: { url: 'https://a.b/v' } })).toEqual({ ok: true, messageId: 'vo1' })
    expect(await dispatchSend(bot, { target: tgt, type: 'video', media: { url: 'https://a.b/vid' } })).toEqual({ ok: true, messageId: 'vi1' })
    expect(await dispatchSend(bot, { target: tgt, type: 'file', media: { localPath: '/l/f.pdf', fileName: 'f.pdf' }, content: '附件' })).toEqual({ ok: true, messageId: 'fi1' })
    expect(bot.sendFile).toHaveBeenCalledWith(
      { scope: 'c2c', targetId: 'u1', msgId: 'in1' },
      { localPath: '/l/f.pdf' },
      { fileName: 'f.pdf', content: '附件' },
    )
  })

  it('stream：仅 c2c + msgId，单次 open → update → complete', async () => {
    const { bot, stream } = fakeSender()
    const r = await dispatchSend(bot, { target: tgt, type: 'stream', content: '全文' })
    expect(r).toEqual({ ok: true, messageId: 'stream-msg' })
    expect(bot.openStream).toHaveBeenCalledWith({ target: { scope: 'c2c', targetId: 'u1', msgId: 'in1' } })
    expect(stream.update).toHaveBeenCalledWith('全文')
    expect(stream.complete).toHaveBeenCalledTimes(1)
  })

  it('stream：group 或缺 msgId → 结构化失败且不开流', async () => {
    const { bot } = fakeSender()
    const group = await dispatchSend(bot, { target: { scope: 'group', id: 'g1', msgId: 'in1' }, type: 'stream', content: 'x' })
    expect(group.ok).toBe(false)
    const noMsg = await dispatchSend(bot, { target: { scope: 'c2c', id: 'u1' }, type: 'stream', content: 'x' })
    expect(noMsg.ok).toBe(false)
    expect(bot.openStream).not.toHaveBeenCalled()
  })

  it('ApiError → 映射 httpStatus/bizCode 透传给 Agent', async () => {
    const { bot } = fakeSender()
    bot.sendFile.mockRejectedValueOnce(new ApiError('no permission', 403, '/v2/msg', 40001))
    const r = await dispatchSend(bot, { target: tgt, type: 'file', media: { localPath: '/l/f.pdf' } })
    expect(r).toEqual({ ok: false, error: 'no permission', httpStatus: 403, bizCode: 40001 })
  })

  it('sendFile 权限错误（非 ApiError）也结构化透传，不抛', async () => {
    const { bot } = fakeSender()
    bot.sendFile.mockRejectedValueOnce(new Error('upload denied: no permission'))
    const r = await dispatchSend(bot, { target: tgt, type: 'file', media: { url: 'https://a.b/f' } })
    expect(r).toEqual({ ok: false, error: 'upload denied: no permission' })
  })

  it('未知 type → 结构化失败', async () => {
    const { bot } = fakeSender()
    const r = await dispatchSend(bot, { target: tgt, type: 'bogus' as any })
    expect(r.ok).toBe(false)
  })
})
