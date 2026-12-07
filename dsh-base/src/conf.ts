import { Service, type Context } from '@deepseek-ai/cordis'
import { join } from 'node:path'
import type z from '@deepseek-ai/schemastery'
import { bootConf } from './conf/boot.ts'
import { ConfWatch, volatileSubPaths } from './conf/watch.ts'
import type { DataHome } from './data-home.ts'

declare module '@deepseek-ai/cordis' {
  interface Context {
    conf: Conf
  }
}

interface Registration<T = unknown> {
  rowKey: string
  schema: z<any, T>
  cordis: T | undefined
}

export class Conf extends Service {
  private readonly regs = new Map<string, Registration>()
  private readonly effs = new Map<string, unknown>()
  private readonly dataHome: string
  private confWatch?: ConfWatch
  private resolveReady!: () => void
  private readonly readyPromise: Promise<void>

  constructor(ctx: Context, datahome: DataHome) {
    super(ctx, 'conf')
    this.dataHome = datahome.getPath()
    this.readyPromise = new Promise((resolve) => { this.resolveReady = resolve })
  }

  register<T>(rowKey: string, schema: z<any, T>, cordisConfig?: T): void {
    this.regs.set(rowKey, { rowKey, schema, cordis: cordisConfig })
  }

  whenReady(): Promise<void> {
    return this.readyPromise
  }

  get<T>(rowKey: string): T {
    if (!this.effs.has(rowKey)) {
      throw new Error(`conf row "${rowKey}" 尚未 resolve；请先 await conf.whenReady()`)
    }
    return this.effs.get(rowKey) as T
  }

  async start(): Promise<void> {
    const confPath = join(this.dataHome, 'conf', 'conf.yml')
    for (const [key, reg] of this.regs) {
      const eff = bootConf(this.ctx, reg.cordis, { rowKey: key, rowSchema: reg.schema, dataHome: this.dataHome })
      this.effs.set(key, eff)
    }
    this.confWatch = new ConfWatch(this.ctx, { confPath })
    for (const [key, reg] of this.regs) {
      const schema = reg.schema as unknown as { dict?: Record<string, z<any, any> > }
      if (!schema.dict) continue
      const eff = this.effs.get(key)
      for (const [section, sectionSchema] of Object.entries(schema.dict)) {
        const path = `${key}.${section}`
        const value = (eff as Record<string, unknown> | undefined)?.[section]
        this.confWatch.register(path, sectionSchema, value, volatileSubPaths(sectionSchema))
      }
    }
    this.confWatch.refresh()
    this.confWatch.start()
  }

  ready(): void {
    this.resolveReady()
  }

  protected [Service.init](): void {
    void this.start()
  }

  async stop(): Promise<void> {
    this.confWatch?.stop()
  }
}
