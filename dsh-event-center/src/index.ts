import type { Context } from '@deepseek-ai/cordis'
import { moduleLog } from '@fateironist/dsh-base'
import { EventCenter } from './event-center.ts'

declare module '@deepseek-ai/cordis' {
  interface Context {
    eventCenter: EventCenter
  }
}

export { EventCenter, InteractionTimeoutError, resultNameOf } from './event-center.ts'
export type {
  EventHandler,
  InteractMeta,
  SubscriberInfo,
  SubscribersResult,
  SubscriptionHandle,
} from './event-center.ts'
export type { EventEnvelope, EventMeta, PublishMeta } from './event.ts'

export const name = 'event-center'
// 依赖 dsh-base 的 Log service：保证 exporter 先于本插件日志挂载，日志经 base 落盘 $datahome/logs
export const inject = ['log'] as const

export function apply(ctx: Context, config: unknown): void {
  new EventCenter(ctx)
  moduleLog(ctx.logger, 'event-center').info({ event: 'event-center.apply', config })
}
