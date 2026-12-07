/**
 * subscription 装配（subscription-prime）：
 * - 常驻非独占订阅 companion-bot.act.wake，收到即走唤醒链（session 解析 → 恢复/新建）。
 * - agent/created（本 preset 作用域）里建 pipe-chain + 独占订阅
 *   companion-bot.agent.<sessionId>；每 session 一链。
 * - 旧口径 session 额外接收全局 companion-bot.agent，等触点迁移完成删除。
 * - 会话资源（订阅、缓冲计时）挂 agent.ctx，随会话销毁一并拆除。
 */
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
// pulls in the `Context.sessionPersistence` declaration augmentation
import type {} from '@deepseek-ai/dsh-session-persistence'
import type { EventCenter } from '@fateironist/dsh-event-center'
import { readLive, type LogMethods } from '@fateironist/dsh-base'

// dsh-event-center 未自带 cordis 增强，本插件消费处就近声明
declare module '@deepseek-ai/cordis' {
  interface Context {
    eventCenter: EventCenter
  }
}
import type { CompanionBotConfig, PermissionConfig } from '../conf.ts'
import { BUFFER_QUEUE_PRIORITY, END_PRIORITY } from './pipe-chain.ts'
import { createBufferQueuePipe } from './pipes/buffer-queue.ts'
import { createEndPipe } from './pipes/end.ts'
import { registerEventPublishTool } from '../schedule/tool.ts'
import { forgetLegacySession, isLegacySession, wakeUp } from './wake.ts'

export interface SubscriptionDeps {
  pinPermission: (agent: Agent, desired: PermissionConfig) => void
}

export function applySubscription(ctx: Context, eff: CompanionBotConfig, deps: SubscriptionDeps, log: LogMethods): void {
  // 谁订阅谁清理：event-center 的 dispose 锚在它自己的宿主 ctx 上，插件卸载/
  // preset 重挂不会拆除——这里转挂到本插件 ctx，随插件销毁一并释放（收敛偏差①处置）
  const disposeWakeSub = ctx.eventCenter.subscribe('companion-bot.act.wake', false, (event) => {
    void wakeUp(ctx, eff, log, event).catch((error: unknown) => {
      log.error({ event: 'wake.failed', source: { method: 'onWake' } }, error)
    })
  })
  ctx.effect(() => disposeWakeSub, 'companion-bot.act.wake-subscription')

  ctx.on('agent/created', ({ agent }: { agent: Agent }) => {
    try {
      const chain = ctx.companionBotPipes.build([
        {
          name: 'buffer-queue',
          priority: BUFFER_QUEUE_PRIORITY,
          factory: (downstream) => createBufferQueuePipe(() => readLive(eff.subscription.buffer), downstream, log),
        },
        {
          name: 'end',
          priority: END_PRIORITY,
          factory: () => createEndPipe(agent, {
            readPermission: () => readLive(eff['agent-base'].permission),
            pinPermission: deps.pinPermission,
          }, log),
        },
      ])
      const sessionId = agent.session.id
      registerEventPublishTool(agent.ctx, ctx, log)
      const disposeSub = ctx.eventCenter.subscribe(`companion-bot.agent.${sessionId}`, true, (event) => {
        chain.process(event)
      })
      agent.ctx.effect(() => disposeSub, 'companion-bot.subscription')

      // 触点迁移前，旧口径 session 仍接收全局 companion-bot.agent。
      if (isLegacySession(sessionId)) {
        const disposeLegacy = ctx.eventCenter.subscribe('companion-bot.agent', false, (event) => {
          chain.process(event)
        })
        agent.ctx.effect(() => disposeLegacy, 'companion-bot.legacy-subscription')
        agent.ctx.effect(() => () => forgetLegacySession(sessionId), 'companion-bot.legacy-session')
      }

      agent.ctx.effect(() => () => chain.dispose(), 'companion-bot.pipe-chain')

      // wake 结果在 wakeUp 创建/恢复成功后回复，携带原 event 的 interactionId
      log.info({ event: 'agent.subscribed', source: { method: 'onAgentCreated' }, sessionId })
      return undefined
    } catch (error) {
      log.error({ event: 'agent.subscribe.failed', source: { method: 'onAgentCreated' }, sessionId: agent.session.id }, error)
      throw error
    }
  })

  log.info({ event: 'subscription.applied', source: { method: 'applySubscription' }, preset: eff.subscription.preset })
}
