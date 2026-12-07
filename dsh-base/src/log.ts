import { Service, type Context, type LoggerType, type Message } from '@deepseek-ai/cordis'
import type { Volatile } from '@deepseek-ai/cordis'
import { createWriteStream, type WriteStream } from 'node:fs'
import { mkdir, readdir, stat, unlink, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { readLive } from './conf/volatile.ts'
import type { Conf } from './conf.ts'
import type { DataHome } from './data-home.ts'
import type { LogConfig, LogLevel, LogOutput } from './schema.ts'

declare module '@deepseek-ai/cordis' {
  interface Context {
    log: Log
  }
}

export type { LogConfig, LogLevel, LogOutput }

export interface LogMethods {
  error: (fields: unknown, ...rest: unknown[]) => void
  warn: (fields: unknown, ...rest: unknown[]) => void
  info: (fields: unknown, ...rest: unknown[]) => void
  debug: (fields: unknown, ...rest: unknown[]) => void
}

export function moduleLog(logger: LogMethods, file: string): LogMethods {
  const bind = (type: LoggerType) => (fields: unknown, ...rest: unknown[]) => {
    if (isRecord(fields)) {
      const explicit = isRecord(fields.source) ? fields.source : {}
      logger[type]({ ...fields, source: { file, ...explicit } }, ...rest)
    } else {
      logger[type](fields, ...rest)
    }
  }
  return { error: bind('error'), warn: bind('warn'), info: bind('info'), debug: bind('debug') }
}

const LEVEL_TYPES: Record<LogLevel, ReadonlySet<LoggerType>> = {
  OFF: new Set(),
  ERROR: new Set(['error']),
  WARN: new Set(['error', 'warn']),
  INFO: new Set(['error', 'warn', 'info']),
  DEBUG: new Set(['error', 'warn', 'info', 'debug']),
}

export class Log extends Service {
  private writer?: FileLogWriter

  constructor(
    ctx: Context,
    private readonly datahome: DataHome,
    private readonly conf: Conf,
  ) {
    super(ctx, 'log')
  }

  async start(): Promise<void> {
    this.writer = new FileLogWriter(this.ctx, this.datahome.getPath())
    this.ctx.logger.exporter({
      colors: false,
      levels: { default: 3 },
      export: (message) => {
        try {
          const cfg = this.conf.get<{ log: Volatile<LogConfig> }>('base').log
          this.exportMessage(message, cfg)
        } catch {
          // conf 尚未 ready 的日志直接丢弃，避免启动期日志阻塞
        }
      },
    })
    this.ctx.effect(() => () => { void this.writer?.close() })
  }

  protected [Service.init](): void {
    void this.start()
  }

  async stop(): Promise<void> {
    await this.writer?.close()
  }

  private exportMessage(message: Message, cfgRef: LogConfig | Volatile<LogConfig>): void {
    const cfg = readLive(cfgRef)
    const outputs = cfg.outputs ?? []
    const pathRules = outputs.filter((o): o is LogOutput => Boolean(o.path))
    const fallbacks = outputs.filter((o) => !o.path)
    const name = message.name ?? ''
    const matched = name ? pathRules.filter((o) => matchesPath(name, o.path)) : []
    const targets = matched.length > 0 ? matched : fallbacks
    if (targets.length === 0) return
    const record = formatRecord(message)
    for (const output of targets) {
      if (output.outputType !== 'file') continue
      if (!LEVEL_TYPES[output.level].has(message.type)) continue
      const file = join(this.datahome.getPath(), 'logs', output.file)
      const maxSize = parseSize(output.maxSize)
      const retentionDays = parseDuration(output.retentionPeriod)
      this.writer?.write(record, file, maxSize, retentionDays)
    }
  }
}

export function matchesPath(name: string, path: string): boolean {
  const normalized = name.replace(/\./g, '/')
  const normalizedPath = path.replace(/\./g, '/')
  return normalizedPath.endsWith('/') ? normalized.startsWith(normalizedPath) : normalized === normalizedPath
}

export function parseSize(value: string | number): number {
  if (typeof value === 'number') return value
  const match = value.trim().match(/^(\d+(?:\.\d+)?)\s*(B|KB|MB|GB)?$/i)
  if (!match) return 10 * 1024 * 1024
  const n = Number.parseFloat(match[1])
  const unit = (match[2] ?? 'B').toUpperCase()
  const multipliers: Record<string, number> = { B: 1, KB: 1024, MB: 1024 * 1024, GB: 1024 * 1024 * 1024 }
  return Math.floor(n * (multipliers[unit] ?? 1))
}

export function parseDuration(value: string | number): number {
  if (typeof value === 'number') return value
  const match = value.trim().match(/^(\d+(?:\.\d+)?)\s*(d|h)?$/i)
  if (!match) return 7
  const n = Number.parseFloat(match[1])
  const unit = (match[2] ?? 'd').toLowerCase()
  if (unit === 'h') return n / 24
  return n
}

function formatRecord(message: Message): Record<string, unknown> {
  const first = message.args[0]
  const errors = message.args.filter((arg): arg is Error => arg instanceof Error)
  const fields: Record<string, unknown> = isRecord(first)
    ? first
    : {
        message: message.args
          .filter((arg) => !(arg instanceof Error))
          .map((arg) => typeof arg === 'string' ? arg : String(arg))
          .join(' '),
      }
  const record = sanitize(fields) as Record<string, unknown>
  record.ts = new Date(message.ts).toISOString()
  record.level = message.type.toUpperCase()
  record.name = message.name
  if (errors.length) record.error = sanitize(errors.length === 1 ? errors[0] : errors)
  return record
}

const MAX_STRING_LENGTH = 4 * 1024
const MAX_DEPTH = 8
const MAX_ARRAY_LENGTH = 100
const SENSITIVE_KEY = /^(?:authorization|cookie|set-cookie|token|access_?token|refresh_?token|password|secret|api_?key)$/i

export function sanitize(value: unknown, depth = 0, seen = new WeakSet<object>()): unknown {
  if (typeof value === 'string') {
    let redacted = value.replace(/Bearer\s+[^\s,;]+/gi, 'Bearer [REDACTED]')
    redacted = redacted.replace(/(access_?token|refresh_?token|token|password|cookie)=([^\s&]+)/gi, '$1=[REDACTED]')
    return redacted.length <= MAX_STRING_LENGTH
      ? redacted
      : `${redacted.slice(0, MAX_STRING_LENGTH)}…[truncated]`
  }
  if (typeof value === 'bigint') return String(value)
  if (value === undefined || value === null || typeof value === 'number' || typeof value === 'boolean') return value
  if (typeof value === 'function' || typeof value === 'symbol') return String(value)
  if (depth >= MAX_DEPTH) return '[MaxDepth]'
  if (value instanceof Error) {
    const error: Record<string, unknown> = {
      name: value.name,
      message: sanitize(value.message, depth + 1, seen),
      stack: sanitize(value.stack, depth + 1, seen),
    }
    if ('code' in value) error.code = sanitize(value.code, depth + 1, seen)
    if (value.cause !== undefined) error.cause = sanitize(value.cause, depth + 1, seen)
    return error
  }
  if (typeof value !== 'object') return String(value)
  if (seen.has(value)) return '[Circular]'
  seen.add(value)
  if (Array.isArray(value)) {
    const result = value.slice(0, MAX_ARRAY_LENGTH).map((item) => sanitize(item, depth + 1, seen))
    if (value.length > MAX_ARRAY_LENGTH) result.push(`[${value.length - MAX_ARRAY_LENGTH} more items]`)
    return result
  }
  const result: Record<string, unknown> = {}
  for (const [key, item] of Object.entries(value)) {
    if (SENSITIVE_KEY.test(key)) result[key] = '[REDACTED]'
    else if (item !== undefined) result[key] = sanitize(item, depth + 1, seen)
  }
  return result
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value) && !(value instanceof Error)
}

