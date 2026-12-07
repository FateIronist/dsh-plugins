/**
 * 白名单（qq-bot-prime §机制）：自研薄 filter，挂中间件最外层。
 * 私聊按 senderId、群聊按 groupOpenid 比对，两个数组现读 volatile；
 * 空数组 = 全允许（默认全允许）；命中放行进链，未命中截断并记 debug。
 * guild/dm 不在设计口径内，直通。
 */
import type { Middleware, MiddlewareContext } from '@tencent-connect/qqbot-nodejs'
import type { WhitelistConfig } from '../conf.ts'

export interface WhitelistDecision {
  readonly accept: boolean
  readonly reason: 'passed' | 'whitelist' | 'unscoped'
}

/** 单条消息的白名单判定（纯函数，可单测）。 */
export function adjudicate(
  kind: MiddlewareContext['message']['kind'],
  senderId: string,
  groupOpenid: string | undefined,
  whitelist: WhitelistConfig,
): WhitelistDecision {
  if (kind === 'c2c') {
    if (whitelist.private.length === 0 || whitelist.private.includes(senderId)) {
      return { accept: true, reason: 'passed' }
    }
    return { accept: false, reason: 'whitelist' }
  }
  if (kind === 'group') {
    if (whitelist.group.length === 0
      || (groupOpenid !== undefined && whitelist.group.includes(groupOpenid))) {
      return { accept: true, reason: 'passed' }
    }
    return { accept: false, reason: 'whitelist' }
  }
  return { accept: true, reason: 'unscoped' }
}

export function whitelistMiddleware(
  readConfig: () => WhitelistConfig,
  onReject: (message: MiddlewareContext['message']) => void,
): Middleware {
  return async (ctx, next) => {
    const message = ctx.message
    const decision = adjudicate(message.kind, message.senderId, message.groupOpenid, readConfig())
    if (!decision.accept) {
      onReject(message)
      ctx.stop('whitelist')
      return
    }
    await next()
  }
}
