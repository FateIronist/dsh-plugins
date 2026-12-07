/**
 * generate/caps.ts 单测：loadCaps 缺文件/损坏文件/日期滚存、underCap 边界
 * （恰等于上限）、incrementCaps 成功计数 +1 落盘、写失败不阻断。
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'
import { capsFile, incrementCaps, loadCaps, underCap } from '../../src/generate/caps.ts'
import type { GenerateCapsConfig } from '../../src/schema.ts'

const TODAY = '2026-11-19'
const CAPS: GenerateCapsConfig = { image: 20, video: 3, audio: 20 }

let dataHome: string

beforeEach(() => {
  dataHome = mkdtempSync(join(tmpdir(), 'dsh-media-caps-test-'))
})

describe('capsFile — 路径', () => {
  it('计数文件 = <datahome>/media/generate/meta.json', () => {
    expect(capsFile('/dh')).toBe(join('/dh', 'media', 'generate', 'meta.json'))
  })
})

describe('loadCaps — 四态输入', () => {
  it('缺文件 → 全新一天状态（date=today，三计数 0）', () => {
    const state = loadCaps(dataHome, TODAY)
    expect(state).toEqual({ date: TODAY, image: 0, audio: 0, video: 0 })
    // 缺文件且 date 已是当天 → 不触发写回（写回只发生在日期滚存），文件不落盘
    expect(existsSync(capsFile(dataHome))).toBe(false)
  })

  it('损坏 JSON → 按全新一天处理，不阻断', () => {
    mkdirSync(join(dataHome, 'media', 'generate'), { recursive: true })
    writeFileSync(capsFile(dataHome), '{not-json')
    expect(loadCaps(dataHome, TODAY)).toEqual({ date: TODAY, image: 0, audio: 0, video: 0 })
  })

  it('字段类型不对（date 非 string / image 非 number）→ 按全新一天处理', () => {
    mkdirSync(join(dataHome, 'media', 'generate'), { recursive: true })
    writeFileSync(capsFile(dataHome), JSON.stringify({ date: 123, image: 'x', audio: 0, video: 0 }))
    expect(loadCaps(dataHome, TODAY)).toEqual({ date: TODAY, image: 0, audio: 0, video: 0 })
  })

  it('date 非当天 → 日期重写为今天、三计数清零并写回', () => {
    mkdirSync(join(dataHome, 'media', 'generate'), { recursive: true })
    writeFileSync(capsFile(dataHome), JSON.stringify({ date: '2026-11-01', image: 5, audio: 7, video: 2 }))
    const state = loadCaps(dataHome, TODAY)
    expect(state).toEqual({ date: TODAY, image: 0, audio: 0, video: 0 })
    expect(JSON.parse(readFileSync(capsFile(dataHome), 'utf8'))).toEqual(state)
  })

  it('date 为当天 → 原样读入计数（无写回）', () => {
    mkdirSync(join(dataHome, 'media', 'generate'), { recursive: true })
    writeFileSync(capsFile(dataHome), JSON.stringify({ date: TODAY, image: 3, audio: 12, video: 1 }))
    expect(loadCaps(dataHome, TODAY)).toEqual({ date: TODAY, image: 3, audio: 12, video: 1 })
  })

  it('meta.json 是目录（读抛异常）→ 按全新一天处理，不阻断', () => {
    mkdirSync(capsFile(dataHome), { recursive: true })
    expect(loadCaps(dataHome, TODAY)).toEqual({ date: TODAY, image: 0, audio: 0, video: 0 })
  })
})

describe('underCap — 边界', () => {
  it('恰等于上限 → false（不可再生成）', () => {
    const state = { date: TODAY, image: 20, audio: 20, video: 3 }
    expect(underCap(state, 'audio', CAPS)).toBe(false)
    expect(underCap(state, 'video', CAPS)).toBe(false)
  })

  it('小于上限 → true', () => {
    const state = { date: TODAY, image: 0, audio: 19, video: 2 }
    expect(underCap(state, 'image', CAPS)).toBe(true)
    expect(underCap(state, 'audio', CAPS)).toBe(true)
    expect(underCap(state, 'video', CAPS)).toBe(true)
  })

  it('超过上限（异常路径）→ false', () => {
    const state = { date: TODAY, image: 21, audio: 0, video: 0 }
    expect(underCap(state, 'image', CAPS)).toBe(false)
  })
})

describe('incrementCaps — 成功才计数', () => {
  it('对应 kind +1 并落盘，其余不变', () => {
    const state = { date: TODAY, image: 0, audio: 4, video: 1 }
    const next = incrementCaps(dataHome, state, 'audio')
    expect(next).toEqual({ date: TODAY, image: 0, audio: 5, video: 1 })
    expect(JSON.parse(readFileSync(capsFile(dataHome), 'utf8'))).toEqual(next)
    // 原对象不被修改
    expect(state.audio).toBe(4)
  })

  it('image/video 各自的 +1', () => {
    const state = { date: TODAY, image: 0, audio: 0, video: 0 }
    expect(incrementCaps(dataHome, state, 'image').image).toBe(1)
    expect(incrementCaps(dataHome, state, 'video').video).toBe(1)
  })

  it('写失败不阻断（meta.json 已是目录 → rename 失败被吞）', () => {
    // 构造：media/generate/ 存在，meta.json 为目录 → tmp 可写但 rename 到目录失败
    mkdirSync(capsFile(dataHome), { recursive: true })
    const state = { date: TODAY, image: 0, audio: 0, video: 0 }
    expect(() => incrementCaps(dataHome, state, 'audio')).not.toThrow()
    // tmp 文件也随失败残留/或被清，关键是不抛、返回状态仍 +1（内存态正确）
  })

  it('目标父目录不存在时 incrementCaps 自建目录', () => {
    rmSync(join(dataHome, 'media'), { recursive: true, force: true })
    incrementCaps(dataHome, { date: TODAY, image: 0, audio: 0, video: 0 }, 'audio')
    expect(existsSync(capsFile(dataHome))).toBe(true)
  })
})
