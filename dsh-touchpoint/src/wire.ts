/** 消息的 wire 编解码：Role 用 toInfo / fromInfo，消息本体保持纯 JSON。 */
import {
  Role,
  TouchpointError,
  type JsonValue,
  type Message,
  type MessageError,
  type MessageMode,
  type Option,
  type RoleIdentity,
  type RoleInfo,
} from '@fate-ironist/touchpoint'

const IDENTITIES = new Set<RoleIdentity>(['Agent', 'Client', 'Server', 'Endpoint'])

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** 消息 → 纯 JSON（Role 经 toJSON → toInfo）。 */
export function encodeMessage(message: Message): JsonValue {
  return JSON.parse(JSON.stringify(message)) as JsonValue
}

/** 纯 JSON → Message；形状不合法直接抛 invalid_input。 */
export function decodeMessage(payload: unknown): Message {
  if (!isRecord(payload)) {
    throw new TouchpointError('invalid_input', 'touchpoint payload must be an object')
  }
  const mode = payload['mode']
  if (mode !== 'req' && mode !== 'notify') {
    throw new TouchpointError('invalid_input', 'touchpoint payload.mode must be req or notify')
  }
  const capacityName = payload['capacity_name']
  if (typeof capacityName !== 'string' || capacityName === '') {
    throw new TouchpointError('invalid_input', 'touchpoint payload.capacity_name must be a non-empty string')
  }
  const message: Message = {
    mode: mode as MessageMode,
    target: decodeRole(payload['target'], 'target'),
    source: decodeRole(payload['source'], 'source'),
    capacity_name: capacityName,
  }
  if (payload['input'] !== undefined) message.input = payload['input'] as JsonValue
  if (payload['output'] !== undefined) message.output = payload['output'] as JsonValue
  if (payload['error'] !== undefined) message.error = payload['error'] as MessageError
  if (payload['options'] !== undefined) message.options = payload['options'] as Option
  return message
}

function decodeRole(value: unknown, field: string): Role {
  if (!isRecord(value)) {
    throw new TouchpointError('invalid_input', `touchpoint payload.${field} must be an object`)
  }
  const identity = value['identity']
  if (typeof identity !== 'string' || !IDENTITIES.has(identity as RoleIdentity)) {
    throw new TouchpointError('invalid_input', `touchpoint payload.${field}.identity is invalid`)
  }
  return Role.fromInfo(value as unknown as RoleInfo)
}
