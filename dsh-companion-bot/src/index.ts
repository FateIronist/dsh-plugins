/**
 * dsh-companion-bot — companion bot 预设 agent 及其三机制（preset 侧插件）。
 *
 * ⚠ 装配纪律：本插件只许经 cordis.patch.yml 的 companion-bot preset 声明挂载。
 * preset 是常驻挂载子树：本文件 apply 在 preset 作用域运行，systemPrompt 注册、
 * agent/created 监听、pipe-chain 服务全部只影响 companion-bot agent——
 * 裸挂宿主行会把 scoped section 变成进程级注入，污染所有 agent。
 *
 * apply 只做四件事：注册 companionBot conf 行、登记 seed 目录、
 * 挂 pipe-chain 注册服务（CompanionBotPipes 自注册）、
 * 等 conf ready 后装配三机制。conf 行 boot 期间可能尚未 resolve，
 * 全部机制读配置走 ctx.conf.get + readLive 现读（挂载期段 boot 后定型，
 * volatile 段保存即热更）。
 */
import type { Context } from '@deepseek-ai/cordis'
import { fileURLToPath } from 'node:url'
import { moduleLog } from '@fateironist/dsh-base'
import { companionBotSchema, type CompanionBotConfig } from './conf.ts'
import { createPermissionPinner } from './agent-base/permission.ts'
import { applyScheduleService } from './schedule/index.ts'
import { applySystemInjection } from './system-injection/index.ts'
import { CompanionBotPipes } from './subscription/pipe-chain.ts'
import { applySubscription } from './subscription/index.ts'

export const name = 'companion-bot'
export const inject = ['conf', 'log', 'datahome', 'eventCenter', 'agents', 'agentPresets', 'agentDefaultModel', 'approval', 'systemPrompt', 'sessionPersistence'] as const

export { companionBotSchema }
export type {
  CompanionBotConfig, PermissionConfig, SubscriptionConfig, BufferConfig, ModelConfig, SystemSectionConfig,
} from './conf.ts'
export { CompanionBotPipes } from './subscription/pipe-chain.ts'
export type { AgentPipe, AgentPipeFactory } from './subscription/pipe-chain.ts'
export { wake } from './subscription/wake.ts'
export { createPermissionPinner } from './agent-base/permission.ts'

export function apply(ctx: Context, config: CompanionBotConfig): void {
  const log = moduleLog(ctx.logger, 'src/index.ts')
  ctx.conf.register('companionBot', companionBotSchema, config)
  // src/ 与 lib/ 同为包根下一层，../seed 两种形态都指到包根 seed 树
  ctx.datahome.register(fileURLToPath(new URL('../seed', import.meta.url)))
  // Service 子类 new 即注册（写进 inject 会形成自等待死锁）；服务随本行重挂自动重发布
  new CompanionBotPipes(ctx)

  // 守卫：conf ready 前插件行被重挂/回收时，then 回调不得 touch 死 ctx
  let disposed = false
  ctx.effect(() => () => { disposed = true })

  void ctx.conf.whenReady().then(() => {
    if (disposed) return
    let eff: CompanionBotConfig
    try {
      eff = ctx.conf.get<CompanionBotConfig>('companionBot')
    } catch (error) {
      log.error({ event: 'conf.row.unavailable', source: { method: 'apply' }, row: 'companionBot', message: 'conf 行未 resolve，三机制未装配' }, error)
      return
    }
    applySystemInjection(ctx, eff['system-injection'].system, log)
    applySubscription(ctx, eff, { pinPermission: createPermissionPinner(ctx, log) }, log)
    // schedule 服务由宿主 bundle 提供，preset 子树静态 inject 会错过 conf ready；
    // 运行期注入，等它就绪后再装配。
    ctx.inject(['schedule'], (scheduleCtx) => {
      applyScheduleService(scheduleCtx, log, eff.subscription.preset)
    })
    log.info({ event: 'plugin.mounted', source: { method: 'apply' }, preset: eff.subscription.preset })
  }, (error: unknown) => {
    log.error({ event: 'conf.ready.failed', source: { method: 'apply' } }, error)
  })

  ctx.effect(() => () => {
    log.info({ event: 'plugin.disposed', source: { method: 'apply' } })
  })
}
