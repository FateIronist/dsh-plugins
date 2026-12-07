import type { Context } from '@deepseek-ai/cordis'
import { describe, expect, it } from 'vitest'
import { EventCenter } from '@fateironist/dsh-event-center'
import {
  CapacityNode,
  Role,
  TouchpointClient,
  addAgentCapabilities,
  type JsonValue,
  type Message,
} from '@fate-ironist/touchpoint'
import { createAgentRole } from '../src/agent-role.ts'
import { BEHAVIOR_SCAN_PROMPT, registerBehaviorScan } from '../src/behavior-scan.ts'
import { applyTouchpointClients } from '../src/client-service.ts'
import type { TouchpointConfig } from '../src/conf.ts'
import { TOUCHPOINT_CALL_TOOL_NAME, registerTouchpointTool } from '../src/tool.ts'
import { EventCenterClientTransport } from '../src/transport/client-transport.ts'
import { createTouchpointServer } from '../src/server.ts'
import { decodeMessage, encodeMessage } from '../src/wire.ts'

interface MockContext {
  ctx: Context
  hub: EventCenter
  cleanups: Array<() => void>
  errors: unknown[]
  handlers: Map<string, Array<(payload: unknown) => unknown>>
}

function mockContext(): MockContext {
  const cleanups: Array<() => void> = []
  const errors: unknown[] = []
  const handlers = new Map<string, Array<(payload: unknown) => unknown>>()
  const ctx = {
    reflect: { provide: () => {} },
    effect: (fn: () => (() => void) | void) => {
      const cleanup = fn()
      if (cleanup) cleanups.push(cleanup)
      return () => {}
    },
    logger: {
      error: (_meta: unknown, error: unknown) => errors.push(error),
      warn: () => {},
      info: () => {},
      debug: () => {},
    },
    on: (event: string, handler: (payload: unknown) => unknown) => {
      const list = handlers.get(event) ?? []
      list.push(handler)
      handlers.set(event, list)
      return () => {}
    },
  } as unknown as Context
  const hub = new EventCenter(ctx)
  ;(ctx as { eventCenter: EventCenter }).eventCenter = hub
  return { ctx, hub, cleanups, errors, handlers }
}

async function flush(): Promise<void> {
  for (let index = 0; index < 3; index += 1) await new Promise<void>((resolve) => setTimeout(resolve, 0))
}

interface FakeAgent {
  role: Role
  wakeCount: number
  delivered: Message[]
}

function fakeAgent(sessionId: string): FakeAgent {
  const role = new Role({ identity: 'Agent', meta: { id: sessionId } })
  let wakeCount = 0
  const delivered: Message[] = []
  addAgentCapabilities(role.capacityTree, {
    wake: async () => {
      wakeCount += 1
      return sessionId
    },
    notify: async (message) => {
      delivered.push(message as unknown as Message)
      return null
    },
  })
  return {
    role,
    get wakeCount() {
      return wakeCount
    },
    delivered,
  }
}

function setup() {
  const { ctx, hub } = mockContext()
  const agent = fakeAgent('c1')
  const clientTransport = new EventCenterClientTransport(ctx, { clientId: 'c1', requestTimeoutMs: 300 })
  const client = new TouchpointClient(clientTransport, agent.role, { id: 'c1', name: 'Client' })
  clientTransport.bind(client)
  clientTransport.start()

  const server = createTouchpointServer(ctx, {
    meta: { id: 's1', name: 'Server 1' },
    clientId: 'c1',
    requestTimeoutMs: 300,
  })
  server.server.role.capacityTree.add(
    new CapacityNode({
      name: 'capacity.demo.echo',
      type: 'ACTIVE',
      call: async (input) => input ?? null,
    }),
  )
  return { ctx, hub, agent, client, clientTransport, server }
}

async function startServer(server: ReturnType<typeof setup>['server']): Promise<void> {
  await server.startTransport()
  await server.online()
  await server.registerEndpoint({ id: 'e1', name: 'Endpoint 1' }, [
    { name: 'capacity.ep.ping', type: 'ACTIVE', call: async () => 'pong' },
  ])
  await flush()
}

