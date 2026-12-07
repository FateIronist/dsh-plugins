import type { Context } from '@deepseek-ai/cordis'
import { fileURLToPath } from 'node:url'
import { Conf } from './conf.ts'
import { DataHome } from './data-home.ts'
import { Log } from './log.ts'
import { baseSchema, type BaseConfig, type DataHomeConfig } from './schema.ts'

export const name = 'base'
export const inject = [] as const

export { baseSchema }
export type { BaseConfig, DataHomeConfig }
export { Conf, DataHome, Log }
export { readLive, writeLive, mockLive, isLiveRef } from './conf/volatile.ts'
export { moduleLog, type LogMethods } from './log.ts'
export type { LogConfig, LogOutput, LogLevel, SeedConfig, SeedRule, SeedPolicy, SeedMergePolicy } from './schema.ts'

export function apply(ctx: Context, config: BaseConfig): void {
  const datahome = new DataHome(ctx)
  const conf = new Conf(ctx, datahome)
  const log = new Log(ctx, datahome, conf)

  // src/ 与 lib/ 同为包根下一层，../seed 两种形态都指到包根 seed 树
  ctx.datahome.register(fileURLToPath(new URL('../seed', import.meta.url)))

  conf.register('base', baseSchema, config)

  ctx.effect(() => {
    const startTask = setImmediate(async () => {
      try {
        await datahome.start()
        await conf.start()
        await log.start()
        conf.ready()
      } catch (error) {
        ctx.logger.error({ event: 'base.start.failed', source: { method: 'apply' } }, error)
      }
    })
    return () => {
      clearImmediate(startTask)
      void log.stop()
      void conf.stop()
      void datahome.stop()
    }
  })
}
