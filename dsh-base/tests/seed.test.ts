import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { parse as parseYaml } from 'yaml'
import {
  applyMergedSeeds,
  collectSeedGroups,
  DEFAULT_SEED,
  matches,
  mergeSeedTrees,
  resolveMergePolicy,
  resolveSeedRule,
} from '../src/data-home.ts'
import { seedSchema, type SeedConfig } from '../src/schema.ts'

const tempDirs: string[] = []

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-seed-'))
  tempDirs.push(dir)
  return dir
}

function seedTree(files: Record<string, string>): string {
  const root = tempDir()
  for (const [rel, body] of Object.entries(files)) {
    const file = join(root, rel)
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, body, 'utf8')
  }
  return root
}

function fakeLog() {
  const errors: unknown[] = []
  const log = {
    debug: () => {},
    info: () => {},
    warn: () => {},
    error: (...args: unknown[]) => { errors.push(args) },
  } as never
  return { log, errors }
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

const BASE: SeedConfig = {
  rule: 'create-if-not-absent',
  policy: 'merge',
  rules: [{ path: 'conf/', rule: 'overwrite', policy: 'merge' }],
}

describe('seed schema', () => {
  it('新结构：rule / policy 默认值与 rules 覆盖', () => {
    const parsed = seedSchema({ rules: [{ path: 'conf/', rule: 'overwrite', policy: 'use-end' }] })
    expect(parsed.rule).toBe('create-if-not-absent')
    expect(parsed.policy).toBe('merge')
    expect(parsed.rules).toEqual([{ path: 'conf/', rule: 'overwrite', policy: 'use-end' }])
  })

  it('允许 rule/policy 只覆盖其中一项', () => {
    const parsed = seedSchema({ rule: 'overwrite', policy: 'use-first', rules: [{ path: 'conf/' }] })
    expect(parsed.rules[0]).toEqual({ path: 'conf/' })
  })
})

describe('默认规则', () => {
  it('seed/conf/ 默认 replace-with-backup + merge，其余文件仍 create-if-not-absent', () => {
    const candidates = ['conf/conf.yml', 'companion-bot/system/prompt.md']
    expect(resolveSeedRule('conf/conf.yml', DEFAULT_SEED, candidates)).toBe('replace-with-backup')
    expect(resolveMergePolicy('conf/conf.yml', DEFAULT_SEED, candidates)).toBe('merge')
    expect(resolveSeedRule('companion-bot/system/prompt.md', DEFAULT_SEED, candidates)).toBe('create-if-not-absent')
  })
})

describe('seed path matching', () => {
  it('matches: / 命中全部，目录前缀按 / 结尾', () => {
    expect(matches('a.txt', { path: '/' })).toBe(true)
    expect(matches('conf/conf.yml', { path: '/' })).toBe(true)
    expect(matches('conf/conf.yml', { path: 'conf/' })).toBe(true)
    expect(matches('logs/a.jsonl', { path: 'conf/' })).toBe(false)
    expect(matches('conf/conf.yml', { path: 'conf/conf.yml' })).toBe(true)
  })

  it('两层各自按“匹配文件数最少”的规则解析', () => {
    const seed: SeedConfig = {
      rule: 'create-if-not-absent',
      policy: 'merge',
      rules: [
        { path: '/', rule: 'overwrite' },
        { path: 'conf/', rule: 'overwrite', policy: 'use-end' },
        { path: 'conf/conf.yml', rule: 'create-if-not-absent', policy: 'merge' },
      ],
    }
    const candidates = ['conf/conf.yml', 'conf/other.yml', 'x.txt']
    expect(resolveSeedRule('conf/conf.yml', seed, candidates)).toBe('create-if-not-absent')
    expect(resolveSeedRule('conf/other.yml', seed, candidates)).toBe('overwrite')
    expect(resolveSeedRule('x.txt', seed, candidates)).toBe('overwrite')
    expect(resolveMergePolicy('conf/conf.yml', seed, candidates)).toBe('merge')
    expect(resolveMergePolicy('conf/other.yml', seed, candidates)).toBe('use-end')
    expect(resolveMergePolicy('x.txt', seed, candidates)).toBe('merge')
  })
})

describe('层1：多个 seed 同名文件预合并', () => {
  let first: string
  let second: string
  beforeEach(() => {
    first = seedTree({
      'conf/conf.yml': 'a: 1\nn:\n  x: 1\n  y: 2\n',
      'a.txt': 'one',
    })
    second = seedTree({
      'conf/conf.yml': 'a: 2\nb: 2\nn:\n  x: 9\n  z: 3\n',
      'a.txt': 'two',
    })
  })

  it('merge：YAML 深合并，冲突保留先注册的 seed', () => {
    const { log } = fakeLog()
    const merged = mergeSeedTrees(collectSeedGroups([first, second]), BASE, log)
    const yaml = parseYaml(merged.get('conf/conf.yml')!.content.toString('utf8'))
    expect(yaml).toEqual({ a: 1, b: 2, n: { x: 1, y: 2, z: 3 } })
    expect(merged.get('conf/conf.yml')!.policy).toBe('merge')
  })

  it('非 YAML merge 降级 use-first 并记 error', () => {
    const { log, errors } = fakeLog()
    const merged = mergeSeedTrees(collectSeedGroups([first, second]), BASE, log)
    expect(merged.get('a.txt')!.content.toString('utf8')).toBe('one')
    expect(merged.get('a.txt')!.policy).toBe('use-first')
    expect(JSON.stringify(errors)).toContain('datahome.seed.policy.unsupported')
  })

  it('use-first / use-end', () => {
    const { log } = fakeLog()
    const firstCfg: SeedConfig = { rule: 'create-if-not-absent', policy: 'use-first', rules: [] }
    const endCfg: SeedConfig = { rule: 'create-if-not-absent', policy: 'use-end', rules: [] }
    expect(mergeSeedTrees(collectSeedGroups([first, second]), firstCfg, log).get('a.txt')!.content.toString()).toBe('one')
    expect(mergeSeedTrees(collectSeedGroups([first, second]), endCfg, log).get('a.txt')!.content.toString()).toBe('two')
  })

  it('单源非 YAML 不触发 merge 降级 error', () => {
    const single = seedTree({ 'readme.md': 'hello' })
    const { log, errors } = fakeLog()
    const merged = mergeSeedTrees(collectSeedGroups([single]), BASE, log)
    expect(merged.get('readme.md')!.content.toString()).toBe('hello')
    expect(merged.get('readme.md')!.policy).toBe('use-first')
    expect(errors).toHaveLength(0)
  })

  it('数组：前者优先，后者按 name/值去重追加', () => {
    const a = seedTree({
      'conf/conf.yml': 'list:\n  - name: a\n  - name: b\nvals: [1, 2, 3]\n',
    })
    const b = seedTree({
      'conf/conf.yml': 'list:\n  - name: b\n  - name: c\nvals: [2, 4]\n',
    })
    const { log } = fakeLog()
    const merged = mergeSeedTrees(collectSeedGroups([a, b]), BASE, log)
    const yaml = parseYaml(merged.get('conf/conf.yml')!.content.toString('utf8'))
    expect(yaml.list).toEqual([{ name: 'a' }, { name: 'b' }, { name: 'c' }])
    expect(yaml.vals).toEqual([1, 2, 3, 4])
  })
})

describe('层2：虚拟 seed 落到 datahome', () => {
  let first: string
  let second: string
  beforeEach(() => {
    first = seedTree({
      'conf/conf.yml': 'a: 1\nn:\n  x: 1\n  y: 2\n',
      'a.txt': 'one',
    })
    second = seedTree({
      'conf/conf.yml': 'a: 2\nb: 2\nn:\n  x: 9\n  z: 3\n',
      'a.txt': 'two',
    })
  })

  function merged() {
    const { log } = fakeLog()
    return mergeSeedTrees(collectSeedGroups([first, second]), BASE, log)
  }

  it('create-if-not-absent / overwrite', () => {
    const { log } = fakeLog()
    const dataHome = tempDir()
    applyMergedSeeds(merged(), dataHome, BASE, log)
    expect(readFileSync(join(dataHome, 'a.txt'), 'utf8')).toBe('one')

    const keepCfg: SeedConfig = { rule: 'create-if-not-absent', policy: 'merge', rules: [] }
    writeFileSync(join(dataHome, 'a.txt'), 'existing')
    applyMergedSeeds(merged(), dataHome, { ...keepCfg, rules: [{ path: 'a.txt', rule: 'create-if-not-absent' }] }, log)
    expect(readFileSync(join(dataHome, 'a.txt'), 'utf8')).toBe('existing')

    const overwriteCfg: SeedConfig = { rule: 'overwrite', policy: 'merge', rules: [] }
    applyMergedSeeds(merged(), dataHome, overwriteCfg, log)
    expect(readFileSync(join(dataHome, 'a.txt'), 'utf8')).toBe('one')
  })

  it('replace-with-backup：备份原文后写新 seed；pending 已存在则跳过', () => {
    const { log } = fakeLog()
    const dataHome = tempDir()
    const cfg: SeedConfig = { rule: 'replace-with-backup', policy: 'merge', rules: [] }
    writeFileSync(join(dataHome, 'a.txt'), 'user', 'utf8')

    applyMergedSeeds(merged(), dataHome, cfg, log)
    expect(readFileSync(join(dataHome, 'a.txt'), 'utf8')).toBe('one')
    expect(readFileSync(join(dataHome, 'backup/pending/a.txt'), 'utf8')).toBe('user')

    writeFileSync(join(dataHome, 'a.txt'), 'next-seed', 'utf8')
    applyMergedSeeds(merged(), dataHome, cfg, log)
    expect(readFileSync(join(dataHome, 'a.txt'), 'utf8')).toBe('next-seed')
    expect(readFileSync(join(dataHome, 'backup/pending/a.txt'), 'utf8')).toBe('user')
  })

  it('replace-with-backup：pending 存在时新 seed 跳过，清理后重试', () => {
    const { log } = fakeLog()
    const dataHome = tempDir()
    const cfg: SeedConfig = { rule: 'replace-with-backup', policy: 'merge', rules: [] }
    writeFileSync(join(dataHome, 'a.txt'), 'user', 'utf8')
    applyMergedSeeds(merged(), dataHome, cfg, log)
    expect(readFileSync(join(dataHome, 'a.txt'), 'utf8')).toBe('one')
    expect(readFileSync(join(dataHome, 'backup/pending/a.txt'), 'utf8')).toBe('user')

    const newer = seedTree({ 'a.txt': 'two' })
    const next = mergeSeedTrees(collectSeedGroups([newer]), cfg, log)
    applyMergedSeeds(next, dataHome, cfg, log)
    expect(readFileSync(join(dataHome, 'a.txt'), 'utf8')).toBe('one')
    expect(readFileSync(join(dataHome, 'backup/pending/a.txt'), 'utf8')).toBe('user')

    rmSync(join(dataHome, 'backup/pending'), { recursive: true, force: true })
    applyMergedSeeds(next, dataHome, cfg, log)
    expect(readFileSync(join(dataHome, 'a.txt'), 'utf8')).toBe('two')
    expect(readFileSync(join(dataHome, 'backup/pending/a.txt'), 'utf8')).toBe('one')
  })

  it('replace-with-backup：目标不存在直接写，不建 pending', () => {
    const { log } = fakeLog()
    const dataHome = tempDir()
    const cfg: SeedConfig = { rule: 'replace-with-backup', policy: 'merge', rules: [] }
    const single = seedTree({ 'x.txt': 'seed' })
    applyMergedSeeds(mergeSeedTrees(collectSeedGroups([single]), cfg, log), dataHome, cfg, log)
    expect(readFileSync(join(dataHome, 'x.txt'), 'utf8')).toBe('seed')
    expect(existsSync(join(dataHome, 'backup/pending/x.txt'))).toBe(false)
  })

})
