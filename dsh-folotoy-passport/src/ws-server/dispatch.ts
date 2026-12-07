/**
 * 入站帧分拣（ws-server-prime 实现同步）：
 * - `mode:'pull'` → pull 流表/待决请求；
 * - `mode:'push'` → push 流表 + 逐块 ACK；
 * - 旧单帧协议（无 type）：reqId 响应 / 硬件主动推送兼容。
 * 完整 push 的 wake + publish 在 index.ts 的 onPush 回调里做。
 */
import type { LogMethods } from '@fateironist/dsh-base'
import { isRecord, parseFrame } from './protocol.ts'
import type { PushDelivery, StreamManager } from './stream.ts'

export interface InboundContext {
  mac: string
  deviceName: string
  sendFrame: (frame: unknown) => void
}

export interface Dispatcher {
  handleInbound(msg: unknown, ctx: InboundContext): void
}

export interface DispatchDeps {
  streams: StreamManager
  log: LogMethods
  onLegacyPush: (delivery: PushDelivery) => void
}

export function createDispatcher(deps: DispatchDeps): Dispatcher {
  const { streams, log, onLegacyPush } = deps

  function handleInbound(msg: unknown, ctx: InboundContext): void {
    const frame = parseFrame(msg)
    if (frame !== undefined) {
      if (frame.mode === 'pull') streams.onPullResponse(ctx.mac, frame, ctx.sendFrame)
      else streams.onPushFrame(ctx.mac, frame, ctx.sendFrame)
      return
    }

    // 旧单帧兼容：{ reqId, name, payload }，reqId 非空 = 响应，reqId 空/缺省 = 主动推送
    if (!isRecord(msg)) {
      log.warn({ event: 'dispatch.invalid', mac: ctx.mac })
      return
    }
    const reqId = typeof msg['reqId'] === 'string' ? msg['reqId'] : ''
    const name = typeof msg['name'] === 'string' ? msg['name'] : ''
    const payload = isRecord(msg['payload']) ? msg['payload'] : {}
    if (reqId !== '') {
      streams.onLegacyResponse(ctx.mac, reqId, msg['payload'])
      return
    }
    if (name !== '') {
      onLegacyPush({ mac: ctx.mac, name, value: payload, payloadMeta: payload })
      return
    }
    log.warn({ event: 'dispatch.frame.unknown', mac: ctx.mac })
  }

  return { handleInbound }
}
