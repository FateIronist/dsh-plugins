/**
 * end pipe（subscription-prime）：pipe-chain 链尾，优先级 MAX。
 * 发送前经 agent-base 现读 volatile 配置钉权限（pre-delivery 收敛），
 * 然后把 event 完整 json 一次 followup 发给 Agent。
 * followup 失败只记日志：flush 可能由 dwell 定时器触发，外层无调用栈可接住重抛。
 */
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { EventEnvelope } from '@fateironist/dsh-event-center'
import type { LogMethods } from '@fateironist/dsh-base'
import type { PermissionConfig } from '../../conf.ts'
import type { AgentPipe } from '../pipe-chain.ts'

type UserMessage = Parameters<Agent['followup']>[0]

export interface EndPipeDeps {
  readPermission: () => PermissionConfig
  pinPermission: (agent: Agent, desired: PermissionConfig) => void
}

export function createEndPipe(agent: Agent, deps: EndPipeDeps, log: LogMethods): AgentPipe {
  return {
    name: 'end',
    process(event) {
      deps.pinPermission(agent, deps.readPermission())
      try {
        agent.followup({
          id: `companion-bot-${event.id}` as UserMessage['id'],
          role: 'user',
          content: [{ type: 'text', text: JSON.stringify(event) }],
          source: { kind: 'user' },
        })
        log.debug({ event: 'agent.delivered', source: { method: 'process' }, eventName: event.name, eventId: event.id, sessionId: agent.session.id })
      } catch (error) {
        log.error({ event: 'agent.deliver.failed', source: { method: 'process' }, eventName: event.name, eventId: event.id, sessionId: agent.session.id }, error)
      }
    },
    dispose() {},
  }
}
