/**
 * folotoy-passport 的 touchpoint server：每台 FoloToy 硬件一个 Endpoint，
 * 设备上报时注册 per-device 能力表，入站 push 经 capacity.notify.agent 交给 Agent。
 */
import type { Context } from '@deepseek-ai/cordis'
import type { LogMethods } from '@fateironist/dsh-base'
import {
  CapacityNode,
  ROLE_INFO_CAPACITY,
  ROLE_INFO_DESCRIPTION,
  ROLE_INFO_OUTPUT,
  Role,
  createTouchpointServer,
  type EndpointCapacity,
  type JsonObject,
  type JsonValue,
  type Option,
  type TouchpointServerHandle,
} from '@fateironist/dsh-touchpoint/server'
import type { DeviceEntry, DeviceRegistry } from '../ws-server/registry.ts'
import type { SendFrame, StreamManager } from '../ws-server/stream.ts'
import { isRecord } from '../ws-server/protocol.ts'
import { parseQrImage } from '../ws-server/qr.ts'

const SERVER = { id: 'folotoy-passport', name: 'FoloToy 硬件触点', description: 'FoloToy 硬件触点' }
const SERVER_INFO = 'FoloToy 硬件触点（server_id=folotoy-passport）。'
  + '每台在线硬件是一个 Endpoint（id=MAC）；设备动作以 capacity.<action> 暴露；'
  + 'server 另有 capacity.qr.parse、capacity.file.upload、capacity.file.download；'
  + '入站硬件事件以 capacity.notify.agent 通知 Agent。'
const NOTIFY_AGENT = 'capacity.notify.agent'
const QR_PARSE = 'capacity.qr.parse'
const FILE_UPLOAD = 'capacity.file.upload'
const FILE_DOWNLOAD = 'capacity.file.download'
const HW_PREFIX = 'folotoy-passport.'
const MAX_RESTARTS = 3
const MAX_PAGES = 64

const ACTION_INPUT_SCHEMA: JsonObject = {
  type: 'object',
  description: '硬件事件参数；字段由具体硬件事件决定。',
  additionalProperties: true,
}
const ACTION_OUTPUT_SCHEMA: JsonObject = {
  type: 'object',
  description: '硬件动作结果；ok=false 时看 error。',
  additionalProperties: false,
  properties: {
    ok: { type: 'boolean', description: '是否执行成功。' },
    data: { description: '成功时的动作数据；结构由硬件事件决定。' },
    error: { type: 'string', description: '失败原因。' },
  },
  required: ['ok'],
}
const NOTIFY_INPUT_SCHEMA: JsonObject = {
  type: 'object',
  description: '硬件 push：{ action, hw, meta }',
  additionalProperties: true,
}
const NOTIFY_OUTPUT_SCHEMA: JsonObject = {
  type: 'object',
  description: '投递给 Agent 的载荷',
  additionalProperties: true,
}
const QR_INPUT_SCHEMA: JsonObject = {
  type: 'object',
  description: '二维码图片解析参数。',
  additionalProperties: false,
  required: ['image'],
  properties: {
    image: { type: 'string', description: '二维码图片：本地路径、file://、http(s):// 或 data URL' },
    module_px: { type: 'number', enum: [3, 4], description: '码元像素：3=小码（默认）；4=大码。' },
  },
}
const QR_OUTPUT_SCHEMA: JsonObject = {
  type: 'object',
  description: '二维码解析结果；ok=false 时看 error。',
  additionalProperties: true,
}
const FILE_INPUT_SCHEMA: JsonObject = {
  type: 'object',
  description: '文件传输参数；device 可省略（仅一台在线时）。',
  additionalProperties: true,
}
const FILE_OUTPUT_SCHEMA: JsonObject = {
  type: 'object',
  description: '文件传输结果；ok=false 时看 error。',
  additionalProperties: true,
}

