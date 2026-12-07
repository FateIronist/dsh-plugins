import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { createPermissionPinner } from '../src/agent-base/permission.ts'

const log = { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() }

const makeAgent = (): Agent => ({
  id: 'sess-1',
  session: { id: 'sess-1', append: vi.fn() },
} as unknown as Agent)

const makeCtx = (approval?: { setPolicy: ReturnType<typeof vi.fn> }): unknown => ({ approval })

describe('createPermissionPinner', () => {
  beforeEach(() => vi.clearAllMocks())

  it('按期望值钉 approval 与 sandbox', async () => {
    const setPolicy = vi.fn()
    const pinner = createPermissionPinner(makeCtx({ setPolicy }) as never, log)
    const agent = makeAgent()
    pinner(agent, { approval: 'never', sandbox: 'danger-full-access' })
    expect(setPolicy).toHaveBeenCalledWith(agent, 'never')
    // sandbox 走 setSandboxMode(agent.session, mode) —— session.append 落事件
    expect(agent.session.append).toHaveBeenCalledWith('sandbox/mode', { mode: 'danger-full-access' })
    expect(log.error).not.toHaveBeenCalled()
  })

  it('approval 服务缺失：限频 warn、不阻断、不抛', () => {
    vi.useFakeTimers()
    try {
      const pinner = createPermissionPinner(makeCtx(undefined) as never, log)
      const agent = makeAgent()
      pinner(agent, { approval: 'never', sandbox: 'read-only' })
      pinner(agent, { approval: 'never', sandbox: 'read-only' })
      expect(log.warn).toHaveBeenCalledTimes(1)
      expect(log.warn).toHaveBeenCalledWith(expect.objectContaining({ event: 'agent.permission.pin.skipped', reason: 'service-unavailable' }))
      vi.advanceTimersByTime(61_000)
      pinner(agent, { approval: 'never', sandbox: 'read-only' })
      expect(log.warn).toHaveBeenCalledTimes(2)
    } finally {
      vi.useRealTimers()
    }
  })

  it('setPolicy 抛错：记 error，sandbox 仍照钉', () => {
    const setPolicy = vi.fn(() => { throw new Error('boom') })
    const pinner = createPermissionPinner(makeCtx({ setPolicy }) as never, log)
    const agent = makeAgent()
    pinner(agent, { approval: 'ask', sandbox: 'workspace-write' })
    expect(log.error).toHaveBeenCalledWith(
      expect.objectContaining({ event: 'agent.permission.pin.failed', knob: 'approval' }),
      expect.any(Error),
    )
    expect(agent.session.append).toHaveBeenCalledWith('sandbox/mode', { mode: 'workspace-write' })
  })

  it('ctx 未声明 approval（访问抛错）：工厂期即抛——inject 纪律在挂载期挡下', () => {
    const ctx = new Proxy({}, { get() { throw new Error('cannot get property without inject') } })
    expect(() => createPermissionPinner(ctx as never, log)).toThrow(/without inject/)
  })
})
