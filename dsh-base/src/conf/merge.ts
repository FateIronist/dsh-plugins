import type { Volatile } from '@deepseek-ai/cordis'
import type z from '@deepseek-ai/schemastery'
import { readLive, writeLive } from './volatile.ts'

const VOLATILE_WRITE = Symbol.for('cosmokit.volatile.write')

type Schema = z<any, any>

export function isLiveRef(value: unknown): value is Volatile<unknown> {
  return typeof value === 'object' && value !== null && VOLATILE_WRITE in value
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value) && !isLiveRef(value)
}

export function deepMerge<T>(base: T, over: unknown): T {
  if (over === undefined) return base
  if (isPlainObject(base) && isPlainObject(over)) {
    const out: Record<string, unknown> = { ...base }
    for (const key of Object.keys(over)) {
      out[key] = key in base ? deepMerge(base[key], over[key]) : over[key]
    }
    return out as T
  }
  return over as T
}

export function resolveBySchema(
  schema: Schema,
  value: unknown,
  path: string,
  onError: (path: string, error: unknown) => void,
): unknown {
  try {
    return schema(value)
  } catch (error) {
    const dict = schema.type === 'object' && schema.dict !== undefined ? schema.dict : undefined
    if (dict !== undefined && isPlainObject(value)) {
      const repaired: Record<string, unknown> = {}
      for (const [key, sub] of Object.entries(dict)) {
        repaired[key] = resolveBySchema(sub as Schema, value[key], `${path}.${key}`, onError)
      }
      for (const key of Object.keys(value)) {
        if (!(key in dict)) repaired[key] = value[key]
      }
      try {
        return schema(repaired)
      } catch (second) {
        onError(path, second)
        return undefined
      }
    }
    onError(path, error)
    return undefined
  }
}

export function getPath(source: unknown, path: string): unknown {
  let current = source
  for (const key of path.split('.')) {
    if (!isPlainObject(current)) return undefined
    current = current[key]
  }
  return current
}

export function deepEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true
  if (Array.isArray(a) && Array.isArray(b)) {
    return a.length === b.length && a.every((item, index) => deepEqual(item, b[index]))
  }
  if (isPlainObject(a) && isPlainObject(b)) {
    const keysA = Object.keys(a)
    const keysB = Object.keys(b)
    return keysA.length === keysB.length && keysA.every(
      (key) => key in b && deepEqual(a[key], (b as Record<string, unknown>)[key]),
    )
  }
  return false
}

export function coerceBySchema(
  schema: Schema | undefined,
  value: unknown,
  path: string,
  warn: (message: string) => void,
): unknown {
  if (schema === undefined || value === undefined) return value
  switch (schema.type) {
    case 'number':
      if (typeof value === 'string' && value.trim() !== '' && !Number.isNaN(Number(value))) {
        warn(`conf 类型转换：${path} 字符串 "${value}" 已按 number 转换，建议写成数字`)
        return Number(value)
      }
      return value
    case 'boolean':
      if (value === 'true' || value === 'false') {
        warn(`conf 类型转换：${path} 字符串 "${value}" 已按 boolean 转换，建议写成 true/false`)
        return value === 'true'
      }
      return value
    case 'object':
      if (isPlainObject(value) && schema.dict !== undefined) {
        const out = { ...value }
        for (const key of Object.keys(value)) {
          out[key] = coerceBySchema(schema.dict[key], value[key], `${path}.${key}`, warn)
        }
        return out
      }
      return value
    case 'array':
      if (Array.isArray(value) && schema.inner !== undefined) {
        return value.map((item, index) => coerceBySchema(schema.inner, item, `${path}[${index}]`, warn))
      }
      return value
    default:
      return value
  }
}

export function materialize(value: unknown): unknown {
  if (isLiveRef(value)) return materialize(readLive(value))
  if (Array.isArray(value)) return value.map(materialize)
  if (isPlainObject(value)) {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, materialize(item)]))
  }
  return value
}

/** materialize 的保守版：解包普通值但**保留树上的活引用**——
 *  boot 解析产物里深层 volatile 位置本来就是活引用（schemastery resolve 自动包），
 *  整树解包会把深层热更点杀死。 */
export function preserveLiveRefs(value: unknown): unknown {
  if (isLiveRef(value)) return value
  if (Array.isArray(value)) return value.map(preserveLiveRefs)
  if (isPlainObject(value)) {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, preserveLiveRefs(item)]))
  }
  return value
}

export function finalize<T>(cordis: T, merged: unknown): T {
  if (isLiveRef(cordis)) {
    // 双侧活引用：以 cordis 引用身份为准（HMR 稳定），解析侧先物化再写入
    if (merged !== undefined) writeLive(cordis, isLiveRef(merged) ? materialize(merged) : merged)
    return cordis
  }
  // 深层 volatile：解析产物即活引用，cordis 侧无引用时直接上树
  if (isLiveRef(merged)) return merged as T
  if (Array.isArray(cordis)) return (merged === undefined ? cordis : merged) as T
  if (isPlainObject(cordis)) {
    const over = isPlainObject(merged) ? merged : {}
    const out: Record<string, unknown> = { ...cordis }
    for (const key of new Set([...Object.keys(cordis), ...Object.keys(over)])) {
      out[key] = finalize(cordis[key], over[key])
    }
    return out as T
  }
  return (merged === undefined ? cordis : merged) as T
}
