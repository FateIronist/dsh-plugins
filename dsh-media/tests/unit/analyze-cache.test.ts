/**
 * analyze/cache.ts 单测：readCache 空文件/缺文件、writeCache 截断逻辑
 * （≤96 原样、>96 截前 64+长度）、sweepCache 过期滚删与单目录失败跳过。
 */
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, symlinkSync, writeFileSync, readFileSync, utimesSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { cacheDirFor, cacheRoot, readCache, sweepCache, writeCache } from '../../src/analyze/cache.ts'

let dataHome: string

beforeEach(() => {
  dataHome = mkdtempSync(join(tmpdir(), 'dsh-media-cache-test-'))
})

afterEach(() => {
  // mkdtemp 目录留着无妨（/tmp 系统自清），不递归删以免误删
})

const HANDLE = { input: 'x', createdAt: '2026-11-19T00:00:00.000Z', kind: 'image', provider: 'host', model: 'host' }

describe('cacheRoot / cacheDirFor — 路径与哈希', () => {
  it('缓存根 = <datahome>/media/analyze/cache', () => {
    expect(cacheRoot('/dh')).toBe(join('/dh', 'media', 'analyze', 'cache'))
  })

  it('缓存目录 = 根 + sha256(input) 十六进制（全串、定长 64）', () => {
    const dir = cacheDirFor('/dh', '/a/b/c.png')
    const hex = dir.split('/').pop()!
    expect(hex).toMatch(/^[0-9a-f]{64}$/)
    // sha256 确定性
    expect(cacheDirFor('/dh', '/a/b/c.png')).toBe(dir)
    expect(cacheDirFor('/dh', '/a/b/d.png')).not.toBe(dir)
  })
})

describe('readCache — 缺文件/空文件', () => {
  it('目录不存在 → undefined（不抛）', () => {
    expect(readCache(join(dataHome, 'nope'))).toBeUndefined()
  })

  it('understanding.md 存在但空 → undefined', () => {
    const dir = join(dataHome, 'd1')
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, 'understanding.md'), '')
    expect(readCache(dir)).toBeUndefined()
  })

  it('understanding.md 全空白（trim 后为空）→ undefined', () => {
    const dir = join(dataHome, 'd2')
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, 'understanding.md'), '  \n\t\n')
    expect(readCache(dir)).toBeUndefined()
  })

  it('有正文 → 原样返回', () => {
    const dir = join(dataHome, 'd3')
    writeCache(dir, '这是一段理解正文。', HANDLE)
    expect(readCache(dir)).toBe('这是一段理解正文。')
  })
})

describe('writeCache — 两件套与 input 截断', () => {
  it('写 understanding.md + handle.json（原子写后无 .tmp 残留）', () => {
    const dir = cacheDirFor(dataHome, '/x/y.png')
    writeCache(dir, '正文', HANDLE)
    expect(readFileSync(join(dir, 'understanding.md'), 'utf8')).toBe('正文')
    const handle = JSON.parse(readFileSync(join(dir, 'handle.json'), 'utf8'))
    expect(handle).toMatchObject({ ...HANDLE, input: 'x' })
    expect(readdirSync(dir).sort()).toEqual(['handle.json', 'understanding.md'])
  })

  it('input ≤96 字符原样记录', () => {
    const input = 'a'.repeat(96)
    const dir = cacheDirFor(dataHome, input)
    writeCache(dir, 't', { ...HANDLE, input })
    const handle = JSON.parse(readFileSync(join(dir, 'handle.json'), 'utf8'))
    expect(handle.input).toBe(input)
  })

  it('input >96 截前 64 + 总长标注（base64 巨串不撑爆句柄）', () => {
    const input = 'b'.repeat(200)
    const dir = cacheDirFor(dataHome, input)
    writeCache(dir, 't', { ...HANDLE, input })
    const handle = JSON.parse(readFileSync(join(dir, 'handle.json'), 'utf8'))
    expect(handle.input).toBe(`${'b'.repeat(64)}…(200B)`)
    expect(handle.input.length).toBeLessThan(96)
  })

  it('截断不影响命中（命中只看哈希目录名）', () => {
    const input = 'c'.repeat(300)
    const dir = cacheDirFor(dataHome, input)
    writeCache(dir, '命中我', { ...HANDLE, input })
    // readCache 按目录读，与 handle.input 是否截断无关
    expect(readCache(cacheDirFor(dataHome, input))).toBe('命中我')
  })
})

describe('sweepCache — 过期滚删', () => {
  function makeEntry(name: string, ageDays: number): string {
    const dir = join(cacheRoot(dataHome), name)
    mkdirSync(dir, { recursive: true })
    const past = new Date(Date.now() - ageDays * 86_400_000)
    utimesSync(dir, past, past)
    return dir
  }

  it('缓存根不存在 → 静默返回', () => {
    expect(() => sweepCache(join(dataHome, 'no-root'), 7)).not.toThrow()
  })

  it('mtime 超 retentionDays 的滚删、未超的保留', () => {
    const old = makeEntry('old-entry', 10)
    const fresh = makeEntry('fresh-entry', 1)
    sweepCache(dataHome, 7, new Date())
    expect(existsSync(old)).toBe(false)
    expect(existsSync(fresh)).toBe(true)
  })

  it('边界：刚过 cutoff（mtime == cutoff+2s）不删（< 才删）', () => {
    const dir = join(cacheRoot(dataHome), 'edge-entry')
    mkdirSync(dir, { recursive: true })
    const now = new Date()
    const justAbove = new Date(now.getTime() - 7 * 86_400_000 + 2000) // 文件系统 mtime 精度秒级，留缓冲
    utimesSync(dir, justAbove, justAbove)
    sweepCache(dataHome, 7, now)
    expect(existsSync(dir)).toBe(true)
  })

  it('边界：刚过 cutoff 下方（mtime == cutoff-2s）删除', () => {
    const dir = join(cacheRoot(dataHome), 'edge-entry-below')
    mkdirSync(dir, { recursive: true })
    const now = new Date()
    const justBelow = new Date(now.getTime() - 7 * 86_400_000 - 2000)
    utimesSync(dir, justBelow, justBelow)
    sweepCache(dataHome, 7, now)
    expect(existsSync(dir)).toBe(false)
  })

  it('单目录失败跳过（断链 statSync 抛 ENOENT），不阻断其他清理', () => {
    const broken = join(cacheRoot(dataHome), 'broken-link')
    mkdirSync(cacheRoot(dataHome), { recursive: true })
    symlinkSync(join(dataHome, 'no-such-target'), broken)
    const old = makeEntry('another-old', 30)
    sweepCache(dataHome, 7, new Date())
    expect(existsSync(old)).toBe(false)
    // 断链本身仍在（statSync 抛 ENOENT 被跳过；existsSync 对悬链返回 false，用 lstat 验链在）
    expect(() => lstatSync(broken)).not.toThrow()
    expect(statSync(old, { throwIfNoEntry: false })).toBeUndefined()
  })
})