describe('wire', () => {
  it('round-trips roles including proxy', () => {
    const message: Message = {
      mode: 'req',
      target: Role.fromInfo({ identity: 'Endpoint', meta: { id: 'e1' }, proxy: { identity: 'Server', meta: { id: 's1' } } }),
      source: Role.fromInfo({ identity: 'Client', meta: { id: 'c1' } }),
      capacity_name: 'capacity.ep.ping',
      input: { band: '5g' },
    }
    const decoded = decodeMessage(encodeMessage(message))
    expect(decoded.target.identity).toBe('Endpoint')
    expect(decoded.target.proxy?.meta.id).toBe('s1')
    expect(decoded.source.meta.id).toBe('c1')
    expect(decoded.input).toEqual({ band: '5g' })
  })
})

describe('agent role', () => {
  it('wake returns sessionId and notify publishes session topic', async () => {
    const { ctx, hub } = mockContext()
    hub.subscribe('companion-bot.act.wake', false, (event) => {
      hub.reply(event, {})
    })
    const received: unknown[] = []
    hub.subscribe('companion-bot.agent.c1', false, (event) => received.push(event.payload))

    const role = createAgentRole(ctx, { debug: () => {}, warn: () => {}, info: () => {}, error: () => {} } as never, {
      sessionId: 'c1',
      model: { provider: '', model: '' },
    })
    expect(await role.call('capacity.perceive.wake')).toBe('c1')
    expect(await role.call('capacity.perceive.role.info')).toEqual({
      detail: expect.stringContaining('DSH Agent'),
    })

    const message: Message = {
      mode: 'notify',
      target: Role.fromInfo({ identity: 'Agent' }),
      source: Role.fromInfo({ identity: 'Server', meta: { id: 's1' } }),
      capacity_name: 'notify.demo',
      output: 1,
    }
    await role.call('capacity.perceive.notify', JSON.parse(JSON.stringify(message)) as JsonValue)
    expect(received).toHaveLength(1)
    expect((received[0] as Message).capacity_name).toBe('notify.demo')
  })
})

describe('client ↔ server over event-center', () => {
  it('server online and endpoint online reach the agent, server enters registry', async () => {
    const { agent, client, server } = setup()
    await startServer(server)

    expect(client.servers.get('s1')).toBeDefined()
    expect(agent.wakeCount).toBeGreaterThan(0)
    const online = agent.delivered.find((item) => (item as Message).source.meta.id === 'e1')
    expect(online).toBeDefined()
  })

  it('calls server and endpoint capabilities', async () => {
    const { client, server } = setup()
    await startServer(server)

    const echo = await client.request({
      mode: 'req',
      target: Role.fromInfo({ identity: 'Server', meta: { id: 's1' } }),
      source: client.role,
      capacity_name: 'capacity.demo.echo',
      input: { hello: 'world' },
    })
    expect(echo.output).toEqual({ hello: 'world' })
    expect(echo.source.identity).toBe('Server')

    const ping = await client.request({
      mode: 'req',
      target: Role.fromInfo({ identity: 'Endpoint', meta: { id: 'e1' }, proxy: { identity: 'Server', meta: { id: 's1' } } }),
      source: client.role,
      capacity_name: 'capacity.ep.ping',
    })
    expect(ping.output).toBe('pong')
    expect(ping.source.proxy?.identity).toBe('Server')
  })

  it('serves role.info for server and endpoint', async () => {
    const { client, server } = setup()
    await startServer(server)

    const serverInfo = await client.request({
      mode: 'req',
      target: Role.fromInfo({ identity: 'Server', meta: { id: 's1' } }),
      source: client.role,
      capacity_name: 'capacity.perceive.role.info',
    })
    expect(serverInfo.output).toEqual({ detail: '' })

    const endpointInfo = await client.request({
      mode: 'req',
      target: Role.fromInfo({ identity: 'Endpoint', meta: { id: 'e1' }, proxy: { identity: 'Server', meta: { id: 's1' } } }),
      source: client.role,
      capacity_name: 'capacity.perceive.role.info',
    })
    expect(endpointInfo.output).toEqual({ detail: '' })
  })

  it('lets endpoints override role.info with a same-type capability', async () => {
    const { client, server } = setup()
    await server.startTransport()
    await server.online()
    await server.registerEndpoint({ id: 'e2', name: 'Endpoint 2', description: '端点简介' }, [
      {
        name: 'capacity.perceive.role.info',
        type: 'ACTIVE',
        call: async () => ({ detail: '端点详细描述' }),
      },
    ])
    await flush()

    const reply = await client.request({
      mode: 'req',
      target: Role.fromInfo({ identity: 'Endpoint', meta: { id: 'e2' }, proxy: { identity: 'Server', meta: { id: 's1' } } }),
      source: client.role,
      capacity_name: 'capacity.perceive.role.info',
    })
    expect(reply.output).toEqual({ detail: '端点详细描述' })
  })

  it('server notify reaches the agent with optional target id', async () => {
    const { agent, server } = setup()
    await startServer(server)

    server.notify({
      mode: 'notify',
      target: Role.fromInfo({ identity: 'Agent' }),
      source: Role.fromInfo({ identity: 'Server', meta: { id: 's1' } }),
      capacity_name: 'notify.demo',
      output: { value: 1 },
    })
    await flush()

    const got = agent.delivered.find((item) => (item as Message).capacity_name === 'notify.demo')
    expect(got).toBeDefined()
  })
})

