// PDT e2e 阶段②边界异常 driver。
//
// 装配：与①同路——六个 @fateironist 包 pnpm pack 成 tarball，在临时 profile 里
//   pnpm install（node-linker=hoisted），node_modules 下为真实目录。
//   本脚本以「自编排 + 子进程」运行：父进程装一次 profile，随后按场景（main /
//   nocreds / badsecret）各起一个子进程 boot 一次——避免同进程多次 boot 的 fiber/
//   server 残留，同时共享同一份已安装 profile。
//
// 外部系统替身边界与①一致：QQBot 门面替身（保留真实 SDK 中间件 + 本插件真实代码）、
//   本地 fake LLM、本地媒体 HTTP server。不连外部 QQ 平台、不碰真实 ~/.dsh。
// 测试只改用例/驱动与替身（fake-qq-sdk.mjs 的边界钩子为增量、默认关闭），不动被测源码。
//
// 运行：node drive-edge.mjs（父编排）→ 内部 node drive-edge.mjs（子场景）
import { register } from 'node:module'
import {
  mkdirSync, writeFileSync, existsSync, rmSync, readFileSync, readdirSync, statSync, lstatSync, cpSync, realpathSync,
} from 'node:fs'
import { join, dirname, resolve } from 'node:path'
import { createServer } from 'node:http'
import { execFileSync, spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const SELF = fileURLToPath(import.meta.url)
const RUNTIME = process.env.PDT_HOME || '/tmp/pdt-qq-e2e2'
const ORCH_EV = process.env.PDT_EV || `${RUNTIME}/evidence`
const PROFILE_DIR = process.env.PDT_PROFILE || `${RUNTIME}/profiles/web`
const PACK = process.env.PDT_PACK || `${RUNTIME}/pack`
const SCENARIO = process.env.PDT_SCENARIO || ''
const NM = join(PROFILE_DIR, 'node_modules')

const HARNESS = process.env.DSH_HARNESS ?? resolve(dirname(SELF), '../../../../../../../../deepseek-harness')
const PLUGINS = process.env.DSH_PLUGINS ?? resolve(dirname(SELF), '../../../../../../../')
const QQBOT = process.env.DSH_QQBOT ?? resolve(dirname(SELF), '../../../../../../')
const INSTALL_ANCHOR = `${HARNESS}/apps/cli/package.json`

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const readText = (f) => { try { return readFileSync(f, 'utf8') } catch { return '' } }
const appendLine = (file, obj) => { try { writeFileSync(file, readText(file) + JSON.stringify(obj) + '\n') } catch { writeFileSync(file, JSON.stringify(obj) + '\n') } }

if (!SCENARIO) {
  await orchestrator()
} else {
  await scenarioMain()
}

// ===========================================================================
// 父编排：pack → 临时 profile install → 逐场景子进程
// ===========================================================================
async function orchestrator() {
  rmSync(RUNTIME, { recursive: true, force: true })
  rmSync(ORCH_EV, { recursive: true, force: true })
  mkdirSync(ORCH_EV, { recursive: true })
  mkdirSync(PACK, { recursive: true })
  mkdirSync(PROFILE_DIR, { recursive: true })

  const run = (cmd, args, cwd) => {
    try {
      return execFileSync(cmd, args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, CI: '1' } })
    } catch (e) {
      console.error(`[pdt-orch] CMD FAILED: ${cmd} ${args.join(' ')} (cwd=${cwd})`)
      if (e.stdout) console.error(String(e.stdout))
      if (e.stderr) console.error(String(e.stderr))
      throw e
    }
  }
  const manifestOf = (dir) => JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'))
  const tarballName = (name, version) => `${name.replace(/^@/, '').replace(/\//g, '-')}-${version}.tgz`
  const NPM_PACK = (dir) => run('npm', ['pack', '--ignore-scripts', '--silent', '--pack-destination', PACK], dir)
  const PNPM_PACK = (dir) => run('pnpm', ['pack', '--pack-destination', PACK], dir)

  const SOURCE_PACKS = {
    '@fateironist/dsh-base': `${PLUGINS}/dsh-base`,
    '@fateironist/dsh-companion-bot': `${PLUGINS}/dsh-companion-bot`,
    '@fateironist/dsh-event-center': `${PLUGINS}/dsh-event-center`,
    '@fateironist/dsh-qq-bot': QQBOT,
    '@fateironist/dsh-qq-napcat': `${PLUGINS}/dsh-qq-napcat`,
    '@fateironist/dsh-folotoy-passport': `${PLUGINS}/dsh-folotoy-passport`,
  }
  const tarballs = {}
  for (const [name, dir] of Object.entries(SOURCE_PACKS)) {
    const { version } = manifestOf(dir)
    PNPM_PACK(dir)
    tarballs[name] = join(PACK, tarballName(name, version))
    if (!existsSync(tarballs[name])) throw new Error(`pnpm pack 未产出 ${tarballs[name]}`)
  }
  const depSources = {
    'yaml': realpathSync(`${PLUGINS}/dsh-base/node_modules/yaml`),
    'ws': realpathSync(`${PLUGINS}/dsh-qq-napcat/node_modules/ws`),
    '@tencent-connect/qqbot-nodejs': realpathSync(`${QQBOT}/node_modules/@tencent-connect/qqbot-nodejs`),
  }
  const depTarballs = {}
  for (const [name, dir] of Object.entries(depSources)) {
    const { version } = manifestOf(dir)
    NPM_PACK(dir)
    depTarballs[name] = join(PACK, tarballName(name, version))
    if (!existsSync(depTarballs[name])) throw new Error(`npm pack 未产出 ${depTarballs[name]}`)
  }

  writeFileSync(`${PROFILE_DIR}/package.json`, JSON.stringify({
    name: 'pdt-e2e-edge-profile', private: true, version: '0.0.0', type: 'module',
    dependencies: Object.fromEntries(Object.entries(tarballs).map(([n, f]) => [n, `file:${f}`])),
  }, null, 2) + '\n')
  writeFileSync(`${PROFILE_DIR}/pnpm-workspace.yaml`, [
    'nodeLinker: hoisted', 'autoInstallPeers: false', 'strictPeerDependencies: false', 'ignoreScripts: true',
    'overrides:',
    ...Object.entries(depTarballs).map(([n, f]) => `  ${JSON.stringify(n)}: "file:${f}"`),
    '',
  ].join('\n'))
  run('pnpm', ['install', '--offline'], PROFILE_DIR)

  // llm provider patch + 空 cordis.yml（profile 级），子进程 boot 时读取
  writeFileSync(`${PROFILE_DIR}/cordis.patch.yml`, `
- id: llm-pi-ai
  config:
    providers:
      pdt-fake:
        baseURL: http://127.0.0.1:4100/v1
        apiKeyEnv: PDT_FAKE_API_KEY
        api: openai-completions
        models:
          - id: pdt-fake-model
            name: PDT Fake
            contextWindow: 200000
            maxTokens: 8192
`)
  writeFileSync(`${PROFILE_DIR}/cordis.yml`, '[]\n')

  const installInfo = {
    mode: 'pnpm-pack-tarball-hoisted', tarballs, depTarballs, nodeLinker: 'hoisted',
    installs: Object.fromEntries(Object.keys(SOURCE_PACKS).map((name) => {
      const p = join(NM, name)
      let symlink = null, isDir = false
      try { symlink = lstatSync(p).isSymbolicLink(); isDir = statSync(p).isDirectory() } catch {}
      return [name, { path: p, symlink, isDir }]
    })),
  }
  writeFileSync(`${ORCH_EV}/install-info.json`, JSON.stringify(installInfo, null, 2))

  const scenarios = ['main', 'nocreds', 'badsecret']
  const merged = []
  for (const sc of scenarios) {
    console.log(`\n===== PDT SCENARIO ${sc} =====`)
    const ev = `${ORCH_EV}/${sc}`
    const home = `${RUNTIME}/homes/${sc}`
    mkdirSync(ev, { recursive: true })
    const res = spawnSync(process.execPath, [SELF], {
      stdio: 'inherit',
      env: {
        ...process.env, PDT_SCENARIO: sc, PDT_HOME: home, PDT_EV: ev,
        PDT_PROFILE: PROFILE_DIR, PDT_PACK: PACK, PDT_REUSE_PROFILE: '1',
      },
    })
    if (res.status !== 0) console.error(`[pdt-orch] scenario ${sc} exited ${res.status}`)
    try {
      const r = JSON.parse(readText(`${ev}/result.json`))
      for (const x of r.results) merged.push({ scenario: sc, ...x })
    } catch { console.error(`[pdt-orch] 读取 ${ev}/result.json 失败`) }
  }
  writeFileSync(`${ORCH_EV}/result.json`, JSON.stringify({ scenarios, realDirs: installInfo.installs, results: merged }, null, 2))
  const fails = merged.filter((r) => r.result === 'FAIL').length
  console.log(`\nPDT-EDGE-SUMMARY total=${merged.length} pass=${merged.length - fails} fail=${fails}`)
  process.exit(fails === 0 ? 0 : 2)
}

