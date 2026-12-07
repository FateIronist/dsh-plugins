import { Service, type Context } from '@deepseek-ai/cordis'
import { resolveDshHome } from '@deepseek-ai/dsh-home-paths'
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync, type Dirent } from 'node:fs'
import { createHash } from 'node:crypto'
import { dirname, join } from 'node:path'
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml'
import { deepEqual } from './conf/merge.ts'
import { seedSchema, type SeedConfig, type SeedMergePolicy, type SeedPolicy, type SeedRule } from './schema.ts'
import { moduleLog } from './log.ts'

declare module '@deepseek-ai/cordis' {
  interface Context {
    datahome: DataHome
  }
}

type Log = ReturnType<typeof moduleLog>

export interface MergedSeed {
  content: Buffer
  policy: SeedMergePolicy
}

/**
 * 默认播种规则。`conf/` 用 replace-with-backup + merge：每次 seed 变化时把旧
 * conf.yml 备份到 pending，再写合并结果，交给 Agent 合并；pending 未处理时跳过更新。
 */
export const DEFAULT_SEED: SeedConfig = {
  rule: 'create-if-not-absent',
  policy: 'merge',
  rules: [{ path: 'conf/', rule: 'replace-with-backup', policy: 'merge' }],
}

export class DataHome extends Service {
  private readonly root: string
  private readonly seedDirs: string[] = []

  constructor(ctx: Context) {
    super(ctx, 'datahome')
    this.root = join(resolveDshHome(), 'data', 'fateironist-dsh')
  }

  getPath(): string {
    return this.root
  }

  register(seedDir: string): void {
    this.seedDirs.push(seedDir)
  }

  async start(): Promise<void> {
    const log = moduleLog(this.ctx.logger, 'src/data-home.ts')
    mkdirSync(this.root, { recursive: true })
    const seed = this.readSeedConfig()
    const groups = collectSeedGroups(this.seedDirs)
    const merged = mergeSeedTrees(groups, seed, log)
    applyMergedSeeds(merged, this.root, seed, log)
    log.info({ event: 'datahome.ready', source: { method: 'start' }, path: this.root })
  }

  protected [Service.init](): void {
    void this.start()
  }

  async stop(): Promise<void> {
    // nothing to clean
  }

  private readSeedConfig(): SeedConfig {
    const confPath = join(this.root, 'conf', 'conf.yml')
    if (!existsSync(confPath)) return DEFAULT_SEED
    try {
      const doc = parseYaml(readFileSync(confPath, 'utf8')) as Record<string, unknown> | null
      const base = doc?.['base'] as Record<string, unknown> | undefined
      // 全名 = 插件名.机制名.配置名：seed 归属 datahome 机制（base.datahome.seed）
      const seed = (base?.['datahome'] as Record<string, unknown> | undefined)?.['seed']
      if (seed === undefined) return DEFAULT_SEED
      return seedSchema(seed) as SeedConfig
    } catch (error) {
      moduleLog(this.ctx.logger, 'src/data-home.ts').warn({
        event: 'datahome.seed.config.invalid',
        source: { method: 'readSeedConfig' },
        message: 'seed 配置校验失败，使用默认规则',
      }, error)
      return DEFAULT_SEED
    }
  }
}

/** 收集各 seed 树的文件：相对路径 → 按注册顺序排列的源文件路径。 */
export function collectSeedGroups(seedDirs: readonly string[]): Map<string, string[]> {
  const groups = new Map<string, string[]>()
  for (const seedDir of seedDirs) {
    for (const rel of collectFiles(seedDir)) {
      const list = groups.get(rel)
      if (list) list.push(join(seedDir, rel))
      else groups.set(rel, [join(seedDir, rel)])
    }
  }
  return groups
}

