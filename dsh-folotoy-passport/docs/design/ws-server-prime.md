# ws-server-prime.md

节与节之间用 `---` 分割线；每节开头用引用块行说明本节主体，不用 markdown 标题分节。

---

> **设计（用户专属）**

> **红线规则**：本节仅且只能由用户维护，AI 不得做任何修改——包括改错别字、补条目、调措辞。AI 发现本节有误或需变更，只能向用户报告、由用户亲手修改。违反此规则，本文档失效。

这部分的理念是，将自然语言作为高级编程语言，由 AI 将自然语言编译成各色编程语言，此时黑盒就能极大削弱。
因此这里会有详细的架构设计、机制设计、运行逻辑，并随着深入不断细化。
AI 必须完全收敛到该设计，对任何一个句子都必须遵守，哪怕它是错的也必须先向用户汇报，让用户修改该部分，然后才继续收敛。

0. 顶层抽象
   - folotoy-passport 是触点：硬件侧由 WS 服务器处理，能力与通知经 touchpoint server 交给 Agent（契约见 `touchpoint-server-prime.md`）。
1. 架构
   - 插件加载后在本地启动一个 WS 和一个 HTTP 服务器，可配置两者端口（非 volatile，默认都是 47213）。
   - 边界：WS 服务器只负责硬件连接、pull/push 流与本地化；触点能力树、上下线通知、消息投递由 touchpoint server 承载。
2. 机制
   - 服务器侧：
      - 本地化服务：约定在 `$datahome/folotoy-passport/ws-server/localize/<日期>/<原始文件名>-<timestamp>.<后缀>`。每当硬件向服务器推送文件都下载在这里，然后再将上述地址作为 url 发给 Agent。该目录可配置文件清理规则（volatile），默认只保留 7d，每次硬件向服务器推送文件完成后都顺手检查并清理。
      - 能力快照：设备上线时按 cursor 分页拉硬件 `events.list`，校验 `version` / `cursor_stale`，稳定后交给 touchpoint server 注册该设备的 Endpoint 能力表。
      - 入站推送：硬件 push 在本地化完成后交给 touchpoint server 的 `capacity.notify.agent`，不再 wake、不再直接 publish。
      - 上下线：HTTP server 真正 listening 后显式 `touchpoint.online()`，停止时 `offline()`；设备连接建立 / 关闭 / 心跳超时驱动 Endpoint 注册 / 注销，由框架广播 `capacity.perceive.online/offline`。
      - QR / 文件：由 touchpoint server 的 `capacity.qr.parse` / `capacity.file.upload` / `capacity.file.download` 承载；WS 只提供流与本地化。
      - HTTP `/req` 仅保留为本地调试与兼容入口，Agent 调用不经它。
   - 硬件侧：
     - 协议如下：
     - 任何一方都保证一次请求的整个包（包括所有内容）大小不超过 2KB，无论是请求还是响应。

   ```
   // 角色：client = 硬件；server = Node 插件。
   // reqId：UUID；JSON 用字符串，binary 用 16B 原始字节。
   // 事务：请求方发起，接收方响应；一个事务最多一条流。
   // 请求流完成并 FIN 后，才能开始响应流；禁止双向同时流。
   // 非流式：JSON 单帧。
   // 流式：仅 file + binary。
   //
   // 包大小：任何单帧（JSON 或 binary）≤ 2048B。
   // JSON 结果单帧（≤ pull_chunk_size）；列表结果用 cursor(偏移) / limit 分页，返回 nextCursor；JSON 不得拆成多帧。
   // binary 头：[16B reqId][u16 seq][u16 chunks][u32 size]，小端，24B；
   //   payload ≤ 2024B；chunks = 1 + ceil(size / 2024)；size=123456 → chunks=62。
   //
   // ACK：{ reqId, ack:n }，累计确认 n 及之前；
   //      { reqId, nack:n } 请求重发第 n 块（可选）；
   //      最后一块 ACK 带 fin:true，且允许携带可选业务结果：
   //        成功 { reqId, ack:n, fin:true, ok:true, data:{ path, size, sha256?, url? } }
   //        失败 { reqId, ack:n, fin:true, ok:false, error:{code,message} }
   //      ok/data/error 可选；只带 { ack, fin:true } 仍合法，用不用由业务决定。
   //      最终 ACK 由文件接收方（写入方）发出，同时是最后一块确认。
   // 失败：流开始前 { reqId, ok:false, error }；流开始后最终 ACK 带 ok:false。
   // 取消：error.code="cancelled"。
   // 发送方 ACK 超时重发；接收方乱序回最后一个连续 ack；最终 ACK 丢失时发送方重发最后一块，接收方重发最终 ACK。
   // begin(seq=0) 必须 ACK 后才发数据。

   // ================= 非流式 =================
   请求方 → 接收方: { "reqId": "uuid", "name": "...", "payload": { ... }, "seq": 0 }
   接收方 → 请求方: { "reqId": "uuid", "ok": true, "streamable": false, "data": "..." }

   // ================= 接收方 返回流式 =================
   请求方 → 接收方: { "reqId": "uuid", "name": "...", "payload": { ... }, "seq": 0 }

   接收方 → 请求方: { "reqId": "uuid", "ok": true, "streamable": true,
                      "kind": "file", "enc": "binary",
                      "meta": { "filename": "voice.wav" },
                      "size": 123456, "chunks": 62, "seq": 0 }
   请求方 → 接收方: { "reqId": "uuid", "ack": 0 }

   接收方 → 请求方: [16B reqId][u16 seq=1][u16 chunks=62][u32 size=123456][raw bytes ...]
   请求方 → 接收方: { "reqId": "uuid", "ack": 1 }

   ...

   请求方 → 接收方: { "reqId": "uuid", "ack": 61, "fin": true, "ok": true,
                      "data": { "path": "...", "size": 123456 } }

   // ================= 请求方 流式 =================
   请求方 → 接收方: { "reqId": "uuid", "name": "...", "streamable": true,
                      "kind": "file", "enc": "binary",
                      "meta": { "filename": "voice.wav" },
                      "size": 123456, "chunks": 62, "seq": 0 }
   接收方 → 请求方: { "reqId": "uuid", "ack": 0 }

   请求方 → 接收方: [16B reqId][u16 seq=1][u16 chunks=62][u32 size=123456][raw bytes ...]
   接收方 → 请求方: { "reqId": "uuid", "ack": 1 }

   ...

   接收方 → 请求方: { "reqId": "uuid", "ack": 61, "fin": true, "ok": true,
                      "data": { "path": "...", "size": 123456 } }

   // 失败 / 取消
   // 流开始前：{ "reqId":"uuid", "ok":false, "error":{ "code":"...", "message":"..." } }
   // 流开始后：{ "reqId":"uuid", "ack":61, "fin":true, "ok":false, "error":{ "code":"...", "message":"..." } }
   ```




