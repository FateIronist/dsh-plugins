import type { Context } from '@deepseek-ai/cordis'
import { describe, expect, it } from 'vitest'
import {
  EventCenter,
  InteractionTimeoutError,
  resultNameOf,
  type EventEnvelope,
} from '../src/index.ts'

interface MockContext {
  ctx: Context
  cleanups: Array<() => void>
  errors: unknown[]
}

/** 最小 mock：Service 构造只需 reflect.provide；effect 记录清理函数供模拟卸载。 */
function mockContext(): MockContext {
  const cleanups: Array<() => void> = []
  const errors: unknown[] = []
  const ctx = {
    reflect: { provide: () => {} },
    effect: (fn: () => (() => void) | void) => {
      const cleanup = fn()
      if (cleanup) cleanups.push(cleanup)
      return () => {}
    },
    logger: {
      error: (_meta: unknown, error: unknown) => errors.push(error),
      warn: () => {},
      info: () => {},
      debug: () => {},
    },
  } as unknown as Context
  return { ctx, cleanups, errors }
}

function setup() {
  const { ctx, cleanups, errors } = mockContext()
  const hub = new EventCenter(ctx)
  return { hub, cleanups, errors }
}

function reply(hub: EventCenter, to: string, request: EventEnvelope, payload: unknown) {
  return hub.publish(to, payload, {
    source: 'test:responder',
    interactionId: request.meta.interactionId,
  })
}

describe('resultNameOf（约定 4）', () => {
  it('多段：首段 + result + 其余', () => {
    expect(resultNameOf('foo.cmd')).toBe('foo.result.cmd')
    expect(resultNameOf('foo.chat.private')).toBe('foo.result.chat.private')
  })

  it('单段：余段为空，结果为 <首段>.result', () => {
    expect(resultNameOf('foo')).toBe('foo.result')
  })

  it('非法 name 抛错', () => {
    expect(() => resultNameOf('')).toThrow(/invalid name/)
    expect(() => resultNameOf('foo..bar')).toThrow(/invalid name/)
  })
})

describe('EventCenter.interact 正常路径', () => {
  it('多段 name：请求-响应闭环，回调收到信封，interactionId 共用', async () => {
    const { hub } = setup()
    let request: EventEnvelope | undefined
    hub.subscribe('foo.cmd', false, (e) => {
      request = e
      reply(hub, 'foo.result.cmd', e, { ok: true })
    })

    const seen: EventEnvelope[] = []
    const result = await hub.interact('foo.cmd', { n: 1 }, { source: 'test:caller' }, 100, (e) => {
      seen.push(e)
    })

    expect(result.name).toBe('foo.result.cmd')
    expect(result.payload).toEqual({ ok: true })
    expect(request!.name).toBe('foo.cmd')
    expect(request!.meta.source).toBe('test:caller')
    expect(result.meta.interactionId).toBe(request!.meta.interactionId)
    expect(seen).toHaveLength(1)
    expect(seen[0]).toBe(result)
    expect(hub.subscribers('foo.result.cmd').count).toBe(0)
  })

  it('单段 name：请求 foo，结果 foo.result', async () => {
    const { hub } = setup()
    hub.subscribe('foo', false, (e) => reply(hub, 'foo.result', e, 'pong'))

    const result = await hub.interact('foo', null, { source: 'test:caller' }, 100, () => {})
    expect(result.name).toBe('foo.result')
    expect(result.payload).toBe('pong')
    expect(hub.subscribers('foo.result').count).toBe(0)
  })

  it('并发交互按 interactionId 隔离，互不吃错响应', async () => {
    const { hub } = setup()
    hub.subscribe<{ n: number }>('foo.cmd', false, (e) => {
      reply(hub, 'foo.result.cmd', e, { n: e.payload.n })
    })

    const [first, second] = await Promise.all([
      hub.interact('foo.cmd', { n: 1 }, { source: 'test:caller' }, 100, () => {}),
      hub.interact('foo.cmd', { n: 2 }, { source: 'test:caller' }, 100, () => {}),
    ])

    expect(first.payload).toEqual({ n: 1 })
    expect(second.payload).toEqual({ n: 2 })
    expect(first.meta.interactionId).not.toBe(second.meta.interactionId)
    expect(hub.subscribers('foo.result.cmd').count).toBe(0)
  })
})

