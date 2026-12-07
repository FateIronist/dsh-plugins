import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { EventEnvelope } from '@fateironist/dsh-event-center'
import { createBufferQueuePipe } from '../src/subscription/pipes/buffer-queue.ts'
import type { AgentPipe } from '../src/subscription/pipe-chain.ts'

const log = { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() }

const evt = (id: string): EventEnvelope => ({
  id,
  name: 'companion-bot.agent',
  payload: { text: `m-${id}` },
  meta: { timestamp: 0, interactionId: `interaction-${id}`, source: 'test' },
})

const sink = (): AgentPipe & { received: EventEnvelope[] } => {
  const received: EventEnvelope[] = []
  return {
    received,
    name: 'sink',
    process(e) { received.push(e) },
    dispose() {},
  }
}

describe('buffer-queue pipe', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  it('满 size 立即 flush，包成特殊 event（name/source/payload=原数组 json）', () => {
    const downstream = sink()
    const pipe = createBufferQueuePipe(() => ({ size: 2, timeoutMs: 5000 }), downstream, log)
    pipe.process(evt('a'))
    expect(downstream.received).toHaveLength(0)
    pipe.process(evt('b'))
    expect(downstream.received).toHaveLength(1)
    const wrapped = downstream.received[0]
    expect(wrapped.name).toBe('companion-bot.agent')
    expect(wrapped.meta.source).toBe('buffer-queue-pipe')
    expect(JSON.parse(wrapped.payload as string)).toEqual([evt('a'), evt('b')])
  })

  it('未达 size 时超时 flush，且空->非空才走表', () => {
    const downstream = sink()
    const pipe = createBufferQueuePipe(() => ({ size: 10, timeoutMs: 1000 }), downstream, log)
    pipe.process(evt('a'))
    vi.advanceTimersByTime(999)
    expect(downstream.received).toHaveLength(0)
    vi.advanceTimersByTime(1)
    expect(downstream.received).toHaveLength(1)
    // flush 后队列回到空：下一条重新计时，不会沿用旧表立即 flush
    pipe.process(evt('b'))
    vi.advanceTimersByTime(1000)
    expect(downstream.received).toHaveLength(2)
  })

  it('flush 后关闭超时计时——后续事件不触发残留定时器', () => {
    const downstream = sink()
    const pipe = createBufferQueuePipe(() => ({ size: 2, timeoutMs: 1000 }), downstream, log)
    pipe.process(evt('a'))
    pipe.process(evt('b')) // 满 2 立即 flush
    vi.advanceTimersByTime(60_000)
    expect(downstream.received).toHaveLength(1)
    pipe.dispose()
  })

  it('dispose 丢弃剩余并停表', () => {
    const downstream = sink()
    const pipe = createBufferQueuePipe(() => ({ size: 10, timeoutMs: 1000 }), downstream, log)
    pipe.process(evt('a'))
    pipe.dispose()
    vi.advanceTimersByTime(60_000)
    expect(downstream.received).toHaveLength(0)
  })

  it('size 现读 volatile 配置：热改生效', () => {
    const downstream = sink()
    let config = { size: 5, timeoutMs: 1000 }
    const pipe = createBufferQueuePipe(() => config, downstream, log)
    pipe.process(evt('a'))
    config = { size: 1, timeoutMs: 1000 }
    pipe.process(evt('b'))
    expect(downstream.received).toHaveLength(1)
    pipe.dispose()
  })

  it('非法配置钳位：size<1 按 1 处理并一次性 warn', () => {
    const downstream = sink()
    const pipe = createBufferQueuePipe(() => ({ size: 0, timeoutMs: -1 }), downstream, log)
    pipe.process(evt('a'))
    pipe.process(evt('b'))
    // size 钳到 1：每条即刻 flush
    expect(downstream.received).toHaveLength(2)
    expect(log.warn).toHaveBeenCalledTimes(1)
    expect(log.warn).toHaveBeenCalledWith(expect.objectContaining({ event: 'buffer.config.invalid' }))
    pipe.dispose()
  })
})
