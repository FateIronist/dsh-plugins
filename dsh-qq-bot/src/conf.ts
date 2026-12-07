/**
 * qqBot conf 行声明（qq-bot-prime.md 配置节；类型、默认值、
 * volatile/挂载期口径的唯一出处）。
 * 全名 = yml 树位置 = 插件名.机制名.配置名（深度不限）：
 *   qqBot.{appId, appSecret}
 *   qqBot.localize.{enabled, maxFileMb, retentionDays}
 *   qqBot.whitelist.{private, group}
 *   qqBot.gate.{requireMentionInGroup, ignoreOtherMentions}
 * volatile 粒度以 schema 的 .volatile() 节点为准（dsh-base 任意深度 volatile）。
 */
import type { Volatile } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'

export interface LocalizeConfig {
  /** 媒体本地化总开关。 */
  readonly enabled: boolean
  /** 单文件上限（MB），超出句柄标注 size-overflow 不下载。 */
  readonly maxFileMb: number
  /** 按日期目录滚动的保留天数。 */
  readonly retentionDays: number
}

export interface WhitelistConfig {
  /** 私聊 senderId 白名单，空数组 = 全允许。 */
  readonly private: readonly string[]
  /** 群 groupOpenid 白名单，空数组 = 全允许。 */
  readonly group: readonly string[]
}

export interface GateConfig {
  /** 群聊是否要求 @bot。 */
  readonly requireMentionInGroup: boolean
  /** @了别人没 @bot 的消息是否跳过。 */
  readonly ignoreOtherMentions: boolean
}

export interface QqBotTouchpointConfig {
  /** 绑定的 Client（= 对方 sessionId）；空 = touchpoint 未启用，收件不启动。 */
  readonly clientId: string
  /** 请求超时（ms）。 */
  readonly requestTimeoutMs: number
}

export interface QqBotConfig {
  /** QQ 开放平台 AppID。挂载期。 */
  readonly appId: string
  /** QQ 开放平台 AppSecret。挂载期。 */
  readonly appSecret: string
  /** touchpoint 接入。 */
  readonly touchpoint: QqBotTouchpointConfig
  /** 媒体本地化（volatile 整段）。 */
  readonly localize: Volatile<LocalizeConfig>
  /** 来源白名单（volatile 整段）。 */
  readonly whitelist: Volatile<WhitelistConfig>
  /** mention-gate 开关（volatile 整段）。 */
  readonly gate: Volatile<GateConfig>
}

const localizeSchema: z<any, Volatile<LocalizeConfig>> = z.object({
  enabled: z.boolean().default(true),
  maxFileMb: z.number().default(100),
  retentionDays: z.number().default(7),
}).default({}).volatile() as unknown as z<any, Volatile<LocalizeConfig>>

const whitelistSchema: z<any, Volatile<WhitelistConfig>> = z.object({
  private: z.array(z.string()).default([]),
  group: z.array(z.string()).default([]),
}).default({}).volatile() as unknown as z<any, Volatile<WhitelistConfig>>

const gateSchema: z<any, Volatile<GateConfig>> = z.object({
  requireMentionInGroup: z.boolean().default(false),
  ignoreOtherMentions: z.boolean().default(false),
}).default({}).volatile() as unknown as z<any, Volatile<GateConfig>>

const touchpointSchema: z<any, QqBotTouchpointConfig> = z.object({
  clientId: z.string().default(''),
  requestTimeoutMs: z.number().default(30_000),
}).default({}) as unknown as z<any, QqBotTouchpointConfig>

export const qqBotSchema: z<any, QqBotConfig> = z.object({
  appId: z.string().default(''),
  appSecret: z.string().default(''),
  touchpoint: touchpointSchema,
  localize: localizeSchema,
  whitelist: whitelistSchema,
  gate: gateSchema,
}).default({}) as unknown as z<any, QqBotConfig>