/** 层1：多个 seed 树同名文件按 policy 先合并成一份虚拟 seed。 */
export function mergeSeedTrees(groups: Map<string, string[]>, seed: SeedConfig, log: Log): Map<string, MergedSeed> {
  const candidates = [...groups.keys()]
  const merged = new Map<string, MergedSeed>()
  for (const [rel, sources] of groups) {
    const policy = resolveMergePolicy(rel, seed, candidates)
    // 单源没有“同名合并”发生；非 YAML 的 merge 在这里不必降级报警
    if (sources.length === 1) {
      const effective = policy === 'merge' && !isYamlFile(rel) ? 'use-first' : policy
      merged.set(rel, { content: readFileSync(sources[0]), policy: effective })
      continue
    }
    if (policy === 'merge' && !isYamlFile(rel)) {
      log.error({
        event: 'datahome.seed.policy.unsupported',
        source: { method: 'mergeSeedTrees' },
        file: rel,
        policy,
        fallback: 'use-first',
        message: 'merge 仅支持 YAML，非 YAML 文件降级为 use-first',
      })
      merged.set(rel, { content: readFileSync(sources[0]), policy: 'use-first' })
      continue
    }
    if (policy === 'use-end') {
      merged.set(rel, { content: readFileSync(sources[sources.length - 1]), policy })
      continue
    }
    if (policy === 'use-first') {
      merged.set(rel, { content: readFileSync(sources[0]), policy })
      continue
    }
    merged.set(rel, { content: mergeYamlSources(rel, sources, log), policy })
  }
  return merged
}

/** 层2：虚拟 seed 按 rule 落到 datahome。 */
export function applyMergedSeeds(merged: Map<string, MergedSeed>, dataHome: string, seed: SeedConfig, log: Log): void {
  const candidates = [...merged.keys()]
  const statePath = join(dataHome, 'backup', 'seed-state.json')
  let seedState: Record<string, string> = {}
  try {
    if (existsSync(statePath)) {
      seedState = JSON.parse(readFileSync(statePath, 'utf8')) as Record<string, string>
    }
  } catch (error) {
    log.warn({ event: 'datahome.seed.state.invalid', source: { method: 'applyMergedSeeds' }, file: statePath }, error)
    seedState = {}
  }
  let stateDirty = false
  for (const [rel, item] of merged) {
    const dst = join(dataHome, rel)
    mkdirSync(dirname(dst), { recursive: true })
    const rule = resolveSeedRule(rel, seed, candidates)

    try {
      if (rule === 'create-if-not-absent') {
        if (existsSync(dst)) continue
        writeFileSync(dst, item.content, { flag: 'wx' })
      } else if (rule === 'overwrite') {
        writeFileSync(dst, item.content)
      } else if (rule === 'replace-with-backup') {
        const seedHash = createHash('sha256').update(item.content).digest('hex')
        const pending = join(dataHome, 'backup', 'pending', rel)
        if (!existsSync(dst)) {
          writeFileSync(dst, item.content)
          seedState[rel] = seedHash
          stateDirty = true
        } else if (readFileSync(dst).equals(item.content)) {
          if (seedState[rel] !== seedHash) {
            seedState[rel] = seedHash
            stateDirty = true
          }
        } else if (seedState[rel] === seedHash) {
          // seed 没变，保留用户当前文件
        } else if (existsSync(pending)) {
          log.warn({
            event: 'datahome.seed.pending.exists',
            source: { method: 'applyMergedSeeds' },
            file: rel,
            pending,
            message: 'pending 备份已存在，跳过本次 seed 更新，等待 Agent 合并',
          })
          continue
        } else {
          mkdirSync(dirname(pending), { recursive: true })
          copyFileSync(dst, pending)
          writeFileSync(dst, item.content)
          seedState[rel] = seedHash
          stateDirty = true
        }
      } else {
        writeFileSync(dst, item.content)
      }
      log.debug({
        event: 'datahome.file.seeded',
        source: { method: 'applyMergedSeeds' },
        file: dst,
        policy: item.policy,
        rule,
      })
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EEXIST') continue
      log.error({ event: 'datahome.file.failed', source: { method: 'applyMergedSeeds' }, file: dst }, error)
    }
  }
  if (stateDirty) {
    try {
      mkdirSync(dirname(statePath), { recursive: true })
      writeFileSync(statePath, JSON.stringify(seedState, null, 2), 'utf8')
    } catch (error) {
      log.error({ event: 'datahome.seed.state.failed', source: { method: 'applyMergedSeeds' }, file: statePath }, error)
    }
  }
}

