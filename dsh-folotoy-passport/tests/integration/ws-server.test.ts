import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { EventCenter } from '@fateironist/dsh-event-center'
import { EventCenterClientTransport } from '@fateironist/dsh-touchpoint'
import { Role, type JsonValue, type Message } from '@fateironist/dsh-touchpoint/server'
import { WebSocket } from 'ws'
import type { LogMethods } from '@fateironist/dsh-base'
import type { FolotoyPassportConfig } from '../../src/conf.ts'
import { createRegistry } from '../../src/ws-server/registry.ts'
import { createLocalizeStore } from '../../src/ws-server/localize.ts'
import { createStreamManager } from '../../src/ws-server/stream.ts'
import { createDispatcher } from '../../src/ws-server/dispatch.ts'
import { startServer, stopServer } from '../../src/ws-server/server.ts'
import { createFolotoyTouchpointServer, type FolotoyTouchpointServer } from '../../src/touchpoint/server.ts'
import { decodeBinaryFileFrame, encodeBinaryFileFrame } from '../../src/ws-server/protocol.ts'

const PORT = 47219
const MAC = 'AA:BB:CC:DD:EE:99'
const CLIENT_ID = 'c1'
const log = { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} } as unknown as LogMethods

interface Harness {
  delivered: Message[]
  transport: EventCenterClientTransport
  touchpoint: FolotoyTouchpointServer
  handles: ReturnType<typeof startServer>
  hw: WebSocket
  root: string
  cleanup: () => void
}

