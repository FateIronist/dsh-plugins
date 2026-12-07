/**
 * Touchpoint Client：Agent 代理。
 * 维护 Server 注册表与客户端能力树；把 Agent 请求转发给 Server；
 * 收到上下线通知时投递给 Agent。
 */
import { addCapacityList, addPerceiveList, addPerceiveNodes } from './capacity.ts'
import type { JsonObject, JsonValue, Message, Meta, Option, RoleRef } from './protocol.ts'
import { Role, roleEntry } from './role.ts'
import { RoleRegistry } from './registry.ts'
import type { MessageTransport } from './transport.ts'

export interface AgentPort {
  wake(): void | Promise<void>
  deliver(msg: Message): void | Promise<void>
}

export interface TouchpointClientOptions {
  meta?: Meta
  serverTransport: MessageTransport
  agentTransport: MessageTransport
  agent: AgentPort
}

export interface ClientRequestOptions {
  serverId: string
  endpointId?: string
  capacity_name: string
  input?: JsonValue
  options?: Option
}

const PRESENCE_CAPACITIES = new Set(['capacity.perceive.online', 'capacity.perceive.offline'])

export class TouchpointClient {
  readonly role: Role
  readonly servers = new RoleRegistry()
  private readonly serverTransport: MessageTransport
  private readonly agentTransport: MessageTransport
  private readonly agent: AgentPort

  constructor(options: TouchpointClientOptions) {
    this.serverTransport = options.serverTransport
    this.agentTransport = options.agentTransport
    this.agent = options.agent
    this.role = new Role({ identity: 'Client', meta: { ...options.meta }, state: 'online' })
    addCapacityList(this.role.capacityTree)
    addPerceiveNodes(this.role.capacityTree)
    addPerceiveList(this.role.capacityTree, () => ({ roles: this.servers.list().map(roleEntry) }))

    this.servers.onRegister = (role) => {
      void this.announce(role, 'capacity.perceive.online')
    }
    this.servers.onDispose = (role) => {
      void this.announce(role, 'capacity.perceive.offline')
    }
  }

  /** 绑到与 Server 相连的传输上的入站处理器。 */
  async handleMessage(msg: Message): Promise<undefined> {
    if (msg.mode !== 'notify') return undefined
    if (msg.source.identity === 'Server' && PRESENCE_CAPACITIES.has(msg.capacity_name)) {
      const id = msg.source.meta?.id
      if (id !== undefined && this.servers.get(id) === undefined) {
        this.servers.register(toRole(msg.source))
      }
      return undefined
    }
    await this.deliverToAgent(msg)
    return undefined
  }

  /** 请求 Server 自身能力。 */
  async requestServer(init: ClientRequestOptions): Promise<Message> {
    return await this.serverTransport.send_request(this.buildRequest(init))
  }

  /** 请求 Endpoint 能力（经 Server 代理）。 */
  async requestEndpoint(init: ClientRequestOptions & { endpointId: string }): Promise<Message> {
    return await this.serverTransport.send_request(this.buildRequest(init))
  }

  /** 感知：列出目标 Server 的能力树。 */
  async listCapacities(init: { serverId: string; name?: string; depth?: number }): Promise<JsonValue | undefined> {
    const input: JsonObject = {}
    if (init.name !== undefined) input.name = init.name
    if (init.depth !== undefined) input.depth = init.depth
    const reply = await this.requestServer({
      serverId: init.serverId,
      capacity_name: 'capacity.list',
      input,
    })
    return reply.output
  }

  /** 感知：查询目标 Server / Client 的存在注册表。 */
  async perceive(serverId: string): Promise<JsonValue | undefined> {
    const reply = await this.requestServer({ serverId, capacity_name: 'capacity.perceive.list', input: {} })
    return reply.output
  }

  private buildRequest(init: ClientRequestOptions): Message {
    const target: RoleRef =
      init.endpointId === undefined
        ? { identity: 'Server', meta: { id: init.serverId } }
        : {
            identity: 'Endpoint',
            meta: { id: init.endpointId },
            proxy: { identity: 'Server', meta: { id: init.serverId } },
          }
    return {
      mode: 'req',
      target,
      source: this.role.toRef(),
      capacity_name: init.capacity_name,
      input: init.input,
      options: init.options,
    }
  }

  private async announce(role: Role, capacityName: string): Promise<void> {
    const node = this.role.capacityTree.resolve(capacityName)
    const output = node === undefined ? roleEntry(role) : await node.call(roleEntry(role))
    await this.deliverToAgent({
      mode: 'notify',
      target: { identity: 'Agent' },
      source: role.toRef(),
      capacity_name: capacityName,
      output,
    })
  }

  private async deliverToAgent(msg: Message): Promise<void> {
    await this.agent.wake()
    this.agentTransport.send_notification(msg)
  }
}

function toRole(ref: RoleRef): Role {
  return new Role({
    identity: ref.identity,
    meta: ref.meta,
    state: ref.state,
    proxy: ref.proxy === undefined ? undefined : toRole(ref.proxy),
  })
}