---

> **实现同步（AI 可维护）**

本节是「设计」编译成代码的结果。写本节前先读「设计」，只同步、不扩 scope。当前代码已迁移到 touchpoint server。

文件结构（相对插件根）：

- `src/index.ts`——插件入口：注册 seed、`folotoyPassport` conf；conf ready 后委托 `src/ws-server/index.ts`。
- `src/ws-server/index.ts`——装配：读 `touchpoint.clientId`（空则收件不启动）；创建 registry / localize / streams / touchpoint server / dispatch；`startServer` 的 `onConnect` → `touchpoint.connect`，`onDisconnect` → `touchpoint.disconnect`；push 经 `deliverPush` 交给 `notifyMessage`。
- `src/ws-server/server.ts`——WS + HTTP 同端口；upgrade `/ws` 校验 token；pull / push / ACK 分拣；每连接记录 `lastPingAt`，10s 扫描，连续 10 次未 ping 则 `terminate()`；close / error 比对 socket 后 `onDisconnect`；HTTP `/req` 保留为调试入口。
- `src/ws-server/registry.ts`——设备实时注册表：MAC 主键、deviceName 索引、socket、connectedAt。
- `src/ws-server/stream.ts`——pull / push 流表、`kind:file` 二进制流、`sendFile`。
- `src/ws-server/dispatch.ts`——入站分拣；完整 push 交 `onPush` / `onLegacyPush`。
- `src/ws-server/qr.ts`——二维码解析 `parseQrImage`。
- `src/ws-server/localize.ts`——本地化落盘与清理。
- `src/touchpoint/server.ts`——touchpoint server：`createTouchpointServer` + `startTransport`、显式 `online/offline`、每设备 `registerEndpoint`、`events.list` 快照、动作能力、`capacity.notify.agent`、QR / 文件 server 能力。
- `src/conf.ts`——`folotoyPassport` schema，含 `touchpoint.clientId` / `requestTimeoutMs`。
- `seed/companion-bot/system/touchpoint/folotoy-passport.md`——触点提示词。
- `seed/conf/conf.yml`——`touchpoint` 配置与提示词条目。
- 已删除：`src/ws-server/capability.ts`、`presence.ts`（能力与上下线通知由 touchpoint server 接管）。

