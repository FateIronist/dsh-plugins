// PDT e2e stage-1 driver: assembly-level full-link run of the real `web` profile
// via @deepseek-ai/dsh-app-boot (same path as `dsh --profile web`), driving a
// fake NapCat (control :4399) and asserting against evidence files + log capture.
import { mkdirSync, writeFileSync, readFileSync, readdirSync, statSync, existsSync, appendFileSync } from 'node:fs'
import { join, dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const RUNTIME = '/tmp/dsh-e2e-pdt'
const EV = `${RUNTIME}/evidence`
const HARNESS = process.env.DSH_HARNESS ?? resolve(HERE, '../../../../../../../deepseek-harness')
mkdirSync(EV, { recursive: true })
mkdirSync(`${RUNTIME}/media`, { recursive: true })

process.env.DSH_HOME = RUNTIME
process.env.DSH_TELEMETRY_DISABLED = '1'
process.env.PDT_FAKE_API_KEY = 'sk-pdt-fake'

// hard watchdog: total run must finish within 280s
setTimeout(() => { console.error('PDT-WATCHDOG-TIMEOUT'); process.exit(3) }, 280_000)

const results = []
const check = (id, name, ok, evidence) => {
  results.push({ id, name, result: ok ? 'PASS' : 'FAIL', evidence })
  console.log(`${ok ? 'PASS' : 'FAIL'} ${id} ${name} :: ${evidence}`)
}

const appBoot = await import(`${HARNESS}/packages/boot/app-boot/lib/types/index.js`)
const { boot, loadProfile, readProfilePatches, createRuntimeResolution, PluginPackages, loadLayeredEnv, installFailLoud, reportSkippedBundles } = appBoot
const { provideCmdline } = await import(`${HARNESS}/packages/boot/cmdline/lib/types/index.js`)
const { DSH_LAUNCH_ENVIRONMENT_KEY } = await import(`${HARNESS}/packages/util/launch-environment/lib/types/index.js`)
const { resolveDshHome } = await import(`${HARNESS}/packages/util/home-paths/lib/types/index.js`)
const INSTALL_ANCHOR = `${HARNESS}/apps/cli/package.json`

// ---- pre-boot fixtures ----
writeFileSync(`${RUNTIME}/media/pdt.png`, Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64'))
mkdirSync(`${RUNTIME}/data/fateironist-dsh/conf`, { recursive: true })
writeFileSync(`${RUNTIME}/data/fateironist-dsh/conf/conf.yml`, `
qqNapcat:
  wsEngine:
    wsUrl: 'ws://127.0.0.1:3000'
    httpUrl: 'http://127.0.0.1:3000'
    localize:
      enabled: true
      maxFileMb: 100
      retentionDays: 7
    whitelist:
      private: ['10086']
      group: ['20001']
  apiEngine:
    httpUrl: 'http://127.0.0.1:3000'
    token: ''

companionBot:
  subscription:
    preset: companion-bot
    sessionId: ''
    buffer:
      size: 10
      timeoutMs: 3000
    model:
      provider: 'pdt-fake'
      model: 'pdt-fake-model'
  agent-base:
    permission:
      approval: never
      sandbox: danger-full-access
`)

// ---- boot the real profile composition ----
// NOTE(test-env): loadProfile() in the source tree skips every bundle because
// getDshRuntimeVersion() reads app-boot/lib/package.json (absent in dev layout).
// We therefore construct the same profile object via the exported patch-loading
// primitives, with bundle dirs resolved absolutely — patch parsing stays real.
const PLUGINS = process.env.DSH_PLUGINS ?? resolve(HERE, '../../../../../../')
const BUNDLES = [
  ['@deepseek-ai/dsh-base', `${HARNESS}/packages/bundle/base`],
  ['@deepseek-ai/dsh-web-app', `${HARNESS}/packages/bundle/web-app`],
  ['@fateironist/dsh-base', `${PLUGINS}/dsh-base`],
  ['@fateironist/dsh-companion-bot', `${PLUGINS}/dsh-companion-bot`],
  ['@fateironist/dsh-event-center', `${PLUGINS}/dsh-event-center`],
  ['@fateironist/dsh-qq-napcat', `${PLUGINS}/dsh-qq-napcat`],
  ['@fateironist/dsh-media', `${PLUGINS}/dsh-media`],
]
const { loadOverlayPatches } = appBoot
const PROFILE_DIR = `${RUNTIME}/profiles/web`
const layers = BUNDLES.map(([packageName, packageDir]) => {
  const patchPaths = appBoot.bundlePatchPaths(packageDir, { patch: './cordis.patch.yml' })
  return { packageName, packageDir, patchPaths, patches: patchPaths.flatMap((p) => loadOverlayPatches('dsh', p)) }
}).filter((l) => l.patches.length > 0)
const profile = {
  name: 'web', dir: PROFILE_DIR, layers,
  patchPath: `${PROFILE_DIR}/cordis.patch.yml`,
  patches: loadOverlayPatches('dsh', `${PROFILE_DIR}/cordis.patch.yml`) ?? [],
  skippedBundles: [],
}
writeFileSync(join(profile.dir, 'cordis.yml'), '[]\n')
check('A1a', 'profile 装载（bundle 层 + 用户层）', layers.length >= 7,
  `layers=${layers.map((l) => l.packageName).join(',')}`)

const resolution = await createRuntimeResolution({ installAnchor: INSTALL_ANCHOR, profile })
const env = loadLayeredEnv('dsh', process.cwd(), (line) => console.error('env-warn', line))
const profileContext = {
  name: 'web',
  dir: profile.dir,
  patchPath: profile.patchPath,
  installAnchor: INSTALL_ANCHOR,
  startedBundles: profile.layers.map((l) => l.packageName),
  cwd: process.cwd(),
  home: resolveDshHome(),
  overlayPaths: [],
  telemetryDisabledEnv: process.env.DSH_TELEMETRY_DISABLED,
}

let ready = false
const appReady = {
  service: { onReady: (fn) => { if (ready) { fn(); return () => {} } const s = new Set([fn]); return () => s.delete(fn) } },
  commit: () => { ready = true },
}

const bootStart = Date.now()
const ctx = await boot('dsh', join(profile.dir, 'cordis.yml'), readProfilePatches('dsh', profileContext, profile), async (hostCtx) => {
  hostCtx.provide('profileContext', profileContext)
  hostCtx.provide(DSH_LAUNCH_ENVIRONMENT_KEY, env)
  await hostCtx.plugin(PluginPackages, { resolution })
  provideCmdline(hostCtx, { args: [], exit: (code) => console.log('PDT-CMDLINE-EXIT', code), ready: appReady.service })
})
const bootMs = Date.now() - bootStart
installFailLoud('dsh', process, async () => { await ctx.fiber.dispose().catch(() => {}) })

// ---- evidence collectors ----
const logRecords = []
ctx.logger.exporter({
  levels: { default: 3 },
  export: (rec) => {
    const line = { at: Date.now(), type: rec.type, name: rec.name, text: rec.args?.map((a) => typeof a === 'string' ? a : JSON.stringify(a)).join(' ').slice(0, 600) }
    logRecords.push(line)
    appendFileSync(`${EV}/log-all.jsonl`, JSON.stringify(line) + '\n')
    const lvl = rec.type
    if (lvl === 'error' || lvl === 'warn') {
      appendFileSync(`${EV}/log-warn-error.jsonl`, JSON.stringify(line) + '\n')
    }
  },
})

const events = []
try {
  ctx.eventCenter.subscribe('companion-bot', {}, (e) => {
    events.push({ at: Date.now(), name: e.name, source: e.source, id: e.id })
  appendFileSync(`${EV}/events.jsonl`, JSON.stringify(events[events.length - 1]) + '\n')
  appendFileSync(`${EV}/events-payload.jsonl`, JSON.stringify({ name: e.name, payload: e.payload }) + '\n')
  })
  ctx.eventCenter.subscribe('agent/created', {}, () => {})
} catch (e) {
  console.error('PDT subscribe failed', e)
}
const agentCreated = []
ctx.on('agent/created', ({ agent }) => {
  agentCreated.push({ at: Date.now(), sessionId: agent.session.id })
  appendFileSync(`${EV}/agent-created.jsonl`, JSON.stringify(agentCreated[agentCreated.length - 1]) + '\n')
})

check('A1b', 'cordis 树装配并 settle', ctx.fiber.state === 2, `fiberState=${ctx.fiber.state} bootMs=${bootMs}`)
try {
  const loader = ctx.loader
  const entries = typeof loader.entries === 'function' ? [...loader.entries()] : []
  const ids = entries.map((e) => e.options?.id ?? e.id)
  appendFileSync(`${EV}/loader-ids.json`, JSON.stringify(ids, null, 2))
  const need = ['base', 'media', 'event-center', 'qq-napcat', 'preset-companion-bot']
  const missing = need.filter((id) => !ids.includes(id))
  const inactive = entries.filter((e) => e.fiber && e.fiber.state !== 2 && need.includes(e.options?.id ?? e.id)).map((e) => e.options?.id ?? e.id)
  check('A1c', '关键插件行 active（base/media/event-center/qq-napcat/companion-bot preset）',
    missing.length === 0 && inactive.length === 0,
    `missing=${missing.join(',') || '-'} inactive=${inactive.join(',') || '-'} totalEntries=${entries.length}`)
} catch (e) {
  check('A1c', '关键插件行 active', false, String(e))
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const emit = async (event) => {
  const res = await fetch('http://127.0.0.1:4399/emit', { method: 'POST', body: JSON.stringify(event) })
  return res.json()
}

// ---- wait for ws-engine to connect fake NapCat ----
let connected = false
for (let i = 0; i < 120; i++) {
  await sleep(500)
  try {
    const { count } = await (await fetch('http://127.0.0.1:4399/connections')).json()
    if (count > 0) { connected = true; break }
  } catch { /* fakes not up yet */ }
}
check('A2', 'ws-engine 连上 fake NapCat（ws 握手）', connected, 'ws client count>0 on :3000')
if (!connected) { finish() }

const SELF = 999999
const msg = (over) => ({
  time: Math.floor(Date.now() / 1000), self_id: SELF, post_type: 'message',
  message_id: Math.floor(Math.random() * 1e9), font: 0, ...over,
})

const llmLog = () => existsSync(`${EV}/llm-requests.jsonl`) ? readFileSync(`${EV}/llm-requests.jsonl`, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []

// ---- A3: private text message full link ----
const eventsBefore = events.length
await emit(msg({
  message_type: 'private', sub_type: 'friend', user_id: 10086,
  sender: { user_id: 10086, nickname: 'PDT-user' },
  message: [{ type: 'text', data: { text: 'PDT-hello 私聊' } }], raw_message: 'PDT-hello 私聊',
}))
let ok = false
for (let i = 0; i < 60; i++) {
  await sleep(500)
  const names = events.slice(eventsBefore).map((e) => e.name)
  if (names.includes('companion-bot.act.wake') && names.includes('companion-bot.act.wake-succeeded') && names.includes('companion-bot.agent') && llmLog().length > 0) { ok = true; break }
}
const llmCalls = llmLog()
check('A3', '私聊消息全链路（wake→建 agent→succeeded→agent 投递→LLM 会话）', ok && agentCreated.length > 0 && llmCalls.length > 0,
  `events=${events.slice(eventsBefore).map((e) => e.name).join('>')} agentCreated=${agentCreated.length} llmCalls=${llmCalls.length}`)

// ---- A10: system-injection present in LLM request ----
check('A10', 'system-injection 注入到 agent 会话系统提示词', llmCalls.some((l) => l.firstSystemIncludesAgentbase),
  `firstSystemIncludesAgentbase in ${llmCalls.length} llm calls`)

// ---- A4: group message ----
const eventsBefore4 = events.length
await emit(msg({
  message_type: 'group', sub_type: 'normal', user_id: 10086, group_id: 20001,
  sender: { user_id: 10086, nickname: 'PDT-user' },
  message: [{ type: 'text', data: { text: 'PDT-group 群消息' } }], raw_message: 'PDT-group 群消息',
}))
let ok4 = false
for (let i = 0; i < 60; i++) {
  await sleep(500)
  const slice = events.slice(eventsBefore4)
  if (slice.some((e) => e.name === 'companion-bot.agent')) {
    ok4 = true; break
  }
}
const groupDelivered = ok4 && existsSync(`${EV}/events.jsonl`)
check('A4', '群消息全链路（群号白名单内投递）', ok4, `agent events after group emit=${events.slice(eventsBefore4).map((e) => e.name).join('>')}`)

// ---- A5: whitelist rejection ----
const wakeBefore5 = events.filter((e) => e.name === 'companion-bot.act.wake').length
await emit(msg({
  message_type: 'private', sub_type: 'friend', user_id: 77777,
  sender: { user_id: 77777, nickname: 'PDT-stranger' },
  message: [{ type: 'text', data: { text: 'PDT 陌生人' } }], raw_message: 'PDT 陌生人',
}))
await sleep(2500)
const wakeAfter5 = events.filter((e) => e.name === 'companion-bot.act.wake').length
const rejected5 = logRecords.some((l) => l.text?.includes('ws.whitelist.rejected'))
check('A5', '非白名单私聊被拒绝（不触发 wake）', rejected5 && wakeAfter5 === wakeBefore5,
  `whitelistRejected=${rejected5} wakeDelta=${wakeAfter5 - wakeBefore5}`)

// ---- A6: self message ignored ----
const wakeBefore6 = events.filter((e) => e.name === 'companion-bot.act.wake').length
await emit(msg({
  message_type: 'private', sub_type: 'friend', user_id: SELF,
  sender: { user_id: SELF, nickname: 'PDT-self' },
  message: [{ type: 'text', data: { text: 'PDT 自消息' } }], raw_message: 'PDT 自消息',
}))
await sleep(3500)
const ignored6 = logRecords.some((l) => l.text?.includes('ws.self-message.ignored'))
// 轮询事件信封原文：self 消息不得出现在任何 companion-bot.agent 投递里
const selfDelivered6 = existsSync(`${EV}/events-payload.jsonl`)
  ? readFileSync(`${EV}/events-payload.jsonl`, 'utf8').includes('PDT 自消息')
  : false
check('A6', 'self_id 自消息屏蔽（不进投递链）', ignored6 && !selfDelivered6,
  `selfMessageIgnored=${ignored6} selfDelivered=${selfDelivered6}`)

// ---- A7: media localization by url ----
await emit(msg({
  message_type: 'private', sub_type: 'friend', user_id: 10086,
  sender: { user_id: 10086, nickname: 'PDT-user' },
  message: [{ type: 'image', data: { file: 'pdt.img', url: 'http://127.0.0.1:3000/PDT-media/pic.png' } }],
  raw_message: '[图片]',
}))
const locRoot = `${RUNTIME}/data/fateironist-dsh/dsh-qq-napcat/ws-engine/localize`
let handle7
for (let i = 0; i < 40; i++) {
  await sleep(500)
  handle7 = findHandle(locRoot)
  if (handle7?.status === 'done') break
}
function findHandle(root) {
  if (!existsSync(root)) return undefined
  for (const d of readdirSync(root)) {
    const p = join(root, d)
    let subs
    try { subs = statSync(p).isDirectory() ? readdirSync(p) : [] } catch { continue }
    for (const f of subs) {
      const h = join(p, f, 'handle.json')
      if (existsSync(h)) return JSON.parse(readFileSync(h, 'utf8'))
    }
  }
  return undefined
}
const mediaGets = existsSync(`${EV}/napcat-http.jsonl`)
  ? readFileSync(`${EV}/napcat-http.jsonl`, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)).filter((r) => r.kind === 'media-get')
  : []
const file7 = handle7?.localPath && existsSync(handle7.localPath)
check('A7', '媒体本地化（url 段 → handle done + 文件落盘）', handle7?.status === 'done' && file7,
  `handle=${JSON.stringify(handle7)?.slice(0, 200)} fileExists=${file7} mediaGets=${mediaGets.length}`)

// ---- A8: media localization by file_id (get_file 换 url) ----
await emit(msg({
  message_type: 'private', sub_type: 'friend', user_id: 10086,
  sender: { user_id: 10086, nickname: 'PDT-user' },
  message: [{ type: 'image', data: { file: 'pdt2.img', file_id: 'PDT-file-1' } }],
  raw_message: '[文件图片]',
}))
let getFileCalls = []
for (let i = 0; i < 20; i++) {
  await sleep(500)
  getFileCalls = existsSync(`${EV}/napcat-http.jsonl`)
    ? readFileSync(`${EV}/napcat-http.jsonl`, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)).filter((r) => r.action === 'get_file')
    : []
  if (getFileCalls.length >= 1) break
}
await sleep(1500)
const locDirs = existsSync(locRoot) ? readdirSync(locRoot) : []
let handles = []
for (const d of locDirs) {
  const p = join(locRoot, d)
  for (const f of (existsSync(p) ? readdirSync(p) : [])) {
    const h = join(p, f, 'handle.json')
    if (existsSync(h)) handles.push(JSON.parse(readFileSync(h, 'utf8')))
  }
}
const fileIdHandle = handles.find((h) => h.originalUrl === 'http://127.0.0.1:3000/PDT-media/pic.png')
check('A8', '媒体本地化（file_id → get_file 换 url → 本地化）', getFileCalls.length >= 1 && handles.length >= 1 && fileIdHandle !== undefined,
  `getFileCalls=${getFileCalls.length} handles=${handles.length}`)

// ---- A9: api-engine egress via napcat_call (fake LLM returns tool_call) ----
const apiBefore = existsSync(`${EV}/napcat-http.jsonl`)
  ? readFileSync(`${EV}/napcat-http.jsonl`, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)).filter((r) => r.kind === 'api' && r.action === 'send_private_msg').length
  : 0
await emit(msg({
  message_type: 'private', sub_type: 'friend', user_id: 10086,
  sender: { user_id: 10086, nickname: 'PDT-user' },
  message: [{ type: 'text', data: { text: 'PDT_CALL 请回复对方' } }], raw_message: 'PDT_CALL 请回复对方',
}))
let ok9 = false
for (let i = 0; i < 60; i++) {
  await sleep(500)
  const apis = readFileSync(`${EV}/napcat-http.jsonl`, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)).filter((r) => r.kind === 'api' && r.action === 'send_private_msg')
  if (apis.length > apiBefore) {
    const last = apis[apis.length - 1]
    ok9 = last.body?.user_id === '10086' && JSON.stringify(last.body?.message).includes('PDT 回复')
    break
  }
}
check('A9', 'api-engine 出站（agent 调 napcat_call → POST /send_private_msg）', ok9, `send_private_msgs=${readFileSync(`${EV}/napcat-http.jsonl`, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)).filter((r) => r.kind === 'api' && r.action === 'send_private_msg').length}`)

