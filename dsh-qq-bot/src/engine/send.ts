/**
 * QQ 发送能力（qq-bot-prime 事件与能力模型）：纯映射 + 错误结构化。
 * 由 capability 的事件处理器调用；不再作为 Agent 专属工具。
 */
import { ApiError, type InlineKeyboard, type QQBot, type ReplyTarget } from '@tencent-connect/qqbot-nodejs'

export type SendType = 'text' | 'image' | 'voice' | 'video' | 'file' | 'markdown' | 'keyboard' | 'stream'

export interface SendArgs {
  readonly target: {
    readonly scope: 'c2c' | 'group'
    readonly id: string
    readonly msgId?: string
  }
  readonly type: SendType
  readonly content?: string
  readonly media?: {
    readonly url?: string
    readonly localPath?: string
    readonly fileName?: string
  }
  readonly keyboard?: unknown
}

export interface SendResult {
  ok: boolean
  messageId?: string
  error?: string
  httpStatus?: number
  bizCode?: number
}

export const SEND_CAPABILITY_DESCRIPTION = '发送 QQ 消息：私聊/群聊，支持 text/image/voice/video/file/markdown/keyboard/stream。'
  + '媒体优先传本地路径；stream 仅 c2c 且必须带 target.msgId。'
  + '失败返回 { ok:false, error, httpStatus?, bizCode? }。'

export const SEND_INPUT_SCHEMA = {
  type: 'object',
  description: '发送一条 QQ 消息。文本回复用 type=text + content；媒体消息用 type=image/voice/video/file + media。',
  required: ['target', 'type'],
  additionalProperties: false,
  properties: {
    target: {
      type: 'object',
      description: '发送目标：私聊填 senderId，群聊填 groupOpenid。',
      required: ['scope', 'id'],
      additionalProperties: false,
      properties: {
        scope: {
          type: 'string',
          enum: ['c2c', 'group'],
          description: '会话范围：c2c=私聊；group=群聊。',
        },
        id: {
          type: 'string',
          description: '目标 ID：私聊填 senderId，群聊填 groupOpenid。',
        },
        msgId: {
          type: 'string',
          description: '可选。被动回复传入站 messageId；stream 类型必填。',
        },
      },
    },
    type: {
      type: 'string',
      enum: ['text', 'image', 'voice', 'video', 'file', 'markdown', 'keyboard', 'stream'],
      description: '消息类型：text=纯文本；image=图片；voice=语音；video=视频；file=文件；markdown=Markdown；keyboard=按钮；stream=仅私聊流式。',
    },
    content: {
      type: 'string',
      description: '文本正文或媒体说明文字；type=text 时必填。',
    },
    media: {
      type: 'object',
      description: '媒体来源；type=image/voice/video/file 时必填 url 或 localPath。',
      additionalProperties: false,
      properties: {
        url: {
          type: 'string',
          description: '媒体 URL；有有效期，优先使用 localPath。',
        },
        localPath: {
          type: 'string',
          description: '已本地化文件路径；优先级高于 url。',
        },
        fileName: {
          type: 'string',
          description: '发送文件时的显示文件名。',
        },
      },
    },
    keyboard: {
      type: 'object',
      description: '按钮键盘结构；type=keyboard 时必填，结构按 QQ 开放平台 keyboard 规范。',
      additionalProperties: true,
    },
  },
}

export const SEND_OUTPUT_SCHEMA = {
  type: 'object',
  description: '发送结果；只有 ok=true 才算已送达。',
  required: ['ok'],
  additionalProperties: false,
  properties: {
    ok: {
      type: 'boolean',
      description: '是否发送成功。',
    },
    messageId: {
      type: 'string',
      description: '成功时返回的 QQ 消息 ID。',
    },
    error: {
      type: 'string',
      description: '失败原因。',
    },
    httpStatus: {
      type: 'number',
      description: 'QQ API HTTP 状态码，仅 API 错误时返回。',
    },
    bizCode: {
      type: 'number',
      description: 'QQ 业务错误码，仅 API 错误时返回。',
    },
  },
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function mediaSource(media: SendArgs['media']): { url?: string, localPath?: string } {
  const source: { url?: string, localPath?: string } = {}
  if (media?.url !== undefined && media.url !== '') source.url = media.url
  if (media?.localPath !== undefined && media.localPath !== '') source.localPath = media.localPath
  return source
}

function hasSource(source: { url?: string, localPath?: string }): boolean {
  return source.url !== undefined || source.localPath !== undefined
}

export async function dispatchSend(bot: QQBot, args: SendArgs): Promise<SendResult> {
  const target: ReplyTarget = {
    scope: args.target.scope,
    targetId: args.target.id,
    ...(args.target.msgId === undefined || args.target.msgId === '' ? {} : { msgId: args.target.msgId }),
  }
  const source = mediaSource(args.media)
  const keyboard = args.keyboard === undefined ? undefined : args.keyboard as InlineKeyboard

  try {
    switch (args.type) {
      case 'text': {
        const sent = await bot.sendText(target, args.content ?? '')
        return { ok: true, messageId: sent.id }
      }
      case 'markdown': {
        const sent = await bot.sendMarkdown(target, args.content ?? '', keyboard === undefined ? undefined : { keyboard })
        return { ok: true, messageId: sent.id }
      }
      case 'keyboard': {
        if (keyboard === undefined) return { ok: false, error: 'type=keyboard 需提供 keyboard' }
        const sent = await bot.sendTextWithKeyboard(target, args.content ?? '', keyboard)
        return { ok: true, messageId: sent.id }
      }
      case 'image':
      case 'voice':
      case 'video':
      case 'file': {
        if (!hasSource(source)) return { ok: false, error: 'media 需提供 url 或 localPath' }
        if (args.type === 'image') {
          const sent = await bot.sendImage(target, source, args.content === undefined ? undefined : { content: args.content })
          return { ok: true, ...(sent.message === undefined ? {} : { messageId: sent.message.id }) }
        }
        if (args.type === 'voice') {
          const sent = await bot.sendVoice(target, source)
          return { ok: true, ...(sent.message === undefined ? {} : { messageId: sent.message.id }) }
        }
        if (args.type === 'video') {
          const sent = await bot.sendVideo(target, source, args.content === undefined ? undefined : { content: args.content })
          return { ok: true, ...(sent.message === undefined ? {} : { messageId: sent.message.id }) }
        }
        const opts: { fileName?: string, content?: string } = {}
        if (args.media?.fileName !== undefined) opts.fileName = args.media.fileName
        if (args.content !== undefined) opts.content = args.content
        const sent = await bot.sendFile(target, source, opts)
        return { ok: true, ...(sent.message === undefined ? {} : { messageId: sent.message.id }) }
      }
      case 'stream': {
        if (target.scope !== 'c2c' || target.msgId === undefined) {
          return { ok: false, error: 'stream 仅支持 c2c 且必须带 target.msgId' }
        }
        const stream = bot.openStream({ target })
        await stream.update(args.content ?? '')
        const sent = await stream.complete()
        return { ok: true, ...(sent === undefined ? {} : { messageId: sent.id }) }
      }
      default:
        return { ok: false, error: `未知 type：${String((args as { type?: unknown }).type)}` }
    }
  } catch (error) {
    return {
      ok: false,
      error: errorText(error),
      ...(error instanceof ApiError ? { httpStatus: error.httpStatus, bizCode: error.bizCode } : {}),
    }
  }
}
