import { describe, expect, it } from 'vitest'
import z from '@deepseek-ai/schemastery'
import { coerceBySchema, deepMerge, finalize, getPath, materialize, resolveBySchema } from '../src/conf/merge.ts'
import { mockLive, readLive, writeLive } from '../src/conf/volatile.ts'

describe('conf/merge', () => {
  it('deepMerge: conf 赢，数组整体替换', () => {
    const base = { a: 1, b: [1, 2], c: { x: 1 } }
    const over = { b: [3], c: { y: 2 } }
    expect(deepMerge(base, over)).toEqual({ a: 1, b: [3], c: { x: 1, y: 2 } })
  })

  it('resolveBySchema: 键级坏键修，好键保留', () => {
    const schema = z.object({ a: z.number().default(0), b: z.string().default('') })
    const errors: string[] = []
    const result = resolveBySchema(schema, { a: 'bad', b: 'ok' }, 'row', (path) => errors.push(path))
    expect(result).toEqual({ a: 0, b: 'ok' })
    expect(errors).toContain('row.a')
  })

  it('resolveBySchema: 整段无法修复时返回 undefined', () => {
    const schema = z.object({ a: z.number().default(0) })
    const errors: string[] = []
    const result = resolveBySchema(schema, 'not-object', 'row', (path) => errors.push(path))
    expect(result).toBeUndefined()
    expect(errors).toContain('row')
  })

  it('coerceBySchema: 字符串数字转 number', () => {
    const warns: string[] = []
    expect(coerceBySchema(z.number(), '3000', 'p', (m) => warns.push(m))).toBe(3000)
    expect(warns.length).toBe(1)
  })

  it('materialize: 活引用解包', () => {
    const ref = mockLive({ a: 1 })
    expect(materialize(ref)).toEqual({ a: 1 })
  })

  it('finalize: 活引用原地写入', () => {
    const ref = mockLive({ a: 1 })
    finalize(ref, { a: 2 })
    expect(readLive(ref)).toEqual({ a: 2 })
  })

  it('getPath: 点路径取值', () => {
    expect(getPath({ a: { b: 1 } }, 'a.b')).toBe(1)
    expect(getPath({ a: { b: 1 } }, 'a.c')).toBeUndefined()
  })
})

describe('conf/volatile', () => {
  it('read/write live ref', () => {
    const ref = mockLive(1)
    writeLive(ref, 2)
    expect(readLive(ref)).toBe(2)
  })
})