// ---- A13: media plugin tool (media_analyze via agent) ----
await emit(msg({
  message_type: 'private', sub_type: 'friend', user_id: 10086,
  sender: { user_id: 10086, nickname: 'PDT-user' },
  message: [{ type: 'text', data: { text: 'PDT_MEDIA 分析这张图' } }], raw_message: 'PDT_MEDIA 分析这张图',
}))
let ok13 = false
for (let i = 0; i < 60; i++) {
  await sleep(500)
  const calls = llmLog()
  const withMedia = calls.filter((l) => l.toolNames?.includes('media_analyze'))
  if (withMedia.length > 0) { ok13 = true; break }
}
check('A13', 'media 插件工具注册并对 agent 可见（media_analyze 在工具清单）', ok13,
  `llm calls exposing media_analyze=${llmLog().filter((l) => l.toolNames?.includes('media_analyze')).length}`)

// ---- A12: buffer-queue batching (two quick messages → one batch followup) ----
const llmBefore12 = llmLog().length
await emit(msg({
  message_type: 'private', sub_type: 'friend', user_id: 10086, message_id: 880000001,
  sender: { user_id: 10086, nickname: 'PDT-user' },
  message: [{ type: 'text', data: { text: 'PDT-b1' } }], raw_message: 'PDT-b1',
}))
await sleep(150)
await emit(msg({
  message_type: 'private', sub_type: 'friend', user_id: 10086, message_id: 880000002,
  sender: { user_id: 10086, nickname: 'PDT-user' },
  message: [{ type: 'text', data: { text: 'PDT-b2' } }], raw_message: 'PDT-b2',
}))
let ok12 = false
for (let i = 0; i < 60; i++) {
  await sleep(500)
  const calls = llmLog()
  const fresh = calls.slice(llmBefore12)
  const withBatch = fresh.filter((l) => (l.allUserText ?? '').includes('PDT-b1') && (l.allUserText ?? '').includes('PDT-b2'))
  if (withBatch.length > 0) { ok12 = true; break }
}
check('A12', 'buffer-queue 攒批（两条消息合并一次 followup）', ok12, 'single llm request carrying both PDT-b1/PDT-b2')

