/**
 * 权限钉扎（agent-base-prime §1）：投递前把 bot 会话的审批/沙箱两个旋钮
 * 现读 volatile 配置现钉。服务缺失限频 warn、写入抛错记 error，均不阻断投递；
 * 创建时不钉——第一条消息投递时自然覆盖（pre-delivery 收敛）。
 *
 * 宿主单例纪律：dsh-sandbox-policy / dsh-user-approval 是宿主级服务，绝不
 * 挂进 preset plugins（重复注册令唤醒失败）；本插件只做会话级覆盖。
 * approval 在 inject 显式声明（napcat 先例）——cordis 只对未声明的服务
 * 抛 "without inject"，声明后结构类型访问即可；官方 base bundle 恒有
 * approval 兜底。
 * @deepseek-ai/dsh-sandbox-policy 是硬依赖（收敛偏差②处置 A）：静态导入，
 * 宿主缺该包时加载期即失败，不做 optional peer 探测；写入抛错仍只记
 * error 不阻断投递（权限面回退宿主默认值，下轮对账重试）。
 */
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { setSandboxMode } from '@deepseek-ai/dsh-sandbox-policy'
import type { LogMethods } from '@fateironist/dsh-base'
import type { PermissionConfig } from '../conf.ts'

const SERVICE_MISSING_WARN_INTERVAL_MS = 60_000

export function createPermissionPinner(ctx: Context, log: LogMethods): (agent: Agent, desired: PermissionConfig) => void {
  const approval = (ctx as unknown as {
    approval?: { setPolicy?: (agent: Agent, policy: PermissionConfig['approval']) => void }
  }).approval
  let lastServiceMissingWarnAt = 0
  return function pinPermission(agent: Agent, desired: PermissionConfig): void {
    if (approval?.setPolicy === undefined) {
      const now = Date.now()
      if (now - lastServiceMissingWarnAt >= SERVICE_MISSING_WARN_INTERVAL_MS) {
        lastServiceMissingWarnAt = now
        log.warn({ event: 'agent.permission.pin.skipped', source: { method: 'pinPermission' }, knob: 'approval', reason: 'service-unavailable', sessionId: agent.session.id })
      }
    } else {
      try {
        approval.setPolicy(agent, desired.approval)
        log.info({ event: 'agent.permission.pinned', source: { method: 'pinPermission' }, knob: 'approval', value: desired.approval, sessionId: agent.session.id })
      } catch (error) {
        log.error({ event: 'agent.permission.pin.failed', source: { method: 'pinPermission' }, knob: 'approval', value: desired.approval, sessionId: agent.session.id }, error)
      }
    }
    try {
      setSandboxMode(agent.session, desired.sandbox)
      log.info({ event: 'agent.permission.pinned', source: { method: 'pinPermission' }, knob: 'sandbox', value: desired.sandbox, sessionId: agent.session.id })
    } catch (error) {
      log.error({ event: 'agent.permission.pin.failed', source: { method: 'pinPermission' }, knob: 'sandbox', value: desired.sandbox, sessionId: agent.session.id }, error)
    }
  }
}