协议实现约定（交付点已改为 touchpoint）：

- pull：服务器首包 `{reqId,mode:'pull',name,payload,seq:0}`；硬件返回 `{reqId,mode:'pull',ok,streamable,kind,size,chunks,seq,data}`；收齐后结果交给 touchpoint 能力回调。
- push 小包：`{reqId,mode:'push',name,payload}`，服务器 ACK。
- push 大包：首帧带 `payload` 元信息 + `seq:0,data`；服务器逐块 ACK；最后一块 ACK 在落盘/拼接校验后发出；完整 push 交 `deliverPush` → touchpoint `notifyMessage`。
- 文件上传/下载：由 touchpoint server 的 `capacity.file.upload` / `capacity.file.download` 调 `streams.request` / `streams.sendFile`；不再走旧 `capacity.act` 前缀。
- 能力发现：由 touchpoint 的 `capacity.list` / `capacity.perceive.endpoints.list` 取代 `folotoy-passport.capacity.list`。
- 上下线：Server 在 HTTP listening 后显式 `online()`、停止时 `offline()`；Endpoint 上下线由 SDK `capacity.perceive.online/offline` 通知，不再直接 publish presence。
- QR：`capacity.qr.parse`（server 能力）。
- JSON 结果单帧（≤ `pull_chunk_size`），不做流式分块；列表命令 `events.list` / `anim.list` 支持 `cursor`（偏移）/ `limit` 与 `nextCursor`。服务端的 events 快照按 `nextCursor` 循环拉取，Agent 动作由 Agent 自行翻页。
- 固定长度字符串缓冲区（如 `ANIM_DESC_MAX=64`）截断时必须落在 UTF-8 字符边界上：`copy_bounded` 在截断点回退续字节。否则 desc 尾部会出现非法 UTF-8，`anim.list` 的 JSON 在接收端被替换后 `size` 差 1 字节。
- 断线/超时：按 mac 清未完成流；不做断点续传。

请求链（Agent → 硬件）：

1. Agent `touchpoint_call`，target=endpoint、capacity_name=`capacity.<action>`、input 为硬件事件参数。
2. Client → Server → 端点分发 → ACTIVE 能力 call → `streams.request(mac, 原硬件事件名, input)`。
3. 服务器按 `seq` 逐块拉取；`kind:'json'` 拼接解析，`kind:'file'` 落 localize。
4. 结果 `{ ok, data?, error? }` 沿传输返回。

推送链（硬件 → Agent）：

1. 硬件 push → 流表 ACK / 拼接 / 落盘。
2. 完整 push → `deliverPush` → `touchpoint.notifyMessage(mac, action, { hw, meta })`。
3. 端点已注册 → `capacity.notify.agent` 本地构造 → `handle.notify` → Client → Agent；未注册则暂存到注册完成。

文件传输链：

1. 上传：Agent 调 `capacity.file.upload`（server 能力）→ 服务器 pull 硬件 `file.upload` → localize → 返回服务器路径。
2. 下载：Agent 调 `capacity.file.download`（server 能力）→ 服务器 `sendFile` 下发 → 硬件最终 ACK 回硬件路径。

当前状态：单测 / 集成 27/27、typecheck、build 通过；真实硬件链路待部署后验证。

---

> **依赖**

