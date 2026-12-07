import { Context, Service } from '@deepseek-ai/cordis'
import { moduleLog, type LogMethods } from '@fateironist/dsh-base'
import {
  assertValidName,
  createEvent,
  type EventEnvelope,
  type PublishMeta,
} from './event.ts'

/** 回调返回值被忽略；返回 Promise 时 rejection 会被捕获记日志，不等待。 */
export type EventHandler<T = unknown> = (event: EventEnvelope<T>) => unknown

/** 交互方法入参 meta（与发布 meta 相同）：source 必填。 */
export type InteractMeta = PublishMeta

/** 订阅句柄：幂等 dispose；同时回收 ctx.effect 记录。 */
export type SubscriptionHandle = () => void

/** 查询结果中的单条订阅。 */
export interface SubscriberInfo {
  /** 订阅的 name；'*' 表示全收。 */
  name: string
  /** 是否独占。 */
  exclusive: boolean
}

/** subscribers 查询结果。 */
export interface SubscribersResult {
  subscriptions: SubscriberInfo[]
  count: number
}

/** 交互超时错误：事件未在约定时间内返回时抛出。 */
export class InteractionTimeoutError extends Error {
  /** 稳定错误码。 */
  readonly code = 'EVENT_CENTER_INTERACTION_TIMEOUT'

  constructor(
    /** 请求事件名。 */
    readonly eventName: string,
    /** 本次交互的标识。 */
    readonly interactionId: string,
    /** 超时时间（毫秒）。 */
    readonly timeoutMs: number,
  ) {
    super(`event-center: interact "${eventName}" timed out after ${timeoutMs}ms`)
    this.name = 'InteractionTimeoutError'
  }
}

interface Subscription {
  name: string
  exclusive: boolean
  handler: EventHandler<any>
  node: Node | null
  registered: boolean
  disposed: boolean
  /** 创建时的 dispatch epoch；同轮投递中新订阅不收本次事件。 */
  createdEpoch: number
}

interface Node {
  name: string
  parent: Node | null
  children: Map<string, Node>
  callbacks: Subscription[]
  exclusive: boolean
  exclusiveOwner: Subscription | null
  locked: boolean
  pending: Array<() => void>
}

function createNode(name: string, parent: Node | null): Node {
  return {
    name,
    parent,
    children: new Map(),
    callbacks: [],
    exclusive: false,
    exclusiveOwner: null,
    locked: false,
    pending: [],
  }
}

/**
 * 按约定 4 推导结果名：`<首段>.result.<其余>`；
 * 单段时余段为空，结果为 `<首段>.result`（如 `foo` → `foo.result`）。
 */
export function resultNameOf(name: string): string {
  assertValidName(name)
  const [prefix, ...rest] = name.split('.')
  return rest.length ? `${prefix}.result.${rest.join('.')}` : `${prefix}.result`
}

export class EventCenter extends Service {
  private readonly root: Node
  private readonly wildcard: Node
  private readonly log: LogMethods
  private dispatchEpoch = 0

  constructor(ctx: Context) {
    super(ctx, 'eventCenter')
    this.log = moduleLog(ctx.logger, 'event-center')
    this.root = createNode('', null)
    this.wildcard = createNode('*', null)
  }

  /** 发布事件：补全信封后同步投递，返回完整信封。 */
  publish<T = unknown>(name: string, payload: T, meta: PublishMeta): EventEnvelope<T> {
    const event = createEvent(name, payload, meta)
    this.dispatch(event)
    return event
  }

  /**
   * 事件回复：复用原事件的 interactionId，向结果名发布 payload。
   * 结果名按约定 4 推导；source 取原事件 name 的插件名前缀。
   */
  reply<T = unknown>(event: EventEnvelope, payload: T): EventEnvelope<T> {
    return this.publish(resultNameOf(event.name), payload, {
      source: event.name.split('.')[0],
      interactionId: event.meta.interactionId,
    })
  }

  /**
   * 订阅事件（name、是否独占、回调）。返回幂等句柄；内部挂 ctx.effect，
   * 插件卸载自动退订，句柄调用时同时回收该 effect。
   */
  subscribe<T = unknown>(name: string, exclusive: boolean, handler: EventHandler<T>): SubscriptionHandle {
    assertValidName(name)
    if (typeof exclusive !== 'boolean') {
      throw new Error('event-center: subscribe exclusive must be a boolean')
    }
    if (typeof handler !== 'function') {
      throw new Error('event-center: subscribe handler must be a function')
    }

    const sub: Subscription = {
      name,
      exclusive,
      handler: handler as EventHandler<any>,
      node: null,
      registered: false,
      disposed: false,
      createdEpoch: this.dispatchEpoch,
    }
    this.assertCanSubscribe(sub)
    this.register(sub)

    let effectRemoved = false
    const dispose = () => this.disposeSubscription(sub)
    const removeEffect = this.ctx.effect(() => dispose, `event-center.subscribe(${name})`)
    return () => {
      dispose()
      if (!effectRemoved) {
        effectRemoved = true
        void removeEffect()
      }
    }
  }

