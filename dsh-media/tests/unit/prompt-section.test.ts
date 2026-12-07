import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { LogMethods } from '@fateironist/dsh-base'
import { renderPromptSection } from '../../src/index.ts'

// 哑 logger：renderPromptSection 的 error 路径只记录、不上抛。
const silentLog: LogMethods = { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} }

describe('renderPromptSection（media-analyze 系统提示词段）', () => {
  it('正文存在：以 media:media-analyze 标签包裹返回', () => {
    const home = mkdtempSync(join(tmpdir(), 'media-prompt-'))
    try {
      mkdirSync(join(home, 'companion-bot/system'), { recursive: true })
      writeFileSync(join(home, 'companion-bot/system/media-analyze.md'), '# 媒体解析规则\n')
      const out = renderPromptSection(home, silentLog)
      expect(out).toBe('<media:media-analyze>\n# 媒体解析规则\n\n</media:media-analyze>')
    } finally {
      rmSync(home, { recursive: true, force: true })
    }
  })

  it('正文缺失：记 error、返回空串（段缺省不阻塞组装）', () => {
    const home = mkdtempSync(join(tmpdir(), 'media-prompt-'))
    try {
      expect(renderPromptSection(home, silentLog)).toBe('')
    } finally {
      rmSync(home, { recursive: true, force: true })
    }
  })

  it('路径逃逸防护：dataHome 前缀不匹配即拒收', () => {
    const home = mkdtempSync(join(tmpdir(), 'media-prompt-'))
    try {
      // 传入带尾部溯及的路径当 dataHome——resolve 后必然越出，应被拒。
      expect(renderPromptSection(join(home, '..'), silentLog)).toBe('')
    } finally {
      rmSync(home, { recursive: true, force: true })
    }
  })
})
