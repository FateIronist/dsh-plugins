import type { Context } from '@deepseek-ai/cordis'
import { describe, expect, it } from 'vitest'
import { applyScheduleService, SCHEDULE_TOPIC } from '../src/schedule/index.ts'

interface FakeTask {
  id: string
  title: string
  prompt: string
  target: { kind: 'session'; sessionId: string }
  status: string
  updatedAt: string
}

async function flush(): Promise<void> {
  for (let index = 0; index < 3; index += 1) await new Promise<void>((resolve) => setTimeout(resolve, 0))
}

function setup(options: { sessions?: Array<[string, string]>; tasks?: FakeTask[] } = {}) {
  const sessions = new Map<string, string>(options.sessions ?? [['s1', 'companion-bot']])
  const tasks = new Map<string, FakeTask>()
  for (const task of options.tasks ?? []) tasks.set(task.id, task)
  let seq = 0
  const calls = { create: 0, update: 0, delete: 0 }

  const schedule = {
    async list() {
      return { items: [...tasks.values()] }
    },
    async create(req: {
      title: string
      prompt: string
      timing: { every_seconds: number }
      target: { sessionId: string }
    }) {
      calls.create += 1
      const task: FakeTask = {
        id: `t${++seq}`,
        title: req.title,
        prompt: req.prompt,
        target: { kind: 'session', sessionId: req.target.sessionId },
        status: 'active',
        updatedAt: new Date(Date.now() + seq).toISOString(),
      }
      tasks.set(task.id, task)
      return task
    },
    async edit(req: {
      id: string
      action: 'delete' | 'update'
      patch?: { title?: string; prompt?: string }
    }) {
      if (req.action === 'delete') {
        calls.delete += 1
        tasks.delete(req.id)
        return {}
      }
      calls.update += 1
      const task = tasks.get(req.id)
      if (task !== undefined) {
        if (req.patch?.title !== undefined) task.title = req.patch.title
        if (req.patch?.prompt !== undefined) task.prompt = req.patch.prompt
        task.updatedAt = new Date(Date.now() + (++seq)).toISOString()
      }
      return {}
    },
  }

  const persistence = {
    async list() {
      return [...sessions].map(([id, preset]) => ({ header: { id, agentPreset: preset } }))
    },
    async stat(id: string) {
      return sessions.has(id) ? { id } : undefined
    },
  }

  const handlers = new Map<string, (event: unknown) => void>()
  const replies: unknown[] = []
  const ctx = {
    reflect: {
      get: (name: string) => (name === 'schedule' ? schedule : undefined),
    },
    get: (name: string) => (name === 'schedule' ? schedule : name === 'sessionPersistence' ? persistence : undefined),
    eventCenter: {
      subscribe: (name: string, _exclusive: boolean, handler: (event: unknown) => void) => {
        handlers.set(name, handler)
        return () => {}
      },
      reply: (_event: unknown, payload: unknown) => {
        replies.push(payload)
        return {}
      },
    },
    effect: (fn: () => (() => void) | void) => {
      fn()
      return () => {}
    },
    logger: { error: () => {}, warn: () => {}, info: () => {}, debug: () => {} },
  } as unknown as Context
  ;(ctx as unknown as { [key: symbol]: Context })[Symbol.for('cordis.root')] = ctx

  const wakes: string[] = []
  applyScheduleService(ctx, {
    debug: () => {}, warn: () => {}, info: () => {}, error: () => {},
  } as never, 'companion-bot', {
    wake: (async (_ctx: Context, opts: { sessionId?: string }) => {
      if (opts.sessionId !== undefined) {
        wakes.push(opts.sessionId)
        sessions.set(opts.sessionId, 'companion-bot')
      }
    }) as never,
  })

  const send = async (payload: Record<string, unknown>) => {
    handlers.get(SCHEDULE_TOPIC)?.({ name: SCHEDULE_TOPIC, payload, meta: { interactionId: 'i' } })
    await flush()
    return replies.at(-1) as Record<string, unknown>
  }

  return { ctx, schedule, tasks, calls, send, wakes, sessions }
}

describe('companion-bot schedule service', () => {
  it('save creates a task with the规范 title', async () => {
    const { send, tasks, wakes } = setup()
    const reply = await send({
      action: 'save', sessionId: 's1', taskKey: 'k', prompt: 'p', intervalSeconds: 300,
    })

    expect(reply).toMatchObject({ ok: true })
    const [task] = [...tasks.values()]
    expect(task.title).toBe('[s1][k] p')
    expect(task.target).toEqual({ kind: 'session', sessionId: 's1' })
    expect(wakes).toHaveLength(0)
  })

  it('save is idempotent for the same session and taskKey', async () => {
    const { send, tasks, calls } = setup()
    await send({ action: 'save', sessionId: 's1', taskKey: 'k', prompt: 'p1', intervalSeconds: 300 })
    await send({ action: 'save', sessionId: 's1', taskKey: 'k', prompt: 'p2', intervalSeconds: 300 })

    expect(tasks.size).toBe(1)
    expect(calls.create).toBe(1)
    expect(calls.update).toBe(1)
    expect([...tasks.values()][0].prompt).toBe('p2')
  })

  it('wakes a missing session before saving', async () => {
    const { send, tasks, wakes } = setup({ sessions: [] })
    const reply = await send({
      action: 'save', sessionId: 's2', taskKey: 'k', prompt: 'p', intervalSeconds: 300,
    })

    expect(reply).toMatchObject({ ok: true })
    expect(wakes).toEqual(['s2'])
    expect(tasks.size).toBe(1)
  })

  it('cleans duplicate tasks and keeps the newest', async () => {
    const { send, tasks } = setup({
      tasks: [
        {
          id: 'old', title: '[s1][k] old', prompt: 'old',
          target: { kind: 'session', sessionId: 's1' },
          status: 'active', updatedAt: '2020-01-01T00:00:00Z',
        },
        {
          id: 'new', title: '[s1][k] new', prompt: 'new',
          target: { kind: 'session', sessionId: 's1' },
          status: 'active', updatedAt: '2020-01-02T00:00:00Z',
        },
      ],
    })
    await send({ action: 'save', sessionId: 's1', taskKey: 'k', prompt: 'p3', intervalSeconds: 300 })

    expect(tasks.size).toBe(1)
    expect([...tasks.values()][0].id).toBe('new')
  })

  it('delete removes every task for the session and taskKey', async () => {
    const { send, tasks } = setup()
    await send({ action: 'save', sessionId: 's1', taskKey: 'k', prompt: 'p', intervalSeconds: 300 })
    expect(tasks.size).toBe(1)

    const reply = await send({ action: 'delete', sessionId: 's1', taskKey: 'k' })
    expect(reply).toMatchObject({ ok: true })
    expect(tasks.size).toBe(0)
  })

  it('list returns tasks for the session', async () => {
    const { send } = setup()
    await send({ action: 'save', sessionId: 's1', taskKey: 'k', prompt: 'p', intervalSeconds: 300 })

    const reply = await send({ action: 'list', sessionId: 's1' })
    const tasks = reply.tasks as Array<{ taskKey: string }>
    expect(tasks).toHaveLength(1)
    expect(tasks[0]?.taskKey).toBe('k')
  })

  it('rejects a session that exists in another preset', async () => {
    const { send, sessions } = setup({ sessions: [['s1', 'companion-bot']] })
    sessions.set('foreign', 'other-preset')

    const reply = await send({
      action: 'save', sessionId: 'foreign', taskKey: 'k', prompt: 'p', intervalSeconds: 300,
    })
    expect(reply).toMatchObject({ ok: false })
  })
})
