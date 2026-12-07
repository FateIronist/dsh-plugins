/**
 * 提示词注入（system-injection-prime）：挂载期按 system 数组快照逐条注册
 * ctx.systemPrompt.section（注册即 ctx.effect 级——重挂先拆旧再注册）。
 * 数组整体 volatile；provider 每次组装提示词时现求值（不缓存）：
 * 按挂载时的 name 在 live 数组里找当前成员，读它当前的 file 正文，
 * 用 <name> 包裹后返回；找不到（增删/改名）返回空串，读失败记 error、返回空串。
 * 已有成员的 file/正文实时；name/order 与增删条目重挂生效。
 */
import { readFileSync } from 'node:fs'
import { resolve, sep } from 'node:path'
import type { Context, Volatile } from '@deepseek-ai/cordis'
import { readLive, type LogMethods } from '@fateironist/dsh-base'
import type { SystemSectionConfig } from '../conf.ts'

export function applySystemInjection(ctx: Context, sections: Volatile<SystemSectionConfig[]>, log: LogMethods): void {
  const dataHome = ctx.datahome.getPath()
  const snapshot = readLive(sections)
  for (const spec of snapshot) {
    if (spec.name === '') {
      log.warn({ event: 'system.section.skipped', source: { method: 'applySystemInjection' }, reason: 'empty-name', file: spec.file })
      continue
    }
    const dispose = ctx.systemPrompt.section({
      name: spec.name,
      order: spec.order,
      text: () => {
        const live = readLive(sections).find((entry) => entry.name === spec.name)
        if (live === undefined) return ''
        return renderSection(live, dataHome, log)
      },
    })
    ctx.effect(() => dispose, 'companion-bot.system-injection.section')
  }
  log.info({ event: 'system.injection.applied', source: { method: 'applySystemInjection' }, sections: snapshot.length })
}

function renderSection(spec: SystemSectionConfig, dataHome: string, log: LogMethods): string {
  const rel = spec.file.replace(/^\$datahome\/?/, '').replace(/^\//, '')
  const full = resolve(dataHome, rel)
  if (full !== dataHome && !full.startsWith(dataHome + sep)) {
    log.error({ event: 'system.section.path.escaped', source: { method: 'renderSection' }, name: spec.name, file: spec.file })
    return ''
  }
  try {
    const body = readFileSync(full, 'utf8')
    return `<${spec.name}>\n${body}\n</${spec.name}>`
  } catch (error) {
    log.error({ event: 'system.section.read.failed', source: { method: 'renderSection' }, name: spec.name, file: spec.file }, error)
    return ''
  }
}