describe('client service', () => {
  const log = { debug: () => {}, warn: () => {}, info: () => {}, error: () => {} } as never

  it('creates one client per session and registers the tool on agent/created', () => {
    const { ctx, handlers } = mockContext()
    const runtimes = applyTouchpointClients(ctx, log, {
      clients: [
        { sessionId: 'c1', model: { provider: '', model: '' } },
        { sessionId: 'c2', model: { provider: '', model: '' } },
      ],
      behaviorScan: { enabled: false, intervalSeconds: 300 },
    })
    expect([...runtimes.keys()]).toEqual(['c1', 'c2'])

    const tools = new Map<string, unknown>()
    const agentCtx = {
      tools: {
        register: (definition: { name: string }) => {
          tools.set(definition.name, definition)
          return () => {}
        },
      },
      effect: (fn: () => (() => void) | void) => {
        fn()
        return () => {}
      },
    }
    for (const handler of handlers.get('agent/created') ?? []) {
      handler({ agent: { session: { id: 'c1' }, ctx: agentCtx } })
    }
    expect(tools.has(TOUCHPOINT_CALL_TOOL_NAME)).toBe(true)
  })

  it('client exposes its role.info detail', async () => {
    const { ctx } = mockContext()
    const runtimes = applyTouchpointClients(ctx, log, {
      clients: [{ sessionId: 'c1', model: { provider: '', model: '' } }],
      behaviorScan: { enabled: false, intervalSeconds: 300 },
    })
    const runtime = runtimes.get('c1')
    expect(await runtime?.client.call('capacity.perceive.role.info')).toEqual({
      detail: expect.stringContaining('DSH 会话 c1'),
    })
  })

  it('rejects duplicate sessionId before creating clients', () => {
    const { ctx, hub } = mockContext()
    expect(() => applyTouchpointClients(ctx, log, {
      clients: [
        { sessionId: 'dup', model: { provider: '', model: '' } },
        { sessionId: 'dup', model: { provider: '', model: '' } },
      ],
      behaviorScan: { enabled: false, intervalSeconds: 300 },
    })).toThrow(/duplicate sessionId/)
    // 未创建任何 client 订阅
    expect(hub.subscribers('touchpoint.client.dup.request').count).toBe(0)
  })
})

