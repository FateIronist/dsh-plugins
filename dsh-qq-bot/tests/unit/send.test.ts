import { describe, expect, it, vi } from 'vitest'
import { ApiError, type QQBot } from '@tencent-connect/qqbot-nodejs'
import { dispatchSend, type SendArgs } from '../../src/engine/send.ts'

function fakeBot() {
  const stream = {
    update: vi.fn(async () => {}),
    complete: vi.fn(async () => ({ id: 'm8', timestamp: 0 })),
  }
  const bot = {
    sendText: vi.fn(async () => ({ id: 'm1', timestamp: 0 })),
    sendMarkdown: vi.fn(async () => ({ id: 'm2', timestamp: 0 })),
    sendTextWithKeyboard: vi.fn(async () => ({ id: 'm3', timestamp: 0 })),
    sendImage: vi.fn(async () => ({ upload: {}, message: { id: 'm4', timestamp: 0 } })),
    sendVoice: vi.fn(async () => ({ upload: {}, message: { id: 'm5', timestamp: 0 } })),
    sendVideo: vi.fn(async () => ({ upload: {}, message: { id: 'm6', timestamp: 0 } })),
    sendFile: vi.fn(async () => ({ upload: {}, message: { id: 'm7', timestamp: 0 } })),
    openStream: vi.fn(() => stream),
  }
  return { bot, stream }
}

const target = { scope: 'c2c' as const, id: 'u1', msgId: 'in1' }

describe('dispatchSend', () => {
  it('text → sendText，reply 带 msgId', async () => {
    const { bot } = fakeBot()
    const result = await dispatchSend(bot as unknown as QQBot, { target, type: 'text', content: 'hi' })
    expect(result).toEqual({ ok: true, messageId: 'm1' })
    expect(bot.sendText).toHaveBeenCalledWith({ scope: 'c2c', targetId: 'u1', msgId: 'in1' }, 'hi')
  })

  it('无 msgId 的主动推送不带 msgId 字段', async () => {
    const { bot } = fakeBot()
    await dispatchSend(bot as unknown as QQBot, { target: { scope: 'group', id: 'g1' }, type: 'text', content: 'push' })
    expect(bot.sendText).toHaveBeenCalledWith({ scope: 'group', targetId: 'g1' }, 'push')
  })

  it('markdown 透传 keyboard', async () => {
    const { bot } = fakeBot()
    const keyboard = { content: { rows: [] } }
    await dispatchSend(bot as unknown as QQBot, { target, type: 'markdown', content: '# hi', keyboard })
    expect(bot.sendMarkdown).toHaveBeenCalledWith(
      { scope: 'c2c', targetId: 'u1', msgId: 'in1' },
      '# hi',
      { keyboard },
    )
  })

  it('keyboard 缺 keyboard → 失败且不调用发送', async () => {
    const { bot } = fakeBot()
    const result = await dispatchSend(bot as unknown as QQBot, { target, type: 'keyboard', content: 'x' })
    expect(result.ok).toBe(false)
    expect(bot.sendTextWithKeyboard).not.toHaveBeenCalled()
  })

  it('image 用 localPath 源并带 caption', async () => {
    const { bot } = fakeBot()
    const result = await dispatchSend(bot as unknown as QQBot, {
      target,
      type: 'image',
      content: '图',
      media: { localPath: '/tmp/a.png' },
    })
    expect(result).toEqual({ ok: true, messageId: 'm4' })
    expect(bot.sendImage).toHaveBeenCalledWith(
      { scope: 'c2c', targetId: 'u1', msgId: 'in1' },
      { localPath: '/tmp/a.png' },
      { content: '图' },
    )
  })

  it('media 缺源 → 失败且不调用发送', async () => {
    const { bot } = fakeBot()
    const result = await dispatchSend(bot as unknown as QQBot, { target, type: 'file' })
    expect(result.ok).toBe(false)
    expect(bot.sendFile).not.toHaveBeenCalled()
  })

  it('file 透传 fileName 与 caption', async () => {
    const { bot } = fakeBot()
    const result = await dispatchSend(bot as unknown as QQBot, {
      target,
      type: 'file',
      content: '附件',
      media: { url: 'https://a.b/f.pdf', fileName: 'f.pdf' },
    })
    expect(result).toEqual({ ok: true, messageId: 'm7' })
    expect(bot.sendFile).toHaveBeenCalledWith(
      { scope: 'c2c', targetId: 'u1', msgId: 'in1' },
      { url: 'https://a.b/f.pdf' },
      { fileName: 'f.pdf', content: '附件' },
    )
  })

  it('stream 缺 msgId → 失败且不开流', async () => {
    const { bot } = fakeBot()
    const result = await dispatchSend(bot as unknown as QQBot, {
      target: { scope: 'c2c', id: 'u1' },
      type: 'stream',
      content: 'hi',
    })
    expect(result.ok).toBe(false)
    expect(bot.openStream).not.toHaveBeenCalled()
  })

  it('stream 单次开流 → update → complete', async () => {
    const { bot, stream } = fakeBot()
    const result = await dispatchSend(bot as unknown as QQBot, { target, type: 'stream', content: '全文' })
    expect(result).toEqual({ ok: true, messageId: 'm8' })
    expect(bot.openStream).toHaveBeenCalledWith({ target: { scope: 'c2c', targetId: 'u1', msgId: 'in1' } })
    expect(stream.update).toHaveBeenCalledWith('全文')
    expect(stream.complete).toHaveBeenCalledTimes(1)
  })

  it('ApiError 映射 httpStatus/bizCode 并透传 Agent', async () => {
    const { bot } = fakeBot()
    bot.sendFile.mockRejectedValueOnce(new ApiError('no permission', 403, '/v2/msg', 40001))
    const result = await dispatchSend(bot as unknown as QQBot, {
      target,
      type: 'file',
      media: { localPath: '/tmp/f.pdf' },
    })
    expect(result).toEqual({ ok: false, error: 'no permission', httpStatus: 403, bizCode: 40001 })
  })

  it('未知 type 结构化失败', async () => {
    const { bot } = fakeBot()
    const result = await dispatchSend(bot as unknown as QQBot, { target, type: 'bogus' as SendArgs['type'] })
    expect(result.ok).toBe(false)
  })
})
