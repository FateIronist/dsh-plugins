// PDT e2e 替身边界：@tencent-connect/qqbot-nodejs 的 SDK 门面替换。
// 保留真实 SDK 中间件（messageFilter / mentionGate / typingIndicator / runMiddlewareChain）
// 与本插件真实代码，只把 QQBot 门面换成 FakeQQBot。真实 QQ 平台不连。
//
// 真实包路径写死（本测试固定在 dsh-qq-bot 工作树内）；其余具名导出原样透传，
// 本地 QQBot 显式导出优先级高于 export *。
//
// ② 阶段新增（增量、默认关闭，不影响 ① 合法路径）：
//   - 构造器复刻真实 SDK 的凭证校验（appId/appSecret 为空即抛），用于「appId 空」边界；
//   - 全局开关 G.failStart（真值）/ G.failStartMessage，令 start() reject，用于「appSecret 错」边界；
//   - 全局开关 G.sendError = { kind, error }，令对应出站方法抛指定错误（ApiError / 普通 Error）；
//   - 媒体出站（sendImage/Voice/Video/File）复刻真实 uploadMedia 的「单一来源」校验。
import * as actual from '../../../../../../node_modules/@tencent-connect/qqbot-nodejs/dist/index.js'
export * from '../../../../../../node_modules/@tencent-connect/qqbot-nodejs/dist/index.js'

const { runMiddlewareChain } = actual

// 全局登记表：driver（同进程）读取 bot 实例、出站调用、typing 调用、②注入开关
const G = (globalThis.__PDT_QQBOT__ ??= { bots: [], sends: [], typing: [] })

function createMiddlewareContext({ bot, message, log }) {
  const receivedAt = Date.now()
  let stopped = false
  let stopReason
  const ac = new AbortController()
  return {
    bot,
    message,
    replyTarget: message.replyTarget,
    state: {},
    log,
    stop(reason) { stopped = true; stopReason = reason },
    get stopped() { return stopped },
    get stopReason() { return stopReason },
    get signal() { return ac.signal },
    abort(reason) { ac.abort(reason); stopped = true; stopReason = reason ?? 'aborted' },
    get aborted() { return ac.signal.aborted },
    receivedAt,
  }
}

// 复刻真实 SDK uploadMedia 的「恰好一个来源」校验（deferred 前置于记录）。
function assertSingleSource(source) {
  const count = [source?.url, source?.localPath].filter((v) => v !== undefined).length
  if (count === 0) throw new Error('uploadMedia: one of url/fileData/buffer/localPath is required')
  if (count > 1) throw new Error('uploadMedia: provide exactly one source')
}

export class QQBot {
  middlewares = []
  handlers = { message: new Set() }
  started = false
  stopped = false
  #opts
  #logger
  #sendSeq = 0

  constructor(opts) {
    // 复刻真实 SDK：凭证缺失即抛（见 node_modules/.../QQBot.js:100 起）。
    if (!opts?.appId) throw new Error('QQBot: appId is required')
    if (!opts?.appSecret) throw new Error('QQBot: appSecret is required')
    this.#opts = opts ?? {}
    this.#logger = opts?.logger ?? { info() {}, error() {}, warn() {}, debug() {} }
    G.bots.push(this)
  }

