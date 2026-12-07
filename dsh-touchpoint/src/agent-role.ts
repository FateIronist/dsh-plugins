/**
 * 每个 session 的 Agent Role：wake / notify 两个 ACTIVE 能力。
 * - wake：调 companion-bot 的 wake(ctx, { sessionId, model })，返回 sessionId
 * - notify：整条 Message JSON 发布到 companion-bot.agent.<sessionId>
 */
import type { Context } from '@deepseek-ai/cordis'
import type { LogMethods } from '@fateironist/dsh-base'
import {
  CapacityNode,
  addAgentCapabilities,
  Role,
  type JsonObject,
  type JsonValue,
} from '@fate-ironist/touchpoint'
import { wake } from '@fateironist/dsh-companion-bot/wake'
import type { TouchpointClientConfig } from './conf.ts'

const SCHEDULE_TOPIC = 'companion-bot.act.schedule'
const SCHEDULE_TIMEOUT_MS = 30_000
const SCHEDULE_SAVE_INPUT: JsonObject = {
  type: 'object',
  required: ['taskKey', 'prompt', 'intervalSeconds'],
  properties: {
    taskKey: { type: 'string', description: '任务唯一标识，同会话内唯一' },
    prompt: { type: 'string', description: '到点投递给 Agent 的指令' },
    intervalSeconds: { type: 'integer', minimum: 60, description: '固定间隔（秒）' },
  },
  additionalProperties: false,
}
const SCHEDULE_DELETE_INPUT: JsonObject = {
  type: 'object',
  required: ['taskKey'],
  properties: {
    taskKey: { type: 'string', description: '任务唯一标识' },
  },
  additionalProperties: false,
}
const SCHEDULE_LIST_INPUT: JsonObject = {
  type: 'object',
  properties: {},
  additionalProperties: false,
}
const SCHEDULE_OUTPUT: JsonObject = {
  type: 'object',
  required: ['ok'],
  properties: {
    ok: { type: 'boolean' },
    task: { type: 'object' },
    tasks: { type: 'array', items: { type: 'object' } },
    error: { type: 'string' },
  },
  additionalProperties: false,
}

function json(value: unknown): JsonValue {
  return JSON.parse(JSON.stringify(value)) as JsonValue
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function createAgentRole(ctx: Context, log: LogMethods, config: TouchpointClientConfig): Role {
  const role = new Role({
    identity: 'Agent',
    meta: {
      id: config.sessionId,
      name: 'Agent',
      description: `DSH Agent 会话 ${config.sessionId}，通过 touchpoint_call 发现并调用外部触点能力。`,
    },
  })
  const model = config.model.provider !== '' && config.model.model !== ''
    ? { provider: config.model.provider, model: config.model.model }
    : undefined

  addAgentCapabilities(role.capacityTree, {
    wake: async () => {
      const options = model === undefined
        ? { sessionId: config.sessionId }
        : { sessionId: config.sessionId, model }
      try {
        await wake(ctx, options)
      } catch (error) {
        log.warn({
          event: 'touchpoint.agent.wake.failed',
          source: { method: 'wake' },
          sessionId: config.sessionId,
        }, error)
        throw error
      }
      log.debug({ event: 'touchpoint.agent.wake.succeeded', source: { method: 'wake' }, sessionId: config.sessionId })
      return config.sessionId
    },
    notify: async (message) => {
      try {
        ctx.eventCenter.publish(`companion-bot.agent.${config.sessionId}`, message, { source: 'touchpoint-client' })
      } catch (error) {
        log.error({
          event: 'touchpoint.agent.notify.failed',
          source: { method: 'notify' },
          sessionId: config.sessionId,
        }, error)
        throw error
      }
      log.debug({ event: 'touchpoint.agent.notified', source: { method: 'notify' }, sessionId: config.sessionId, message })
      return null
    },
  })

  const schedule = async (payload: Record<string, unknown>): Promise<JsonValue> => {
    try {
      const result = await ctx.eventCenter.interact(
        SCHEDULE_TOPIC,
        { ...payload, sessionId: config.sessionId },
        { source: 'touchpoint-client' },
        SCHEDULE_TIMEOUT_MS,
        () => {},
      )
      return json(result.payload)
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      log.warn({
        event: 'touchpoint.schedule.failed',
        source: { method: 'schedule' },
        sessionId: config.sessionId,
      }, error)
      return json({ ok: false, error: message })
    }
  }

  role.capacityTree.add(new CapacityNode({
    name: 'capacity.schedule.save',
    type: 'ACTIVE',
    description: '创建或更新当前会话的定时任务；同 taskKey 幂等。',
    input: SCHEDULE_SAVE_INPUT,
    output: SCHEDULE_OUTPUT,
    call: async (input) => await schedule({ action: 'save', ...(isRecord(input) ? input : {}) }),
  }))
  role.capacityTree.add(new CapacityNode({
    name: 'capacity.schedule.delete',
    type: 'ACTIVE',
    description: '删除当前会话的定时任务。',
    input: SCHEDULE_DELETE_INPUT,
    output: SCHEDULE_OUTPUT,
    call: async (input) => await schedule({ action: 'delete', ...(isRecord(input) ? input : {}) }),
  }))
  role.capacityTree.add(new CapacityNode({
    name: 'capacity.schedule.list',
    type: 'ACTIVE',
    description: '列出当前会话的定时任务。',
    input: SCHEDULE_LIST_INPUT,
    output: SCHEDULE_OUTPUT,
    call: async () => await schedule({ action: 'list' }),
  }))

  return role
}
