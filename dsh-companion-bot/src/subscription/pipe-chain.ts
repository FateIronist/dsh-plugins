/**
 * pipe-chain（subscription-prime）：多个 pipe 组成一条链对 event 处理，
 * pipe 取代 filter——filter 无法承载缓存队列这类偏阻塞的语义。
 * pipe 收 event、出 event，逐段传给下游。priority 数字越小越靠前，
 * 默认 100，同 priority 按注册顺序；end 恒 MAX（链尾）、buffer-queue 恒 MAX-1。
 * 对外服务 companionBotPipes：外部插件经 register 插入自定义 pipe
 * （preset 作用域内可达——服务发布在 preset 子树，不向宿主根泄漏）。
 */
import { Context, Service } from '@deepseek-ai/cordis'
import type { EventEnvelope } from '@fateironist/dsh-event-center'

export const DEFAULT_PIPE_PRIORITY = 100
export const BUFFER_QUEUE_PRIORITY = Number.MAX_SAFE_INTEGER - 1
export const END_PRIORITY = Number.MAX_SAFE_INTEGER

/** chain 中的一个 pipe。 */
export interface AgentPipe {
  readonly name: string
  process(event: EventEnvelope): void
  dispose(): void
}

/** pipe 工厂：拿到下游 pipe，返回本段 pipe。 */
export type AgentPipeFactory = (downstream: AgentPipe) => AgentPipe

interface PipeEntry {
  name: string
  factory: AgentPipeFactory
  priority: number
  seq: number
}

export class CompanionBotPipes extends Service {
  private readonly entries: PipeEntry[] = []
  private seq = 0

  constructor(ctx: Context) {
    super(ctx, 'companionBotPipes')
  }

  /** 外部插件插 pipe：priority 默认 100；同名重复注册抛错。 */
  register(name: string, factory: AgentPipeFactory, priority: number = DEFAULT_PIPE_PRIORITY): void {
    if (this.entries.some((entry) => entry.name === name)) {
      throw new Error(`companion-bot: pipe "${name}" already registered`)
    }
    this.entries.push({ name, factory, priority, seq: this.seq++ })
  }

  /**
   * 把外部 pipe 与内置 pipe 按优先级串成链，返回链头。
   * 链头 process 即投递入口；dispose 逆序拆除全部 pipe。
   */
  build(builtins: readonly { name: string; priority: number; factory: AgentPipeFactory }[]): AgentPipe {
    const all = [
      ...this.entries,
      ...builtins.map((builtin, index) => ({ ...builtin, seq: -builtins.length + index })),
    ].sort((a, b) => a.priority - b.priority || a.seq - b.seq)
    const built: AgentPipe[] = []
    let downstream: AgentPipe = { name: 'sink', process: () => {}, dispose: () => {} }
    for (let i = all.length - 1; i >= 0; i--) {
      downstream = all[i].factory(downstream)
      built.push(downstream)
    }
    return {
      name: 'pipe-chain',
      process: (event) => downstream.process(event),
      dispose: () => {
        for (const pipe of built) {
          try {
            pipe.dispose()
          } catch {
            // 拆除阶段单个 pipe 抛错不阻断其余拆除
          }
        }
      },
    }
  }
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    companionBotPipes: CompanionBotPipes
  }
}
