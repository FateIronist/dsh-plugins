import { randomUUID } from 'node:crypto'

/** 事件元信息：timestamp 发布时间戳；interactionId 一次请求/回复共用；source 发送来源。 */
export interface EventMeta {
  timestamp: number
  /** 交互标识：一次请求与回复共用；发布时自动生成，显式传入原样保留。 */
  interactionId: string
  /** 来源：格式同事件名称，一般为插件名。 */
  source: string
  [key: string]: unknown
}

/** 事件信封：event-center 中流转与分发的唯一事件结构。 */
export interface EventEnvelope<T = unknown> {
  /** uuid，发布时自动生成，每个事件不同。 */
  id: string
  /** 事件全名，按 . 分层，如 qq.chat.private。 */
  name: string
  /** JSON 数据，结构由事件 name 约定。 */
  payload: T
  /** 事件元信息。 */
  meta: EventMeta
}

/** 发布入参 meta：source 必填；timestamp / interactionId 缺省自动生成。 */
export interface PublishMeta {
  /** 来源：格式同事件名称，一般为插件名。 */
  source: string
  /** 显式时间戳；缺省取当前时间。 */
  timestamp?: number
  /** 显式交互标识；缺省自动生成。回复时透传请求事件的值。 */
  interactionId?: string
  [key: string]: unknown
}

/** name 格式校验：非空字符串，按 . 切分后每段非空；`*` 仅允许作为完整 name（接受全部）。 */
export function isValidName(name: unknown): name is string {
  if (typeof name !== 'string' || name === '') return false
  if (name !== '*' && name.includes('*')) return false
  return name.split('.').every((segment) => segment !== '')
}

/** 非法 name 直接抛错。 */
export function assertValidName(name: unknown): asserts name is string {
  if (!isValidName(name)) {
    throw new Error(`event-center: invalid name ${JSON.stringify(name)}: non-empty dot-separated segments required`)
  }
}

/** source 与事件名同格式；缺失或非法直接抛错。 */
export function assertValidSource(source: unknown): asserts source is string {
  if (!isValidName(source)) {
    throw new Error(`event-center: invalid source ${JSON.stringify(source)}: non-empty dot-separated segments required`)
  }
}

/** 补全 id / timestamp / interactionId，返回完整事件信封；source 从 meta 读取。 */
export function createEvent<T>(name: string, payload: T, meta: PublishMeta): EventEnvelope<T> {
  assertValidName(name)
  if (!meta || typeof meta !== 'object') {
    throw new Error('event-center: createEvent meta is required')
  }
  assertValidSource(meta.source)
  const timestamp = meta.timestamp ?? Date.now()
  const interactionId = meta.interactionId ?? randomUUID()
  return {
    id: randomUUID(),
    name,
    payload,
    meta: { ...meta, timestamp, interactionId },
  }
}
