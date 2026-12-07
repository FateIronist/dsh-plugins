import type { Context } from '@deepseek-ai/cordis'
import { describe, expect, it } from 'vitest'
import { EventCenter, type EventEnvelope } from '../src/index.ts'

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

describe('EventCenter 广播与前缀', () => {
  it('前缀命中：qq.chat 收 qq.chat 与 qq.chat.private，不串 qq.chatp', () => {
    const { hub } = setup()
    const received: string[] = []
    hub.subscribe('qq.chat', false, (e) => received.push(`broad:${e.name}`))
    hub.subscribe('qq.chat.private', false, (e) => received.push(`exact:${e.name}`))
    hub.subscribe('hardware.sensor', false, (e) => received.push(`other:${e.name}`))

    const event = hub.publish('qq.chat.private', { text: 'hi' }, { source: 'adapter:napcat' })
    expect(received).toEqual(['exact:qq.chat.private', 'broad:qq.chat.private'])
    expect(event.id).toMatch(/^[0-9a-f-]{36}$/)
    expect(event.meta.timestamp).toBeTypeOf('number')
    expect(event.meta.interactionId).toMatch(/^[0-9a-f-]{36}$/)
    expect(event.meta.source).toBe('adapter:napcat')

    received.length = 0
    hub.publish('qq.chatp.x', null, { source: 's' })
    expect(received).toEqual([])
  })

  it('* 订阅接收全部事件', () => {
    const { hub } = setup()
    let count = 0
    hub.subscribe('*', false, () => count++)
    hub.publish('a.b.c', null, { source: 's' })
    hub.publish('x', null, { source: 's' })
    expect(count).toBe(2)
  })

  it('订阅更长 name 不收父事件：qq.chat.private 订阅不收 qq.chat', () => {
    const { hub } = setup()
    let count = 0
    hub.subscribe('qq.chat.private', false, () => count++)
    hub.publish('qq.chat', null, { source: 's' })
    expect(count).toBe(0)
  })

  it('投递顺序：根通配在前，其后为命中节点到根（叶→根）', () => {
    const { hub } = setup()
    const order: string[] = []
    hub.subscribe('qq.chat.private', false, () => order.push('child'))
    hub.subscribe('qq.chat', false, () => order.push('parent'))
    hub.subscribe('*', false, () => order.push('wildcard'))
    hub.publish('qq.chat.private', null, { source: 's' })
    expect(order).toEqual(['wildcard', 'child', 'parent'])
  })
})

describe('EventCenter 订阅句柄', () => {
  it('dispose 幂等，之后不再接收', () => {
    const { hub } = setup()
    let count = 0
    const dispose = hub.subscribe('qq.chat', false, () => count++)
    hub.publish('qq.chat.private', null, { source: 's' })
    dispose()
    dispose()
    hub.publish('qq.chat.private', null, { source: 's' })
    expect(count).toBe(1)
  })

  it('ctx.effect 清理触发退订（模拟插件卸载）', () => {
    const { hub, cleanups } = setup()
    let count = 0
    hub.subscribe('qq.chat', false, () => count++)
    expect(cleanups).toHaveLength(1)
    for (const cleanup of cleanups.splice(0)) cleanup()
    hub.publish('qq.chat.private', null, { source: 's' })
    expect(count).toBe(0)
  })

  it('非法参数抛错', () => {
    const { hub } = setup()
    expect(() => hub.subscribe('', false, () => {})).toThrow(/invalid name/)
    expect(() => hub.subscribe('qq..chat', false, () => {})).toThrow(/invalid name/)
    expect(() => hub.subscribe('qq.chat', 'yes' as never, () => {})).toThrow(/exclusive must be a boolean/)
    expect(() => hub.subscribe('qq.chat', false, 1 as never)).toThrow(/handler must be a function/)
  })
})

