/**
 * qq-napcat 的 touchpoint server：注册 server、维护单端点、暴露六域能力，
 * 入站事件先本地调用 capacity.notify.agent 构造载荷，再经通知交给 Agent。
 */
import type { Context } from '@deepseek-ai/cordis'
import type { LogMethods } from '@fateironist/dsh-base'
import {
  CapacityNode,
  ROLE_INFO_CAPACITY,
  ROLE_INFO_DESCRIPTION,
  ROLE_INFO_OUTPUT,
  Role,
  createTouchpointServer,
  type EndpointCapacity,
  type JsonObject,
  type JsonValue,
  type Option,
  type TouchpointServerHandle,
} from '@fateironist/dsh-touchpoint/server'
import type { NapcatEngine } from '../api-engine/engine.ts'
import { buildEndpointCapacities } from './capabilities.ts'

const SERVER = { id: 'qq-napcat', name: 'NapCat OneBot 11', description: 'NapCat OneBot 11 触点' }
const ENDPOINT = { id: 'qq-napcat', name: 'qq-napcat' }
const NOTIFY_AGENT = 'capacity.notify.agent'
const SERVER_INFO = 'NapCat OneBot 11 触点（server_id=qq-napcat）。'
  + '端点 id=qq-napcat 代表当前 NapCat 连接；按六域暴露 OneBot 11 动作；'
  + '入站事件以 capacity.notify.agent 通知 Agent。'
const ENDPOINT_INFO = 'NapCat OneBot 11 连接端点。'
  + '用 capacity.list 查看六域动作；入站事件以 capacity.notify.agent 通知 Agent。'

const NOTIFY_AGENT_INPUT: JsonObject = {
  type: 'object',
  description: 'OneBot 11 入站事件（本地化后的原始事件）',
  additionalProperties: true,
}
const NOTIFY_AGENT_OUTPUT: JsonObject = {
  type: 'object',
  description: '投递给 Agent 的消息载荷',
  additionalProperties: true,
}

function json<T>(value: T): JsonValue {
  return value as unknown as JsonValue
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export interface QqNapcatTouchpointServerOptions {
  clientId: string
  requestTimeoutMs?: number
}

export interface QqNapcatTouchpointServer {
  connect(engine: NapcatEngine): void
  disconnect(): void
  notifyMessage(message: unknown): void
  dispose(): Promise<void>
}

export function createQqNapcatTouchpointServer(
  ctx: Context,
  log: LogMethods,
  options: QqNapcatTouchpointServerOptions,
): QqNapcatTouchpointServer {
  const handle: TouchpointServerHandle = createTouchpointServer(ctx, {
    meta: SERVER,
    clientId: options.clientId,
    requestTimeoutMs: options.requestTimeoutMs,
  })

  handle.server.role.capacityTree.add(new CapacityNode({
    name: ROLE_INFO_CAPACITY,
    type: 'ACTIVE',
    description: ROLE_INFO_DESCRIPTION,
    output: ROLE_INFO_OUTPUT,
    call: async () => json({ detail: SERVER_INFO }),
  }))

  let engine: NapcatEngine | undefined
  let endpointRole: Role | undefined
  let disposed = false
  let lifecycle: Promise<void> = Promise.resolve()

  const enqueue = (op: () => Promise<void>): Promise<void> => {
    const next = lifecycle.then(op)
    lifecycle = next.catch((error: unknown) => {
      log.error({ event: 'touchpoint.lifecycle.failed', source: { method: 'enqueue' } }, error)
    })
    return lifecycle
  }

  void handle.startTransport().catch((error: unknown) => {
    log.error({ event: 'touchpoint.server.start.failed', source: { method: 'createQqNapcatTouchpointServer' } }, error)
  })

  const invoke = async (action: string, input?: JsonValue): Promise<JsonValue> => {
    if (engine === undefined) return json({ ok: false, error: 'qq-napcat 未连接' })
    const params = isObject(input) ? input : {}
    return json(await engine.call(action, params))
  }

  const capabilities: EndpointCapacity[] = [
    ...buildEndpointCapacities(invoke),
    {
      name: ROLE_INFO_CAPACITY,
      type: 'ACTIVE',
      description: ROLE_INFO_DESCRIPTION,
      output: ROLE_INFO_OUTPUT,
      call: async () => json({ detail: ENDPOINT_INFO }),
    },
    {
      name: NOTIFY_AGENT,
      type: 'PASSIVE',
      description: '把 OneBot 入站事件构造为投递给 Agent 的载荷，本地调用。',
      input: NOTIFY_AGENT_INPUT,
      output: NOTIFY_AGENT_OUTPUT,
      call: async (message, context) => {
        context.reply.prompt = 'QQ 收到一条消息'
        return message ?? null
      },
    },
  ]

  return {
    connect(nextEngine) {
      if (disposed || engine !== undefined) return
      engine = nextEngine
      void enqueue(async () => {
        await handle.online()
        if (engine !== nextEngine) return
        endpointRole = await handle.registerEndpoint(ENDPOINT, capabilities)
      })
    },

    disconnect() {
      if (disposed || engine === undefined) return
      engine = undefined
      void enqueue(async () => {
        if (endpointRole !== undefined) {
          endpointRole = undefined
          try {
            await handle.unregisterEndpoint(ENDPOINT.id)
          } catch (error) {
            log.error({ event: 'touchpoint.endpoint.unregister.failed', source: { method: 'disconnect' } }, error)
          }
        }
        await handle.offline()
      })
    },

    notifyMessage(message) {
      if (disposed || engine === undefined || endpointRole === undefined) return
      const role = endpointRole
      void (async () => {
        const reply: Option = {}
        try {
          const output = await role.call(NOTIFY_AGENT, json(message), { reply })
          handle.notify({
            mode: 'notify',
            target: Role.fromInfo({ identity: 'Agent' }),
            source: role,
            capacity_name: NOTIFY_AGENT,
            output,
            options: reply,
          })
        } catch (error) {
          log.error({ event: 'touchpoint.notify.failed', source: { method: 'notifyMessage' } }, error)
        }
      })()
    },

    async dispose() {
      if (disposed) return
      disposed = true
      engine = undefined
      await enqueue(async () => {
        endpointRole = undefined
        try {
          await handle.unregisterEndpoint(ENDPOINT.id)
        } catch (error) {
          log.error({ event: 'touchpoint.endpoint.unregister.failed', source: { method: 'dispose' } }, error)
        }
        await handle.dispose()
      })
    },
  }
}
