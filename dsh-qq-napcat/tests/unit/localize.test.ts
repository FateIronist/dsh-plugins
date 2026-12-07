import { mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { LogMethods } from '@fateironist/dsh-base'
import { claimFolder, folderNameOf, localizeSegments, sweepExpired, type LocalizeDeps, HANDLE_FILE } from '../../src/ws-engine/localize.ts'

const silentLog = (): LogMethods => ({ error() {}, warn() {}, info() {}, debug() {} })

const DAY = 24 * 60 * 60 * 1000
const NOW = Date.parse('2026-11-20T12:00:00')

let dirs: string[] = []
function root(): string {
  const d = mkdtempSync(join(tmpdir(), 'qq-napcat-localize-'))
  dirs.push(d)
  return d
}
afterEach(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true })
  dirs = []
})

function deps(over: Partial<LocalizeDeps> = {}): LocalizeDeps {
  const r = root()
  return {
    root: r,
    readConfig: () => ({ enabled: true, maxFileMb: 100, retentionDays: 7 }),
    log: silentLog(),
    resolveFileUrl: async () => undefined,
    now: () => NOW,
    ...over,
  }
}

const handleOf = (folder: string): { status: string, timestamp?: number } =>
  JSON.parse(readFileSync(join(folder, HANDLE_FILE), 'utf8'))

describe('localize', () => {
  it('folderNameOf：url encode 为单一层级文件夹名', () => {
    expect(folderNameOf('https://a.b/c/d.png?x=1')).toBe(encodeURIComponent('https://a.b/c/d.png?x=1'))
    expect(folderNameOf('https://a.b/c/d.png?x=1')).not.toContain('/')
  })

  it('首次 claim：建今天目录 + 句柄 downloading + 返回文件夹路径', () => {
    const d = deps()
    const folder = claimFolder('https://a.b/x.png', NOW, d)
    expect(folder).toBe(join(d.root, '2026-11-20', folderNameOf('https://a.b/x.png')))
    expect(handleOf(folder).status).toBe('downloading')
  })

  it('判重复用：命中旧日期文件夹则移动到今天并 touch 句柄（保热）', () => {
    const d = deps()
    const name = folderNameOf('https://a.b/x.png')
    const oldFolder = join(d.root, '2026-11-13', name)
    mkdirSync(oldFolder, { recursive: true })
    writeFileSync(join(oldFolder, HANDLE_FILE), JSON.stringify({ status: 'done', originalUrl: 'https://a.b/x.png', timestamp: NOW - 7 * DAY }), 'utf8')

    const folder = claimFolder('https://a.b/x.png', NOW, d)
    expect(folder).toBe(join(d.root, '2026-11-20', name))
    expect(existsSync(oldFolder)).toBe(false)
    expect(handleOf(folder).timestamp).toBe(NOW)
    // 复用不触发下载：目录里没有 file 产物也没关系，状态保持 done
    expect(handleOf(folder).status).toBe('done')
  })

  it('localizeSegments：即时改写段内 url 为 本地地址（原 url）', async () => {
    const d = deps({ fetchFn: (async () => ({ ok: true, headers: new Headers(), body: null })) as unknown as typeof fetch })
    const event = { message: [{ type: 'image', data: { url: 'https://a.b/pic.png' } }] }
    await localizeSegments(event, d)
    const rewritten = (event.message[0] as { data: { url: string } }).data.url
    expect(rewritten).toContain('（https://a.b/pic.png）')
    expect(rewritten.startsWith(join(d.root, '2026-11-20'))).toBe(true)
  })

  it('localize 开关关闭时段原样不动', async () => {
    const d = deps({ readConfig: () => ({ enabled: false, maxFileMb: 100, retentionDays: 7 }) })
    const event = { message: [{ type: 'image', data: { url: 'https://a.b/pic.png' } }] }
    await localizeSegments(event, d)
    expect((event.message[0] as { data: { url: string } }).data.url).toBe('https://a.b/pic.png')
  })

  it('sweepExpired：保留期内留、期外删（删媒体文件夹，空日期壳不清理）', () => {
    const d = deps()
    const fresh = join(d.root, '2026-11-19', folderNameOf('https://a.b/fresh'))
    const stale = join(d.root, '2026-11-10', folderNameOf('https://a.b/stale'))
    for (const [folder, ts] of [[fresh, NOW - DAY], [stale, NOW - 10 * DAY]] as const) {
      mkdirSync(folder, { recursive: true })
      writeFileSync(join(folder, HANDLE_FILE), JSON.stringify({ status: 'done', originalUrl: '', timestamp: ts }), 'utf8')
    }
    sweepExpired(d)
    expect(existsSync(fresh)).toBe(true)
    expect(existsSync(stale)).toBe(false)
    // 空日期壳目录保留（实现不清理父目录，无害）。
    expect(readdirSync(join(d.root, '2026-11-10'))).toEqual([])
  })
})
