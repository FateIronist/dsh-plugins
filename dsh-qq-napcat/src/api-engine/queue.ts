/**
 * DelayBlockingQueue（api-engine.md §核心引擎）：call() 与消费循环之间的
 * 单生产者/单消费者 FIFO。队头空阻塞、队尾满阻塞；容量由调用侧按 volatile
 * 配置现传。两侧阻塞都可用 AbortSignal 打断——调用侧按成员 timeoutTime
 * 现造 AbortSignal.timeout(remaining) 当闹钟（时间戳唯一真相）。
 */

interface Waiter<T> {
  resolve: (value: T) => void
  reject: (error: unknown) => void
}

export class DelayBlockingQueue<T> {
  private items: T[] = []
  private readonly readers: Waiter<T>[] = []
  private readonly writers: Waiter<void>[] = []

  /** Items currently buffered. */
  get size(): number {
    return this.items.length
  }

  /** Push one item, blocking tail-side while full. Abort-safe: an aborted
   *  signal rejects without enqueueing. */
  async push(item: T, capacity: number, signal?: AbortSignal): Promise<void> {
    while (this.items.length >= capacity) {
      await this.park(this.writers, signal)
    }
    const reader = this.readers.shift()
    if (reader !== undefined) {
      reader.resolve(item)
      return
    }
    this.items.push(item)
  }

  /** Take one item, blocking head-side while empty. 消费循环常驻等待，
   *  不存在超时语义，不传 signal。 */
  async pop(): Promise<T> {
    const item = this.items.shift()
    if (item !== undefined) {
      this.writers.shift()?.resolve(undefined)
      return item
    }
    return this.park(this.readers, undefined)
  }

  /** Park the calling coroutine until a counterpart wakes it; an aborted
   *  signal removes the waiter and rejects. */
  private park<R>(waiters: Waiter<R>[], signal: AbortSignal | undefined): Promise<R> {
    return new Promise<R>((resolve, reject) => {
      let settled = false
      const waiter: Waiter<R> = {
        resolve: (value) => {
          if (settled) return
          settled = true
          signal?.removeEventListener('abort', onAbort)
          resolve(value)
        },
        reject: (error) => {
          if (settled) return
          settled = true
          signal?.removeEventListener('abort', onAbort)
          reject(error)
        },
      }
      const index = waiters.length
      const onAbort = () => {
        if (settled) return
        settled = true
        if (waiters[index] === waiter) waiters.splice(index, 1)
        else {
          const at = waiters.indexOf(waiter)
          if (at >= 0) waiters.splice(at, 1)
        }
        reject(signal?.reason ?? new Error('aborted'))
      }
      signal?.addEventListener('abort', onAbort, { once: true })
      waiters.push(waiter)
    })
  }
}
