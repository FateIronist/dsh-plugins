import type { WebSocket } from 'ws'
import type { LogMethods } from '@fateironist/dsh-base'

export interface DeviceEntry {
  mac: string
  deviceName: string
  ip: string
  socket: WebSocket
  connectedAt: number
}

export type TargetResult =
  | { found: true; entry: DeviceEntry }
  | { found: false; reason: 'none' | 'ambiguous' }

export interface DeviceRegistry {
  register(entry: Omit<DeviceEntry, 'connectedAt'>): void
  unregister(mac: string, socket?: WebSocket): void
  get(mac: string): DeviceEntry | undefined
  getTarget(device?: string): TargetResult
  list(): Omit<DeviceEntry, 'socket'>[]
}

export function createRegistry(log: LogMethods): DeviceRegistry {
  const byMac = new Map<string, DeviceEntry>()
  const byName = new Map<string, DeviceEntry>()

  function register(entry: Omit<DeviceEntry, 'connectedAt'>): void {
    const existing = byMac.get(entry.mac)
    if (existing && existing.socket !== entry.socket) {
      // 同一 MAC 新连接到来：先摘掉旧 socket 的 close 监听副作用
      byMac.delete(existing.mac)
      byName.delete(existing.deviceName)
      if (existing.socket.readyState === existing.socket.OPEN) {
        existing.socket.close()
      }
    }
    const full: DeviceEntry = { ...entry, connectedAt: Date.now() }
    byMac.set(full.mac, full)
    byName.set(full.deviceName, full)
  }

  function unregister(mac: string, socket?: WebSocket): void {
    const entry = byMac.get(mac)
    if (!entry) return
    if (socket !== undefined && entry.socket !== socket) {
      // 重连后旧连接的 close 事件到达，不删新条目
      return
    }
    byMac.delete(mac)
    byName.delete(entry.deviceName)
    if (entry.socket.readyState === entry.socket.OPEN) {
      entry.socket.close()
    }
  }

  function get(mac: string): DeviceEntry | undefined {
    return byMac.get(mac)
  }

  function getTarget(device?: string): TargetResult {
    if (device) {
      const entry = byMac.get(device) ?? byName.get(device)
      return entry ? { found: true, entry } : { found: false, reason: 'none' }
    }
    const entries = [...byMac.values()]
    if (entries.length === 1) return { found: true, entry: entries[0] }
    if (entries.length === 0) return { found: false, reason: 'none' }
    log.warn({ event: 'registry.target.ambiguous', count: entries.length })
    return { found: false, reason: 'ambiguous' }
  }

  function list(): Omit<DeviceEntry, 'socket'>[] {
    return [...byMac.values()].map(({ mac, deviceName, ip, connectedAt }) => ({ mac, deviceName, ip, connectedAt }))
  }

  return { register, unregister, get, getTarget, list }
}
