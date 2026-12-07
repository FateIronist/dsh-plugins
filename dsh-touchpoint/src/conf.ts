/**
 * touchpoint conf 行：每条 = 一个 session（一对 Client + Agent）。
 * sessionId 必填且唯一，同时作为 clientId；model 只作用于该 session 的新建/恢复。
 */
import z from '@deepseek-ai/schemastery'

export interface TouchpointModelConfig {
  provider: string
  model: string
}

export interface TouchpointClientConfig {
  sessionId: string
  model: TouchpointModelConfig
}

export interface TouchpointBehaviorScanConfig {
  /** 预设行为扫描开关；默认开启。 */
  enabled: boolean
  /** 扫描间隔（秒）；宿主 schedule every 最小 60。 */
  intervalSeconds: number
}

export interface TouchpointConfig {
  clients: TouchpointClientConfig[]
  behaviorScan: TouchpointBehaviorScanConfig
}

export const modelSchema: z<any, TouchpointModelConfig> = z.object({
  provider: z.string().default(''),
  model: z.string().default(''),
}).default({}) as unknown as z<any, TouchpointModelConfig>

export const touchpointClientSchema: z<any, TouchpointClientConfig> = z.object({
  sessionId: z.string().required(),
  model: modelSchema,
}).default({}) as unknown as z<any, TouchpointClientConfig>

export const behaviorScanSchema: z<any, TouchpointBehaviorScanConfig> = z.object({
  enabled: z.boolean().default(true),
  intervalSeconds: z.number().min(60).default(300),
}).default({}) as unknown as z<any, TouchpointBehaviorScanConfig>

export const touchpointSchema: z<any, TouchpointConfig> = z.object({
  clients: z.array(touchpointClientSchema).default([]),
  behaviorScan: behaviorScanSchema,
}).default({}) as unknown as z<any, TouchpointConfig>

/** Server 实现方嵌入自己 conf 行的片段：绑定哪个 client + 请求超时。 */
export interface TouchpointServerConfig {
  clientId: string
  requestTimeoutMs: number
}

export const touchpointServerSchema: z<any, TouchpointServerConfig> = z.object({
  clientId: z.string().required(),
  requestTimeoutMs: z.number().default(30_000),
}).default({}) as unknown as z<any, TouchpointServerConfig>
