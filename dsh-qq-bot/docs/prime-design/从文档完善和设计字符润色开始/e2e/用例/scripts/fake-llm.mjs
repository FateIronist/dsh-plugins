// PDT e2e fake OpenAI（openai-completions，SSE 流式）。触发词控制工具调用：
// - 文本含 PDT_QQSEND_ALL → 单次助手消息下发 8 个 qqbot_send 工具调用（覆盖八类）
// - 上一条是 tool 结果 → 纯文本收尾
// - 其余 → 纯文本
// sendBase（userId/msgId/file）由 driver 注入，供构造 qqbot_send 入参；不再从用户文本解析。
// 每次请求追加到 $PDT_EV_DIR/llm-requests.jsonl，供证据与断言（tools 清单 / system 提示词可见性）。
import http from 'node:http'
import { appendFileSync, mkdirSync } from 'node:fs'

export function startFakeLlm({ evDir, port = 4100, sendBase = { userId: 'user-1', msgId: 'm-send-1', file: '/tmp/pdt-no-file' } }) {
  mkdirSync(evDir, { recursive: true })
  const log = (rec) => appendFileSync(`${evDir}/llm-requests.jsonl`, JSON.stringify({ at: Date.now(), ...rec }) + '\n')

  const allUserText = (body) => {
    let out = ''
    for (const m of body.messages ?? []) {
      if (m.role !== 'user') continue
      out += (typeof m.content === 'string' ? m.content : Array.isArray(m.content) ? m.content.map((c) => c.text ?? '').join('') : '') + '\n'
    }
    return out
  }
  const lastIsTool = (body) => body.messages?.length > 0 && body.messages[body.messages.length - 1].role === 'tool'
  const systemText = (body) => {
    for (const m of body.messages ?? []) {
      if (m.role !== 'system') continue
      return typeof m.content === 'string' ? m.content : JSON.stringify(m.content)
    }
    return ''
  }
  const toolNames = (body) => Array.isArray(body.tools) ? body.tools.map((t) => t.function?.name ?? t.name) : []

  const ALL_TYPES = ['text', 'markdown', 'keyboard', 'image', 'voice', 'video', 'file', 'stream']
  function sendArgs(type, base) {
    const target = { scope: 'c2c', id: base.userId, msgId: base.msgId }
    const common = { target, type }
    switch (type) {
      case 'text': return { ...common, content: 'PDT 文本回复' }
      case 'markdown': return { ...common, content: '# PDT markdown', keyboard: { content: { rows: [] } } }
      case 'keyboard': return { ...common, content: 'PDT 按钮', keyboard: { content: { rows: [{ buttons: [{ id: '1', render_data: { label: 'ok', visited_label: 'ok', style: 1 }, action: { type: 2, data: '/ok', permission: { type: 2 } } }] }] } } }
      case 'image': return { ...common, media: { localPath: base.file } }
      case 'voice': return { ...common, media: { localPath: base.file } }
      case 'video': return { ...common, media: { localPath: base.file } }
      case 'file': return { ...common, media: { localPath: base.file, fileName: 'pdt.png' }, content: 'PDT 附件' }
      case 'stream': return { ...common, content: 'PDT 流式全文' }
      default: return common
    }
  }

  function decide(body) {
    if (lastIsTool(body)) return { kind: 'text', text: 'PDT-FINAL 工具已执行完毕。' }
    const text = allUserText(body)
    if (text.includes('PDT_QQSEND_ALL')) {
      return {
        kind: 'tools',
        tools: ALL_TYPES.map((type, i) => ({
          id: `call_pdt_${i}`, type: 'function',
          function: { name: 'qqbot_send', arguments: JSON.stringify(sendArgs(type, sendBase)) },
        })),
      }
    }
    return { kind: 'text', text: 'PDT-OK 收到。' }
  }

  const server = http.createServer((req, res) => {
    if (req.method !== 'POST' || !(req.url ?? '').endsWith('/chat/completions')) {
      res.writeHead(404).end('{}')
      return
    }
    let raw = ''
    req.on('data', (c) => { raw += c })
    req.on('end', () => {
      let body
      try { body = JSON.parse(raw) } catch { res.writeHead(400).end('{}'); return }
      const decision = decide(body)
      log({
        kind: 'llm-request',
        model: body.model,
        stream: body.stream === true,
        toolNames: toolNames(body),
        systemHead: systemText(body).slice(0, 400),
        systemHasQqBotSection: systemText(body).includes('<qq-bot:send>') || systemText(body).includes('qqbot_send'),
        decision: decision.kind === 'tools' ? `tools:${decision.tools.length}` : 'text',
        allUserText: allUserText(body).slice(0, 4000),
      })
      const model = body.model ?? 'pdt-fake-model'
      const finish = decision.kind === 'text' ? 'stop' : 'tool_calls'
      if (body.stream === true) {
        res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' })
        const chunk = (obj) => res.write(`data: ${JSON.stringify(obj)}\n\n`)
        chunk({ id: 'chatcmpl-pdt', object: 'chat.completion.chunk', created: 1, model, choices: [{ index: 0, delta: { role: 'assistant' }, finish_reason: null }] })
        if (decision.kind !== 'text') {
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
        const message = decision.kind === 'text'
          ? { role: 'assistant', content: decision.text }
          : { role: 'assistant', content: null, tool_calls: decision.tools }
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ id: 'chatcmpl-pdt', object: 'chat.completion', created: 1, model, choices: [{ index: 0, message, finish_reason: finish }], usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } }))
      }
    })
  })
  return new Promise((resolve) => server.listen(port, '127.0.0.1', () => resolve(server)))
}
