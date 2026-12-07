/**
 * Touchpoint 传输接口。
 * 只考虑带原生回程的传输（HTTP / event-center / 进程内）；配对由传输层负责，消息不带 id。
 */
import type { Message } from './protocol.ts'

/**
 * 入站处理器：收到消息后返回回复（req）或不返回（notify）。
 * 具体的传输实现负责把这个返回值从原生回程送出去。
 */
export type MessageHandler = (msg: Message) => Promise<Message | undefined> | Message | undefined

export interface MessageTransport {
  /** 发出请求并等待对应回复；失败或超时 reject。 */
  send_request(msg: Message): Promise<Message>
  /** 发出通知，不等待回复。 */
  send_notification(msg: Message): void
  /** 入站入口：具体传输在收到原始消息时调用。 */
  onMessage(msg: Message): void
}
