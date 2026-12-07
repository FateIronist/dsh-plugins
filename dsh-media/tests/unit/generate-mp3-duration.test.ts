/**
 * generate/mp3-duration.ts 单测：合法 MPEG1/MPEG2/2.5 Layer III 帧累加、
 * ID3 前置字节跳过、非 mp3/空输入返回 null、非 Layer III/非法帧头跳过。
 *
 * 帧头布局（32bit）：sync(11)=0xFFE | version(2) | layer(2) | protection(1)
 * | bitrate(4) | rate(2) | padding(1) | private(1)
 * Layer III = layer bits 01；version 11=MPEG1 10=MPEG2 00=MPEG2.5 01=reserved。
 */
import { describe, expect, it } from 'vitest'
import { mp3DurationMs } from '../../src/generate/mp3-duration.ts'

/** 造一个合法 Layer III 帧（帧体全零，长度 = 计算帧长）。 */
function frame(versionBits: number, bitrateIdx: number, rateIdx: number, padding: number, frameLen: number): Buffer {
  const b = Buffer.alloc(frameLen)
  b[0] = 0xFF
  b[1] = 0xE0 | (versionBits << 3) | (1 << 1) | 1 // sync | version | Layer III | protection=1
  b[2] = (bitrateIdx << 4) | (rateIdx << 2) | (padding << 1)
  b[3] = 0
  return b
}

// 定参样本：码率 idx9、采样 idx0
const MPEG1 = { bits: 3, kbps: 128, rate: 44_100, len: Math.floor(144 * 128_000 / 44_100), ms: 1152 / 44_100 * 1000 } // 418B / 26.12ms
const MPEG2 = { bits: 2, kbps: 80, rate: 22_050, len: Math.floor(72 * 80_000 / 22_050), ms: 576 / 22_050 * 1000 } // 261B / 26.12ms
const MPEG25 = { bits: 0, kbps: 80, rate: 11_025, len: Math.floor(72 * 80_000 / 11_025), ms: 576 / 11_025 * 1000 } // 522B / 52.24ms

describe('mp3DurationMs — 合法帧', () => {
  it('空输入 → null', () => {
    expect(mp3DurationMs(new Uint8Array(0))).toBeNull()
  })

  it('单帧 MPEG1 Layer III（128k@44.1k）≈26ms', () => {
    const bytes = frame(3, 9, 0, 0, MPEG1.len)
    expect(mp3DurationMs(bytes)).toBe(Math.round(MPEG1.ms))
  })

  it('多帧 MPEG1 累加（3 帧 ≈78ms）', () => {
    const f = frame(3, 9, 0, 0, MPEG1.len)
    const bytes = Buffer.concat([f, f, f])
    expect(mp3DurationMs(bytes)).toBe(Math.round(MPEG1.ms * 3))
  })

  it('MPEG2 帧（80k@22.05k，半采样 72 系数）≈26ms', () => {
    const bytes = frame(2, 9, 0, 0, MPEG2.len)
    expect(mp3DurationMs(bytes)).toBe(Math.round(MPEG2.ms))
  })

  it('MPEG2.5 帧（80k@11.025k）≈52ms', () => {
    const bytes = frame(0, 9, 0, 0, MPEG25.len)
    expect(mp3DurationMs(bytes)).toBe(Math.round(MPEG25.ms))
  })

  it('padding 位计入帧长：144*128k/48k+1=385', () => {
    const len = Math.floor(144 * 128_000 / 48_000) + 1
    const bytes = frame(3, 9, 1, 1, len)
    expect(mp3DurationMs(bytes)).toBe(Math.round(1152 / 48_000 * 1000))
  })

  it('ID3 前置字节靠同步字扫描天然跳过', () => {
    const id3 = Buffer.from('ID3\x04\x00\x00\x00\x00\x00\x00\x10') // 14B 头（含 size）
    const f = frame(3, 9, 0, 0, MPEG1.len)
    const bytes = Buffer.concat([id3, f, f])
    expect(mp3DurationMs(bytes)).toBe(Math.round(MPEG1.ms * 2))
  })

  it('帧前有任意垃圾字节（非同步）逐字节跳过', () => {
    const junk = Buffer.from([0x00, 0x52, 0x49, 0x46, 0x46, 0xAA])
    const f = frame(3, 9, 0, 0, MPEG1.len)
    expect(mp3DurationMs(Buffer.concat([junk, f]))).toBe(Math.round(MPEG1.ms))
  })

  it('混合版本帧累加（MPEG1 + MPEG2）', () => {
    const bytes = Buffer.concat([frame(3, 9, 0, 0, MPEG1.len), frame(2, 9, 0, 0, MPEG2.len)])
    expect(mp3DurationMs(bytes)).toBe(Math.round(MPEG1.ms + MPEG2.ms))
  })

  it('首帧截断（只有帧头 4 字节）→ 该帧仍计入一次', () => {
    const headOnly = frame(3, 9, 0, 0, MPEG1.len).subarray(0, 4)
    expect(mp3DurationMs(new Uint8Array(headOnly))).toBe(Math.round(MPEG1.ms))
  })
})

describe('mp3DurationMs — 非 mp3 返回 null', () => {
  it('纯垃圾字节 → null', () => {
    expect(mp3DurationMs(new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]))).toBeNull()
  })

  it('0xFF 但第二字节不同步 → 逐字节跳过 → null', () => {
    expect(mp3DurationMs(new Uint8Array([0xFF, 0x00, 0xFF, 0x10, 0xFF, 0x40]))).toBeNull()
  })

  it('Layer II（layer bits=10）不统计 → null', () => {
    const layer2 = Buffer.from([0xFF, 0xFD, 0x90, 0x00, 0, 0, 0, 0]) // version=MPEG1 layer=10
    expect(mp3DurationMs(new Uint8Array(layer2))).toBeNull()
  })

  it('reserved version（01）跳过 → null', () => {
    const reserved = Buffer.from([0xFF, 0xEB, 0x90, 0x00, 0, 0, 0, 0])
    expect(mp3DurationMs(new Uint8Array(reserved))).toBeNull()
  })

  it('码率 idx0（free）/idx15（bad）跳过', () => {
    expect(mp3DurationMs(new Uint8Array([0xFF, 0xFB, 0x00, 0x00, 0, 0, 0, 0]))).toBeNull() // idx0
    expect(mp3DurationMs(new Uint8Array([0xFF, 0xFB, 0xF0, 0x00, 0, 0, 0, 0]))).toBeNull() // idx15
  })

  it('采样率 idx3（reserved）跳过', () => {
    expect(mp3DurationMs(new Uint8Array([0xFF, 0xFB, 0x9C, 0x00, 0, 0, 0, 0]))).toBeNull()
  })

  it('非法帧头后仍能扫到后续合法帧', () => {
    const bad = Buffer.from([0xFF, 0xFD, 0x90, 0x00]) // Layer II，跳过
    const good = frame(3, 9, 0, 0, MPEG1.len)
    expect(mp3DurationMs(Buffer.concat([bad, good]))).toBe(Math.round(MPEG1.ms))
  })
})
