import { fileURLToPath } from 'node:url'
import type { Context } from '@deepseek-ai/cordis'
import type { FolotoyPassportConfig } from './conf.ts'
import { apply as applyWsServer, name, inject } from './ws-server/index.ts'

export { name, inject }
export { apply }
export { FolotoyPassportSchema, type FolotoyPassportConfig } from './conf.ts'

function apply(ctx: Context, config: FolotoyPassportConfig): void {
  ctx.datahome.register(fileURLToPath(new URL('../seed', import.meta.url)))
  applyWsServer(ctx, config)
}