async function setup(): Promise<Harness> {
  const ctx = {
    reflect: { provide: () => {} },
    effect: (fn: () => (() => void) | void) => {
      fn()
      return () => {}
    },
    logger: { error: () => {}, warn: () => {}, info: () => {}, debug: () => {} },
  } as unknown as Context
  const hub = new EventCenter(ctx)
  ;(ctx as { eventCenter: EventCenter }).eventCenter = hub

  const root = mkdtempSync(join(tmpdir(), 'folotoy-int-'))
  const config = {
    wsServer: { host: '127.0.0.1', port: PORT, token: '' },
    req: { timeoutMs: 3000 },
    localize: { retentionDays: 7 },
    touchpoint: { clientId: CLIENT_ID, requestTimeoutMs: 3000 },
  } as unknown as FolotoyPassportConfig
  const registry = createRegistry(log)
  const localize = createLocalizeStore(root, () => 7, log)
  const delivered: Message[] = []
  const transport = new EventCenterClientTransport(ctx, { clientId: CLIENT_ID, requestTimeoutMs: 3000 })
  transport.bind({
    on_request: async (msg) => ({
      mode: 'req',
      target: Role.fromInfo(msg.source.toInfo()),
      source: Role.fromInfo({ identity: 'Client', meta: { id: CLIENT_ID } }),
      capacity_name: msg.capacity_name,
      error: { code: 'unsupported', message: 'client side not implemented in test' },
    }),
    on_notification: (msg) => { delivered.push(msg) },
  })
  transport.start()

  let touchpoint: FolotoyTouchpointServer
  const forward = (delivery: { mac: string, name: string, value: unknown, kind?: string }): void => {
    const action = delivery.name.startsWith('folotoy-passport.')
      ? delivery.name.slice('folotoy-passport.'.length)
      : delivery.name
    const meta: Record<string, unknown> = {}
    if (delivery.kind === 'file' && typeof delivery.value === 'object' && delivery.value !== null) {
      const url = (delivery.value as Record<string, unknown>)['url']
      if (typeof url === 'string') meta['url'] = url
    }
    touchpoint.notifyMessage(delivery.mac, action, { hw: delivery.value, meta })
  }
  const streams = createStreamManager({
    localize,
    log,
    requestTimeoutMs: () => 3000,
    onPush: forward,
  })
  const dispatch = createDispatcher({ streams, log, onLegacyPush: forward })
  touchpoint = createFolotoyTouchpointServer(ctx, log, {
    clientId: CLIENT_ID,
    requestTimeoutMs: 3000,
  }, { streams, registry })

  const handles = startServer({
    config,
    registry,
    streams,
    dispatch,
    log,
    onConnect: (entry) => { void touchpoint.connect(entry) },
    onDisconnect: (mac) => touchpoint.disconnect(mac),
  })

  // 模拟硬件按 reqId 维护 pull 流：续包没有 name，必须记住首包的 name/payload。
  const pullState = new Map<string, { name: string, payload: Record<string, unknown> }>()
  // 模拟硬件把下载的二进制块写入 /littlefs/download，并在最终 ACK 回路径。
  const downloads = new Map<string, { chunks: number, size: number, path: string, data: Buffer }>()
  const hw = new WebSocket(`ws://127.0.0.1:${PORT}/ws`, {
    headers: { 'x-folotoy-mac': MAC, 'x-folotoy-device-name': 'fake-hw' },
  })
  hw.on('message', (raw, isBinary) => {
    const buf = Buffer.isBuffer(raw)
      ? raw
      : Array.isArray(raw) ? Buffer.concat(raw) : Buffer.from(raw)
    if (isBinary) {
      const frame = decodeBinaryFileFrame(buf)
      const state = frame === undefined ? undefined : downloads.get(frame.reqId)
      if (frame === undefined || state === undefined) return
      state.data = Buffer.concat([state.data, frame.payload])
      if (frame.seq === state.chunks - 1) {
        hw.send(JSON.stringify({
          reqId: frame.reqId,
          mode: 'download',
          ok: true,
          fin: true,
          ack: frame.seq,
          data: { path: state.path, size: state.data.length },
        }))
        downloads.delete(frame.reqId)
      } else {
        hw.send(JSON.stringify({ reqId: frame.reqId, mode: 'download', ok: true, ack: frame.seq }))
      }
      return
    }
    const frame = JSON.parse(buf.toString()) as Record<string, unknown>
    if (frame['mode'] === 'download') {
      const reqId = frame['reqId'] as string
      const payload = (frame['payload'] ?? {}) as { filename?: string, dest_path?: string }
      const state = {
        chunks: frame['chunks'] as number,
        size: frame['size'] as number,
        path: `${payload.dest_path ?? '/littlefs/download'}/${payload.filename ?? 'download.bin'}`,
        data: Buffer.alloc(0),
      }
      if (state.size === 0) {
        hw.send(JSON.stringify({
          reqId,
          mode: 'download',
          ok: true,
          fin: true,
          ack: 0,
          data: { path: state.path, size: 0 },
        }))
        return
      }
      downloads.set(reqId, state)
      hw.send(JSON.stringify({ reqId, mode: 'download', ok: true, ack: 0 }))
      return
    }
    if ((frame['mode'] ?? frame['type']) !== 'pull') return
    const reqId = frame['reqId'] as string
    const seq = frame['seq'] as number | undefined
    const first = frame['name'] as string | undefined
    const firstPayload = frame['payload'] as Record<string, unknown> | undefined
    if (first !== undefined) pullState.set(reqId, { name: first, payload: firstPayload ?? {} })
    const state = pullState.get(reqId)
    const name = first ?? state?.name
    const payload = firstPayload ?? state?.payload
    if (name === 'events.list') {
      const cursor = typeof payload?.['cursor'] === 'string' ? payload['cursor'] : ''
      const page = cursor === '1'
        ? { items: [{ name: 'folotoy-passport.file', description: 'file 测试' }] }
        : {
            items: [{ name: 'folotoy-passport.echo', description: 'echo 测试' }],
            nextCursor: '1',
          }
      hw.send(JSON.stringify({
        reqId,
        mode: 'pull',
        ok: true,
        streamable: false,
        kind: 'json',
        data: JSON.stringify(page),
      }))
      return
    }
    if (name === 'folotoy-passport.echo') {
      if (payload?.['big'] === true) {
        const full = JSON.stringify({ echo: payload })
        const mid = Math.floor(full.length / 2)
        if (seq === 0) {
          hw.send(JSON.stringify({
            reqId, mode: 'pull', ok: true, streamable: true, kind: 'json',
            size: Buffer.byteLength(full), chunks: 2, seq: 0, data: full.slice(0, mid),
          }))
        } else {
          hw.send(JSON.stringify({
            reqId, mode: 'pull', ok: true, streamable: true, kind: 'json',
            size: Buffer.byteLength(full), chunks: 2, seq: 1, data: full.slice(mid),
          }))
        }
      } else {
        hw.send(JSON.stringify({
          reqId, mode: 'pull', ok: true, streamable: false, kind: 'json', data: { echo: payload },
        }))
      }
      return
    }
    if (name === 'folotoy-passport.file') {
      const data = Buffer.from('hello-file')
      if (seq === 0) {
        hw.send(JSON.stringify({
          reqId,
          mode: 'pull',
          ok: true,
          streamable: true,
          kind: 'file',
          enc: 'binary',
          size: data.length,
          chunks: 2,
          seq: 0,
          meta: { filename: 'file.bin' },
        }))
      } else if (seq === 1) {
        hw.send(encodeBinaryFileFrame({ reqId, seq: 1, chunks: 2, size: data.length, payload: data }))
      }
      return
    }
    if (name === 'file.upload') {
      const data = Buffer.from('upload-body')
      if (seq === 0) {
        hw.send(JSON.stringify({
          reqId,
          mode: 'pull',
          ok: true,
          streamable: true,
          kind: 'file',
          enc: 'binary',
          size: data.length,
          chunks: 2,
          seq: 0,
          meta: { filename: payload?.['filename'] ?? 'upload.bin' },
        }))
      } else if (seq === 1) {
        hw.send(encodeBinaryFileFrame({ reqId, seq: 1, chunks: 2, size: data.length, payload: data }))
      }
      return
    }
    hw.send(JSON.stringify({ reqId, mode: 'pull', ok: false, error: { message: 'unknown' } }))
  })
  await new Promise<void>((resolve, reject) => {
    hw.on('open', () => resolve())
    hw.on('error', reject)
  })
  await vi.waitFor(() => { expect(registry.list()).toHaveLength(1) })
  await vi.waitFor(() => {
    expect(delivered.some(
      (msg) => msg.capacity_name === 'capacity.perceive.online' && msg.source.identity === 'Endpoint',
    )).toBe(true)
  }, { timeout: 3000 })

  return {
    delivered,
    transport,
    touchpoint,
    handles,
    hw,
    root,
    cleanup: () => {
      hw.close()
      stopServer(handles)
      transport.close()
      void touchpoint.dispose()
      streams.clear()
      rmSync(root, { recursive: true, force: true })
    },
  }
}

