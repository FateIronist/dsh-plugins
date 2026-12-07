/**
 * mp3 时长解析（零依赖，闸口 2 偏差 2 处置拍板）：逐帧扫 MPEG 音频帧头累加时长。
 * 只解析 Layer III（aliyun 合成产物格式；其他层返回 null 走「时长未知」占位），
 * ID3 标签等前置字节靠同步字扫描天然跳过。任何解析不出（空文件/非 mp3）
 * 返回 null——调用方写 null，不阻断产物落盘。
 * 参考：MPEG-1/2/2.5 帧头 32bit 布局——sync(11) version(2) layer(2)
 * protection(1) bitrate(4) rate(2) padding(1) private(1)…
 */

/** MPEG1 Layer III 码率表（kbps，索引 0=free 15=bad 均判非法）。 */
const BITRATE_V1_L3 = [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320, 0]
/** MPEG2/2.5 Layer III 码率表（kbps）。 */
const BITRATE_V2_L3 = [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160, 0]
/** 采样率表（Hz）：MPEG1 / MPEG2 / MPEG2.5。 */
const RATE_V1 = [44_100, 48_000, 32_000]
const RATE_V2 = [22_050, 24_000, 16_000]
const RATE_V25 = [11_025, 12_000, 8_000]

/** 解析 mp3 字节流时长（毫秒）；非 Layer III 或零有效帧返回 null。 */
export function mp3DurationMs(bytes: Uint8Array): number | null {
  let offset = 0
  let frames = 0
  let totalMs = 0
  while (offset + 4 <= bytes.length) {
    // 同步字：0xFFE（11 bit）
    if (bytes[offset] === 0xFF && (bytes[offset + 1]! & 0xE0) === 0xE0) {
      const b1 = bytes[offset + 1]!
      const b2 = bytes[offset + 2]!
      const version = (b1 >> 3) & 0x03 // 11=MPEG1 10=MPEG2 00=MPEG2.5 01=reserved
      const layer = (b1 >> 1) & 0x03 // 01=Layer III
      const bitrateIdx = (b2 >> 4) & 0x0F
      const rateIdx = (b2 >> 2) & 0x03
      const padding = (b2 >> 1) & 0x01
      if (version !== 1 && layer === 1 && bitrateIdx !== 0 && bitrateIdx !== 15 && rateIdx !== 3) {
        const mpeg1 = version === 3
        const bitrate = (mpeg1 ? BITRATE_V1_L3 : BITRATE_V2_L3)[bitrateIdx]! * 1000
        const baseRate = mpeg1 ? RATE_V1 : version === 2 ? RATE_V2 : RATE_V25
        const sampleRate = baseRate[rateIdx]!
        // 帧长（字节）：MPEG1 用 144*kbps/sr，MPEG2/2.5 用 72*kbps/sr（半边采样）
        const frameLen = Math.floor(((mpeg1 ? 144 : 72) * bitrate) / sampleRate) + padding
        // 每帧采样数：MPEG1 L3=1152，MPEG2/2.5 L3=576
        const samples = mpeg1 ? 1152 : 576
        if (frameLen > 4) {
          totalMs += (samples / sampleRate) * 1000
          frames += 1
          offset += frameLen
          continue
        }
      }
    }
    offset += 1
  }
  return frames > 0 ? Math.round(totalMs) : null
}
