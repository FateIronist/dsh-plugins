/**
 * Touchpoint 框架测试脚手架：进程内传输对 + fake Agent。
 * 进程内传输带原生回程：send_request 的回复由对端处理器的返回值带回，配对 id 只在传输内部存在。
 */
import type { Message } from './protocol.ts'
import type { MessageHandler, MessageTransport } from './transport.ts'

export class MemoryTransport implements MessageTransport {
  private peer?: MemoryTransport
  private handler?: MessageHandler
  private nextId = 1
  private readonly pending = new Map<
    number,
    { resolve: (msg: Message) => void; reject: (error: Error) => void }
  >()

  attach(peer: MemoryTransport): void {
    this.peer = peer
  }

  bind(handler: MessageHandler): void {
    this.handler = handler
  }

  async send_request(msg: Message): Promise<Message> {
    const target = this.requirePeer()
    return await new Promise<Message>((resolve, reject) => {
      const id = this.nextId++
      this.pending.set(id, { resolve, reject })
      void target.receiveRequest(id, structuredClone(msg)).catch((error: unknown) => {
        this.rejectPending(id, error instanceof Error ? error : new Error(String(error)))
      })
    })
  }

  send_notification(msg: Message): void {
    void this.requirePeer().receiveNotification(structuredClone(msg))
  }

  onMessage(msg: Message): void {
    void this.dispatch(structuredClone(msg))
  }

  private async receiveRequest(id: number, msg: Message): Promise<void> {
    const reply = await this.dispatch(msg)
    const peer = this.requirePeer()
    if (reply === undefined) {
      peer.rejectPending(id, new Error('request received no reply'))
      return
    }
    peer.resolvePending(id, structuredClone(reply))
  }

  private async receiveNotification(msg: Message): Promise<void> {
    await this.dispatch(msg)
  }

  private async dispatch(msg: Message): Promise<Message | undefined> {
    const handler = this.handler
    if (handler === undefined) throw new Error('memory transport has no bound handler')
    return await handler(msg)
  }

  private resolvePending(id: number, reply: Message): void {
    const pending = this.pending.get(id)
    if (pending === undefined) return
    this.pending.delete(id)
    pending.resolve(reply)
  }

  private rejectPending(id: number, error: Error): void {
    const pending = this.pending.get(id)
    if (pending === undefined) return
    this.pending.delete(id)
    pending.reject(error)
  }

  private requirePeer(): MemoryTransport {
    if (this.peer === undefined) throw new Error('memory transport has no peer')
    return this.peer
  }
}

export function createMemoryTransportPair(): [MemoryTransport, MemoryTransport] {
  const left = new MemoryTransport()
  const right = new MemoryTransport()
  left.attach(right)
  right.attach(left)
  return [left, right]
}

export interface FakeAgent extends AgentPortLike {
  readonly delivered: Message[]
  readonly wakeCount: number
}

interface AgentPortLike {
  wake(): Promise<void>
  deliver(msg: Message): Promise<void>
}

export function createFakeAgent(): FakeAgent {
  const delivered: Message[] = []
  let wakeCount = 0
  return {
    get delivered() {
      return delivered
    },
    get wakeCount() {
      return wakeCount
    },
    async wake() {
      wakeCount += 1
    },
    async deliver(message) {
      delivered.push(message)
    },
  }
}

/** 让进程内传输链上的微任务与定时器全部跑完。 */
export async function flush(): Promise<void> {
  for (let index = 0; index < 3; index += 1) {
    await new Promise<void>((resolve) => setTimeout(resolve, 0))
  }
}
