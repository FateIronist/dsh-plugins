import { describe, expect, it } from 'vitest'
import { matchesPath, parseDuration, parseSize, sanitize } from '../src/log.ts'

describe('log routing', () => {
  it('matchesPath: 目录前缀命中 logger 名', () => {
    expect(matchesPath('agent.api.call', 'agent/')).toBe(true)
    expect(matchesPath('src.conf.boot', 'src/')).toBe(true)
    expect(matchesPath('base', 'agent/')).toBe(false)
  })

  it('matchesPath: 精确路径', () => {
    expect(matchesPath('agent.api.call', 'agent/api/call')).toBe(true)
    expect(matchesPath('agent.api.call', 'agent.api.call')).toBe(true)
    expect(matchesPath('agent.api', 'agent.api.call')).toBe(false)
  })
})

describe('log units', () => {
  it('parseSize', () => {
    expect(parseSize('10MB')).toBe(10 * 1024 * 1024)
    expect(parseSize('1KB')).toBe(1024)
    expect(parseSize(2048)).toBe(2048)
    expect(parseSize('garbage')).toBe(10 * 1024 * 1024)
  })

  it('parseDuration', () => {
    expect(parseDuration('7d')).toBe(7)
    expect(parseDuration('24h')).toBe(1)
    expect(parseDuration(3)).toBe(3)
    expect(parseDuration('bad')).toBe(7)
  })
})

describe('log sanitize', () => {
  it('脱敏 token 与上限', () => {
    expect(sanitize({ token: 'abc123' })).toEqual({ token: '[REDACTED]' })
    expect(sanitize('Bearer xyz')).toBe('Bearer [REDACTED]')
    expect(sanitize('token=secret')).toBe('token=[REDACTED]')
  })
})
