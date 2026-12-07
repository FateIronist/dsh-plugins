/**
 * 唤醒链与对外 wake（subscription-prime）：
 * - wakeUp（接收侧）：wake 事件带 sessionId 时按 id 复用/新建；缺省时保留旧口径
 *   （配置 / 本预设最新 session），作为触点迁移前的过渡。
 * - 多 session：不同 session 各自排队唤醒；同一 session 串行。
 * - wake（发送侧，对外导出）：任意 root 插件可 await 的唤醒等待方法——
 *   发送 act.wake 等 result.act.wake，退避重发。
 */
import { randomUUID } from 'node:crypto'
import type { Context } from '@deepseek-ai/cordis'
import type { CreateAgentOptions } from '@deepseek-ai/dsh-agent'
// pulls in the `Context.agentPresets` declaration augmentation
import type {} from '@deepseek-ai/dsh-agent-preset-registry'
// pulls in the `Context.agentDefaultModel` declaration augmentation
import type {} from '@deepseek-ai/dsh-agent-default-model'
import { moduleLog, readLive, type LogMethods } from '@fateironist/dsh-base'
import type { CompanionBotConfig, ModelConfig } from '../conf.ts'
import type { EventCenter, EventEnvelope } from '@fateironist/dsh-event-center'

// dsh-event-center 未自带 cordis 增强，本插件消费处就近声明（subscription/index.ts 同例）
declare module '@deepseek-ai/cordis' {
  interface Context {
    eventCenter: EventCenter
  }
}

type SessionId = CreateAgentOptions['sessionId']

export interface WakeModel {
  provider: string
  model: string
}

export interface WakeOptions {
  /** 目标 session；省略时走旧口径（配置 / 最新 session），仅供触点迁移前调用方使用。 */
  sessionId?: string
  /** 仅新建/恢复时使用；优先级高于配置项 model。 */
  model?: ModelConfig
}

interface WakePayload {
  sessionId?: string
  model?: ModelConfig
}

