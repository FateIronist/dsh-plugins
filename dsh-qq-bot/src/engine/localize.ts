/**
 * 媒体本地化（qq-bot-prime §机制）：句柄先行——每个 url 一个文件夹
 * （localize/<日期>/<encodeURIComponent(url)>/），内含下载文件与 handle.json
 * （状态 downloading/done/failed/size-overflow + 元信息）。url 判重复用：
 * 命中即复用；跨日期命中把文件夹搬到今天保热（移动即刷新保留期）。
 * 异步下载回写句柄，每次完成后按保留期扫日期目录顺手清理。
 * 语音附件优先 voice_wav_url（asr_refer_text 原样留在信封），否则取 url。
 */
import { createWriteStream, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { pipeline } from 'node:stream/promises'
import type { QQBotInboundMessage } from '@tencent-connect/qqbot-nodejs'
import type { LogMethods } from '@fateironist/dsh-base'
import type { LocalizeConfig } from '../conf.ts'

export const HANDLE_FILE = 'handle.json'

type InboundAttachment = NonNullable<QQBotInboundMessage['attachments']>[number]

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
  /** 本地化根目录（<datahome>/qq-bot/localize）。 */
  readonly root: string
  readConfig(): LocalizeConfig
  readonly log: LogMethods
  /** 测试注入：替换 fetch 下载。 */
  fetchFn?: typeof fetch
  /** 测试注入：替换 now（ms）。 */
  now?: () => number
}

