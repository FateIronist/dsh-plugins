/**
 * Server 侧的 event-center MessageTransport。
 * Server 启动时绑定唯一 clientId，不感知其他 Client。
 * 出站：touchpoint.client.<clientId>.request / .notify
 * 入站：touchpoint.server.<serverId>.request / .notify（均独占）
 */
import type { Context } from '@deepseek-ai/cordis'
import { moduleLog, type LogMethods } from '@fateironist/dsh-base'
import {
  TouchpointError,
  type Message,
  type MessageTransport,
} from '@fate-ironist/touchpoint'
import { clientTopics, serverTopics } from '../topics.ts'
import { decodeMessage, encodeMessage } from '../wire.ts'
import { bindNotification, bindRequest, type Inbound } from './common.ts'

export interface EventCenterServerTransportOptions {
  /** Server 自己的稳定 id；用于订阅自己的 server 主题。 */
  serverId: string
  /** Server 绑定的唯一 Client（= 对方 sessionId）。 */
  clientId: string
  requestTimeoutMs?: number
}

export class EventCenterServerTransport implements MessageTransport {
  private readonly ctx: Context
  private readonly serverId: string
  private readonly clientId: string
  private readonly timeoutMs: number
  private readonly log: LogMethods
  private inbound?: Inbound
  private disposers: Array<() => void> = []

  constructor(ctx: Context, options: EventCenterServerTransportOptions) {
    if (options.serverId === '') throw new TouchpointError('invalid_input', 'touchpoint serverId is required')
    if (options.clientId === '') throw new TouchpointError('invalid_input', 'touchpoint clientId is required')
    this.ctx = ctx
    this.serverId = options.serverId
    this.clientId = options.clientId
    this.timeoutMs = options.requestTimeoutMs ?? 30_000
    this.log = moduleLog(ctx.logger, 'src/transport/server-transport.ts')
  }

  bind(inbound: Inbound): void {
    this.inbound = inbound
  }

  start(): void {
    if (this.disposers.length > 0) return
    const topics = serverTopics(this.serverId)
    this.disposers.push(bindRequest(this.ctx, topics.request, () => this.inbound, this.log))
    this.disposers.push(bindNotification(this.ctx, topics.notify, () => this.inbound, this.log))
    this.log.debug({
      event: 'touchpoint.server.transport.started',
      source: { method: 'start' },
      serverId: this.serverId,
      clientId: this.clientId,
    })
  }

  close(): void {
    if (this.disposers.length === 0) return
    for (const dispose of this.disposers) dispose()
    this.disposers = []
    this.log.debug({
      event: 'touchpoint.server.transport.closed',
      source: { method: 'close' },
      serverId: this.serverId,
    })
  }

  async send_request(msg: Message): Promise<Message> {
    const payload = encodeMessage(msg)
    try {
      this.log.debug({
        event: 'touchpoint.request.sent',
        source: { method: 'send_request' },
        serverId: this.serverId,
        clientId: this.clientId,
        message: payload,
      })
      const event = await this.ctx.eventCenter.interact(
        clientTopics(this.clientId).request,
        payload,
        { source: `touchpoint-server.${this.serverId}` },
        this.timeoutMs,
        () => {},
      )
      return decodeMessage(event.payload)
    } catch (error) {
      this.log.warn({
        event: 'touchpoint.server.request.failed',
        source: { method: 'send_request' },
        serverId: this.serverId,
        clientId: this.clientId,
        capacityName: msg.capacity_name,
      }, error)
      throw error
    }
  }

  send_notification(msg: Message): void {
    const payload = encodeMessage(msg)
    try {
      this.log.debug({
        event: 'touchpoint.notification.sent',
        source: { method: 'send_notification' },
        serverId: this.serverId,
        clientId: this.clientId,
        message: payload,
      })
      this.ctx.eventCenter.publish(clientTopics(this.clientId).notify, payload, {
        source: `touchpoint-server.${this.serverId}`,
      })
    } catch (error) {
      this.log.error({
        event: 'touchpoint.server.notify.failed',
        source: { method: 'send_notification' },
        serverId: this.serverId,
        clientId: this.clientId,
        capacityName: msg.capacity_name,
      }, error)
      throw error
    }
  }

  async on_request(msg: Message): Promise<Message> {
    const inbound = this.inbound
    if (inbound === undefined) throw new TouchpointError('unsupported', 'touchpoint server transport is not bound')
    return await inbound.on_request(msg)
  }

  on_notification(msg: Message): void {
    this.inbound?.on_notification(msg)
  }
}
