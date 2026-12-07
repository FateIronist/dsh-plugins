/**
 * core/registry.ts 单测：六键/一键注册表、缺键报错、generateMethodOf 缺方法报错、
 * 实例化便捷口的配置/依赖透传。
 */
import { describe, expect, it, vi } from 'vitest'
import {
  ANALYZE_CELLS, GENERATE_CELLS, GENERATE_METHOD,
  generateMethodOf, instantiateAnalyzer, instantiateGenerator,
  resolveAnalyzer, resolveGenerator,
} from '../../src/core/registry.ts'
import { AliyunImageAnalyzer } from '../../src/analyze/providers/aliyun-image.ts'
import { AliyunAudioAnalyzer } from '../../src/analyze/providers/aliyun-audio.ts'
import { AliyunVideoAnalyzer } from '../../src/analyze/providers/aliyun-video.ts'
import { HostImageAnalyzer } from '../../src/analyze/providers/host-image.ts'
import { HostAudioAnalyzer } from '../../src/analyze/providers/host-audio.ts'
import { HostVideoAnalyzer } from '../../src/analyze/providers/host-video.ts'
import { AliyunAudioGenerator } from '../../src/generate/providers/aliyun-audio.ts'
import type { MediaGenerator } from '../../src/core/types.ts'

const EMPTY_ANALYZE_CONF = { enabled: false, model: '', baseUrl: '', apiKey: '' }
const EMPTY_GENERATE_CONF = {
  enabled: false, model: '', baseUrl: '', enrollBaseUrl: '', apiKey: '',
  instruction: '', preprocess: true, volumeNormalization: true, maxPromptAudioLength: 30, retentionDays: 7,
}

describe('注册表内容', () => {
  it('ANALYZE_CELLS 六键齐全（类型×厂商二维）', () => {
    expect(Object.keys(ANALYZE_CELLS).sort()).toEqual([
      'audio:aliyun', 'audio:host', 'image:aliyun', 'image:host', 'video:aliyun', 'video:host',
    ])
    expect(ANALYZE_CELLS['image:aliyun']).toBe(AliyunImageAnalyzer)
    expect(ANALYZE_CELLS['audio:aliyun']).toBe(AliyunAudioAnalyzer)
    expect(ANALYZE_CELLS['video:aliyun']).toBe(AliyunVideoAnalyzer)
    expect(ANALYZE_CELLS['image:host']).toBe(HostImageAnalyzer)
    expect(ANALYZE_CELLS['audio:host']).toBe(HostAudioAnalyzer)
    expect(ANALYZE_CELLS['video:host']).toBe(HostVideoAnalyzer)
  })

  it('GENERATE_CELLS 当前仅 audio:aliyun 一键', () => {
    expect(Object.keys(GENERATE_CELLS)).toEqual(['audio:aliyun'])
    expect(GENERATE_CELLS['audio:aliyun']).toBe(AliyunAudioGenerator)
  })

  it('GENERATE_METHOD kind→方法名分发全表', () => {
    expect(GENERATE_METHOD).toEqual({ image: 'generateImage', audio: 'generateAudio', video: 'generateVideo' })
  })
})

describe('resolveAnalyzer / resolveGenerator — 缺键报错', () => {
  it('六键逐一可取实现', () => {
    for (const key of Object.keys(ANALYZE_CELLS)) {
      const [type, provider] = key.split(':') as [never, string]
      expect(resolveAnalyzer(type, provider)).toBe(ANALYZE_CELLS[key])
    }
  })

  it('解析侧缺键抛「该类型不支持此厂商」', () => {
    expect(() => resolveAnalyzer('image', 'tencent')).toThrowError(/该类型不支持此厂商：image:tencent/)
  })

  it('生成侧缺键抛「该类型不支持此厂商」（image/video 是未来扩展位）', () => {
    expect(() => resolveGenerator('image', 'aliyun')).toThrowError(/该类型不支持此厂商：image:aliyun/)
    expect(resolveGenerator('audio', 'aliyun')).toBe(AliyunAudioGenerator)
  })
})

describe('generateMethodOf — 方法分发', () => {
  it('取到实现上对应 kind 的方法并绑定 this', async () => {
    const cell: MediaGenerator = {
      async generateAudio(input) {
        // 验证 bind 生效：通过 this 访问到 cell 自身字段
        return new Uint8Array([input.text.length, (this as { tag?: number }).tag ?? 0])
      },
      tag: 7,
    } as MediaGenerator & { tag: number }
    const method = generateMethodOf(cell, 'audio')
    const bytes = await method({ text: 'abc', voice: 'tester', language: 'ja', model: 'm', instruction: '', rate: 1, volume: 50, pitch: 1 })
    expect(Array.from(bytes)).toEqual([3, 7])
  })

  it('实现缺该方法 → 「该厂商不支持此类型生成」', () => {
    const cell: MediaGenerator = {}
    expect(() => generateMethodOf(cell, 'video')).toThrowError(/该厂商不支持此类型生成：video/)
  })
})

describe('instantiateAnalyzer / instantiateGenerator — 实例化透传', () => {
  it('instantiateAnalyzer 按键取实现并 new 厂商段配置', () => {
    const cell = instantiateAnalyzer('image', 'host', EMPTY_ANALYZE_CONF)
    expect(cell).toBeInstanceOf(HostImageAnalyzer)
    // host 实现零配置，接受并忽略
    expect(instantiateAnalyzer('video', 'host', EMPTY_ANALYZE_CONF)).toBeInstanceOf(HostVideoAnalyzer)
    expect(instantiateAnalyzer('audio', 'aliyun', EMPTY_ANALYZE_CONF)).toBeInstanceOf(AliyunAudioAnalyzer)
  })

  it('instantiateAnalyzer 缺键同样抛可读错误', () => {
    expect(() => instantiateAnalyzer('image', 'nope' as never, EMPTY_ANALYZE_CONF))
      .toThrowError(/该类型不支持此厂商：image:nope/)
  })

  it('instantiateGenerator 透传 config 与 deps（deps 为测试注入口）', async () => {
    const now = vi.fn(() => new Date('2026-11-19T08:00:00Z'))
    const dataHome = vi.fn(() => '/tmp/dsh-media-unit-registry')
    const cell = instantiateGenerator('audio', 'aliyun', EMPTY_GENERATE_CONF, { now, dataHome })
    expect(cell).toBeInstanceOf(AliyunAudioGenerator)
    // deps 已注入：调用 generateAudio 会拼音色路径并访问 datahome（tester 句柄不存在），
    // 而不是先炸「datahome 未注入」——证明 dataHome 注入生效
    await expect(cell.generateAudio!({ text: 'x', voice: 'tester', language: 'ja', model: 'm', instruction: '', rate: 1, volume: 50, pitch: 1 }))
      .rejects.toThrowError(/音色句柄不存在/)
    expect(dataHome).toHaveBeenCalled()
  })
})