interface StreamEntry {
  stream: WriteStream
  date: string
  bytes: number
}

class FileLogWriter {
  private queue: Promise<void> = Promise.resolve()
  private streams = new Map<string, StreamEntry>()
  private closed = false
  private lastErrorAt = 0

  constructor(
    private readonly ctx: Context,
    private readonly dataHome: string,
  ) {}

  write(record: Record<string, unknown>, file: string, maxSize: number, retentionDays: number): void {
    if (this.closed) return
    const line = `${JSON.stringify(record)}\n`
    this.queue = this.queue
      .then(() => this.doWrite(line, file, maxSize, retentionDays))
      .catch((error: unknown) => {
        this.streams.delete(file)
        this.report(file, error)
      })
  }

  private async doWrite(line: string, file: string, maxSize: number, retentionDays: number): Promise<void> {
    if (this.closed) return
    const date = new Date().toISOString().slice(0, 10)
    const dailyFile = dailyPath(file, date)
    let entry = this.streams.get(dailyFile)
    if (entry === undefined || entry.date !== date) {
      entry?.stream.end()
      await mkdir(dirname(dailyFile), { recursive: true })
      const stream = createWriteStream(dailyFile, { flags: 'a' })
      entry = { stream, date, bytes: await fileSize(dailyFile) }
      this.streams.set(dailyFile, entry)
    }
    await new Promise<void>((resolve, reject) => {
      entry!.stream.write(line, (error) => error ? reject(error) : resolve())
    })
    entry.bytes += Buffer.byteLength(line)
    if (entry.bytes > maxSize) {
      entry.stream.end()
      await truncateHead(dailyFile)
      const stream = createWriteStream(dailyFile, { flags: 'a' })
      entry = { stream, date, bytes: await fileSize(dailyFile) }
      this.streams.set(dailyFile, entry)
    }
    await pruneOldFiles(dailyFile, retentionDays)
  }