describe('EventCenter.interact 响应过滤与结算', () => {
  it('忽略 interactionId 不匹配的事件，只结算一次', async () => {
    const { hub } = setup()
    let callbackCount = 0
    const callbackPayloads: unknown[] = []
    hub.subscribe('foo.cmd', false, (e) => {
      // 别的交互的响应：必须被忽略
      hub.publish('foo.result.cmd', 'foreign', {
        source: 'test:responder',
        interactionId: 'other-interaction',
      })
      // 本交互连续两条响应：只处理第一条
      reply(hub, 'foo.result.cmd', e, 'first')
      reply(hub, 'foo.result.cmd', e, 'second')
    })

    const result = await hub.interact('foo.cmd', null, { source: 'test:caller' }, 100, (e) => {
      callbackCount++
      callbackPayloads.push(e.payload)
    })

    expect(result.payload).toBe('first')
    expect(callbackCount).toBe(1)
    expect(callbackPayloads).toEqual(['first'])
  })

  it('回调抛错仍结算，错误交投递层记录', async () => {
    const { hub, errors } = setup()
    hub.subscribe('foo.cmd', false, (e) => reply(hub, 'foo.result.cmd', e, 'ok'))

    const result = await hub.interact('foo.cmd', null, { source: 'test:caller' }, 100, () => {
      throw new Error('callback-boom')
    })

    expect(result.payload).toBe('ok')
    expect(errors).toHaveLength(1)
  })
})

describe('EventCenter.interact 超时与迟到响应', () => {
  it('超时 reject InteractionTimeoutError，并清理订阅', async () => {
    const { hub } = setup()
    const pending = hub.interact('foo.cmd', null, { source: 'test:caller' }, 10, () => {})
    expect(hub.subscribers('foo.result.cmd').count).toBe(1)

    let error: unknown
    try {
      await pending
    } catch (caught) {
      error = caught
    }

    expect(error).toBeInstanceOf(InteractionTimeoutError)
    expect(error).toMatchObject({
      code: 'EVENT_CENTER_INTERACTION_TIMEOUT',
      eventName: 'foo.cmd',
      timeoutMs: 10,
    })
    expect((error as InteractionTimeoutError).interactionId).toMatch(/^[0-9a-f-]{36}$/)
    expect(hub.subscribers('foo.result.cmd').count).toBe(0)
  })

  it('超时后的迟到响应不触发回调，订阅保持清理', async () => {
    const { hub } = setup()
    let request: EventEnvelope | undefined
    let callbackCount = 0
    const capture = hub.subscribe('foo.cmd', false, (e) => { request = e })

    let error: unknown
    try {
      await hub.interact('foo.cmd', null, { source: 'test:caller' }, 15, () => {
        callbackCount++
      })
    } catch (caught) {
      error = caught
    }
    expect(error).toBeInstanceOf(InteractionTimeoutError)

    hub.publish('foo.result.cmd', 'late', {
      source: 'test:responder',
      interactionId: request!.meta.interactionId,
    })
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(callbackCount).toBe(0)
    expect(hub.subscribers('foo.result.cmd').count).toBe(0)
    capture()
  })
})

describe('EventCenter.interact 参数校验', () => {
  it('name / source / timeout / callback 非法时 reject', async () => {
    const { hub } = setup()

    await expect(hub.interact('', null, { source: 's' }, 100, () => {})).rejects.toThrow(/invalid name/)
    await expect(hub.interact('foo..bar', null, { source: 's' }, 100, () => {})).rejects.toThrow(/invalid name/)
    await expect(hub.interact('foo.cmd', null, { source: '' }, 100, () => {})).rejects.toThrow(/invalid source/)
    await expect(hub.interact('foo.cmd', null, undefined as never, 100, () => {})).rejects.toThrow(/meta is required/)
    await expect(hub.interact('foo.cmd', null, { source: 's' }, 100, undefined as never)).rejects.toThrow(/callback must be a function/)

    for (const timeout of [0, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
      await expect(hub.interact('foo.cmd', null, { source: 's' }, timeout, () => {})).rejects.toThrow(/invalid timeout/)
    }
  })
})
