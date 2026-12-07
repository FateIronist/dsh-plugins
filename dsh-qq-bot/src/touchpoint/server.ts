/**
 * qq-bot 的 touchpoint server：注册 server、维护单端点、暴露 capacity.chat.send，
 * 入站 QQ 消息先本地调用 capacity.notify.agent 构造载荷，再经通知交给 Agent。
 */
import type { Context } from '@deepseek-ai/cordis'
import type { QQBot } from '@tencent-connect/qqbot-nodejs'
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
import type { LogMethods } from '@fateironist/dsh-base'
import {
  dispatchSend,
  SEND_CAPABILITY_DESCRIPTION,
  SEND_INPUT_SCHEMA,
  SEND_OUTPUT_SCHEMA,
  type SendArgs,
} from '../engine/send.ts'

const SERVER = { id: 'qq-bot', name: 'QQ 官方机器人', description: 'QQ 官方机器人触点' }
const ENDPOINT = { id: 'qq-bot', name: 'qq-bot' }
const CHAT_SEND = 'capacity.chat.send'
const NOTIFY_AGENT = 'capacity.notify.agent'
const SERVER_INFO = 'QQ 官方机器人触点（server_id=qq-bot）。'
  + '端点 id=qq-bot 代表当前机器人连接；capacity.chat.send 向 QQ 会话发送消息；'
  + '入站消息以 capacity.notify.agent 通知 Agent。'
const ENDPOINT_INFO = 'QQ 官方机器人连接端点。'
  + '可用能力：capacity.chat.send（发送 QQ 消息）；入站消息以 capacity.notify.agent 通知 Agent。'

const NOTIFY_AGENT_INPUT: JsonObject = {
  type: 'object',
  description: 'QQ 入站消息（本地化后的原始消息）',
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

export interface QqTouchpointServerOptions {
  clientId: string
  requestTimeoutMs?: number
}

export interface QqTouchpointServer {
  connect(bot: QQBot): void
  disconnect(): void
  notifyMessage(message: unknown): void
  dispose(): Promise<void>
}

export function createQqTouchpointServer(
  ctx: Context,
  log: LogMethods,
  options: QqTouchpointServerOptions,
): QqTouchpointServer {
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

  let bot: QQBot | undefined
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
    log.error({ event: 'touchpoint.server.start.failed', source: { method: 'createQqTouchpointServer' } }, error)
  })

  const chatSend: EndpointCapacity['call'] = async (input, context) => {
    if (bot === undefined) return json({ ok: false, error: 'qq-bot 未连接' })
    context.reply.prompt = 'QQ 消息发送结果'
    return json(await dispatchSend(bot, input as unknown as SendArgs))
  }

  const capabilities: EndpointCapacity[] = [
    {
      name: ROLE_INFO_CAPACITY,
      type: 'ACTIVE',
      description: ROLE_INFO_DESCRIPTION,
      output: ROLE_INFO_OUTPUT,
      call: async () => json({ detail: ENDPOINT_INFO }),
    },
    {
      name: CHAT_SEND,
      type: 'ACTIVE',
      description: SEND_CAPABILITY_DESCRIPTION,
      input: SEND_INPUT_SCHEMA as unknown as JsonObject,
      output: SEND_OUTPUT_SCHEMA as unknown as JsonObject,
      call: chatSend,
    },
    {
      name: NOTIFY_AGENT,
      type: 'PASSIVE',
      description: '把 QQ 入站消息构造为投递给 Agent 的载荷，本地调用。',
      input: NOTIFY_AGENT_INPUT,
      output: NOTIFY_AGENT_OUTPUT,
      call: async (message, context) => {
        context.reply.prompt = 'QQ 收到一条消息'
        return message ?? null
      },
    },
  ]

  return {
    connect(nextBot) {
      if (disposed || bot !== undefined) return
      bot = nextBot
      void enqueue(async () => {
        await handle.online()
        if (bot !== nextBot) return
        endpointRole = await handle.registerEndpoint(ENDPOINT, capabilities)
      })
    },

    disconnect() {
      if (disposed || bot === undefined) return
      bot = undefined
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
      if (disposed || bot === undefined || endpointRole === undefined) return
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
      bot = undefined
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
