import { describe, expect, it } from 'vitest'
import type { LogMethods } from '@fateironist/dsh-base'
import { createEngine, type CallResult, type EngineDeps } from '../../src/api-engine/engine.ts'
import type { ApiEngineConfig } from '../../src/conf.ts'

const silentLog = (): LogMethods => ({ error() {}, warn() {}, info() {}, debug() {} })

function config(overrides: Partial<ApiEngineConfig> = {}): ApiEngineConfig {
  return {
    httpUrl: 'http://x',
    token: '' as never,
    queue: { capacity: 100 } as never,
    risk: { baseMs: 0, perCharMs: 0, jitterMs: 0, maxDelayMs: 10000 } as never,
    timeout: { budgetMs: 60000 } as never,
    ...overrides,
  }
}

function deps(overrides: Partial<EngineDeps> = {}): EngineDeps {
  return {
    readConfig: () => config(),
    log: silentLog(),
    ...overrides,
  }
}

describe('api-engine 引擎', () => {
  it('正常链路：入队 → 消费 → transport → 返回结果', async () => {
    const engine = createEngine(deps({
      transportFn: async () => ({ ok: true, data: { message_id: 1 } }),
      sleepFn: async () => {},
    }))
    const result = await engine.call('send_group_msg', { group_id: 1, message: 'hi' }) as CallResult
    expect(result.ok).toBe(true)
    expect(result.data).toEqual({ message_id: 1 })
    engine.dispose()
  })

  it('出队时已过 timeoutTime → 不请求，phase=delay 超时', async () => {
    let transportCalls = 0
    const engine = createEngine(deps({
      readConfig: () => config({ timeout: { budgetMs: 0 } as never }),
      transportFn: async () => { transportCalls += 1; return { ok: true } },
      sleepFn: async () => {},
    }))
    const result = await engine.call('send_group_msg', { group_id: 1 }) as CallResult
    expect(result).toMatchObject({ ok: false, error: 'timeout', phase: 'delay' })
    expect(transportCalls).toBe(0)
    engine.dispose()
  })

  it('延迟 sleep 中预算到期 → phase=delay 超时', async () => {
    const engine = createEngine(deps({
      readConfig: () => config({
        risk: { baseMs: 60_000, perCharMs: 0, jitterMs: 0, maxDelayMs: 60_000 } as never,
        timeout: { budgetMs: 40 } as never,
      }),
      transportFn: async () => ({ ok: true }),
      sleepFn: (ms) => new Promise((r) => setTimeout(r, ms)),
    }))
    const result = await engine.call('get_group_list') as CallResult
    expect(result).toMatchObject({ ok: false, error: 'timeout', phase: 'delay' })
    engine.dispose()
  })

  it('队尾等容量期间预算到期 → phase=queue 超时', async () => {
    const engine = createEngine(deps({
      readConfig: () => config({
        queue: { capacity: 2 } as never,
        timeout: { budgetMs: 60 } as never,
      }),
      transportFn: async () => new Promise(() => {}), // 第一条永远占着消费者
      sleepFn: async () => new Promise(() => {}),
    }))
    void engine.call('get_group_list') // A：出队后永久阻塞消费者
    await new Promise((r) => setTimeout(r, 20))
    void engine.call('get_group_list') // B：缓冲
    void engine.call('get_group_list') // C：缓冲，队列满
    const second = await engine.call('get_group_list') as CallResult // D：队尾 park → 闹钟超时
    expect(second).toMatchObject({ ok: false, error: 'timeout', phase: 'queue' })
    engine.dispose()
  })

  it('isTyping 切片循环中每轮发输入中事件', async () => {
    const typingCalls: unknown[] = []
    let tick = 0
    const engine = createEngine(deps({
      readConfig: () => config({ risk: { baseMs: 2500, perCharMs: 0, jitterMs: 0, maxDelayMs: 10000 } as never }),
      transportFn: async () => ({ ok: true }),
      sendTyping: (id) => { typingCalls.push(id) },
      sleepFn: async (ms) => { tick += 1; await new Promise((r) => setTimeout(r, Math.min(ms, 5))) },
    }))
    const result = await engine.call('send_private_msg', { user_id: 42, message: 'hi' }) as CallResult
    expect(result.ok).toBe(true)
    expect(typingCalls.length).toBeGreaterThanOrEqual(2)
    expect(typingCalls[0]).toBe(42)
    engine.dispose()
  })

  it('transport 返回 napcat-error 原样上报', async () => {
    const engine = createEngine(deps({
      transportFn: async () => ({ ok: false, error: 'napcat-error', retcode: 100, wording: 'bad' }),
      sleepFn: async () => {},
    }))
    const result = await engine.call('send_group_msg', { group_id: 1 }) as CallResult
    expect(result).toMatchObject({ ok: false, error: 'napcat-error', retcode: 100, wording: 'bad' })
    engine.dispose()
  })
})