1. 官方机制 / 第三方包：
   - `ws`（npm）——WS 服务器与客户端
   - `jimp`（npm）——二维码图片解码为 RGBA
   - `jsqr`（npm）——从 RGBA 像素解出二维码文本
   - `qrcode`（npm）——按解码文本重新生成二维码矩阵
   - Node.js `node:http`——同端口 HTTP 服务（`/req` 本地入口）
   - Node.js `node:crypto`——reqId 生成（`randomUUID`）
2. 自研机制：
   - `@fateironist/dsh-touchpoint`（同作者）：createTouchpointServer、EventCenterServerTransport、CapacityNode、Role、Message
   - `@fateironist/dsh-event-center`（同作者）：dsh-touchpoint 的传输使用；本插件只通过 ctx.eventCenter 注入
   - `@fateironist/dsh-base`（同作者）：moduleLog、readLive、conf 读取、datahome 路径获取
   - `@deepseek-ai/cordis`（官方 harness 包）：Context / inject
   - `@deepseek-ai/schemastery`（官方 harness 包）：配置 schema 与 volatile 标记

3. 位置例外：
   - `$datahome/folotoy-passport/ws-server/localize/`——文件内容落盘目录
   - `seed/companion-bot/system/touchpoint/folotoy-passport.md` → `$datahome/companion-bot/system/touchpoint/folotoy-passport.md`——触点提示词注入源

只记直接机制依赖，不考虑间接依赖。

---

> **配置**

机制占用的 conf.yml 字段以 yml 代码块全例呈现（只列本机制字段，不抄全局）；每行行尾注释两档之一：`# volatile：作用`（保存即生效，不重挂）或 `# 挂载期：作用`（改动重挂所在行）。volatile 判定以 schema 的 `.volatile()` 为唯一依据。

```yml
folotoyPassport:
  wsServer:
    host: '127.0.0.1'        # 挂载期：WS + HTTP 同端口监听地址
    port: 47213              # 挂载期：WS + HTTP 同端口监听端口
    token: ''                # volatile：upgrade /req 校验 token，空则允许无认证连接
  req:
    timeoutMs: 30000         # volatile：服务器等硬件完整响应/流的总窗口
  localize:
    retentionDays: 7         # volatile：本地文件保留天数，每次落盘后顺手清理过期目录
  touchpoint:
    clientId: ''             # 挂载期：= touchpoint.clients[].sessionId；空则收件不启动
    requestTimeoutMs: 30000  # 挂载期：请求超时
```

> 上述字段由本包 `seed/conf/conf.yml` 贡献；启动时各插件 seed/conf 先合并，再整份覆盖 conf.yml；`cordis.patch.yml` 只保留装配行。

---

> **修订记录**

谁、何时、改了哪个部分、一句概括。设计部分的修改只有用户能记。

