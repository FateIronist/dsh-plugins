// PDT e2e fakes: fake NapCat (OneBot 11 ws+http :3000, control :4399) + fake OpenAI (:4100).
// All inbound traffic is appended to evidence JSONL files under $PDT_EV_DIR (default
// /tmp/dsh-e2e-pdt/evidence/).
// 阶段②扩展（默认行为与阶段①完全一致）：
// - POST /ctl  { wsToken, hangActions, getFileFail, drop }  故障注入控制
// - POST /emit-raw  原始文本帧（非法 JSON 用）
// - GET  /drop      断开全部 ws 客户端（重连用）
// - ws 握手 verifyClient：ctl.wsToken 非空时校验 Bearer，不符 401
// - POST /<action> 命中 hangActions 时挂死不响应（transport 超时用）
// - /get_file 故障开关 getFileFail（retcode 1404）
// - LLM 触发词 PDT_CALLX<n>：单次响应并发下发 n 个 napcat_call（绕过按会话去重）
// - llm-requests.jsonl 增加 toolResults 字段（role=tool 消息文本，超时 phase 断言用）
import http from 'node:http'
import { mkdirSync, appendFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const PLUGINS = process.env.DSH_PLUGINS ?? resolve(HERE, '../../../../../../')
const RUNTIME = '/tmp/dsh-e2e-pdt'
const EV = process.env.PDT_EV_DIR ?? `${RUNTIME}/evidence`
mkdirSync(EV, { recursive: true })

const require = createRequire(resolve(PLUGINS, 'dsh-qq-napcat/package.json'))
const { WebSocketServer } = require('ws')

const log = (file, rec) => appendFileSync(`${EV}/${file}`, JSON.stringify({ at: Date.now(), ...rec }) + '\n')

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
)

// ---- 故障注入控制态（阶段②） ----
const ctl = { wsToken: null, hangActions: new Set(), getFileFail: false }

// ---- fake OpenAI (:4100) ----
// Behavior: if the conversation's last user text contains PDT_CALL → tool_call napcat_call
// (once per conversation); PDT_MEDIA → tool_call media_analyze (once);
// PDT_CALLX<n> → n × napcat_call in ONE assistant message (bypasses dedup, 并发执行).
// If last message is a tool result → final plain text. Otherwise plain text PDT-OK.
const toolDonePerConv = new Map() // key → Set of tool names already issued
const convKeyOf = (body) => {
  const sid = body.user ?? body.metadata?.session_id ?? ''
  return sid || JSON.stringify(body.messages?.slice(0, 1))
}
const lastUserText = (body) => {
  for (let i = body.messages.length - 1; i >= 0; i--) {
    const m = body.messages[i]
    if (m.role !== 'user') continue
    if (typeof m.content === 'string') return m.content
    if (Array.isArray(m.content)) return m.content.map((c) => c.text ?? '').join('')
  }
  return ''
}
/** 全部 user 消息文本拼接（触发词可能在 time-context 之前的正文里）。 */
const allUserText = (body) => {
  let out = ''
  for (const m of body.messages ?? []) {
    if (m.role !== 'user') continue
    if (typeof m.content === 'string') out += m.content + '\n'
    else if (Array.isArray(m.content)) out += m.content.map((c) => c.text ?? '').join('') + '\n'
  }
  return out
}
const lastIsTool = (body) => body.messages.length > 0 && body.messages[body.messages.length - 1].role === 'tool'

function decide(body) {
  const key = convKeyOf(body)
  const done = toolDonePerConv.get(key) ?? new Set()
  toolDonePerConv.set(key, done)
  if (lastIsTool(body)) {
    return { kind: 'text', text: 'PDT-FINAL 工具已执行完毕。' }
  }
  const text = allUserText(body)
  // 历史 user 消息可能残留旧触发词：取最后一次出现（最新一条消息在拼接尾部）
  const multiMatches = [...text.matchAll(/PDT_CALLX(\d+)/g)]
  const multi = multiMatches[multiMatches.length - 1]
  if (multi) {
    const n = Math.max(1, Math.min(8, Number(multi[1])))
    return {
      kind: 'tools',
      tools: Array.from({ length: n }, (_, i) => ({
        id: `call_pdt_x${i + 1}`,
        type: 'function',
        function: {
          name: 'napcat_call',
          arguments: JSON.stringify({
            action: 'send_private_msg',
            params: { user_id: '10086', message: [{ type: 'text', text: `PDT 回复x${i + 1}` }] },
          }),
        },
      })),
    }
  }
  if (text.includes('PDT_CALL') && !done.has('napcat_call')) {
    done.add('napcat_call')
    return {
      kind: 'tools',
      tools: [{
        id: 'call_pdt_1',
        type: 'function',
        function: {
          name: 'napcat_call',
          arguments: JSON.stringify({
            action: 'send_private_msg',
            params: { user_id: '10086', message: [{ type: 'text', text: 'PDT 回复' }] },
          }),
        },
      }],
    }
  }
  if (text.includes('PDT_MEDIA') && !done.has('media_analyze')) {
    done.add('media_analyze')
    return {
      kind: 'tools',
      tools: [{
        id: 'call_pdt_2',
        type: 'function',
        function: {
          name: 'media_analyze',
          arguments: JSON.stringify({ input: `${RUNTIME}/media/pdt.png`, prompt: '图里有什么' }),
        },
      }],
    }
  }
  return { kind: 'text', text: 'PDT-OK 收到。' }
}