  /** 查询 name 前缀下的订阅：根通配在前，其后为前缀节点及后代按深度优先。 */
  subscribers(name = '*'): SubscribersResult {
    assertValidName(name)
    const subscriptions: SubscriberInfo[] = []
    for (const sub of this.wildcard.callbacks) {
      subscriptions.push({ name: sub.name, exclusive: sub.exclusive })
    }

    if (name === '*') {
      this.collectSubtree(this.root, subscriptions)
    } else {
      const node = this.findNode(name.split('.'))
      if (node) this.collectSubtree(node, subscriptions)
    }

    return { subscriptions, count: subscriptions.length }
  }

  /**
   * 请求-响应一体化：创建请求事件，订阅结果名，收到匹配 interactionId 的回复
   * 或超时后结算。订阅一次性，结算后取消；定时器同时清理。
   */
  async interact<T = unknown>(
    name: string,
    payload: T,
    meta: InteractMeta,
    timeout: number,
    callback: EventHandler<T>,
  ): Promise<EventEnvelope<T>> {
    assertValidName(name)
    if (typeof callback !== 'function') {
      throw new Error('event-center: interact callback must be a function')
    }
    if (typeof timeout !== 'number' || !Number.isFinite(timeout) || timeout <= 0) {
      throw new Error(`event-center: invalid timeout ${JSON.stringify(timeout)}: positive finite number required`)
    }

    const event = createEvent(name, payload, meta)
    const resultName = resultNameOf(name)
    const interactionId = event.meta.interactionId

    let resolveEvent!: (event: EventEnvelope<T>) => void
    const eventPromise = new Promise<EventEnvelope<T>>((resolve) => {
      resolveEvent = resolve
    })

    let settled = false
    const dispose = this.subscribe(resultName, false, (received) => {
      if (settled) return
      if (received.meta.interactionId !== interactionId) return
      settled = true
      try {
        return callback(received as EventEnvelope<T>)
      } finally {
        resolveEvent(received as EventEnvelope<T>)
      }
    })

    try {
      this.dispatch(event)
    } catch (error) {
      dispose()
      throw error
    }

    let timer: NodeJS.Timeout | undefined
    const timeoutPromise = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        reject(new InteractionTimeoutError(name, interactionId, timeout))
      }, timeout)
      timer.unref?.()
    })

    try {
      return await Promise.race([eventPromise, timeoutPromise])
    } finally {
      clearTimeout(timer)
      dispose()
    }
  }

  // ---------------------------------------------------------------------------

  private assertCanSubscribe(sub: Subscription): void {
    if (sub.name === '*') {
      const target = this.wildcard
      if (sub.exclusive) {
        if (target.exclusive || target.callbacks.length) {
          throw new Error('event-center: exclusive "*" subscription conflicts with existing wildcard subscriptions')
        }
        if (this.subtreeHasSubscriptions(this.root)) {
          throw new Error('event-center: exclusive "*" subscription conflicts with existing subscriptions')
        }
      } else if (target.exclusive) {
        throw new Error('event-center: subscribe "*" conflicts with existing exclusive "*" subscription')
      }
      return
    }

    if (this.wildcard.exclusive) {
      throw new Error(`event-center: subscribe "${sub.name}" conflicts with exclusive "*" subscription`)
    }

    const segments = sub.name.split('.')
    const path: string[] = []
    let node: Node | null = this.root
    for (const segment of segments) {
      path.push(segment)
      node = node.children.get(segment) ?? null
      if (!node) break
      if (node.exclusive) {
        throw new Error(`event-center: subscribe "${sub.name}" conflicts with exclusive subscription "${path.join('.')}"`)
      }
    }

    if (!sub.exclusive) return

    const target = this.findNode(segments)
    if (!target) return
    if (target.exclusive) {
      throw new Error(`event-center: exclusive subscribe "${sub.name}" conflicts with existing exclusive subscription`)
    }
    if (this.subtreeHasSubscriptions(target)) {
      throw new Error(`event-center: exclusive subscribe "${sub.name}" conflicts with existing subscriptions in its subtree`)
    }
  }

  private register(sub: Subscription): void {
    if (sub.disposed) return

    const target = sub.name === '*' ? this.wildcard : this.getOrCreateNode(sub.name.split('.'))
    target.callbacks.push(sub)
    sub.node = target
    sub.registered = true
    if (sub.exclusive) {
      target.exclusive = true
      target.exclusiveOwner = sub
    }
  }

  private disposeSubscription(sub: Subscription): void {
    if (sub.disposed) return
    sub.disposed = true
    const node = sub.node
    if (!node || !sub.registered) return
    if (node.locked) {
      node.pending.push(() => this.unregister(sub))
    } else {
      this.unregister(sub)
    }
  }

  private unregister(sub: Subscription): void {
    if (!sub.registered || !sub.node) return
    const node = sub.node
    const index = node.callbacks.indexOf(sub)
    if (index >= 0) node.callbacks.splice(index, 1)
    sub.registered = false

    if (sub.exclusive && node.exclusiveOwner === sub) {
      node.exclusive = false
      node.exclusiveOwner = null
    }

    let current: Node | null = node
    while (
      current &&
      current !== this.root &&
      current !== this.wildcard &&
      current.callbacks.length === 0 &&
      current.children.size === 0 &&
      !current.exclusive
    ) {
      const parent: Node | null = current.parent
      if (!parent) break
      parent.children.delete(current.name)
      current = parent
    }
  }

  private dispatch(event: EventEnvelope): void {
    const epoch = ++this.dispatchEpoch
    this.withNodeLock(this.wildcard, () => {
      for (const sub of [...this.wildcard.callbacks]) {
        this.invoke(sub, event, epoch)
      }
    })

    // 沿事件 name 的路径从根走到最深已存在节点，再按叶→根逐节点投递：
    // 祖先订阅收到后代事件；路径不存在的部分直接停止，不向未命中的子树投递。
    const path: Node[] = []
    let node: Node = this.root
    for (const segment of event.name.split('.')) {
      const child = node.children.get(segment)
      if (!child) break
      node = child
      path.push(node)
    }
    for (let i = path.length - 1; i >= 0; i--) {
      const current = path[i]
      this.withNodeLock(current, () => {
        for (const sub of [...current.callbacks]) {
          this.invoke(sub, event, epoch)
        }
      })
    }
  }

  private invoke(sub: Subscription, event: EventEnvelope, epoch: number): void {
    // createdEpoch >= epoch：本次投递（含其嵌套派发）中新建的订阅不收本次事件
    if (sub.createdEpoch >= epoch) return
    try {
      const result = sub.handler(event)
      if (result && typeof (result as { then?: unknown }).then === 'function') {
        (result as Promise<unknown>).catch((error) => this.logHandlerError(event, sub, error))
      }
    } catch (error) {
      this.logHandlerError(event, sub, error)
    }
  }

  private withNodeLock(node: Node, fn: () => void): void {
    if (node.locked) {
      node.pending.push(fn)
      return
    }
    node.locked = true
    try {
      fn()
    } finally {
      node.locked = false
      const pending = node.pending
      node.pending = []
      for (const op of pending) {
        try {
          op()
        } catch (error) {
          this.log.error({ event: 'event-center.pending.failed' }, error)
        }
      }
    }
  }

  private findNode(segments: string[]): Node | null {
    let node: Node = this.root
    for (const segment of segments) {
      const child = node.children.get(segment)
      if (!child) return null
      node = child
    }
    return node
  }

  private getOrCreateNode(segments: string[]): Node {
    let node: Node = this.root
    for (const segment of segments) {
      let child = node.children.get(segment)
      if (!child) {
        child = createNode(segment, node)
        node.children.set(segment, child)
      }
      node = child
    }
    return node
  }

  private collectSubtree(node: Node, out: SubscriberInfo[]): void {
    for (const sub of node.callbacks) {
      out.push({ name: sub.name, exclusive: sub.exclusive })
    }
    for (const child of node.children.values()) {
      this.collectSubtree(child, out)
    }
  }

  private subtreeHasSubscriptions(node: Node): boolean {
    if (node.callbacks.length) return true
    for (const child of node.children.values()) {
      if (this.subtreeHasSubscriptions(child)) return true
    }
    return false
  }

  private logHandlerError(event: EventEnvelope, sub: Subscription, error: unknown): void {
    this.log.error({
      event: 'event-center.handler.failed',
      name: event.name,
      subscription: sub.name,
      eventId: event.id,
      interactionId: event.meta.interactionId,
    }, error)
  }
}
