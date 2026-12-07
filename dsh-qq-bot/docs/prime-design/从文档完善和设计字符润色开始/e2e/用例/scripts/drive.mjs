// PDT e2e 阶段①合法全链路 driver。
// 装配路径 = 真实 profile 组合经 @deepseek-ai/dsh-app-boot 的 boot()（与 `dsh --profile` 同一路）。
// 装配形态 = pnpm pack 出六个 @fateironist 包 tarball，再在临时 profile 里 pnpm install（node-linker=hoisted），
//   profile/node_modules 下是真实目录，不是 file:/link: 直链源码，也不是符号链接。
// 外部系统替身边界：
//   - QQ 开放平台 → SDK 门面 qq-sdk-loader.mjs 重定向 QQBot（保留真实 SDK 中间件 + 本插件真实代码）
//   - LLM → 本地 fake OpenAI（llm-pi-ai provider 路由 pdt-fake）
// 真实代码：dsh-qq-bot 根侧收件行 + companion-bot preset 的 qq-bot-agent 行、eventCenter、conf、datahome、
//   companion-bot 的 wake/subscription。
import { register } from 'node:module'
import {
  mkdirSync, writeFileSync, existsSync, rmSync, readFileSync, readdirSync, statSync, lstatSync, cpSync, realpathSync,
} from 'node:fs'
import { join, dirname, resolve } from 'node:path'
import { createServer } from 'node:http'
import { fileURLToPath } from 'node:url'
import { execFileSync } from 'node:child_process'

const RUNTIME = process.env.PDT_HOME || '/tmp/pdt-qq-e2e'
const EV = process.env.PDT_EV || `${RUNTIME}/evidence`
const DSH_DATA = `${RUNTIME}/data/fateironist-dsh`
const CONF_PATH = `${DSH_DATA}/conf/conf.yml`
process.env.DSH_HOME = RUNTIME
process.env.DSH_TELEMETRY_DISABLED = '1'
process.env.PDT_FAKE_API_KEY = 'sk-pdt-fake'

// 干净起点：清整个 DSH_HOME（含 sessions），避免上一轮持久化会话把 list() 拖进坏路径。
rmSync(RUNTIME, { recursive: true, force: true })
rmSync(EV, { recursive: true, force: true })
mkdirSync(EV, { recursive: true })
mkdirSync(`${DSH_DATA}/conf`, { recursive: true })

globalThis.__PDT_QQBOT__ = { bots: [], sends: [], typing: [] }

const { startFakeLlm } = await import('./fake-llm.mjs')
await startFakeLlm({ evDir: EV, port: 4100, sendBase: { userId: 'user-1', msgId: 'm-send-1', file: `${EV}/pdt-send-file.bin` } })

// ---- 本地媒体 http server（真实 fetch + 真实落盘） ----
let mediaBody = Buffer.from('PNG-FAKE-BYTES')
let failDownloads = false
let headLengthOverride = null
const mediaServer = createServer((req, res) => {
  if (failDownloads) { res.statusCode = 500; res.end('boom'); return }
  if (req.method === 'HEAD') { res.setHeader('content-length', String(headLengthOverride ?? mediaBody.length)); res.end(); return }
  res.setHeader('content-length', String(mediaBody.length)); res.statusCode = 200; res.end(mediaBody)
})
await new Promise((r) => mediaServer.listen(0, '127.0.0.1', r))
const MEDIA = `http://127.0.0.1:${mediaServer.address().port}`

// 供 send 工具用的真实本地文件
const SEND_FILE = `${EV}/pdt-send-file.bin`
writeFileSync(SEND_FILE, Buffer.from('PDT-SEND-FILE-BYTES'))

// ---- 注册 SDK 门面 loader，再动态 import app-boot / 引导 ----
register(new URL('./qq-sdk-loader.mjs', import.meta.url), import.meta.url)

const HERE = dirname(fileURLToPath(import.meta.url))
const HARNESS = process.env.DSH_HARNESS ?? resolve(HERE, '../../../../../../../../deepseek-harness')
const PLUGINS = process.env.DSH_PLUGINS ?? resolve(HERE, '../../../../../../../')
const QQBOT = process.env.DSH_QQBOT ?? resolve(HERE, '../../../../../../')
const appBoot = await import(`${HARNESS}/packages/boot/app-boot/lib/types/index.js`)
const { boot, readProfilePatches, createRuntimeResolution, PluginPackages, bundlePatchPaths, loadOverlayPatches, loadLayeredEnv } = appBoot
const { provideCmdline } = await import(`${HARNESS}/packages/boot/cmdline/lib/types/index.js`)
const { DSH_LAUNCH_ENVIRONMENT_KEY } = await import(`${HARNESS}/packages/util/launch-environment/lib/types/index.js`)
const { resolveDshHome } = await import(`${HARNESS}/packages/util/home-paths/lib/types/index.js`)
const INSTALL_ANCHOR = `${HARNESS}/apps/cli/package.json`

