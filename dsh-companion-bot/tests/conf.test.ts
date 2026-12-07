import { describe, expect, it } from 'vitest'
import { isLiveRef, readLive } from '@fateironist/dsh-base'
import { companionBotSchema } from '../src/conf.ts'

describe('companionBotSchema', () => {
  it('空配置解析出全量默认值', () => {
    const eff = companionBotSchema({})
    expect(eff.subscription.preset).toBe('companion-bot')
    expect(eff.subscription.sessionId).toBe('')
    expect(isLiveRef(eff['system-injection'].system)).toBe(true)
    expect(readLive(eff['system-injection'].system)).toEqual([
      { name: 'companion-bot:character', order: 0, file: '/companion-bot/system/character.md' },
      { name: 'companion-bot:touchpoint-client', order: 290, file: '/companion-bot/system/touchpoint-client.md' },
      { name: 'companion-bot:schedules', order: 295, file: '/companion-bot/system/schedules.md' },
      { name: 'companion-bot:agent-base', order: 408, file: '/companion-bot/system/agentbase.md' },
    ])
  })

  it('permission volatile 默认值 never / danger-full-access', () => {
    const eff = companionBotSchema({})
    expect(readLive(eff['agent-base'].permission)).toEqual({ approval: 'never', sandbox: 'danger-full-access' })
  })

  it('buffer volatile 默认值 10 条 / 5000ms', () => {
    const eff = companionBotSchema({})
    expect(readLive(eff.subscription.buffer)).toEqual({ size: 10, timeoutMs: 5000 })
  })

  it('model volatile 默认双空（跟随宿主默认模型）', () => {
    const eff = companionBotSchema({})
    expect(readLive(eff.subscription.model)).toEqual({ provider: '', model: '' })
  })

  it('cordis 配置透传，conf.yml 值覆盖 cordis 值', () => {
    const eff = companionBotSchema({
      subscription: {
        preset: 'my-bot',
        sessionId: 'sess-1',
        buffer: { size: 3, timeoutMs: 100 },
      },
      'agent-base': { permission: { approval: 'ask', sandbox: 'read-only' } },
      'system-injection': { system: [{ name: 'companion-bot:custom', order: 1, file: '/x.md' }] },
    })
    expect(eff.subscription.preset).toBe('my-bot')
    expect(readLive(eff['agent-base'].permission)).toEqual({ approval: 'ask', sandbox: 'read-only' })
    expect(eff.subscription.sessionId).toBe('sess-1')
    expect(readLive(eff.subscription.buffer)).toEqual({ size: 3, timeoutMs: 100 })
    expect(readLive(eff['system-injection'].system)[0].name).toBe('companion-bot:custom')
  })

  it('非法枚举被拒绝（approval 只收 ask/never）', () => {
    expect(() => companionBotSchema({ 'agent-base': { permission: { approval: 'always', sandbox: 'read-only' } } })).toThrow()
  })

  it('buffer.size 不接受非数字', () => {
    expect(() => companionBotSchema({ subscription: { buffer: { size: 'x', timeoutMs: 100 } } })).toThrow()
  })
})
