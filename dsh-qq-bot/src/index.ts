/**
 * dsh-qq-bot 根侧插件入口（qq-bot-prime §实现同步 index.ts）：
 * 收件管线——白名单 → 自消息屏蔽 → mention-gate → typing → 本地化；
 * 平台发送映射见 engine/send.ts，触点 server 见 touchpoint/server.ts。
 *
 * apply：注册 qqBot conf 行、登记 seed、建 touchpoint server；
 * conf ready 后建 QQBot 收件，连接状态驱动端点注册/注销，消息本地化后交给 server。
 */
import type { Context } from '@deepseek-ai/cordis'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import { QQBot, mentionGate, messageFilter, typingIndicator } from '@tencent-connect/qqbot-nodejs'
import { moduleLog, readLive, type LogMethods } from '@fateironist/dsh-base'
import { qqBotSchema, type QqBotConfig } from './conf.ts'
import { whitelistMiddleware } from './engine/whitelist.ts'
import { localizeMessage } from './engine/localize.ts'
import { createQqTouchpointServer, type QqTouchpointServer } from './touchpoint/server.ts'
import { sdkLogger } from './sdk-logger.ts'

export const name = 'qq-bot'
export const inject = ['conf', 'log', 'datahome', 'eventCenter'] as const

export { qqBotSchema }
export type { QqBotConfig, QqBotTouchpointConfig, LocalizeConfig, WhitelistConfig, GateConfig } from './conf.ts'

export function apply(ctx: Context, config: QqBotConfig = {} as QqBotConfig): void {
  const log = moduleLog(ctx.logger, 'src/index.ts')
  ctx.conf.register('qqBot', qqBotSchema, config)
  // src/ 与 lib/ 同为包根下一层，../seed 两种形态都指到包根 seed 树
  ctx.datahome.register(fileURLToPath(new URL('../seed', import.meta.url)))

  let disposed = false
  ctx.effect(() => () => { disposed = true })

  // preset 子插件挂载时 apply 的 config 可能为 undefined；配置以 conf 行 resolve 后为准。
  void ctx.conf.whenReady().then(() => {
    if (disposed) return
    let eff: QqBotConfig
    try {
      eff = ctx.conf.get<QqBotConfig>('qqBot')
    } catch (error) {
      log.error({ event: 'conf.row.unavailable', source: { method: 'apply' }, row: 'qqBot', message: 'conf 行未 resolve，qq-bot 未装配' }, error)
      return
    }

    const clientId = eff.touchpoint?.clientId ?? ''
    if (clientId === '') {
      log.error({
        event: 'qqbot.touchpoint.disabled',
        source: { method: 'apply' },
        message: 'qqBot.touchpoint.clientId 未配置，qq-bot 收件未启动',
      })
      return
    }

    const touchpoint = createQqTouchpointServer(ctx, log, {
      clientId,
      requestTimeoutMs: eff.touchpoint.requestTimeoutMs,
    })
    ctx.effect(() => () => { void touchpoint.dispose() }, 'qq-bot.touchpoint-server')

    startQqBot(ctx, eff, log, touchpoint)
    log.info({ event: 'plugin.mounted', source: { method: 'apply' }, row: 'qqBot' })
  }, (error: unknown) => {
    log.error({ event: 'conf.ready.failed', source: { method: 'apply' } }, error)
  })
}

function startQqBot(
  ctx: Context,
  eff: QqBotConfig,
  log: LogMethods,
  touchpoint: QqTouchpointServer,
): void {
  let bot: QQBot
  try {
    bot = new QQBot({
      appId: eff.appId,
      appSecret: eff.appSecret,
      logger: sdkLogger(log),
    })
  } catch (error) {
    // 凭证为空属常见首启态：插件挂载但收件不启动，等用户填 conf。
    log.error({ event: 'qqbot.construct.failed', source: { method: 'startQqBot' }, message: 'appId/appSecret 缺失或非法，收件未启动' }, error)
    return
  }

  const readConfig = (): QqBotConfig => ctx.conf.get<QqBotConfig>('qqBot')
  const readWhitelist = () => readLive(readConfig().whitelist)
  const readLocalize = () => readLive(readConfig().localize)
  const localizeRoot = join(ctx.datahome.getPath(), 'qq-bot', 'localize')

  bot.use(whitelistMiddleware(readWhitelist, (message) => {
    log.debug({
      event: 'qqbot.whitelist.rejected',
      source: { method: 'whitelistMiddleware' },
      kind: message.kind,
      senderId: message.senderId,
      groupOpenid: message.groupOpenid,
    })
  }))
  bot.use(messageFilter({ skipSelfEcho: true, dedup: false }))
  bot.use(mentionGate({
    // 静态默认与 conf 默认同值，避免 volatile 读回缺字段时回落到 SDK 默认 true。
    requireMentionInGroup: false,
    ignoreOtherMentions: false,
    resolveConfig: () => {
      const gate = readLive(readConfig().gate)
      return {
        requireMentionInGroup: gate.requireMentionInGroup,
        ignoreOtherMentions: gate.ignoreOtherMentions,
      }
    },
  }))
  bot.use(typingIndicator())

  bot.on('connection', (state) => {
    if (state === 'connected') {
      touchpoint.connect(bot)
      return
    }
    if (state === 'disconnected' || state === 'idle') touchpoint.disconnect()
  })

  bot.on('message', async (_ctx, message) => {
    try {
      await localizeMessage(message, { root: localizeRoot, readConfig: readLocalize, log })
    } catch (error) {
      // 本地化失败不阻塞消息流：句柄状态已落盘，Agent 可读句柄决策。
      log.error({ event: 'localize.failed', source: { method: 'onMessage' } }, error)
    }
    touchpoint.notifyMessage(message)
  })

  void bot.start().catch((error: unknown) => {
    log.error({ event: 'qqbot.start.failed', source: { method: 'startQqBot' } }, error)
  })

  ctx.effect(() => () => {
    bot.stop()
  }, 'qq-bot.receiver')
}
