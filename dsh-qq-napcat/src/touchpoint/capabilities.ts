/**
 * qq-napcat 的 endpoint 能力：六域 FAMILY 分组 + `capacity.<域>.<OneBot action>` ACTIVE 叶子。
 * 叶子回调统一转给 api-engine；input/output 用通用 OneBot 形状。
 */
import type { EndpointCapacity, JsonObject, JsonValue } from '@fateironist/dsh-touchpoint/server'
import { ACTION_CATEGORIES } from '../api-engine/actions.ts'

export const CAPABILITY_INPUT_SCHEMA: JsonObject = {
  type: 'object',
  description: 'OneBot action 参数对象；具体字段按目标 action 的参数表构造。',
  additionalProperties: true,
}

export const CAPABILITY_OUTPUT_SCHEMA: JsonObject = {
  type: 'object',
  description: 'OneBot action 结果；ok=false 时看 error/phase/retcode。',
  additionalProperties: false,
  properties: {
    ok: { type: 'boolean', description: '是否执行成功。' },
    data: { description: '成功时的 OneBot 返回数据；结构由具体 action 决定。' },
    error: {
      type: 'string',
      enum: ['timeout', 'napcat-error', 'http-error', 'cancelled'],
      description: '失败类别：timeout=超时；napcat-error=OneBot 返回错误；http-error=HTTP 层错误；cancelled=被取消。',
    },
    phase: {
      type: 'string',
      enum: ['queue', 'delay', 'transport'],
      description: '失败阶段：queue=排队超时；delay=节奏等待超时；transport=传输失败。',
    },
    retcode: { type: 'number', description: 'OneBot 业务返回码，仅 napcat-error 时返回。' },
    wording: { type: 'string', description: 'OneBot 错误说明，仅 napcat-error 时返回。' },
  },
  required: ['ok'],
}

export type NapcatActionInvoke = (action: string, input?: JsonValue) => Promise<JsonValue>

export function buildEndpointCapacities(invoke: NapcatActionInvoke): EndpointCapacity[] {
  return [
    ...ACTION_CATEGORIES.map((category): EndpointCapacity => ({
      name: `capacity.${category.name}`,
      type: 'FAMILY',
      description: category.description,
    })),
    ...ACTION_CATEGORIES.flatMap((category) =>
      category.actions.map((action): EndpointCapacity => ({
        name: `capacity.${category.name}.${action.name}`,
        type: 'ACTIVE',
        description: action.description,
        input: CAPABILITY_INPUT_SCHEMA,
        output: CAPABILITY_OUTPUT_SCHEMA,
        call: async (input) => await invoke(action.name, input),
      })),
    ),
  ]
}
