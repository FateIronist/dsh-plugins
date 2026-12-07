/**
 * 按 touchpoint.clients 列表装配 Client：
 * 每个 session 一对 Client + Agent，启动时全部创建；Agent 懒唤醒。
 */
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { LogMethods } from '@fateironist/dsh-base'
import { TouchpointClient, type Role } from '@fate-ironist/touchpoint'
import type { TouchpointConfig } from './conf.ts'
import { createAgentRole } from './agent-role.ts'
import { registerBehaviorScan } from './behavior-scan.ts'
import { EventCenterClientTransport } from './transport/client-transport.ts'
import { registerTouchpointTool } from './tool.ts'

export interface TouchpointClientRuntime {
  readonly client: TouchpointClient
  readonly transport: EventCenterClientTransport
  readonly agentRole: Role
}

export function applyTouchpointClients(
  ctx: Context,
  log: LogMethods,
  config: TouchpointConfig,
): Map<string, TouchpointClientRuntime> {
  const runtimes = new Map<string, TouchpointClientRuntime>()
  const seen = new Set<string>()

  // 先校验全部条目，避免创建到一半才发现重复 / 空 id 留下半成品。
  for (const entry of config.clients) {
    if (entry.sessionId === '') {
      throw new Error('touchpoint: clients[].sessionId must be a non-empty string')
    }
    if (seen.has(entry.sessionId)) {
      throw new Error(`touchpoint: duplicate sessionId ${entry.sessionId}`)
    }
    seen.add(entry.sessionId)
  }

  for (const entry of config.clients) {
    const agentRole = createAgentRole(ctx, log, entry)
    const transport = new EventCenterClientTransport(ctx, { clientId: entry.sessionId })
    const client = new TouchpointClient(transport, agentRole, {
      id: entry.sessionId,
      name: 'Client',
      description: `DSH 会话 ${entry.sessionId} 的 Client，代理 Agent 与外部触点通信。`,
    })
    transport.bind(client)
    transport.start()
    ctx.effect(() => () => transport.close(), `touchpoint.client(${entry.sessionId})`)
    runtimes.set(entry.sessionId, { client, transport, agentRole })
  }

  ctx.on('agent/created', ({ agent }: { agent: Agent }) => {
    const sessionId = agent.session.id
    const runtime = runtimes.get(sessionId)
    if (runtime === undefined) {
      log.debug({ event: 'touchpoint.tool.skipped', source: { method: 'onAgentCreated' }, sessionId })
      return undefined
    }
    registerTouchpointTool(agent.ctx, runtime.client, log)
    registerBehaviorScan(runtime.agentRole, config.behaviorScan, log)
    log.debug({ event: 'touchpoint.tool.registered', source: { method: 'onAgentCreated' }, sessionId })
    return undefined
  })

  // 热重挂时 Agent 可能已经存在，补一次注册。
  const agents = typeof ctx.get === 'function'
    ? ctx.get('agents') as { get(id: string): unknown } | undefined
    : undefined
  if (agents !== undefined) {
    for (const [sessionId, runtime] of runtimes) {
      if (agents.get(sessionId) !== undefined) registerBehaviorScan(runtime.agentRole, config.behaviorScan, log)
    }
  }

  log.info({ event: 'touchpoint.clients.applied', source: { method: 'applyTouchpointClients' }, clients: [...runtimes.keys()] })
  return runtimes
}