// ---- 结果收集 ----
const results = []
const check = (id, name, ok, evidence) => {
  results.push({ id, name, result: ok ? 'PASS' : 'FAIL', evidence })
  console.log(`${ok ? 'PASS' : 'FAIL'} ${id} ${name} :: ${evidence}`)
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
function appendLine(file, obj) { try { writeFileSync(file, readText(file) + JSON.stringify(obj) + '\n') } catch { writeFileSync(file, JSON.stringify(obj) + '\n') } }
function readText(f) { try { return readFileSync(f, 'utf8') } catch { return '' } }

// ===========================================================================
// 装配：pnpm pack → tarball → 临时 profile pnpm install（真实目录）
// ===========================================================================
function run(cmd, args, cwd) {
  try {
    return execFileSync(cmd, args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, CI: '1' } })
  } catch (e) {
    console.error(`[pdt] CMD FAILED: ${cmd} ${args.join(' ')} (cwd=${cwd})`)
    if (e.stdout) console.error(String(e.stdout))
    if (e.stderr) console.error(String(e.stderr))
    throw e
  }
}
const manifestOf = (dir) => JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'))
const tarballName = (name, version) => `${name.replace(/^@/, '').replace(/\//g, '-')}-${version}.tgz`

const PACK = `${RUNTIME}/pack`
mkdirSync(PACK, { recursive: true })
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

// 六个包声明的运行时依赖（yaml/ws/@tencent-connect）用现有已安装副本打包，overrides 到本地 tarball，
// 保证离线可解析、且不把依赖装成符号链接。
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

const PROFILE_DIR = `${RUNTIME}/profiles/web`
mkdirSync(PROFILE_DIR, { recursive: true })
const NM = `${PROFILE_DIR}/node_modules`
writeFileSync(`${PROFILE_DIR}/package.json`, JSON.stringify({
  name: 'pdt-e2e-profile',
  private: true,
  version: '0.0.0',
  type: 'module',
  dependencies: Object.fromEntries(Object.entries(tarballs).map(([n, f]) => [n, `file:${f}`])),
}, null, 2) + '\n')
writeFileSync(`${PROFILE_DIR}/pnpm-workspace.yaml`, [
  'nodeLinker: hoisted',
  'autoInstallPeers: false',
  'strictPeerDependencies: false',
  'ignoreScripts: true',
  'overrides:',
  ...Object.entries(depTarballs).map(([n, f]) => `  ${JSON.stringify(n)}: "file:${f}"`),
  '',
].join('\n'))
run('pnpm', ['install', '--offline'], PROFILE_DIR)

const installedQqbot = join(NM, '@fateironist/dsh-qq-bot')
const realDirs = Object.keys(SOURCE_PACKS).every((name) => {
  const p = join(NM, name)
  try { return !lstatSync(p).isSymbolicLink() && statSync(p).isDirectory() } catch { return false }
})
writeFileSync(`${EV}/install-info.json`, JSON.stringify({
  mode: 'pnpm-pack-tarball-hoisted',
  tarballs,
  depTarballs,
  nodeLinker: 'hoisted',
  installs: Object.fromEntries(Object.keys(SOURCE_PACKS).map((name) => {
    const p = join(NM, name)
    let symlink = null
    let isDir = false
    try { symlink = lstatSync(p).isSymbolicLink(); isDir = statSync(p).isDirectory() } catch {}
    return [name, { path: p, symlink, isDir }]
  })),
}, null, 2))

// ---- conf.yml (单一真相)：基础合法配置 ----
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
let currentOverrides = {}
function confYaml(over = {}) {
  const c = JSON.parse(JSON.stringify(BASE_CONF))
  const ov = over ?? {}
  if (ov.qqBot) deepMerge(c.qqBot, ov.qqBot)
  if (ov.companionBot) deepMerge(c.companionBot, ov.companionBot)
  // 用 JSON 作 yml 子集（值均为字符串/数字/布尔/数组/对象，JSON 是合法 YAML）
  return JSON.stringify(c, null, 2)
}
function deepMerge(dst, src) {
  for (const k of Object.keys(src)) {
    if (src[k] && typeof src[k] === 'object' && !Array.isArray(src[k])) {
      dst[k] ??= {}
      deepMerge(dst[k], src[k])
    } else dst[k] = src[k]
  }
}
writeFileSync(CONF_PATH, confYaml(currentOverrides))