// ---- A14: session persisted with agentPreset (session-persistence) ----
let sessEvidence = 'no sessions dir'
let ok14 = false
const sessRoot = `${RUNTIME}/sessions`
if (existsSync(sessRoot)) {
  const walk = (d, acc) => {
    for (const f of readdirSync(d)) {
      const p = join(d, f)
      if (statSync(p).isDirectory()) walk(p, acc)
      else acc.push(p)
    }
    return acc
  }
  const files = walk(sessRoot, [])
  const zstd = files.filter((f) => f.endsWith('.jsonl.zstd') && statSync(f).size > 0)
  const presetDirs = zstd.filter((f) => f.split('/').some((seg) => seg.startsWith('companion-bot-')))
  ok14 = presetDirs.length > 0
  sessEvidence = ok14 ? `session files=${zstd.map((f) => f.split('/').slice(-2).join('/')).join(',')}` : `files=${files.join(',')}`
}
check('A14', '会话持久化（session 落盘且归属 companion-bot preset）', ok14, sessEvidence)

// ---- console zero error ----
const warnErr = existsSync(`${EV}/log-warn-error.jsonl`)
  ? readFileSync(`${EV}/log-warn-error.jsonl`, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l))
  : []
const errorsOnly = warnErr.filter((l) => l.type === 'error')
check('A15', 'console 零 error', errorsOnly.length === 0, `errors=${errorsOnly.length}${errorsOnly[0] ? ' first=' + errorsOnly[0].text?.slice(0, 200) : ''}`)

finish()

function finish() {
  writeFileSync(`${EV}/result.json`, JSON.stringify({ bootMs, results, agentCreated, events }, null, 2))
  const fails = results.filter((r) => r.result === 'FAIL').length
  console.log(`PDT-SUMMARY total=${results.length} pass=${results.length - fails} fail=${fails}`)
  // best-effort disposal; fakes keep running in their own process
  setTimeout(() => process.exit(fails === 0 ? 0 : 2), 1500)
}