  get appId() { return this.#opts?.appId ?? '' }

  use(...mw) { for (const m of mw) this.middlewares.push(m); return this }
  getMiddlewares() { return this.middlewares }
  on(event, handler) { (this.handlers[event] ??= new Set()).add(handler); return this }
  off(event, handler) { this.handlers[event]?.delete(handler); return this }

  start() {
    // ②「appSecret 错」边界：failStart 置真时复刻 token 拉取失败。
    if (G.failStart) {
      this.started = false
      return Promise.reject(new Error(G.failStartMessage ?? 'QQBot: failed to fetch access token (invalid appSecret) [pdt-injected]'))
    }
    this.started = true
    return Promise.resolve()
  }
  stop() { this.stopped = true }

  sendTyping(target, sec) {
    G.typing.push({ appId: this.appId, target, sec })
    return Promise.resolve({})
  }

  async emit(event, ...args) {
    for (const handler of this.handlers[event] ?? []) {
      try { await Promise.resolve(handler(...args)) }
      catch (err) { this.#logger.error?.(`[pdt-fake] handler ${event} threw: ${err instanceof Error ? err.message : String(err)}`) }
    }
  }

  /** 复刻 QQBot.handleInboundMessage：派生 replyTarget → 建 ctx → 跑中间件链 + emit。 */
  async dispatch(raw) {
    const replyTarget = deriveReplyTarget(raw)
    if (!replyTarget) return { dispatched: false }
    const augmented = { ...raw, replyTarget }
    const ctx = createMiddlewareContext({ bot: this, message: augmented, log: this.#logger })
    const downstream = async () => { await this.emit('message', ctx, ctx.message) }
    try {
      await runMiddlewareChain([...this.middlewares, downstream], ctx)
    } catch (err) {
      this.#logger.error?.(`[pdt-fake] middleware chain threw: ${err instanceof Error ? err.message : String(err)}`)
      return { dispatched: false, error: String(err) }
    }
    return { dispatched: true, stopped: ctx.stopped, stopReason: ctx.stopReason }
  }

  #maybeThrow(kind) {
    const e = G.sendError
    if (e && e.kind === kind) throw e.error
  }

  #record(kind, target, extra) {
    const id = `pdt-sent-${++this.#sendSeq}`
    G.sends.push({ appId: this.appId, kind, target, id, ...extra })
    return id
  }

  sendText(target, content) {
    this.#maybeThrow('text')
    return Promise.resolve({ id: this.#record('text', target, { content }), timestamp: Date.now() })
  }
  sendMarkdown(target, content, opts) {
    this.#maybeThrow('markdown')
    return Promise.resolve({ id: this.#record('markdown', target, { content, opts }), timestamp: Date.now() })
  }
  sendTextWithKeyboard(target, content, keyboard) {
    this.#maybeThrow('keyboard')
    return Promise.resolve({ id: this.#record('keyboard', target, { content, keyboard }), timestamp: Date.now() })
  }
  sendImage(target, source, opts) {
    this.#maybeThrow('image')
    assertSingleSource(source)
    const id = this.#record('image', target, { source, opts })
    return Promise.resolve({ upload: {}, message: { id, timestamp: Date.now() } })
  }
  sendVoice(target, source) {
    this.#maybeThrow('voice')
    assertSingleSource(source)
    const id = this.#record('voice', target, { source })
    return Promise.resolve({ upload: {}, message: { id, timestamp: Date.now() } })
  }
  sendVideo(target, source, opts) {
    this.#maybeThrow('video')
    assertSingleSource(source)
    const id = this.#record('video', target, { source, opts })
    return Promise.resolve({ upload: {}, message: { id, timestamp: Date.now() } })
  }
  sendFile(target, source, opts) {
    this.#maybeThrow('file')
    assertSingleSource(source)
    const id = this.#record('file', target, { source, opts })
    return Promise.resolve({ upload: {}, message: { id, timestamp: Date.now() } })
  }
  openStream({ target }) {
    this.#maybeThrow('stream')
    const self = this
    let content = ''
    const streamId = `pdt-stream-${++self.#sendSeq}`
    return {
      update(chunk) { content = chunk ?? ''; return Promise.resolve() },
      complete() {
        self.#record('stream', target, { content, streamId })
        return Promise.resolve({ id: `pdt-stream-msg-${self.#sendSeq}`, timestamp: Date.now() })
      },
    }
  }
}

function deriveReplyTarget(raw) {
  if (raw?.kind === 'c2c') return { scope: 'c2c', targetId: raw.senderId, msgId: raw.messageId }
  if (raw?.kind === 'group' && raw.groupOpenid) return { scope: 'group', targetId: raw.groupOpenid, msgId: raw.messageId }
  return null
}
