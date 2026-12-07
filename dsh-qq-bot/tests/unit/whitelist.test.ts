import { describe, expect, it } from 'vitest'
import { adjudicate } from '../../src/engine/whitelist.ts'

const empty = { private: [], group: [] }

describe('whitelist adjudicate', () => {
  it('空数组 = 全允许（默认全允许）', () => {
    expect(adjudicate('c2c', 'u1', undefined, empty).accept).toBe(true)
    expect(adjudicate('group', 'u1', 'g1', empty).accept).toBe(true)
  })

  it('私聊按 senderId 命中放行、未命中截断', () => {
    const wl = { private: ['u1'], group: [] }
    expect(adjudicate('c2c', 'u1', undefined, wl)).toEqual({ accept: true, reason: 'passed' })
    expect(adjudicate('c2c', 'u2', undefined, wl)).toEqual({ accept: false, reason: 'whitelist' })
  })

  it('群聊按 groupOpenid 命中放行、未命中截断', () => {
    const wl = { private: [], group: ['g1'] }
    expect(adjudicate('group', 'u1', 'g1', wl).accept).toBe(true)
    expect(adjudicate('group', 'u1', 'g2', wl).accept).toBe(false)
  })

  it('群聊缺 groupOpenid 且白名单非空 → 截断', () => {
    expect(adjudicate('group', 'u1', undefined, { private: [], group: ['g1'] }).accept).toBe(false)
  })

  it('guild/dm 不在设计口径内，直通', () => {
    expect(adjudicate('guild', 'u1', undefined, { private: ['u1'], group: [] })).toEqual({ accept: true, reason: 'unscoped' })
    expect(adjudicate('dm', 'u1', undefined, { private: [], group: [] })).toEqual({ accept: true, reason: 'unscoped' })
  })
})
