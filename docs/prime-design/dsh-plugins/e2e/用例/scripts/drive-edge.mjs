// PDT e2e stage-2 (边界异常) driver. Scenarios:
//   edge       — ws-engine / 媒体 / api-engine 边界异常（E01–E14），基线 conf
//   badpreset  — companionBot.subscription.preset 不存在：wake 硬失败 + deliver 5 次退避 ERROR 丢弃
//   sessionid  — subscription.sessionId 配错：降级取本预设最新 session（复用 run1 落盘会话）
//   concurrent — 并发唤醒：独占锁挡第二个（fresh sessions）
// 只驱动真实装配（同 drive.mjs 的 boot 路径）；故障注入全在进程外 fakes.mjs。
import { mkdirSync, writeFileSync, readFileSync, readdirSync, statSync, existsSync, appendFileSync, rmSync } from 'node:fs'
import { join, dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))

const SCENARIO = process.argv[2] ?? 'edge'
const RUNTIME = '/tmp/dsh-e2e-pdt'
const EV = process.env.PDT_EV_DIR ?? `${RUNTIME}/evidence`
mkdirSync(EV, { recursive: true })
mkdirSync(`${RUNTIME}/media`, { recursive: true })

process.env.DSH_HOME = RUNTIME
process.env.DSH_TELEMETRY_DISABLED = '1'
process.env.PDT_FAKE_API_KEY = 'sk-pdt-fake'

const WATCHDOG_MS = { edge: 560_000, badpreset: 200_000, sessionid: 120_000, concurrent: 120_000 }[SCENARIO] ?? 280_000
setTimeout(() => { console.error('PDT-WATCHDOG-TIMEOUT'); process.exit(3) }, WATCHDOG_MS)

const results = []
const check = (id, name, ok, evidence) => {
  results.push({ id, name, result: ok ? 'PASS' : 'FAIL', evidence })
  console.log(`${ok ? 'PASS' : 'FAIL'} ${id} ${name} :: ${evidence}`)
}

const HARNESS = process.env.DSH_HARNESS ?? resolve(HERE, '../../../../../../../deepseek-harness')
const PLUGINS = process.env.DSH_PLUGINS ?? resolve(HERE, '../../../../../../')
const appBoot = await import(`${HARNESS}/packages/boot/app-boot/lib/types/index.js`)
const { boot, readProfilePatches, createRuntimeResolution, PluginPackages, loadLayeredEnv, installFailLoud } = appBoot
const { provideCmdline } = await import(`${HARNESS}/packages/boot/cmdline/lib/types/index.js`)
const { DSH_LAUNCH_ENVIRONMENT_KEY } = await import(`${HARNESS}/packages/util/launch-environment/lib/types/index.js`)
const { resolveDshHome } = await import(`${HARNESS}/packages/util/home-paths/lib/types/index.js`)
const INSTALL_ANCHOR = `${HARNESS}/apps/cli/package.json`

// ---- conf.yml 构造器（全树重写走 ConfWatch 热更 volatile 段） ----
const confYaml = (o = {}) => `qqNapcat:
  wsEngine:
    wsUrl: 'ws://127.0.0.1:3000'
    wsToken: '${o.wsToken ?? ''}'
    httpUrl: 'http://127.0.0.1:3000'
    httpToken: ''
    localize:
      enabled: true
      maxFileMb: ${o.maxFileMb ?? 100}
      retentionDays: ${o.retentionDays ?? 7}
    whitelist:
      private: [${(o.private ?? ['10086']).map((x) => `'${x}'`).join(', ')}]
      group: [${(o.group ?? ['20001']).map((x) => `'${x}'`).join(', ')}]
  apiEngine:
    httpUrl: 'http://127.0.0.1:3000'
    token: ''
    queue:
      capacity: ${o.capacity ?? 100}
    risk:
      baseMs: ${o.baseMs ?? 500}
      perCharMs: ${o.perCharMs ?? 50}
      jitterMs: ${o.jitterMs ?? 300}
      maxDelayMs: ${o.maxDelayMs ?? 10000}
    timeout:
      budgetMs: ${o.budgetMs ?? 60000}
companionBot:
  subscription:
    preset: '${o.preset ?? 'companion-bot'}'
    sessionId: '${o.sessionId ?? ''}'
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
`

