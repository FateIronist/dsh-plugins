/**
 * dsh-touchpoint：touchpoint 的 DSH 接入层（Client 侧 + 传输）。
 * 按 touchpoint.clients 列表为每个 session 建一对 Client + Agent；
 * 每个 Client 独占订阅 touchpoint.client.<sessionId>.*，Server 从自己的 server 主题入站。
 */
import type { Context } from '@deepseek-ai/cordis'
import { moduleLog } from '@fateironist/dsh-base'
import { applyTouchpointClients } from './client-service.ts'
import { touchpointSchema, type TouchpointConfig } from './conf.ts'

export const name = 'touchpoint'
export const inject = ['conf', 'log', 'eventCenter'] as const

export function apply(ctx: Context, config: TouchpointConfig = {
  clients: [],
  behaviorScan: { enabled: true, intervalSeconds: 300 },
}): void {
  const log = moduleLog(ctx.logger, 'src/index.ts')
  ctx.conf.register('touchpoint', touchpointSchema, config)
  // preset 子插件挂载时 apply 的 config 可能为 undefined；配置以 conf 行 resolve 后为准。
  void ctx.conf.whenReady().then(() => {
    let eff: TouchpointConfig
    try {
      eff = ctx.conf.get<TouchpointConfig>('touchpoint')
    } catch (error) {
      log.error({ event: 'conf.row.unavailable', source: { method: 'apply' }, row: 'touchpoint', message: 'conf 行未 resolve，touchpoint client 未装配' }, error)
      return
    }
    applyTouchpointClients(ctx, log, eff)
  }, (error: unknown) => {
    log.error({ event: 'conf.ready.failed', source: { method: 'apply' } }, error)
  })
}

export { EventCenterClientTransport } from './transport/client-transport.ts'
export type { EventCenterClientTransportOptions } from './transport/client-transport.ts'
export { clientTopics, serverTopics } from './topics.ts'
export type { TouchpointTopics } from './topics.ts'
export { BEHAVIOR_SCAN_PROMPT } from './behavior-scan.ts'
export { TOUCHPOINT_CALL_TOOL_NAME, registerTouchpointTool } from './tool.ts'
export { behaviorScanSchema, touchpointSchema, touchpointServerSchema } from './conf.ts'
export type {
  TouchpointClientConfig,
  TouchpointConfig,
  TouchpointModelConfig,
  TouchpointServerConfig,
} from './conf.ts'
export type { TouchpointClientRuntime } from './client-service.ts'