  async close(): Promise<void> {
    if (this.closed) return
    this.closed = true
    await this.queue
    for (const [file, entry] of this.streams) {
      entry.stream.end()
      this.streams.delete(file)
    }
  }

  private report(file: string, error: unknown): void {
    const now = Date.now()
    if (now - this.lastErrorAt < 60_000) return
    this.lastErrorAt = now
    this.ctx.logger('base-log-writer').error({ event: 'log.write.failed', source: { method: 'report' }, file }, error)
  }
}

function dailyPath(file: string, date: string): string {
  if (file.endsWith('.jsonl')) return `${file.slice(0, -6)}-${date}.jsonl`
  return `${file}-${date}`
}

async function fileSize(file: string): Promise<number> {
  try {
    return (await stat(file)).size
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return 0
    throw error
  }
}

async function truncateHead(file: string): Promise<void> {
  try {
    const content = await readFile(file, 'utf8')
    const lines = content.split('\n').filter((line) => line.length > 0)
    const drop = Math.max(1, Math.floor(lines.length / 5))
    const kept = lines.slice(drop).join('\n')
    await writeFile(file, kept ? `${kept}\n` : '', 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return
    throw error
  }
}

async function pruneOldFiles(dailyFile: string, retentionDays: number): Promise<void> {
  if (retentionDays <= 0) return
  const dir = dirname(dailyFile)
  const base = basenameForPattern(dailyFile)
  const cutoff = Date.now() - retentionDays * 24 * 60 * 60 * 1000
  let entries: string[]
  try {
    entries = await readdir(dir)
  } catch {
    return
  }
  for (const name of entries) {
    if (!name.startsWith(base)) continue
    const full = join(dir, name)
    try {
      const mtime = (await stat(full)).mtimeMs
      if (mtime < cutoff) await unlink(full)
    } catch {
      // ignore
    }
  }
}

function basenameForPattern(dailyFile: string): string {
  const base = dailyFile.split('/').pop() ?? dailyFile
  const dateMatch = base.match(/-\d{4}-\d{2}-\d{2}(\.jsonl)?$/)
  if (!dateMatch) return base
  return base.slice(0, dateMatch.index)
}

// helper because node:fs/promises readFile isn't imported above; add it here
async function readFile(file: string, encoding: 'utf8'): Promise<string> {
  const { readFile } = await import('node:fs/promises')
  return readFile(file, encoding)
}