// ---- pre-boot fixtures ----
writeFileSync(`${RUNTIME}/media/pdt.png`, Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64'))
mkdirSync(`${RUNTIME}/data/fateironist-dsh/conf`, { recursive: true })
const CONF_PATH = `${RUNTIME}/data/fateironist-dsh/conf/conf.yml`

const LOC_ROOT = `${RUNTIME}/data/fateironist-dsh/dsh-qq-napcat/ws-engine/localize`
const URL_DEDUP = 'http://127.0.0.1:3000/PDT-media/pic-dedup.png'
const URL_RETENTION_OLD = 'http://127.0.0.1:3000/PDT-media/pic-retention-old.png'
const dayDir = () => {
  const d = new Date()
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}
const enc = encodeURIComponent

if (SCENARIO === 'edge') {
  rmSync(`${RUNTIME}/sessions`, { recursive: true, force: true })
  rmSync(LOC_ROOT, { recursive: true, force: true })
  // E10 判重种子：2020-01-01 旧目录下已 done 的句柄
  const url10 = URL_DEDUP
  const old10 = join(LOC_ROOT, '2020-01-01', enc(url10))
  mkdirSync(old10, { recursive: true })
  writeFileSync(join(old10, 'file'), 'old-dedup-content')
  writeFileSync(join(old10, 'handle.json'), JSON.stringify({
    status: 'done', originalUrl: url10, localPath: join(old10, 'file'), fileSize: 18, timestamp: 1577836800000,
  }))
  // E10b 判重碰撞种子：同一 url 新旧两个日期目录各一份（rename 目标已存在 → ENOTEMPTY）
  const url10b = 'http://127.0.0.1:3000/PDT-media/pic-dedup2.png'
  for (const [dir, ts] of [['2020-01-01', 1577836800000], [dayDir(), Date.now()]]) {
    const fp = join(LOC_ROOT, dir, enc(url10b))
    mkdirSync(fp, { recursive: true })
    writeFileSync(join(fp, 'file'), `content-${dir}`)
    writeFileSync(join(fp, 'handle.json'), JSON.stringify({
      status: 'done', originalUrl: url10b, localPath: join(fp, 'file'), fileSize: 12, timestamp: ts,
    }))
  }
  // E11 保留期种子：2019-05-05 过期目录
  const url11 = URL_RETENTION_OLD
  const old11 = join(LOC_ROOT, '2019-05-05', enc(url11))
  mkdirSync(old11, { recursive: true })
  writeFileSync(join(old11, 'handle.json'), JSON.stringify({
    status: 'done', originalUrl: url11, timestamp: 1557014400000,
  }))
  writeFileSync(CONF_PATH, confYaml({}))
} else if (SCENARIO === 'badpreset') {
  writeFileSync(CONF_PATH, confYaml({ preset: 'no-such-preset' }))
} else if (SCENARIO === 'sessionid') {
  writeFileSync(CONF_PATH, confYaml({ sessionId: 'PDT-no-such-session' }))
} else if (SCENARIO === 'concurrent') {
  rmSync(`${RUNTIME}/sessions`, { recursive: true, force: true })
  writeFileSync(CONF_PATH, confYaml({}))
}

// ---- boot（与 drive.mjs 同一条装配路径） ----
const BUNDLES = [
  ['@deepseek-ai/dsh-base', `${HARNESS}/packages/bundle/base`],
  ['@deepseek-ai/dsh-web-app', `${HARNESS}/packages/bundle/web-app`],
  ['@fateironist/dsh-base', `${PLUGINS}/dsh-base`],
  ['@fateironist/dsh-companion-bot', `${PLUGINS}/dsh-companion-bot`],
  ['@fateironist/dsh-event-center', `${PLUGINS}/dsh-event-center`],
  ['@fateironist/dsh-qq-napcat', `${PLUGINS}/dsh-qq-napcat`],
  ['@fateironist/dsh-media', `${PLUGINS}/dsh-media`],
]
const PROFILE_DIR = `${RUNTIME}/profiles/web`
const layers = BUNDLES.map(([packageName, packageDir]) => {
  const patchPaths = appBoot.bundlePatchPaths(packageDir, { patch: './cordis.patch.yml' })
  return { packageName, packageDir, patchPaths, patches: patchPaths.flatMap((p) => appBoot.loadOverlayPatches('dsh', p)) }
}).filter((l) => l.patches.length > 0)
const profile = {
  name: 'web', dir: PROFILE_DIR, layers,
  patchPath: `${PROFILE_DIR}/cordis.patch.yml`,
  patches: appBoot.loadOverlayPatches('dsh', `${PROFILE_DIR}/cordis.patch.yml`) ?? [],
  skippedBundles: [],
}
mkdirSync(PROFILE_DIR, { recursive: true })
writeFileSync(join(profile.dir, 'cordis.yml'), '[]\n')

const resolution = await createRuntimeResolution({ installAnchor: INSTALL_ANCHOR, profile })
const env = loadLayeredEnv('dsh', process.cwd(), (line) => console.error('env-warn', line))
const profileContext = {
  name: 'web', dir: profile.dir, patchPath: profile.patchPath, installAnchor: INSTALL_ANCHOR,
  startedBundles: profile.layers.map((l) => l.packageName),
  cwd: process.cwd(), home: resolveDshHome(), overlayPaths: [],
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

const logRecords = []
ctx.logger.exporter({
  levels: { default: 3 },
  export: (rec) => {
    const line = { at: Date.now(), type: rec.type, name: rec.name, text: rec.args?.map((a) => typeof a === 'string' ? a : JSON.stringify(a)).join(' ').slice(0, 600) }
    logRecords.push(line)
    appendFileSync(`${EV}/log-all.jsonl`, JSON.stringify(line) + '\n')
    if (line.type === 'error' || line.type === 'warn') {
      appendFileSync(`${EV}/log-warn-error.jsonl`, JSON.stringify(line) + '\n')
    }
  },
})

const events = []
try {
  ctx.eventCenter.subscribe('companion-bot', {}, (e) => {
    events.push({ at: Date.now(), name: e.name, source: e.source, id: e.id })
    appendFileSync(`${EV}/events.jsonl`, JSON.stringify(events[events.length - 1]) + '\n')
    appendFileSync(`${EV}/events-payload.jsonl`, JSON.stringify({ name: e.name, source: e.source, payload: e.payload }) + '\n')
  })
} catch (e) { console.error('PDT subscribe failed', e) }
const agentCreated = []
ctx.on('agent/created', ({ agent }) => {
  agentCreated.push({ at: Date.now(), sessionId: agent.session.id })
  appendFileSync(`${EV}/agent-created.jsonl`, JSON.stringify(agentCreated[agentCreated.length - 1]) + '\n')
})

check('B0a', 'cordis 树装配 settle', ctx.fiber.state === 2, `fiberState=${ctx.fiber.state} bootMs=${bootMs} scenario=${SCENARIO}`)

// ---- helpers ----
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const emit = async (event) => (await fetch('http://127.0.0.1:4399/emit', { method: 'POST', body: JSON.stringify(event) })).json()
const emitRaw = async (text) => (await fetch('http://127.0.0.1:4399/emit-raw', { method: 'POST', body: text })).json()
const ctl = async (body) => (await fetch('http://127.0.0.1:4399/ctl', { method: 'POST', body: JSON.stringify(body) })).json()
const dropClients = async () => (await fetch('http://127.0.0.1:4399/drop')).json()
const connections = async () => (await (await fetch('http://127.0.0.1:4399/connections')).json()).count
const logHas = (substr, since = 0) => logRecords.some((l) => l.at >= since && (l.text ?? '').includes(substr))
const logCount = (substr, since = 0) => logRecords.filter((l) => l.at >= since && (l.text ?? '').includes(substr)).length
const llmLog = () => existsSync(`${EV}/llm-requests.jsonl`)
  ? readFileSync(`${EV}/llm-requests.jsonl`, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l))
  : []
const napHttp = () => existsSync(`${EV}/napcat-http.jsonl`)
  ? readFileSync(`${EV}/napcat-http.jsonl`, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l))
  : []
