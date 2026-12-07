/**
 * companionBot conf 行声明：每个字段的类型、默认值、volatile/挂载期口径的唯一出处。
 * 全名 = yml 树位置 = 插件名.机制名.配置名（深度不限）：
 *   companionBot.subscription.{preset, sessionId, buffer.*, model.*}
 *   companionBot.agent-base.permission.*
 *   companionBot.system-injection.system[]
 * 机制名与设计文档名对齐（subscription / agent-base / system-injection）；
 * volatile 粒度以 schema 的 .volatile() 节点为准（dsh-base 任意深度 volatile）。
 */
import type { Volatile } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'

export type ApprovalPolicyName = 'ask' | 'never'
export type SandboxModeName = 'read-only' | 'workspace-write' | 'danger-full-access'

export interface PermissionConfig {
  /** 越界后行为：ask 找人批 / never 直接拒（无人值守必须 never）。 */
  approval: ApprovalPolicyName
  /** 会话边界：read-only / workspace-write / danger-full-access。 */
  sandbox: SandboxModeName
}

export interface BufferConfig {
  /** 缓冲条数上限，满即 flush。 */
  size: number
  /** 节拍超时：队列空->非空才走表，到点必 flush。 */
  timeoutMs: number
}

export interface ModelConfig {
  /** 模型提供方；空 = 跟随宿主默认模型。 */
  provider: string
  /** 模型名；空 = 跟随宿主默认模型。 */
  model: string
}

export interface SubscriptionConfig {
  /** 本插件所属 agent preset id（session 按 header.agentPreset 归组）。挂载期。 */
  preset: string
  /** 唤醒优先复用的 session id；空 = 取本预设最新 session。挂载期。 */
  sessionId: string
  /** 攒批缓冲（volatile）。 */
  buffer: Volatile<BufferConfig>
  /** 新建 agent 的模型选择（volatile）；双空 = 跟随宿主默认模型。 */
  model: Volatile<ModelConfig>
}

export interface AgentBaseConfig {
  /** 权限钉扎期望值（volatile，投递前现读现钉）。 */
  permission: Volatile<PermissionConfig>
}

export interface SystemSectionConfig {
  /** 段名：官方人格位遮蔽全局同名段；其余 companion-bot:<机制名>。 */
  name: string
  /** 数值位置，升序；同 order 按名称排。 */
  order: number
  /** md 正文路径，锚 $datahome 根的相对路径（/ 或 $datahome/ 前缀均可）。 */
  file: string
}

export interface SystemInjectionConfig {
  /** system-prompt 注入清单（数组 volatile；增删/name/order 需重挂，已有成员 file/正文实时）。 */
  system: Volatile<SystemSectionConfig[]>
}

export interface CompanionBotConfig {
  subscription: SubscriptionConfig
  'agent-base': AgentBaseConfig
  'system-injection': SystemInjectionConfig
}

export const permissionSchema: z<any, Volatile<PermissionConfig>> = z.object({
  approval: z.union([z.const('ask'), z.const('never')]).default('never'),
  sandbox: z.union([
    z.const('read-only'),
    z.const('workspace-write'),
    z.const('danger-full-access'),
  ]).default('danger-full-access'),
}).default({}).volatile() as unknown as z<any, Volatile<PermissionConfig>>

export const bufferSchema: z<any, Volatile<BufferConfig>> = z.object({
  size: z.number().default(10),
  timeoutMs: z.number().default(5000),
}).default({}).volatile() as unknown as z<any, Volatile<BufferConfig>>

export const modelSchema: z<any, Volatile<ModelConfig>> = z.object({
  provider: z.string().default(''),
  model: z.string().default(''),
}).default({}).volatile() as unknown as z<any, Volatile<ModelConfig>>

export const subscriptionSchema: z<any, SubscriptionConfig> = z.object({
  preset: z.string().default('companion-bot'),
  sessionId: z.string().default(''),
  buffer: bufferSchema,
  model: modelSchema,
}).default({}) as z<any, SubscriptionConfig>

export const agentBaseSchema: z<any, AgentBaseConfig> = z.object({
  permission: permissionSchema,
}).default({}) as z<any, AgentBaseConfig>

export const systemSchema: z<any, Volatile<SystemSectionConfig[]>> = z.array(z.object({
  name: z.string().required(),
  order: z.number().default(0),
  file: z.string().required(),
})).default([
  { name: 'companion-bot:character', order: 0, file: '/companion-bot/system/character.md' },
  { name: 'companion-bot:touchpoint-client', order: 290, file: '/companion-bot/system/touchpoint-client.md' },
  { name: 'companion-bot:schedules', order: 295, file: '/companion-bot/system/schedules.md' },
  { name: 'companion-bot:agent-base', order: 408, file: '/companion-bot/system/agentbase.md' },
]).volatile() as unknown as z<any, Volatile<SystemSectionConfig[]>>

export const systemInjectionSchema: z<any, SystemInjectionConfig> = z.object({
  system: systemSchema,
}).default({}) as z<any, SystemInjectionConfig>

export const companionBotSchema: z<any, CompanionBotConfig> = z.object({
  subscription: subscriptionSchema,
  'agent-base': agentBaseSchema,
  'system-injection': systemInjectionSchema,
}).default({}) as z<any, CompanionBotConfig>
