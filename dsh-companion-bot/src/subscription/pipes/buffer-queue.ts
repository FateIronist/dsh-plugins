/**
 * buffer-queue pipe（subscription-prime）：缓存 event 避免 Agent 频繁激发。
 * 达到队列大小或超时后才把所有 event 原样包成一个特殊 event——
 * name: companion-bot.agent、meta.source: buffer-queue-pipe、payload: 原 event 数组 json——
 * 发给下游（end）。细节：队列从空 -> 非空时才触发超时计时，flush 后关闭超时计时。
 * size/timeoutMs 经 readConfig 现读 volatile 配置，热更即时生效。
 */
import { randomUUID } from 'node:crypto'
import type { EventEnvelope } from '@fateironist/dsh-event-center'
import type { LogMethods } from '@fateironist/dsh-base'
import type { BufferConfig } from '../../conf.ts'
import type { AgentPipe } from '../pipe-chain.ts'

export function createBufferQueuePipe(
  readConfig: () => BufferConfig,
  downstream: AgentPipe,
  log: LogMethods,
): AgentPipe {
  let queue: EventEnvelope[] = []
  let timer: NodeJS.Timeout | undefined
  let armedAt = 0
  let warnedInvalid = false

  // 边界收敛：conf.yml 手改可能写出非法值——size<1 会令「满即 flush」恒真（缓冲名存实亡）、
  // timeoutMs<0 令节拍立即到点。统一钳到合法域并一次性 warn。
  const normalize = (cfg: BufferConfig): BufferConfig => {
    const size = Number.isFinite(cfg.size) ? Math.floor(cfg.size) : 0
    const timeoutMs = Number.isFinite(cfg.timeoutMs) ? cfg.timeoutMs : 0
    if ((size < 1 || timeoutMs < 0) && !warnedInvalid) {
      warnedInvalid = true
      log.warn({ event: 'buffer.config.invalid', source: { method: 'normalize' }, size: cfg.size, timeoutMs: cfg.timeoutMs })
    }
    return { size: Math.max(1, size), timeoutMs: Math.max(0, timeoutMs) }
  }

  const flush = (): void => {
    if (timer !== undefined) {
      clearTimeout(timer)
      timer = undefined
    }
    if (queue.length === 0) return
    const batch = queue
    queue = []
    log.info({ event: 'buffer.flushed', source: { method: 'flush' }, count: batch.length, elapsedMs: Date.now() - armedAt })
    downstream.process({
      id: randomUUID(),
      name: 'companion-bot.agent',
      payload: JSON.stringify(batch),
      meta: { timestamp: Date.now(), interactionId: randomUUID(), source: 'buffer-queue-pipe' },
    })
  }

  return {
    name: 'buffer-queue',
    process(event) {
      const cfg = normalize(readConfig())
      if (queue.length === 0) {
        armedAt = Date.now()
        timer = setTimeout(flush, cfg.timeoutMs)
      }
      queue.push(event)
      if (queue.length >= cfg.size) flush()
    },
    dispose() {
      if (timer !== undefined) clearTimeout(timer)
      timer = undefined
      queue = []
    },
  }
}
