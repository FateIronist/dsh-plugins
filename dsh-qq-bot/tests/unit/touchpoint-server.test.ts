import type { Context } from '@deepseek-ai/cordis'
import type { QQBot } from '@tencent-connect/qqbot-nodejs'
import { describe, expect, it } from 'vitest'
import { EventCenter } from '@fateironist/dsh-event-center'
import { EventCenterClientTransport } from '@fateironist/dsh-touchpoint'
import { Role, type Message } from '@fateironist/dsh-touchpoint/server'
import { createQqTouchpointServer } from '../../src/touchpoint/server.ts'

const log = { debug: () => {}, error: () => {}, warn: () => {}, info: () => {} } as never
const CLIENT_ID = 'c1'

function setupEventCenter() {
  const ctx = {
    reflect: { provide: () => {} },
    effect: (fn: () => (() => void) | void) => {
      fn()
      return () => {}
    },
    logger: { error: () => {}, warn: () => {}, info: () => {}, debug: () => {} },
  } as unknown as Context
  const eventCenter = new EventCenter(ctx)
  ;(ctx as { eventCenter: EventCenter }).eventCenter = eventCenter
  return { ctx, eventCenter }
}

function fakeBot(): QQBot {
  return {
    sendText: async () => ({ id: 'm1', timestamp: 0 }),
  } as unknown as QQBot
}

async function flush(): Promise<void> {
  for (let index = 0; index < 3; index += 1) await new Promise<void>((resolve) => setTimeout(resolve, 0))
}

function clientSource(): Role {
  return Role.fromInfo({ identity: 'Client', meta: { id: CLIENT_ID } })
}

function serverTarget(): Role {
  return Role.fromInfo({ identity: 'Server', meta: { id: 'qq-bot' } })
}

function endpointTarget(): Role {
  return Role.fromInfo({
    identity: 'Endpoint',
    meta: { id: 'qq-bot' },
    proxy: { identity: 'Server', meta: { id: 'qq-bot' } },
  })
}

async function setup() {
  const { ctx } = setupEventCenter()
  const delivered: Message[] = []
  const transport = new EventCenterClientTransport(ctx, { clientId: CLIENT_ID, requestTimeoutMs: 500 })
  transport.bind({
    on_request: async (msg) => ({
      mode: 'req',
      target: Role.fromInfo(msg.source.toInfo()),
      source: Role.fromInfo({ identity: 'Client', meta: { id: CLIENT_ID } }),
      capacity_name: msg.capacity_name,
      error: { code: 'unsupported', message: 'client side not implemented in test' },
    }),
    on_notification: (msg) => {
      delivered.push(msg)
    },
  })
  transport.start()

  const server = createQqTouchpointServer(ctx, log, { clientId: CLIENT_ID, requestTimeoutMs: 500 })
  await flush()
  return { ctx, delivered, transport, server }
}

describe('qq-bot touchpoint server', () => {
  it('server 在物理连接前不上线，connect 后才通知 Client', async () => {
    const { delivered, server } = await setup()
    expect(delivered.some(
      (msg) => msg.capacity_name === 'capacity.perceive.online' && msg.source.identity === 'Server',
    )).toBe(false)

    server.connect(fakeBot())
    await flush()

    const online = delivered.find(
      (msg) => msg.capacity_name === 'capacity.perceive.online' && msg.source.identity === 'Server',
    )
    expect(online?.target.identity).toBe('Client')
  })

  it('connected 注册端点并通知 online', async () => {
    const { delivered, server } = await setup()
    server.connect(fakeBot())
    await flush()

    const online = delivered.find(
      (msg) => msg.capacity_name === 'capacity.perceive.online' && msg.source.identity === 'Endpoint',
    )
    expect(online?.source.meta.id).toBe('qq-bot')
    expect(online?.source.proxy?.identity).toBe('Server')
    expect(online?.target.identity).toBe('Agent')
  })

  it('endpoint capacity.list 返回内置 + capacity.chat.send / capacity.notify.agent', async () => {
    const { transport, server } = await setup()
    server.connect(fakeBot())
    await flush()

    const reply = await transport.send_request({
      mode: 'req',
      target: endpointTarget(),
      source: clientSource(),
      capacity_name: 'capacity.list',
      input: { name: 'capacity', depth: 3 },
    })
    const output = reply.output as { capacities: Array<{ name: string; type: string }> }
    const byName = new Map(output.capacities.map((capacity) => [capacity.name, capacity.type]))
    expect(byName.get('capacity.chat.send')).toBe('ACTIVE')
    expect(byName.get('capacity.notify.agent')).toBe('PASSIVE')
  })

  it('server / endpoint role.info 返回详细描述', async () => {
    const { transport, server } = await setup()
    server.connect(fakeBot())
    await flush()

    const serverInfo = await transport.send_request({
      mode: 'req',
      target: serverTarget(),
      source: clientSource(),
      capacity_name: 'capacity.perceive.role.info',
    })
    expect(serverInfo.output).toMatchObject({ detail: expect.stringContaining('server_id=qq-bot') })

    const endpointInfo = await transport.send_request({
      mode: 'req',
      target: endpointTarget(),
      source: clientSource(),
      capacity_name: 'capacity.perceive.role.info',
    })
    expect(endpointInfo.output).toMatchObject({ detail: expect.stringContaining('capacity.chat.send') })
  })

  it('capacity.chat.send 调用 dispatchSend 并返回结果', async () => {
    const { transport, server } = await setup()
    server.connect(fakeBot())
    await flush()

    const reply = await transport.send_request({
      mode: 'req',
      target: endpointTarget(),
      source: clientSource(),
      capacity_name: 'capacity.chat.send',
      input: { target: { scope: 'c2c', id: 'u1' }, type: 'text', content: 'hi' },
    })
    expect(reply.output).toMatchObject({ ok: true, messageId: 'm1' })
  })

  it('入站消息经 capacity.notify.agent 本地构造后投递', async () => {
    const { delivered, server } = await setup()
    server.connect(fakeBot())
    await flush()
    server.notifyMessage({ content: 'hello' })
    await flush()

    const message = delivered.find((msg) => msg.capacity_name === 'capacity.notify.agent')
    expect(message?.source.identity).toBe('Endpoint')
    expect(message?.source.proxy?.identity).toBe('Server')
    expect(message?.target.identity).toBe('Agent')
    expect(message?.output).toMatchObject({ content: 'hello' })
    expect(message?.options?.prompt).toBe('QQ 收到一条消息')
  })

  it('disconnect 注销端点并通知 offline', async () => {
    const { delivered, server } = await setup()
    server.connect(fakeBot())
    await flush()
    server.disconnect()
    await flush()

    const offline = delivered.find(
      (msg) => msg.capacity_name === 'capacity.perceive.offline' && msg.source.meta.id === 'qq-bot',
    )
    expect(offline?.source.identity).toBe('Endpoint')
  })

  it('dispose 后 server 通知 offline', async () => {
    const { delivered, server } = await setup()
    server.connect(fakeBot())
    await flush()
    await server.dispose()
    await flush()

    const offline = delivered.find(
      (msg) => msg.capacity_name === 'capacity.perceive.offline' && msg.source.identity === 'Server',
    )
    expect(offline?.target.identity).toBe('Client')
  })
})
