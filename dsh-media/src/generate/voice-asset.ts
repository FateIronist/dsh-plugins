/**
 * 音色素材层（media-prime.md §实现同步）：`voice/tone/<文件夹>/` 下的
 * `source.*` + `handle.json`。handle 是音色参考卡，也是运行时状态：
 *  - 人写：language / description / referencePrompt / referenceRate / referencePitch / referenceVolume
 *  - 脚本写：voiceId / targetModel / durationMs
 * handle 缺失直接报错，不自动创建；脚本只回写运行时三字段，保留人写内容。
 * 语言强制与调用 language 一致；参考参数只给 Agent 参考，不参与强制。
 */
import { existsSync, readFileSync, readdirSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { mp3DurationMs } from './mp3-duration.ts'

export const VOICE_HANDLE_FILE = 'handle.json'

const AUDIO_EXTS = new Set(['.wav', '.mp3', '.m4a', '.flac', '.ogg', '.aac', '.opus'])

/** 音色参考卡（handle.json 的归一化视图）。 */
export interface VoiceAssetHandle {
  /** 复刻返回的音色 id；脚本写。 */
  readonly voiceId: string | null
  /** 复刻绑定的目标模型；脚本写。 */
  readonly targetModel: string | null
  /** 参考音频/合成语言（如 ja）；人写，强制与调用 language 一致。 */
  readonly language: string
  /** 参考音频时长；脚本写（源文件读不出时 null）。 */
  readonly durationMs: number | null
  /** 给 Agent 选音色看的说明；人写。 */
  readonly description: string
  /** 默认控制提示词；人写，Agent 可参考/覆盖。 */
  readonly referencePrompt: string
  /** 参考语速；人写，Agent 可参考/覆盖。 */
  readonly referenceRate: number
  /** 参考音调；人写，Agent 可参考/覆盖。 */
  readonly referencePitch: number
  /** 参考音量；人写，Agent 可参考/覆盖。 */
  readonly referenceVolume: number
}

/** 音色文件夹名：非空、不传路径；只允许单段目录名。 */
export function assertVoiceName(voice: string): void {
  if (voice.trim() === '') throw new Error('未指定音色：请在 tone/ 下选择音色文件夹名，再传 voice=<文件夹名>。')
  if (voice === '.' || voice === '..' || voice.includes('/') || voice.includes('\\')) {
    throw new Error(`音色文件夹名不合法：${voice}。只传文件夹名，不要带路径。`)
  }
}

/** 语言码归一化：小写、去首尾空白；空值报错。 */
export function normalizeLanguage(language: string): string {
  const normalized = language.trim().toLowerCase()
  if (normalized === '') throw new Error('未指定 language：请与音色句柄的 language 一致。')
  return normalized
}

/** 音色文件夹绝对路径。 */
export function voiceFolder(dataHome: string, voice: string): string {
  return join(dataHome, 'media', 'generate', 'voice', 'tone', voice)
}

/** 源音频：文件夹内第一个音频扩展名文件（忽略 handle.json 与隐藏文件）。 */
export function sourceAudioFile(dataHome: string, voice: string): string | undefined {
  const folder = voiceFolder(dataHome, voice)
  let names: string[]
  try {
    names = readdirSync(folder)
  } catch {
    return undefined
  }
  const name = names
    .filter((entry) => entry !== VOICE_HANDLE_FILE && !entry.startsWith('.'))
    .sort()
    .find((entry) => AUDIO_EXTS.has(extname(entry)))
  return name === undefined ? undefined : join(folder, name)
}

/** 读 handle：缺失/损坏/缺 language 都抛可读错误。 */
export function readVoiceHandle(dataHome: string, voice: string): VoiceAssetHandle {
  const path = join(voiceFolder(dataHome, voice), VOICE_HANDLE_FILE)
  if (!existsSync(path)) {
    throw new Error(`音色句柄不存在：${path}。请在音色文件夹放 handle.json（至少包含 language/description/referencePrompt/referenceRate/referencePitch/referenceVolume）。`)
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(readFileSync(path, 'utf8'))
  } catch (error) {
    throw new Error(`音色句柄损坏（${path}）：${error instanceof Error ? error.message : String(error)}。请修正 handle.json 后重试。`)
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new Error(`音色句柄损坏（${path}）：内容不是对象。`)
  }
  const raw = parsed as Record<string, unknown>
  const language = typeof raw['language'] === 'string' ? raw['language'].trim().toLowerCase() : ''
  if (language === '') {
    throw new Error(`音色句柄缺少 language（${path}）：请填写参考音频/合成语言，如 "ja"。`)
  }
  return {
    voiceId: nullableString(raw['voiceId']),
    targetModel: nullableString(raw['targetModel']),
    language,
    durationMs: nullableNumber(raw['durationMs']),
    description: typeof raw['description'] === 'string' ? raw['description'] : '',
    referencePrompt: typeof raw['referencePrompt'] === 'string' ? raw['referencePrompt'] : '',
    referenceRate: numberOr(raw['referenceRate'], 1.0),
    referencePitch: numberOr(raw['referencePitch'], 1.0),
    referenceVolume: numberOr(raw['referenceVolume'], 50),
  }
}

/** 只回写运行时字段（voiceId/targetModel/durationMs），保留人写内容；handle 必须已存在。 */
export function writeVoiceHandlePatch(
  dataHome: string,
  voice: string,
  patch: Partial<Pick<VoiceAssetHandle, 'voiceId' | 'targetModel' | 'durationMs'>>,
): VoiceAssetHandle {
  const path = join(voiceFolder(dataHome, voice), VOICE_HANDLE_FILE)
  if (!existsSync(path)) {
    throw new Error(`音色句柄不存在：${path}。脚本只补写运行时字段，不自动创建句柄。`)
  }
  const current = readVoiceHandle(dataHome, voice)
  const next: VoiceAssetHandle = { ...current, ...patch }
  const serialized = JSON.stringify(next, null, 2)
  const tmp = join(voiceFolder(dataHome, voice), `.${VOICE_HANDLE_FILE}.${process.pid}.tmp`)
  writeFileSync(tmp, serialized)
  renameSync(tmp, path)
  return next
}

/** 参考音频时长：wav 读头、mp3 走帧头解析；其余返回 null。 */
export function durationMsOf(path: string): number | null {
  const ext = extname(path)
  if (ext === '.mp3') {
    try {
      return mp3DurationMs(readFileSync(path))
    } catch {
      return null
    }
  }
  if (ext !== '.wav') return null
  try {
    const buf = readFileSync(path)
    if (buf.toString('ascii', 0, 4) !== 'RIFF' || buf.toString('ascii', 8, 12) !== 'WAVE') return null
    let offset = 12
    let byteRate = 0
    let dataSize = 0
    while (offset + 8 <= buf.length) {
      const id = buf.toString('ascii', offset, offset + 4)
      const size = buf.readUInt32LE(offset + 4)
      const body = offset + 8
      if (id === 'fmt ' && size >= 16) byteRate = buf.readUInt32LE(body + 8)
      if (id === 'data') {
        dataSize = Math.min(size, buf.length - body)
        break
      }
      offset = body + size + (size % 2)
    }
    if (byteRate <= 0 || dataSize <= 0) return null
    return Math.round((dataSize / byteRate) * 1000)
  } catch {
    return null
  }
}

function nullableString(value: unknown): string | null {
  return typeof value === 'string' && value.trim() !== '' ? value : null
}

function nullableNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

function numberOr(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback
}

function extname(path: string): string {
  const name = path.split(/[\\/]/).pop() ?? ''
  const dot = name.lastIndexOf('.')
  return dot <= 0 ? '' : name.slice(dot).toLowerCase()
}
