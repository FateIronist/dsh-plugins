import { readFileSync, watch } from 'node:fs'
import { basename, dirname } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import type { Volatile } from '@deepseek-ai/cordis'
import type z from '@deepseek-ai/schemastery'
import { parse as parseYaml } from 'yaml'
import { coerceBySchema, deepEqual, getPath, isLiveRef, materialize, resolveBySchema } from './merge.ts'
import { readLive, writeLive } from './volatile.ts'
import { moduleLog } from '../log.ts'

type Schema = z<any, any>

interface VolatileAnchor {
  /** 相对段根的点路径（如 filter.bufferQueue）。 */
  path: string
  ref: Volatile<unknown>
}

interface WatchSection {
  key: string
  schema: Schema | undefined
  ref: Volatile<unknown> | null
  snapshot: unknown
  /** 深层 volatile 子路径热更锚点（整段 volatile 时为空，走 ref 全量热更）。 */
  volatileAnchors: VolatileAnchor[]
  /** 剥掉 volatile 子路径后的快照——挂载期差异报警基准。 */
  snapshotRemainder: unknown
}

/** 收集 schema 树上全部 volatile 标记的固定路径（相对段根，点号连接）。
 *  动态容器内 schemastery 校验已禁 volatile，此处只沿 object dict 下钻即合规。 */
export function volatileSubPaths(schema: Schema | undefined): string[] {
  const walk = (node: Schema | undefined, trail: string[]): string[] => {
    if (node === undefined) return []
    if ((node as { meta?: { volatile?: boolean } }).meta?.volatile === true) return [trail.join('.')]
    const dict = (node as { dict?: Record<string, Schema> }).dict
    if (dict === undefined) return []
    return Object.entries(dict).flatMap(([key, child]) => walk(child, [...trail, key]))
  }
  return walk(schema, []).filter((path) => path !== '')
}

function isPlainValue(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value) && !isLiveRef(value)
}

/** 深拷贝并删除给定路径的叶子（剥掉 volatile 子路径，剩余部分做挂载期比对）。 */
function omitPaths(value: unknown, paths: readonly string[]): unknown {
  if (paths.length === 0) return value
  const groups = new Map<string, string[]>()
  for (const path of paths) {
    const [head, ...rest] = path.split('.')
    groups.set(head!, [...(groups.get(head!) ?? []), ...rest])
  }
  if (Array.isArray(value)) return value
  if (!isPlainValue(value)) return value
  const out: Record<string, unknown> = { ...value }
  for (const [head, rest] of groups) {
    if (!(head in out)) continue
    if (rest.length === 0 || rest[0] === '') {
      delete out[head]
    } else {
      out[head] = omitPaths(out[head], rest)
    }
  }
  return out
}

export class ConfWatch {
  private readonly log
  private readonly confPath: string
  private readonly sections = new Map<string, WatchSection>()
  private disposeWatcher: (() => void) | undefined
  private readonly warned = new Map<string, unknown>()

  constructor(private readonly ctx: Context, options: { confPath: string }) {
    this.confPath = options.confPath
    this.log = moduleLog(this.ctx.logger, 'src/conf/watch.ts')
  }

  register(key: string, schema: Schema | undefined, refOrValue: unknown, volatilePaths: string[] = []): void {
    const snapshot = readLive(refOrValue)
    const volatileAnchors = volatilePaths
      .map((path) => ({ path, ref: getPath(snapshot, path) }))
      .filter((entry): entry is VolatileAnchor => isLiveRef(entry.ref))
    this.sections.set(key, {
      key,
      schema,
      ref: isLiveRef(refOrValue) ? refOrValue : null,
      snapshot,
      volatileAnchors,
      snapshotRemainder: omitPaths(snapshot, volatileAnchors.map((anchor) => anchor.path)),
    })
  }