/** 层1 YAML 合并：深合并，冲突保留前面的（先注册的 seed 胜）。 */
function mergeYamlSources(rel: string, sources: readonly string[], log: Log): Buffer {
  let acc: unknown
  for (const src of sources) {
    let parsed: unknown
    try {
      parsed = parseYaml(readFileSync(src, 'utf8'))
    } catch (error) {
      log.error({
        event: 'datahome.seed.merge.parse.failed',
        source: { method: 'mergeYamlSources' },
        file: rel,
        src,
      }, error)
      continue
    }
    if (parsed === undefined || parsed === null) continue
    acc = acc === undefined ? parsed : mergeSeedYaml(parsed, acc)
  }
  if (acc === undefined) return readFileSync(sources[0])
  return Buffer.from(stringifyYaml(acc), 'utf8')
}

/** 层1 YAML 合并：映射递归，数组按“前者优先、后者去重追加”，标量前者优先。 */
function mergeSeedYaml(base: unknown, over: unknown): unknown {
  if (Array.isArray(base) && Array.isArray(over)) {
    const merged = [...over]
    for (const item of base) {
      if (!merged.some((current) => sameArrayItem(current, item))) merged.push(item)
    }
    return merged
  }
  if (isPlainObject(base) && isPlainObject(over)) {
    const out: Record<string, unknown> = { ...over }
    for (const key of Object.keys(base)) {
      out[key] = key in over ? mergeSeedYaml(base[key], out[key]) : base[key]
    }
    return out
  }
  return over === undefined ? base : over
}

/** 数组元素去重：带 name 的对象按 name，其余按深相等。 */
function sameArrayItem(a: unknown, b: unknown): boolean {
  if (isPlainObject(a) && isPlainObject(b) && typeof a.name === 'string' && typeof b.name === 'string') {
    return a.name === b.name
  }
  return deepEqual(a, b)
}

export function collectFiles(root: string): string[] {
  const files: string[] = []
  const walk = (dir: string, prefix: string): void => {
    let entries: Dirent[]
    try {
      entries = readdirSync(dir, { withFileTypes: true })
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return
      throw error
    }
    for (const entry of entries) {
      if (entry.name.startsWith('.')) continue
      if (entry.isDirectory()) walk(join(dir, entry.name), `${prefix}${entry.name}/`)
      else files.push(`${prefix}${entry.name}`)
    }
  }
  walk(root, '')
  return files
}

export function matches(rel: string, rule: SeedRule): boolean {
  if (rule.path === '/') return true
  if (rule.path.endsWith('/')) return rel.startsWith(rule.path)
  return rel === rule.path
}

/** 按“匹配文件数最少的规则最具体”解析某一层的策略。 */
export function resolveSeedRule(rel: string, seed: SeedConfig, candidates: readonly string[]): SeedPolicy {
  return resolveAction(rel, seed.rules, 'rule', seed.rule, candidates) as SeedPolicy
}

/** 按“匹配文件数最少的规则最具体”解析层1的预合并策略。 */
export function resolveMergePolicy(rel: string, seed: SeedConfig, candidates: readonly string[]): SeedMergePolicy {
  return resolveAction(rel, seed.rules, 'policy', seed.policy, candidates) as SeedMergePolicy
}

function resolveAction(
  rel: string,
  rules: readonly SeedRule[],
  field: 'rule' | 'policy',
  fallback: SeedPolicy | SeedMergePolicy,
  candidates: readonly string[],
): SeedPolicy | SeedMergePolicy {
  let best: SeedRule | undefined
  let bestCount = Number.POSITIVE_INFINITY
  for (const rule of rules) {
    if (rule[field] === undefined || !matches(rel, rule)) continue
    const count = candidates.reduce((total, candidate) => total + (matches(candidate, rule) ? 1 : 0), 0)
    if (count < bestCount) {
      best = rule
      bestCount = count
    }
  }
  return best?.[field] ?? fallback
}

function isYamlFile(rel: string): boolean {
  return /\.ya?ml$/i.test(rel)
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
