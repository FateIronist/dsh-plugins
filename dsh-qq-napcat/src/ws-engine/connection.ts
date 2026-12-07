/**
 * WS 连接（ws-engine.md §机制）：OneBot 11 WS 握手（Bearer，每次重连实时读
 * volatile token）；断线指数退避 1→30s 封顶重连；ping/pong 保活判定半死连接；
 * 插件卸载清定时器关连接。每次挂载只维护一个连接。
 */
import type { LogMethods } from '@fateironist/dsh-base'
import { readLive } from '@fateironist/dsh-base'
import WebSocket from 'ws'
import type { WsEngineConfig } from '../conf.ts'

export interface ConnectionDeps {
  /** 每次连接现读 volatile token（改 token 免重启）。 */
  readConfig(): WsEngineConfig
  readonly log: LogMethods
  /** 收到消息事件原文（JSON 解析后）。 */
  onMessage(raw: Record<string, unknown>): void
  /** 连接状态变化：open / close / pong 超时 / 卸载都会通知，调用方自行去重。 */
  onStateChange?(online: boolean): void
  /** 测试注入：替换真实 WebSocket。 */
  createSocket?(url: string, options: { headers: Record<string, string> }): WebSocketLike
}

/** 抽象 WS 面（ws 包的窄子集），测试可替身。 */
export interface WebSocketLike {
  on(event: 'open' | 'message' | 'close' | 'error' | 'pong', listener: (...args: any[]) => void): void
  ping(): void
  terminate(): void
  readonly readyState?: number
}

const BACKOFF_MIN_MS = 1_000
const BACKOFF_MAX_MS = 30_000
/** pong 超时判定半死连接。 */
const PONG_TIMEOUT_MS = 10_000
/** ping 周期。 */
const PING_INTERVAL_MS = 5_000

export interface Connection {
  dispose(): void
}

export function startConnection(deps: ConnectionDeps): Connection {
  const log = deps.log
  let socket: WebSocketLike | undefined
  let attempt = 0
  let reconnectTimer: ReturnType<typeof setTimeout> | undefined
  let pingTimer: ReturnType<typeof setInterval> | undefined
  let pongTimer: ReturnType<typeof setTimeout> | undefined
  let disposed = false

  const tokenOf = (): string => readLive(deps.readConfig().wsToken)

  const clearTimers = (): void => {
    if (reconnectTimer !== undefined) clearTimeout(reconnectTimer)
    if (pingTimer !== undefined) clearInterval(pingTimer)
    if (pongTimer !== undefined) clearTimeout(pongTimer)
    reconnectTimer = pingTimer = pongTimer = undefined
  }

  const fail = (event: string, error: unknown): void => {
    log.warn({ event, source: { method: 'startConnection' } }, error)
    deps.onStateChange?.(false)
    socket?.terminate()
    socket = undefined
    clearTimers()
    scheduleReconnect()
  }

  const scheduleReconnect = (): void => {
    if (disposed) return
    const delay = Math.min(BACKOFF_MIN_MS * 2 ** attempt, BACKOFF_MAX_MS)
    attempt += 1
    log.info({ event: 'ws.reconnect.scheduled', source: { method: 'scheduleReconnect' }, delayMs: delay, attempt })
    reconnectTimer = setTimeout(connect, delay)
  }

  const connect = (): void => {
    if (disposed) return
    const { wsUrl } = deps.readConfig()
    const token = tokenOf()
    try {
      socket = deps.createSocket
        ? deps.createSocket(wsUrl, { headers: token !== '' ? { Authorization: `Bearer ${token}` } : {} })
        : new WebSocket(wsUrl, { headers: token !== '' ? { Authorization: `Bearer ${token}` } : {} }) as WebSocketLike
    } catch (error) {
      fail('ws.connect.failed', error)
      return
    }
    socket.on('open', () => {
      attempt = 0
      deps.onStateChange?.(true)
      log.info({ event: 'ws.connected', source: { method: 'connect' }, wsUrl })
      pingTimer = setInterval(() => {
        socket?.ping()
        pongTimer = setTimeout(() => fail('ws.pong.timeout', new Error('pong timeout')), PONG_TIMEOUT_MS)
      }, PING_INTERVAL_MS)
    })
    socket.on('pong', () => {
      if (pongTimer !== undefined) clearTimeout(pongTimer)
      pongTimer = undefined
    })
    socket.on('message', (data: unknown) => {
      try {
        const text = Buffer.isBuffer(data) ? data.toString('utf8') : String(data)
        deps.onMessage(JSON.parse(text) as Record<string, unknown>)
      } catch (error) {
        log.warn({ event: 'ws.message.parse.failed', source: { method: 'onMessage' } }, error)
      }
    })
    socket.on('close', (code: number, reason: unknown) => {
      if (disposed) return
      // error 与 close 会成对到达：fail() 已 terminate + 置 socket=undefined 并调度
      // 过重连，这里再调度一次会清掉中间档 timer 导致退避跳档（e2e 缺陷 D6）。
      if (socket === undefined) return
      log.info({ event: 'ws.closed', source: { method: 'onClose' }, code, reason: Buffer.isBuffer(reason) ? reason.toString('utf8') : String(reason), readyState: socket.readyState })
      deps.onStateChange?.(false)
      socket = undefined
      clearTimers()
      scheduleReconnect()
    })
    socket.on('error', (error: unknown) => {
      // close 先行处理过的断线不再重复调度（同 D6 双事件去重）。
      if (socket === undefined) return
      fail('ws.error', error)
    })
  }

  connect()

  return {
    dispose() {
      disposed = true
      deps.onStateChange?.(false)
      clearTimers()
      socket?.terminate()
      socket = undefined
    },
  }
}
