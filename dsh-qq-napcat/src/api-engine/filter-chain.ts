/**
 * filter-chain（api-engine.md §核心引擎）：多 filter 串链，各 filter 带
 * priority（默认 100，越大越靠后，同级按注册顺序——稳定排序保证）。
 * 三钩子：beforeQueue（入队前，可拦截）、before（出队后）、after（收尾，逆序）。
 */

/** 队列成员：filter 的 beforeQueue 在入队前填充 delay / isTyping / timeoutTime。 */
export interface QueueMember<A = unknown> {
  readonly action: string
  readonly params: Record<string, unknown>
  readonly args: A
  delay: number
  isTyping: boolean
  /** 时间戳（ms）：timeout filter 的 beforeQueue 写入 = 调用时刻 + budgetMs。 */
  timeoutTime: number
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  resolve: (result: any) => void
}

/** beforeQueue 返回该对象表示拦截：调用直接收 result，不入队。 */
export interface Interception {
  readonly intercepted: true
  readonly result: unknown
}

export interface ApiFilter<M extends QueueMember = QueueMember> {
  readonly name: string
  readonly priority?: number
  beforeQueue?(member: M): Interception | void
  before?(member: M): void
  after?(member: M, result: unknown): void
}

const DEFAULT_PRIORITY = 100

/** 稳定排序：priority 大者靠后，同级保持注册顺序。 */
export function sortFilters<M extends QueueMember>(filters: readonly ApiFilter<M>[]): ApiFilter<M>[] {
  return filters
    .map((filter, index) => ({ filter, index, priority: filter.priority ?? DEFAULT_PRIORITY }))
    .sort((a, b) => (a.priority - b.priority) || (a.index - b.index))
    .map((entry) => entry.filter)
}

/** beforeQueue 链：顺序执行，任一 filter 拦截即短路返回拦截结果。 */
export function runBeforeQueue<M extends QueueMember>(filters: readonly ApiFilter<M>[], member: M): Interception | undefined {
  for (const filter of filters) {
    const outcome = filter.beforeQueue?.(member)
    if (outcome?.intercepted === true) return outcome
  }
  return undefined
}

/** before 链：顺序执行。 */
export function runBefore<M extends QueueMember>(filters: readonly ApiFilter<M>[], member: M): void {
  for (const filter of filters) filter.before?.(member)
}

/** after 链：逆序执行（收尾语义，log 等记账 filter 最后注册也能记全）。 */
export function runAfter<M extends QueueMember>(filters: readonly ApiFilter<M>[], member: M, result: unknown): void {
  for (let i = filters.length - 1; i >= 0; i--) filters[i].after?.(member, result)
}
