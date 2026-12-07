import { describe, expect, it } from 'vitest'
import { runAfter, runBeforeQueue, sortFilters, type ApiFilter, type QueueMember } from '../../src/api-engine/filter-chain.ts'

function member(): QueueMember {
  return {
    action: 'send_group_msg',
    params: {},
    args: {},
    delay: 0,
    isTyping: false,
    timeoutTime: 0,
    resolve: () => {},
  }
}

function named(name: string, priority?: number): ApiFilter {
  return { name, priority }
}

describe('filter-chain 优先级编排', () => {
  it('默认 100；大者靠后；同级保持注册序（稳定排序）', () => {
    const sorted = sortFilters([
      named('a', 100),
      named('b', 50),
      named('c', 200),
      named('d'),
      named('e', 50),
    ])
    expect(sorted.map((f) => f.name)).toEqual(['b', 'e', 'a', 'd', 'c'])
  })

  it('beforeQueue 可拦截：短路返回，后续 filter 不再执行', () => {
    const calls: string[] = []
    const filters: ApiFilter[] = [
      { name: 'first', beforeQueue: () => { calls.push('first') } },
      {
        name: 'gate',
        beforeQueue: () => {
          calls.push('gate')
          return { intercepted: true, result: { ok: false, error: 'blocked' } }
        },
      },
      { name: 'never', beforeQueue: () => { calls.push('never') } },
    ]
    const outcome = runBeforeQueue(filters, member())
    expect(outcome?.result).toEqual({ ok: false, error: 'blocked' })
    expect(calls).toEqual(['first', 'gate'])
  })

  it('after 逆序执行', () => {
    const calls: string[] = []
    const filters: ApiFilter[] = [
      { name: 'x1', after: () => { calls.push('x1') } },
      { name: 'x2', after: () => { calls.push('x2') } },
      { name: 'x3', after: () => { calls.push('x3') } },
    ]
    runAfter(filters, member(), {})
    expect(calls).toEqual(['x3', 'x2', 'x1'])
  })
})
