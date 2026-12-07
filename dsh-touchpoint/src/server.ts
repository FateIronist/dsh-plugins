/**
 * dsh-touchpoint 的 Server 侧库（`@fateironist/dsh-touchpoint/server`）。
 * 触点插件用 createTouchpointServer 组装：SDK 的 TouchpointServer + event-center 传输。
 * 本插件不实现 Server 业务、不注册 Cordis 服务；SDK 的类/类型在此再导出，调用方无需直接依赖 SDK。
 */
import type { Context } from '@deepseek-ai/cordis'
import { moduleLog } from '@fateironist/dsh-base'
import {
  TouchpointError,
  TouchpointServer,
  type Message,
  type Meta,
  type Role,
} from '@fate-ironist/touchpoint'
import { touchpointServerSchema, type TouchpointServerConfig } from './conf.ts'
import { clientTopics, serverTopics } from './topics.ts'
import { EventCenterServerTransport } from './transport/server-transport.ts'

// SDK 再导出：Server 实现方只依赖 dsh-touchpoint 即可拿到协议模型。
export {
  CapacityNode,
  CapacityTree,
  ROLE_INFO_CAPACITY,
  ROLE_INFO_DESCRIPTION,
  ROLE_INFO_OUTPUT,
  Role,
  TouchpointError,
  TouchpointServer,
  addCapacityList,
  addPerceiveList,
  addPerceiveNodes,
  addRoleInfo,
  buildPresence,
  buildReply,
  mergeOptions,
  roleEntry,
  toMessageError,
} from '@fate-ironist/touchpoint'
export type {
  CapabilityType,
  CapacityContext,
  CapacityFn,
  EndpointCapacity,
  JsonObject,
  JsonValue,
  Message,
  MessageError,
  Meta,
  Option,
  RoleInfo,
} from '@fate-ironist/touchpoint'

export { EventCenterServerTransport } from './transport/server-transport.ts'
export type { EventCenterServerTransportOptions } from './transport/server-transport.ts'
export { clientTopics, serverTopics } from './topics.ts'
export type { TouchpointTopics } from './topics.ts'
export { touchpointServerSchema } from './conf.ts'
export type { TouchpointServerConfig } from './conf.ts'

export interface TouchpointServerOptions {
  /** 必填稳定 id；同时用于订阅 touchpoint.server.<id>.* */
  meta: Meta
  /** Server 绑定的唯一 Client（= 对方 sessionId）；Server 不感知其他 Client。 */
  clientId: string
  requestTimeoutMs?: number
}

export interface TouchpointServerHandle {
  readonly server: TouchpointServer
  readonly transport: EventCenterServerTransport
  /** 只订阅传输主题，不产生 Server presence；可重复调用。 */
  startTransport(): Promise<void>
  /** 显式上线：先保证传输已订阅，再 server.online()；幂等。 */
  online(): Promise<void>
  /** 显式下线：server.offline()；幂等。 */
  offline(): Promise<void>
  /** @deprecated 等价于 startTransport()；不再隐式 online。 */
  start(): Promise<void>
  /** 当前 online 时显式 offline，然后关闭订阅；可重复调用。 */
  dispose(): Promise<void>
  registerEndpoint(meta: Meta, capacities: import('@fate-ironist/touchpoint').EndpointCapacity[]): Promise<Role>
  unregisterEndpoint(id: string): Promise<void>
  /** 发起请求：msg.source 声明发起方（本 Server 或已注册 Endpoint Role）。 */
  request(msg: Message): Promise<Message>
  /** 发起通知：msg.source 声明发起方（本 Server 或已注册 Endpoint Role）。 */
  notify(msg: Message): void
}

export function createTouchpointServer(ctx: Context, options: TouchpointServerOptions): TouchpointServerHandle {
  const serverId = options.meta.id
  if (serverId === undefined || serverId === '') {
    throw new TouchpointError('invalid_input', 'touchpoint server meta.id is required')
  }
  if (options.clientId === '') {
    throw new TouchpointError('invalid_input', 'touchpoint server clientId is required')
  }
  const log = moduleLog(ctx.logger, 'src/server.ts')
  const transport = new EventCenterServerTransport(ctx, {
    serverId,
    clientId: options.clientId,
    requestTimeoutMs: options.requestTimeoutMs,
  })
  const server = new TouchpointServer(transport, { ...options.meta })
  transport.bind(server)

  let transportStarted = false
  let online = false
  let disposed = false

  const assertNotDisposed = (method: string): void => {
    if (disposed) {
      log.warn({ event: 'touchpoint.server.start.disposed', source: { method }, serverId })
      throw new TouchpointError('denied', 'touchpoint server is disposed')
    }
  }

  const handle: TouchpointServerHandle = {
    server,
    transport,
    async startTransport() {
      assertNotDisposed('startTransport')
      if (transportStarted) return
      transport.start()
      transportStarted = true
      log.info({ event: 'touchpoint.server.transport.started', source: { method: 'startTransport' }, serverId, clientId: options.clientId })
    },
    async online() {
      assertNotDisposed('online')
      await handle.startTransport()
      if (online) return
      await server.online()
      online = true
      log.info({ event: 'touchpoint.server.online', source: { method: 'online' }, serverId })
    },
    async offline() {
      if (!online) return
      online = false
      await server.offline()
      log.info({ event: 'touchpoint.server.offline', source: { method: 'offline' }, serverId })
    },
    async start() {
      await handle.startTransport()
    },
    async dispose() {
      if (disposed) return
      disposed = true
      if (online) {
        online = false
        try {
          await server.offline()
        } catch (error) {
          log.warn({ event: 'touchpoint.server.offline.failed', source: { method: 'dispose' } }, error)
        }
      }
      transport.close()
      log.info({ event: 'touchpoint.server.disposed', source: { method: 'dispose' }, serverId })
    },
    registerEndpoint(meta, capacities) {
      log.debug({ event: 'touchpoint.endpoint.register', source: { method: 'registerEndpoint' }, endpointId: meta.id })
      return server.registerEndpoint(meta, capacities)
    },
    unregisterEndpoint(id) {
      log.debug({ event: 'touchpoint.endpoint.unregister', source: { method: 'unregisterEndpoint' }, endpointId: id })
      return server.unregisterEndpoint(id)
    },
    request(msg) {
      return server.request(msg)
    },
    notify(msg) {
      server.notify(msg)
    },
  }

  ctx.effect(() => () => { void handle.dispose() }, 'touchpoint.server')
  return handle
}
