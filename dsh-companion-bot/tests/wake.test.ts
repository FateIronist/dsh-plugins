import type { Context } from '@deepseek-ai/cordis'
import type { LogMethods } from '@fateironist/dsh-base'
import { describe, expect, it } from 'vitest'
import { resolveWakeModel } from '../src/subscription/wake.ts'

const log = { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} } as unknown as LogMethods

function ctxWithCatalog(catalog?: Record<string, string[]>): Context {
  return {
    get: (name: string) => name === 'llm' && catalog !== undefined
      ? { listModels: async (provider: string) => (catalog[provider] ?? []).map((id) => ({ id })) }
      : undefined,
  } as unknown as Context
}

const CONFIG_EMPTY = { provider: '', model: '' }

describe('resolveWakeModel', () => {
  it('wake 参数有效：优先使用', async () => {
    const ctx = ctxWithCatalog({ p: ['wake-model'] })
    await expect(resolveWakeModel(
      ctx,
      { provider: 'p', model: 'wake-model' },
      { provider: 'p', model: 'config-model' },
      () => ({ provider: 'p', model: 'default-model' }),
      log,
    )).resolves.toEqual({ provider: 'p', model: 'wake-model' })
  })

  it('wake 参数无效：回退配置项', async () => {
    const ctx = ctxWithCatalog({ p: ['config-model'] })
    await expect(resolveWakeModel(
      ctx,
      { provider: 'p', model: 'missing' },
      { provider: 'p', model: 'config-model' },
      () => ({ provider: 'p', model: 'default-model' }),
      log,
    )).resolves.toEqual({ provider: 'p', model: 'config-model' })
  })

  it('配置项未填：回退宿主默认', async () => {
    const ctx = ctxWithCatalog({ p: ['default-model'] })
    await expect(resolveWakeModel(
      ctx,
      undefined,
      CONFIG_EMPTY,
      () => ({ provider: 'p', model: 'default-model' }),
      log,
    )).resolves.toEqual({ provider: 'p', model: 'default-model' })
  })

  it('配置项无效：回退宿主默认', async () => {
    const ctx = ctxWithCatalog({ p: ['default-model'] })
    await expect(resolveWakeModel(
      ctx,
      undefined,
      { provider: 'p', model: 'missing' },
      () => ({ provider: 'p', model: 'default-model' }),
      log,
    )).resolves.toEqual({ provider: 'p', model: 'default-model' })
  })

  it('全部无效：返回 undefined', async () => {
    const ctx = ctxWithCatalog({ p: ['other'] })
    await expect(resolveWakeModel(
      ctx,
      { provider: 'p', model: 'missing' },
      { provider: 'p', model: 'missing' },
      () => ({ provider: 'p', model: 'missing' }),
      log,
    )).resolves.toBeUndefined()
  })

  it('宿主无 llm 服务：无法校验，按有效处理', async () => {
    await expect(resolveWakeModel(
      ctxWithCatalog(),
      { provider: 'p', model: 'anything' },
      CONFIG_EMPTY,
      undefined,
      log,
    )).resolves.toEqual({ provider: 'p', model: 'anything' })
  })
})
