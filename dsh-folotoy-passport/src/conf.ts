import z from '@deepseek-ai/schemastery'
import type { Volatile } from '@deepseek-ai/cordis'

export interface FolotoyTouchpointConfig {
  /** 绑定的 Client（= 对方 sessionId）；空 = touchpoint 未启用，收件不启动。 */
  clientId: string
  /** 请求超时（ms）。 */
  requestTimeoutMs: number
}

export interface FolotoyPassportConfig {
  wsServer: {
    host: string
    port: number
    token: Volatile<string>
  }
  req: {
    timeoutMs: Volatile<number>
  }
  localize: {
    retentionDays: Volatile<number>
  }
  touchpoint: FolotoyTouchpointConfig
}

export const FolotoyPassportSchema: z<any, FolotoyPassportConfig> = z.object({
  wsServer: z.object({
    host: z.string().default('127.0.0.1').description('挂载期：WS + HTTP 同端口监听地址'),
    port: z.number().default(47213).description('挂载期：WS + HTTP 同端口监听端口'),
    token: z.string().default('').volatile().description('volatile：upgrade /req 校验 token，空则允许无认证连接'),
  }).default({}),
  req: z.object({
    timeoutMs: z.number().default(3000).volatile().description('volatile：等硬件回复的超时时间（毫秒）'),
  }).default({}),
  localize: z.object({
    retentionDays: z.number().default(7).volatile().description('volatile：本地文件保留天数'),
  }).default({}),
  touchpoint: z.object({
    clientId: z.string().default('').description('挂载期：绑定 touchpoint Client；空则收件不启动'),
    requestTimeoutMs: z.number().default(30000).description('挂载期：请求超时'),
  }).default({}),
}).default({}) as z<any, FolotoyPassportConfig>