interface LlmCatalog {
  listModels(provider: string): Promise<readonly { id: string }[]>
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function modelOf(value: unknown): ModelConfig | undefined {
  if (!isRecord(value)) return undefined
  const provider = value['provider']
  const model = value['model']
  if (typeof provider !== 'string' || provider === '') return undefined
  if (typeof model !== 'string' || model === '') return undefined
  return { provider, model }
}

function readWakePayload(payload: unknown, log: LogMethods): WakePayload {
  if (!isRecord(payload)) return {}
  let sessionId: string | undefined
  if (payload['sessionId'] !== undefined) {
    if (typeof payload['sessionId'] !== 'string' || payload['sessionId'] === '') {
      throw new Error('companion-bot: wake sessionId 必须是非空字符串')
    }
    sessionId = payload['sessionId']
  }
  let model: ModelConfig | undefined
  if (payload['model'] !== undefined) {
    model = modelOf(payload['model'])
    if (model === undefined) {
      log.warn({ event: 'wake.model.invalid-param', source: { method: 'readWakePayload' } })
    }
  }
  return {
    ...(sessionId === undefined ? {} : { sessionId }),
    ...(model === undefined ? {} : { model }),
  }
}

async function modelAvailable(ctx: Context, candidate: WakeModel, log: LogMethods): Promise<boolean> {
  const llm = ctx.get('llm') as LlmCatalog | undefined
  if (llm === undefined || typeof llm.listModels !== 'function') return true
  try {
    const models = await llm.listModels(candidate.provider)
    if (models.length === 0) return true
    return models.some((entry) => entry.id === candidate.model)
  } catch (error) {
    log.warn({
      event: 'wake.model.probe.failed',
      source: { method: 'modelAvailable' },
      provider: candidate.provider,
      model: candidate.model,
    }, error)
    return false
  }
}

/** 新建/恢复时的模型选择：wake 参数 → 配置项 → 宿主默认；无效项 warn 后降级。 */
export async function resolveWakeModel(
  ctx: Context,
  wakeModel: ModelConfig | undefined,
  configured: ModelConfig,
  currentSelection: (() => { provider?: string; model?: string } | undefined) | undefined,
  log: LogMethods,
): Promise<WakeModel | undefined> {
  const candidates: Array<{ source: 'wake' | 'config' | 'default'; model: WakeModel }> = []
  if (wakeModel !== undefined) candidates.push({ source: 'wake', model: wakeModel })
  if (configured.provider !== '' && configured.model !== '') {
    candidates.push({ source: 'config', model: configured })
  }
  const selected = currentSelection?.()
  if (selected?.provider && selected.model) {
    candidates.push({ source: 'default', model: { provider: selected.provider, model: selected.model } })
  }

  for (const candidate of candidates) {
    if (await modelAvailable(ctx, candidate.model, log)) return candidate.model
    log.warn({
      event: 'wake.model.invalid',
      source: { method: 'resolveWakeModel' },
      origin: candidate.source,
      provider: candidate.model.provider,
      model: candidate.model.model,
    })
  }
  return undefined
}

interface SessionSnapshot {
  header: { id: string; createdAt: number; agentPreset?: string }
  eventCount?: number
}

/**
 * 旧口径：配置 sessionId 优先、降级本预设最新。
 * 仅在 wake 事件未带 sessionId 时使用，等触点迁移完成即可删除。
 */
export async function resolveTargetSession(ctx: Context, eff: CompanionBotConfig, log: LogMethods): Promise<SessionId | undefined> {
  const preset = eff.subscription.preset
  const candidates = (await listSessions(ctx, preset, log))
    .filter((snapshot) => snapshot.header.agentPreset === preset)
    .sort((a, b) => b.header.createdAt - a.header.createdAt || (b.eventCount ?? 0) - (a.eventCount ?? 0))

  const configured = eff.subscription.sessionId
  if (configured !== '') {
    if (candidates.some((snapshot) => snapshot.header.id === configured)) {
      return configured as SessionId
    }
    log.warn({ event: 'wake.sessionId.mismatch', source: { method: 'resolveTargetSession' }, sessionId: configured, preset })
    return candidates[0]?.header.id as SessionId | undefined
  }
  return candidates[0]?.header.id as SessionId | undefined
}

// 旧口径 session 在触点迁移前仍要接收全局 companion-bot.agent 通知。
const legacySessions = new Set<string>()

export function isLegacySession(sessionId: string): boolean {
  return legacySessions.has(sessionId)
}

export function forgetLegacySession(sessionId: string): void {
  legacySessions.delete(sessionId)
}

// 同一 session 的唤醒串行；不同 session 并行。旧口径按 preset 串行。
const wakeQueues = new Map<string, Promise<void>>()

function enqueueWake(key: string, run: () => Promise<void>): Promise<void> {
  const previous = wakeQueues.get(key) ?? Promise.resolve()
  const next = previous.then(run, run)
  const tail = next.catch(() => {})
  wakeQueues.set(key, tail)
  void tail.finally(() => {
    if (wakeQueues.get(key) === tail) wakeQueues.delete(key)
  })
  return next
}

export function wakeUp(ctx: Context, eff: CompanionBotConfig, log: LogMethods, event: EventEnvelope): Promise<void> {
  let payload: WakePayload
  try {
    payload = readWakePayload(event.payload, log)
  } catch (error) {
    return Promise.reject(error)
  }
  const key = payload.sessionId === undefined
    ? `legacy:${eff.subscription.preset}`
    : `session:${payload.sessionId}`
  return enqueueWake(key, () => payload.sessionId === undefined
    ? wakeUpLegacy(ctx, eff, log, event, payload.model)
    : wakeUpExplicit(ctx, eff, log, event, payload.sessionId, payload.model))
}

function setupFor(ctx: Context, preset: string): CreateAgentOptions['setup'] {
  // agent 的 scope 必须挂到本预设 generation 之下（napcat wake 先例）。
  return async (agentCtx) => {
    await ctx.agentPresets.mount(agentCtx, preset)
  }
}

async function modelForWake(
  ctx: Context,
  eff: CompanionBotConfig,
  wakeModel: ModelConfig | undefined,
  log: LogMethods,
): Promise<WakeModel | undefined> {
  return resolveWakeModel(
    ctx,
    wakeModel,
    readLive(eff.subscription.model),
    () => ctx.agentDefaultModel.currentSelection(),
    log,
  )
}

function replySuccess(ctx: Context, event: EventEnvelope): void {
  ctx.eventCenter.reply(event, {})
}

async function wakeUpExplicit(
  ctx: Context,
  eff: CompanionBotConfig,
  log: LogMethods,
  event: EventEnvelope,
  sessionId: string,
  wakeModel: ModelConfig | undefined,
): Promise<void> {
  const preset = eff.subscription.preset
  const target = sessionId as SessionId
  if (ctx.agents.get(target) !== undefined) {
    log.debug({ event: 'wake.already-live', source: { method: 'wakeUpExplicit' }, sessionId })
    replySuccess(ctx, event)
    return
  }

  const stored = (await listSessions(ctx, preset, log)).find((snapshot) => snapshot.header.id === sessionId)
  if (stored !== undefined) {
    if (stored.header.agentPreset !== undefined && stored.header.agentPreset !== preset) {
      throw new Error(`companion-bot: session ${sessionId} 属于 preset ${stored.header.agentPreset}，不是 ${preset}`)
    }
    const model = await modelForWake(ctx, eff, wakeModel, log)
    try {
      await ctx.agents.resume({
        resumeSessionId: target,
        setup: setupFor(ctx, preset),
        ...(model === undefined ? {} : { agentOptions: { provider: model.provider, model: model.model } }),
      })
      log.info({ event: 'wake.resumed', source: { method: 'wakeUpExplicit' }, sessionId, preset })
      replySuccess(ctx, event)
      return
    } catch (error) {
      log.warn({ event: 'wake.resume.failed', source: { method: 'wakeUpExplicit' }, sessionId, preset }, error)
      throw error
    }
  }

  const model = await modelForWake(ctx, eff, wakeModel, log)
  if (model === undefined) {
    log.warn({ event: 'wake.no-model', source: { method: 'wakeUpExplicit' }, message: 'model 参数、配置与宿主默认均为空，创建的 agent 将缺少 provider/model', preset })
  }
  await ctx.agents.create({
    sessionId: target,
    meta: { agentPreset: preset },
    setup: setupFor(ctx, preset),
    ...(model === undefined ? {} : { agentOptions: { provider: model.provider, model: model.model } }),
  })
  log.info({ event: 'wake.created', source: { method: 'wakeUpExplicit' }, sessionId, preset })
  replySuccess(ctx, event)
}

/** 触点迁移前的旧口径：无 sessionId，按配置 / 最新 session 复用，否则新建随机 id。 */
async function wakeUpLegacy(
  ctx: Context,
  eff: CompanionBotConfig,
  log: LogMethods,
  event: EventEnvelope,
  wakeModel: ModelConfig | undefined,
): Promise<void> {
  const preset = eff.subscription.preset
  const target = await resolveTargetSession(ctx, eff, log)

  if (target !== undefined) {
    legacySessions.add(target)
    if (ctx.agents.get(target) !== undefined) {
      log.debug({ event: 'wake.already-live', source: { method: 'wakeUpLegacy' }, sessionId: target })
      replySuccess(ctx, event)
      return
    }
    const model = await modelForWake(ctx, eff, wakeModel, log)
    try {
      await ctx.agents.resume({
        resumeSessionId: target,
        setup: setupFor(ctx, preset),
        ...(model === undefined ? {} : { agentOptions: { provider: model.provider, model: model.model } }),
      })
      log.info({ event: 'wake.resumed', source: { method: 'wakeUpLegacy' }, sessionId: target, preset })
      replySuccess(ctx, event)
      return
    } catch (error) {
      log.warn({ event: 'wake.resume.failed', source: { method: 'wakeUpLegacy' }, sessionId: target, preset }, error)
      // 持久化会话损坏不应令唤醒永久失败，落回新建。
    }
  }

  const sessionId = `companion-bot-${randomUUID()}` as SessionId
  legacySessions.add(sessionId)
  const model = await modelForWake(ctx, eff, wakeModel, log)
  if (model === undefined) {
    log.warn({ event: 'wake.no-model', source: { method: 'wakeUpLegacy' }, message: 'model 配置与宿主默认模型均为空，创建的 agent 将缺少 provider/model', preset })
  }
  await ctx.agents.create({
    sessionId,
    meta: { agentPreset: preset },
    setup: setupFor(ctx, preset),
    ...(model === undefined ? {} : { agentOptions: { provider: model.provider, model: model.model } }),
  })
  log.info({ event: 'wake.created', source: { method: 'wakeUpLegacy' }, sessionId, preset })
  replySuccess(ctx, event)
}

async function listSessions(ctx: Context, preset: string, log: LogMethods): Promise<SessionSnapshot[]> {
  const persistence = ctx.get('sessionPersistence') as
    | { list(): Promise<readonly SessionSnapshot[]> }
    | undefined
  if (persistence === undefined) return []
  try {
    return [...await persistence.list()] as SessionSnapshot[]
  } catch (error) {
    log.warn({ event: 'wake.session.list.failed', source: { method: 'listSessions' }, preset }, error)
    return []
  }
}

/** 每轮等待窗口（ms）：1/2/4/8/16s，共 5 次。 */
export const WAKE_ATTEMPT_WAIT_MS = [1_000, 2_000, 4_000, 8_000, 16_000] as const
export const WAKE_MAX_ATTEMPTS = WAKE_ATTEMPT_WAIT_MS.length

/**
 * 对外 wake 方法（touchpoint-prime）：每次发送前用 event-center.interact
 * 发 companion-bot.act.wake，阻塞等唤醒结果；超时按 1/2/4/8/16s 退避重发，
 * 最多 5 次，仍失败记 error 并 reject（fail-loud）。
 */
export async function wake(
  ctx: Context,
  options: WakeOptions = {},
  attemptWaitMs: readonly number[] = WAKE_ATTEMPT_WAIT_MS,
): Promise<void> {
  if (options.sessionId !== undefined && options.sessionId === '') {
    throw new Error('companion-bot: wake sessionId 不能为空')
  }
  const payload = {
    ...(options.sessionId === undefined ? {} : { sessionId: options.sessionId }),
    ...(options.model === undefined ? {} : { model: options.model }),
  }
  const log = moduleLog(ctx.logger, 'src/subscription/wake.ts')
  let lastError: unknown
  for (let attempt = 0; attempt < attemptWaitMs.length; attempt++) {
    try {
      await ctx.eventCenter.interact(
        'companion-bot.act.wake',
        payload,
        { source: 'companion-bot-service' },
        attemptWaitMs[attempt],
        () => {},
      )
      log.debug({ event: 'wake.succeeded', source: { method: 'wake' }, attempt: attempt + 1, sessionId: options.sessionId })
      return
    } catch (error) {
      lastError = error
      log.warn({ event: 'wake.retry', source: { method: 'wake' }, attempt: attempt + 1, waitMs: attemptWaitMs[attempt], sessionId: options.sessionId }, error)
    }
  }
  log.error({ event: 'wake.timeout', source: { method: 'wake' }, message: `重发 ${attemptWaitMs.length} 次仍未等到唤醒结果` }, lastError)
  throw new Error(`companion-bot: wake 超时（${attemptWaitMs.length} 次重发未等到唤醒结果）`)
}
