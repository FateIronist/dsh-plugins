import z from '@deepseek-ai/schemastery'
import type { Volatile } from '@deepseek-ai/cordis'

/** seed → datahome 的落盘策略（层2）。 */
export const seedRuleValueSchema: z<any, SeedPolicy> = z.union([
  z.const('create-if-not-absent'),
  z.const('overwrite'),
  z.const('replace-with-backup'),
])

/** 多个 seed 树同名文件的预合并策略（层1）。 */
export const seedMergeValueSchema: z<any, SeedMergePolicy> = z.union([
  z.const('use-first'),
  z.const('use-end'),
  z.const('merge'),
])

export const seedSchema: z<any, SeedConfig> = z.object({
  rule: seedRuleValueSchema.default('create-if-not-absent'),
  policy: seedMergeValueSchema.default('merge'),
  rules: z.array(z.object({
    path: z.string().required(),
    rule: seedRuleValueSchema,
    policy: seedMergeValueSchema,
  })).default([]),
}).default({})

export const logLevelSchema: z<any, LogLevel> = z.union([
  z.const('OFF'),
  z.const('ERROR'),
  z.const('WARN'),
  z.const('INFO'),
  z.const('DEBUG'),
])

export const logOutputSchema: z<any, LogOutput> = z.object({
  path: z.string().default(''),
  level: logLevelSchema.required(),
  outputType: z.union([z.const('file')]).default('file'),
  file: z.string().required(),
  maxSize: z.union([z.string(), z.number()]).default('10MB'),
  retentionPeriod: z.union([z.string(), z.number()]).default('7d'),
})

export const logSchema: z<any, any> = z.object({
  outputs: z.array(logOutputSchema).default([]),
}).default({}).volatile()

export const baseSchema: z<any, BaseConfig> = z.object({
  datahome: z.object({
    seed: seedSchema,
  }).default({}),
  log: logSchema,
}).default({})

export interface BaseConfig {
  datahome: DataHomeConfig
  log: Volatile<LogConfig>
}

export interface DataHomeConfig {
  seed: SeedConfig
}

export type SeedPolicy = 'create-if-not-absent' | 'overwrite' | 'replace-with-backup'
export type SeedMergePolicy = 'use-first' | 'use-end' | 'merge'

export interface SeedRule {
  path: string
  /** 层2：seed → datahome 的落盘策略；缺省走顶层 `rule`。 */
  rule?: SeedPolicy
  /** 层1：多个 seed 同名文件的预合并策略；缺省走顶层 `policy`。 */
  policy?: SeedMergePolicy
}

export interface SeedConfig {
  /** 层2 默认落盘策略。 */
  rule: SeedPolicy
  /** 层1 默认预合并策略。 */
  policy: SeedMergePolicy
  rules: SeedRule[]
}

export type LogLevel = 'OFF' | 'ERROR' | 'WARN' | 'INFO' | 'DEBUG'
export interface LogOutput { path: string; level: LogLevel; outputType: 'file'; file: string; maxSize: string | number; retentionPeriod: string | number }
export interface LogConfig { outputs: LogOutput[] }
