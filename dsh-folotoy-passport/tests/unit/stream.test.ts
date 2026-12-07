import { describe, expect, it, vi } from 'vitest'
import type { LogMethods } from '@fateironist/dsh-base'
import type { LocalizeStore } from '../../src/ws-server/localize.ts'
import { createStreamManager, type PushDelivery } from '../../src/ws-server/stream.ts'

const log = { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} } as unknown as LogMethods

function setup() {
  const frames: Array<Record<string, unknown>> = []
  const pushes: PushDelivery[] = []
  const localize: LocalizeStore = {
    store: vi.fn(async () => '/localized/file.bin'),
    storeFromPath: vi.fn(async () => '/localized/voice.wav'),
  }
  const streams = createStreamManager({
    localize,
    log,
    requestTimeoutMs: () => 1000,
    onPush: (delivery) => { pushes.push(delivery) },
  })
  const send = (frame: unknown) => { frames.push(frame as Record<string, unknown>) }
  return { streams, frames, pushes, localize, send }
}

describe('pull 流', () => {
  it('非流式 json 一次返回', async () => {
    const { streams, frames, send } = setup()
    const promise = streams.request('m1', 'demo', {}, send)
    const reqId = frames[0]?.['reqId'] as string
    streams.onPullResponse('m1', {
      reqId,
      mode: 'pull',
      ok: true,
      streamable: false,
      kind: 'json',
      data: '{"a":1}',
    }, send)
    await expect(promise).resolves.toEqual({ a: 1 })
  })

  it('streamable json 被拒绝（JSON 只走分页）', async () => {
    const { streams, frames, send } = setup()
    const promise = streams.request('m1', 'demo', {}, send)
    const reqId = frames[0]?.['reqId'] as string

    streams.onPullResponse('m1', {
      reqId,
      mode: 'pull',
      ok: true,
      streamable: true,
      kind: 'json',
      size: 7,
      chunks: 2,
      seq: 0,
      data: '{"a":',
    }, send)
    await expect(promise).rejects.toThrow(/json streaming unsupported/)
  })

  it('硬件 ok:false 直接 reject', async () => {
    const { streams, frames, send } = setup()
    const promise = streams.request('m1', 'demo', {}, send)
    const reqId = frames[0]?.['reqId'] as string
    streams.onPullResponse('m1', {
      reqId,
      mode: 'pull',
      ok: false,
      error: { message: 'boom' },
    }, send)
    await expect(promise).rejects.toThrow('boom')
  })
})

describe('push 流', () => {
  it('小包单帧 ACK 并交付', async () => {
    const { streams, frames, pushes, send } = setup()
    streams.onPushFrame('m1', {
      reqId: 'p1',
      mode: 'push',
      name: 'folotoy-passport.button.press',
      payload: { button: 'ok' },
    }, send)
    expect(frames).toContainEqual({ reqId: 'p1', mode: 'push', ok: true })
    expect(pushes[0]).toMatchObject({
      mac: 'm1',
      name: 'folotoy-passport.button.press',
      value: { button: 'ok' },
    })
  })

  it('file push 不支持 base64，直接拒绝', () => {
    const { streams, frames, pushes, send } = setup()
    streams.onPushFrame('m1', {
      reqId: 'p2',
      mode: 'push',
      name: 'folotoy-passport.file.push',
      streamable: true,
      kind: 'file',
      payload: { filename: 'voice.wav' },
      size: 3,
      chunks: 2,
      seq: 0,
      data: 'YWI=',
    }, send)
    expect(frames).toContainEqual({
      reqId: 'p2',
      mode: 'push',
      ok: false,
      seq: 0,
      error: { message: 'file push must use binary stream' },
    })
    expect(pushes).toHaveLength(0)
  })

  it('seq 跳号回 ok:false', async () => {
    const { streams, frames, send } = setup()
    streams.onPushFrame('m1', {
      reqId: 'p3',
      mode: 'push',
      name: 'x',
      streamable: true,
      kind: 'json',
      size: 2,
      chunks: 2,
      seq: 0,
      data: '{',
    }, send)
    streams.onPushFrame('m1', {
      reqId: 'p3',
      mode: 'push',
      streamable: true,
      kind: 'json',
      size: 2,
      chunks: 2,
      seq: 2,
      data: '}',
    }, send)
    expect(frames.at(-1)).toMatchObject({ reqId: 'p3', mode: 'push', ok: false })
  })
})

describe('断线清理', () => {
  it('onDisconnect 让未完成 pull reject', async () => {
    const { streams, frames, send } = setup()
    const promise = streams.request('m1', 'demo', {}, send)
    expect(frames).toHaveLength(1)
    streams.onDisconnect('m1')
    await expect(promise).rejects.toThrow('connection closed')
  })
})
