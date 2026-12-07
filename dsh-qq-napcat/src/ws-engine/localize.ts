/**
 * 媒体本地化（ws-engine.md §机制）：句柄先行——每个 url 一个文件夹
 * （localize/<日期>/<encodeURIComponent(url)>/），内含下载文件与 handle.json
 * （状态 downloading/done/failed/size-overflow + 元信息）。url 判重复用：
 * 命中即把文件夹移动到今天日期下保热（移动即刷新保留期）。异步下载回写
 * 句柄，每次完成后按保留期扫日期目录顺手清理。file 段先经 get_file 换 url
 * （本机制唯一允许的 NapCat HTTP 调用）。单文件超限建句柄标注不下载。
 */
import { createWriteStream, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { pipeline } from 'node:stream/promises'
import type { LogMethods } from '@fateironist/dsh-base'
import type { LocalizeConfig } from '../conf.ts'
import type { MessageSegment } from './receive.ts'

export const HANDLE_FILE = 'handle.json'

export interface MediaHandle {
  status: 'downloading' | 'done' | 'failed' | 'size-overflow'
  originalUrl: string
  localPath?: string
  fileSize?: number
  error?: string
  /** 本地化时刻时间戳（ms）。 */
  timestamp: number
}

export interface LocalizeDeps {
  /** 本地化根目录（<datahome>/dsh-qq-napcat/ws-engine/localize）。 */
  readonly root: string
  readConfig(): LocalizeConfig
  readonly log: LogMethods
  /** file 段只有 file_id 时经 get_file 换 url（受限 NapCat HTTP 调用）。 */
  resolveFileUrl(fileId: string): Promise<string | undefined>
  /** 测试注入：替换 fetch 下载。 */
  fetchFn?: typeof fetch
  /** 测试注入：替换 now（ms）。 */
  now?: () => number
}

const DAY_MS = 24 * 60 * 60 * 1000

function dateDirOf(now: number): string {
  const d = new Date(now)
  const mm = String(d.getMonth() + 1).padStart(2, '0')
  const dd = String(d.getDate()).padStart(2, '0')
  return `${d.getFullYear()}-${mm}-${dd}`
}

/** url → 文件夹名：encodeURIComponent 保证单一层级。 */
export function folderNameOf(url: string): string {
  return encodeURIComponent(url)
}

/** 在保留期内/外判定：文件夹时间戳 + retentionDays。 */
function isExpired(ts: number, now: number, retentionDays: number): boolean {
  return now - ts > retentionDays * DAY_MS
}

/** 逐段本地化（同步建句柄 + 即时改写段内 url，下载异步）。 */
export async function localizeSegments(event: { message?: unknown }, deps: LocalizeDeps): Promise<void> {
  const config = deps.readConfig()
  if (!config.enabled) return
  const now = deps.now ?? Date.now
  const segments = Array.isArray(event.message) ? event.message as MessageSegment[] : []
  for (const segment of segments) {
    const data = segment.data ?? {}
    const hasMedia = typeof data['url'] === 'string' || typeof data['file_id'] === 'string'
    if (!hasMedia) continue

    let url = typeof data['url'] === 'string' ? data['url'] as string : undefined
    if (url === undefined && typeof data['file_id'] === 'string') {
      try {
        url = await deps.resolveFileUrl(data['file_id'] as string)
      } catch (error) {
        deps.log.warn({ event: 'localize.get_file.failed', source: { method: 'localizeSegments' }, fileId: data['file_id'] }, error)
      }
      if (url === undefined) continue
    }
    if (url === undefined || url === '') continue

    const folder = claimFolder(url, now(), deps)
    // 即时改写：本地地址（原 url）——Agent 优先读本地，异常回退原地址。
    data['url'] = `${folder}（${url}）`
  }
}

/** 建/复用文件夹并写句柄；命中判重则移动到今天日期下。返回本地绝对路径。 */
export function claimFolder(url: string, now: number, deps: LocalizeDeps): string {
  const config = deps.readConfig()
  const name = folderNameOf(url)
  const todayDir = join(deps.root, dateDirOf(now))

  // 判重：各日期目录下找同名文件夹，命中即移动到今天保热。
  if (existsSync(deps.root)) {
    for (const dateDir of readdirSync(deps.root)) {
      const candidate = join(deps.root, dateDir, name)
      if (dateDir !== dateDirOf(now) && existsSync(candidate)) {
        mkdirSync(todayDir, { recursive: true })
        const target = join(todayDir, name)
        // 判重复用：rename 目标已存在（同日另一消息已建）时 ENOTEMPTY 会令整段
        // 本地化降级（e2e 缺陷 D7）——改合并：源里目标缺的文件搬过去，源删除。
        if (existsSync(target)) {
          for (const entry of readdirSync(candidate)) {
            if (!existsSync(join(target, entry))) renameSync(join(candidate, entry), join(target, entry))
          }
          rmSync(candidate, { recursive: true, force: true })
        } else {
          renameSync(candidate, target)
        }
        touchHandle(target, now, deps)
        return target
      }
    }
  }

  const folder = join(todayDir, name)
  mkdirSync(folder, { recursive: true })
  const handlePath = join(folder, HANDLE_FILE)
  if (!existsSync(handlePath)) {
    writeHandle(folder, { status: 'downloading', originalUrl: url, timestamp: now }, deps)
  }
  // 异步下载 + 顺手清理（不阻塞消息流）。
  void downloadInto(folder, url, config, deps).then(() => {
    sweepExpired(deps)
  }).catch((error: unknown) => {
    deps.log.error({ event: 'localize.download.failed', source: { method: 'claimFolder' }, url }, error)
  })
  return folder
}

async function downloadInto(folder: string, url: string, config: LocalizeConfig, deps: LocalizeDeps): Promise<void> {
  const fetchImpl = deps.fetchFn ?? fetch
  try {
    const head = await fetchImpl(url, { method: 'HEAD' })
    const length = Number(head.headers.get('content-length') ?? 0)
    if (length > config.maxFileMb * 1024 * 1024) {
      writeHandle(folder, { status: 'size-overflow', originalUrl: url, fileSize: length, timestamp: Date.now() }, deps)
      return
    }
    const res = await fetchImpl(url)
    if (!res.ok || res.body === null) {
      writeHandle(folder, { status: 'failed', originalUrl: url, error: `http ${res.status}`, timestamp: Date.now() }, deps)
      return
    }
    const filePath = join(folder, 'file')
    await pipeline(res.body as unknown as NodeJS.ReadableStream, createWriteStream(filePath))
    const size = statSync(filePath).size
    if (size > config.maxFileMb * 1024 * 1024) {
      rmSync(filePath, { force: true })
      writeHandle(folder, { status: 'size-overflow', originalUrl: url, fileSize: size, timestamp: Date.now() }, deps)
      return
    }
    writeHandle(folder, { status: 'done', originalUrl: url, localPath: filePath, fileSize: size, timestamp: Date.now() }, deps)
  } catch (error) {
    writeHandle(folder, {
      status: 'failed',
      originalUrl: url,
      error: error instanceof Error ? error.message : String(error),
      timestamp: Date.now(),
    }, deps)
  }
}

function writeHandle(folder: string, handle: MediaHandle, deps: LocalizeDeps): void {
  writeFileSync(join(folder, HANDLE_FILE), JSON.stringify(handle, null, 2), 'utf8')
}

function touchHandle(folder: string, now: number, deps: LocalizeDeps): void {
  try {
    const handle = JSON.parse(readFileSync(join(folder, HANDLE_FILE), 'utf8')) as MediaHandle
    writeHandle(folder, { ...handle, timestamp: now }, deps)
  } catch {
    // 句柄坏掉不致命：复用已达成，下次下载自然重建。
    void deps
  }
}

/** 按保留期扫日期目录：句柄时间戳过期整目录删除。 */
export function sweepExpired(deps: LocalizeDeps): void {
  const config = deps.readConfig()
  const now = (deps.now ?? Date.now)()
  if (!existsSync(deps.root)) return
  for (const dateDir of readdirSync(deps.root)) {
    const dirPath = join(deps.root, dateDir)
    for (const name of readdirSync(dirPath)) {
      const folder = join(dirPath, name)
      let ts: number | undefined
      try {
        ts = (JSON.parse(readFileSync(join(folder, HANDLE_FILE), 'utf8')) as MediaHandle).timestamp
      } catch {
        ts = statSync(folder).mtimeMs
      }
      if (ts !== undefined && isExpired(ts, now, config.retentionDays)) {
        rmSync(folder, { recursive: true, force: true })
      }
    }
  }
}
