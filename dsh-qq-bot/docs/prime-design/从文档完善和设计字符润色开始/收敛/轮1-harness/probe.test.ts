/**
 * 回归探针（D1 修复后）：同一 url 在一封消息里出现两次（如顶层 attachments +
 * msgElements[].attachments 引用同一媒体）时，设计要求「逐 url ... 把段内 url 即时改写」。
 * 修复前用 seen Set 按 url 去重，只改写第一处；修复后去重只用于 claim/download，
 * 每一处字段都改写为同一个本地路径。
 *
 * 本用例断言「修复后应得行为」，作为 D1 的回归证据。
 */
import { afterEach, describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { localizeMessage } from '../../../../../src/engine/localize.ts'

const dirs: string[] = []
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }) })

const noBody = (async () => ({ ok: true, status: 200, headers: new Headers(), body: null })) as unknown as typeof fetch

describe('回归：同一 url 在一封消息里出现两次', () => {
  it('两处都改写为同一本地路径', async () => {
    const root = mkdtempSync(join(tmpdir(), 'probe-'))
    dirs.push(root)
    const url = 'https://a.b/pic.png'
    const top = { content_type: 'image/png', url }
    const quoted = { content_type: 'image/png', url }
    const msg: any = {
      rawEventType: 'C2C_MESSAGE_CREATE',
      kind: 'c2c',
      senderId: 'u1',
      content: 'x',
      messageId: 'm1',
      timestamp: '0',
      attachments: [top],
      msgElements: [{ attachments: [quoted] }],
      raw: {},
    }
    await localizeMessage(msg, {
      root,
      readConfig: () => ({ enabled: true, maxFileMb: 100, retentionDays: 7 }),
      log: { error() {}, warn() {}, info() {}, debug() {} },
      fetchFn: noBody,
      now: () => Date.parse('2026-11-20T12:00:00'),
    })
    expect(top.url).toContain('（https://a.b/pic.png）')
    expect(quoted.url).toBe(top.url)
  })
})
