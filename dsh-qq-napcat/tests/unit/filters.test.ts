import { describe, expect, it } from 'vitest'
import type { LogMethods } from '@fateironist/dsh-base'
import { createDefaultFilters, createRiskFilter, createTimeoutFilter, type FilterDeps } from '../../src/api-engine/filters.ts'
import type { QueueMember } from '../../src/api-engine/filter-chain.ts'

const silentLog = (): LogMethods => ({ error() {}, warn() {}, info() {}, debug() {} })

function deps(overrides: Partial<FilterDeps<QueueMember>> = {}): FilterDeps<QueueMember> {
  return {
    log: silentLog(),
    readRisk: () => ({ baseMs: 500, perCharMs: 50, jitterMs: 0, maxDelayMs: 10000 }),
    readTimeout: () => ({ budgetMs: 60000 }),
    random: () => 0,
    ...overrides,
  }
}

function member(action: string, params: Record<string, unknown> = {}): QueueMember {
  return { action, params, args: {}, delay: 0, isTyping: false, timeoutTime: 0, resolve: () => {} }
}

describe('timeout filter', () => {
  it('beforeQueue 写入 timeoutTime = 此刻 + budgetMs', () => {
    const before = Date.now()
    const m = member('send_group_msg')
    createTimeoutFilter(deps()).beforeQueue?.(m)
    expect(m.timeoutTime).toBeGreaterThanOrEqual(before + 60000)
    expect(m.timeoutTime).toBeLessThanOrEqual(Date.now() + 60000)
  })
})

describe('risk filter', () => {
  it('文本类：base + perChar×字数 + 随机', () => {
    const m = member('send_group_msg', { message: 'abcde' })
    createRiskFilter(deps()).beforeQueue?.(m)
    expect(m.delay).toBe(500 + 50 * 5)
    expect(m.isTyping).toBe(false)
  })

  it('私聊文本：isTyping = true', () => {
    const m = member('send_private_msg', { user_id: 123, message: 'hi' })
    createRiskFilter(deps()).beforeQueue?.(m)
    expect(m.isTyping).toBe(true)
  })

  it('非文本类：base + 随机，无 perChar', () => {
    const m = member('get_group_list')
    createRiskFilter(deps({ random: () => 0.5 })).beforeQueue?.(m) // jitter=0 → 随机恒 0
    expect(m.delay).toBe(500)
  })

  it('超出 maxDelayMs 取配置上限', () => {
    const m = member('send_group_msg', { message: 'x'.repeat(1000) })
    createRiskFilter(deps({ readRisk: () => ({ baseMs: 500, perCharMs: 50, jitterMs: 0, maxDelayMs: 3000 }) })).beforeQueue?.(m)
    expect(m.delay).toBe(3000)
  })

  it('jitter 走 random 注入（区间 [0, jitterMs] 闭区间）', () => {
    const m = member('get_group_list')
    createRiskFilter(deps({ random: () => 0 })).beforeQueue?.(m) // floor(0*(0+1))=0
    expect(m.delay).toBe(500)
    const m2 = member('get_group_list')
    createRiskFilter({ ...deps(), readRisk: () => ({ baseMs: 500, perCharMs: 50, jitterMs: 300, maxDelayMs: 10000 }), random: () => 0.5 }).beforeQueue?.(m2)
    expect(m2.delay).toBe(500 + Math.floor(0.5 * (300 + 1)))
  })
})

describe('默认三 filter 注册序', () => {
  it('timeout → risk → log（全 priority 100 按注册序）', () => {
    expect(createDefaultFilters(deps()).map((f) => f.name)).toEqual(['timeout', 'risk', 'log'])
  })
})