function json<T>(value: T): JsonValue {
  return value as unknown as JsonValue
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function sendFrameOf(entry: DeviceEntry): SendFrame {
  return (frame) => {
    if (Buffer.isBuffer(frame) || frame instanceof Uint8Array) entry.socket.send(frame)
    else entry.socket.send(JSON.stringify(frame))
  }
}

function actionOf(hardwareName: string): string {
  return hardwareName.startsWith(HW_PREFIX) ? hardwareName.slice(HW_PREFIX.length) : hardwareName
}

export interface FolotoyTouchpointServerOptions {
  clientId: string
  requestTimeoutMs?: number
}

export interface FolotoyTouchpointDeps {
  streams: StreamManager
  registry: DeviceRegistry
}

export interface FolotoyTouchpointServer {
  online(): Promise<void>
  offline(): Promise<void>
  connect(entry: DeviceEntry): Promise<void>
  disconnect(mac: string): void
  notifyMessage(mac: string, action: string, payload: unknown): void
  dispose(): Promise<void>
}

export function createFolotoyTouchpointServer(
  ctx: Context,
  log: LogMethods,
  options: FolotoyTouchpointServerOptions,
  deps: FolotoyTouchpointDeps,
): FolotoyTouchpointServer {
  const handle: TouchpointServerHandle = createTouchpointServer(ctx, {
    meta: SERVER,
    clientId: options.clientId,
    requestTimeoutMs: options.requestTimeoutMs,
  })

  const roles = new Map<string, Role>()
  const pending = new Map<string, Array<{ action: string; payload: unknown }>>()
  let disposed = false

  void handle.startTransport().catch((error: unknown) => {
    log.error({ event: 'touchpoint.server.start.failed', source: { method: 'createFolotoyTouchpointServer' } }, error)
  })

  addServerCapacities()

  function addServerCapacities(): void {
    const tree = handle.server.role.capacityTree
    tree.add(new CapacityNode({
      name: ROLE_INFO_CAPACITY,
      type: 'ACTIVE',
      description: ROLE_INFO_DESCRIPTION,
      output: ROLE_INFO_OUTPUT,
      call: async () => json({ detail: SERVER_INFO }),
    }))
    tree.add(new CapacityNode({
      name: QR_PARSE,
      type: 'ACTIVE',
      description: '解析二维码图片，返回可直接传给 display.modal.open 的 qrcode body。',
      input: QR_INPUT_SCHEMA,
      output: QR_OUTPUT_SCHEMA,
      call: async (input) => {
        const params = isRecord(input) ? input : {}
        const image = typeof params['image'] === 'string' ? params['image'] : ''
        const rawModulePx = params['module_px']
        const modulePx = rawModulePx === 3 || rawModulePx === 4 ? rawModulePx : undefined
        return json(await parseQrImage({
          image,
          ...(modulePx === undefined ? {} : { module_px: modulePx }),
        }))
      },
    }))
    tree.add(new CapacityNode({
      name: FILE_UPLOAD,
      type: 'ACTIVE',
      description: '把硬件本地文件上传到服务器，返回服务器落盘路径。',
      input: FILE_INPUT_SCHEMA,
      output: FILE_OUTPUT_SCHEMA,
      call: async (input) => {
        const target = resolveTarget(isRecord(input) ? input['device'] : undefined)
        if (!target.ok) return json({ ok: false, error: target.error })
        const params = isRecord(input) ? input : {}
        const filename = typeof params['filename'] === 'string' ? params['filename'] : ''
        const sourcePath = typeof params['source_path'] === 'string' ? params['source_path'] : ''
        if (filename === '' || sourcePath === '') {
          return json({ ok: false, error: 'filename and source_path are required' })
        }
        try {
          const value = await deps.streams.request(
            target.entry.mac,
            'file.upload',
            { filename, source_path: sourcePath },
            sendFrameOf(target.entry),
          )
          const data = isRecord(value) ? value : {}
          const path = typeof data['url'] === 'string' ? data['url'] : ''
          const size = typeof data['size'] === 'number' ? data['size'] : undefined
          return json({ ok: true, data: { path, url: path, filename, ...(size === undefined ? {} : { size }) } })
        } catch (error) {
          return json({ ok: false, error: errorText(error) })
        }
      },
    }))
    tree.add(new CapacityNode({
      name: FILE_DOWNLOAD,
      type: 'ACTIVE',
      description: '把服务器本地文件下载到硬件，返回硬件落盘路径。',
      input: FILE_INPUT_SCHEMA,
      output: FILE_OUTPUT_SCHEMA,
      call: async (input) => {
        const target = resolveTarget(isRecord(input) ? input['device'] : undefined)
        if (!target.ok) return json({ ok: false, error: target.error })
        const params = isRecord(input) ? input : {}
        const filename = typeof params['filename'] === 'string' ? params['filename'] : ''
        const sourcePath = typeof params['source_path'] === 'string' ? params['source_path'] : ''
        if (filename === '' || sourcePath === '') {
          return json({ ok: false, error: 'filename and source_path are required' })
        }
        const destPath = typeof params['dest_path'] === 'string' ? params['dest_path'] : undefined
        try {
          const result = await deps.streams.sendFile(
            target.entry.mac,
            'file.download',
            { filename, ...(destPath === undefined ? {} : { dest_path: destPath }) },
            sourcePath,
            sendFrameOf(target.entry),
          )
          return json({ ok: true, data: { path: result.path, size: result.size } })
        } catch (error) {
          return json({ ok: false, error: errorText(error) })
        }
      },
    }))
  }

  function resolveTarget(device: unknown): { ok: true; entry: DeviceEntry } | { ok: false; error: string } {
    const target = deps.registry.getTarget(typeof device === 'string' && device !== '' ? device : undefined)
    if (target.found) return { ok: true, entry: target.entry }
    if (target.reason === 'none') {
      return { ok: false, error: typeof device === 'string' && device !== '' ? 'device not found' : 'no device online' }
    }
    return { ok: false, error: 'device unspecified and multiple online' }
  }

  async function fetchActionMap(entry: DeviceEntry): Promise<Map<string, string>> {
    const sendFrame = sendFrameOf(entry)
    for (let attempt = 0; attempt <= MAX_RESTARTS; attempt += 1) {
      const actions = new Map<string, string>()
      let cursor = ''
      let version: number | undefined
      let restart = false
      let pages = 0
      for (;;) {
        pages += 1
        if (pages > MAX_PAGES) throw new Error('events.list page limit exceeded')
        const page = await deps.streams.request(
          entry.mac,
          'events.list',
          cursor === '' ? {} : { cursor },
          sendFrame,
        )
        if (isRecord(page) && page['error'] === 'cursor_stale') {
          restart = true
          break
        }
        const pageVersion = isRecord(page) ? page['version'] : undefined
        if (typeof pageVersion === 'number') {
          if (version === undefined) version = pageVersion
          else if (pageVersion !== version) {
            restart = true
            break
          }
        }
        const items = isRecord(page) && Array.isArray(page['items'])
          ? page['items']
          : Array.isArray(page) ? page : []
        for (const item of items) {
          if (!isRecord(item)) continue
          const name = typeof item['name'] === 'string' ? item['name'] : ''
          if (name === '') continue
          const action = actionOf(name)
          if (action === '' || actions.has(action)) continue
          actions.set(action, name)
        }
        const next = isRecord(page) ? page['nextCursor'] : undefined
        if (typeof next === 'string' && next !== '') {
          cursor = next
          continue
        }
        return actions
      }
      if (!restart) return actions
    }
    throw new Error('events.list version unstable')
  }

  function buildCapacities(entry: DeviceEntry, actions: Map<string, string>): EndpointCapacity[] {
    const sendFrame = sendFrameOf(entry)
    const capacities: EndpointCapacity[] = []
    for (const [action, hardwareName] of actions) {
      capacities.push({
        name: `capacity.${action}`,
        type: 'ACTIVE',
        description: action,
        input: ACTION_INPUT_SCHEMA,
        output: ACTION_OUTPUT_SCHEMA,
        call: async (input) => {
          try {
            const params = isRecord(input) ? input : {}
            const data = await deps.streams.request(entry.mac, hardwareName, params, sendFrame)
            return json({ ok: true, data })
          } catch (error) {
            return json({ ok: false, error: errorText(error) })
          }
        },
      })
    }
    const actionNames = [...actions.keys()]
    // TODO: 预设行为目前对所有 folotoy 设备写死。后续按设备/Role 差异化：
    // 由 Endpoint 侧（设备能力表或设备上报）提供；Server/Client/Agent 的 role.info 不带预设行为。
    const presetBehavior = [
      '<预设行为>',
      '按设备 IP 所在地时区和天气维护屏幕：',
      '- 00:00～07:00 睡觉：角色用睡觉动画，背景用黑夜。',
      '- 晴天用晴天背景；雨天用雨天背景；夜间用黑夜背景。',
      '- 早饭/午饭/晚饭时段用吃饭动画。',
      '- 其余时段选择当下最合适的角色动画，不要求轮换。',
      '执行前先 capacity.anim.list（分页）和 capacity.anim.playing；当前已是目标就不调用，需要变化才 capacity.anim.play({ name, type })，type 0=角色、1=背景。',
      '</预设行为>',
    ].join('\n')
    const deviceInfo = `FoloToy 硬件设备 ${entry.deviceName}（${entry.mac}，IP ${entry.ip}）。`
      + `可用动作：${actionNames.length > 0 ? actionNames.join('、') : '无'}。`
      + '每个动作的参数与说明用 capacity.list 查看。\n'
      + presetBehavior
    capacities.push({
      name: ROLE_INFO_CAPACITY,
      type: 'ACTIVE',
      description: ROLE_INFO_DESCRIPTION,
      output: ROLE_INFO_OUTPUT,
      call: async () => json({ detail: deviceInfo }),
    })
    capacities.push({
      name: NOTIFY_AGENT,
      type: 'PASSIVE',
      description: '把硬件 push 构造为投递给 Agent 的载荷，本地调用。',
      input: NOTIFY_INPUT_SCHEMA,
      output: NOTIFY_OUTPUT_SCHEMA,
      call: async (message, context) => {
        context.reply.prompt = 'FoloToy 硬件事件'
        return message ?? null
      },
    })
    return capacities
  }

  async function sendNotify(role: Role, mac: string, action: string, payload: unknown): Promise<void> {
    const record = isRecord(payload) ? payload : {}
    const reply: Option = {}
    try {
      const output = await role.call(NOTIFY_AGENT, json({
        action,
        hw: record['hw'] ?? null,
        meta: isRecord(record['meta']) ? record['meta'] : {},
      }), { reply })
      handle.notify({
        mode: 'notify',
        target: Role.fromInfo({ identity: 'Agent' }),
        source: role,
        capacity_name: NOTIFY_AGENT,
        output,
        options: reply,
      })
    } catch (error) {
      log.error({ event: 'touchpoint.notify.failed', source: { method: 'notifyMessage' }, mac }, error)
    }
  }

  return {
    async online() {
      if (disposed) return
      await handle.online()
    },

    async offline() {
      if (disposed) return
      await handle.offline()
    },

    async connect(entry) {
      if (disposed) return
      try {
        await handle.online()
        if (disposed) return
        const actions = await fetchActionMap(entry)
        const role = await handle.registerEndpoint(
          { id: entry.mac, name: entry.deviceName, ip: entry.ip },
          buildCapacities(entry, actions),
        )
        roles.set(entry.mac, role)
        const queued = pending.get(entry.mac) ?? []
        pending.delete(entry.mac)
        for (const item of queued) void sendNotify(role, entry.mac, item.action, item.payload)
      } catch (error) {
        pending.delete(entry.mac)
        log.error({ event: 'touchpoint.endpoint.register.failed', source: { method: 'connect' }, mac: entry.mac }, error)
      }
    },

    disconnect(mac) {
      if (disposed || !roles.has(mac)) return
      roles.delete(mac)
      pending.delete(mac)
      void handle.unregisterEndpoint(mac).catch((error: unknown) => {
        log.error({ event: 'touchpoint.endpoint.unregister.failed', source: { method: 'disconnect' }, mac }, error)
      })
    },

    notifyMessage(mac, action, payload) {
      if (disposed) return
      const role = roles.get(mac)
      if (role === undefined) {
        const queue = pending.get(mac) ?? []
        queue.push({ action, payload })
        pending.set(mac, queue)
        return
      }
      void sendNotify(role, mac, action, payload)
    },

    async dispose() {
      if (disposed) return
      disposed = true
      pending.clear()
      for (const mac of [...roles.keys()]) {
        try {
          await handle.unregisterEndpoint(mac)
        } catch (error) {
          log.error({ event: 'touchpoint.endpoint.unregister.failed', source: { method: 'dispose' }, mac }, error)
        }
      }
      roles.clear()
      await handle.dispose()
    },
  }
}
