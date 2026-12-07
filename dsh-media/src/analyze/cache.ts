/**
 * 理解缓存（media-prime.md §实现同步 analyze/cache.ts）：
 * <datahome>/media/analyze/cache/<sha256(input) 十六进制>/ 下两件套——
 * understanding.md（解析正文，无指纹行）+ handle.json（input/时间/kind/provider/
 * model 等元信息，只记录不参与命中判定——换厂商/模型允许复用，设计拍板）。
 * 命中只按 input 哈希；sweep 每次解析完成后顺手跑，mtime 超 retentionDays 滚删。
 */
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

const UNDERSTANDING_FILE = 'understanding.md'
const HANDLE_FILE = 'handle.json'

/** 缓存理解句柄（记录用，不参与命中判定）。 */
export interface UnderstandingHandle {
  readonly input: string
  readonly createdAt: string
  readonly kind: string
  readonly provider: string
  readonly model: string
}

/** 缓存根目录。 */
export function cacheRoot(dataHome: string): string {
  return join(dataHome, 'media', 'analyze', 'cache')
}

/** input → 缓存文件夹：sha256 十六进制全串（原文可能含斜杠/巨串，必须哈希）。 */
export function cacheDirFor(dataHome: string, input: string): string {
  return join(cacheRoot(dataHome), createHash('sha256').update(input).digest('hex'))
}

/** 读缓存：understanding.md 存在且正文非空 → 返回正文；否则 undefined。 */
export function readCache(dir: string): string | undefined {
  const file = join(dir, UNDERSTANDING_FILE)
  if (!existsSync(file)) return undefined
  const text = readFileSync(file, 'utf8')
  return text.trim() === '' ? undefined : text
}

/** 写缓存：understanding.md + handle.json，原子写（临时文件 + rename）。
 *  handle 的 input 截断存储（闸口 2 拍板）：超长只留前 64 字符 + 长度标注，
 *  base64 巨串不撑爆句柄文件。截断只影响记录展示，不影响命中（命中只看哈希）。 */
export function writeCache(dir: string, text: string, handle: UnderstandingHandle): void {
  mkdirSync(dir, { recursive: true })
  writeFileAtomic(join(dir, UNDERSTANDING_FILE), text)
  writeFileAtomic(join(dir, HANDLE_FILE), JSON.stringify({ ...handle, input: truncateForHandle(handle.input) }, null, 2))
}

/** 句柄记录用截断：≤96 字符原样，超出留前 64 + 总长标注。 */
function truncateForHandle(input: string): string {
  return input.length <= 96 ? input : `${input.slice(0, 64)}…(${input.length}B)`
}

/** 顺手清理：遍历缓存根，mtime 超 retentionDays 的文件夹滚删；单目录失败跳过。 */
export function sweepCache(dataHome: string, retentionDays: number, now: Date = new Date()): void {
  const root = cacheRoot(dataHome)
  let entries: string[]
  try {
    entries = readdirSync(root)
  } catch {
    return
  }
  const cutoff = now.getTime() - retentionDays * 86_400_000
  for (const entry of entries) {
    const dir = join(root, entry)
    try {
      if (statSync(dir).mtimeMs < cutoff) rmSync(dir, { recursive: true, force: true })
    } catch { /* 单目录清理失败跳过，不阻断 */ }
  }
}

function writeFileAtomic(target: string, content: string): void {
  const tmp = join(dirname(target), `.${target.split(/[\\/]/).pop()}.${process.pid}.tmp`)
  writeFileSync(tmp, content)
  renameSync(tmp, target)
}
