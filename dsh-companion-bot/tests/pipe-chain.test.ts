import { describe, expect, it } from 'vitest'
import type { EventEnvelope } from '@fateironist/dsh-event-center'
import { CompanionBotPipes, DEFAULT_PIPE_PRIORITY, END_PRIORITY } from '../src/subscription/pipe-chain.ts'

const evt = (name: string): EventEnvelope => ({
  id: 'id-1',
  name,
  payload: {},
  meta: { timestamp: 0, interactionId: 'interaction-1', source: 'test' },
})

const probe = (label: string, order: string[]) => ({
  name: label,
  factory: (downstream: { process(e: EventEnvelope): void; dispose(): void }) => ({
    name: label,
    process(e: EventEnvelope) {
      order.push(label)
      downstream.process(e)
    },
    dispose() {},
  }),
})

describe('CompanionBotPipes', () => {
  // register/build 不触碰 cordis ctx，绕过 Service 构造直接起实例（类字段需显式初始化）
  const fresh = (): CompanionBotPipes =>
    Object.assign(Object.create(CompanionBotPipes.prototype), { entries: [], seq: 0 })

  it('同名 pipe 重复注册抛错', () => {
    const pipes = fresh()
    pipes.register('dup', (d) => d)
    expect(() => pipes.register('dup', (d) => d)).toThrow(/already registered/)
  })

  it('priority 升序、同 priority 按注册顺序；end 恒链尾', () => {
    const order: string[] = []
    const pipes = fresh()
    pipes.register('a-100', probe('a-100', order).factory, 100)
    pipes.register('b-050', probe('b-050', order).factory, 50)
    pipes.register('c-100', probe('c-100', order).factory, 100)

    const chain = pipes.build([
      { name: 'end', priority: END_PRIORITY, factory: probe('end', order).factory },
    ])
    chain.process(evt('companion-bot.agent'))
    expect(order).toEqual(['b-050', 'a-100', 'c-100', 'end'])
  })

  it('默认 priority 100', () => {
    const order: string[] = []
    const pipes = fresh()
    pipes.register('default-pri', probe('default-pri', order).factory)
    const chain = pipes.build([
      { name: 'end', priority: END_PRIORITY, factory: probe('end', order).factory },
    ])
    chain.process(evt('companion-bot.agent'))
    expect(order[0]).toBe('default-pri')
  })

  it('dispose 拆除全部 pipe', () => {
    const disposed: string[] = []
    const pipes = fresh()
    pipes.register('x', (d) => ({ name: 'x', process: (e) => d.process(e), dispose: () => disposed.push('x') }), DEFAULT_PIPE_PRIORITY)
    const chain = pipes.build([
      { name: 'end', priority: END_PRIORITY, factory: () => ({ name: 'end', process: () => {}, dispose: () => disposed.push('end') }) },
    ])
    chain.dispose()
    expect(disposed.sort()).toEqual(['end', 'x'])
  })
})