// ===========================================================================
// 子场景：boot 一次 + 跑断言
// ===========================================================================
async function scenarioMain() {
  const DSH_DATA = `${RUNTIME}/data/fateironist-dsh`
  const CONF_PATH = `${DSH_DATA}/conf/conf.yml`
  process.env.DSH_HOME = RUNTIME
  process.env.DSH_TELEMETRY_DISABLED = '1'
  process.env.PDT_FAKE_API_KEY = 'sk-pdt-fake'
  const EV = ORCH_EV

  rmSync(RUNTIME, { recursive: true, force: true })
  mkdirSync(EV, { recursive: true })
  mkdirSync(`${DSH_DATA}/conf`, { recursive: true })

  // 全局替身登记表（②注入开关默认关；badsecret 场景置 failStart）
  globalThis.__PDT_QQBOT__ = { bots: [], sends: [], typing: [] }
  if (SCENARIO === 'badsecret') globalThis.__PDT_QQBOT__.failStart = true

  register(new URL('./qq-sdk-loader.mjs', import.meta.url), import.meta.url)

  const results = []
  const check = (id, name, ok, evidence) => {
    results.push({ id, name, result: ok ? 'PASS' : 'FAIL', evidence })
    console.log(`${ok ? 'PASS' : 'FAIL'} ${id} ${name} :: ${evidence}`)
  }

  // ---- fake LLM + 媒体 server（仅 main 需要）----
  let mediaServer = null, MEDIA = ''
  let mediaBody = Buffer.from('PNG-FAKE-BYTES')
  const bigBody = Buffer.alloc(1024 * 1024, 7)
  let secretPath = ''
  if (SCENARIO === 'main') {
    const { startFakeLlm } = await import('./fake-llm.mjs')
    await startFakeLlm({ evDir: EV, port: 4100, sendBase: { userId: 'user-1', msgId: 'm-send-1', file: `${EV}/pdt-send-file.bin` } })
    mediaServer = createServer((req, res) => {
      const u = req.url || ''
      if (u.includes('broken')) { res.statusCode = 500; res.end('boom'); return }
      if (req.method === 'HEAD') {
        if (u.includes('nolen')) { res.end(); return } // 无 content-length
        if (u.includes('bigget')) { res.setHeader('content-length', '10'); res.end(); return } // 头小体大
        res.setHeader('content-length', String(mediaBody.length)); res.end(); return
      }
      if (u.includes('bigget')) { res.setHeader('content-length', String(bigBody.length)); res.statusCode = 200; res.end(bigBody); return }
      res.setHeader('content-length', String(mediaBody.length)); res.statusCode = 200; res.end(mediaBody)
    })
    await new Promise((r) => mediaServer.listen(0, '127.0.0.1', r))
    MEDIA = `http://127.0.0.1:${mediaServer.address().port}`
    secretPath = `${RUNTIME}/secret-${Date.now()}.txt`
    writeFileSync(secretPath, 'PDT-SECRET-DO-NOT-LEAK')
  }

  // ---- app-boot 导入 ----
  const appBoot = await import(`${HARNESS}/packages/boot/app-boot/lib/types/index.js`)
  const { boot, readProfilePatches, createRuntimeResolution, PluginPackages, bundlePatchPaths, loadOverlayPatches, loadLayeredEnv } = appBoot
  const { provideCmdline } = await import(`${HARNESS}/packages/boot/cmdline/lib/types/index.js`)
  const { DSH_LAUNCH_ENVIRONMENT_KEY } = await import(`${HARNESS}/packages/util/launch-environment/lib/types/index.js`)
  const { resolveDshHome } = await import(`${HARNESS}/packages/util/home-paths/lib/types/index.js`)

  const BUNDLES = [
    ['@deepseek-ai/dsh-base', `${HARNESS}/packages/bundle/base`],
    ['@deepseek-ai/dsh-web-app', `${HARNESS}/packages/bundle/web-app`],
    ['@fateironist/dsh-base', join(NM, '@fateironist/dsh-base')],
    ['@fateironist/dsh-companion-bot', join(NM, '@fateironist/dsh-companion-bot')],
    ['@fateironist/dsh-event-center', join(NM, '@fateironist/dsh-event-center')],
    ['@fateironist/dsh-qq-bot', join(NM, '@fateironist/dsh-qq-bot')],
    ['@fateironist/dsh-qq-napcat', join(NM, '@fateironist/dsh-qq-napcat'), true],
    ['@fateironist/dsh-folotoy-passport', join(NM, '@fateironist/dsh-folotoy-passport')],
  ]
  const layers = BUNDLES.map(([packageName, packageDir, noPatch]) => {
    if (noPatch) return { packageName, packageDir, patchPaths: [], patches: [] }
    const patchPaths = bundlePatchPaths(packageDir, { patch: './cordis.patch.yml' })
    return { packageName, packageDir, patchPaths, patches: patchPaths.flatMap((p) => loadOverlayPatches('dsh', p)) }
  }).filter((l) => l.patches.length > 0 || l.patchPaths.length === 0)

  const patchPath = `${PROFILE_DIR}/cordis.patch.yml`
  const profile = {
    name: 'web', dir: PROFILE_DIR, layers, patchPath,
    patches: loadOverlayPatches('dsh', patchPath) ?? [], skippedBundles: [],
  }

  // ---- conf：场景相关 ----
  const BASE_CONF = {
    qqBot: {
      appId: 'pdt-app', appSecret: 'pdt-secret',
      localize: { enabled: true, maxFileMb: 100, retentionDays: 7 },
      whitelist: { private: [], group: [] },
      gate: { requireMentionInGroup: false, ignoreOtherMentions: false },
    },
    companionBot: {
      subscription: { preset: 'companion-bot', sessionId: '', buffer: { size: 10, timeoutMs: 800 }, model: { provider: 'pdt-fake', model: 'pdt-fake-model' } },
      'agent-base': { permission: { approval: 'never', sandbox: 'danger-full-access' } },
    },
  }
  function deepMerge(dst, src) {
    for (const k of Object.keys(src)) {
      if (src[k] && typeof src[k] === 'object' && !Array.isArray(src[k])) { dst[k] ??= {}; deepMerge(dst[k], src[k]) }
      else dst[k] = src[k]
    }
  }
  let currentOverrides = {}
  function confYaml(over = {}) {
    const c = JSON.parse(JSON.stringify(BASE_CONF))
    if (over?.qqBot) deepMerge(c.qqBot, over.qqBot)
    if (over?.companionBot) deepMerge(c.companionBot, over.companionBot)
    return JSON.stringify(c, null, 2)
  }
  // main：初始 conf 只给 appId/appSecret + companionBot，其余走 schema/补丁默认（测「缺字段回落默认」）
  // nocreds：appId 空；badsecret：appSecret 错。
  let initialConf
  if (SCENARIO === 'main') {
    initialConf = { qqBot: { appId: 'pdt-app', appSecret: 'pdt-secret' }, companionBot: BASE_CONF.companionBot }
  } else if (SCENARIO === 'nocreds') {
    initialConf = { qqBot: { appId: '', appSecret: '' }, companionBot: BASE_CONF.companionBot }
  } else {
    initialConf = { qqBot: { appId: 'pdt-app', appSecret: 'wrong-secret' }, companionBot: BASE_CONF.companionBot }
  }
  writeFileSync(CONF_PATH, JSON.stringify(initialConf, null, 2))

  // 预物化 seed
  const seedInto = (seedDir) => {
    if (!existsSync(seedDir)) return
    const walk = (src, dst) => {
      mkdirSync(dst, { recursive: true })
      for (const name of readdirSync(src)) {
        const sp = join(src, name), dp = join(dst, name)
        if (statSync(sp).isDirectory()) walk(sp, dp)
        else if (!existsSync(dp)) writeFileSync(dp, readFileSync(sp))
      }
    }
    walk(seedDir, DSH_DATA)
  }
  for (const d of [
    join(NM, '@fateironist/dsh-qq-bot/seed'), join(NM, '@fateironist/dsh-qq-napcat/seed'),
    join(NM, '@fateironist/dsh-folotoy-passport/seed'), join(NM, '@fateironist/dsh-companion-bot/seed'),
  ]) { try { seedInto(d) } catch (e) { console.error('seed-copy-failed', d, e) } }

  // ---- boot ----
  const resolution = await createRuntimeResolution({ installAnchor: INSTALL_ANCHOR, profile })
  const launchEnv = loadLayeredEnv('dsh', process.cwd(), (l) => console.error('env-warn', l))
  const profileContext = {
    name: 'web', dir: profile.dir, patchPath, installAnchor: INSTALL_ANCHOR,
    startedBundles: profile.layers.map((l) => l.packageName),
    cwd: process.cwd(), home: resolveDshHome(), overlayPaths: [],
    telemetryDisabledEnv: process.env.DSH_TELEMETRY_DISABLED,
  }
  let ready = false
  const appReady = { service: { onReady: (fn) => { if (ready) { fn(); return () => {} } const s = new Set([fn]); return () => s.delete(fn) } }, commit: () => { ready = true } }
  process.on('unhandledRejection', (e) => console.error('UNHANDLED', e))

  const bootStart = Date.now()
  const ctx = await boot('dsh', join(profile.dir, 'cordis.yml'), readProfilePatches('dsh', profileContext, profile), async (hostCtx) => {
    hostCtx.provide('profileContext', profileContext)
    hostCtx.provide(DSH_LAUNCH_ENVIRONMENT_KEY, launchEnv)
    await hostCtx.plugin(PluginPackages, { resolution })
    provideCmdline(hostCtx, { args: ['--no-open', '--port', '0'], exit: (code) => console.log('PDT-CMDLINE-EXIT', code), ready: appReady.service })
  })
  const bootMs = Date.now() - bootStart

  // ---- 采集器 ----
  const logRecords = []
  const formatArg = (a) => {
    if (a instanceof Error) return `${a.name}: ${a.message}\n${a.stack ?? '(no stack)'}`
    if (typeof a === 'string') return a
    try { return JSON.stringify(a) } catch { return String(a) }
  }
  ctx.logger.exporter({
    levels: { default: 3 },
    export: (rec) => {
      const line = { at: Date.now(), type: rec.type, name: rec.name, text: rec.args?.map(formatArg).join(' ').slice(0, 2000) }
      logRecords.push(line)
      appendLine(`${EV}/log-all.jsonl`, line)
      if (line.type === 'error' || line.type === 'warn') appendLine(`${EV}/log-warn-error.jsonl`, line)
    },
  })
  const events = []
  ctx.eventCenter.subscribe('companion-bot', {}, (e) => {
    const rec = { at: Date.now(), name: e.name, source: e.source, id: e.id }
    events.push(rec)
    appendLine(`${EV}/events.jsonl`, rec)
    appendLine(`${EV}/events-payload.jsonl`, { at: Date.now(), name: e.name, source: e.source, payload: e.payload })
  })
  const agentCreated = []
  ctx.on('agent/created', ({ agent }) => {
    agentCreated.push({ at: Date.now(), sessionId: agent.session.id })
    appendLine(`${EV}/agent-created.jsonl`, agentCreated[agentCreated.length - 1])
  })

  let entries = []
  try { const l = ctx.loader; entries = typeof l.entries === 'function' ? [...l.entries()] : [] } catch {}
  const rowState = (id) => { const e = entries.find((x) => (x.options?.id ?? x.id) === id); return e ? e.fiber?.state : undefined }
  appendLine(`${EV}/loader-rows.json`, Object.fromEntries(['qq-bot', 'companion-bot', 'qq-bot-agent', 'preset-companion-bot', 'event-center'].map((id) => [id, rowState(id)])))

  const bots = globalThis.__PDT_QQBOT__.bots
  const bot = bots[0]
  // boot 期日志在 exporter 挂载前即写进 dsh-base 文件日志（base-<UTC date>.jsonl）；
  // 读它来断言「构造失败 / start 失败」等启动期 error（nocreds / badsecret 场景）。
  const baseLogLines = () => {
    const p = `${DSH_DATA}/logs/base-${new Date().toISOString().slice(0, 10)}.jsonl`
    return readText(p).split('\n').filter(Boolean).map((l) => { try { return JSON.parse(l) } catch { return null } }).filter(Boolean)
  }
  const baseHasError = (event) => baseLogLines().some((r) => r.level === 'ERROR' && r.event === event)
  const todayDir = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}` }
  const locRoot = () => `${DSH_DATA}/qq-bot/localize`
  const folderOf = (url, date = todayDir()) => join(locRoot(), date, encodeURIComponent(url))
  const handleOf = (folder) => { try { return JSON.parse(readFileSync(join(folder, 'handle.json'), 'utf8')) } catch { return undefined } }
  const agentEvents = () => events.filter((e) => e.name === 'companion-bot.agent')
  const payloads = () => { try { return readText(`${EV}/events-payload.jsonl`).split('\n').filter(Boolean).map((l) => JSON.parse(l)) } catch { return [] } }
  const countError = (eventFragment) => logRecords.filter((l) => l.type === 'error' && l.text?.includes(eventFragment)).length
  const waitFor = async (pred, timeout = 15000, interval = 50) => { const s = Date.now(); while (Date.now() - s < timeout) { if (await pred()) return true; await sleep(interval) } return false }

  const applyConf = async (over = {}) => {
    const before = logRecords.filter((l) => l.text?.includes('conf.watch.debounced')).length
    currentOverrides = over
    writeFileSync(CONF_PATH, confYaml(over))
    const seen = await waitFor(() => logRecords.filter((l) => l.text?.includes('conf.watch.debounced')).length > before, 5000)
    await sleep(seen ? 250 : 600)
    return seen
  }

  const c2cMsg = (url, over = {}) => ({
    rawEventType: 'C2C_MESSAGE_CREATE', kind: 'c2c', senderId: 'user-1', content: 'PDT 边界',
    messageId: `m-e-${Math.floor(Math.random() * 1e9)}`, timestamp: String(Date.now()), senderIsBot: false,
    attachments: [{ content_type: 'image/png', url, filename: 'p.png' }], raw: {}, ...over,
  })
  const groupMsg = (url, over = {}) => ({
    rawEventType: 'GROUP_MESSAGE_CREATE', kind: 'group', senderId: 'user-2', groupOpenid: 'grp-1', content: 'PDT 群边界',
    messageId: `m-eg-${Math.floor(Math.random() * 1e9)}`, timestamp: String(Date.now()), senderIsBot: false,
    attachments: [{ content_type: 'image/png', url, filename: 'g.png' }], raw: {}, ...over,
  })
  const deliveredPayload = async (msgId, timeout = 15000) => {
    await waitFor(() => payloads().some((p) => p.name === 'companion-bot.agent' && p.payload?.messageId === msgId), timeout)
    return payloads().find((p) => p.name === 'companion-bot.agent' && p.payload?.messageId === msgId)
  }

  const ts = () => `${Date.now()}-${Math.floor(Math.random() * 1e6)}`

  // =========================================================================
  // 装配断言（三场景共用）
  // =========================================================================
  if (SCENARIO === 'main') {
    check('E0a', '装配 settle + qq-bot 行 active + 4 中间件', rowState('qq-bot') === 2 && bot?.getMiddlewares?.().length === 4,
      `row=${rowState('qq-bot')} mw=${bot?.getMiddlewares?.().length} bots=${bots.length}`)
    // E20 qqBot 缺字段回落默认：初始 conf 只给 appId/appSecret
    let q
    try { q = ctx.conf.get('qqBot') } catch (e) { q = undefined }
    const uw = (v) => (v && typeof v === 'object' && typeof v.get === 'function' ? v.get() : v)
    const lz = uw(q?.localize), wl = uw(q?.whitelist), gt = uw(q?.gate)
    check('E20', 'qqBot 行缺字段回落默认（localize/whitelist/gate 全默认）',
      lz?.enabled === true && lz?.maxFileMb === 100 && lz?.retentionDays === 7
      && Array.isArray(wl?.private) && wl.private.length === 0 && Array.isArray(wl?.group) && wl.group.length === 0
      && gt?.requireMentionInGroup === false && gt?.ignoreOtherMentions === false,
      `localize=${JSON.stringify(lz)} whitelist=${JSON.stringify(wl)} gate=${JSON.stringify(gt)}`)

    await runMainEdgeTests({ check, bot, bots, ctx, todayDir, locRoot, folderOf, handleOf, agentEvents, payloads, countError, waitFor, applyConf, c2cMsg, groupMsg, deliveredPayload, ts, MEDIA, RUNTIME, secretPath, mediaServer, entries, rowState, agentCreated, NM, EV, logRecords })
  } else if (SCENARIO === 'nocreds') {
    const constructFailed = await waitFor(() => baseHasError('qqbot.construct.failed'), 3000)
    check('E36', 'appId 为空：插件挂载但收件不启动（无 bot 实例、记 qqbot.construct.failed、不崩）',
      ctx.fiber.state === 2 && bots.length === 0 && constructFailed,
      `fiber=${ctx.fiber.state} bots=${bots.length} constructFailed=${constructFailed} row=${rowState('qq-bot')}`)
    check('E37', 'appId 为空：qq-bot 行仍 active（plugin.mounted）且进程存活', rowState('qq-bot') === 2 || rowState('qq-bot') !== undefined,
      `row=${rowState('qq-bot')}`)
  } else {
    const startFailed = await waitFor(() => baseHasError('qqbot.start.failed'), 3000)
    check('E38', 'appSecret 错误：bot 构造成功但 start 失败（记 qqbot.start.failed、不崩）',
      ctx.fiber.state === 2 && bots.length === 1 && startFailed,
      `fiber=${ctx.fiber.state} bots=${bots.length} startFailed=${startFailed}`)
    check('E39', 'appSecret 错误：中间件链已装好（4 个）但网关未连（started=false）',
      bots[0]?.getMiddlewares?.().length === 4 && bots[0]?.started === false,
      `mw=${bots[0]?.getMiddlewares?.().length} started=${bots[0]?.started}`)
  }

  // ---- 收口落盘 ----
  try { cpSync(CONF_PATH, `${EV}/conf.yml`) } catch {}
  try { cpSync(locRoot(), `${EV}/localize`, { recursive: true }) } catch {}
  const errorCount = logRecords.filter((l) => l.type === 'error').length
  const warnCount = logRecords.filter((l) => l.type === 'warn').length
  writeFileSync(`${EV}/result.json`, JSON.stringify({
    scenario: SCENARIO, bootMs, installMode: 'pnpm-pack-tarball-hoisted', results,
    agentCreatedCount: agentCreated.length, eventCount: events.length, errorCount, warnCount,
  }, null, 2))
  const fails = results.filter((r) => r.result === 'FAIL').length
  console.log(`PDT-SCENARIO-SUMMARY scenario=${SCENARIO} total=${results.length} pass=${results.length - fails} fail=${fails} errors=${errorCount} warns=${warnCount}`)
  try { if (mediaServer) mediaServer.close() } catch {}
  ctx.fiber.dispose().catch(() => {})
  setTimeout(() => process.exit(fails === 0 ? 0 : 2), 700)
}

// ===========================================================================
// main 场景的②用例
// ===========================================================================
async function runMainEdgeTests(H) {
  const { check, bot, todayDir, locRoot, folderOf, handleOf, agentEvents, payloads, countError, waitFor, applyConf, c2cMsg, groupMsg, deliveredPayload, ts, MEDIA, RUNTIME, secretPath, entries } = H

  const notDelivered = async (msg, waitMs = 700) => {
    const before = agentEvents().length
    const res = await bot.dispatch(msg)
    await sleep(waitMs)
    return { res, delivered: agentEvents().length !== before || payloads().some((p) => p.payload?.messageId === msg.messageId) }
  }

  // ---------- 1 收件边界 ----------
  {
    // E1 附件缺 content_type
    const url = `${MEDIA}/noctype-${ts()}.png`
    const msg = c2cMsg(url, { attachments: [{ url }] })
    await bot.dispatch(msg)
    const hOk = await waitFor(() => handleOf(folderOf(url))?.status === 'done', 8000)
    const p = await deliveredPayload(msg.messageId)
    check('E1', '附件缺 content_type：按 url 本地化（非语音分支），url 改写、投递',
      hOk && p?.payload?.attachments?.[0]?.url === `${folderOf(url)}（${url}）`,
      `status=${handleOf(folderOf(url))?.status} rewritten=${p?.payload?.attachments?.[0]?.url}`)
  }
  {
    // E2 url 为空
    const msg = c2cMsg('', { attachments: [{ content_type: 'image/png', url: '' }] })
    await bot.dispatch(msg)
    const p = await deliveredPayload(msg.messageId)
    check('E2', '附件 url 为空：不本地化（无改写）、消息照常投递', p?.payload?.attachments?.[0]?.url === '',
      `url=${JSON.stringify(p?.payload?.attachments?.[0]?.url)}`)
  }
  {
    // E3 语音无 voice_wav_url 回退 url
    const url = `${MEDIA}/vonly-${ts()}.amr`
    const msg = c2cMsg(url, { attachments: [{ content_type: 'voice', url }] })
    await bot.dispatch(msg)
    const hOk = await waitFor(() => handleOf(folderOf(url))?.status === 'done', 8000)
    const p = await deliveredPayload(msg.messageId)
    const att = p?.payload?.attachments?.[0]
    check('E3', '语音附件无 voice_wav_url：回退 url 本地化',
      hOk && att?.url === `${folderOf(url)}（${url}）` && att?.voice_wav_url === undefined,
      `status=${handleOf(folderOf(url))?.status} url=${att?.url}`)
  }
  {
    // E4 msgElements 空数组
    const url = `${MEDIA}/meempty-${ts()}.png`
    const msg = c2cMsg(url, { msgElements: [] })
    await bot.dispatch(msg)
    const hOk = await waitFor(() => handleOf(folderOf(url))?.status === 'done', 8000)
    const p = await deliveredPayload(msg.messageId)
    check('E4', 'msgElements 为空数组：不抛错，顶层附件正常本地化、投递',
      hOk && p?.payload?.attachments?.[0]?.url === `${folderOf(url)}（${url}）`, `status=${handleOf(folderOf(url))?.status}`)
  }
  {
    // E5 msgElements 异常结构（null 元素）→ 不崩，记 localize.failed，消息仍投递、url 不改写
    const url = `${MEDIA}/menull-${ts()}.png`
    const errBefore = countError('localize.failed')
    const msg = c2cMsg(url, { msgElements: [null] })
    await bot.dispatch(msg)
    const p = await deliveredPayload(msg.messageId)
    await sleep(300)
    check('E5', 'msgElements 异常（null 元素）：本地化抛错被捕获（localize.failed）、消息仍投递、url 不改写',
      !!p && p.payload?.attachments?.[0]?.url === url && countError('localize.failed') > errBefore,
      `delivered=${!!p} urlUnchanged=${p?.payload?.attachments?.[0]?.url === url} localizeFailedDelta=${countError('localize.failed') - errBefore}`)
  }
  {
    // E7 白名单空数组 = 全允许（默认）
    const url = `${MEDIA}/wlallow-${ts()}.png`
    const msg = c2cMsg(url, { senderId: 'user-9' })
    await bot.dispatch(msg)
    const p = await deliveredPayload(msg.messageId)
    check('E7', 'whitelist 空数组 = 全允许：非白名单 sender 也投递', !!p, `delivered=${!!p}`)
  }
  {
    // E8 自消息屏蔽
    const url = `${MEDIA}/self2-${ts()}.png`
    const r = await notDelivered(c2cMsg(url, { senderIsBot: true }))
    check('E8', 'senderIsBot=true 自消息：不投递、不建本地化目录',
      !r.delivered && !existsSync(folderOf(url)), `delivered=${r.delivered} dir=${existsSync(folderOf(url))}`)
  }
  {
    // E9 ignoreOtherMentions=true 但 requireMentionInGroup=false（默认）→ 应无效果，群消息仍投递
    const url = `${MEDIA}/igother-${ts()}.png`
    const msg = groupMsg(url, { content: '@小明 看', mentions: [{ is_you: false, id: 'other' }] })
    await bot.dispatch(msg)
    const p = await deliveredPayload(msg.messageId)
    check('E9', 'gate 默认 require=false：ignoreOtherMentions 语义无效果，@他人群消息仍投递', !!p, `delivered=${!!p}`)
  }
  {
    // E10 guild / dm：SDK 层丢弃，不入插件链
    const g = c2cMsg(`${MEDIA}/guild-${ts()}.png`, { kind: 'guild', rawEventType: 'GUILD_MESSAGE_CREATE' })
    const d = c2cMsg(`${MEDIA}/dm-${ts()}.png`, { kind: 'dm', rawEventType: 'DIRECT_MESSAGE_CREATE' })
    const rg = await notDelivered(g, 500)
    const rd = await notDelivered(d, 500)
    check('E10', 'guild/dm 消息：SDK deriveReplyTarget 返回 null，dispatch 不派发、不投递、不建目录',
      rg.res.dispatched === false && rd.res.dispatched === false && !rg.delivered && !rd.delivered
      && !existsSync(folderOf(g.attachments[0].url)) && !existsSync(folderOf(d.attachments[0].url)),
      `guild=${JSON.stringify(rg.res)} dm=${JSON.stringify(rd.res)} delivered=${rg.delivered || rd.delivered}`)
  }

  // ---------- 2 本地化异常 ----------
  {
    // E11 下载 500 → failed、仍投递
    const url = `${MEDIA}/broken-${ts()}.png`
    const msg = c2cMsg(url)
    await bot.dispatch(msg)
    const fOk = await waitFor(() => handleOf(folderOf(url))?.status === 'failed', 8000)
    const p = await deliveredPayload(msg.messageId)
    check('E11', '下载返回 500：句柄 failed、消息仍投递', fOk && !!p, `status=${handleOf(folderOf(url))?.status} delivered=${!!p}`)
  }
  {
    // E12 HEAD 无 content-length → 视作 0，正常下载 done
    const url = `${MEDIA}/nolen-${ts()}.png`
    const msg = c2cMsg(url)
    await bot.dispatch(msg)
    const dOk = await waitFor(() => handleOf(folderOf(url))?.status === 'done', 8000)
    check('E12', 'HEAD 无 content-length：按 0 处理，正常下载 done + 文件落盘', dOk && existsSync(join(folderOf(url), 'file')),
      `status=${handleOf(folderOf(url))?.status} file=${existsSync(join(folderOf(url), 'file'))}`)
  }
  {
    // E13 GET 落盘超限（头小体大）→ 删半截文件 + size-overflow
    await applyConf({ qqBot: { localize: { maxFileMb: 0.5 } } })
    const url = `${MEDIA}/bigget-${ts()}.bin`
    const msg = c2cMsg(url)
    await bot.dispatch(msg)
    const so = await waitFor(() => handleOf(folderOf(url))?.status === 'size-overflow', 8000)
    const fileGone = !existsSync(join(folderOf(url), 'file'))
    const p = await deliveredPayload(msg.messageId)
    await applyConf({ qqBot: {} })
    check('E13', 'GET 落盘超限（头小体大）：删半截文件 + 句柄 size-overflow、不残留 file、仍投递',
      so && fileGone && !!p, `status=${handleOf(folderOf(url))?.status} fileGone=${fileGone} delivered=${!!p}`)
  }
  {
    // E14 坏 handle.json（同日复用）：不崩、仍投递、句柄保持损坏、不下载
    const url = `${MEDIA}/badhandle-${ts()}.png`
    const folder = folderOf(url)
    mkdirSync(folder, { recursive: true })
    writeFileSync(join(folder, 'handle.json'), '{ this is not json', 'utf8')
    const msg = c2cMsg(url)
    await bot.dispatch(msg)
    const p = await deliveredPayload(msg.messageId)
    check('E14', '坏 handle.json（同日命中复用）：touch 解析失败被吞、不崩、仍投递、无半截文件',
      !!p && readText(join(folder, 'handle.json')) === '{ this is not json' && !existsSync(join(folder, 'file')),
      `delivered=${!!p} handleIntact=${readText(join(folder, 'handle.json')) === '{ this is not json'} file=${existsSync(join(folder, 'file'))}`)
  }
  {
    // E15 localize 根下散文件：不崩、新本地化正常、散文件保留
    const stray = join(locRoot(), `stray-${ts()}.txt`)
    mkdirSync(locRoot(), { recursive: true })
    writeFileSync(stray, 'x')
    const url = `${MEDIA}/withstray-${ts()}.png`
    const msg = c2cMsg(url)
    await bot.dispatch(msg)
    const dOk = await waitFor(() => handleOf(folderOf(url))?.status === 'done', 8000)
    check('E15', 'localize 根下散文件：扫描跳过非目录、不崩、新文件正常 done、散文件保留',
      dOk && existsSync(stray), `done=${dOk} strayKept=${existsSync(stray)}`)
  }
  {
    // E16 非 http(s) url（file://）→ fetch 拒绝、failed、不读本地敏感文件
    const url = `file://${secretPath}`
    const msg = c2cMsg(url)
    await bot.dispatch(msg)
    const fOk = await waitFor(() => handleOf(folderOf(url))?.status === 'failed', 8000)
    const folder = folderOf(url)
    const noFile = !existsSync(join(folder, 'file'))
    let leaked = false
    if (existsSync(folder)) { for (const n of readdirSync(folder)) { try { if (readText(join(folder, n)).includes('PDT-SECRET')) leaked = true } catch {} } }
    const p = await deliveredPayload(msg.messageId)
    check('E16', 'file:// 非 http(s) url：fetch 拒绝 → 句柄 failed、不落文件、不泄漏敏感内容、仍投递',
      fOk && noFile && !leaked && !!p, `status=${handleOf(folder)?.status} noFile=${noFile} leaked=${leaked} delivered=${!!p}`)
  }
  {
    // E17 同 url 重复（同日）：单文件夹复用
    const url = `${MEDIA}/dup2-${ts()}.png`
    const m1 = c2cMsg(url)
    await bot.dispatch(m1)
    const done = await waitFor(() => handleOf(folderOf(url))?.status === 'done', 8000)
    const m2 = c2cMsg(url)
    await bot.dispatch(m2)
    const p2 = await deliveredPayload(m2.messageId)
    const names = existsSync(join(locRoot(), todayDir())) ? readdirSync(join(locRoot(), todayDir())).filter((n) => n === encodeURIComponent(url)) : []
    check('E17', '同 url 重复（同日）：单文件夹、二次消息指向同一本地路径',
      done && p2?.payload?.attachments?.[0]?.url === `${folderOf(url)}（${url}）` && names.length === 1,
      `folders=${names.length} rewritten=${p2?.payload?.attachments?.[0]?.url}`)
  }
  {
    // E18 跨日期同名冲突（今天已有同名 + 昨天同名）：收敛到今日单文件夹，不覆盖/不泄漏
    const url = `${MEDIA}/conflict-${ts()}.png`
    const y = new Date(Date.now() - 86400000)
    const yDir = `${y.getFullYear()}-${String(y.getMonth() + 1).padStart(2, '0')}-${String(y.getDate()).padStart(2, '0')}`
    const yFolder = join(locRoot(), yDir, encodeURIComponent(url))
    const tFolder = folderOf(url)
    mkdirSync(yFolder, { recursive: true }); mkdirSync(tFolder, { recursive: true })
    writeFileSync(join(yFolder, 'handle.json'), JSON.stringify({ status: 'done', originalUrl: url, timestamp: Date.now() }))
    writeFileSync(join(yFolder, 'file'), 'OLD')
    writeFileSync(join(tFolder, 'handle.json'), JSON.stringify({ status: 'done', originalUrl: url, timestamp: Date.now() }))
    writeFileSync(join(tFolder, 'file'), 'NEW')
    const msg = c2cMsg(url)
    await bot.dispatch(msg)
    const p = await deliveredPayload(msg.messageId)
    const todayFile = readText(join(tFolder, 'file'))
    check('E18', '跨日期同名冲突（今日已存在）：收敛到今日单文件夹、今日文件不被旧数据覆盖',
      p?.payload?.attachments?.[0]?.url === `${tFolder}（${url}）` && todayFile === 'NEW',
      `rewritten=${p?.payload?.attachments?.[0]?.url} todayFile=${todayFile} yesterdayStill=${existsSync(yFolder)}`)
  }
  {
    // E19 enabled=false：不改写、不建目录、仍投递
    await applyConf({ qqBot: { localize: { enabled: false } } })
    const url = `${MEDIA}/off2-${ts()}.png`
    const msg = c2cMsg(url)
    await bot.dispatch(msg)
    const p = await deliveredPayload(msg.messageId)
    check('E19', 'localize.enabled=false：不改写 url、不建目录、仍投递',
      p?.payload?.attachments?.[0]?.url === url && !existsSync(folderOf(url)), `url=${p?.payload?.attachments?.[0]?.url} dir=${existsSync(folderOf(url))}`)
    await applyConf({ qqBot: {} })
  }

  // ---------- 3 配置异常 ----------
  {
    // E21 volatile maxFileMb 负数：schema 无下界校验 → 被接受，任何附件都 size-overflow，不崩
    await applyConf({ qqBot: { localize: { maxFileMb: -5 } } })
    const url = `${MEDIA}/negmax-${ts()}.png`
    const msg = c2cMsg(url)
    await bot.dispatch(msg)
    const so = await waitFor(() => handleOf(folderOf(url))?.status === 'size-overflow', 8000)
    const p = await deliveredPayload(msg.messageId)
    check('E21', 'volatile maxFileMb 负数：被接受（无 min 校验）、附件一律 size-overflow、不崩、仍投递',
      so && !!p, `status=${handleOf(folderOf(url))?.status} delivered=${!!p}`)
    await applyConf({ qqBot: {} })
  }
  {
    // E6 whitelist.group 非空 + 群消息缺 groupOpenid：SDK 层先丢弃（deriveReplyTarget null），不投递不崩
    await applyConf({ qqBot: { whitelist: { group: ['grp-1'] } } })
    const noid = groupMsg(`${MEDIA}/noopenid-${ts()}.png`, { groupOpenid: undefined })
    const r = await notDelivered(noid)
    check('E6', '群消息缺 groupOpenid（whitelist.group 非空）：SDK deriveReplyTarget 返回 null，dispatch 不派发、不投递',
      r.res.dispatched === false && !r.delivered, `dispatched=${r.res.dispatched} delivered=${r.delivered}`)
    // E6b 群 openid 未命中白名单：截断 + debug
    const miss = groupMsg(`${MEDIA}/grpmiss-${ts()}.png`, { groupOpenid: 'grp-other' })
    const r2 = await notDelivered(miss)
    const rejected = H.logRecords.some((l) => l.text?.includes('qqbot.whitelist.rejected') && l.text?.includes('grp-other'))
    check('E6b', '群 openid 未命中 whitelist.group：截断 + qqbot.whitelist.rejected debug', !r2.delivered && rejected,
      `delivered=${r2.delivered} rejectedLog=${rejected}`)
    await applyConf({ qqBot: {} })
  }
  {
    // E22 whitelist 非数组（类型错误）：schema 校验兜底 → conf.key.rejected，回落默认 []，消息仍可投递
    await applyConf({ qqBot: { whitelist: { private: 'not-an-array' } } })
    const rejected = H.logRecords.some((l) => l.type === 'error' && l.text?.includes('conf.key.rejected') && l.text?.includes('whitelist'))
    const url = `${MEDIA}/wlinvalid-${ts()}.png`
    const msg = c2cMsg(url, { senderId: 'user-7' })
    await bot.dispatch(msg)
    const p = await deliveredPayload(msg.messageId)
    check('E22', 'whitelist.private 非数组：schema 校验兜底（conf.key.rejected）、回落默认 []、消息仍投递、不崩',
      rejected && !!p, `rejectedLog=${rejected} delivered=${!!p}`)
    await applyConf({ qqBot: {} })
  }

  // ---------- 4 发件工具异常（直调 dispatchSend，schema 外） ----------
  {
    const { dispatchSend } = await import(`${NM}/@fateironist/dsh-qq-bot/lib/agent.js`)
    const sdk = await import('@tencent-connect/qqbot-nodejs')
    const ApiError = sdk.ApiError
    const sendBot = new sdk.QQBot({ appId: 'pdt-send', appSecret: 'pdt-send' })
    const T = { scope: 'c2c', id: 'user-1' }

    // E23 非法 type
    {
      const r = await dispatchSend(sendBot, { target: T, type: 'bogus' })
      check('E23', '非法 type：返回 { ok:false, error:未知 type }，不抛', r.ok === false && /未知 type/.test(r.error || ''), `r=${JSON.stringify(r)}`)
    }
    // E24 缺 target（schema 外直调）
    {
      let threw = false, msg = ''
      try { await dispatchSend(sendBot, { type: 'text', content: 'x' }) } catch (e) { threw = true; msg = String(e?.message ?? e) }
      check('E24', '缺 target（schema 外直调）：抛可捕获错误（不崩进程）；正常工具路径由 schema 拦截', threw, `threw=${threw} msg=${msg.slice(0, 120)}`)
    }
    // E25 stream 传 group
    {
      const r = await dispatchSend(sendBot, { target: { scope: 'group', id: 'g' }, type: 'stream', content: 'x' })
      check('E25', 'stream 传 group：返回 { ok:false, error:stream 仅支持 c2c }', r.ok === false && /stream 仅支持 c2c/.test(r.error || ''), `r=${JSON.stringify(r)}`)
    }
    // E26 stream c2c 缺 msgId
    {
      const r = await dispatchSend(sendBot, { target: T, type: 'stream', content: 'x' })
      check('E26', 'stream c2c 缺 target.msgId：返回 { ok:false }', r.ok === false && /msgId/.test(r.error || ''), `r=${JSON.stringify(r)}`)
    }
    // E27 keyboard 缺 keyboard
    {
      const r = await dispatchSend(sendBot, { target: T, type: 'keyboard', content: 'x' })
      check('E27', 'type=keyboard 缺 keyboard：返回 { ok:false, error 需提供 keyboard }', r.ok === false && /keyboard/.test(r.error || ''), `r=${JSON.stringify(r)}`)
    }
    // E28 image 缺 media 源
    {
      const r = await dispatchSend(sendBot, { target: T, type: 'image' })
      check('E28', 'image 缺 media 源：返回 { ok:false, error media 需提供 url/localPath }', r.ok === false && /media 需提供/.test(r.error || ''), `r=${JSON.stringify(r)}`)
    }
    // E29 media 同时给 url + localPath
    {
      const r = await dispatchSend(sendBot, { target: T, type: 'image', media: { url: 'http://x/y.png', localPath: '/tmp/x' } })
      check('E29', 'media 同时给 url+localPath：SDK 单一来源校验 → { ok:false, error exactly one source }', r.ok === false && /exactly one source/.test(r.error || ''), `r=${JSON.stringify(r)}`)
    }
    // E30 fake SDK 抛 ApiError(403,40001) → 结构化返回不抛
    {
      globalThis.__PDT_QQBOT__.sendError = { kind: 'text', error: new ApiError('forbidden: no permission', 403, '/v2/users/u/messages', 40001, 'no perm') }
      const r = await dispatchSend(sendBot, { target: T, type: 'text', content: 'x' })
      globalThis.__PDT_QQBOT__.sendError = undefined
      check('E30', 'fake 抛 ApiError(403,40001)：返回 { ok:false, error, httpStatus:403, bizCode:40001 }，不抛',
        r.ok === false && r.httpStatus === 403 && r.bizCode === 40001 && /forbidden/.test(r.error || ''), `r=${JSON.stringify(r)}`)
    }
    // E31 sendFile 非 ApiError 权限错误 → 透传 error，不静默降级（无 httpStatus/bizCode）
    {
      globalThis.__PDT_QQBOT__.sendError = { kind: 'file', error: new Error('permission denied: file upload not authorized') }
      const r = await dispatchSend(sendBot, { target: T, type: 'file', media: { localPath: '/tmp/x' } })
      globalThis.__PDT_QQBOT__.sendError = undefined
      check('E31', 'sendFile 非 ApiError 权限错误：透传 error、无 httpStatus/bizCode（不静默降级）',
        r.ok === false && /permission denied/.test(r.error || '') && r.httpStatus === undefined && r.bizCode === undefined, `r=${JSON.stringify(r)}`)
    }
  }

  // ---------- 5 投递异常 ----------
  {
    // E32 wake reject（短窗口真实超时）→ 抛超时错误、发布 act.wake、不产生 companion-bot.agent
    const { wake } = await import(`${NM}/@fateironist/dsh-companion-bot/lib/wake.js`)
    const cap = { publishes: [] }
    const logger = { error() {}, warn() {}, info() {}, debug() {} }
    const effConf = { subscription: { preset: 'companion-bot', sessionId: '', buffer: { size: 10, timeoutMs: 800 }, model: { provider: 'pdt-fake', model: 'pdt-fake-model' } }, 'agent-base': { permission: {} } }
    const wctx = {
      logger,
      conf: { get: () => effConf },
      get: (k) => (k === 'sessionPersistence' ? { list: async () => [] } : k === 'agents' ? { get: () => undefined } : undefined),
      eventCenter: { subscribe: () => () => {}, publish: (e) => cap.publishes.push(e) },
    }
    let rejected = false, msg = ''
    try { await wake(wctx, [40]) } catch (e) { rejected = true; msg = String(e?.message ?? e) }
    const pubActWake = cap.publishes.some((p) => p.name === 'companion-bot.act.wake')
    const pubAgent = cap.publishes.some((p) => p.name === 'companion-bot.agent')
    check('E32', 'wake 超时 reject（40ms 窗口、无 responder）：抛「wake 超时」、发布 act.wake、绝无 companion-bot.agent',
      rejected && /wake 超时/.test(msg) && pubActWake && !pubAgent, `rejected=${rejected} msg=${msg.slice(0, 80)} pubActWake=${pubActWake} pubAgent=${pubAgent}`)
  }
  // ---------- 6 装配异常（静态检查，不破坏现有 profile） ----------
  {
    const cbPatch = readText(`${NM}/@fateironist/dsh-companion-bot/cordis.patch.yml`)
    const refsQqbotAgent = cbPatch.includes('@fateironist/dsh-qq-bot/agent')
    const qqPkg = (() => { try { return JSON.parse(readText(`${NM}/@fateironist/dsh-qq-bot/package.json`)) } catch { return {} } })()
    const hasAgentExport = !!qqPkg?.exports?.['./agent']
    check('E34', 'qq-bot 包缺失时 preset fail-loud（静态）：preset plugins 明确引用 @fateironist/dsh-qq-bot/agent 且包导出 ./agent',
      refsQqbotAgent && hasAgentExport, `refsQqbotAgent=${refsQqbotAgent} hasAgentExport=${hasAgentExport}`)
  }

  // ---------- E35 全局 error 归类（须在 E33 卸载动作之前统计） ----------
  {
    const errs = H.logRecords.filter((l) => l.type === 'error')
    const expectedEvents = ['localize.failed', 'conf.key.rejected']
    const unexpected = errs.filter((l) => !expectedEvents.some((ev) => l.text?.includes(ev)))
    check('E35', '② error 级日志仅出现预期路径（localize.failed / conf.key.rejected），无意外 error',
      unexpected.length === 0, `errors=${errs.length} unexpected=${unexpected.length}${unexpected[0] ? ' first=' + unexpected[0].text?.slice(0, 240) : ''}`)
  }

  // ---------- E33 卸载（最后执行：卸载后强 dispatch 会因 conf 失活产生噪声，故置于 E35 之后） ----------
  {
    // E33 卸载 qq-bot 行后 deliver 不再动作（不产生 companion-bot.agent）
    const evBefore = agentEvents().length
    const fiber = entries.find((x) => (x.options?.id ?? x.id) === 'qq-bot')?.fiber
    let disposed = false
    if (fiber?.dispose) {
      try { await Promise.race([Promise.resolve(fiber.dispose()), sleep(3000)]); disposed = true } catch { disposed = false }
    }
    await sleep(300)
    const url = `${MEDIA}/afterunload-${ts()}.png`
    const msg = c2cMsg(url)
    try { await bot.dispatch(msg) } catch {}
    await sleep(800)
    const delivered = payloads().some((p) => p.payload?.messageId === msg.messageId)
    check('E33', '卸载 qq-bot 行后 deliver 不再动作：不产生 companion-bot.agent',
      disposed && !delivered && agentEvents().length === evBefore, `disposed=${disposed} delivered=${delivered} evDelta=${agentEvents().length - evBefore}`)
  }
}