describe('EventCenter.subscribers 查询', () => {
  it('返回 name 前缀下的订阅：根通配在前，含本节点与后代，不含祖先', () => {
    const { hub } = setup()
    hub.subscribe('qq', false, () => {})
    hub.subscribe('qq.chat', false, () => {})
    hub.subscribe('qq.chat.private', false, () => {})
    hub.subscribe('qq.notify', false, () => {})
    hub.subscribe('*', false, () => {})

    const result = hub.subscribers('qq.chat')
    expect(result.subscriptions).toEqual([
      { name: '*', exclusive: false },
      { name: 'qq.chat', exclusive: false },
      { name: 'qq.chat.private', exclusive: false },
    ])
    expect(result.count).toBe(3)
  })

  it('name=* 查全部；空结果 count=0', () => {
    const { hub } = setup()
    hub.subscribe('qq.chat', false, () => {})
    hub.subscribe('hardware.sensor', false, () => {})
    const all = hub.subscribers('*')
    expect(all.subscriptions.map((s) => s.name).sort()).toEqual(['hardware.sensor', 'qq.chat'])
    expect(all.count).toBe(2)
    expect(hub.subscribers('nope.none')).toEqual({ subscriptions: [], count: 0 })
  })

  it('列出独占标志与重复 name；退订即时反映', () => {
    const { hub } = setup()
    const disposeA = hub.subscribe('qq.chat', false, () => {})
    hub.subscribe('qq.chat', false, () => {})
    const exclusive = hub.subscribe('hardware.sensor', true, () => {})

    const result = hub.subscribers('*')
    expect(result.count).toBe(3)
    expect(result.subscriptions.filter((s) => s.name === 'qq.chat')).toHaveLength(2)
    expect(result.subscriptions).toContainEqual({ name: 'hardware.sensor', exclusive: true })

    disposeA()
    exclusive()
    expect(hub.subscribers('qq.chat').count).toBe(1)
    expect(hub.subscribers('hardware.sensor').count).toBe(0)
  })

  it('非法 name 抛错', () => {
    const { hub } = setup()
    expect(() => hub.subscribers('qq.chat.')).toThrow(/invalid name/)
  })
})

describe('EventCenter 独占', () => {
  it('父节点独占后，子树新订阅全部拒绝；退订后释放', () => {
    const { hub } = setup()
    const dispose = hub.subscribe('qq.chat', true, () => {})
    expect(() => hub.subscribe('qq.chat.private', false, () => {})).toThrow(/exclusive subscription "qq\.chat"/)
    expect(() => hub.subscribe('qq.chat', false, () => {})).toThrow(/conflicts/)
    dispose()
    expect(() => hub.subscribe('qq.chat.private', false, () => {})).not.toThrow()
  })

  it('子树已有回调时无法独占；子节点独占后父节点无法独占', () => {
    const { hub } = setup()
    hub.subscribe('qq.chat.private', false, () => {})
    expect(() => hub.subscribe('qq.chat', true, () => {})).toThrow(/subtree/)

    const { hub: hub2 } = setup()
    hub2.subscribe('qq.chat.private', true, () => {})
    expect(() => hub2.subscribe('qq.chat', true, () => {})).toThrow(/subtree/)
    // 父节点普通订阅不受子节点独占影响
    expect(() => hub2.subscribe('qq.chat', false, () => {})).not.toThrow()
  })

  it('* 独占锁整个 name 空间；普通 * 订阅不阻止 name 独占', () => {
    const { hub } = setup()
    hub.subscribe('qq.chat', false, () => {})
    expect(() => hub.subscribe('*', true, () => {})).toThrow(/existing subscriptions/)

    const { hub: hub2 } = setup()
    const dispose = hub2.subscribe('*', true, () => {})
    expect(() => hub2.subscribe('qq.chat', false, () => {})).toThrow(/exclusive "\*"/)
    expect(() => hub2.subscribe('*', false, () => {})).toThrow(/conflicts/)
    dispose()
    expect(() => hub2.subscribe('qq.chat', false, () => {})).not.toThrow()

    const { hub: hub3 } = setup()
    hub3.subscribe('*', false, () => {})
    expect(() => hub3.subscribe('qq.chat', true, () => {})).not.toThrow()
  })

  it('独占订阅仍正常收事件，* 普通订阅也能收到', () => {
    const { hub } = setup()
    let count = 0
    hub.subscribe('*', false, () => count++)
    hub.subscribe('qq.chat', true, () => count++)
    hub.publish('qq.chat.private', null, { source: 's' })
    expect(count).toBe(2)
  })
})

