import { describe, expect, it } from 'vitest'
import { createEvent, isValidName } from '../src/event.ts'

describe('isValidName', () => {
  it('合法 name', () => {
    for (const n of ['qq.chat.private', 'qq', '*', 'a.b.c.d']) {
      expect(isValidName(n)).toBe(true)
    }
  })

  it('非法 name：空串、空段、空尾段、空首段', () => {
    for (const n of ['', 'qq..chat', 'qq.chat.', '.qq', '.', '..']) {
      expect(isValidName(n)).toBe(false)
    }
  })

  it('`*` 只允许作为完整 name，段内出现即非法', () => {
    for (const n of ['a.*', '*.a', 'a*b', 'a.*.b']) {
      expect(isValidName(n)).toBe(false)
    }
    expect(isValidName('*')).toBe(true)
  })

  it('非字符串非法', () => {
    expect(isValidName(undefined)).toBe(false)
    expect(isValidName(null)).toBe(false)
    expect(isValidName(123)).toBe(false)
  })
})

describe('createEvent', () => {
  it('补全 id / timestamp / interactionId，source 进 meta', () => {
    const event = createEvent('qq.chat.private', { text: 'hi' }, { source: 'adapter:napcat' })
    expect(event.id).toMatch(/^[0-9a-f-]{36}$/)
    expect(event.meta.timestamp).toBeTypeOf('number')
    expect(event.meta.interactionId).toMatch(/^[0-9a-f-]{36}$/)
    expect(event.meta.source).toBe('adapter:napcat')
    expect(event.name).toBe('qq.chat.private')
    expect(event.payload).toEqual({ text: 'hi' })
    expect(Object.keys(event).sort()).toEqual(['id', 'meta', 'name', 'payload'])
    expect('resname' in event).toBe(false)
    expect('group' in event.meta).toBe(false)
  })

  it('显式 timestamp / interactionId 被保留（回复透传）', () => {
    const event = createEvent('hardware.sensor', null, {
      source: 'adapter:hw',
      timestamp: 123,
      interactionId: 'req-1',
      floor: 2,
    })
    expect(event.meta.timestamp).toBe(123)
    expect(event.meta.interactionId).toBe('req-1')
    expect(event.meta.floor).toBe(2)
  })

  it('每次生成不同 id 与 interactionId', () => {
    const a = createEvent('a', 1, { source: 's' })
    const b = createEvent('a', 1, { source: 's' })
    expect(a.id).not.toBe(b.id)
    expect(a.meta.interactionId).not.toBe(b.meta.interactionId)
  })

  it('非法 name 抛错', () => {
    expect(() => createEvent('qq.chat.', null, { source: 's' })).toThrow(/invalid name/)
    expect(() => createEvent('', null, { source: 's' })).toThrow(/invalid name/)
  })

  it('meta 缺失 / source 缺失或非法抛错', () => {
    expect(() => createEvent('qq.chat', null, undefined as never)).toThrow(/meta is required/)
    expect(() => createEvent('qq.chat', null, {} as never)).toThrow(/invalid source/)
    expect(() => createEvent('qq.chat', null, { source: '' })).toThrow(/invalid source/)
    expect(() => createEvent('qq.chat', null, { source: 'a..b' })).toThrow(/invalid source/)
  })
})