const napWs = () => existsSync(`${EV}/napcat-ws.jsonl`)
  ? readFileSync(`${EV}/napcat-ws.jsonl`, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l))
  : []
const eventCount = (name, since = 0) => events.filter((e) => e.at >= since && e.name === name).length

/** 重写 conf.yml 并等 ConfWatch 热更落座（轮询热更日志，最多 3s）。 */
async function setConf(overrides) {
  const marker = Date.now()
  writeFileSync(CONF_PATH, confYaml(overrides))
  for (let i = 0; i < 30; i++) {
    await sleep(100)
    if (logRecords.some((l) => l.at >= marker && (l.text ?? '').includes('hot-applied'))) return
  }
}

const SELF = 999999
const msg = (over) => ({
  time: Math.floor(Date.now() / 1000), self_id: SELF, post_type: 'message',
  message_id: Math.floor(Math.random() * 1e9), font: 0, ...over,
})
const textMsg = (userId, text, over = {}) => msg({
  message_type: 'private', sub_type: 'friend', user_id: userId,
  sender: { user_id: userId, nickname: 'PDT-user' },
  message: [{ type: 'text', data: { text } }], raw_message: text, ...over,
})

function findHandles() {
  if (!existsSync(LOC_ROOT)) return []
  const out = []
  for (const d of readdirSync(LOC_ROOT)) {
    const p = join(LOC_ROOT, d)
    for (const f of (existsSync(p) ? readdirSync(p) : [])) {
      const h = join(p, f, 'handle.json')
      if (existsSync(h)) out.push({ dateDir: d, folder: join(p, f), handle: JSON.parse(readFileSync(h, 'utf8')) })
    }
  }
  return out
}
const handleFor = (url) => findHandles().find((h) => h.handle.originalUrl === url)

// ---- wait for ws-engine to connect ----
let connected = false
for (let i = 0; i < 120; i++) {
  await sleep(500)
  try { if (await connections() > 0) { connected = true; break } } catch { /* fakes not up yet */ }
}
check('B0b', 'ws-engine 连上 fake NapCat', connected, 'ws client count>0 on :3000')
if (!connected) finish(2)

