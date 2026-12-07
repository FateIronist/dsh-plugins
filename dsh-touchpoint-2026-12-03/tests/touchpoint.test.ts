import { describe, expect, it } from 'vitest'
import {
  CapacityNode,
  Role,
  TouchpointClient,
  TouchpointServer,
  createEndpointHandler,
  createFakeAgent,
  createMemoryTransportPair,
  flush,
} from '../src/index.ts'

function createRig() {
  const [clientSide, serverSide] = createMemoryTransportPair()
  const [agentClientSide, agentSide] = createMemoryTransportPair()
  const agent = createFakeAgent()
  agentSide.bind(async (msg) => {
    await agent.deliver(msg)
    return undefined
  })

  const server = new TouchpointServer({
    meta: { id: 'server-1', name: 'Server 1', description: 'test server' },
    clientTransport: serverSide,
  })
  const client = new TouchpointClient({
    meta: { name: 'Client' },
    serverTransport: clientSide,
    agentTransport: agentClientSide,
    agent,
  })
  serverSide.bind((msg) => server.handleMessage(msg))
  clientSide.bind((msg) => client.handleMessage(msg))
  return { server, client, agent }
}

function connectEndpoint(server: TouchpointServer, id: string, name: string): Role {
  const endpoint = new Role({ identity: 'Endpoint', meta: { id, name }, proxy: server.role })
  endpoint.capacityTree.add(new CapacityNode({ name: 'capacity.ep', type: 'FAMILY' }))
  endpoint.capacityTree.add(
    new CapacityNode({ name: 'capacity.ep.ping', type: 'ACTIVE', call: () => 'pong' }),
  )
  const [endpointServerSide, endpointSide] = createMemoryTransportPair()
  endpointSide.bind(createEndpointHandler(endpoint))
  endpointServerSide.bind((msg) => server.handleEndpointMessage(id, msg))
  server.registerEndpoint(endpoint, endpointServerSide)
  return endpoint
}

describe('presence', () => {
  it('server online registers on client and notifies agent', async () => {
    const { server, client, agent } = createRig()
    await server.online()
    await flush()

    expect(client.servers.get('server-1')).toBeDefined()
    expect(agent.wakeCount).toBeGreaterThan(0)
    const online = agent.delivered.find(
      (msg) => msg.capacity_name === 'capacity.perceive.online' && msg.source.identity === 'Server',
    )
    expect(online?.source.meta?.id).toBe('server-1')
    expect(online?.target.identity).toBe('Agent')
  })

  it('endpoint online is forwarded to agent without entering client server registry', async () => {
    const { server, client, agent } = createRig()
    await server.online()
    connectEndpoint(server, 'ep-1', 'Camera')
    await flush()

    const online = agent.delivered.find(
      (msg) => msg.capacity_name === 'capacity.perceive.online' && msg.source.identity === 'Endpoint',
    )
    expect(online?.source.meta?.id).toBe('ep-1')
    expect(online?.source.proxy?.identity).toBe('Server')
    expect(client.servers.get('ep-1')).toBeUndefined()
  })

  it('endpoint offline notifies agent', async () => {
    const { server, agent } = createRig()
    await server.online()
    connectEndpoint(server, 'ep-1', 'Camera')
    await flush()

    server.unregisterEndpoint('ep-1')
    await flush()

    const offline = agent.delivered.find(
      (msg) => msg.capacity_name === 'capacity.perceive.offline' && msg.source.meta?.id === 'ep-1',
    )
    expect(offline).toBeDefined()
  })
})

describe('invocation', () => {
  it('calls a server capability and answers with swapped roles', async () => {
    const { server, client } = createRig()
    server.role.capacityTree.add(new CapacityNode({ name: 'capacity.demo', type: 'FAMILY' }))
    server.role.capacityTree.add(
      new CapacityNode({ name: 'capacity.demo.echo', type: 'ACTIVE', call: (input) => input ?? null }),
    )
    await server.online()
    await flush()

    const reply = await client.requestServer({
      serverId: 'server-1',
      capacity_name: 'capacity.demo.echo',
      input: { hello: 'world' },
    })

    expect(reply.error).toBeUndefined()
    expect(reply.output).toEqual({ hello: 'world' })
    expect(reply.target.identity).toBe('Client')
    expect(reply.source.identity).toBe('Server')
  })

  it('calls an endpoint capability through the server proxy', async () => {
    const { server, client } = createRig()
    await server.online()
    connectEndpoint(server, 'ep-1', 'Camera')
    await flush()

    const reply = await client.requestEndpoint({
      serverId: 'server-1',
      endpointId: 'ep-1',
      capacity_name: 'capacity.ep.ping',
    })

    expect(reply.error).toBeUndefined()
    expect(reply.output).toBe('pong')
    expect(reply.source.identity).toBe('Endpoint')
    expect(reply.source.meta?.id).toBe('ep-1')
    expect(reply.target.identity).toBe('Client')
  })

  it('reports unknown capacities as an in-band error', async () => {
    const { server, client } = createRig()
    await server.online()
    await flush()

    const reply = await client.requestServer({ serverId: 'server-1', capacity_name: 'capacity.nope' })

    expect(reply.error?.code).toBe('capacity_not_found')
    expect(reply.output).toBeUndefined()
  })

  it('reports unknown endpoints as an in-band error', async () => {
    const { server, client } = createRig()
    await server.online()
    await flush()

    const reply = await client.requestEndpoint({
      serverId: 'server-1',
      endpointId: 'missing',
      capacity_name: 'capacity.ep.ping',
    })

    expect(reply.error?.code).toBe('capacity_not_found')
  })
})

describe('perception', () => {
  it('lists capacities with name and depth', async () => {
    const { server, client } = createRig()
    await server.online()
    await flush()

    const reply = await client.requestServer({
      serverId: 'server-1',
      capacity_name: 'capacity.list',
      input: { name: 'capacity', depth: 2 },
    })
    const output = reply.output as { capacities: Array<{ name: string; type: string }> }
    const names = output.capacities.map((item) => item.name)
    expect(names).toContain('capacity')
    expect(names).toContain('capacity.list')
    expect(names).toContain('capacity.perceive')
  })

  it('caps depth=1 to the starting node', async () => {
    const { server, client } = createRig()
    await server.online()
    await flush()

    const reply = await client.requestServer({
      serverId: 'server-1',
      capacity_name: 'capacity.list',
      input: { name: 'capacity.perceive', depth: 1 },
    })
    const output = reply.output as { capacities: Array<{ name: string }> }
    expect(output.capacities.map((item) => item.name)).toEqual(['capacity.perceive'])
  })

  it('lists the endpoint registry via capacity.perceive.list', async () => {
    const { server, client } = createRig()
    await server.online()
    connectEndpoint(server, 'ep-1', 'Camera')
    await flush()

    const reply = await client.requestServer({
      serverId: 'server-1',
      capacity_name: 'capacity.perceive.list',
      input: {},
    })
    const output = reply.output as { roles: Array<{ meta?: { id?: string } }> }
    expect(output.roles.some((entry) => entry.meta?.id === 'ep-1')).toBe(true)
  })
})