interface MediaTarget {
  readonly holder: InboundAttachment
  readonly field: 'url' | 'voice_wav_url'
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

function isVoice(attachment: InboundAttachment): boolean {
  const type = attachment.content_type
  return typeof type === 'string' && (type === 'voice' || type.startsWith('audio/'))
}

/** 收集要本地化的字段：语音优先 voice_wav_url，其余取 url；顶层与引用消息一视同仁。 */
function collectTargets(message: QQBotInboundMessage): MediaTarget[] {
  const top = message.attachments ?? []
  const nested = (message.msgElements ?? []).flatMap((element) => element.attachments ?? [])
  const targets: MediaTarget[] = []
  for (const attachment of [...top, ...nested]) {
    if (isVoice(attachment) && typeof attachment.voice_wav_url === 'string' && attachment.voice_wav_url !== '') {
      targets.push({ holder: attachment, field: 'voice_wav_url' })
    } else if (typeof attachment.url === 'string' && attachment.url !== '') {
      targets.push({ holder: attachment, field: 'url' })
    }
  }
  return targets
}

/** 逐附件本地化（同步建/复用文件夹 + 即时改写 url，下载异步）。 */
export async function localizeMessage(message: QQBotInboundMessage, deps: LocalizeDeps): Promise<void> {
  const config = deps.readConfig()
  if (!config.enabled) return
  const now = (deps.now ?? Date.now)()
  // 去重只用于避免重复建目录/下载；同一 url 的每一处字段都要改写（url 有 ttl）。
  const claimed = new Map<string, string>()
  for (const { holder, field } of collectTargets(message)) {
    const url = holder[field]
    if (typeof url !== 'string' || url === '') continue
    let folder = claimed.get(url)
    if (folder === undefined) {
      try {
        folder = claimFolder(url, now, deps)
        claimed.set(url, folder)
      } catch (error) {
        deps.log.error({ event: 'localize.claim.failed', source: { method: 'localizeMessage' }, url }, error)
        continue
      }
    }
    holder[field] = `${folder}（${url}）`
  }
}

/** 建/复用文件夹并写句柄；命中判重则复用（跨日期搬到今天保热）。返回本地绝对路径。 */
export function claimFolder(url: string, now: number, deps: LocalizeDeps): string {
  const name = folderNameOf(url)
  const today = dateDirOf(now)
  const todayDir = join(deps.root, today)

  if (existsSync(deps.root)) {
    for (const dateDir of readdirSync(deps.root)) {
      const candidate = join(deps.root, dateDir, name)
      if (!existsSync(candidate)) continue
      if (dateDir === today) {
        // 同日命中：复用，刷新句柄时间（保热）。
        touchHandle(candidate, now, deps)
        return candidate
      }
      // 跨日期命中：搬到今天保热。
      mkdirSync(todayDir, { recursive: true })
      const target = join(todayDir, name)
      // 目标已存在（同日另一条消息已建）时合并：源里目标缺的文件搬过去，源删除。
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

  const folder = join(todayDir, name)
  mkdirSync(folder, { recursive: true })
  const handlePath = join(folder, HANDLE_FILE)
  if (!existsSync(handlePath)) {
    writeHandle(folder, { status: 'downloading', originalUrl: url, timestamp: now }, deps)
  }
  // 异步下载 + 顺手清理（不阻塞消息流）。
  void downloadInto(folder, url, deps.readConfig(), deps).then(() => {
    sweepExpired(deps)
  }).catch((error: unknown) => {
    deps.log.error({ event: 'localize.download.failed', source: { method: 'claimFolder' }, url }, error)
  })
  return folder
}

async function downloadInto(folder: string, url: string, config: LocalizeConfig, deps: LocalizeDeps): Promise<void> {
  const fetchImpl = deps.fetchFn ?? fetch
  const now = deps.now ?? Date.now
  try {
    const head = await fetchImpl(url, { method: 'HEAD' })
    const length = Number(head.headers.get('content-length') ?? 0)
    if (length > config.maxFileMb * 1024 * 1024) {
      writeHandle(folder, { status: 'size-overflow', originalUrl: url, fileSize: length, timestamp: now() }, deps)
      return
    }
    const res = await fetchImpl(url)
    if (!res.ok || res.body === null) {
      writeHandle(folder, { status: 'failed', originalUrl: url, error: `http ${res.status}`, timestamp: now() }, deps)
      return
    }
    const filePath = join(folder, 'file')
    await pipeline(res.body as unknown as NodeJS.ReadableStream, createWriteStream(filePath))
    const size = statSync(filePath).size
    if (size > config.maxFileMb * 1024 * 1024) {
      rmSync(filePath, { force: true })
      writeHandle(folder, { status: 'size-overflow', originalUrl: url, fileSize: size, timestamp: now() }, deps)
      return
    }
    writeHandle(folder, { status: 'done', originalUrl: url, localPath: filePath, fileSize: size, timestamp: now() }, deps)
  } catch (error) {
    writeHandle(folder, {
      status: 'failed',
      originalUrl: url,
      error: error instanceof Error ? error.message : String(error),
      timestamp: now(),
    }, deps)
  }
}

function writeHandle(folder: string, handle: MediaHandle, deps: LocalizeDeps): void {
  void deps
  writeFileSync(join(folder, HANDLE_FILE), JSON.stringify(handle, null, 2), 'utf8')
}

function touchHandle(folder: string, now: number, deps: LocalizeDeps): void {
  try {
    const handle = JSON.parse(readFileSync(join(folder, HANDLE_FILE), 'utf8')) as MediaHandle
    writeHandle(folder, { ...handle, timestamp: now }, deps)
  } catch {
    // 句柄坏掉不致命：复用已达成，下次自然重建。
  }
}

/** 按保留期扫日期目录：句柄时间戳过期整目录删除。 */
export function sweepExpired(deps: LocalizeDeps): void {
  const config = deps.readConfig()
  const now = (deps.now ?? Date.now)()
  if (!existsSync(deps.root)) return
  for (const dateDir of readdirSync(deps.root)) {
    const dirPath = join(deps.root, dateDir)
    if (!statSync(dirPath).isDirectory()) continue
    for (const name of readdirSync(dirPath)) {
      const folder = join(dirPath, name)
      let ts: number | undefined
      try {
        ts = (JSON.parse(readFileSync(join(folder, HANDLE_FILE), 'utf8')) as MediaHandle).timestamp
      } catch {
        ts = statSync(folder).mtimeMs
      }
      if (ts !== undefined && now - ts > config.retentionDays * DAY_MS) {
        rmSync(folder, { recursive: true, force: true })
      }
    }
  }
}
