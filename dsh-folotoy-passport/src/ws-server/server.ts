import http from 'node:http'
import { WebSocketServer, type WebSocket } from 'ws'
import type { LogMethods } from '@fateironist/dsh-base'
import { readLive } from '@fateironist/dsh-base'
import type { FolotoyPassportConfig } from '../conf.ts'
import type { DeviceEntry, DeviceRegistry } from './registry.ts'
import type { StreamManager } from './stream.ts'
import type { Dispatcher } from './dispatch.ts'
import { isRecord, type DownloadAckFrame } from './protocol.ts'

const PING_INTERVAL_MS = 10_000
const PING_MISS_LIMIT = 10

interface ServerDeps {
  config: FolotoyPassportConfig
  registry: DeviceRegistry
  streams: StreamManager
  dispatch: Dispatcher
  log: LogMethods
  onConnect?: (entry: DeviceEntry) => void
  onDisconnect?: (mac: string) => void
}

interface ServerHandles {
  http: http.Server
  wss: WebSocketServer
  heartbeat: NodeJS.Timeout
}

export function startServer(deps: ServerDeps): ServerHandles {
  const { config, registry, streams, dispatch, onConnect, onDisconnect, log } = deps
  const { port, host } = config.wsServer
  const liveSockets = new Map<WebSocket, { mac: string; lastPingAt: number }>()

  const httpServer = http.createServer((req, res) => {
    if (req.method === 'POST' && req.url === '/req') {
      handleHttpReq(req, res, deps)
    } else {
      res.writeHead(404, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ error: 'not found' }))
    }
  })

  const wss = new WebSocketServer({ noServer: true, skipUTF8Validation: true })

  wss.on('connection', (socket, req) => {
    const mac = req.headers['x-folotoy-mac'] as string | undefined
    const deviceName = req.headers['x-folotoy-device-name'] as string | undefined
    if (!mac) {
      socket.close(1008, 'missing x-folotoy-mac')
      return
    }
    // nginx 终结 TLS 后，真实客户端 IP 在 Cloudflare 写入的 X-Forwarded-For 首项；
    // 直连时退回 socket 地址。
    const forwarded = req.headers['x-forwarded-for']
    const forwardedIp = (Array.isArray(forwarded) ? forwarded[0] : forwarded)?.split(',')[0]?.trim()
    const realIp = typeof req.headers['x-real-ip'] === 'string' ? req.headers['x-real-ip'] : undefined
    const ip = forwardedIp || realIp || req.socket.remoteAddress || 'unknown'

    registry.register({ mac, deviceName: deviceName ?? mac, ip, socket })
    const record = { mac, lastPingAt: Date.now() }
    liveSockets.set(socket, record)
    const entry = registry.get(mac)
    if (entry) onConnect?.(entry)
    log.info({ event: 'ws.connect', mac, deviceName, ip })

    socket.on('ping', () => { record.lastPingAt = Date.now() })

    const sendFrame = (frame: unknown): void => {
      if (Buffer.isBuffer(frame) || frame instanceof Uint8Array) socket.send(frame)
      else socket.send(JSON.stringify(frame))
    }

    socket.on('message', (raw, isBinary) => {
      if (isBinary) {
        streams.onBinaryFrame(mac, Buffer.isBuffer(raw) ? raw : Buffer.from(raw as ArrayBuffer))
        return
      }
      try {
        const text = Buffer.isBuffer(raw) ? raw.toString('utf8') : (typeof raw === 'string' ? raw : raw.toString())
        const msg: unknown = JSON.parse(text)
        if (isRecord(msg) && msg['mode'] === 'download') {
          streams.onDownloadAck(mac, msg as unknown as DownloadAckFrame)
          return
        }
        dispatch.handleInbound(msg, {
          mac,
          deviceName: deviceName ?? mac,
          sendFrame,
        })
      } catch (error) {
        log.warn({ event: 'ws.message.invalid', mac }, error)
      }
    })

    socket.on('close', (_code, reason) => {
      liveSockets.delete(socket)
      const current = registry.get(mac)?.socket === socket
      if (current) streams.onDisconnect(mac)
      registry.unregister(mac, socket)
      if (current) onDisconnect?.(mac)
      log.info({ event: 'ws.close', mac, reason: reason.toString() })
    })

    socket.on('error', (error) => {
      liveSockets.delete(socket)
      log.error({ event: 'ws.error', mac }, error)
      const current = registry.get(mac)?.socket === socket
      if (current) streams.onDisconnect(mac)
      registry.unregister(mac, socket)
      if (current) onDisconnect?.(mac)
    })
  })

  httpServer.on('upgrade', (request, socket, head) => {
    if (request.url !== '/ws') {
      socket.destroy()
      return
    }
    if (readLive(config.wsServer.token) !== '') {
      const auth = request.headers['authorization'] ?? ''
      if (auth !== `Bearer ${readLive(config.wsServer.token)}`) {
        socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n')
        socket.destroy()
        return
      }
    }
    wss.handleUpgrade(request, socket, head, (ws) => {
      wss.emit('connection', ws, request)
    })
  })

  httpServer.listen(port, host, () => {
    log.info({ event: 'server.listening', host, port })
  })

  const heartbeat = setInterval(() => {
    const now = Date.now()
    for (const [socket, record] of liveSockets) {
      if (now - record.lastPingAt <= PING_INTERVAL_MS * PING_MISS_LIMIT) continue
      log.warn({ event: 'ws.ping.timeout', mac: record.mac, missed: PING_MISS_LIMIT })
      socket.terminate()
    }
  }, PING_INTERVAL_MS)
  heartbeat.unref()

  return { http: httpServer, wss, heartbeat }
}

export function stopServer(handles: ServerHandles): void {
  clearInterval(handles.heartbeat)
  handles.wss.close()
  handles.http.close()
}

async function handleHttpReq(req: http.IncomingMessage, res: http.ServerResponse, deps: ServerDeps): Promise<void> {
  const { registry, streams, log } = deps
  let body = ''
  req.on('data', (chunk) => { body += chunk })
  req.on('end', async () => {
    let parsed: { name?: unknown; payload?: unknown; device?: unknown }
    try {
      parsed = JSON.parse(body)
    } catch (error) {
      log.warn({ event: 'http.req.invalid_json', body })
      writeJson(res, 400, { error: 'invalid json' })
      return
    }
    try {
      const name = typeof parsed.name === 'string' ? parsed.name : ''
      const payload = (parsed.payload ?? {}) as Record<string, unknown>
      const device = typeof parsed.device === 'string' ? parsed.device : undefined
      if (!name) {
        writeJson(res, 400, { error: 'name required' })
        return
      }

      const targetResult = registry.getTarget(device)
      if (!targetResult.found) {
        const error = targetResult.reason === 'none'
          ? (device ? 'device not found' : 'no device online')
          : 'device unspecified and multiple online'
        writeJson(res, 409, { error })
        return
      }
      const target = targetResult.entry
      const result = await streams.request(
        target.mac,
        name,
        payload,
        (frame) => target.socket.send(JSON.stringify(frame)),
      )
      writeJson(res, 200, result)
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      log.warn({ event: 'http.req.failed', error: message })
      writeJson(res, 504, { error: message })
    }
  })
}

function writeJson(res: http.ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'Content-Type': 'application/json' })
  res.end(JSON.stringify(body))
}
