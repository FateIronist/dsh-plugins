/**
 * 输入三分 + 类型嗅探（media-prime.md §2 设计节落点）：
 * 对外一个纯函数 classifyInput——本地文件绝对路径（/ 开头）/ url（http(s)://）
 * / base64 直传（必须带 data:<mime>;base64, 前缀）。媒体类型（image/audio/video）
 * 不靠入参声明，由本层嗅探：本地路径按扩展名（EXT_TO_KIND 映射表），url 取
 * pathname 扩展名（查询串不参与），base64 取 data URI 的 MIME 顶级。
 * 嗅探不出抛可读错误——不静默猜测，由工具层包装返回 agent 补充信息后重试。
 * （模型端无法从裸 base64 字节流区分模态：协议上靠 content part 的 type 声明 +
 * data URI 的 MIME 段，无前缀 base64 不可区分，故强制前缀。）
 */

import type { MediaKind } from './types.ts'

/** 输入通道三分。 */
export type InputChannel = 'local' | 'url' | 'base64'

/** 分类结果：通道 + 嗅探出的媒体类型。 */
export interface ClassifiedInput {
  readonly channel: InputChannel
  readonly kind: MediaKind
}

/** ext→kind 映射表（集中一张，嗅探唯一依据；小写、不含点）。 */
const EXT_TO_KIND: Readonly<Record<string, MediaKind>> = {
  jpg: 'image', jpeg: 'image', png: 'image', gif: 'image', webp: 'image', bmp: 'image',
  mp3: 'audio', wav: 'audio', aac: 'audio', m4a: 'audio', flac: 'audio', ogg: 'audio', amr: 'audio',
  mp4: 'video', mov: 'video', avi: 'video', mkv: 'video', webm: 'video', flv: 'video',
}

/** MIME 顶级→kind（base64 通道用）。 */
const MIME_TOP_TO_KIND: Readonly<Record<string, MediaKind>> = {
  image: 'image',
  audio: 'audio',
  video: 'video',
}

/** 输入三分 + 类型嗅探。嗅探不出抛可读错误（工具层包装返回 agent）。 */
export function classifyInput(input: string): ClassifiedInput {
  if (input === '') throw new Error('input 为空：请传入本地文件绝对路径、http(s) url 或带 data:<mime>;base64, 前缀的 base64。')
  if (input.startsWith('/')) return { channel: 'local', kind: sniffKindFromPath(input) }
  if (/^https?:\/\//.test(input)) return { channel: 'url', kind: sniffKindFromUrl(input) }
  const dataUri = /^data:([^;,]+);base64,(.+)$/s.exec(input)
  if (dataUri !== null) return { channel: 'base64', kind: sniffKindFromMime(dataUri[1]!) }
  throw new Error('无法识别 input：既不是本地绝对路径（/ 开头）、http(s) url，也不是带 data:<mime>;base64, 前缀的 base64。请修正后重试。')
}

/** 本地路径：取 basename 扩展名查表。 */
function sniffKindFromPath(path: string): MediaKind {
  const kind = EXT_TO_KIND[extnameOf(path)]
  if (kind === undefined) {
    throw new Error(`无法从扩展名嗅探媒体类型：${path}。支持的扩展名：image(jpg/jpeg/png/gif/webp/bmp)、audio(mp3/wav/aac/m4a/flac/ogg/amr)、video(mp4/mov/avi/mkv/webm/flv)。`)
  }
  return kind
}

/** url：取 pathname（去查询串/锚点）扩展名查表——不静默猜测，嗅探不出报错。 */
function sniffKindFromUrl(url: string): MediaKind {
  // search 无匹配返 -1，裸 url 必须整体保留（不能 slice(0,-1) 砍掉末字符）
  const cut = url.search(/[?#]/)
  const pathname = (cut < 0 ? url : url.slice(0, cut)).replace(/\/+$/, '')
  const kind = EXT_TO_KIND[extnameOf(pathname)]
  if (kind === undefined) {
    throw new Error(`无法从 url 嗅探媒体类型（pathname 无已知扩展名）：${url}。请改用带扩展名的直链，或换 base64 直传（data:<mime>;base64, 前缀）。`)
  }
  return kind
}

/** base64 data URI：MIME 顶级（image/audio/video）定 kind。 */
function sniffKindFromMime(mime: string): MediaKind {
  const top = mime.split('/', 1)[0]!.toLowerCase()
  const kind = MIME_TOP_TO_KIND[top]
  if (kind === undefined) {
    throw new Error(`无法从 MIME 嗅探媒体类型：${mime}。data URI 前缀须为 image/*、audio/* 或 video/*。`)
  }
  return kind
}

/** 取扩展名（小写、不含点）；无扩展名返回空串。 */
function extnameOf(path: string): string {
  const name = path.split(/[\\/]/).pop() ?? ''
  const dot = name.lastIndexOf('.')
  if (dot <= 0) return ''
  return name.slice(dot + 1).toLowerCase()
}
