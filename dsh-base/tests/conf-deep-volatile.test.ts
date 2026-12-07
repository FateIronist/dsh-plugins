/**
 * 任意深度 volatile 单测：
 * - preserveLiveRefs：保留深层活引用（materialize 的保守版）
 * - finalize：cordis 侧无引用时解析产物直接上树；双侧引用以 cordis 为准
 * - volatileSubPaths：schema 树深层 volatile 标记收集
 * - bootConf：深层 volatile 解析产物即活引用，readLive 可读
 * - ConfWatch：深层锚点热提交 + 挂载期剩余报警 + 整段 volatile 旧行为不变
 */
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import z from '@deepseek-ai/schemastery'
import { finalize, materialize, preserveLiveRefs } from '../src/conf/merge.ts'
import { mockLive, readLive, writeLive } from '../src/conf/volatile.ts'
import { bootConf } from '../src/conf/boot.ts'
import { ConfWatch, volatileSubPaths } from '../src/conf/watch.ts'
import type { LogMethods } from '../src/log.ts'

const bufferQueueSchema: z<any, any> = z.object({
  size: z.number().default(10),
  timeoutMs: z.number().default(5000),
}).default({}).volatile()

const subscriptionSchema: z<any, any> = z.object({
  sessionId: z.string().default(''),
  filter: z.object({
    bufferQueue: bufferQueueSchema,
  }).default({}),
}).default({})

const deepRowSchema: z<any, any> = z.object({
  preset: z.string().default('bot'),
  subscription: subscriptionSchema,
}).default({})

function makeLogger(): { logger: LogMethods, lines: { level: string, event?: string }[] } {
  const lines: { level: string, event?: string }[] = []
  const push = (level: string) => (entry: unknown) => {
    lines.push({ level, event: (entry as { event?: string }).event })
  }
  return { logger: { info: push('info'), warn: push('warn'), error: push('error'), debug: push('debug') }, lines }
}

function makeCtx(): { ctx: { logger: LogMethods }, lines: { level: string, event?: string }[] } {
  const { logger, lines } = makeLogger()
  return { ctx: { logger }, lines }
}

/** conf.yml 直写前确保 conf/ 目录存在（bootConf 自己会建，但直写先于它跑）。 */
function writeConf(confPath: string, content: string): void {
  mkdirSync(join(confPath, '..'), { recursive: true })
  writeFileSync(confPath, content, 'utf8')
}

describe('preserveLiveRefs / finalize — 深层活引用语义', () => {
  it('preserveLiveRefs 保留深层引用，materialize 整树解包', () => {
    const ref = mockLive({ size: 10 })
    const tree = { filter: { bufferQueue: ref } }
    const kept = preserveLiveRefs(tree) as { filter: { bufferQueue: unknown } }
    expect(kept.filter.bufferQueue).toBe(ref) // 叶子活引用原位保留
    expect(materialize(tree)).toEqual({ filter: { bufferQueue: { size: 10 } } })
  })

  it('finalize：cordis 侧无引用时，merged 侧活引用直接上树', () => {
    const ref = mockLive({ size: 10 })
    const eff = finalize({ filter: {} }, { filter: { bufferQueue: ref } }) as { filter: { bufferQueue: unknown } }
    expect(eff.filter.bufferQueue).toBe(ref)
  })

  it('finalize：双侧活引用以 cordis 为准，解析侧物化后写入', () => {
    const cordisRef = mockLive({ size: 1 })
    const parsedRef = mockLive({ size: 42 })
    const eff = finalize({ q: cordisRef }, { q: parsedRef }) as { q: unknown }
    expect(eff.q).toBe(cordisRef)
    expect(readLive(cordisRef)).toEqual({ size: 42 })
  })
})

describe('volatileSubPaths — 深层 volatile 标记收集', () => {
  it('沿 object dict 下钻收集固定路径；整段 volatile 返回空（由 ref 全量热更兜）', () => {
    expect(volatileSubPaths(subscriptionSchema)).toEqual(['filter.bufferQueue'])
    expect(volatileSubPaths(bufferQueueSchema)).toEqual([])
  })

  it('无 volatile 时返回空', () => {
    expect(volatileSubPaths(z.object({ a: z.number().default(0) }))).toEqual([])
  })
})

describe('bootConf — 深层 volatile 解析产物即活引用', () => {
  it('eff 深层位置 readLive 可读，值为合并后配置', () => {
    const { ctx } = makeCtx()
    const dataHome = mkdtempSync(join(tmpdir(), 'dsh-base-deep-'))
    const eff = bootConf(ctx as never, undefined, { rowKey: 'bot', rowSchema: deepRowSchema, dataHome }) as {
      preset: string
      subscription: {
        sessionId: string
        filter: { bufferQueue: unknown }
      }
    }
    expect(eff.preset).toBe('bot')
    expect(eff.subscription.sessionId).toBe('')
    expect(readLive(eff.subscription.filter.bufferQueue)).toEqual({ size: 10, timeoutMs: 5000 })
    // conf.yml 被首次播种
    expect(readFileSync(join(dataHome, 'conf', 'conf.yml'), 'utf8')).toContain('bot:')
  })

  it('conf.yml 深层值覆盖默认值', () => {
    const { ctx } = makeCtx()
    const dataHome = mkdtempSync(join(tmpdir(), 'dsh-base-deep-'))
    writeConf(join(dataHome, 'conf', 'conf.yml'), [
      '# head',
      'bot:',
      '  subscription:',
      '    sessionId: s-1',
      '    filter:',
      '      bufferQueue:',
      '        size: 42',
      '',
    ].join('\n'))
    const eff = bootConf(ctx as never, undefined, { rowKey: 'bot', rowSchema: deepRowSchema, dataHome }) as {
      subscription: { sessionId: string, filter: { bufferQueue: unknown } }
    }
    expect(eff.subscription.sessionId).toBe('s-1')
    expect(readLive(eff.subscription.filter.bufferQueue)).toEqual({ size: 42, timeoutMs: 5000 })
  })
})

