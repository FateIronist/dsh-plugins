import type { Context } from '@deepseek-ai/cordis'
import { describe, expect, it } from 'vitest'
import { EventCenter, type EventEnvelope } from '@fateironist/dsh-event-center'
import { wake } from '../src/subscription/wake.ts'

interface Harness {
  hub: EventCenter
  ctx: Context
  errors: unknown[]
}

/** 最小 mock ctx：reflect.provide/effect/logger；挂真 EventCenter。 */
function setup(): Harness {
  const errors: unknown[] = []
  const ctx = {
    reflect: { provide: () => {} },
    effect: () => () => {},
    logger: {
      error: (...args: unknown[]) => errors.push(args),
      warn: () => {},
      info: () => {},
      debug: () => {},
    },
  } as unknown as Context
  const hub = new EventCenter(ctx)
  ;(ctx as { eventCenter: EventCenter }).eventCenter = hub
  return { hub, ctx, errors }
}

describe('对外导出 wake', () => {
  it('发 act.wake，收到结果后 resolve；source 为 companion-bot-service', async () => {
    const { ctx, hub } = setup()
    let request: EventEnvelope | undefined
    const unsubscribe = hub.subscribe('companion-bot.act.wake', false, (event) => {
      request = event
      hub.reply(event, {})
    })
    await expect(wake(ctx, {}, [10, 10, 10])).resolves.toBeUndefined()
    unsubscribe()
    expect(request).toBeDefined()
    expect(request!.meta.source).toBe('companion-bot-service')
  })

  it('携带 sessionId 与 model 参数', async () => {
    const { ctx, hub } = setup()
    let request: EventEnvelope | undefined
    const unsubscribe = hub.subscribe('companion-bot.act.wake', false, (event) => {
      request = event
      hub.reply(event, {})
    })
    await wake(ctx, {
      sessionId: 'session-a',
      model: { provider: 'p', model: 'm' },
    }, [10])
    unsubscribe()
    expect(request!.payload).toEqual({
      sessionId: 'session-a',
      model: { provider: 'p', model: 'm' },
    })
  })

  it('结果复用请求 interactionId', async () => {
    const { ctx, hub } = setup()
    let request: EventEnvelope | undefined
    let response: EventEnvelope | undefined
    const unsubscribe = hub.subscribe('companion-bot.act.wake', false, (event) => {
      request = event
      response = hub.reply(event, {})
    })
    await wake(ctx, {}, [10, 10, 10])
    unsubscribe()
    expect(request).toBeDefined()
    expect(response).toBeDefined()
    expect(response!.meta.interactionId).toBe(request!.meta.interactionId)
  })

  it('首轮超时：退避重发，第二轮成功', async () => {
    const { ctx, hub } = setup()
    let attempts = 0
    const unsubscribe = hub.subscribe('companion-bot.act.wake', false, (event) => {
      attempts++
      if (attempts === 2) hub.reply(event, {})
    })
    await expect(wake(ctx, {}, [10, 10, 10])).resolves.toBeUndefined()
    unsubscribe()
    expect(attempts).toBe(2)
  })

  it('3 次均无响应：reject（fail-loud），恰好发 3 次 act.wake', async () => {
    const { ctx, hub, errors } = setup()
    let attempts = 0
    const unsubscribe = hub.subscribe('companion-bot.act.wake', false, () => { attempts++ })
    await expect(wake(ctx, {}, [10, 10, 10])).rejects.toThrow(/wake 超时/)
    unsubscribe()
    expect(attempts).toBe(3)
    expect(errors.length).toBeGreaterThan(0)
  })
})
