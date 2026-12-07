/**
 * dsh-qq-napcat 根侧插件入口：
 * ws-engine 收消息管线（连接 → 接收标准化 → 媒体本地化）+
 * api-engine 出站引擎；触点 server 层见 touchpoint/server.ts。
 *
 * apply 做四件事：注册 qqNapcat conf 行、登记 seed、创建 touchpoint server、
 * conf ready 后装配 ws-engine / api-engine。conf 行 boot 期间可能尚未 resolve，
 * 装配走 ctx.conf.whenReady()（companion-bot 先例）。
 */
import type { Context } from '@deepseek-ai/cordis'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import { moduleLog, readLive, type LogMethods } from '@fateironist/dsh-base'
import { qqNapcatSchema, type QqNapcatConfig, type WsEngineConfig } from './conf.ts'
import { startConnection } from './ws-engine/connection.ts'
import { adjudicate } from './ws-engine/receive.ts'
import { localizeSegments } from './ws-engine/localize.ts'
import { createEngine } from './api-engine/engine.ts'
import { transport, TRANSPORT_MS } from './api-engine/transport.ts'
import { createQqNapcatTouchpointServer, type QqNapcatTouchpointServer } from './touchpoint/server.ts'

export const name = 'qq-napcat'
export const inject = ['conf', 'log', 'datahome', 'eventCenter'] as const

export { qqNapcatSchema }
export type {
  QqNapcatConfig, QqNapcatTouchpointConfig, WsEngineConfig, LocalizeConfig, WhitelistConfig,
  ApiEngineConfig, QueueConfig, RiskConfig, TimeoutConfig,
} from './conf.ts'

/** file 段 get_file 换 url：本机制唯一允许的 NapCat HTTP 调用（10s 超时）。 */
async function resolveFileUrl(httpUrl: string, token: string, fileId: string): Promise<string | undefined> {
  const signal = AbortSignal.timeout(10_000)
  const res = await fetch(`${httpUrl}/get_file`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...token !== '' ? { Authorization: `Bearer ${token}` } : {},
    },
    body: JSON.stringify({ file_id: fileId }),
    signal,
  })
  if (!res.ok) return undefined
  const body = await res.json() as { retcode?: number, data?: { url?: string } }
  return body.retcode === 0 ? body.data?.url : undefined
}

export function apply(ctx: Context, config: QqNapcatConfig = {} as QqNapcatConfig): void {
  const log = moduleLog(ctx.logger, 'src/index.ts')
  ctx.conf.register('qqNapcat', qqNapcatSchema, config)
  // src/ 与 lib/ 同为包根下一层，../seed 两种形态都指到包根 seed 树
  ctx.datahome.register(fileURLToPath(new URL('../seed', import.meta.url)))

  let disposed = false
  ctx.effect(() => () => { disposed = true })

  // preset 子插件挂载时 apply 的 config 可能为 undefined；配置以 conf 行 resolve 后为准。
  void ctx.conf.whenReady().then(() => {
    if (disposed) return
    let eff: QqNapcatConfig
    try {
      eff = ctx.conf.get<QqNapcatConfig>('qqNapcat')
    } catch (error) {
      log.error({ event: 'conf.row.unavailable', source: { method: 'apply' }, row: 'qqNapcat', message: 'conf 行未 resolve，ws-engine 未装配' }, error)
      return
    }

    const clientId = eff.touchpoint?.clientId ?? ''
    if (clientId === '') {
      log.error({
        event: 'qqnapcat.touchpoint.disabled',
        source: { method: 'apply' },
        message: 'qqNapcat.touchpoint.clientId 未配置，qq-napcat 收件未启动',
      })
      return
    }

    const touchpoint = createQqNapcatTouchpointServer(ctx, log, {
      clientId,
      requestTimeoutMs: eff.touchpoint.requestTimeoutMs,
    })
    ctx.effect(() => () => { void touchpoint.dispose() }, 'qq-napcat.touchpoint-server')

    startEngines(ctx, eff, log, touchpoint)
    log.info({ event: 'plugin.mounted', source: { method: 'apply' }, row: 'qqNapcat' })
  }, (error: unknown) => {
    log.error({ event: 'conf.ready.failed', source: { method: 'apply' } }, error)
  })
}

function startEngines(
  ctx: Context,
  eff: QqNapcatConfig,
  log: LogMethods,
  touchpoint: QqNapcatTouchpointServer,
): void {
  const readWs = (): WsEngineConfig => readLive(ctx.conf.get<QqNapcatConfig>('qqNapcat').wsEngine)
  const localizeRoot = join(ctx.datahome.getPath(), 'dsh-qq-napcat', 'ws-engine', 'localize')

  // api 引擎（出站）：入口 call() + 单消费循环，配置每次现读 volatile。
  // 输入中事件跳过队列、不占主预算（event_type 1，协议见设计节）。
  const engine = createEngine({
    readConfig: () => readLive(ctx.conf.get<QqNapcatConfig>('qqNapcat').apiEngine),
    log,
    sendTyping: (userId) => {
      const config = readLive(ctx.conf.get<QqNapcatConfig>('qqNapcat').apiEngine)
      void transport({
        httpUrl: config.httpUrl,
        token: readLive(config.token),
        action: 'set_input_status',
        params: { event_type: 1, user_id: userId },
        remainingMs: TRANSPORT_MS,
      }).catch(() => {})
    },
  })

  const connection = startConnection({
    readConfig: readWs,
    log,
    onStateChange: (online) => {
      if (online) touchpoint.connect(engine)
      else touchpoint.disconnect()
    },
    async onMessage(raw) {
      const decision = adjudicate(raw, readLive(readWs().whitelist))
      if (!decision.accept) {
        if (decision.reason === 'whitelist') {
          log.info({ event: 'ws.whitelist.rejected', source: { method: 'onMessage' }, userId: raw['user_id'], groupId: raw['group_id'] })
        } else if (decision.reason === 'self-message') {
          log.debug({ event: 'ws.self-message.ignored', source: { method: 'onMessage' } })
        } else {
          log.debug({ event: 'ws.non-message.dropped', source: { method: 'onMessage' }, postType: raw['post_type'] })
        }
        return
      }
      if (raw['self_id'] === undefined) {
        log.warn({ event: 'ws.self_id.missing', source: { method: 'onMessage' }, message: '事件缺 self_id，无法判定自消息，已放行' })
      }
      const event = decision.event ?? (raw as Record<string, unknown>)
      try {
        await localizeSegments(event, {
          root: localizeRoot,
          readConfig: () => readLive(readWs().localize),
          log,
          resolveFileUrl: (fileId) => resolveFileUrl(readWs().httpUrl, readLive(readWs().httpToken), fileId),
        })
      } catch (error) {
        // 本地化失败不阻塞消息流：句柄状态已落盘，Agent 可读句柄决策。
        log.error({ event: 'localize.failed', source: { method: 'onMessage' } }, error)
      }
      touchpoint.notifyMessage(event)
    },
  })

  ctx.effect(() => () => {
    connection.dispose()
    engine.dispose()
  }, 'qq-napcat.engines')
}
