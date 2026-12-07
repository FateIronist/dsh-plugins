import type { Context } from '@deepseek-ai/cordis'
import { describe, expect, it } from 'vitest'
import { EventCenter } from '@fateironist/dsh-event-center'
import { EventCenterClientTransport } from '@fateironist/dsh-touchpoint'
import { Role, type Message } from '@fateironist/dsh-touchpoint/server'
import type { CallResult, NapcatEngine } from '../../src/api-engine/engine.ts'
import { createQqNapcatTouchpointServer } from '../../src/touchpoint/server.ts'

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

function fakeEngine(): NapcatEngine {
  return {
    async call(action, params) {
      return { ok: true, data: { action, params: params ?? {} } } as unknown as CallResult
    },
    dispose() {},
  }
}

async function flush(): Promise<void> {
  for (let index = 0; index < 3; index += 1) await new Promise<void>((resolve) => setTimeout(resolve, 0))
}

function clientSource(): Role {
  return Role.fromInfo({ identity: 'Client', meta: { id: CLIENT_ID } })
}

function endpointTarget(): Role {
  return Role.fromInfo({
    identity: 'Endpoint',
    meta: { id: 'qq-napcat' },
    proxy: { identity: 'Server', meta: { id: 'qq-napcat' } },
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

  const server = createQqNapcatTouchpointServer(ctx, log, { clientId: CLIENT_ID, requestTimeoutMs: 500 })
  await flush()
  return { ctx, delivered, transport, server }
}

describe('qq-napcat touchpoint server', () => {
  it('server 在物理连接前不上线，connect 后才通知 Client', async () => {
    const { delivered, server } = await setup()
    expect(delivered.some(
      (msg) => msg.capacity_name === 'capacity.perceive.online' && msg.source.identity === 'Server',
    )).toBe(false)

    server.connect(fakeEngine())
    await flush()

    const online = delivered.find(
      (msg) => msg.capacity_name === 'capacity.perceive.online' && msg.source.identity === 'Server',
    )
    expect(online?.target.identity).toBe('Client')
  })

  it('connected 注册端点并通知 online', async () => {
    const { delivered, server } = await setup()
    server.connect(fakeEngine())
    await flush()

    const online = delivered.find(
      (msg) => msg.capacity_name === 'capacity.perceive.online' && msg.source.identity === 'Endpoint',
    )
    expect(online?.source.meta.id).toBe('qq-napcat')
    expect(online?.source.proxy?.identity).toBe('Server')
    expect(online?.target.identity).toBe('Agent')
  })

  it('endpoint capacity.list 返回六域与动作', async () => {
    const { transport, server } = await setup()
    server.connect(fakeEngine())
    await flush()

    const domains = await transport.send_request({
      mode: 'req',
      target: endpointTarget(),
      source: clientSource(),
      capacity_name: 'capacity.list',
      input: { name: 'capacity', depth: 2 },
    })
    const domainList = (domains.output as { capacities: Array<{ name: string, type: string }> }).capacities
    const domainByName = new Map(domainList.map((capacity) => [capacity.name, capacity.type]))
    for (const domain of ['capacity.msg', 'capacity.group', 'capacity.friend', 'capacity.media', 'capacity.file', 'capacity.account']) {
      expect(domainByName.get(domain)).toBe('FAMILY')
    }

    const actions = await transport.send_request({
      mode: 'req',
      target: endpointTarget(),
      source: clientSource(),
      capacity_name: 'capacity.list',
      input: { name: 'capacity.msg', depth: 2 },
    })
    const actionByName = new Map(
      (actions.output as { capacities: Array<{ name: string, type: string }> }).capacities
        .map((capacity) => [capacity.name, capacity.type]),
    )
    expect(actionByName.get('capacity.msg.send_private_msg')).toBe('ACTIVE')
    expect(actionByName.get('capacity.msg.send_group_msg')).toBe('ACTIVE')
  })

  it('server / endpoint role.info 返回详细描述', async () => {
    const { transport, server } = await setup()
    server.connect(fakeEngine())
    await flush()

    const serverInfo = await transport.send_request({
      mode: 'req',
      target: Role.fromInfo({ identity: 'Server', meta: { id: 'qq-napcat' } }),
      source: clientSource(),
      capacity_name: 'capacity.perceive.role.info',
    })
    expect(serverInfo.output).toMatchObject({ detail: expect.stringContaining('server_id=qq-napcat') })

    const endpointInfo = await transport.send_request({
      mode: 'req',
      target: endpointTarget(),
      source: clientSource(),
      capacity_name: 'capacity.perceive.role.info',
    })
    expect(endpointInfo.output).toMatchObject({ detail: expect.stringContaining('六域') })
  })

  it('capacity.<域>.<action> 调用引擎并返回 CallResult', async () => {
    const { transport, server } = await setup()
    server.connect(fakeEngine())
    await flush()

    const reply = await transport.send_request({
      mode: 'req',
      target: endpointTarget(),
      source: clientSource(),
      capacity_name: 'capacity.msg.send_private_msg',
      input: { user_id: 1, message: [{ type: 'text', data: { text: 'hi' } }] },
    })

    expect(reply.output).toMatchObject({
      ok: true,
      data: { action: 'send_private_msg', params: { user_id: 1 } },
    })
  })

  it('外部调用 PASSIVE capacity.notify.agent 被拒', async () => {
    const { transport, server } = await setup()
    server.connect(fakeEngine())
    await flush()

    const reply = await transport.send_request({
      mode: 'req',
      target: endpointTarget(),
      source: clientSource(),
      capacity_name: 'capacity.notify.agent',
      input: { post_type: 'message' },
    })

    expect(reply.error?.code).toBe('unsupported')
  })

  it('入站事件经 capacity.notify.agent 本地构造后投递', async () => {
    const { delivered, server } = await setup()
    server.connect(fakeEngine())
    await flush()
    server.notifyMessage({ post_type: 'message', message_id: 'm1' })
    await flush()

    const message = delivered.find((msg) => msg.capacity_name === 'capacity.notify.agent')
    expect(message?.source.identity).toBe('Endpoint')
    expect(message?.source.proxy?.identity).toBe('Server')
    expect(message?.target.identity).toBe('Agent')
    expect(message?.output).toMatchObject({ post_type: 'message', message_id: 'm1' })
    expect(message?.options?.prompt).toBe('QQ 收到一条消息')
  })

  it('disconnect 注销端点并通知 offline', async () => {
    const { delivered, server } = await setup()
    server.connect(fakeEngine())
    await flush()
    server.disconnect()
    await flush()

    const offline = delivered.find(
      (msg) => msg.capacity_name === 'capacity.perceive.offline' && msg.source.meta.id === 'qq-napcat',
    )
    expect(offline?.source.identity).toBe('Endpoint')
  })

  it('dispose 后 server 通知 offline', async () => {
    const { delivered, server } = await setup()
    server.connect(fakeEngine())
    await flush()
    await server.dispose()
    await flush()

    const offline = delivered.find(
      (msg) => msg.capacity_name === 'capacity.perceive.offline' && msg.source.identity === 'Server',
    )
    expect(offline?.target.identity).toBe('Client')
  })
})
