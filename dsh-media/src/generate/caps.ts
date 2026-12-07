/**
 * 生成次数限制（media-prime.md §3 设计节）：按日计数，成功才 +1。
 * 计数文件 <datahome>/media/generate/meta.json 只记一天——{date, image, audio, video}；
 * 读取时 date 非当天 → 日期重写为当天、三计数清零后再判断（写回文件）。
 * 上限值本身来自 conf volatile caps（调用方现读，无会话快照）。
 */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import type { GenerateCapsConfig } from '../schema.ts'
import type { GenerateKind } from '../core/types.ts'

/** 计数文件内容（只记一天）。 */
export interface CapsState {
  date: string
  image: number
  audio: number
  video: number
}

export function capsFile(dataHome: string): string {
  return join(dataHome, 'media', 'generate', 'meta.json')
}

/** 读计数状态：date 非今天则重写清零并落盘（下一次判断以今天为准）。 */
export function loadCaps(dataHome: string, today: string): CapsState {
  const file = capsFile(dataHome)
  let state: CapsState = { date: today, image: 0, audio: 0, video: 0 }
  if (existsSync(file)) {
    try {
      const parsed = JSON.parse(readFileSync(file, 'utf8')) as Partial<CapsState>
      if (typeof parsed.date === 'string' && typeof parsed.image === 'number'
        && typeof parsed.audio === 'number' && typeof parsed.video === 'number') {
        state = { date: parsed.date, image: parsed.image, audio: parsed.audio, video: parsed.video }
      }
    } catch { /* 计数文件损坏按全新一天处理，不阻断生成 */ }
  }
  if (state.date !== today) {
    state = { date: today, image: 0, audio: 0, video: 0 }
    writeCaps(dataHome, state)
  }
  return state
}

/** 是否未达上限。 */
export function underCap(state: CapsState, kind: GenerateKind, caps: GenerateCapsConfig): boolean {
  return state[kind] < caps[kind]
}

/** 成功计数 +1 并落盘（调用时机 = 产物落盘成功后，闸口 2 拍板：落盘失败不耗额度）。 */
export function incrementCaps(dataHome: string, state: CapsState, kind: GenerateKind): CapsState {
  const next: CapsState = { ...state, [kind]: state[kind] + 1 }
  writeCaps(dataHome, next)
  return next
}

function writeCaps(dataHome: string, state: CapsState): void {
  try {
    mkdirSync(dirname(capsFile(dataHome)), { recursive: true })
    const target = capsFile(dataHome)
    const tmp = join(dirname(target), `.meta.${process.pid}.tmp`)
    writeFileSync(tmp, JSON.stringify(state))
    renameSync(tmp, target)
  } catch { /* 计数写失败不阻断生成结果 */ }
}
