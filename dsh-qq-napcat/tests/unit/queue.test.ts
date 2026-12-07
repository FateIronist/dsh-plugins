import { describe, expect, it } from 'vitest'
import { DelayBlockingQueue } from '../../src/api-engine/queue.ts'

describe('DelayBlockingQueue', () => {
  it('空队列 pop 阻塞到有货', async () => {
    const q = new DelayBlockingQueue<number>()
    const popped = q.pop()
    await q.push(42, 10)
    await expect(popped).resolves.toBe(42)
  })

  it('容量未满直接入队；出队唤醒队尾等待者', async () => {
    const q = new DelayBlockingQueue<number>()
    await q.push(1, 2)
    await q.push(2, 2)
    const third = q.push(3, 2)
    let settled = false
    void third.then(() => { settled = true })
    await new Promise((r) => setTimeout(r, 20))
    expect(settled).toBe(false)
    await expect(q.pop()).resolves.toBe(1)
    await third
    expect(settled).toBe(true)
  })

  it('队尾等待被 abort 闹钟打断：reject 且不入队', async () => {
    const q = new DelayBlockingQueue<number>()
    await q.push(1, 1)
    const signal = AbortSignal.timeout(30)
    await expect(q.push(2, 1, signal)).rejects.toBeTruthy()
    // 闹钟打断后绝不留残：下一个 pop 拿到的仍是 1，且队列已空
    await expect(q.pop()).resolves.toBe(1)
    expect(q.size).toBe(0)
  })
})
