/**
 * 请求客户端（api-engine.md §核心引擎）：HTTP POST 全址 + Bearer，
 * 按 timeoutTime 算出剩余超时打断——AbortSignal.timeout(min(剩余, transportMs))。
 * transportMs 为代码常量 30s（设计未单列，实现兜底 NapCat 卡住）。
 */

/** 单次 HTTP 硬上限（api-engine.md 实现同步节：代码常量兜底）。 */
export const TRANSPORT_MS = 30_000

/** OneBot 11 envelope: { status, retcode, data, wording? }。retcode 0 = ok。 */
interface Ob11Envelope {
  status?: string
  retcode?: number
  data?: unknown
  wording?: string
}

export interface TransportResult {
  readonly ok: boolean
  readonly data?: unknown
  readonly error?: 'timeout' | 'napcat-error' | 'http-error'
  readonly phase?: 'transport'
  readonly retcode?: number
  readonly wording?: string
}

export interface TransportDeps {
  /** NapCat HTTP 基址（配置收死），action 拼为其下相对路径。 */
  readonly httpUrl: string
  readonly token: string
  readonly action: string
  readonly params: Record<string, unknown>
  /** 剩余超时（ms），由 timeoutTime 推出；<=0 时不发请求直接超时。 */
  readonly remainingMs: number
}

export async function transport(deps: TransportDeps): Promise<TransportResult> {
  if (deps.remainingMs <= 0) {
    return { ok: false, error: 'timeout', phase: 'transport' }
  }
  const signal = AbortSignal.timeout(Math.min(deps.remainingMs, TRANSPORT_MS))
  try {
    const res = await fetch(`${deps.httpUrl}/${deps.action}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...deps.token !== '' ? { Authorization: `Bearer ${deps.token}` } : {},
      },
      body: JSON.stringify(deps.params),
      signal,
    })
    const body = await res.json() as Ob11Envelope
    if (body.retcode !== 0) {
      return { ok: false, error: 'napcat-error', retcode: body.retcode, wording: body.wording ?? body.status }
    }
    return { ok: true, data: body.data }
  } catch {
    if (signal.aborted) {
      return { ok: false, error: 'timeout', phase: 'transport' }
    }
    return { ok: false, error: 'http-error' }
  }
}
