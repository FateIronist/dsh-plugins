/**
 * analyze/providers/host-{image,audio,video}.ts 单测：三个同形 host 实现——
 * 不发起任何调用，返回自然语言自服务指令；prompt 缺省回退；base64 只点 MIME。
 */
import { describe, expect, it } from 'vitest'
import { HostImageAnalyzer } from '../../src/analyze/providers/host-image.ts'
import { HostAudioAnalyzer } from '../../src/analyze/providers/host-audio.ts'
import { HostVideoAnalyzer } from '../../src/analyze/providers/host-video.ts'

const image = new HostImageAnalyzer()
const audio = new HostAudioAnalyzer()
const video = new HostVideoAnalyzer()

describe('host-image — 自然语言自服务指令', () => {
  it('analyzeFile 返回读取指令 + 用户 prompt', async () => {
    const text = await image.analyzeFile('/a/b/c.png', '图里有几个人')
    expect(text).toBe('请自行读取图片文件 /a/b/c.png 并回答：图里有几个人')
  })

  it('analyzeFile prompt 为空 → 缺省描述', async () => {
    expect(await image.analyzeFile('/x.png', '')).toContain('请描述这张图片的内容。')
  })

  it('analyzeUrl 返回拉取指令', async () => {
    expect(await image.analyzeUrl('https://x.io/a.jpg', '啥颜色'))
      .toBe('请自行拉取图片 https://x.io/a.jpg 并回答：啥颜色')
  })

  it('analyzeBase64 只点 MIME、不内联巨串', async () => {
    const text = await image.analyzeBase64('data:image/webp;base64,QUJD', '描述')
    expect(text).toContain('MIME: image/webp')
    expect(text).toContain('请自行解码查看')
    expect(text).not.toContain('QUJD')
    expect(text).toContain('描述')
  })

  it('analyzeBase64 缺 MIME 段 → 默认 image/*', async () => {
    expect(await image.analyzeBase64('not-a-data-uri', ''))
      .toContain('MIME: image/*')
  })
})

describe('host-audio — 自然语言自服务指令', () => {
  it('analyzeFile 返回读取指令 + 用户 prompt', async () => {
    expect(await audio.analyzeFile('/a/b.mp3', '谁在说话'))
      .toBe('请自行读取音频文件 /a/b.mp3 并回答：谁在说话')
  })

  it('analyzeFile prompt 为空 → 缺省转写', async () => {
    expect(await audio.analyzeFile('/x.mp3', '')).toContain('请转写这段音频的内容。')
  })

  it('analyzeUrl 返回拉取指令', async () => {
    expect(await audio.analyzeUrl('https://x.io/a.mp3', 'p'))
      .toBe('请自行拉取音频 https://x.io/a.mp3 并回答：p')
  })

  it('analyzeBase64 只点 MIME、不内联巨串', async () => {
    const text = await audio.analyzeBase64('data:audio/wav;base64,QUJD', '')
    expect(text).toContain('MIME: audio/wav')
    expect(text).toContain('请自行解码听取')
    expect(text).not.toContain('QUJD')
    expect(text).toContain('请转写这段音频的内容。')
  })

  it('analyzeBase64 缺 MIME 段 → 默认 audio/*', async () => {
    expect(await audio.analyzeBase64('xxx', '')).toContain('MIME: audio/*')
  })
})

describe('host-video — 自然语言自服务指令', () => {
  it('analyzeFile 返回读取指令 + 用户 prompt', async () => {
    expect(await video.analyzeFile('/a/b.mp4', '发生了什么'))
      .toBe('请自行读取视频文件 /a/b.mp4 并回答：发生了什么')
  })

  it('analyzeFile prompt 为空 → 缺省描述', async () => {
    expect(await video.analyzeFile('/x.mp4', '')).toContain('请描述这段视频的内容。')
  })

  it('analyzeUrl 返回拉取指令', async () => {
    expect(await video.analyzeUrl('https://x.io/a.mp4', 'p'))
      .toBe('请自行拉取视频 https://x.io/a.mp4 并回答：p')
  })

  it('analyzeBase64 只点 MIME、不内联巨串', async () => {
    const text = await video.analyzeBase64('data:video/mp4;base64,QUJD', 'p')
    expect(text).toContain('MIME: video/mp4')
    expect(text).toContain('请自行解码查看')
    expect(text).not.toContain('QUJD')
  })

  it('analyzeBase64 缺 MIME 段 → 默认 video/*', async () => {
    expect(await video.analyzeBase64('xxx', '')).toContain('MIME: video/*')
  })
})
