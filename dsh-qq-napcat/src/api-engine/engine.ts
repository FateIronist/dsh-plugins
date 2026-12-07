/**
 * api-engine 引擎（api-engine.md §详细机制）：入口 call() + 单消费循环。
 * 超时唯一真相是成员上的 timeoutTime 时间戳；各等待点用时现造闹钟。
 * 超时是返回值不是异常——消费循环永不让异常逃出。
 */
import type { LogMethods } from '@fateironist/dsh-base'
import { readLive } from '@fateironist/dsh-base'
import type { ApiEngineConfig } from '../conf.ts'
import { DelayBlockingQueue } from './queue.ts'
import { runAfter, runBefore, runBeforeQueue, sortFilters, type ApiFilter, type QueueMember } from './filter-chain.ts'
import { createDefaultFilters } from './filters.ts'
import { transport, type TransportResult } from './transport.ts'

export interface CallArgs {
  readonly action: string
  readonly params?: Record<string, unknown>
}

/** 无损 JSON 值（与工具输出契约 JsonValue 对齐：type 别名可得隐式索引签名）。 */
export type Json = string | number | boolean | null | Json[] | { [key: string]: Json }

export type CallResult = {
  readonly ok: boolean
  readonly data?: Json
  readonly error?: 'timeout' | 'napcat-error' | 'http-error' | 'cancelled'
  readonly phase?: 'queue' | 'delay' | 'transport'
  readonly retcode?: number
  readonly wording?: string
}

interface Member extends QueueMember<CallArgs> {
  resolve: (result: CallResult) => void
}

export interface EngineDeps {
  /** 每次现读 volatile 配置（保存即对下一条调用生效）。 */
  readConfig(): ApiEngineConfig
  readonly log: LogMethods
  /** 打字心跳 set_input_status 走同 transport 但跳过队列（不占主预算）。 */
  sendTyping?(userId: number | string): void
  /** 测试注入：替换真实 HTTP。 */
  transportFn?(deps: { httpUrl: string, token: string, action: string, params: Record<string, unknown>, remainingMs: number }): Promise<TransportResult>
  /** 测试注入：替换 sleep。 */
  sleepFn?(ms: number, signal?: AbortSignal): Promise<void>
}

/** 可被 abort 提前唤醒的 sleep；永不 reject。 */
export function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0 || signal?.aborted) return Promise.resolve()
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer)
      signal?.removeEventListener('abort', done)
      resolve()
    }
    const timer = setTimeout(done, ms)
    signal?.addEventListener('abort', done, { once: true })
  })
}

/** 按 deadline 造闹钟；已过点则返回已 abort 的信号。 */
function alarm(timeoutTime: number): AbortSignal {
  return AbortSignal.timeout(Math.max(timeoutTime - Date.now(), 0))
}

export interface NapcatEngine {
  call(action: string, params?: Record<string, unknown>): Promise<CallResult>
  dispose(): void
}

export function createEngine(deps: EngineDeps): NapcatEngine {
  const queue = new DelayBlockingQueue<Member>()
  const filters: ApiFilter<Member>[] = sortFilters(createDefaultFilters<Member>({
    log: deps.log,
    readRisk: () => readLive(deps.readConfig().risk),
    readTimeout: () => readLive(deps.readConfig().timeout),
  }))
  const doTransport = deps.transportFn ?? transport
  const doSleep = deps.sleepFn ?? sleep
  let disposed = false

  // 单消费循环：pop → before 链 → 超时检查 → 1s 切片循环（查超时 + 打字事件）
  // → 正式请求（剩余超时）→ after 链（逆序）→ resolve。循环体任何异常都落为
  // 成员结果，绝不抛出。
  void (async () => {
    for (;;) {
      const member = await queue.pop()
      if (disposed) {
        member.resolve({ ok: false, error: 'cancelled' })
        continue
      }
      const result = await consumeOne(member)
      member.resolve(result)
    }
  })()

  async function consumeOne(member: Member): Promise<CallResult> {
    try {
      runBefore(filters, member)
      const timeoutResult: CallResult = { ok: false, error: 'timeout', phase: 'delay' }
      if (Date.now() >= member.timeoutTime) return finish(member, timeoutResult)

      // 1s 切片循环：睡满 delay 为止；每轮先查超时，isTyping 先广播输入中。
      let slept = 0
      while (slept < member.delay) {
        if (Date.now() >= member.timeoutTime) return finish(member, timeoutResult)
        if (member.isTyping) deps.sendTyping?.(typingTargetOf(member.params))
        const slice = Math.min(1000, member.delay - slept)
        const signal = alarm(member.timeoutTime)
        await doSleep(slice, signal)
        slept += signal.aborted ? member.delay : slice
      }
      if (Date.now() >= member.timeoutTime) return finish(member, timeoutResult)

      const config = deps.readConfig()
      const outcome = await doTransport({
        httpUrl: config.httpUrl,
        token: readLive(config.token),
        action: member.action,
        params: member.params,
        remainingMs: member.timeoutTime - Date.now(),
      })
      // 失败结果不带 data 键——显式 undefined 会被工具流水线判 not lossless JSON，
      // agent 拿不到 {ok:false,error,phase} 结构化结果（e2e 缺陷 D5）。
      const { data, ...rest } = outcome
      const result: CallResult = data === undefined
        ? { ...rest }
        : { ...rest, data: data as Json }
      return finish(member, result)
    } catch (error) {
      deps.log.error({ event: 'api.consume.failed', source: { method: 'consumeOne' }, action: member.action }, error)
      return finish(member, { ok: false, error: 'http-error' })
    }
  }

  /** after 链无条件走（收尾语义：拦截/超时/成功都过同一根记账管道）。 */
  function finish(member: Member, result: CallResult): CallResult {
    try {
      runAfter(filters, member, result)
    } catch (error) {
      deps.log.error({ event: 'api.after.failed', source: { method: 'finish' }, action: member.action }, error)
    }
    return result
  }

  return {
    async call(action, params): Promise<CallResult> {
      const member: Member = {
        action,
        params: params ?? {},
        args: { action, params },
        delay: 0,
        isTyping: false,
        timeoutTime: 0,
        resolve: () => {},
      }
      const done = new Promise<CallResult>((resolve) => { member.resolve = resolve })
      const interception = runBeforeQueue(filters, member)
      if (interception !== undefined) {
        return interception.result as CallResult
      }
      const capacity = readLive(deps.readConfig().queue).capacity
      // 队尾等容量按 deadline 现造闹钟——abort 即 phase=queue 超时返回（park
      // 被唤醒后仍走 while 复查容量，信号已 abort 时下一轮 park 立即 reject）。
      try {
        await queue.push(member, capacity, alarm(member.timeoutTime))
      } catch (error) {
        if (Date.now() >= member.timeoutTime) {
          return { ok: false, error: 'timeout', phase: 'queue' }
        }
        throw error
      }
      return done
    },
    dispose() {
      disposed = true
    },
  }
}

/** 私聊输入中的目标 id：user_id 优先。 */
function typingTargetOf(params: Record<string, unknown>): number | string {
  const userId = params['user_id']
  if (typeof userId === 'number' || typeof userId === 'string') return userId
  return 0
}
