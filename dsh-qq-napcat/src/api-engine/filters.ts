/**
 * 内置 filter 三件套（api-engine.md §核心引擎）：timeout / risk / log。
 * 全部 priority 100（默认），靠注册序定先后：timeout 最先算 deadline，
 * risk 算延迟与打字，log 最后记账。
 */
import type { LogMethods } from '@fateironist/dsh-base'
import type { RiskConfig, TimeoutConfig } from '../conf.ts'
import type { ApiFilter, QueueMember } from './filter-chain.ts'

/** 文本类 action：私聊/群聊/QQ空间/空间回复等，命中走 perCharMs 公式。 */
const TEXT_ACTION = /^(send_private_msg|send_group_msg|send_msg|send_private_forward_msg|send_group_forward_msg|send_qzone_msg|send_qzone|qzone_comment|send_qzone_comment)$/
const TEXT_ACTION_FALLBACK = /qzone/i

export interface FilterDeps<M extends QueueMember> {
  readonly log: LogMethods
  /** 每次钩子现读 volatile 配置（保存即对下一条调用生效）。 */
  readRisk(): RiskConfig
  readTimeout(): TimeoutConfig
  /** 随机源可注入（测试固定随机）。 */
  random?(): number
}

function isTextAction(action: string): boolean {
  return TEXT_ACTION.test(action) || TEXT_ACTION_FALLBACK.test(action)
}

function isPrivateTarget(action: string, params: Record<string, unknown>): boolean {
  if (/private/.test(action)) return true
  return typeof params['user_id'] === 'number' || (typeof params['user_id'] === 'string' && params['user_id'] !== '')
}

/** timeout filter：beforeQueue 中 timeoutTime = 调用时刻 + budgetMs，写入成员。 */
export function createTimeoutFilter<M extends QueueMember>(deps: FilterDeps<M>): ApiFilter<M> {
  return {
    name: 'timeout',
    beforeQueue(member) {
      member.timeoutTime = Date.now() + deps.readTimeout().budgetMs
    },
  }
}

/** risk filter：beforeQueue 计算 delay 与 isTyping（全局通用，不区分 url 的简单实现）。 */
export function createRiskFilter<M extends QueueMember>(deps: FilterDeps<M>): ApiFilter<M> {
  const random = deps.random ?? Math.random
  return {
    name: 'risk',
    beforeQueue(member) {
      const risk = deps.readRisk()
      const jitter = Math.floor(random() * (risk.jitterMs + 1))
      let delay: number
      if (isTextAction(member.action)) {
        const message = typeof member.params['message'] === 'string' ? member.params['message'] as string : JSON.stringify(member.params['message'] ?? '')
        delay = risk.baseMs + risk.perCharMs * message.length + jitter
      } else {
        delay = risk.baseMs + jitter
      }
      member.delay = Math.min(delay, risk.maxDelayMs)
      member.isTyping = isPrivateTarget(member.action, member.params)
    },
  }
}

/** log filter：调用开始 debug，结果 info/warn 各就各位。 */
export function createLogFilter<M extends QueueMember>(deps: FilterDeps<M>): ApiFilter<M> {
  const log = deps.log
  return {
    name: 'log',
    beforeQueue(member) {
      log.debug({ event: 'api.call.started', source: { method: 'capability.act' }, action: member.action, params: member.params })
    },
    after(member, result) {
      const r = result as { ok?: boolean, error?: string, phase?: string, retcode?: number, wording?: string }
      if (r.ok === true) {
        log.info({ event: 'api.call.succeeded', source: { method: 'capability.act' }, action: member.action })
      } else if (r.error === 'timeout') {
        log.warn({ event: 'api.call.timeout', source: { method: 'capability.act' }, action: member.action, phase: r.phase })
      } else {
        log.warn({ event: 'api.call.failed', source: { method: 'capability.act' }, action: member.action, error: r.error, retcode: r.retcode, wording: r.wording })
      }
    },
  }
}

/** 默认三 filter 注册序：timeout → risk → log。 */
export function createDefaultFilters<M extends QueueMember>(deps: FilterDeps<M>): ApiFilter<M>[] {
  return [createTimeoutFilter(deps), createRiskFilter(deps), createLogFilter(deps)]
}
