/**
 * Client 侧的 event-center MessageTransport。
 * 出站：touchpoint.server.<serverId>.request / .notify
 * 入站：touchpoint.client.<clientId>.request / .notify（均独占）
 */
import type { Context } from '@deepseek-ai/cordis'
import { moduleLog, type LogMethods } from '@fateironist/dsh-base'
import {
  TouchpointError,
  type Message,
  type MessageTransport,
  type Role,
} from '@fate-ironist/touchpoint'
import { clientTopics, serverTopics } from '../topics.ts'
import { decodeMessage, encodeMessage } from '../wire.ts'
import { bindNotification, bindRequest, type Inbound } from './common.ts'

export interface EventCenterClientTransportOptions {
  /** 复用该 session 的 id；Client 只订阅自己的主题。 */
  clientId: string
  requestTimeoutMs?: number
}

export class EventCenterClientTransport implements MessageTransport {
  private readonly ctx: Context
  private readonly clientId: string
  private readonly timeoutMs: number
  private readonly log: LogMethods
  private inbound?: Inbound
  private disposers: Array<() => void> = []

  constructor(ctx: Context, options: EventCenterClientTransportOptions) {
    if (options.clientId === '') throw new TouchpointError('invalid_input', 'touchpoint clientId is required')
    this.ctx = ctx
    this.clientId = options.clientId
    this.timeoutMs = options.requestTimeoutMs ?? 30_000
    this.log = moduleLog(ctx.logger, 'src/transport/client-transport.ts')
  }

  bind(inbound: Inbound): void {
    this.inbound = inbound
  }

  start(): void {
    if (this.disposers.length > 0) return
    const topics = clientTopics(this.clientId)
    this.disposers.push(bindRequest(this.ctx, topics.request, () => this.inbound, this.log))
    this.disposers.push(bindNotification(this.ctx, topics.notify, () => this.inbound, this.log))
    this.log.debug({ event: 'touchpoint.client.transport.started', source: { method: 'start' }, clientId: this.clientId })
  }

  close(): void {
    if (this.disposers.length === 0) return
    for (const dispose of this.disposers) dispose()
    this.disposers = []
    this.log.debug({ event: 'touchpoint.client.transport.closed', source: { method: 'close' }, clientId: this.clientId })
  }

  async send_request(msg: Message): Promise<Message> {
    const serverId = serverIdOf(msg.target)
    if (serverId === undefined) {
      logInputError(this.log, 'send_request', msg)
      throw new TouchpointError('invalid_input', 'touchpoint request target requires a Server id')
    }
    const payload = encodeMessage(msg)
    try {
      this.log.debug({
        event: 'touchpoint.request.sent',
        source: { method: 'send_request' },
        serverId,
        message: payload,
      })
      const event = await this.ctx.eventCenter.interact(
        serverTopics(serverId).request,
        payload,
        { source: 'touchpoint-client' },
        this.timeoutMs,
        () => {},
      )
      return decodeMessage(event.payload)
    } catch (error) {
      this.log.warn({
        event: 'touchpoint.client.request.failed',
        source: { method: 'send_request' },
        clientId: this.clientId,
        serverId,
        capacityName: msg.capacity_name,
      }, error)
      throw error
    }
  }

  send_notification(msg: Message): void {
    const serverId = serverIdOf(msg.target)
    if (serverId === undefined) {
      logInputError(this.log, 'send_notification', msg)
      throw new TouchpointError('invalid_input', 'touchpoint notification target requires a Server id')
    }
    const payload = encodeMessage(msg)
    try {
      this.log.debug({
        event: 'touchpoint.notification.sent',
        source: { method: 'send_notification' },
        serverId,
        message: payload,
      })
      this.ctx.eventCenter.publish(serverTopics(serverId).notify, payload, { source: 'touchpoint-client' })
    } catch (error) {
      this.log.error({
        event: 'touchpoint.client.notify.failed',
        source: { method: 'send_notification' },
        clientId: this.clientId,
        serverId,
        capacityName: msg.capacity_name,
      }, error)
      throw error
    }
  }

  async on_request(msg: Message): Promise<Message> {
    const inbound = this.inbound
    if (inbound === undefined) throw new TouchpointError('unsupported', 'touchpoint client transport is not bound')
    return await inbound.on_request(msg)
  }

  on_notification(msg: Message): void {
    this.inbound?.on_notification(msg)
  }
}

/** Server 目标取 meta.id；Endpoint 目标取 proxy（Server）的 id。 */
function serverIdOf(target: Role): string | undefined {
  if (target.identity === 'Server') return target.meta.id
  if (target.identity === 'Endpoint') return target.proxy?.meta.id
  return undefined
}

function logInputError(log: LogMethods, method: string, msg: Message): void {
  log.warn({
    event: 'touchpoint.transport.invalid_target',
    source: { method },
    capacityName: msg.capacity_name,
    target: msg.target.identity,
  })
}