const llmServer = http.createServer((req, res) => {
  if (req.method !== 'POST' || req.url !== '/v1/chat/completions') {
    res.writeHead(404).end('{}')
    return
  }
  let raw = ''
  req.on('data', (c) => { raw += c })
  req.on('end', () => {
    let body
    try { body = JSON.parse(raw) } catch { res.writeHead(400).end('{}'); return }
    const decision = decide(body)
    const toolTexts = (body.messages ?? [])
      .filter((m) => m.role === 'tool')
      .map((m) => typeof m.content === 'string' ? m.content : JSON.stringify(m.content))
      .join('\n')
    log('llm-requests.jsonl', {
      kind: 'llm-request',
      model: body.model,
      stream: body.stream === true,
      toolCount: Array.isArray(body.tools) ? body.tools.length : 0,
      toolNames: Array.isArray(body.tools) ? body.tools.map((t) => t.function?.name ?? t.name) : [],
      decision: decision.kind === 'tools' ? `tools:${decision.tools.length}` : decision.kind === 'tool' ? 'tool' : 'text',
      lastUserText: lastUserText(body).slice(0, 500),
      allUserText: allUserText(body).slice(0, 20000),
      toolResults: toolTexts.slice(0, 20000),
      firstSystemIncludesAgentbase: typeof body.messages?.[0]?.content === 'string'
        ? body.messages[0].content.includes('companion-bot:agent-base')
        : JSON.stringify(body.messages?.[0]?.content ?? '').includes('companion-bot:agent-base'),
    })
    const model = body.model ?? 'pdt-fake-model'
    const finish = decision.kind === 'text' ? 'stop' : 'tool_calls'
    const message = decision.kind === 'text'
      ? { role: 'assistant', content: decision.text }
      // 非流式 envelope 的 tool_calls 全量列出
      : { role: 'assistant', content: null, tool_calls: decision.tools }
    if (body.stream === true) {
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' })
      const chunk = (obj) => res.write(`data: ${JSON.stringify(obj)}\n\n`)
      chunk({ id: 'chatcmpl-pdt', object: 'chat.completion.chunk', created: 1, model, choices: [{ index: 0, delta: { role: 'assistant' }, finish_reason: null }] })
      if (decision.kind !== 'text') {
        // 多工具并发时每个 tool_call 必须有独立 index（客户端按 index 重组参数流）
        decision.tools.forEach((tool, ti) => {
          chunk({ id: 'chatcmpl-pdt', object: 'chat.completion.chunk', created: 1, model, choices: [{ index: 0, delta: { tool_calls: [{ index: ti, id: tool.id, type: 'function', function: { name: tool.function.name, arguments: '' } }] }, finish_reason: null }] })
          const args = tool.function.arguments
          for (let i = 0; i < args.length; i += 8) {
            chunk({ id: 'chatcmpl-pdt', object: 'chat.completion.chunk', created: 1, model, choices: [{ index: 0, delta: { tool_calls: [{ index: ti, function: { arguments: args.slice(i, i + 8) } }] }, finish_reason: null }] })
          }
        })
      } else {
        chunk({ id: 'chatcmpl-pdt', object: 'chat.completion.chunk', created: 1, model, choices: [{ index: 0, delta: { content: decision.text }, finish_reason: null }] })
      }
      chunk({ id: 'chatcmpl-pdt', object: 'chat.completion.chunk', created: 1, model, choices: [{ index: 0, delta: {}, finish_reason: finish }] })
      res.write('data: [DONE]\n\n')
      res.end()
    } else {
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({
        id: 'chatcmpl-pdt', object: 'chat.completion', created: 1, model,
        choices: [{ index: 0, message, finish_reason: finish }],
        usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
      }))
    }
  })
})
llmServer.listen(4100, '127.0.0.1')

