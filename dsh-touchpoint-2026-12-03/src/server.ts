/**
 * Touchpoint Server：Endpoint 代理。
 * 维护端点 RoleRegistry 与服务端能力树；把请求路由到本地能力或端点；
 * 端点上下线时经 ClientTransport 向 Agent 发通知。
 */
import { addCapacityList, addPerceiveList, addPerceiveNodes } from './capacity.ts'
import type { Message, Meta } from './protocol.ts'
import { TouchpointError, toMessageError } from './protocol.ts'
import { Role, roleEntry, requireRoleId } from './role.ts'
import { RoleRegistry } from './registry.ts'
import type { MessageHandler, MessageTransport } from './transport.ts'

export interface TouchpointServerOptions {
  meta: Meta
  clientTransport: MessageTransport
}

export class TouchpointServer {
  readonly role: Role
  readonly endpoints = new RoleRegistry()
  private readonly clientTransport: MessageTransport
  private readonly endpointTransports = new Map<string, MessageTransport>()

  constructor(options: TouchpointServerOptions) {
    this.clientTransport = options.clientTransport
    this.role = new Role({ identity: 'Server', meta: { ...options.meta }, state: 'online' })
    addCapacityList(this.role.capacityTree)
    addPerceiveNodes(this.role.capacityTree)
    addPerceiveList(this.role.capacityTree, () => ({ roles: this.endpoints.list().map(roleEntry) }))

    this.endpoints.onRegister = (role) => {
      void this.announce(role, 'capacity.perceive.online')
    }
    this.endpoints.onDispose = (role) => {
      void this.announce(role, 'capacity.perceive.offline')
    }
  }

  /** 服务端自身向客户端注册（通知目标为 Agent）。 */
  async online(): Promise<void> {
    this.role.online()
    await this.announce(this.role, 'capacity.perceive.online')
  }

  /** 服务端向客户端注销。 */
  async offline(): Promise<void> {
    await this.announce(this.role, 'capacity.perceive.offline')
    this.role.offline()
  }

  /** 端点上线：登记端点回程，注册后由注册钩子通知 Agent。 */
  registerEndpoint(role: Role, transport: MessageTransport): void {
    const endpointId = requireRoleId(role)
    if (this.endpoints.get(endpointId) !== undefined) {
      throw new TouchpointError('denied', `endpoint ${endpointId} already registered`)
    }
    this.endpointTransports.set(endpointId, transport)
    role.online()
    this.endpoints.register(role)
  }

  /** 端点下线：注销并清掉回程。 */
  unregisterEndpoint(id: string): void {
    this.endpointTransports.delete(id)
    this.endpoints.unregister(id)
  }

  /** 绑到与客户端相连的传输上的入站处理器。 */
  handleMessage(msg: Message): Promise<Message | undefined> | Message | undefined {
    if (msg.mode === 'notify') return undefined
    return this.handleRequest(msg)
  }

  /** 绑到与某个端点相连的传输上的入站处理器。 */
  handleEndpointMessage(endpointId: string, msg: Message): Promise<Message | undefined> | Message | undefined {
    if (msg.mode === 'notify') {
      this.clientTransport.send_notification(msg)
      return undefined
    }
    void endpointId
    return this.handleRequest(msg)
  }

  private async handleRequest(msg: Message): Promise<Message> {
    if (msg.target.identity === 'Endpoint') return await this.forwardToEndpoint(msg)
    try {
      const output = await this.role.call(msg.capacity_name, msg.input)
      return this.buildReply(msg, output)
    } catch (error) {
      return this.buildErrorReply(msg, error)
    }
  }

  private async forwardToEndpoint(msg: Message): Promise<Message> {
    const endpointId = msg.target.meta?.id
    const transport = endpointId === undefined ? undefined : this.endpointTransports.get(endpointId)
    if (transport === undefined) {
      return this.buildErrorReply(msg, new TouchpointError('capacity_not_found', `endpoint ${endpointId ?? '?'} not found`))
    }
    try {
      const reply = await transport.send_request({ ...structuredClone(msg), source: this.role.toRef() })
      const result: Message = {
        mode: 'req',
        target: structuredClone(msg.source),
        source: structuredClone(reply.source),
        capacity_name: reply.capacity_name,
        output: reply.output,
        options: reply.options ?? msg.options,
      }
      if (reply.error !== undefined) result.error = reply.error
      return result
    } catch (error) {
      return this.buildErrorReply(msg, error)
    }
  }

  private buildReply(request: Message, output: Message['output']): Message {
    return {
      mode: 'req',
      target: structuredClone(request.source),
      source: this.role.toRef(),
      capacity_name: request.capacity_name,
      output,
      options: request.options,
    }
  }

  private buildErrorReply(request: Message, error: unknown): Message {
    return {
      mode: 'req',
      target: structuredClone(request.source),
      source: this.role.toRef(),
      capacity_name: request.capacity_name,
      error: toMessageError(error),
      options: request.options,
    }
  }

  private async announce(role: Role, capacityName: string): Promise<void> {
    const node = this.role.capacityTree.resolve(capacityName)
    const output = node === undefined ? roleEntry(role) : await node.call(roleEntry(role))
    this.clientTransport.send_notification({
      mode: 'notify',
      target: { identity: 'Agent' },
      source: role.toRef(),
      capacity_name: capacityName,
      output,
    })
  }
}

/** Endpoint 侧入站处理器：请求走能力树，回复按协议构造。 */
export function createEndpointHandler(role: Role): MessageHandler {
  return async (msg) => {
    if (msg.mode === 'notify') return undefined
    const base: Message = {
      mode: 'req',
      target: structuredClone(msg.source),
      source: role.toRef(),
      capacity_name: msg.capacity_name,
      options: msg.options,
    }
    try {
      base.output = await role.call(msg.capacity_name, msg.input)
    } catch (error) {
      base.error = toMessageError(error)
    }
    return base
  }
}
