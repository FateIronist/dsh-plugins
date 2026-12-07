import fs from 'node:fs'
import path from 'node:path'
import type { LogMethods } from '@fateironist/dsh-base'

export interface LocalizeStore {
  store(filename: string, data: Buffer): Promise<string>
  /** 流式落盘：把已写好的临时文件移入 localize 日期目录。 */
  storeFromPath(filename: string, tempPath: string): Promise<string>
}

export function createLocalizeStore(dataHome: string, getRetentionDays: () => number, log: LogMethods): LocalizeStore {
  const baseDir = path.join(dataHome, 'folotoy-passport', 'ws-server', 'localize')

  async function store(filename: string, data: Buffer): Promise<string> {
    const dateDir = path.join(baseDir, new Date().toISOString().slice(0, 10))
    fs.mkdirSync(dateDir, { recursive: true })
    const safe = path.basename(filename)
    const ext = path.extname(safe)
    const name = path.basename(safe, ext)
    const uniqueName = `${name}-${Date.now()}${ext}`
    const filePath = path.join(dateDir, uniqueName)
    fs.writeFileSync(filePath, data)
    cleanup()
    return filePath
  }

  async function storeFromPath(filename: string, tempPath: string): Promise<string> {
    const dateDir = path.join(baseDir, new Date().toISOString().slice(0, 10))
    fs.mkdirSync(dateDir, { recursive: true })
    const safe = path.basename(filename)
    const ext = path.extname(safe)
    const name = path.basename(safe, ext)
    const uniqueName = `${name}-${Date.now()}${ext}`
    const filePath = path.join(dateDir, uniqueName)
    fs.copyFileSync(tempPath, filePath)
    fs.rmSync(tempPath, { force: true })
    cleanup()
    return filePath
  }

  function cleanup(): void {
    try {
      if (!fs.existsSync(baseDir)) return
      const retentionDays = getRetentionDays()
      const cutoff = new Date()
      cutoff.setDate(cutoff.getDate() - retentionDays)
      for (const entry of fs.readdirSync(baseDir)) {
        const entryDate = new Date(entry)
        if (Number.isNaN(entryDate.getTime())) continue
        if (entryDate < cutoff) {
          fs.rmSync(path.join(baseDir, entry), { recursive: true, force: true })
          log.debug({ event: 'localize.cleanup', date: entry })
        }
      }
    } catch (error) {
      log.warn({ event: 'localize.cleanup.failed' }, error)
    }
  }

  return { store, storeFromPath }
}
