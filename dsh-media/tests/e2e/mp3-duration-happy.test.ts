/**
 * e2e 阶段①：mp3-duration.ts 合法帧解析（设计 line 58/60：逐帧扫 MPEG 帧头
 * 累加 Layer III 时长）。构造最小合法 MPEG1/MPEG2 Layer III 帧字节，
 * 验证时长计算；帧前垃圾字节（ID3 类）靠同步字扫描天然跳过。
 */
import { describe, expect, it } from 'vitest'
import { mp3DurationMs } from '../../src/generate/mp3-duration.ts'
import { buildMp3, IDENT } from './helpers.ts'

describe('mp3DurationMs · 合法帧解析', () => {
  it('MPEG1 Layer III：多帧累加时长正确', () => {
    const { bytes, expectedMs, frameLen } = buildMp3({ version: 1, frames: 10 })
    expect(bytes.length).toBe(10 * frameLen)
    // 每帧 1152/44100s ≈ 26.122ms，10 帧 ≈ 261.224ms → 261
    expect(mp3DurationMs(bytes)).toBe(expectedMs)
    expect(expectedMs).toBe(261)
  })

  it('MPEG1 单帧：时长 = 一帧采样时长', () => {
    const { bytes, expectedMs } = buildMp3({ version: 1, frames: 1 })
    expect(mp3DurationMs(bytes)).toBe(expectedMs)
    expect(expectedMs).toBe(26)
  })

  it('MPEG2 Layer III：半边采样（576/帧）累加正确', () => {
    const { bytes, expectedMs, frameLen } = buildMp3({ version: 2, frames: 8 })
    expect(bytes.length).toBe(8 * frameLen)
    // 每帧 576/22050s ≈ 26.122ms，8 帧 ≈ 208.98ms → 209
    expect(mp3DurationMs(bytes)).toBe(expectedMs)
    expect(expectedMs).toBe(209)
  })

  it('padding 只影响帧长不影响时长', () => {
    const plain = buildMp3({ version: 1, frames: 4, padding: 0 })
    const padded = buildMp3({ version: 1, frames: 4, padding: 1 })
    expect(padded.frameLen).toBe(plain.frameLen + 1)
    expect(mp3DurationMs(padded.bytes)).toBe(mp3DurationMs(plain.bytes))
  })

  it('帧前垃圾字节（模拟 ID3 标签）被同步字扫描跳过，时长不变', () => {
    const junk = Buffer.from([0x49, 0x44, 0x33, 0x04, 0x00, 0x00, 0x00, 0x00, 0x00, 0x3f]) // "ID3...."
    const clean = buildMp3({ version: 1, frames: 6 })
    const withJunk = buildMp3({ version: 1, frames: 6, junkPrefix: junk })
    expect(withJunk.bytes.length).toBe(clean.bytes.length + junk.length)
    expect(mp3DurationMs(withJunk.bytes)).toBe(clean.expectedMs)
  })

  it('MP3.expectedMs 与解析器口径一致（helpers 构造器与 src 实现交叉验证）', () => {
    // 不同码率/采样率组合抽样：helpers 按标准公式独立计算，应与被测解析器一致
    for (const spec of [
      { version: 1 as const, frames: 3, bitrateIndex: 5, rateIndex: 1 }, // 64k @48k
      { version: 1 as const, frames: 7, bitrateIndex: 14, rateIndex: 2 }, // 320k @32k
      { version: 2 as const, frames: 5, bitrateIndex: 4, rateIndex: 0 }, // 32k @22.05k
      { version: 2 as const, frames: 2, bitrateIndex: 14, rateIndex: 1 }, // 160k @24k
    ]) {
      const { bytes, expectedMs } = buildMp3(spec)
      expect(mp3DurationMs(bytes), `${IDENT} ${JSON.stringify(spec)}`).toBe(expectedMs)
    }
  })
})
