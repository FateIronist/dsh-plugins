import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import type z from '@deepseek-ai/schemastery'
import { parse as parseYaml, parseDocument, stringify as stringifyYaml } from 'yaml'
import { coerceBySchema, deepMerge, finalize, isLiveRef, materialize, preserveLiveRefs, resolveBySchema } from './merge.ts'
import { mockLive } from './volatile.ts'
import { moduleLog } from '../log.ts'

export interface BootOptions<T> {
  rowKey: string
  rowSchema: z<any, T>
  dataHome: string
}

export function confFilePath(dataHome: string): string {
  return join(dataHome, 'conf', 'conf.yml')
}

const GENERATED_HEADER = [
  '# dsh-base 配置 —— 全部配置的唯一真相。',
  '# 写了的键赢；没写的键降级用 cordis.patch.yml 注入值。',
  '# volatile 段（含任意深度 volatile 子路径）保存即热更；其余段改完重启生效。',
  '# 改坏别怕：解析失败自动回退 cordis 值并打 error 日志；删掉本文件 = 纯 cordis 语义。',
  '',
].join('\n')

export function bootConf<T>(ctx: Context, cordisConfig: T | undefined, options: BootOptions<T>): T {
  const logger = moduleLog(ctx.logger, 'src/conf/boot.ts')
  const confPath = confFilePath(options.dataHome)

  const cordisPlain = materialize(cordisConfig ?? {} as T)
  try {
    mkdirSync(dirname(confPath), { recursive: true })
    if (!existsSync(confPath)) {
      writeFileSync(confPath, GENERATED_HEADER + stringifyYaml({ [options.rowKey]: cordisPlain }), 'utf8')
      logger.info({ event: 'conf.bootstrapped', source: { method: 'bootConf' }, file: confPath, row: options.rowKey })
    } else {
      const added = fillMissingRow(confPath, options.rowKey, cordisPlain)
      if (added.length > 0) {
        logger.info({ event: 'conf.bootstrap.filled', source: { method: 'bootConf' }, file: confPath, row: options.rowKey, keys: added })
      }
    }
  } catch (error) {
    logger.error({ event: 'conf.bootstrap.failed', source: { method: 'bootConf' }, file: confPath }, error)
  }

  let fileDoc: unknown
  try {
    fileDoc = parseYaml(readFileSync(confPath, 'utf8'))
  } catch (error) {
    logger.error({ event: 'conf.read.failed', source: { method: 'bootConf' }, file: confPath, message: 'conf.yml 解析失败，回退纯 cordis 配置' }, error)
    return cordisConfig ?? {} as T
  }

  const fileSection = (fileDoc as Record<string, unknown> | null)?.[options.rowKey]
  if (fileSection === undefined || fileSection === null) {
    logger.debug({ event: 'conf.row.absent', source: { method: 'bootConf' }, row: options.rowKey, message: 'conf.yml 未配置本行，纯 cordis 语义' })
    return cordisConfig ?? {} as T
  }

  const warn = (message: string): void => { logger.warn({ event: 'conf.type.coerced', source: { method: 'bootConf' }, row: options.rowKey, message }) }
  const coerced = coerceBySchema(options.rowSchema, fileSection, options.rowKey, warn)
  const merged = deepMerge(cordisPlain, coerced)

  const dict: Record<string, z<any, any> | undefined> = (options.rowSchema as unknown as { dict?: Record<string, z<any, any> > }).dict ?? {}
  const mergedRecord = merged as Record<string, unknown>
  for (const key of new Set([...Object.keys(mergedRecord), ...Object.keys(dict)])) {
    const sectionSchema = dict[key]
    if (sectionSchema === undefined) continue
    const onError = (path: string, error: unknown): void => {
      logger.error({
        event: 'conf.key.rejected',
        source: { method: 'bootConf' },
        row: options.rowKey,
        section: key,
        path,
        message: `conf.yml ${path} 键校验失败，已保留旧值；修正后保存即重试`,
      }, error)
    }
    const resolved = resolveBySchema(sectionSchema, mergedRecord[key], `${options.rowKey}.${key}`, onError)
    if (resolved !== undefined) {
      // 保留解析产物里的深层 volatile 活引用（schemastery resolve 自动包），
      // 整树 materialize 会把深层热更点杀死
      mergedRecord[key] = preserveLiveRefs(resolved)
    }
  }

  const cordisForFinalize = { ...(cordisConfig as Record<string, unknown> ?? {}) }
  for (const [key, sectionSchema] of Object.entries(dict)) {
    const meta = (sectionSchema as { meta?: { volatile?: boolean } } | undefined)?.meta
    if (meta?.volatile !== true) continue
    if (isLiveRef(cordisForFinalize[key])) continue
    if (isLiveRef(mergedRecord[key])) continue // schemastery 已包（顶层或深层 resolve 产物）
    cordisForFinalize[key] = mockLive(mergedRecord[key])
  }

  const eff = finalize(cordisForFinalize as T, mergedRecord)
  logger.info({ event: 'conf.booted', source: { method: 'bootConf' }, row: options.rowKey, file: confPath })
  return eff
}

function fillMissingRow(confPath: string, rowKey: string, cordisValue: unknown): string[] {
  const doc = parseDocument(readFileSync(confPath, 'utf8'))
  if (doc.errors.length > 0) return []
  const added: string[] = []
  const existing = (doc.toJS() as Record<string, unknown> | null)?.[rowKey]
  if (existing === undefined || existing === null) {
    doc.set(rowKey, cordisValue)
    added.push(rowKey)
  } else {
    fillMissingKeys(doc, [rowKey], existing, cordisValue, added)
  }
  if (added.length > 0) writeFileSync(confPath, doc.toString(), 'utf8')
  return added
}

function fillMissingKeys(doc: YamlDoc, path: string[], existing: unknown, source: unknown, added: string[]): void {
  if (!isPlainObject(existing) || !isPlainObject(source)) return
  for (const [key, sourceValue] of Object.entries(source)) {
    const existingValue = existing[key]
    if (existingValue === undefined) {
      doc.setIn([...path, key], sourceValue)
      added.push([...path, key].join('.'))
    } else {
      fillMissingKeys(doc, [...path, key], existingValue, sourceValue, added)
    }
  }
}

interface YamlDoc {
  set: (key: string, value: unknown) => unknown
  setIn: (path: string[], value: unknown) => unknown
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