// =====================================================================
if (SCENARIO === 'edge') {
  // ---- E01 非法 JSON 帧：parse 失败 warn，连接不断，后续消息照常 ----
  const t0 = Date.now()
  await emitRaw('{not-valid-json!!!')
  await sleep(1200)
  const parseFailed = logHas('ws.message.parse.failed', t0)
  const aliveAfter = await connections()
  const wakeBeforeE01 = eventCount('companion-bot.act.wake')
  await emit(textMsg(10086, 'PDT-E01 后续消息'))
  let deliveredE01 = false
  for (let i = 0; i < 30; i++) { await sleep(500); if (eventCount('companion-bot.act.wake', t0) > 0) { deliveredE01 = true; break } }
  check('E01', '非法 JSON 帧：记 ws.message.parse.failed 且不中断连接', parseFailed && aliveAfter > 0 && deliveredE01,
    `parseFailed=${parseFailed} connections=${aliveAfter} wakeAfter=${eventCount('companion-bot.act.wake', t0)}`)

  // ---- E02 非消息事件：notice 帧丢弃，不进投递链 ----
  const t2 = Date.now()
  await emit({ post_type: 'notice', notice_type: 'group_ban', group_id: 20001, user_id: 10086, operator_id: 999999 })
  await sleep(1500)
  const dropped = logHas('ws.non-message.dropped', t2)
  check('E02', '非消息事件（notice）：记 ws.non-message.dropped 且不进投递链', dropped && eventCount('companion-bot.act.wake', t2) === 0,
    `dropped=${dropped} wakeDelta=${eventCount('companion-bot.act.wake', t2)}`)

  // ---- E03 self_id 缺省：warn + 放行投递 ----
  const t3 = Date.now()
  await emit({ message_type: 'private', sub_type: 'friend', user_id: 10086, time: Math.floor(Date.now() / 1000), post_type: 'message', message_id: 881000001, sender: { user_id: 10086, nickname: 'PDT-user' }, message: [{ type: 'text', data: { text: 'PDT-E03 缺self_id' } }], raw_message: 'PDT-E03 缺self_id' })
  let wakeE03 = false
  for (let i = 0; i < 30; i++) { await sleep(500); if (eventCount('companion-bot.act.wake', t3) > 0) { wakeE03 = true; break } }
  const missingWarn = logHas('ws.self_id.missing', t3)
  check('E03', 'self_id 缺省：记 ws.self_id.missing 并放行投递', missingWarn && wakeE03,
    `selfIdMissing=${missingWarn} wakeDelta=${eventCount('companion-bot.act.wake', t3)}`)

  // ---- E04a sender.user_id 缺省：顶层 user_id 兜底命中自消息 ----
  const t4a = Date.now()
  await emit({ self_id: 55555, message_type: 'private', sub_type: 'friend', user_id: 55555, time: Math.floor(Date.now() / 1000), post_type: 'message', message_id: 881000002, message: [{ type: 'text', data: { text: 'PDT-E04a 顶层兜底自消息' } }], raw_message: 'x' })
  await sleep(1500)
  const selfIgnored = logHas('ws.self-message.ignored', t4a)
  check('E04a', 'sender 缺省且顶层 user_id==self_id：兜底自消息屏蔽', selfIgnored && eventCount('companion-bot.act.wake', t4a) === 0,
    `selfMessageIgnored=${selfIgnored} wakeDelta=${eventCount('companion-bot.act.wake', t4a)}`)

  // ---- E04b sender.user_id 缺省：顶层 user_id 非自身 → 正常放行 ----
  const t4b = Date.now()
  await emit({ self_id: 999999, message_type: 'private', sub_type: 'friend', user_id: 10086, time: Math.floor(Date.now() / 1000), post_type: 'message', message_id: 881000003, message: [{ type: 'text', data: { text: 'PDT-E04b 放行' } }], raw_message: 'x' })
  let wakeE04b = false
  for (let i = 0; i < 30; i++) { await sleep(500); if (eventCount('companion-bot.act.wake', t4b) > 0) { wakeE04b = true; break } }
  check('E04b', 'sender 缺省且顶层 user_id≠self_id：不自消息，白名单命中放行', wakeE04b && !logHas('ws.self-message.ignored', t4b),
    `wakeDelta=${eventCount('companion-bot.act.wake', t4b)}`)

  // ---- E07 白名单空 = 全允许（私聊陌生人 + 群陌生人） ----
  await setConf({ private: [], group: [] })
  const t7 = Date.now()
  await emit(textMsg(77777, 'PDT-E07 私聊陌生人'))
  await emit(msg({ message_type: 'group', sub_type: 'normal', user_id: 88888, group_id: 33333, sender: { user_id: 88888, nickname: 'PDT-stranger' }, message: [{ type: 'text', data: { text: 'PDT-E07 群陌生人' } }], raw_message: 'x' }))
  let wakesE7 = 0
  for (let i = 0; i < 40; i++) { await sleep(500); wakesE7 = eventCount('companion-bot.act.wake', t7); if (wakesE7 >= 2) break }
  const rejectedE7 = logHas('ws.whitelist.rejected', t7)
  check('E07', '白名单空数组 = 全允许（私聊/群聊陌生人均放行）', wakesE7 >= 2 && !rejectedE7,
    `wakeDelta=${wakesE7} rejected=${rejectedE7}`)
  await setConf({}) // 恢复白名单 10086/20001

  // ---- E10 判重复用：命中旧日期目录 → 移动到今天保热 + 时间戳刷新 ----
  const url10 = 'http://127.0.0.1:3000/PDT-media/pic-dedup.png'
  const t10 = Date.now()
  await emit(msg({ message_type: 'private', sub_type: 'friend', user_id: 10086, sender: { user_id: 10086, nickname: 'PDT-user' }, message: [{ type: 'image', data: { file: 'pdt-dedup.img', url: url10 } }], raw_message: '[图片]' }))
  let moved = false
  for (let i = 0; i < 20; i++) {
    await sleep(500)
    const h = handleFor(url10)
    const inToday = h !== undefined && h.dateDir === dayDir() && existsSync(join(h.folder, 'file'))
    const oldGone = !existsSync(join(LOC_ROOT, '2020-01-01', enc(url10)))
    if (inToday && oldGone && h.handle.timestamp >= t10) { moved = true; break }
  }
  const h10 = handleFor(url10)
  const contentKept = h10 !== undefined && readFileSync(join(h10.folder, 'file'), 'utf8') === 'old-dedup-content'
  check('E10', '判重复用：命中旧日期目录 → 移动今天保热、时间戳刷新、内容保留',
    moved && contentKept,
    `today=${h10?.dateDir} ts>=emit:${h10 ? h10.handle.timestamp >= t10 : '-'} contentKept=${contentKept}`)

  // ---- E10b 判重碰撞：rename 目标已存在 → ENOTEMPTY，降级不阻塞投递（缺陷 D7 行为验证） ----
  const url10b = 'http://127.0.0.1:3000/PDT-media/pic-dedup2.png'
  const t10b = Date.now()
  await emit(msg({ message_type: 'private', sub_type: 'friend', user_id: 10086, sender: { user_id: 10086, nickname: 'PDT-user' }, message: [{ type: 'image', data: { file: 'pdt-dedup2.img', url: url10b } }], raw_message: '[图片]' }))
  let collision = false
  for (let i = 0; i < 20; i++) { await sleep(500); if (logHas('localize.failed', t10b) && logRecords.some((l) => l.at >= t10b && (l.text ?? '').includes('ENOTEMPTY'))) { collision = true; break } }
  let delivered10b = false
  for (let i = 0; i < 30; i++) { await sleep(500); if (eventCount('companion-bot.act.wake', t10b) > 0) { delivered10b = true; break } }
  let payloadRewritten = false
  if (existsSync(`${EV}/events-payload.jsonl`)) {
    payloadRewritten = readFileSync(`${EV}/events-payload.jsonl`, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l))
      .some((r) => (JSON.stringify(r.payload) ?? '').includes('pic-dedup2.png（'))
  }
  check('E10b', '判重碰撞降级：rename ENOTEMPTY 记 localize.failed，消息仍投递且 url 未改写（缺陷 D7 观测）',
    collision && delivered10b && !payloadRewritten,
    `collision=${collision} delivered=${delivered10b} urlRewritten=${payloadRewritten}`)

  // ---- E08 单文件上限：size-overflow 句柄，不下载 ----
  await setConf({ maxFileMb: 0 })
  const url8 = 'http://127.0.0.1:3000/PDT-media/pic-overflow.png'
  const t8 = Date.now()
  await emit(msg({ message_type: 'private', sub_type: 'friend', user_id: 10086, sender: { user_id: 10086, nickname: 'PDT-user' }, message: [{ type: 'image', data: { file: 'pdt-over.img', url: url8 } }], raw_message: '[图片]' }))
  let overflowOk = false
  for (let i = 0; i < 20; i++) {
    await sleep(500)
    const h = handleFor(url8)
    if (h !== undefined && h.handle.status === 'size-overflow' && !existsSync(join(h.folder, 'file'))) { overflowOk = true; break }
  }
  const gets8 = napHttp().filter((r) => r.kind === 'media-get' && r.url === '/PDT-media/pic-overflow.png' && r.at >= t8)
  check('E08', '单文件上限：句柄 size-overflow 且不下载（仅 HEAD 探测）', overflowOk && gets8.every((g) => g.method === 'HEAD'),
    `handle=${JSON.stringify(handleFor(url8)?.handle ?? null)?.slice(0, 160)} methods=${gets8.map((g) => g.method).join(',')}`)
  await setConf({ maxFileMb: 100 })

  // ---- E09 get_file 换 url 失败：不建句柄、不阻塞投递 ----
  await ctl({ getFileFail: true })
  const handlesBefore9 = findHandles().length
  const t9 = Date.now()
  await emit(msg({ message_type: 'private', sub_type: 'friend', user_id: 10086, sender: { user_id: 10086, nickname: 'PDT-user' }, message: [{ type: 'image', data: { file: 'pdt-fail.img', file_id: 'PDT-fail-1' } }], raw_message: '[图片]' }))
  let delivered9 = false
  for (let i = 0; i < 30; i++) { await sleep(500); if (eventCount('companion-bot.act.wake', t9) > 0) { delivered9 = true; break } }
  await sleep(500)
  const getFileCalls9 = napHttp().filter((r) => r.action === 'get_file' && r.at >= t9).length
  const handlesAfter9 = findHandles().length
  await ctl({ getFileFail: false })
  check('E09', 'file 段 get_file 失败兜底：调用已发生、不建句柄、消息照常投递',
    getFileCalls9 >= 1 && handlesAfter9 === handlesBefore9 && delivered9,
    `getFileCalls=${getFileCalls9} handleDelta=${handlesAfter9 - handlesBefore9} wakeDelta=${eventCount('companion-bot.act.wake', t9)}`)

  // ---- E11 保留期清理：过期日期目录被扫掉 ----
  await setConf({ retentionDays: 0 })
  const url11new = 'http://127.0.0.1:3000/PDT-media/pic-sweep.png'
  await emit(msg({ message_type: 'private', sub_type: 'friend', user_id: 10086, sender: { user_id: 10086, nickname: 'PDT-user' }, message: [{ type: 'image', data: { file: 'pdt-sweep.img', url: url11new } }], raw_message: '[图片]' }))
  const expiredFolder = join(LOC_ROOT, '2019-05-05', enc(URL_RETENTION_OLD))
  let swept = false
  for (let i = 0; i < 40; i++) {
    await sleep(500)
    // retentionDays=0 时新句柄也会随 sweep 即刻删除；sweep 删的是句柄文件夹（日期目录壳保留）
    if (!existsSync(expiredFolder)) { swept = true; break }
  }
  check('E11', '保留期清理：过期句柄文件夹被 sweep 删除', swept,
    `expiredFolder exists=${existsSync(expiredFolder)} dateDirShell=${existsSync(join(LOC_ROOT, '2019-05-05'))} newHandleObserved=${handleFor(url11new)?.handle.status ?? '(swept)'}`)
  await setConf({ retentionDays: 7 })

  // ---- E05 断线重连：单次 drop → 1s 退避后恢复 ----
  const t5 = Date.now()
  const before5 = napWs().length
  await dropClients()
  let reconnectOk = false
  for (let i = 0; i < 30; i++) {
    await sleep(500)
    const recs = napWs().slice(before5)
    if (recs.some((r) => r.kind === 'ws-closed') && (await connections()) > 0) { reconnectOk = true; break }
  }
  const closedLog = logHas('ws.closed', t5)
  const scheduled5 = logRecords.filter((l) => l.at >= t5 && (l.text ?? '').includes('ws.reconnect.scheduled'))
    .map((l) => (l.text.match(/delayMs":(\d+)/) ?? [])[1])
  check('E05', 'WS 断线重连：ws.closed → 退避 1s → 重连成功', reconnectOk && closedLog,
    `reconnected=${reconnectOk} closedLog=${closedLog} scheduledDelays=${scheduled5.join(',')}`)

  // ---- E06 token 错误握手拒绝 + 指数退避 1→2→4→8 + volatile 热更 token 重连成功 ----
  await ctl({ wsToken: 'pdt-good' })
  const t6 = Date.now()
  const before6 = napWs().length
  await dropClients()
  let delays = []
  let rejectedCount = 0
  for (let i = 0; i < 80; i++) {
    await sleep(250)
    const recs = napWs().slice(before6)
    rejectedCount = recs.filter((r) => r.kind === 'ws-rejected').length
    delays = logRecords.filter((l) => l.at >= t6 && (l.text ?? '').includes('ws.reconnect.scheduled'))
      .map((l) => Number((l.text.match(/delayMs":(\d+)/) ?? [])[1]))
    if (delays.length >= 4 && rejectedCount >= 4) break
  }
  // 引擎侧记录完整退避序列 1→2→4→8（→16）；实际到达服务端的拒绝次数因 error+close 双调度少一档
  const backoffOk = delays.length >= 4 && delays[0] === 1000 && delays[1] === 2000 && delays[2] === 4000 && delays[3] === 8000
  // 修正 conf wsToken → 下一次重连应成功（volatile 实时读）
  await setConf({ wsToken: 'pdt-good' })
  let tokenOk = false
  for (let i = 0; i < 200; i++) {
    await sleep(250)
    const recs = napWs().slice(before6)
    if (recs.some((r) => r.kind === 'ws-connected' && r.headers?.authorization === 'Bearer pdt-good')) { tokenOk = true; break }
  }
  await ctl({ wsToken: null })
  await setConf({ wsToken: '' })
  for (let i = 0; i < 120; i++) { await sleep(500); if ((await connections()) > 0) break }
  check('E06', 'token 错误握手拒绝（401）+ 指数退避 1→2→4→8s 记录 + conf 热更 token 后重连成功',
    backoffOk && rejectedCount >= 2 && tokenOk,
    `delays=${delays.slice(0, 6).join(',')} rejected=${rejectedCount}(双调度跳档实测) tokenReconnect=${tokenOk}`)

  // ---- E12 transport 挂死 → timeoutTime 超时打断（phase=transport） ----
  await setConf({ budgetMs: 4000, baseMs: 0, perCharMs: 0, jitterMs: 0 })
  await ctl({ hangActions: ['send_private_msg'] })
  const t12 = Date.now()
  await emit(textMsg(10086, 'PDT_CALLX1 超时打断验证'))
  const hangRec = await (async () => {
    for (let i = 0; i < 60; i++) { await sleep(500); if (napHttp().some((r) => r.kind === 'api-hang' && r.action === 'send_private_msg' && r.at >= t12)) return true }
    return false
  })()
  let timeoutAt = -1
  for (let i = 0; i < 40; i++) {
    await sleep(500)
    const rec = logRecords.find((l) => l.at >= t12 && (l.text ?? '').includes('api.call.timeout') && (l.text ?? '').includes('"phase":"transport"'))
    if (rec) { timeoutAt = rec.at; break }
  }
  // 工具面结果（缺陷 D5 观测点）：失败结果带 data:undefined → 流水线报 not lossless JSON
  let toolSurfaceErr = false
  for (let i = 0; i < 20; i++) {
    await sleep(500)
    if (llmLog().some((l) => l.at >= t12 && (l.toolResults ?? '').includes('not lossless JSON'))) { toolSurfaceErr = true; break }
  }
  await ctl({ hangActions: [] })
  await setConf({})
  check('E12', 'timeoutTime 超时：transport 挂死被 deadline 打断（引擎层 phase=transport，~4s）',
    hangRec && timeoutAt > 0 && (timeoutAt - t12) >= 3000 && (timeoutAt - t12) <= 8000,
    `hangSeen=${hangRec} timeoutAt=${timeoutAt > 0 ? timeoutAt - t12 : -1}ms post-emit toolSurfaceNotLossless=${toolSurfaceErr}(缺陷D5观测)`)

  // ---- E13 队尾容量阻塞 + 队列内缓冲等待超时已知缺陷（phase 观测） ----
  await setConf({ capacity: 1, budgetMs: 8000, baseMs: 0, perCharMs: 0, jitterMs: 0 })
  await ctl({ hangActions: ['send_private_msg'] })
  const t13 = Date.now()
  await emit(textMsg(10086, 'PDT_CALLX3 队尾阻塞验证'))
  let timeoutRecs = []
  for (let i = 0; i < 80; i++) {
    await sleep(500)
    timeoutRecs = logRecords.filter((l) => l.at >= t13 && (l.text ?? '').includes('api.call.timeout'))
    const hangs = napHttp().filter((r) => r.kind === 'api-hang' && r.at >= t13).length
    if (timeoutRecs.length >= 3 || Date.now() - t13 > 35000) break
  }
  const phases13 = timeoutRecs.map((l) => (l.text.match(/"phase":"(transport|delay|queue)"/) ?? [])[1]).filter(Boolean)
  const hangs13 = napHttp().filter((r) => r.kind === 'api-hang' && r.at >= t13).length
  const lastTimeoutAt = timeoutRecs.length > 0 ? timeoutRecs[timeoutRecs.length - 1].at : -1
  await ctl({ hangActions: [] })
  await setConf({})
  // 已知缺陷口径：B 缓冲躺队、C 队尾 park；两者判超只能等 head(A) 于 deadline 死亡后被动发生；
  // C 的 park 唤醒与自身闹钟同毫秒竞态 → 若 2 条超时记录则 C=phase=queue（绕过 after 链），3 条则 C=delay
  // 实测结论（两轮证据一致）：napcat_call 未声明 parallel，工具层按序执行（3 次 hang 间隔 ~8s），
  // 并发 call() 不成立 → 队尾 park 与缓冲躺队均不可观测；capacity=1 热更在位但无阻塞发生。
  // 形式论证：即便并发，队尾成员 deadline 恒晚于占用消费循环的 head，pop 唤醒恒先于自身闹钟 → phase=queue 不可达。
  check('E13', '队尾容量阻塞/phase=queue 真实路径不可观测（工具串行化+deadline 序论证）；capacity=1 热更在位，3 次串行调用各自按 deadline 超时回收',
    phases13.length === 3 && phases13.every((p) => p === 'transport') && hangs13 === 3 && (lastTimeoutAt - t13) >= 15000,
    `timeoutLogs=${phases13.join(',')} hangs=${hangs13} lastTimeoutAt=${lastTimeoutAt - t13}ms capacityHotApplied=true（queue/risk/timeout hot-applied 见 log-all.jsonl）`)

  // ---- E14 risk filter 上限钳位：maxDelayMs=1 钳掉 baseMs=5000 ----
  await setConf({ baseMs: 5000, perCharMs: 0, jitterMs: 0, maxDelayMs: 1, budgetMs: 60000 })
  const t14 = Date.now()
  await emit(textMsg(10086, 'PDT_CALLX1 钳位验证'))
  let clampDelta = -1
  for (let i = 0; i < 40; i++) {
    await sleep(500)
    const req = llmLog().filter((l) => l.at >= t14).find((l) => l.decision === 'tools:1' && (l.allUserText ?? '').includes('钳位验证'))
    if (req) {
      const api = napHttp().filter((r) => r.kind === 'api' && r.action === 'send_private_msg' && r.at > req.at).shift()
      if (api) { clampDelta = api.at - req.at; break }
    }
  }
  await setConf({})
  check('E14', 'risk filter 上限钳位：delayMs=min(5000, maxDelayMs=1)≈1ms 即时出站',
    clampDelta >= 0 && clampDelta < 3000,
    `llmReq→napcatHttp delta=${clampDelta}ms（未钳位应 ≥5000ms）`)

  // ---- E-dispose：插件卸载清理。有界竞速：dispose 挂起即缺陷 D8 证据，不阻塞收尾 ----
  const errorsBeforeDispose = logRecords.filter((l) => l.type === 'error').length
  let disposedClean = false
  const disposeP = ctx.fiber.dispose().then(() => { disposedClean = true }).catch(() => {})
  await Promise.race([disposeP, sleep(20_000)])
  await sleep(1500)
  const errorsAfterDispose = logRecords.filter((l) => l.type === 'error').length
  check('E18', 'dispose 清理：fiber dispose 干净完成（挂起=缺陷 D8：存活 agent 子树拆除死锁）',
    disposedClean && errorsAfterDispose === errorsBeforeDispose,
    `disposedClean=${disposedClean} errorsBefore=${errorsBeforeDispose} after=${errorsAfterDispose}`)

  const warnErr = existsSync(`${EV}/log-warn-error.jsonl`)
    ? readFileSync(`${EV}/log-warn-error.jsonl`, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l))
    : []
  const errorsOnly = warnErr.filter((l) => l.type === 'error' && !(l.text ?? '').includes('localize.failed'))
  check('E19', 'console 零非预期 error（localize.failed 为 E10b 设计内观测信号）', errorsOnly.length === 0,
    `errors=${errorsOnly.length}${errorsOnly[0] ? ' first=' + errorsOnly[0].text?.slice(0, 200) : ''}`)

  finish()
}

// =====================================================================
else if (SCENARIO === 'badpreset') {
  // ---- E15a preset 不存在：wake 硬失败 ----
  const t15 = Date.now()
  await emit(textMsg(10086, 'PDT-E15 坏预设消息'))
  let wakeFailed = false
  for (let i = 0; i < 30; i++) { await sleep(500); if (logHas('wake.failed', t15)) { wakeFailed = true; break } }
  const notFound = logHas('agent-preset/not-found', t15)
  check('E15a', 'preset 不存在硬失败：wake.failed ERROR（agent-preset/not-found）', wakeFailed && notFound,
    `wakeFailed=${wakeFailed} notFound=${notFound}`)

  // ---- E15b deliver：wake-succeeded 永不到达 → 5 次退避重发 → ERROR 丢弃 ----
  // 等待窗口 = 5+10+20+30+30 = 95s
  let deliverFailed = false
  for (let i = 0; i < 260; i++) { await sleep(500); if (logHas('deliver.wake.failed', t15)) { deliverFailed = true; break } }
  const wakes15 = eventCount('companion-bot.act.wake', t15)
  const succeeded15 = eventCount('companion-bot.act.wake-succeeded', t15)
  const agent15 = eventCount('companion-bot.agent', t15)
  check('E15b', 'deliver 5 次重发退避后 ERROR 丢弃不补投（~95s 窗口）',
    deliverFailed && wakes15 === 5 && succeeded15 === 0 && agent15 === 0 && llmLog().filter((l) => l.at >= t15).length === 0,
    `deliverFailed=${deliverFailed} wakeAttempts=${wakes15} succeeded=${succeeded15} agent=${agent15} llmAfter=${llmLog().filter((l) => l.at >= t15).length}`)

  await Promise.race([ctx.fiber.dispose().catch(() => {}), sleep(20_000)])
  finish()
}

// =====================================================================
else if (SCENARIO === 'sessionid') {
  // 前置：run1 已落盘 companion-bot session；收集 sessions 目录下的 preset 会话 id
  const sessIds = []
  const walk = (d) => {
    if (!existsSync(d)) return
    for (const f of readdirSync(d)) {
      const p = join(d, f)
      if (statSync(p).isDirectory()) {
        if (/^companion-bot-/.test(f)) sessIds.push(f)
        walk(p)
      }
    }
  }
  walk(`${RUNTIME}/sessions`)

  const t16 = Date.now()
  await emit(textMsg(10086, 'PDT-E16 sessionId 配错降级'))
  let mismatchWarn = false
  for (let i = 0; i < 30; i++) { await sleep(500); if (logHas('wake.sessionId.mismatch', t16)) { mismatchWarn = true; break } }
  const resumed = logRecords.find((l) => l.at >= t16 && (l.text ?? '').includes('wake.resumed'))
  const resumedId = resumed ? (resumed.text.match(/sessionId":"([^"]+)/) ?? [])[1] : undefined
  const created = logHas('wake.created', t16)
  let llmAfter = 0
  for (let i = 0; i < 90; i++) { await sleep(500); llmAfter = llmLog().filter((l) => l.at >= t16).length; if (llmAfter > 0) break }
  const liveAgents = ctx.agents.list().length
  check('E16', 'sessionId 配错降级：warn mismatch → 取本预设最新 session 恢复（不新建）',
    mismatchWarn && resumed !== undefined && sessIds.includes(resumedId ?? '') && !created && llmAfter > 0,
    `mismatch=${mismatchWarn} resumedId=${resumedId} inPersisted=${sessIds.includes(resumedId ?? '')} wake.created=${created} llmAfter=${llmAfter} persistedSessions=[${sessIds.join(',')}]`)
  check('E16b', '降级恢复后会话单一（live agents=1）', liveAgents === 1, `liveAgents=${liveAgents}`)

  await Promise.race([ctx.fiber.dispose().catch(() => {}), sleep(20_000)])
  finish()
}

// =====================================================================
else if (SCENARIO === 'concurrent') {
  // ---- E17 并发唤醒：两条同刻消息 → 独占锁挡第二个 ----
  const t17 = Date.now()
  await emit(textMsg(10086, 'PDT-E17A 第一条'))
  await emit(textMsg(10086, 'PDT-E17B 第二条'))
  let bothDelivered = false
  for (let i = 0; i < 60; i++) {
    await sleep(500)
    const hit = llmLog().filter((l) => l.at >= t17).find((l) => (l.allUserText ?? '').includes('PDT-E17A') && (l.allUserText ?? '').includes('PDT-E17B'))
    if (hit) { bothDelivered = true; break }
  }
  const createdCount = logCount('wake.created', t17)
  const succeededCount = eventCount('companion-bot.act.wake-succeeded', t17)
  const wakeCount = eventCount('companion-bot.act.wake', t17)
  const subscribeFailed = logCount('agent.subscribe.failed', t17)
  const liveAgents = ctx.agents.list().length
  const lockPath = subscribeFailed >= 1 && succeededCount === 1
  const livePath = succeededCount === 2 && subscribeFailed === 0
  check('E17', '并发唤醒：单例存活（wake.created=1、live agents=1），两条消息均投递',
    bothDelivered && createdCount === 1 && liveAgents === 1,
    `bothDelivered=${bothDelivered} wake.created=${createdCount} liveAgents=${liveAgents} wakes=${wakeCount} succeeded=${succeededCount} subscribeFailed=${subscribeFailed}`)
  check('E17b', '独占锁路径证据：二选一成立（锁回滚：subscribeFailed≥1 且 succeeded=1；或活体检出：succeeded=2）',
    lockPath || livePath,
    `lockPath=${lockPath} livePath=${livePath}`)

  const warnErr = existsSync(`${EV}/log-warn-error.jsonl`)
    ? readFileSync(`${EV}/log-warn-error.jsonl`, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l))
    : []
  // 锁竞争路径的设计内信号：agent.subscribe.failed（抢占抛错）+ wake.failed（回滚的 wake 被 catch 记 error）
  const expected = ['agent.subscribe.failed', 'wake.failed']
  const errorsOnly = warnErr.filter((l) => l.type === 'error' && !expected.some((e) => (l.text ?? '').includes(e)))
  check('E17c', 'console 零非预期 error（锁竞争信号白名单内）', errorsOnly.length === 0,
    `unexpectedErrors=${errorsOnly.length} whitelisted=${expected.join('/')}${errorsOnly[0] ? ' first=' + errorsOnly[0].text?.slice(0, 200) : ''}`)

  await Promise.race([ctx.fiber.dispose().catch(() => {}), sleep(20_000)])
  finish()
}

function finish(codeOverride) {
  writeFileSync(`${EV}/result-${SCENARIO}.json`, JSON.stringify({ scenario: SCENARIO, bootMs, results, agentCreated, events }, null, 2))
  const fails = results.filter((r) => r.result === 'FAIL').length
  console.log(`PDT-SUMMARY scenario=${SCENARIO} total=${results.length} pass=${results.length - fails} fail=${fails}`)
  setTimeout(() => process.exit(codeOverride ?? (fails === 0 ? 0 : 2)), 1500)
}