function endpointTarget(): Role {
  return Role.fromInfo({
    identity: 'Endpoint',
    meta: { id: MAC },
    proxy: { identity: 'Server', meta: { id: 'folotoy-passport' } },
  })
}

function serverTarget(): Role {
  return Role.fromInfo({ identity: 'Server', meta: { id: 'folotoy-passport' } })
}

async function request(
  transport: EventCenterClientTransport,
  target: Role,
  capacity_name: string,
  input?: JsonValue,
): Promise<Message> {
  return await transport.send_request({
    mode: 'req',
    target,
    source: Role.fromInfo({ identity: 'Client', meta: { id: CLIENT_ID } }),
    capacity_name,
    ...(input === undefined ? {} : { input }),
  })
}

describe('folotoy ws-server + touchpoint integration', () => {
  let harness: Harness | undefined
  afterEach(() => {
    harness?.cleanup()
    harness = undefined
  })

  it('端点上线后 capacity.list 返回设备动作与 notify.agent', async () => {
    harness = await setup()
    const reply = await request(harness.transport, endpointTarget(), 'capacity.list', { name: 'capacity', depth: 3 })
    const capacities = (reply.output as { capacities: Array<{ name: string, type: string }> }).capacities
    const byName = new Map(capacities.map((item) => [item.name, item.type]))
    expect(byName.get('capacity.echo')).toBe('ACTIVE')
    expect(byName.get('capacity.file')).toBe('ACTIVE')
    expect(byName.get('capacity.notify.agent')).toBe('PASSIVE')
  })

  it('server / endpoint role.info 返回详细描述', async () => {
    harness = await setup()

    const serverReply = await request(harness.transport, serverTarget(), 'capacity.perceive.role.info')
    expect(serverReply.output).toMatchObject({ detail: expect.stringContaining('folotoy-passport') })

    const endpointReply = await request(harness.transport, endpointTarget(), 'capacity.perceive.role.info')
    expect(endpointReply.output).toMatchObject({ detail: expect.stringContaining(MAC) })
    expect((endpointReply.output as { detail: string }).detail).toContain('<预设行为>')
  })

  it('单帧 action 往返', async () => {
    harness = await setup()
    const reply = await request(harness.transport, endpointTarget(), 'capacity.echo', { v: 1 })
    expect(reply.output).toEqual({ ok: true, data: { echo: { v: 1 } } })
  })

  it('streamable json 被拒绝（JSON 只走分页）', async () => {
    harness = await setup()
    const reply = await request(harness.transport, endpointTarget(), 'capacity.echo', { big: true, v: 2 })
    expect(reply.output).toMatchObject({ ok: false })
    expect((reply.output as { error: string }).error).toMatch(/json streaming unsupported/)
  })

  it('file 结果落 localize 并回 url', async () => {
    harness = await setup()
    const reply = await request(harness.transport, endpointTarget(), 'capacity.file', {})
    const output = reply.output as { ok: boolean, data: { url: string, filename: string } }
    expect(output.ok).toBe(true)
    expect(output.data.url).toContain('/localize/')
    expect(readFileSync(output.data.url, 'utf8')).toBe('hello-file')
  })

  it('file.upload server 能力拉取硬件二进制并回服务器路径', async () => {
    harness = await setup()
    const reply = await request(harness.transport, serverTarget(), 'capacity.file.upload', {
      device: MAC,
      filename: 'up.bin',
      source_path: '/littlefs/demo.bin',
    })
    const output = reply.output as { ok: boolean, data: { path: string, url: string, size: number } }
    expect(output.ok).toBe(true)
    expect(output.data.path).toContain('/localize/')
    expect(output.data.path).toBe(output.data.url)
    expect(output.data.size).toBe(Buffer.byteLength('upload-body'))
    expect(readFileSync(output.data.path, 'utf8')).toBe('upload-body')
  })

  it('file.download server 能力写硬件并回硬件路径', async () => {
    harness = await setup()
    const source = join(harness.root, 'source.bin')
    writeFileSync(source, 'download-body')
    const reply = await request(harness.transport, serverTarget(), 'capacity.file.download', {
      device: MAC,
      filename: 'down.bin',
      source_path: source,
    })
    expect(reply.output).toEqual({
      ok: true,
      data: { path: '/littlefs/download/down.bin', size: Buffer.byteLength('download-body') },
    })
  })

  it('QR server 能力存在（空图片返回错误）', async () => {
    harness = await setup()
    const reply = await request(harness.transport, serverTarget(), 'capacity.qr.parse', { image: '' })
    expect(reply.output).toMatchObject({ ok: false })
  })

  it('硬件 push 经 capacity.notify.agent 投递', async () => {
    harness = await setup()
    harness.hw.send(JSON.stringify({ name: 'folotoy-passport.echo', payload: { x: 1 } }))
    await vi.waitFor(() => {
      expect(harness!.delivered.some((msg) => msg.capacity_name === 'capacity.notify.agent')).toBe(true)
    }, { timeout: 3000 })
    const message = harness.delivered.find((msg) => msg.capacity_name === 'capacity.notify.agent')
    expect(message?.source.identity).toBe('Endpoint')
    expect(message?.source.meta.id).toBe(MAC)
    expect(message?.output).toMatchObject({ action: 'echo', hw: { x: 1 } })
    expect(message?.options?.prompt).toBe('FoloToy 硬件事件')
  })

  it('设备断开后端点通知 offline', async () => {
    harness = await setup()
    harness.hw.close()
    await vi.waitFor(() => {
      expect(harness!.delivered.some(
        (msg) => msg.capacity_name === 'capacity.perceive.offline' && msg.source.meta.id === MAC,
      )).toBe(true)
    }, { timeout: 3000 })
  })
})
