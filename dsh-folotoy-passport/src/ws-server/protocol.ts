/**
 * folotoy 外层 WS 协议帧（ws-server-prime 设计节 §2 硬件侧）：
 * - pull：服务器主动拉，服务器每发一次 pull(seq) 才拉下一块；
 * - push：硬件主动推，小包单帧、大包 streamable，服务器逐块 ACK；
 * - 设计节 pull 段用的是 `mode`，push 段用 `type`；实现统一读 `type`，
 *   并把 `mode` 作为兼容别名。
 */
import { randomUUID } from 'node:crypto'

export const BINARY_HEADER_BYTES = 24
export const BINARY_PAYLOAD_BYTES = 2024

export interface BinaryFileFrame {
  reqId: string
  seq: number
  chunks: number
  size: number
  payload: Buffer
}

export function createFileReqId(): string {
  return randomUUID().replaceAll('-', '')
}

export function reqIdToBytes(reqId: string): Buffer {
  if (reqId.length !== 32) throw new Error('file reqId must be 32 hex chars')
  return Buffer.from(reqId, 'hex')
}

export function bytesToReqId(bytes: Buffer): string {
  if (bytes.length !== 16) throw new Error('file reqId bytes must be 16')
  return bytes.toString('hex')
}

export function encodeBinaryFileFrame(frame: BinaryFileFrame): Buffer {
  if (frame.payload.length > BINARY_PAYLOAD_BYTES) throw new Error('file payload exceeds 2024 bytes')
  const header = Buffer.alloc(BINARY_HEADER_BYTES)
  reqIdToBytes(frame.reqId).copy(header, 0)
  header.writeUInt16LE(frame.seq, 16)
  header.writeUInt16LE(frame.chunks, 18)
  header.writeUInt32LE(frame.size >>> 0, 20)
  return Buffer.concat([header, frame.payload])
}

export function decodeBinaryFileFrame(data: Buffer): BinaryFileFrame | undefined {
  if (data.length < BINARY_HEADER_BYTES) return undefined
  const payload = data.subarray(BINARY_HEADER_BYTES)
  if (payload.length > BINARY_PAYLOAD_BYTES) return undefined
  return {
    reqId: bytesToReqId(data.subarray(0, 16)),
    seq: data.readUInt16LE(16),
    chunks: data.readUInt16LE(18),
    size: data.readUInt32LE(20),
    payload,
  }
}

export type FrameType = 'pull' | 'push'
export type StreamKind = 'json' | 'file'

export interface HardwareError {
  code?: string
  message?: string
}

export interface PullRequestFrame {
  reqId: string
  mode: 'pull'
  name?: string
  payload?: Record<string, unknown>
  seq?: number
}

export interface PullResponseFrame {
  reqId: string
  mode: 'pull'
  ok?: boolean
  streamable?: boolean
  kind?: StreamKind
  size?: number
  chunks?: number
  seq?: number
  data?: unknown
  meta?: Record<string, unknown>
  error?: HardwareError
}

export interface DownloadAckFrame {
  reqId: string
  mode: 'download'
  ack?: number
  fin?: boolean
  ok?: boolean
  data?: unknown
  error?: HardwareError
}

export interface PushFrame {
  reqId: string
  mode: 'push'
  name?: string
  payload?: Record<string, unknown>
  ok?: boolean
  streamable?: boolean
  kind?: StreamKind
  size?: number
  chunks?: number
  seq?: number
  data?: unknown
  error?: HardwareError
}

export interface PushAckFrame {
  reqId: string
  mode: 'push'
  ok: boolean
  seq?: number
  error?: HardwareError
}

export type InboundFrame = PullResponseFrame | PushFrame

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function isStreamKind(value: unknown): value is StreamKind {
  return value === 'json' || value === 'file'
}

/** 解析入站帧；`mode` 为唯一字段，旧 `type` 仅作兼容。 */
export function parseFrame(raw: unknown): InboundFrame | undefined {
  if (!isRecord(raw)) return undefined
  const reqId = raw['reqId']
  if (typeof reqId !== 'string' || reqId === '') return undefined
  const mode = raw['mode'] ?? raw['type']
  if (mode !== 'pull' && mode !== 'push') return undefined
  return { ...raw, mode } as InboundFrame
}

export function encodeFrame(frame: unknown): string {
  return JSON.stringify(frame)
}

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
