/** event-center 传输的公共件：入站绑定、回复、错误回复。 */
import type { Context } from '@deepseek-ai/cordis'
import type { EventEnvelope } from '@fateironist/dsh-event-center'
import type { LogMethods } from '@fateironist/dsh-base'
import {
  Role,
  TouchpointError,
  toMessageError,
  type Message,
} from '@fate-ironist/touchpoint'
import { decodeMessage, encodeMessage, isRecord } from '../wire.ts'

/** 传输绑定的角色侧入站能力。 */
export interface Inbound {
  on_request(msg: Message): Promise<Message>
  on_notification(msg: Message): void
}

/** 订阅请求主题：解码 → 角色 on_request → reply；失败回错误消息。 */
export function bindRequest(
  ctx: Context,
  topic: string,
  inbound: () => Inbound | undefined,
  log: LogMethods,
): () => void {
  return ctx.eventCenter.subscribe(topic, true, (event) => {
    void handleRequest(ctx, event, inbound, log)
  })
}

async function handleRequest(
  ctx: Context,
  event: EventEnvelope,
  inbound: () => Inbound | undefined,
  log: LogMethods,
): Promise<void> {
  let message: Message | undefined
  try {
    message = decodeMessage(event.payload)
    log.debug({ event: 'touchpoint.request.received', source: { method: 'handleRequest' }, topic: event.name, message: encodeMessage(message) })
    const target = inbound()
    if (target === undefined) throw new Error('touchpoint transport is not bound to a role')
    const reply = await target.on_request(message)
    log.debug({
      event: 'touchpoint.request.replied',
      source: { method: 'handleRequest' },
      capacityName: message.capacity_name,
      error: reply.error?.code,
    })
    replySafely(ctx, event, JSON.parse(JSON.stringify(reply)) as unknown, log)
  } catch (error) {
    if (error instanceof TouchpointError && error.code === 'dropped') {
      log.debug({
        event: 'touchpoint.request.dropped',
        source: { method: 'handleRequest' },
        topic: event.name,
        capacityName: message?.capacity_name,
      })
      return
    }
    log.warn({ event: 'touchpoint.request.dispatch.failed', source: { method: 'handleRequest' } }, error)
    const payload = message === undefined
      ? { error: toMessageError(error) }
      : JSON.parse(JSON.stringify(errorReply(message, error))) as unknown
    replySafely(ctx, event, payload, log)
  }
}

/** 回复失败只记日志：请求方会按超时处理，不能在这里再抛。 */
function replySafely(ctx: Context, event: EventEnvelope, payload: unknown, log: LogMethods): void {
  try {
    ctx.eventCenter.reply(event, payload)
  } catch (error) {
    log.error({ event: 'touchpoint.reply.failed', source: { method: 'replySafely' } }, error)
  }
}

/** 订阅通知主题：解码 → 角色 on_notification；失败只记日志（通知无回程）。 */
export function bindNotification(
  ctx: Context,
  topic: string,
  inbound: () => Inbound | undefined,
  log: LogMethods,
): () => void {
  return ctx.eventCenter.subscribe(topic, true, (event) => {
    try {
      if (!isRecord(event.payload)) return
      const message = decodeMessage(event.payload)
      log.debug({ event: 'touchpoint.notification.received', source: { method: 'bindNotification' }, topic: event.name, message: encodeMessage(message) })
      inbound()?.on_notification(message)
    } catch (error) {
      log.warn({ event: 'touchpoint.notification.dispatch.failed', source: { method: 'bindNotification' } }, error)
    }
  })
}

/** 应答方构造错误回复：两端互换，source=被请求的角色。 */
export function errorReply(request: Message, error: unknown): Message {
  return {
    mode: 'req',
    target: Role.fromInfo(request.source.toInfo()),
    source: Role.fromInfo(request.target.toInfo()),
    capacity_name: request.capacity_name,
    error: toMessageError(error),
  }
}
