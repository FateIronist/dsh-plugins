/**
 * Touchpoint 协议类型。
 * 与插件、传输方式无关；只描述 JSON 数据形状。
 */

export type JsonPrimitive = null | boolean | number | string
export type JsonValue = JsonPrimitive | JsonValue[] | { [key: string]: JsonValue }
export type JsonObject = { [key: string]: JsonValue }

export type MessageMode = 'req' | 'notify'
export type RoleIdentity = 'Agent' | 'Client' | 'Server' | 'Endpoint'
export type RoleState = 'online' | 'offline' | 'unknown'

export interface Meta {
  id?: string
  name?: string
  description?: string
  ip?: string
  extra?: Record<string, string>
}

export interface Option {
  prompt?: string
  extra?: Record<string, string>
}

/** 消息中的角色信息：只填 identity / meta / state / proxy，其余字段属于本地角色实例。 */
export interface RoleRef {
  identity: RoleIdentity
  meta?: Meta
  state?: RoleState
  proxy?: RoleRef
}

export interface MessageError {
  code: string
  message: string
  details?: JsonObject
}

/** 协议单元：请求、回复、通知都是这种形状；请求与回复的区分由传输层上下文决定。 */
export interface Message {
  mode: MessageMode
  target: RoleRef
  source: RoleRef
  capacity_name: string
  input?: JsonValue
  output?: JsonValue
  error?: MessageError
  options?: Option
}

/** 框架统一定义的基础错误码；能力可以在此基础上扩展更具体的 code。 */
export const BASE_ERROR_CODES = [
  'invalid_input',
  'capacity_not_found',
  'unsupported',
  'denied',
  'failed',
] as const

export type BaseErrorCode = (typeof BASE_ERROR_CODES)[number]

export class TouchpointError extends Error {
  readonly code: string
  readonly details?: JsonObject

  constructor(code: string, message: string, details?: JsonObject) {
    super(message)
    this.name = 'TouchpointError'
    this.code = code
    if (details !== undefined) this.details = details
  }
}

export function toMessageError(error: unknown): MessageError {
  if (error instanceof TouchpointError) {
    const result: MessageError = { code: error.code, message: error.message }
    if (error.details !== undefined) result.details = error.details
    return result
  }
  return { code: 'failed', message: error instanceof Error ? error.message : String(error) }
}

export function isJsonObject(value: unknown): value is JsonObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
