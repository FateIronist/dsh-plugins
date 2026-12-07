/**
 * 通用事件发布工具：event_publish。
 * 供 Agent 发布 / 交互 event-center 事件；不限定主题。
 * 定时任务用 companion-bot.act.schedule；touchpoint 操作仍优先 touchpoint_call。
 */
import type { Context } from '@deepseek-ai/cordis'
import { defineTool } from '@deepseek-ai/dsh-tools'
import type {} from '@deepseek-ai/dsh-tools'
import type { LogMethods } from '@fateironist/dsh-base'

export const EVENT_PUBLISH_TOOL_NAME = 'event_publish'
const DEFAULT_TIMEOUT_MS = 30_000

type JsonValue = null | boolean | number | string | JsonValue[] | { [key: string]: JsonValue }

function toJson(value: unknown): JsonValue {
  return JSON.parse(JSON.stringify(value)) as JsonValue
}

export function registerEventPublishTool(agentCtx: Context, ctx: Context, log: LogMethods): void {
  const dispose = agentCtx.tools.register(defineTool({
    name: EVENT_PUBLISH_TOOL_NAME,
    description: 'Publish or interact with an event-center event. '
      + 'mode=notify sends one-way; mode=interact waits for the result event and returns its payload. '
      + 'For scheduled tasks use topic=companion-bot.act.schedule with payload.action=save|delete|list. '
      + 'Use touchpoint_call for touchpoint discovery and capability calls instead of this tool.',
    parameters: {
      mode: {
        type: 'string',
        required: true,
        enum: ['interact', 'notify'],
        description: 'interact waits for a result; notify is fire-and-forget.',
      },
      topic: {
        type: 'string',
        required: true,
        description: 'Event name, e.g. companion-bot.act.schedule.',
      },
      payload: {
        type: 'json',
        description: 'Event payload JSON; omitted = null.',
      },
      timeoutMs: {
        type: 'number',
        description: `interact timeout in milliseconds; default ${DEFAULT_TIMEOUT_MS}.`,
      },
    },
    output: {
      schema: { type: 'json' },
      render: (_args, value) => [{ type: 'text', text: JSON.stringify(value, null, 2) }],
    },
    async execute(args) {
      const mode = args.mode
      const topic = args.topic
      if (typeof topic !== 'string' || topic === '') {
        return toJson({ ok: false, error: 'topic must be a non-empty string' })
      }
      const payload = args.payload === undefined ? null : args.payload
      const meta = { source: 'companion-bot-agent' }
      try {
        if (mode === 'notify') {
          ctx.eventCenter.publish(topic, payload, meta)
          return toJson({ ok: true })
        }
        if (mode !== 'interact') {
          return toJson({ ok: false, error: 'mode must be interact or notify' })
        }
        const timeoutMs = typeof args.timeoutMs === 'number' && Number.isFinite(args.timeoutMs) && args.timeoutMs > 0
          ? args.timeoutMs
          : DEFAULT_TIMEOUT_MS
        const result = await ctx.eventCenter.interact(topic, payload, meta, timeoutMs, () => {})
        return toJson({ ok: true, reply: result.payload })
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        log.warn({ event: 'event-publish.failed', source: { method: 'execute' }, topic, mode }, error)
        return toJson({ ok: false, error: message })
      }
    },
  }))
  agentCtx.effect(() => dispose, `companion-bot.${EVENT_PUBLISH_TOOL_NAME}`)
}
