// PDT e2e boot 探针：验证真实 profile 组合（app-boot 同 `dsh --profile` 路径）能否装配 settle。
import { register } from 'node:module'
import { mkdirSync, writeFileSync, symlinkSync, existsSync, rmSync } from 'node:fs'
import { join, dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const RUNTIME = '/tmp/pdt-qq-e2e'
process.env.DSH_HOME = RUNTIME
process.env.DSH_TELEMETRY_DISABLED = '1'
process.env.PDT_FAKE_API_KEY = 'sk-pdt-fake'
mkdirSync(`${RUNTIME}/evidence`, { recursive: true })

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

process.on('unhandledRejection', (e) => console.error('UNHANDLED', e))
process.on('uncaughtException', (e) => console.error('UNCAUGHT', e))

mkdirSync(`${RUNTIME}/data/fateironist-dsh/conf`, { recursive: true })
writeFileSync(`${RUNTIME}/data/fateironist-dsh/conf/conf.yml`, `
qqBot:
  appId: 'pdt-app'
  appSecret: 'pdt-secret'
  localize:
    enabled: true
    maxFileMb: 100
    retentionDays: 7
  whitelist:
    private: []
    group: []
  gate:
    requireMentionInGroup: false
    ignoreOtherMentions: false
companionBot:
  subscription:
    preset: companion-bot
    sessionId: ''
    buffer:
      size: 10
      timeoutMs: 1000
    model:
      provider: 'pdt-fake'
      model: 'pdt-fake-model'
  agent-base:
    permission:
      approval: never
      sandbox: danger-full-access
`)

const BUNDLES = [
  ['@deepseek-ai/dsh-base', `${HARNESS}/packages/bundle/base`],
  ['@deepseek-ai/dsh-web-app', `${HARNESS}/packages/bundle/web-app`],
  ['@fateironist/dsh-base', `${PLUGINS}/dsh-base`],
  ['@fateironist/dsh-companion-bot', `${PLUGINS}/dsh-companion-bot`],
  ['@fateironist/dsh-event-center', `${PLUGINS}/dsh-event-center`],
  ['@fateironist/dsh-qq-bot', `${QQBOT}`],
  ['@fateironist/dsh-qq-napcat', `${PLUGINS}/dsh-qq-napcat`, true],
  ['@fateironist/dsh-folotoy-passport', `${PLUGINS}/dsh-folotoy-passport`, true],
]
const PROFILE_DIR = `${RUNTIME}/profiles/web`
rmSync(`${RUNTIME}/profiles`, { recursive: true, force: true })
mkdirSync(PROFILE_DIR, { recursive: true })

// 真实安装形态：profile/node_modules 下按包名放置已构建包（符号链接等价 pnpm 的 store 链接形态）
const NM = `${PROFILE_DIR}/node_modules`
for (const [name, dir] of BUNDLES) {
  const dest = join(NM, name)
  mkdirSync(dirname(dest), { recursive: true })
  symlinkSync(dir, dest, 'dir')
}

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

const bootStart = Date.now()
const ctx = await boot('dsh', join(profile.dir, 'cordis.yml'), readProfilePatches('dsh', profileContext, profile), async (hostCtx) => {
  hostCtx.provide('profileContext', profileContext)
  hostCtx.provide(DSH_LAUNCH_ENVIRONMENT_KEY, launchEnv)
  await hostCtx.plugin(PluginPackages, { resolution })
  provideCmdline(hostCtx, { args: [], exit: (code) => console.log('PDT-CMDLINE-EXIT', code), ready: appReady.service })
})
console.log('BOOT fiberState=', ctx.fiber.state, 'bootMs=', Date.now() - bootStart)

try {
  const loader = ctx.loader
  const entries = typeof loader.entries === 'function' ? [...loader.entries()] : []
  for (const id of ['qq-bot', 'preset-companion-bot', 'event-center', 'base', 'llm-pi-ai']) {
    const e = entries.find((x) => (x.options?.id ?? x.id) === id)
    console.log('ROW', id, e ? `state=${e.fiber?.state}` : 'MISSING')
  }
} catch (e) { console.error('loader-inspect-failed', e) }

const bots = globalThis.__PDT_QQBOT__?.bots ?? []
console.log('QQBOTS', bots.length, 'middlewares=', bots[0]?.getMiddlewares?.().length)
await ctx.fiber.dispose().catch((e) => console.error('dispose', e))
setTimeout(() => process.exit(0), 300)
