import { describe, expect, it } from 'vitest'
import { adjudicate, segmentsOf } from '../../src/ws-engine/receive.ts'

const OPEN = { private: [] as string[], group: [] as string[] }

describe('接收标准化 adjudicate', () => {
  it('非消息事件丢弃', () => {
    expect(adjudicate({ post_type: 'notice' }, OPEN)).toMatchObject({ accept: false, reason: 'not-message' })
    expect(adjudicate({ post_type: 'meta_event' }, OPEN)).toMatchObject({ accept: false, reason: 'not-message' })
  })

  it('self_id 自消息屏蔽（数字与字符串混比）', () => {
    expect(adjudicate({ post_type: 'message', self_id: 100, user_id: 100 }, OPEN))
      .toMatchObject({ accept: false, reason: 'self-message' })
    expect(adjudicate({ post_type: 'message', self_id: '100', user_id: 100 }, OPEN))
      .toMatchObject({ accept: false, reason: 'self-message' })
  })

  it('自消息屏蔽以 sender.user_id 为准（设计口径），顶层 user_id 兜底', () => {
    expect(adjudicate({ post_type: 'message', self_id: 100, user_id: 999, sender: { user_id: 100 } }, OPEN))
      .toMatchObject({ accept: false, reason: 'self-message' })
    expect(adjudicate({ post_type: 'message', self_id: 100, user_id: 999, sender: {} }, OPEN))
      .toMatchObject({ accept: true, reason: 'passed' })
  })

  it('缺 self_id 放行（不阻塞消息流）', () => {
    expect(adjudicate({ post_type: 'message', user_id: 200 }, OPEN))
      .toMatchObject({ accept: true, reason: 'passed' })
  })

  it('白名单空数组 = 全允许（默认）', () => {
    expect(adjudicate({ post_type: 'message', self_id: 1, user_id: 999 }, OPEN).accept).toBe(true)
    expect(adjudicate({ post_type: 'message', self_id: 1, message_type: 'group', group_id: 888 }, OPEN).accept).toBe(true)
  })

  it('私聊按发送者、群聊按群号过滤（仅 message_type 明确时查白名单）', () => {
    const wl = { private: ['100'], group: ['200'] }
    expect(adjudicate({ post_type: 'message', self_id: 1, user_id: 100 }, wl).accept).toBe(true)
    expect(adjudicate({ post_type: 'message', self_id: 1, message_type: 'private', user_id: 999 }, wl))
      .toMatchObject({ accept: false, reason: 'whitelist' })
    expect(adjudicate({ post_type: 'message', self_id: 1, message_type: 'group', group_id: 200 }, wl).accept).toBe(true)
    expect(adjudicate({ post_type: 'message', self_id: 1, message_type: 'group', group_id: 300 }, wl))
      .toMatchObject({ accept: false, reason: 'whitelist' })
  })

  it('message_type 缺省（非私非群）不查白名单，放行', () => {
    expect(adjudicate({ post_type: 'message', self_id: 1, user_id: 5 }, { private: ['9'], group: [] }).accept).toBe(true)
  })
})

describe('segmentsOf', () => {
  it('段数组原样；字符串包单 text 段；其他为空', () => {
    const segs = [{ type: 'text', data: { text: 'a' } }]
    expect(segmentsOf({ message: segs })).toBe(segs)
    expect(segmentsOf({ message: 'hi' })).toEqual([{ type: 'text', data: { text: 'hi' } }])
    expect(segmentsOf({ message: undefined })).toEqual([])
  })
})
