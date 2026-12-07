/**
 * core/sniff.ts 单测：三分边界 + EXT_TO_KIND 全表 + MIME_TOP_TO_KIND +
 * url 查询串/锚点剥离 + 各非法输入的可读错误。
 */
import { describe, expect, it } from 'vitest'
import { classifyInput } from '../../src/core/sniff.ts'

// 走通全表的扩展名样本（EXT_TO_KIND 全 21 项）
const EXT_TABLE: Array<[string, string]> = [
  ['jpg', 'image'], ['jpeg', 'image'], ['png', 'image'], ['gif', 'image'], ['webp', 'image'], ['bmp', 'image'],
  ['mp3', 'audio'], ['wav', 'audio'], ['aac', 'audio'], ['m4a', 'audio'], ['flac', 'audio'], ['ogg', 'audio'], ['amr', 'audio'],
  ['mp4', 'video'], ['mov', 'video'], ['avi', 'video'], ['mkv', 'video'], ['webm', 'video'], ['flv', 'video'],
]

describe('classifyInput — 三分边界', () => {
  it('空串 → 可读错误', () => {
    expect(() => classifyInput('')).toThrowError(/input 为空/)
  })

  it('/ 开头走 local 通道（哪怕内容像 url）', () => {
    // 三分顺序：'/' 优先级最高，'/http://x.jpg' 仍是 local
    expect(classifyInput('/http://x.jpg').channel).toBe('local')
  })

  it('https?:// 走 url 通道', () => {
    expect(classifyInput('https://a.com/x.png?x=1').channel).toBe('url')
    expect(classifyInput('http://a.com/x.png#f').channel).toBe('url')
  })

  // BUG 回归锚已翻转（sniff.ts 修复：search 无匹配不 slice）：裸直链正常嗅探。
  it('无查询串/锚点的直链正常嗅探（裸 url 不被误砍尾字符）', () => {
    expect(classifyInput('https://a.com/x.png')).toEqual({ channel: 'url', kind: 'image' })
    expect(classifyInput('http://x.io/i.jpeg')).toEqual({ channel: 'url', kind: 'image' })
  })

  it('data:<mime>;base64, 走 base64 通道', () => {
    expect(classifyInput('data:image/png;base64,AAAA').channel).toBe('base64')
  })

  it('三者都不匹配 → 可读错误', () => {
    expect(() => classifyInput('hello-world')).toThrowError(/无法识别 input/)
    // 无前缀 base64（协议上无法区分模态，强制前缀）
    expect(() => classifyInput('aGVsbG8gd29ybGQ=')).toThrowError(/无法识别 input/)
    // ftp 等非 http(s) url
    expect(() => classifyInput('ftp://a.com/x.png')).toThrowError(/无法识别 input/)
    // 缺 ;base64, 段的 data: 前缀
    expect(() => classifyInput('data:image/png,AAAA')).toThrowError(/无法识别 input/)
    // 相对路径不走 local
    expect(() => classifyInput('./x.png')).toThrowError(/无法识别 input/)
  })
})

describe('classifyInput — local 扩展名全表', () => {
  for (const [ext, kind] of EXT_TABLE) {
    it(`.${ext} → ${kind}`, () => {
      expect(classifyInput(`/media/dir/file.${ext}`)).toEqual({ channel: 'local', kind })
    })
  }

  it('扩展名大写归一（.PNG / .Mp3 / .MP4）', () => {
    expect(classifyInput('/a/b.PNG')).toEqual({ channel: 'local', kind: 'image' })
    expect(classifyInput('/a/b.Mp3')).toEqual({ channel: 'local', kind: 'audio' })
    expect(classifyInput('/a/b.MP4')).toEqual({ channel: 'local', kind: 'video' })
  })

  it('文件名含多个点：取最后一段', () => {
    expect(classifyInput('/a/b.c.d.mp3')).toEqual({ channel: 'local', kind: 'audio' })
  })

  it('无扩展名 → 可读错误（列全支持表）', () => {
    expect(() => classifyInput('/a/b/c')).toThrowError(/无法从扩展名嗅探媒体类型/)
  })

  it('点号文件名（dot<=0）→ 视为无扩展名报错', () => {
    expect(() => classifyInput('/a/.hidden')).toThrowError(/无法从扩展名嗅探/)
  })

  it('不支持的扩展名 → 可读错误', () => {
    expect(() => classifyInput('/a/b.xyz')).toThrowError(/无法从扩展名嗅探/)
  })

  it('Windows 反斜杠分隔也取 basename 扩展名', () => {
    expect(classifyInput('/a\\b\\c.wav')).toEqual({ channel: 'local', kind: 'audio' })
  })
})

describe('classifyInput — url 通道（查询串/锚点剥离）', () => {
  it('查询串/锚点不参与嗅探', () => {
    expect(classifyInput('https://cdn.example.com/a/b.mp4?token=abc#frag'))
      .toEqual({ channel: 'url', kind: 'video' })
  })

  it('扩展名在查询串里、pathname 无扩展名 → 报错（不静默猜测）', () => {
    expect(() => classifyInput('https://example.com/watch?v=1.mp4'))
      .toThrowError(/无法从 url 嗅探媒体类型/)
  })

  it('扩展名在锚点里同样不参与', () => {
    expect(() => classifyInput('https://example.com/watch#x.mp4'))
      .toThrowError(/无法从 url 嗅探媒体类型/)
  })

  it('pathname 尾斜杠剥离后再取扩展名', () => {
    expect(classifyInput('https://example.com/a.png/')).toEqual({ channel: 'url', kind: 'image' })
  })

  it('url 通道扩展名全表抽查（jpg/wav/flv + 大写）', () => {
    expect(classifyInput('http://x.io/i.jpeg?q=1').kind).toBe('image')
    expect(classifyInput('http://x.io/i.wav?q=1').kind).toBe('audio')
    expect(classifyInput('http://x.io/i.flv?q=1').kind).toBe('video')
    expect(classifyInput('http://x.io/i.WEBM?q=1').kind).toBe('video')
  })
})

describe('classifyInput — base64 通道（MIME 顶级）', () => {
  it('image/audio/video 三个顶级可嗅探', () => {
    expect(classifyInput('data:image/gif;base64,AAAA')).toEqual({ channel: 'base64', kind: 'image' })
    expect(classifyInput('data:audio/wav;base64,AAAA')).toEqual({ channel: 'base64', kind: 'audio' })
    expect(classifyInput('data:video/mp4;base64,AAAA')).toEqual({ channel: 'base64', kind: 'video' })
  })

  it('MIME 顶级大写归一（data:AUDIO/...）', () => {
    expect(classifyInput('data:AUDIO/WAV;base64,AAAA')).toEqual({ channel: 'base64', kind: 'audio' })
  })

  it('不支持的 MIME 顶级 → 可读错误（须 image|audio|video/*）', () => {
    expect(() => classifyInput('data:text/plain;base64,aGVsbG8='))
      .toThrowError(/无法从 MIME 嗅探媒体类型/)
    expect(() => classifyInput('data:application/octet-stream;base64,AAAA'))
      .toThrowError(/无法从 MIME 嗅探媒体类型/)
  })

  it('base64 段含换行（s 模式）仍匹配', () => {
    const uri = `data:image/png;base64,AAA\nBBB`
    expect(classifyInput(uri)).toEqual({ channel: 'base64', kind: 'image' })
  })
})
