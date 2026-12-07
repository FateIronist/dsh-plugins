/**
 * SDK Logger 适配：把 qqbot-nodejs 的 `info/error/warn/debug(string, meta)`
 * 转发成 dsh log 的结构化字段。只转发，不做级别过滤。
 */
import type { Logger } from '@tencent-connect/qqbot-nodejs'
import type { LogMethods } from '@fateironist/dsh-base'

export function sdkLogger(log: LogMethods): Logger {
  return {
    info: (message, meta) => { log.info({ event: 'qqbot.sdk', level: 'info', message, ...meta }) },
    error: (message, meta) => { log.error({ event: 'qqbot.sdk', level: 'error', message, ...meta }) },
    warn: (message, meta) => { log.warn({ event: 'qqbot.sdk', level: 'warn', message, ...meta }) },
    debug: (message, meta) => { log.debug({ event: 'qqbot.sdk', level: 'debug', message, ...meta }) },
  }
}