describe('ConfWatch — 深层锚点热提交 + 挂载期剩余报警', () => {
  function setup() {
    const { ctx, lines } = makeCtx()
    const dataHome = mkdtempSync(join(tmpdir(), 'dsh-base-deep-'))
    const confPath = join(dataHome, 'conf', 'conf.yml')
    writeConf(confPath, [
      'bot:',
      '  subscription:',
      '    sessionId: s-1',
      '    filter:',
      '      bufferQueue:',
      '        size: 10',
      '        timeoutMs: 5000',
      '',
    ].join('\n'))
    const eff = bootConf(ctx as never, undefined, { rowKey: 'bot', rowSchema: deepRowSchema, dataHome }) as {
      subscription: { sessionId: string, filter: { bufferQueue: unknown } }
    }
    const watch = new ConfWatch(ctx as never, { confPath })
    watch.register('bot.subscription', subscriptionSchema, eff.subscription, volatileSubPaths(subscriptionSchema))
    return { watch, eff, lines, confPath }
  }

  it('改深层 volatile 值 → 锚点热提交，挂载期字段不动、不报警', () => {
    const { watch, eff, lines, confPath } = setup()
    const next = readFileSync(confPath, 'utf8').replace('size: 10', 'size: 42')
    writeConf(confPath, next)
    watch.refresh()
    expect(readLive(eff.subscription.filter.bufferQueue)).toEqual({ size: 42, timeoutMs: 5000 })
    expect(eff.subscription.sessionId).toBe('s-1')
    expect(lines.filter((l) => l.event === 'conf.path.hot-applied')).toHaveLength(1)
    expect(lines.filter((l) => l.event === 'conf.section.remount-required')).toHaveLength(0)
  })

  it('改挂载期字段 → 报警一次，运行值与 volatile 锚点均不动', () => {
    const { watch, eff, lines, confPath } = setup()
    writeConf(confPath, readFileSync(confPath, 'utf8').replace('sessionId: s-1', 'sessionId: s-2'))
    watch.refresh()
    expect(eff.subscription.sessionId).toBe('s-1')
    expect(readLive(eff.subscription.filter.bufferQueue)).toEqual({ size: 10, timeoutMs: 5000 })
    expect(lines.filter((l) => l.event === 'conf.section.remount-required')).toHaveLength(1)
    watch.refresh()
    expect(lines.filter((l) => l.event === 'conf.section.remount-required')).toHaveLength(1) // 去重不刷屏
  })

  it('同轮同时改两侧 → volatile 热提交 + 挂载期报警各就各位', () => {
    const { watch, eff, lines, confPath } = setup()
    const next = readFileSync(confPath, 'utf8')
      .replace('sessionId: s-1', 'sessionId: s-2')
      .replace('size: 10', 'size: 99')
    writeConf(confPath, next)
    watch.refresh()
    expect(readLive(eff.subscription.filter.bufferQueue)).toEqual({ size: 99, timeoutMs: 5000 })
    expect(eff.subscription.sessionId).toBe('s-1')
    expect(lines.some((l) => l.event === 'conf.path.hot-applied')).toBe(true)
    expect(lines.some((l) => l.event === 'conf.section.remount-required')).toBe(true)
  })

  it('整段 volatile 旧行为不变：全量热更，无子路径锚点', () => {
    const { ctx, lines } = makeCtx()
    const dataHome = mkdtempSync(join(tmpdir(), 'dsh-base-deep-'))
    const confPath = join(dataHome, 'conf', 'conf.yml')
    const wholeSchema: z<any, any> = z.object({
      size: z.number().default(10),
      timeoutMs: z.number().default(5000),
    }).default({}).volatile()
    writeConf(confPath, 'bot:\n  buffer:\n    size: 10\n    timeoutMs: 5000\n')
    const rowSchema: z<any, any> = z.object({ buffer: wholeSchema }).default({})
    const eff = bootConf(ctx as never, undefined, { rowKey: 'bot', rowSchema, dataHome }) as { buffer: unknown }
    const watch = new ConfWatch(ctx as never, { confPath })
    watch.register('bot.buffer', wholeSchema, eff.buffer, volatileSubPaths(wholeSchema))
    expect(volatileSubPaths(wholeSchema)).toEqual([])
    writeConf(confPath, 'bot:\n  buffer:\n    size: 42\n    timeoutMs: 5000\n')
    watch.refresh()
    expect(readLive(eff.buffer)).toEqual({ size: 42, timeoutMs: 5000 })
    expect(lines.some((l) => l.event === 'conf.section.hot-applied')).toBe(true)
    expect(lines.some((l) => l.event === 'conf.section.remount-required')).toBe(false)
  })
})