- 2026-11-23 AI：创建 ws-server-prime.md，设计节按既有口径保留，实现同步节填写 ws-server 文件结构、请求链/推送链、依赖、配置全例；待用户拍板。
- 2026-11-23 AI：用户追加设计变更后同步实现同步节——推送链增加 `wake(ctx)` 阻塞唤醒、localize 文件名改为 `<原始文件名>-<timestamp>.<后缀>`、req 工具新增 `folotoy_passport_list`、registry 增加 `list()` 与 0 台/多台/指定不存在三种 409 文案；代码同步落地。
- 2026-11-23 AI：收敛检查 v4 修复后同步实现同步节——seed 注册挪到 `src/index.ts`（`../seed` 适配产物布局）、exports `./req` 指向 `./lib/req.js`、ws-server inject 补 wake 所需 agent 服务、req 子插件 inject `folotoyWsServer`；代码同步落地。
- 2026-11-24 AI（用户授权特例）：设计节端口配置补「（非 volatile）」、推送 event 统一为「（`name: companion-bot.agent`，group：*）」、文件清理规则补「（volatile）」，内容主体未动。
- 2026-11-26 AI：用户指令把插件配置迁入 `seed/conf/conf.yml`：新增 `folotoyPassport.*` 全量默认值；`cordis.patch.yml` 只留装配行。
- 2026-11-26 AI：按设计节的 pull/push/streamable/ACK 协议与触点模型重写实现同步：新增 `capability.ts`/`stream.ts`、pull 无 ACK / push 逐包 ACK、`kind/size/chunks/seq`、硬件 2KB buffer、2KB chunk 上限、5MB storage；记录设计节待修正项（`QQ 消息`、`qq-napcat.capacity.act`、pull ACK 误句、`mode`/`type`）；代码尚未落地，先同步文档。
- 2026-11-27 AI：全链路 capabilities e2e 13/13 PASS——pnpm profile `full-run/profiles/full-e2e`（全插件 tgz）、假 NapCat HTTP+WS、假 FoloToy 硬件；覆盖 qq-bot/qq-napcat/folotoy capacity 与 act、folotoy streamable pull、file localize、push 小包/大包 ACK。结果见 `docs/prime-design/dsh-plugins/e2e/结果/全链路-capabilities-2026-11-27.md`。
- 2026-11-27 AI：生产 ECS 部署完成（新 tgz 安装、旧 datahome/旧 deploy 删除、凭据合并进 seed/conf）；folotoy 硬件新固件已烧写并重连；qq-napcat 仍等 NapCat OneBot :3000。
- 2026-11-27 · 用户（对话口述，AI 改写）· 设计节硬件侧协议块：pull/push 统一 `mode`；新增 `kind:file` 二进制 body（JSON begin + 10 字节头 binary chunks）；修正 pull 段「回 ACK / push 完整」误句，pull 完成直接 reply、push 最后 ACK 后 wake+publish。
- 2026-11-27 · AI · 全链路 presence/QR 编码：新增 `presence.ts`、`qr.ts`，`server.ts` 10s ping 扫描 + 连续 10 次超时断开，`capability.ts` 增加 `presence.state` / `QR-Code.parse` 本地路由，`ws_link.c` ping 改 10s；单测 30/30、typecheck、build 通过，固件重建。
- 2026-11-28 · AI · 能力明细对齐 AI tool 形状：`input` 更名为 `parameters`，`event` 保持调用事件名；`parameters`/`output` 补字段级 description、枚举说明与 `additionalProperties`（硬件事件参数保持开放）；单测 30/30、typecheck 通过。
- 2026-11-30 · AI · 文件传输实现同步：Node `protocol.ts` 24B 二进制帧、`stream.ts` 文件拉取/下发、`server.ts` 二进制路由、`capability.ts` 新增 `file.upload`/`file.download`；C `ws_file.c/h` 与 `ws_link.c` 二进制收发；下载最终 ACK 回硬件路径，空文件立即完成；集成测试覆盖上传/下载/空文件，33/33 通过。
- 2026-12-01 · AI · 清理 push 文件流 base64 旧分支：`stream.ts` 收到 `kind:'file'` 的 push 直接回 `ok:false`，`index.ts` 删除旧小包 `file.push` base64 落盘兼容；单测改为断言拒绝。
- 2026-12-04 · AI（用户授权）· 设计节迁移到 touchpoint：WS 只负责设备连接 / pull-push 流 / 本地化；能力快照、上下线、notify.agent、QR / 文件交给 touchpoint server；删除旧 capability / presence / wake 注释。
- 2026-12-04 · AI · 实现同步 / 依赖 / 配置同步迁移：新增 `src/touchpoint/server.ts`，删除 `src/ws-server/capability.ts`、`presence.ts`；集成测试改写；27/27、typecheck、build 通过。
- 2026-12-05 · AI · 纠正 anim.list size 差 1 的处置：实际根因是 `ANIM_DESC_MAX=64` 截断中文描述时切断了 UTF-8 多字节字符，接收端替换残片后字节数差 1；`copy_bounded` 改为按 UTF-8 字符边界截断。服务端恢复严格 `size` 校验。
- 2026-12-05 · AI（用户拍板）· JSON 改为不做流式分块：JSON 单帧，超限由 `events.list` / `anim.list` 用 `cursor`（偏移）/ `limit` 分页并返回 `nextCursor`；服务端 JSON 流式分支改为拒绝，events 快照按页循环；Agent 动作由 Agent 自行翻页。
- 2026-12-06 · AI（用户特例授权）· 显式生命周期：HTTP server 真正 listening 后 `touchpoint.online()`，停止时 offline；设备连接只驱动 Endpoint 注册/注销；passport 0.1.5。
