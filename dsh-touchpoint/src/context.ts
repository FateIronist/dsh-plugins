/** dsh-event-center 未自带 cordis 增强，本插件消费处就近声明。 */
import type { EventCenter } from '@fateironist/dsh-event-center'

declare module '@deepseek-ai/cordis' {
  interface Context {
    eventCenter: EventCenter
  }
}

export {}
