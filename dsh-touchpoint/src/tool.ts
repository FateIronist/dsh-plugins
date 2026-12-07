/**
 * Agent 侧唯一入口：touchpoint_call。
 * 组装新 Message 交给 Client；target=client 走本地能力，server / endpoint 走传输。
 */
import type { Context } from '@deepseek-ai/cordis'
import { defineTool } from '@deepseek-ai/dsh-tools'
import type {} from '@deepseek-ai/dsh-tools'
import {
  Role,
  type JsonValue,
  type Message,
  type MessageError,
  type RoleInfo,
  type TouchpointClient,
} from '@fate-ironist/touchpoint'
import type { LogMethods } from '@fateironist/dsh-base'

export const TOUCHPOINT_CALL_TOOL_NAME = 'touchpoint_call'

const RENDER_LIMIT = 8000

function renderValue(value: JsonValue): string {
  let text: string
  try {
    text = JSON.stringify(value, null, 2) ?? String(value)
  } catch {
    text = String(value)
  }
  return text.length > RENDER_LIMIT ? `${text.slice(0, RENDER_LIMIT)}…` : text
}

function toJson(value: unknown): JsonValue {
  // Message 里的 target / source 是 Role 类实例；tool 输出必须是纯 JSON（plain object），
  // 否则 dsh-tools 的 lossless 快照会拒绝。Role 自带 toJSON，走一次 JSON 往返即可。
  return JSON.parse(JSON.stringify(value)) as JsonValue
}

function toolError(capacity: string, code: string, message: string): JsonValue {
  return toJson({ source: 'client', capacity_name: capacity, error: { code, message } satisfies MessageError })
}

function serverRoleInfo(client: TouchpointClient, serverId: string): RoleInfo {
  const known = client.servers.get(serverId)
  return known === undefined ? { identity: 'Server', meta: { id: serverId } } : known.toInfo()
}

export function registerTouchpointTool(agentCtx: Context, client: TouchpointClient, log: LogMethods): void {
  const dispose = agentCtx.tools.register(defineTool({
    name: TOUCHPOINT_CALL_TOOL_NAME,
    description: 'Call a touchpoint capability. Discover first: target=client, capacity_name=capacity.perceive.servers.list; '
      + 'then target=server, server_id, capacity_name=capacity.perceive.role.info (details) or capacity.perceive.endpoints.list; '
      + 'then target=endpoint, server_id, endpoint_id, capacity_name=capacity.perceive.role.info or capacity.list; '
      + 'then target=endpoint, server_id, endpoint_id, capacity_name=<capacity>, input=<json>. '
      + 'Returns the reply Message JSON (target / source / output / error).',
    parameters: {
      target: {
        type: 'string',
        required: true,
        enum: ['client', 'server', 'endpoint'],
        description: 'client=local client capability; server=server capability; endpoint=endpoint capability.',
      },
      server_id: {
        type: 'string',
        description: 'Required when target=server or endpoint.',
      },
      endpoint_id: {
        type: 'string',
        description: 'Required when target=endpoint.',
      },
      capacity_name: {
        type: 'string',
        required: true,
        description: 'Capability name, e.g. capacity.perceive.servers.list / capacity.perceive.role.info / capacity.list / capacity.chat.send.',
      },
      input: {
        type: 'json',
        description: 'Capability input JSON; omitted = no input.',
      },
    },
    output: {
      schema: { type: 'json' },
      render: (_args, value) => [{ type: 'text', text: renderValue(value) }],
    },
    async execute(args) {
      const target = args.target
      const capacity = args.capacity_name
      const serverId = args.server_id
      const endpointId = args.endpoint_id
      const input = args.input

      if (target !== 'client' && target !== 'server' && target !== 'endpoint') {
        log.warn({ event: 'tool.touchpoint_call.invalid', source: { method: 'execute' }, reason: 'target' })
        return toolError('', 'invalid_target', 'target must be client, server, or endpoint')
      }
      if (typeof capacity !== 'string' || capacity === '') {
        log.warn({ event: 'tool.touchpoint_call.invalid', source: { method: 'execute' }, reason: 'capacity_name' })
        return toolError('', 'invalid_capacity', 'capacity_name must be a non-empty string')
      }

      try {
        if (target === 'client') {
          const reply = await client.request({
            mode: 'req',
            target: Role.fromInfo({ identity: 'Client' }),
            source: client.role,
            capacity_name: capacity,
            ...(input === undefined ? {} : { input }),
          })
          log.debug({ event: 'tool.touchpoint_call', source: { method: 'execute' }, target, capacity, input })
          return toJson(reply)
        }

        if (typeof serverId !== 'string' || serverId === '') {
          log.warn({ event: 'tool.touchpoint_call.invalid', source: { method: 'execute' }, reason: 'server_id' })
          return toolError(capacity, 'invalid_server', 'server_id is required')
        }
        const server = serverRoleInfo(client, serverId)
        if (target === 'endpoint' && (typeof endpointId !== 'string' || endpointId === '')) {
          log.warn({ event: 'tool.touchpoint_call.invalid', source: { method: 'execute' }, reason: 'endpoint_id' })
          return toolError(capacity, 'invalid_endpoint', 'endpoint_id is required')
        }
        const targetRole = Role.fromInfo(target === 'server'
          ? server
          : { identity: 'Endpoint', meta: { id: endpointId as string }, proxy: server })
        const reply = await client.request({
          mode: 'req',
          target: targetRole,
          source: client.role,
          capacity_name: capacity,
          ...(input === undefined ? {} : { input }),
        })
        log.debug({ event: 'tool.touchpoint_call', source: { method: 'execute' }, target, capacity, serverId, endpointId, input })
        return toJson(reply)
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        log.warn({ event: 'tool.touchpoint_call.failed', source: { method: 'execute' }, target, capacity }, error)
        return toolError(capacity, 'tool_error', message)
      }
    },
  }))
  agentCtx.effect(() => dispose, 'touchpoint.touchpoint-call')
}
