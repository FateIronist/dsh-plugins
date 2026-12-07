import type { Volatile } from '@deepseek-ai/cordis'

const VOLATILE_WRITE = Symbol.for('cosmokit.volatile.write')

export function readLive<T>(value: Volatile<T> | T): T {
  return (typeof value === 'object' && value !== null && VOLATILE_WRITE in value
    ? (value as Volatile<T>).get()
    : value) as T
}

export function writeLive<T>(ref: Volatile<T>, snapshot: T): void {
  type Writable = { [VOLATILE_WRITE]: (next: T) => void }
  ;(ref as unknown as Writable)[VOLATILE_WRITE](freezeDeep(snapshot))
}

export function mockLive<T>(value: T): Volatile<T> {
  let current = value
  const ref = { get: () => current }
  Object.defineProperty(ref, VOLATILE_WRITE, { value: (next: T) => { current = next } })
  return ref as unknown as Volatile<T>
}

export function isLiveRef(value: unknown): value is Volatile<unknown> {
  return typeof value === 'object' && value !== null && VOLATILE_WRITE in value
}

function freezeDeep<T>(value: T): T {
  if (typeof value === 'object' && value !== null && !Object.isFrozen(value)) {
    for (const key of Object.keys(value)) freezeDeep((value as Record<string, unknown>)[key])
    Object.freeze(value)
  }
  return value
}
