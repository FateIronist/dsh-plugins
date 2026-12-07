/**
 * 预设行为扫描的注册：Client 在 Agent 创建后调用 Agent 的 schedule 能力，
 * 由 companion-bot 统一创建/更新定时任务。本模块不直接碰 ctx.schedule。
 */
import type { LogMethods } from '@fateironist/dsh-base'
import type { Role } from '@fate-ironist/touchpoint'
import type { TouchpointBehaviorScanConfig } from './conf.ts'

export const BEHAVIOR_SCAN_TASK_KEY = 'behavior-scan'

export const BEHAVIOR_SCAN_PROMPT = [
  '检查触点的预设行为。',
  '先用 touchpoint_call 发现：target=client，capacity_name=capacity.perceive.servers.list；',
  '再对每个 server 看 capacity.perceive.role.info，然后 capacity.perceive.endpoints.list，',
  '对每个 endpoint 看 capacity.perceive.role.info；只处理 detail 里带 <预设行为>...</预设行为> 的 endpoint，没有就跳过。',
  '按每个 endpoint 自己的预设行为执行，互不影响；不需要变化就不要调用，尽量少调用、少推理。',
].join('')

export function registerBehaviorScan(
  agentRole: Role,
  config: TouchpointBehaviorScanConfig,
  log: LogMethods,
): void {
  const taskKey = BEHAVIOR_SCAN_TASK_KEY
  const pending = config.enabled
    ? agentRole.call('capacity.schedule.save', {
        taskKey,
        prompt: BEHAVIOR_SCAN_PROMPT,
        intervalSeconds: config.intervalSeconds,
      })
    : agentRole.call('capacity.schedule.delete', { taskKey })
  void pending.catch((error: unknown) => {
    log.warn({
      event: 'touchpoint.behavior-scan.register.failed',
      source: { method: 'registerBehaviorScan' },
      sessionId: agentRole.meta.id,
    }, error)
  })
}
