/**
 * 接收标准化（ws-engine.md §机制）：原生 NapCat 格式透传；self_id 自消息屏蔽
 * （缺 self_id 记日志放行，不阻塞消息流）；白名单（空数组 = 全允许，默认全允许；
 * 私聊按发送者、群聊按群号）；非消息事件与解析失败记日志丢弃。
 */

/** NapCat 消息段。 */
export interface MessageSegment {
  readonly type: string
  data: Record<string, unknown>
}

export interface NapcatMessageEvent {
  readonly post_type?: string
  readonly message_type?: 'private' | 'group'
  readonly self_id?: number | string
  readonly user_id?: number | string
  readonly group_id?: number | string
  readonly message?: unknown
  readonly [key: string]: unknown
}

export interface ReceiveDecision {
  readonly accept: boolean
  readonly reason?: 'not-message' | 'self-message' | 'whitelist' | 'passed'
  readonly event?: NapcatMessageEvent
}

export interface WhitelistLike {
  readonly private: readonly string[]
  readonly group: readonly string[]
}

/** 单条消息事件的标准化判定（纯函数，可单测）。 */
export function adjudicate(raw: Record<string, unknown>, whitelist: WhitelistLike): ReceiveDecision {
  if (raw['post_type'] !== 'message') {
    return { accept: false, reason: 'not-message' }
  }
  const event = raw as NapcatMessageEvent
  // 自消息屏蔽：设计口径 sender.user_id（OneBot 11），sender 缺失时顶层 user_id 兜底。
  const senderId = (event.sender as { user_id?: number | string } | undefined)?.user_id ?? event.user_id
  if (event.self_id !== undefined && senderId !== undefined
    && (String(event.self_id) === String(senderId))) {
    return { accept: false, reason: 'self-message' }
  }
  // 缺 self_id：不阻塞消息流，放行（调用侧记日志）。
  if (event.message_type === 'private') {
    if (whitelist.private.length > 0 && !whitelist.private.includes(String(event.user_id))) {
      return { accept: false, reason: 'whitelist' }
    }
  } else if (event.message_type === 'group') {
    if (whitelist.group.length > 0 && !whitelist.group.includes(String(event.group_id))) {
      return { accept: false, reason: 'whitelist' }
    }
  }
  return { accept: true, reason: 'passed', event }
}

/** 提取消息段数组：NapCat 原生为数组；字符串消息包装为单 text 段。 */
export function segmentsOf(event: NapcatMessageEvent): MessageSegment[] {
  if (Array.isArray(event.message)) return event.message as MessageSegment[]
  if (typeof event.message === 'string') return [{ type: 'text', data: { text: event.message } }]
  return []
}
