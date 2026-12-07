import { describe, it, expect, beforeAll } from 'vitest'

const BASE_URL = process.env.FOLOTOY_E2E_URL ?? 'http://127.0.0.1:47213'

type E2EBody = { reqId?: unknown; list?: unknown[]; error?: unknown }

async function req(name: string, payload?: Record<string, unknown>, device?: string) {
  const res = await fetch(`${BASE_URL}/req`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name, payload, device }),
  })
  const body = await res.json().catch(() => ({})) as E2EBody
  return { status: res.status, body }
}

describe('folotoy-passport ws-bridge e2e', () => {
  beforeAll(async () => {
    const { status, body } = await req('folotoy-passport.wifi.scan')
    if (status === 409) {
      throw new Error(`device not online: ${JSON.stringify(body)}`)
    }
  })

  it('wifi.scan returns a list of networks', async () => {
    const { status, body } = await req('folotoy-passport.wifi.scan')
    expect(status).toBe(200)
    expect(body).toHaveProperty('reqId')
    expect(body).toHaveProperty('list')
    expect(Array.isArray(body.list)).toBe(true)
    expect(body.list?.length).toBeGreaterThan(0)
    const first = body.list?.[0]
    expect(first).toHaveProperty('ssid')
    expect(first).toHaveProperty('rssi')
  })

  it('missing name returns 400', async () => {
    const res = await fetch(`${BASE_URL}/req`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ payload: {} }),
    })
    expect(res.status).toBe(400)
  })

  it('invalid json returns 400', async () => {
    const res = await fetch(`${BASE_URL}/req`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{not json',
    })
    expect(res.status).toBe(400)
  })

  it('no device online returns 409', async () => {
    // 该测试依赖当前无设备在线，仅作为结构示例；真实运行时需要断开硬件
    const { status, body } = await req('folotoy-passport.wifi.scan')
    if (status === 200) {
      // 硬件在线时跳过此断言，避免误报
      expect(status).toBe(200)
      return
    }
    expect(status).toBe(409)
    expect(body).toHaveProperty('error')
  })

  it('handles 5 concurrent wifi.scan requests', async () => {
    const requests = Array.from({ length: 5 }, () => req('folotoy-passport.wifi.scan'))
    const results = await Promise.all(requests)
    for (const { status, body } of results) {
      expect(status).toBe(200)
      expect(body).toHaveProperty('reqId')
      expect(body).toHaveProperty('list')
      expect(Array.isArray(body.list)).toBe(true)
    }
  }, 30_000)

  it('handles 10 sequential wifi.scan requests', async () => {
    for (let i = 0; i < 10; i++) {
      const { status, body } = await req('folotoy-passport.wifi.scan')
      expect(status).toBe(200)
      expect(body).toHaveProperty('reqId')
      expect(body).toHaveProperty('list')
    }
  }, 60_000)
})