describe('EventCenter 投递重入', () => {
  it('投递中退订同一节点的其他订阅：快照内仍收本次，之后不再收', () => {
    const { hub } = setup()
    const seen: string[] = []
    let disposeB: () => void
    hub.subscribe('qq.chat', false, () => {
      seen.push('a')
      disposeB()
    })
    disposeB = hub.subscribe('qq.chat', false, () => seen.push('b'))

    hub.publish('qq.chat.x', null, { source: 's' })
    expect(seen).toEqual(['a', 'b'])
    hub.publish('qq.chat.x', null, { source: 's' })
    expect(seen).toEqual(['a', 'b', 'a'])
  })

  it('投递中新订阅不收本次事件，下一次开始收', () => {
    const { hub } = setup()
    let late = 0
    let lateDispose: (() => void) | undefined
    hub.subscribe('qq.chat', false, () => {
      if (!lateDispose) lateDispose = hub.subscribe('qq.chat', false, () => late++)
    })

    hub.publish('qq.chat.x', null, { source: 's' })
    expect(late).toBe(0)
    hub.publish('qq.chat.x', null, { source: 's' })
    expect(late).toBe(1)
    lateDispose?.()
  })

  it('* 回调中新建 name 订阅，不收当前事件', () => {
    const { hub } = setup()
    let late = 0
    let lateDispose: (() => void) | undefined
    hub.subscribe('*', false, () => {
      if (!lateDispose) lateDispose = hub.subscribe('qq.chat', false, () => late++)
    })
    hub.publish('qq.chat.x', null, { source: 's' })
    expect(late).toBe(0)
    hub.publish('qq.chat.x', null, { source: 's' })
    expect(late).toBe(1)
    lateDispose?.()
  })
})

describe('EventCenter 回调异常隔离', () => {
  it('同步抛错不影响其他订阅者，记 error 日志', () => {
    const { hub, errors } = setup()
    const received: string[] = []
    hub.subscribe('qq.chat', false, () => {
      throw new Error('boom')
    })
    hub.subscribe('qq.chat', false, () => received.push('second'))

    hub.publish('qq.chat.private', null, { source: 's' })
    expect(received).toEqual(['second'])
    expect(errors).toHaveLength(1)
  })

  it('Promise reject 被捕获，不等待', async () => {
    const { hub, errors } = setup()
    let received = false
    hub.subscribe('qq.chat', false, async () => {
      await Promise.resolve()
      received = true
    })
    hub.subscribe('qq.chat', false, async () => {
      throw new Error('async-boom')
    })

    hub.publish('qq.chat.private', null, { source: 's' })
    await new Promise((resolve) => setImmediate(resolve))
    expect(received).toBe(true)
    expect(errors).toHaveLength(1)
  })
})

describe('EventCenter.reply', () => {
  it('复用 interactionId，发布到结果名，source 取原事件前缀', () => {
    const { hub } = setup()
    const received: EventEnvelope[] = []
    hub.subscribe('foo.result.cmd', false, (event) => received.push(event))
    const request = hub.publish('foo.cmd', { n: 1 }, { source: 'caller' })
    const response = hub.reply(request, { ok: true })

    expect(response.name).toBe('foo.result.cmd')
    expect(response.meta.interactionId).toBe(request.meta.interactionId)
    expect(response.meta.source).toBe('foo')
    expect(response.payload).toEqual({ ok: true })
    expect(received).toHaveLength(1)
    expect(received[0]).toBe(response)
  })

  it('单段 name：结果名为 <name>.result', () => {
    const { hub } = setup()
    const request = hub.publish('foo', null, { source: 'caller' })
    const response = hub.reply(request, 'pong')
    expect(response.name).toBe('foo.result')
    expect(response.meta.interactionId).toBe(request.meta.interactionId)
    expect(response.meta.source).toBe('foo')
  })
})

describe('EventCenter.publish 入参', () => {
  it('返回完整信封，meta.source 来自入参', () => {
    const { hub } = setup()
    const event = hub.publish('qq.chat', { n: 1 }, { source: 'test:publisher' })
    expect(event.name).toBe('qq.chat')
    expect(event.payload).toEqual({ n: 1 })
    expect(event.meta.source).toBe('test:publisher')
  })

  it('name / meta / source 非法抛错', () => {
    const { hub } = setup()
    expect(() => hub.publish('qq.chat.', null, { source: 's' })).toThrow(/invalid name/)
    expect(() => hub.publish('qq.chat', null, undefined as never)).toThrow(/meta is required/)
    expect(() => hub.publish('qq.chat', null, {} as never)).toThrow(/invalid source/)
  })
})
