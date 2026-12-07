import type { Context } from '@deepseek-ai/cordis'
import type { EventEnvelope } from '@fateironist/dsh-event-center'
import type { LogMethods } from '@fateironist/dsh-base'
import { describe, expect, it } from 'vitest'
import type { CompanionBotConfig } from '../src/conf.ts'
import { wakeUp } from '../src/subscription/wake.ts'

const log = { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} } as unknown as LogMethods

interface SessionRow {
  header: { id: string; createdAt: number; agentPreset?: string }
  eventCount?: number
}

interface HarnessOptions {
  payload: Record<string, unknown>
  live?: boolean
  sessions?: SessionRow[]
  configSessionId?: string
  defaultModel?: { provider: string; model: string }
}

function harness(options: HarnessOptions) {
  const created: Array<Record<string, unknown>> = []
  const resumed: Array<Record<string, unknown>> = []
  const replies: unknown[] = []
  const liveAgent = { id: 's1' }
  const ctx = {
    get: (name: string) => name === 'sessionPersistence'
      ? { list: async () => options.sessions ?? [] }
      : undefined,
    agents: {
      get: () => options.live === true ? liveAgent : undefined,
      create: async (value: Record<string, unknown>) => { created.push(value) },
      resume: async (value: Record<string, unknown>) => { resumed.push(value) },
    },
    agentPresets: { mount: async () => {} },
    agentDefaultModel: { currentSelection: () => options.defaultModel },
    eventCenter: { reply: (_event: EventEnvelope, payload: unknown) => { replies.push(payload) } },
    logger: { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} },
  } as unknown as Context

  const eff = {
    subscription: {
      preset: 'companion-bot',
      sessionId: options.configSessionId ?? '',
      model: { provider: '', model: '' },
    },
  } as unknown as CompanionBotConfig
  const event = {
    id: 'evt-1',
    name: 'companion-bot.act.wake',
    payload: options.payload,
    meta: { source: 'test' },
  } as EventEnvelope
  return { ctx, eff, event, created, resumed, replies }
}

describe('wakeUp 多 session', () => {
  it('指定 sessionId 且不存在：用该 id 新建', async () => {
    const h = harness({
      payload: { sessionId: 's1', model: { provider: 'p', model: 'm' } },
    })
    await wakeUp(h.ctx, h.eff, log, h.event)
    expect(h.created).toHaveLength(1)
    expect(h.created[0]).toMatchObject({
      sessionId: 's1',
      meta: { agentPreset: 'companion-bot' },
      agentOptions: { provider: 'p', model: 'm' },
    })
    expect(h.replies).toEqual([{}])
  })

  it('指定 sessionId 且已存活：直接成功，不新建/恢复', async () => {
    const h = harness({ payload: { sessionId: 's1' }, live: true })
    await wakeUp(h.ctx, h.eff, log, h.event)
    expect(h.created).toHaveLength(0)
    expect(h.resumed).toHaveLength(0)
    expect(h.replies).toEqual([{}])
  })

  it('指定 sessionId 且持久化存在：恢复该 session', async () => {
    const h = harness({
      payload: { sessionId: 's1' },
      sessions: [{ header: { id: 's1', createdAt: 1, agentPreset: 'companion-bot' } }],
    })
    await wakeUp(h.ctx, h.eff, log, h.event)
    expect(h.resumed).toHaveLength(1)
    expect(h.resumed[0]).toMatchObject({ resumeSessionId: 's1' })
    expect(h.replies).toEqual([{}])
  })

  it('指定 sessionId 属于其他 preset：拒绝', async () => {
    const h = harness({
      payload: { sessionId: 's1' },
      sessions: [{ header: { id: 's1', createdAt: 1, agentPreset: 'other' } }],
    })
    await expect(wakeUp(h.ctx, h.eff, log, h.event)).rejects.toThrow(/属于 preset/)
    expect(h.created).toHaveLength(0)
    expect(h.resumed).toHaveLength(0)
  })

  it('不带 sessionId：按配置复用旧 session', async () => {
    const h = harness({
      payload: {},
      configSessionId: 's1',
      sessions: [{ header: { id: 's1', createdAt: 1, agentPreset: 'companion-bot' } }],
    })
    await wakeUp(h.ctx, h.eff, log, h.event)
    expect(h.resumed).toHaveLength(1)
    expect(h.resumed[0]).toMatchObject({ resumeSessionId: 's1' })
  })
})