// 预物化各 bundle 的 seed（本例未挂 qq-napcat 根侧行，其 seed 仍需就位，否则其 preset 子插件读提示词 ENOENT）
function seedInto(seedDir) {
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
  join(NM, '@fateironist/dsh-qq-bot/seed'),
  join(NM, '@fateironist/dsh-qq-napcat/seed'),
  join(NM, '@fateironist/dsh-folotoy-passport/seed'),
  join(NM, '@fateironist/dsh-companion-bot/seed'),
]) {
  try { seedInto(d) } catch (e) { console.error('seed-copy-failed', d, e) }
}

// ---- profile 组合 ----
// 官方 @deepseek-ai 包沿用安装锚点（installAnchor）解析；@fateironist 包一律取 tarball 安装后的真实目录。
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
const profile = {
  name: 'web', dir: PROFILE_DIR, layers,
  patchPath: `${PROFILE_DIR}/cordis.patch.yml`,
  patches: loadOverlayPatches('dsh', `${PROFILE_DIR}/cordis.patch.yml`) ?? [],
  skippedBundles: [],
}
writeFileSync(join(profile.dir, 'cordis.yml'), '[]\n')

const resolution = await createRuntimeResolution({ installAnchor: INSTALL_ANCHOR, profile })
const launchEnv = loadLayeredEnv('dsh', process.cwd(), (l) => console.error('env-warn', l))
const profileContext = {
  name: 'web', dir: profile.dir, patchPath: profile.patchPath, installAnchor: INSTALL_ANCHOR,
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

// ---- 日志/事件采集 ----
// Error 不再被 JSON.stringify 成 {}：错误级/警告日志带 name/message/stack。
const formatArg = (a) => {
  if (a instanceof Error) return `${a.name}: ${a.message}\n${a.stack ?? '(no stack)'}`
  if (typeof a === 'string') return a
  try { return JSON.stringify(a) } catch { return String(a) }
}
const logRecords = []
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

// ---- loader rows ----
let entries = []
try { const l = ctx.loader; entries = typeof l.entries === 'function' ? [...l.entries()] : [] } catch {}
const rowState = (id) => { const e = entries.find((x) => (x.options?.id ?? x.id) === id); return e ? e.fiber?.state : undefined }
appendLine(`${EV}/loader-rows.json`, Object.fromEntries(['qq-bot', 'companion-bot', 'qq-bot-agent', 'preset-companion-bot', 'event-center'].map((id) => [id, rowState(id)])))

const bot = globalThis.__PDT_QQBOT__.bots[0]
const bots = globalThis.__PDT_QQBOT__.bots

// ---- sessionPersistence 探针（抓真实 error.stack，别再被序列化成 {}） ----
async function probeSessions(tag) {
  let rec
  try {
    const list = await ctx.sessionPersistence.list()
    rec = { tag, at: Date.now(), ok: true, count: list.length, ids: list.map((s) => s.header?.id) }
  } catch (e) {
    rec = {
      tag, at: Date.now(), ok: false,
      name: e?.name, message: e?.message, code: e?.code,
      stack: e?.stack ?? String(e),
    }
  }
  appendLine(`${EV}/sessions-probe.jsonl`, rec)
  return rec
}
const sessionsAfterBoot = await probeSessions('after-boot')

// ---- 断言辅助 ----
async function waitFor(pred, timeout = 15000, interval = 50) {
  const start = Date.now()
  while (Date.now() - start < timeout) { if (await pred()) return true; await sleep(interval) }
  return false
}
const sleepMs = sleep
const todayDir = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}` }
const locRoot = () => `${DSH_DATA}/qq-bot/localize`
const folderOf = (url, date = todayDir()) => join(locRoot(), date, encodeURIComponent(url))
const handleOf = (folder) => { try { return JSON.parse(readFileSync(join(folder, 'handle.json'), 'utf8')) } catch { return undefined } }
const agentEvents = () => events.filter((e) => e.name === 'companion-bot.agent')
const payloads = () => { try { return readText(`${EV}/events-payload.jsonl`).split('\n').filter(Boolean).map((l) => JSON.parse(l)) } catch { return [] } }
const llmLog = () => readText(`${EV}/llm-requests.jsonl`).split('\n').filter(Boolean).map((l) => JSON.parse(l))
const sends = () => globalThis.__PDT_QQBOT__.sends
const typing = () => globalThis.__PDT_QQBOT__.typing

// volatile 热更：重写 conf.yml 后等 conf 监听 debounce 触发（日志先于 refresh，再等一拍让 writeLive 落地）
async function applyConf(over = {}) {
  const before = logRecords.filter((l) => l.text?.includes('conf.watch.debounced')).length
  currentOverrides = over
  writeFileSync(CONF_PATH, confYaml(over))
  const seen = await waitFor(() => logRecords.filter((l) => l.text?.includes('conf.watch.debounced')).length > before, 5000)
  await sleep(seen ? 220 : 500)
  return seen
}

function c2cMsg(url, over = {}) {
  return {
    rawEventType: 'C2C_MESSAGE_CREATE', kind: 'c2c', senderId: 'user-1', content: 'PDT 看图',
    messageId: `m-c2c-${Math.floor(Math.random() * 1e6)}`, timestamp: String(Date.now()), senderIsBot: false,
    attachments: [{ content_type: 'image/png', url, filename: 'pic.png' }], raw: {}, ...over,
  }
}
function groupMsg(url, over = {}) {
  return {
    rawEventType: 'GROUP_MESSAGE_CREATE', kind: 'group', senderId: 'user-2', groupOpenid: 'grp-1', content: 'PDT 群里看图',
    messageId: `m-group-${Math.floor(Math.random() * 1e6)}`, timestamp: String(Date.now()), senderIsBot: false,
    attachments: [{ content_type: 'image/png', url, filename: 'g.png' }], raw: {}, ...over,
  }
}

// ===========================================================================
// A0 装配形态
// ===========================================================================
{
  let qqbotSymlink = null
  try { qqbotSymlink = lstatSync(installedQqbot).isSymbolicLink() } catch {}
  check('A0', '装配形态：@fateironist 六包经 pnpm tarball 安装为真实目录（非 symlink）',
    realDirs && qqbotSymlink === false,
    `realDirs=${realDirs} qqbotSymlink=${qqbotSymlink} path=${installedQqbot}`)
}

// ===========================================================================
// A1 装配
// ===========================================================================
check('A1a', 'cordis 树装配 settle', ctx.fiber.state === 2, `fiberState=${ctx.fiber.state} bootMs=${bootMs}`)
check('A1b', 'qq-bot 根侧收件行 active + 4 中间件（whitelist/messageFilter/mentionGate/typing）',
  rowState('qq-bot') === 2 && bot?.getMiddlewares?.().length === 4,
  `row=${rowState('qq-bot')} mw=${bot?.getMiddlewares?.().length} appId=${bot?.appId}`)
// A1c 见装配行为证据（A2d 建 agent + A8 工具可见 + A7 提示词段）

// ===========================================================================
// A2 私聊 c2c 全链路
// ===========================================================================
{
  const url = `${MEDIA}/c2c.png`
  const beforeEv = agentEvents().length
  const msg = c2cMsg(url)
  await bot.dispatch(msg)
  const tOk = await waitFor(() => typing().some((t) => t.target?.scope === 'c2c' && t.target?.targetId === 'user-1' && t.target?.msgId === msg.messageId), 5000)
  const folder = folderOf(url)
  const hOk = await waitFor(() => handleOf(folder)?.status === 'done' && existsSync(join(folder, 'file')), 8000)
  const pOk = await waitFor(() => agentEvents().length > beforeEv, 15000)
  const handle = handleOf(folder)
  const delivered = payloads().filter((p) => p.name === 'companion-bot.agent').find((p) => p.payload?.messageId === msg.messageId)
  const rewritten = delivered?.payload?.attachments?.[0]?.url
  check('A2a', 'c2c 本地化 done + 文件落盘', hOk && handle?.originalUrl === url, `status=${handle?.status} file=${existsSync(join(folder, 'file'))}`)
  check('A2b', 'c2c typing 自动下发（replyTarget 指向发送者）', tOk, `typing=${JSON.stringify(typing().slice(-1))}`)
  check('A2c', 'c2c 投递发布 companion-bot.agent（source=qq-bot，url 改写为「本地（原url）」）',
    pOk && delivered?.source === 'qq-bot' && typeof rewritten === 'string' && rewritten === `${folder}（${url}）`,
    `published=${agentEvents().length} rewritten=${rewritten}`)
  const aOk = await waitFor(() => llmLog().length > 0, 15000)
  check('A2d', 'c2c wake→preset Agent 收到并触发 LLM 会话', aOk && agentCreated.length > 0, `agentCreated=${agentCreated.length} llmCalls=${llmLog().length}`)
}
const sessionsAfterFirstAgent = await probeSessions('after-first-agent')

// ===========================================================================
// A3 群聊 group（typing 仅 c2c）
// ===========================================================================
{
  const typingBefore = typing().length
  const url = `${MEDIA}/group.png`
  const beforeEv = agentEvents().length
  const msg = groupMsg(url)
  await bot.dispatch(msg)
  const pOk = await waitFor(() => agentEvents().length > beforeEv, 15000)
  const delivered = payloads().filter((p) => p.name === 'companion-bot.agent').find((p) => p.payload?.messageId === msg.messageId)
  check('A3a', 'group 投递发布（replyTarget=group/grp-1，url 改写）', pOk && delivered?.payload?.replyTarget?.scope === 'group'
    && delivered?.payload?.replyTarget?.targetId === 'grp-1' && String(delivered?.payload?.attachments?.[0]?.url).includes('（'), `published=${pOk}`)
  check('A3b', 'group 不发 typing（仅 c2c）', typing().length === typingBefore, `typingDelta=${typing().length - typingBefore}`)
}

// ===========================================================================
// A4 语音附件
// ===========================================================================
{
  const wav = `${MEDIA}/voice.wav`
  const msg = {
    rawEventType: 'C2C_MESSAGE_CREATE', kind: 'c2c', senderId: 'user-1', content: 'PDT 语音',
    messageId: `m-voice-${Math.floor(Math.random() * 1e6)}`, timestamp: String(Date.now()), senderIsBot: false,
    attachments: [{ content_type: 'voice', url: 'https://example.invalid/v.amr', voice_wav_url: wav, asr_refer_text: '你好' }], raw: {},
  }
  const beforeEv = agentEvents().length
  await bot.dispatch(msg)
  const folder = folderOf(wav)
  const hOk = await waitFor(() => handleOf(folder)?.status === 'done', 8000)
  await waitFor(() => agentEvents().length > beforeEv, 15000)
  const delivered = payloads().filter((p) => p.name === 'companion-bot.agent').find((p) => p.payload?.messageId === msg.messageId)
  const att = delivered?.payload?.attachments?.[0]
  check('A4', '语音 voice_wav_url 本地化、url 原样、asr_refer_text 保留',
    hOk && att?.voice_wav_url === `${folder}（${wav}）` && att?.url === 'https://example.invalid/v.amr' && att?.asr_refer_text === '你好',
    `voice_wav_url=${att?.voice_wav_url} url=${att?.url} asr=${att?.asr_refer_text}`)
}

// ===========================================================================
// A5 下载失败仍投递
// ===========================================================================
{
  failDownloads = true
  const url = `${MEDIA}/broken.png`
  const beforeEv = agentEvents().length
  const msg = c2cMsg(url)
  await bot.dispatch(msg)
  const folder = folderOf(url)
  const fOk = await waitFor(() => handleOf(folder)?.status === 'failed', 8000)
  const pOk = await waitFor(() => agentEvents().length > beforeEv, 15000)
  failDownloads = false
  check('A5', '下载失败句柄 failed、消息仍投递', fOk && pOk, `status=${handleOf(folder)?.status} delivered=${pOk}`)
}

// ===========================================================================
// A6 自消息屏蔽
// ===========================================================================
{
  const beforeEv = agentEvents().length
  const url = `${MEDIA}/self.png`
  await bot.dispatch(c2cMsg(url, { senderIsBot: true, messageId: `m-self-${Math.floor(Math.random() * 1e6)}` }))
  await sleepMs(600)
  check('A6', '自消息（senderIsBot=true）被屏蔽：不投递、不建本地化目录',
    agentEvents().length === beforeEv && !existsSync(folderOf(url)), `publishedDelta=${agentEvents().length - beforeEv} dirExists=${existsSync(folderOf(url))}`)
}

// ===========================================================================
// A7/A8 提示词段注入 + qqbot_send 工具可见（从 LLM 请求实证）
// ===========================================================================
{
  const ok = await waitFor(() => llmLog().some((l) => l.systemHasQqBotSection), 15000)
  const toolOk = llmLog().some((l) => (l.toolNames ?? []).includes('qqbot_send'))
  check('A7', '提示词段 qq-bot:send(300) 注入可见于系统提示词', ok, `systemHasQqBotSection=${ok}`)
  check('A8', 'qqbot_send 工具对 agent 可见（LLM 请求 tools 清单含之）', toolOk, `tools=${JSON.stringify(llmLog().find((l) => (l.toolNames ?? []).includes('qqbot_send'))?.toolNames?.slice(0, 30))}`)
}

check('A1c', 'companion-bot preset 子树 + qq-bot-agent 行装配生效（行为证据：preset 建 agent + 工具可见 + 提示词段注入）',
  rowState('preset-companion-bot') === 2 && agentCreated.length > 0
    && llmLog().some((l) => (l.toolNames ?? []).includes('qqbot_send')) && llmLog().some((l) => l.systemHasQqBotSection),
  `preset=${rowState('preset-companion-bot')} agentCreated=${agentCreated.length} tool=${llmLog().some((l) => (l.toolNames ?? []).includes('qqbot_send'))} promptOk=${llmLog().some((l) => l.systemHasQqBotSection)}`)

// ===========================================================================
// A9 发件八类（经 agent 调 qqbot_send，真实 dispatchSend 映射）
// ===========================================================================
{
  const sendFile = SEND_FILE
  const ctxJson = JSON.stringify({ userId: 'user-1', msgId: 'm-send-1', file: sendFile })
  const msg = c2cMsg(`${MEDIA}/send.png`, { content: `PDT_QQSEND_ALL [PDT_CTX]${ctxJson}`, messageId: 'm-send-1' })
  const beforeSends = sends().length
  await bot.dispatch(msg)
  const allKinds = ['text', 'markdown', 'keyboard', 'image', 'voice', 'video', 'file', 'stream']
  const ok = await waitFor(() => {
    const kinds = new Set(sends().slice(beforeSends).map((s) => s.kind))
    return allKinds.every((k) => kinds.has(k))
  }, 30000)
  const got = [...new Set(sends().slice(beforeSends).map((s) => s.kind))]
  check('A9', 'qqbot_send 八类全走通（text/markdown/keyboard/image/voice/video/file/stream）', ok, `got=[${got.join(',')}]`)
}

// ===========================================================================
// B 配置矩阵（legal 输入；volatile 段经 conf.yml 监听热更生效）
// ===========================================================================
{
  // B1 whitelist.private 命中 / 未命中
  await applyConf({ qqBot: { whitelist: { private: ['user-1'] } } })
  {
    const msg = c2cMsg(`${MEDIA}/wl-hit.png`, { senderId: 'user-1' })
    await bot.dispatch(msg)
    const ok = await waitFor(() => payloads().some((p) => p.name === 'companion-bot.agent' && p.payload?.messageId === msg.messageId), 15000)
    check('B1a', 'whitelist.private 命中放行进链并投递', ok, `delivered=${ok}`)
  }
  {
    const msg = c2cMsg(`${MEDIA}/wl-miss.png`, { senderId: 'user-2' })
    await bot.dispatch(msg)
    await sleepMs(800)
    const delivered = payloads().some((p) => p.payload?.messageId === msg.messageId)
    const rejected = logRecords.some((l) => l.text?.includes('qqbot.whitelist.rejected') && l.text?.includes('user-2'))
    check('B1b', 'whitelist.private 未命中截断 + debug 日志', !delivered && rejected, `delivered=${delivered} rejectedLog=${rejected}`)
  }

  // B2 whitelist.group 命中 / 未命中
  await applyConf({ qqBot: { whitelist: { group: ['grp-1'] } } })
  {
    const msg = groupMsg(`${MEDIA}/gl-hit.png`, { groupOpenid: 'grp-1' })
    await bot.dispatch(msg)
    const ok = await waitFor(() => payloads().some((p) => p.name === 'companion-bot.agent' && p.payload?.messageId === msg.messageId), 15000)
    check('B2a', 'whitelist.group 命中放行进链并投递', ok, `delivered=${ok}`)
  }
  {
    const msg = groupMsg(`${MEDIA}/gl-miss.png`, { groupOpenid: 'grp-other' })
    await bot.dispatch(msg)
    await sleepMs(800)
    const delivered = payloads().some((p) => p.payload?.messageId === msg.messageId)
    const rejected = logRecords.some((l) => l.text?.includes('qqbot.whitelist.rejected') && l.text?.includes('grp-other'))
    check('B2b', 'whitelist.group 未命中截断 + debug 日志', !delivered && rejected, `delivered=${delivered} rejectedLog=${rejected}`)
  }

  // B3 gate.requireMentionInGroup=true
  await applyConf({ qqBot: { gate: { requireMentionInGroup: true } } })
  {
    const msg = groupMsg(`${MEDIA}/gate-noat.png`)
    await bot.dispatch(msg)
    await sleepMs(800)
    const delivered = payloads().some((p) => p.payload?.messageId === msg.messageId)
    check('B3a', 'requireMentionInGroup=true：群消息无 @bot 被门控截断', !delivered, `delivered=${delivered}`)
  }
  {
    const msg = groupMsg(`${MEDIA}/gate-at.png`, { content: ' <@!pdt-app> 在吗', rawEventType: 'GROUP_AT_MESSAGE_CREATE' })
    await bot.dispatch(msg)
    const ok = await waitFor(() => payloads().some((p) => p.name === 'companion-bot.agent' && p.payload?.messageId === msg.messageId), 15000)
    check('B3b', 'requireMentionInGroup=true：带 @bot 放行', ok, `delivered=${ok}`)
  }

  // B4 gate.ignoreOtherMentions=true（配 requireMention=true）
  await applyConf({ qqBot: { gate: { requireMentionInGroup: true, ignoreOtherMentions: true } } })
  {
    const msg = groupMsg(`${MEDIA}/gate-other.png`, { content: '@小明 看这个', mentions: [{ is_you: false, id: 'other' }] })
    await bot.dispatch(msg)
    await sleepMs(800)
    const delivered = payloads().some((p) => p.payload?.messageId === msg.messageId)
    check('B4', 'ignoreOtherMentions=true：@别人没 @bot 被跳过', !delivered, `delivered=${delivered}`)
  }

  // B5 localize.enabled=false
  await applyConf({ qqBot: { localize: { enabled: false } } })
  {
    const url = `${MEDIA}/off-${Date.now()}.png`
    const msg = c2cMsg(url)
    await bot.dispatch(msg)
    const ok = await waitFor(() => payloads().some((p) => p.name === 'companion-bot.agent' && p.payload?.messageId === msg.messageId), 15000)
    const delivered = payloads().find((p) => p.payload?.messageId === msg.messageId)
    const rewritten = delivered?.payload?.attachments?.[0]?.url
    check('B5', 'localize.enabled=false：不改写 url、不建目录、消息照常投递',
      ok && rewritten === url && !existsSync(folderOf(url)), `delivered=${ok} url=${rewritten} dir=${existsSync(folderOf(url))}`)
  }

  // B6 maxFileMb 超限 → size-overflow
  await applyConf({ qqBot: { localize: { maxFileMb: 0.0001 } } })
  {
    headLengthOverride = 5 * 1024 * 1024
    const url = `${MEDIA}/huge-${Date.now()}.bin`
    const msg = c2cMsg(url)
    await bot.dispatch(msg)
    const folder = folderOf(url)
    const so = await waitFor(() => handleOf(folder)?.status === 'size-overflow', 8000)
    const noFile = !existsSync(join(folder, 'file'))
    const ok = await waitFor(() => payloads().some((p) => p.name === 'companion-bot.agent' && p.payload?.messageId === msg.messageId), 15000)
    headLengthOverride = null
    check('B6', 'maxFileMb 超限：句柄 size-overflow、不下载、消息仍投递',
      so && noFile && ok, `status=${handleOf(folder)?.status} noFile=${noFile} delivered=${ok}`)
  }

  // B7 retentionDays 过期清理
  await applyConf({ qqBot: { localize: { retentionDays: 7 } } })
  {
    const staleUrl = `https://old.example/stale-${Date.now()}.bin`
    const staleFolder = join(locRoot(), '2020-01-01', encodeURIComponent(staleUrl))
    mkdirSync(staleFolder, { recursive: true })
    writeFileSync(join(staleFolder, 'handle.json'), JSON.stringify({ status: 'done', originalUrl: staleUrl, timestamp: Date.now() - 30 * 86400000 }), 'utf8')
    const url = `${MEDIA}/sweep-${Date.now()}.png`
    await bot.dispatch(c2cMsg(url))
    const done = await waitFor(() => handleOf(folderOf(url))?.status === 'done', 8000)
    const swept = await waitFor(() => !existsSync(staleFolder), 8000)
    check('B7', 'retentionDays 过期清理：旧日期句柄目录被清、新目录留存', done && swept, `done=${done} swept=${swept}`)
  }

  // B8 同 url 判重复用（同日）
  await applyConf({ qqBot: {} })
  {
    const url = `${MEDIA}/reuse-${Date.now()}.png`
    const m1 = c2cMsg(url, { messageId: `m-reuse-1-${Math.floor(Math.random() * 1e6)}` })
    await bot.dispatch(m1)
    const done = await waitFor(() => handleOf(folderOf(url))?.status === 'done', 8000)
    const m2 = c2cMsg(url, { messageId: `m-reuse-2-${Math.floor(Math.random() * 1e6)}` })
    await bot.dispatch(m2)
    const ok2 = await waitFor(() => payloads().some((p) => p.name === 'companion-bot.agent' && p.payload?.messageId === m2.messageId), 15000)
    const delivered2 = payloads().find((p) => p.payload?.messageId === m2.messageId)
    const rewritten = delivered2?.payload?.attachments?.[0]?.url
    const names = existsSync(join(locRoot(), todayDir())) ? readdirSync(join(locRoot(), todayDir())).filter((n) => n === encodeURIComponent(url)) : []
    check('B8', '同 url 判重复用（同日）：单文件夹、二次消息指向同一本地路径',
      done && ok2 && rewritten === `${folderOf(url)}（${url}）` && names.length === 1, `rewritten=${rewritten} folders=${names.length}`)
  }

  // B9 跨日期判重 → 搬到今天保热
  await applyConf({ qqBot: {} })
  {
    const url = `${MEDIA}/move-${Date.now()}.png`
    const y = new Date(Date.now() - 86400000)
    const yDir = `${y.getFullYear()}-${String(y.getMonth() + 1).padStart(2, '0')}-${String(y.getDate()).padStart(2, '0')}`
    const yFolder = join(locRoot(), yDir, encodeURIComponent(url))
    mkdirSync(yFolder, { recursive: true })
    writeFileSync(join(yFolder, 'handle.json'), JSON.stringify({ status: 'done', originalUrl: url, timestamp: Date.now() }), 'utf8')
    writeFileSync(join(yFolder, 'file'), 'OLD-BYTES')
    const msg = c2cMsg(url, { messageId: `m-move-${Math.floor(Math.random() * 1e6)}` })
    await bot.dispatch(msg)
    const moved = await waitFor(() => existsSync(folderOf(url)) && !existsSync(yFolder), 8000)
    check('B9', '跨日期判重：旧日期文件夹搬到今天保热（旧目录消失）', moved, `todayExists=${existsSync(folderOf(url))} oldGone=${!existsSync(yFolder)}`)
  }
}