describe('touchpoint_call tool', () => {
  it('executes client / server / endpoint targets', async () => {
    const { client, server } = setup()
    await startServer(server)

    const tools = new Map<string, unknown>()
    const agentCtx = {
      tools: {
        register: (definition: { name: string }) => {
          tools.set(definition.name, definition)
          return () => {}
        },
      },
      effect: (fn: () => (() => void) | void) => {
        fn()
        return () => {}
      },
    } as unknown as Context

    registerTouchpointTool(agentCtx, client, { debug: () => {}, warn: () => {}, info: () => {}, error: () => {} } as never)
    const tool = tools.get(TOUCHPOINT_CALL_TOOL_NAME) as {
      execute(args: Record<string, unknown>): Promise<Record<string, unknown>>
    }

    const servers = await tool.execute({ target: 'client', capacity_name: 'capacity.perceive.servers.list', input: {} })
    expect(JSON.stringify(servers.output)).toContain('s1')
    // dsh-tools 只接受 lossless JSON：Message 的 target / source 必须是纯对象，不能是 Role 实例。
    expect(Object.getPrototypeOf(servers.target)).toBe(Object.prototype)
    expect(Object.getPrototypeOf(servers.source)).toBe(Object.prototype)

    const echo = await tool.execute({
      target: 'server',
      server_id: 's1',
      capacity_name: 'capacity.demo.echo',
      input: { a: 1 },
    })
    expect(echo.output).toEqual({ a: 1 })

    const ping = await tool.execute({
      target: 'endpoint',
      server_id: 's1',
      endpoint_id: 'e1',
      capacity_name: 'capacity.ep.ping',
    })
    expect(ping.output).toBe('pong')
  })
})

interface ScheduleCall {
  topic: string
  action?: string
  sessionId?: string
  taskKey?: string
  prompt?: string
  intervalSeconds?: number
}

function scheduleContext(reply: unknown = { ok: true }): { ctx: Context; calls: ScheduleCall[] } {
  const calls: ScheduleCall[] = []
  const ctx = {
    eventCenter: {
      interact: async (
        topic: string,
        payload: Record<string, unknown>,
        _meta: unknown,
        _timeout: number,
        _callback: () => void,
      ) => {
        calls.push({ topic, ...payload } as ScheduleCall)
        return { payload: reply }
      },
    },
    logger: { error: () => {}, warn: () => {}, info: () => {}, debug: () => {} },
  } as unknown as Context
  return { ctx, calls }
}

describe('schedule capabilities', () => {
  const log = { debug: () => {}, warn: () => {}, info: () => {}, error: () => {} } as never

  it('forwards save / delete / list to companion-bot with the current sessionId', async () => {
    const reply = { ok: true, task: { id: 't1', title: 'x' } }
    const { ctx, calls } = scheduleContext(reply)
    const role = createAgentRole(ctx, log, { sessionId: 'c1', model: { provider: '', model: '' } })

    expect(await role.call('capacity.schedule.save', {
      taskKey: 'k', prompt: 'p', intervalSeconds: 300,
    })).toEqual(reply)
    expect(await role.call('capacity.schedule.delete', { taskKey: 'k' })).toEqual(reply)
    expect(await role.call('capacity.schedule.list')).toEqual(reply)

    expect(calls.map((call) => call.action)).toEqual(['save', 'delete', 'list'])
    expect(calls.every((call) => call.sessionId === 'c1')).toBe(true)
    expect(calls[0]?.topic).toBe('companion-bot.act.schedule')
  })

  it('registerBehaviorScan saves when enabled and deletes when disabled', async () => {
    const enabled = scheduleContext()
    const role = createAgentRole(enabled.ctx, log, { sessionId: 'c1', model: { provider: '', model: '' } })
    registerBehaviorScan(role, { enabled: true, intervalSeconds: 300 }, log)
    await flush()

    expect(enabled.calls[0]).toMatchObject({ action: 'save', sessionId: 'c1' })
    expect(enabled.calls[0]?.prompt).toBe(BEHAVIOR_SCAN_PROMPT)

    const disabled = scheduleContext()
    const disabledRole = createAgentRole(disabled.ctx, log, { sessionId: 'c2', model: { provider: '', model: '' } })
    registerBehaviorScan(disabledRole, { enabled: false, intervalSeconds: 300 }, log)
    await flush()

    expect(disabled.calls[0]).toMatchObject({ action: 'delete', sessionId: 'c2' })
  })
})
