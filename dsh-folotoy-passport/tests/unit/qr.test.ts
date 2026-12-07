import { describe, expect, it } from 'vitest'
import QRCode from 'qrcode'
import { parseQrImage } from '../../src/ws-server/qr.ts'

describe('parseQrImage', () => {
  it('把二维码图片解析成硬件 hex body', async () => {
    const dataUrl = await QRCode.toDataURL('hello folotoy', { margin: 4, width: 240 })
    const result = await parseQrImage({ image: dataUrl, module_px: 3 })
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.data.type).toBe('qrcode')
    expect(result.data.version).toBeGreaterThanOrEqual(1)
    expect(result.data.module_px).toBe(3)
    const n = 21 + 4 * (result.data.version - 1)
    expect(result.data.sequence).toHaveLength(Math.ceil(n * n / 4))
    expect(result.data.sequence).toMatch(/^[0-9a-f]+$/)
  })

  it('非二维码图片报错', async () => {
    const result = await parseQrImage({ image: 'data:image/png;base64,AAAA' })
    expect(result.ok).toBe(false)
  })

  it('module_px 只接受 3/4', async () => {
    const result = await parseQrImage({ image: 'x', module_px: 2 as 3 })
    expect(result).toEqual({ ok: false, error: 'module_px must be 3 or 4' })
  })

  it('版本超出屏幕上限时报错，不自动降级', async () => {
    const dataUrl = await QRCode.toDataURL('x'.repeat(500), { margin: 4, width: 480 })
    const result = await parseQrImage({ image: dataUrl, module_px: 3 })
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.error).toContain('does not fit')
  })

  it('hex sequence 逐位等于标准编码矩阵', async () => {
    const text = 'compare-vs-reference'
    const dataUrl = await QRCode.toDataURL(text, { margin: 4, width: 240 })
    const result = await parseQrImage({ image: dataUrl, module_px: 3 })
    expect(result.ok).toBe(true)
    if (!result.ok) return

    const reference = QRCode.create(text, { errorCorrectionLevel: 'M' })
    const n = reference.modules.size
    expect(result.data.version).toBe(reference.version)
    for (let i = 0; i < n * n; i++) {
      const hv = parseInt(result.data.sequence[i >> 2] ?? '0', 16)
      const bit = (hv >> (3 - (i & 3))) & 1
      expect(bit).toBe(reference.modules.data[i] === 1 ? 1 : 0)
    }
  })
})
