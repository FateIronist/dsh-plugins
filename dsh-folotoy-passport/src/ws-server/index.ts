import type { Context } from '@deepseek-ai/cordis'
import { moduleLog, readLive, type LogMethods } from '@fateironist/dsh-base'
import type { EventCenter } from '@fateironist/dsh-event-center'
// pulls in the `Context.eventCenter` declaration augmentation
import type {} from '@fateironist/dsh-event-center'
import { FolotoyPassportSchema, type FolotoyPassportConfig } from '../conf.ts'
import { startServer, stopServer } from './server.ts'
import type { DeviceRegistry } from './registry.ts'
import { createRegistry } from './registry.ts'
import type { LocalizeStore } from './localize.ts'
import { createLocalizeStore } from './localize.ts'
import type { PushDelivery, StreamManager } from './stream.ts'
import { createStreamManager } from './stream.ts'
import { createDispatcher, type Dispatcher } from './dispatch.ts'
import { createFolotoyTouchpointServer, type FolotoyTouchpointServer } from '../touchpoint/server.ts'
import { isRecord } from './protocol.ts'

// dsh-event-center 未自带 cordis 增强，本插件消费处就近声明
declare module '@deepseek-ai/cordis' {
  interface Context {
    eventCenter: EventCenter
  }
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    folotoyWsServer?: FolotoyWsServer
  }
}

export interface FolotoyWsServer {
  registry: DeviceRegistry
  streams: StreamManager
  localize: LocalizeStore
  dispatch: Dispatcher
}

export const name = 'folotoy-passport'
// 本插件只用 conf/log/datahome/eventCenter；touchpoint server 经 ctx.eventCenter 接入。
export const inject = ['conf', 'log', 'datahome', 'eventCenter'] as const

export { FolotoyPassportSchema }
export type { FolotoyPassportConfig } from '../conf.ts'

export function apply(ctx: Context, config: FolotoyPassportConfig): void {
  const log = moduleLog(ctx.logger, 'folotoy-passport/src/ws-server/index.ts')
  ctx.conf.register('folotoyPassport', FolotoyPassportSchema, config)

  let disposed = false
  ctx.effect(() => () => { disposed = true })

  void ctx.conf.whenReady().then(() => {
    if (disposed) return
    let eff: FolotoyPassportConfig
    try {
      eff = ctx.conf.get<FolotoyPassportConfig>('folotoyPassport')
    } catch (error) {
      log.error({ event: 'conf.row.unavailable', source: { method: 'apply' }, row: 'folotoyPassport' }, error)
      return
    }
    startWsServer(ctx, eff, log)
  }, (error: unknown) => {
    log.error({ event: 'conf.ready.failed', source: { method: 'apply' } }, error)
  })
}

function startWsServer(ctx: Context, config: FolotoyPassportConfig, log: LogMethods): void {
  const clientId = config.touchpoint?.clientId ?? ''
  if (clientId === '') {
    log.error({
      event: 'folotoy.touchpoint.disabled',
      source: { method: 'startWsServer' },
      message: 'folotoyPassport.touchpoint.clientId 未配置，收件未启动',
    })
    return
  }

  const registry = createRegistry(log)
  const localize = createLocalizeStore(
    ctx.datahome.getPath(),
    () => readLive(config.localize.retentionDays),
    log,
  )
  let touchpoint: FolotoyTouchpointServer
  const streams = createStreamManager({
    localize,
    log,
    requestTimeoutMs: () => readLive(config.req.timeoutMs),
    onPush: (delivery) => deliverPush(touchpoint, delivery),
  })
  touchpoint = createFolotoyTouchpointServer(ctx, log, {
    clientId,
    requestTimeoutMs: config.touchpoint.requestTimeoutMs,
  }, { streams, registry })
  const dispatch = createDispatcher({
    streams,
    log,
    onLegacyPush: (delivery) => deliverPush(touchpoint, delivery),
  })
  const server = startServer({
    config,
    registry,
    streams,
    dispatch,
    log,
    onConnect: (entry) => { void touchpoint.connect(entry) },
    onDisconnect: (mac) => touchpoint.disconnect(mac),
  })

  // WS 监听是本触点的物理边界：HTTP server 真正 listening 后才让 touchpoint Server 上线。
  const onlineOnListening = (): void => {
    void touchpoint.online().catch((error: unknown) => {
      log.error({ event: 'touchpoint.server.online.failed', source: { method: 'startWsServer' } }, error)
    })
  }
  if (server.http.listening) onlineOnListening()
  else server.http.once('listening', onlineOnListening)

  const disposeService = ctx.provide('folotoyWsServer', { registry, streams, localize, dispatch })

  ctx.effect(() => () => {
    stopServer(server)
    streams.clear()
    void touchpoint.dispose()
    void disposeService()
  }, 'folotoy-passport.ws-server')

  log.info({ event: 'plugin.mounted', source: { method: 'apply' }, port: readLive(config.wsServer.port) })
}

function deliverPush(touchpoint: FolotoyTouchpointServer, delivery: PushDelivery): void {
  const action = delivery.name.startsWith('folotoy-passport.')
    ? delivery.name.slice('folotoy-passport.'.length)
    : delivery.name
  const meta: Record<string, unknown> = {}
  if (delivery.kind === 'file' && isRecord(delivery.value) && typeof delivery.value['url'] === 'string') {
    meta['url'] = delivery.value['url']
  }
  touchpoint.notifyMessage(delivery.mac, action, { hw: delivery.value, meta })
}