// ---- fake NapCat HTTP + WS (:3000) ----
const napcat = http.createServer((req, res) => {
  const url = req.url ?? '/'
  if (url.startsWith('/PDT-media/')) {
    log('napcat-http.jsonl', { kind: 'media-get', method: req.method, url })
    res.writeHead(200, { 'Content-Type': 'image/png', 'Content-Length': PNG.length })
    res.end(req.method === 'HEAD' ? undefined : PNG)
    return
  }
  if (req.method === 'POST') {
    let raw = ''
    req.on('data', (c) => { raw += c })
    req.on('end', () => {
      let body
      try { body = JSON.parse(raw) } catch { body = {} }
      // 阶段②故障注入：命中 hangActions 的请求挂死不响应
      if (ctl.hangActions.has(url.slice(1))) {
        log('napcat-http.jsonl', { kind: 'api-hang', action: url.slice(1), body })
        return
      }
      log('napcat-http.jsonl', { kind: 'api', action: url.slice(1), body })
      if (url === '/get_file') {
        res.writeHead(200, { 'Content-Type': 'application/json' })
        if (ctl.getFileFail) {
          res.end(JSON.stringify({ status: 'failed', retcode: 1404, wording: 'file not found', data: null }))
          return
        }
        res.end(JSON.stringify({ status: 'ok', retcode: 0, data: { file: 'pdt.bin', url: 'http://127.0.0.1:3000/PDT-media/pic.png' } }))
        return
      }
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ status: 'ok', retcode: 0, data: { message_id: 778899 } }))
    })
    return
  }
  res.writeHead(404).end('{}')
})

const wss = new WebSocketServer({
  server: napcat,
  // 阶段②：token 校验（ctl.wsToken 为空 = 不校验，阶段①行为不变）
  verifyClient: (info) => {
    if (ctl.wsToken === null) return true
    const ok = info.req.headers.authorization === `Bearer ${ctl.wsToken}`
    log('napcat-ws.jsonl', { kind: ok ? 'ws-connected' : 'ws-rejected', headers: info.req.headers })
    return ok
  },
})
const clients = new Set()
wss.on('connection', (ws, req) => {
  clients.add(ws)
  log('napcat-ws.jsonl', { kind: 'ws-connected', headers: req.headers })
  ws.on('close', () => { clients.delete(ws); log('napcat-ws.jsonl', { kind: 'ws-closed' }) })
  ws.on('error', (e) => log('napcat-ws.jsonl', { kind: 'ws-error', error: String(e) }))
})
napcat.listen(3000, '127.0.0.1')

// ---- control (:4399) ----
const control = http.createServer((req, res) => {
  res.writeHead(200, { 'Content-Type': 'application/json' })
  if (req.method === 'POST' && req.url === '/emit') {
    let raw = ''
    req.on('data', (c) => { raw += c })
    req.on('end', () => {
      const event = JSON.parse(raw)
      log('napcat-ws.jsonl', { kind: 'ws-emit', event })
      for (const ws of clients) ws.send(JSON.stringify(event))
      res.end(JSON.stringify({ sent: clients.size }))
    })
    return
  }
  // 阶段②：原始文本帧（非法 JSON / 边界帧）
  if (req.method === 'POST' && req.url === '/emit-raw') {
    let raw = ''
    req.on('data', (c) => { raw += c })
    req.on('end', () => {
      log('napcat-ws.jsonl', { kind: 'ws-emit-raw', raw: raw.slice(0, 200) })
      for (const ws of clients) ws.send(raw)
      res.end(JSON.stringify({ sent: clients.size }))
    })
    return
  }
  // 阶段②：断开全部客户端（重连退避用）
  if (req.url === '/drop') {
    for (const ws of clients) ws.terminate()
    log('napcat-ws.jsonl', { kind: 'ws-dropped-by-ctl' })
    res.end(JSON.stringify({ dropped: clients.size }))
    return
  }
  // 阶段②：故障注入控制
  if (req.method === 'POST' && req.url === '/ctl') {
    let raw = ''
    req.on('data', (c) => { raw += c })
    req.on('end', () => {
      const body = JSON.parse(raw)
      if ('wsToken' in body) ctl.wsToken = body.wsToken
      if ('hangActions' in body) ctl.hangActions = new Set(body.hangActions)
      if ('getFileFail' in body) ctl.getFileFail = body.getFileFail === true
      if (body.drop === true) for (const ws of clients) ws.terminate()
      log('napcat-ws.jsonl', { kind: 'ctl-applied', body })
      res.end(JSON.stringify({ ok: true, ctl: { wsToken: ctl.wsToken, hangActions: [...ctl.hangActions], getFileFail: ctl.getFileFail } }))
    })
    return
  }
  if (req.url === '/connections') {
    res.end(JSON.stringify({ count: clients.size }))
    return
  }
  res.end('{}')
})
control.listen(4399, '127.0.0.1')

console.log('fakes up: napcat=:3000 control=:4399 llm=:4100 ev=' + EV)