// ===========================================================================
// console 零 error + sessions 警告统计
// ===========================================================================
{
  const errs = logRecords.filter((l) => l.type === 'error')
  check('A10', 'console 零 error（错误级日志）', errs.length === 0, `errors=${errs.length}${errs[0] ? ' first=' + errs[0].text?.slice(0, 300) : ''}`)
}
const sessionListWarns = logRecords.filter((l) => l.type === 'warn' && l.text?.includes('wake.session.list.failed'))
writeFileSync(`${EV}/sessions-probe-summary.json`, JSON.stringify({
  afterBoot: sessionsAfterBoot,
  afterFirstAgent: sessionsAfterFirstAgent,
  warnCount: sessionListWarns.length,
  warns: sessionListWarns,
}, null, 2))

// ---- 收口：证据随结果落盘（localize 与 conf），再写 result.json ----
try { cpSync(CONF_PATH, `${EV}/conf.yml`) } catch {}
try { cpSync(`${DSH_DATA}/qq-bot/localize`, `${EV}/localize`, { recursive: true }) } catch {}
writeFileSync(`${EV}/result.json`, JSON.stringify({
  bootMs, installMode: 'pnpm-pack-tarball-hoisted', realDirs, results,
  agentCreatedCount: agentCreated.length, eventCount: events.length,
  sessions: { afterBoot: sessionsAfterBoot, afterFirstAgent: sessionsAfterFirstAgent, warnCount: sessionListWarns.length },
}, null, 2))
const fails = results.filter((r) => r.result === 'FAIL').length
console.log(`PDT-SUMMARY total=${results.length} pass=${results.length - fails} fail=${fails} sessionListWarns=${sessionListWarns.length}`)
ctx.fiber.dispose().catch(() => {})
mediaServer.close()
setTimeout(() => process.exit(fails === 0 ? 0 : 2), 800)
