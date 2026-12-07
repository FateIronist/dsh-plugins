/**
 * qqNapcat conf 行声明（ws-engine.md / api-engine.md 配置节；类型、默认值、
 * volatile/挂载期口径的唯一出处）。
 * 全名 = yml 树位置 = 插件名.机制名.配置名（深度不限）：
 *   qqNapcat.wsEngine.{wsUrl, wsToken, httpUrl, httpToken, localize.*, whitelist.*}
 *   qqNapcat.apiEngine.{httpUrl, token, queue.capacity, risk.*, timeout.budgetMs}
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
  /** 私聊发送者白名单，空数组 = 全允许。 */
  readonly private: readonly string[]
  /** 群号白名单，空数组 = 全允许。 */
  readonly group: readonly string[]
}

export interface WsEngineConfig {
  /** OneBot 11 WS 地址。挂载期。 */
  readonly wsUrl: string
  /** WS 握手 Bearer，重连实时读（改 token 免重启）。 */
  readonly wsToken: Volatile<string>
  /** NapCat HTTP 基址（get_file 换 url 用）。挂载期。 */
  readonly httpUrl: string
  /** HTTP Bearer，重连实时读。 */
  readonly httpToken: Volatile<string>
  /** 媒体本地化（volatile 整段）。 */
  readonly localize: Volatile<LocalizeConfig>
  /** 全局来源白名单（volatile 整段）。 */
  readonly whitelist: Volatile<WhitelistConfig>
}

export interface QueueConfig {
  /** 队尾阻塞容量。 */
  readonly capacity: number
}

export interface RiskConfig {
  /** 基础延迟（全局通用，不区分 action）。 */
  readonly baseMs: number
  /** 文本类每字延迟。 */
  readonly perCharMs: number
  /** 随机浮动上限。 */
  readonly jitterMs: number
  /** delay 上限，超出取配置值。 */
  readonly maxDelayMs: number
}

export interface TimeoutConfig {
  /** 整条调用总预算（timeout filter 算 timeoutTime 用）。 */
  readonly budgetMs: number
}

export interface ApiEngineConfig {
  /** NapCat HTTP 基址，全址收死在配置，工具不可覆盖。挂载期。 */
  readonly httpUrl: string
  /** HTTP Bearer。 */
  readonly token: Volatile<string>
  /** 阻塞队列（volatile 整段）。 */
  readonly queue: Volatile<QueueConfig>
  /** risk filter 延迟参数（volatile 整段）。 */
  readonly risk: Volatile<RiskConfig>
  /** timeout filter 预算（volatile 整段）。 */
  readonly timeout: Volatile<TimeoutConfig>
}

export interface QqNapcatTouchpointConfig {
  /** = touchpoint.clients[].sessionId；空则收件不启动。 */
  readonly clientId: string
  readonly requestTimeoutMs: number
}

export interface QqNapcatConfig {
  readonly wsEngine: WsEngineConfig
  readonly apiEngine: ApiEngineConfig
  readonly touchpoint: QqNapcatTouchpointConfig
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

export const wsEngineSchema: z<any, WsEngineConfig> = z.object({
  wsUrl: z.string().default('ws://127.0.0.1:3000'),
  wsToken: z.string().default('').volatile(),
  httpUrl: z.string().default('http://127.0.0.1:3000'),
  httpToken: z.string().default('').volatile(),
  localize: localizeSchema,
  whitelist: whitelistSchema,
}).default({}) as unknown as z<any, WsEngineConfig>

const queueSchema: z<any, Volatile<QueueConfig>> = z.object({
  capacity: z.number().default(100),
}).default({}).volatile() as unknown as z<any, Volatile<QueueConfig>>

const riskSchema: z<any, Volatile<RiskConfig>> = z.object({
  baseMs: z.number().default(500),
  perCharMs: z.number().default(50),
  jitterMs: z.number().default(300),
  maxDelayMs: z.number().default(10000),
}).default({}).volatile() as unknown as z<any, Volatile<RiskConfig>>

const timeoutSchema: z<any, Volatile<TimeoutConfig>> = z.object({
  budgetMs: z.number().default(60000),
}).default({}).volatile() as unknown as z<any, Volatile<TimeoutConfig>>

export const apiEngineSchema: z<any, ApiEngineConfig> = z.object({
  httpUrl: z.string().default('http://127.0.0.1:3000'),
  token: z.string().default('').volatile(),
  queue: queueSchema,
  risk: riskSchema,
  timeout: timeoutSchema,
}).default({}) as unknown as z<any, ApiEngineConfig>

const touchpointSchema: z<any, QqNapcatTouchpointConfig> = z.object({
  clientId: z.string().default(''),
  requestTimeoutMs: z.number().default(30000),
}).default({}) as unknown as z<any, QqNapcatTouchpointConfig>

export const qqNapcatSchema: z<any, QqNapcatConfig> = z.object({
  wsEngine: wsEngineSchema,
  apiEngine: apiEngineSchema,
  touchpoint: touchpointSchema,
}).default({}) as unknown as z<any, QqNapcatConfig>