  start(): void {
    const dir = dirname(this.confPath)
    const file = basename(this.confPath)
    let timer: NodeJS.Timeout | undefined
    const watcher = watch(dir, (_eventType, filename) => {
      if (filename !== file) return
      clearTimeout(timer)
      timer = setTimeout(() => {
        this.log.info({ event: 'conf.watch.debounced', source: { method: 'startBuiltinWatch' }, file: this.confPath, sections: this.sections.size })
        try {
          this.refresh()
        } catch (error) {
          this.log.error({ event: 'conf.watch.refresh.failed', source: { method: 'startBuiltinWatch' }, file: this.confPath }, error)
        }
      }, 100)
    })
    watcher.on('error', (error: unknown) => {
      this.log.warn({ event: 'conf.watch.error', source: { method: 'startBuiltinWatch' }, file: this.confPath, message: '内置监听出错，热更暂停至下次重挂' }, error)
    })
    this.disposeWatcher = () => {
      clearTimeout(timer)
      watcher.close()
    }
    this.log.info({ event: 'conf.watch.listening', source: { method: 'start' }, file: this.confPath })
  }

  stop(): void {
    this.sections.clear()
    this.warned.clear()
    if (this.disposeWatcher !== undefined) {
      this.disposeWatcher()
      this.disposeWatcher = undefined
    }
  }

  refresh(): void {
    let doc: unknown
    try {
      doc = parseYaml(readFileSync(this.confPath, 'utf8'))
    } catch (error) {
      this.log.error({ event: 'conf.watch.read.failed', source: { method: 'refresh' }, file: this.confPath, message: 'conf.yml 解析失败，全部配置保留旧值' }, error)
      return
    }
    for (const section of this.sections.values()) {
      this.applySection(doc, section)
    }
  }

  private applySection(doc: unknown, section: WatchSection): void {
    const raw = getPath(doc, section.key)
    if (raw === undefined) {
      this.warned.delete(section.key)
      return
    }
    const warn = (message: string): void => { this.log.warn({ event: 'conf.type.coerced', source: { method: 'applySection' }, section: section.key, message }) }
    const coerced = coerceBySchema(section.schema, raw, section.key, warn)
    const onError = (path: string, error: unknown): void => {
      this.log.error({
        event: 'conf.key.rejected',
        source: { method: 'applySection' },
        section: section.key,
        path,
        message: `conf.yml ${path} 键校验失败，已保留旧值；修正后保存即重试`,
      }, error)
    }
    const parsed = section.schema === undefined
      ? coerced
      : materialize(resolveBySchema(section.schema, coerced, section.key, onError))
    if (parsed === undefined) {
      this.warned.delete(section.key)
      return
    }
    if (section.ref !== null) {
      if (!deepEqual(parsed, readLive(section.ref))) {
        writeLive(section.ref, parsed)
        this.log.info({ event: 'conf.section.hot-applied', source: { method: 'applySection' }, section: section.key })
      }
      this.warned.delete(section.key)
      return
    }
    // 深层 volatile：逐锚点热提交（parsed 已物化，锚点位置是普通值）
    for (const anchor of section.volatileAnchors) {
      const next = getPath(parsed, anchor.path)
      if (next === undefined) continue
      if (!deepEqual(next, readLive(anchor.ref))) {
        writeLive(anchor.ref, next)
        this.log.info({ event: 'conf.path.hot-applied', source: { method: 'applySection' }, section: section.key, path: anchor.path })
      }
    }
    // 挂载期剩余：剥掉 volatile 子路径后与基准比对，差异报警不改动运行值
    const remainder = omitPaths(parsed, section.volatileAnchors.map((anchor) => anchor.path))
    if (deepEqual(remainder, section.snapshotRemainder)) {
      this.warned.delete(section.key)
      return
    }
    if (!deepEqual(this.warned.get(section.key), parsed)) {
      this.log.warn({
        event: 'conf.section.remount-required',
        source: { method: 'applySection' },
        section: section.key,
        message: '非 volatile 段已变更，重启后生效（运行中的值未改动）',
      })
      this.warned.set(section.key, parsed)
    }
  }
}
