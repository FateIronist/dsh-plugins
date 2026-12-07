import { readFile, stat } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { extname } from 'node:path'
import { Jimp } from 'jimp'
import jsQR from 'jsqr'
import QRCode from 'qrcode'

const MAX_IMAGE_BYTES = 10 * 1024 * 1024
const FETCH_TIMEOUT_MS = 10_000

export interface QrParseInput {
  image: string
  module_px?: 3 | 4
}

export interface QrBody {
  type: 'qrcode'
  version: number
  module_px: 3 | 4
  sequence: string
}

export type QrParseResult =
  | { ok: true; data: QrBody }
  | { ok: false; error: string }

export async function parseQrImage(input: QrParseInput): Promise<QrParseResult> {
  const modulePx = input.module_px ?? 3
  if (input.image.trim() === '') return { ok: false, error: 'image required' }
  if (modulePx !== 3 && modulePx !== 4) return { ok: false, error: 'module_px must be 3 or 4' }

  let bytes: Buffer
  try {
    bytes = await readImage(input.image)
  } catch (error) {
    return { ok: false, error: errorMessage(error) }
  }
  if (bytes.byteLength > MAX_IMAGE_BYTES) return { ok: false, error: 'image too large' }

  let text: string
  try {
    const image = await Jimp.read(bytes)
    const { data, width, height } = image.bitmap
    const decoded = jsQR(new Uint8ClampedArray(data), width, height)
    if (decoded === null) return { ok: false, error: 'qr not found' }
    text = decoded.data
  } catch (error) {
    return { ok: false, error: `qr decode failed: ${errorMessage(error)}` }
  }

  try {
    const code = QRCode.create(text, { errorCorrectionLevel: 'M' })
    const n = code.modules.size
    const version = code.version
    if ((n + 8) * modulePx > 240) {
      return { ok: false, error: `qr version ${version} does not fit ${modulePx}px` }
    }
    return {
      ok: true,
      data: {
        type: 'qrcode',
        version,
        module_px: modulePx,
        sequence: packModules(code.modules.data, n),
      },
    }
  } catch (error) {
    return { ok: false, error: `qr encode failed: ${errorMessage(error)}` }
  }
}

async function readImage(image: string): Promise<Buffer> {
  if (image.startsWith('data:')) {
    const comma = image.indexOf(',')
    if (comma < 0) throw new Error('invalid data url')
    const meta = image.slice(5, comma)
    if (!meta.toLowerCase().includes(';base64')) throw new Error('data url must be base64')
    return Buffer.from(image.slice(comma + 1), 'base64')
  }
  if (/^https?:\/\//i.test(image)) {
    const res = await fetch(image, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) })
    if (!res.ok) throw new Error(`image fetch failed: ${res.status}`)
    const length = Number(res.headers.get('content-length') ?? '0')
    if (length > MAX_IMAGE_BYTES) throw new Error('image too large')
    return Buffer.from(await res.arrayBuffer())
  }
  const path = image.startsWith('file://') ? fileURLToPath(image) : image
  const info = await stat(path)
  if (!info.isFile()) throw new Error('image is not a file')
  if (info.size > MAX_IMAGE_BYTES) throw new Error('image too large')
  if (extname(path) === '') throw new Error('image path has no extension')
  return readFile(path)
}

/** 行优先，4 个模块一个 nibble，高位在前；末尾不足 4 位补 0。 */
function packModules(data: Uint8Array, size: number): string {
  const total = size * size
  const chars: string[] = []
  for (let i = 0; i < total; i += 4) {
    let nibble = 0
    for (let j = 0; j < 4; j++) {
      nibble <<= 1
      if (i + j < total && data[i + j] === 1) nibble |= 1
    }
    chars.push(nibble.toString(16))
  }
  return chars.join('')
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
