# touchpoint-server-prime.md

节与节之间用 `---` 分割线；每节开头用引用块行说明本节主体，不用 markdown 标题分节。

---

> **设计（用户专属）**

> **红线规则**：本节仅且只能由用户维护，AI 不得做任何修改——包括改错别字、补条目、调措辞。AI 发现本节有误或需变更，只能向用户报告、由用户亲手修改。违反此规则，本文档失效。

这部分的理念是，将自然语言作为高级编程语言，由 AI 将自然语言编译成各色编程语言，此时黑盒就能极大削弱。
因此这里会有详细的架构设计、机制设计、运行逻辑，并随着深入不断细化。
AI 必须完全收敛到该设计，对任何一个句子都必须遵守，哪怕它是错的也必须先向用户汇报，让用户修改该部分，然后才继续收敛。

1. 框架定位
   - 本文件以 touchpoint Server 侧框架为核心：先写框架提供什么、实现方要接什么，folotoy-passport 作为实现方实例。
   - 框架负责：Server 生命周期、Client ↔ Server 传输、消息路由、来源校验、能力树、上下线广播、消息构造。
   - 实现方负责：Server meta.id / clientId、每台硬件一个 Endpoint 的注册与能力表、入站推送、server 能力（QR / 文件）、提示词。
   - 拓扑约束：多端点（每台硬件一个 Endpoint）、单 Client（clientId = 对方 sessionId）；Server 不维护 Client 注册表；不唤醒 Agent、不直接投递 companion-bot.agent。
   - 硬件侧细节见 `ws-server-prime.md`；本文只写 touchpoint server 的映射。

2. 框架接入
   - 创建：`createTouchpointServer(ctx, { meta, clientId, requestTimeoutMs })`；meta={ id:'folotoy-passport', name:'FoloToy 硬件触点', description }；`startTransport()` 常驻但不自动 online；HTTP WS server 真正 listening 后 `online()`，停止/卸载时 `offline()`。
   - 传输：工厂内置 `EventCenterServerTransport`，实现方不自己实现；Server 侧订阅 `touchpoint.server.folotoy-passport.request` / `.notify`，出站发 `touchpoint.client.<clientId>.request` / `.notify`。
   - clientId：来自 `folotoyPassport.touchpoint.clientId`；为空时收件不启动（记 error），补配置后重挂恢复；配置以 conf ready 后为准。

3. 框架端点契约
   - 每台硬件一个 Endpoint：`endpoint_id = MAC`，`name = deviceName`，`meta` 带 `ip`；设备上线时先确保 Server online，再注册；设备下线注销；`capacity.perceive.endpoints.list` 只返回在线端点。
   - 创建时机：Endpoint Role 在 `registerEndpoint(meta, capacities)` 时创建；`capacities` 里的 call 在同一时刻挂成该 Role 的能力节点；注销后 Role 随注册表移除，重连重建。
   - 能力表来源：设备 WS 上线后，server 用 cursor 分页拉 hardware `events.list`；每页非流式 JSON ≤2KB，带 `version`、`items`、`nextCursor`。`version` 是能力表版本（能力表变化时重新生成，一次拉取期间稳定）；拉取中 version 变化或 `cursor_stale` 时丢弃已收 items，从首页重拉，重试 N 次仍不稳定则不注册。全部收齐且版本稳定后，才 `registerEndpoint`；此前端点不 online，push 暂存。
   - 注销：WS close / 心跳超时 / 卸载时 `unregisterEndpoint(mac)`；离线端点从 `capacity.perceive.endpoints.list` 消失。
   - EndpointCapacity：name / type / description / input / output / call；call 统一返回 `Promise<Json>`。
   - 能力类型：ACTIVE 对外可调；PASSIVE 不对外、仅本地 call；Endpoint 默认 PASSIVE `capacity.notify.agent` 必须实现。
   - Endpoint 内置（框架自动挂，不需实现方注册）：`capacity.list`、`capacity.perceive.role.info`、`capacity.perceive.online/offline`。
   - `capacity.perceive.role.info` 默认返回 `{ detail: meta.description }`；实现方注册同名同类型能力即可覆盖，写角色详细描述。
   - folotoy 设备的填充：
     - 设备动作 ACTIVE：`capacity.<action>`，action 为硬件事件名去掉 `folotoy-passport.` 前缀（如 `capacity.display.dialog.open`）；input 为该事件参数；call 用原硬件事件名向该 MAC 发 pull，output 为 `{ ok, data?, error? }`。
     - 入站 PASSIVE：`capacity.notify.agent`，入参为 `{ action, hw, meta }`（硬件 push，附件已本地化），本地调用，回调写 `reply.prompt` 并返回投递给 Agent 的载荷（含 action 与 meta.url）；不对外可调。
   - server 能力：内置 `capacity.list` / `capacity.perceive.endpoints.list`，另加 `capacity.qr.parse`（ACTIVE，二维码图片解码，输出 qrcode body）、`capacity.file.upload` / `capacity.file.download`（ACTIVE，按 device 定位硬件收发文件）；这些节点直接挂到 Server Role 的能力树。
   - 能力快照在设备上线时固定；硬件事件表变化需要重连刷新，不在线热更新。

4. 框架消息契约
   - 入站：硬件 push 在本地化完成后，先本地 call `capacity.notify.agent`（入参 `{ action, hw, meta }`），回调写 `reply.prompt` 并返回投递载荷；再构造 Message：target=Agent、source=端点 Role（MAC）、capacity_name=`capacity.notify.agent`、output=回调返回值、options.prompt 来自回调 reply，调 `handle.notify`；不 wake、不直接 publish。
   - 注册前 push 暂存，注册完成或失败后统一处理；失败/超时丢弃并记 ERROR。
   - 端点主动请求 / 通知：`handle.request` / `handle.notify`，source 用端点 Role；target=Server/Endpoint 本地处理，target=Client/Agent 经传输；本地 notify 进 `deliverLocalNotification` 口子，当前丢弃。
   - source 规则：端点发起 source=Endpoint Role（proxy=Server）；Client 入站只接 Server/Endpoint；传输入站同域由框架判为传输错误、直接丢弃（不回包）。

5. 框架对 Agent 的暴露
   - 发现顺序：`capacity.perceive.servers.list` → server `capacity.perceive.role.info` → `capacity.perceive.endpoints.list`（在线设备，id=MAC、name=deviceName、meta.ip）→ endpoint `capacity.perceive.role.info` → `capacity.list` → `capacity.<action>`。
   - 调用：`touchpoint_call`，target=endpoint，server_id=folotoy-passport，endpoint_id=MAC，capacity_name=`capacity.<action>`，input 放该硬件事件参数。
   - 返回：output 为 `{ ok, data?, error? }`；文件类结果带本地 `url`。
   - QR：target=server，capacity_name=`capacity.qr.parse`，input `{ image, module_px? }`，输出 qrcode body；随后用 target=endpoint 调对应的 `capacity.display.modal.open` 等动作。
   - 文件：target=server，capacity_name=`capacity.file.upload` / `capacity.file.download`，input `{ device?, filename, source_path, dest_path? }`；device 省略时要求单台在线，多台在线会报错。
   - 列表类能力（如 `capacity.anim.list`）入参支持 `cursor` / `limit`，输出带 `nextCursor`；Agent 需自行翻页，直到没有 `nextCursor`。
   - 入站：Agent 收到 target=Agent、capacity_name=`capacity.notify.agent` 的 Message，source=endpoint（MAC，proxy=Server）；output 含 `action`、`hw`、`meta`（`meta.url` 指向本地文件）；只感知，不要求回复。
   - 端点状态：`capacity.perceive.online` / `capacity.perceive.offline` 只表示上下线；online 检查续跑任务，offline 暂停 / 取消依赖该端点的任务；查状态用 `capacity.perceive.endpoints.list`。
   - 提示词：`companion-bot:touchpoint.folotoy-passport`，order 300，`seed/companion-bot/system/touchpoint/folotoy-passport.md`；写 server_id、endpoint_id=MAC、endpoints.list、`capacity.<action>` 调用、QR / 文件流程、入站 `capacity.notify.agent`。
   - 工具：Agent 只用 `touchpoint_call`，不新增专属工具。

6. 实现方填充清单（folotoy-passport）
   - Server：meta.id = folotoy-passport；clientId 取 `folotoyPassport.touchpoint.clientId`；`capacity.qr.parse` / `capacity.file.upload` / `capacity.file.download` 挂到 Server Role。
   - Endpoint：每台硬件一个，id=MAC、name=deviceName、meta.ip；WS 上线注册、close / 心跳超时注销。
   - 能力：设备动作 ACTIVE（来自 `events.list` 快照）+ `capacity.notify.agent` PASSIVE + `capacity.perceive.role.info` 覆盖（server 与每台设备各写详细描述）。
   - 入站管线：WS push → 本地化 → `notify.agent`；注册前 push 暂存。
   - 提示词与 seed 配置；`touchpoint_call` 不新增专属工具。

7. 边界
   - 实现方不解析 Agent / 工具、不维护 Agent 会话。
   - 不唤醒 Agent、不直接投递 companion-bot.agent；通知只到 Client。
   - 多端点、每设备一条 WS 连接；心跳超时即端点离线，离线条目从 endpoints.list 消失。
   - 端点能力快照在连接时生成；变更需要重连，不在线热更新。
   - QR 与文件传输是 server 能力；设备动作是 endpoint 能力。
   - 文件不在框架内；媒体先本地化，消息里传 localPath 或 URL。

---

> **AI 理解（参考）**

本节是 AI 从整体上对本插件的理解，供实现参考；与设计节冲突时，以设计节为准。

**整体图景**

folotoy-passport 在 touchpoint 里扮演 Server 实现方：每台 FoloToy 硬件是一个 Endpoint（MAC），设备上线时拉取该设备的能力快照并按设备注册能力表；设备动作暴露成 `capacity.<action>`，硬件 push 用 PASSIVE `capacity.notify.agent` 构造后通知 Agent；传输、路由、上下线广播都交给 dsh-touchpoint 工厂与 SDK。

一句话：**folotoy-passport 只做「每台硬件怎么接能力」，不做协议与传输。**

**一、接线**

- 工厂：`createTouchpointServer` 绑定 `clientId`，`startTransport()` 常驻；HTTP listening 后 `online()`，停止/卸载时 `offline()`；卸载 `dispose()`。
- 端点：每台硬件一个 Endpoint（MAC）；WS 上线先确保 Server online 再注册，close / 心跳超时注销；Endpoint Role 在 registerEndpoint 时创建，能力回调也在这时挂入。
- 能力：设备动作 ACTIVE（快照）+ `capacity.notify.agent` PASSIVE；server 另有 QR / 文件能力；内置能力由框架自动挂；server / endpoint 各覆盖 `capacity.perceive.role.info` 写详细描述（endpoint 含设备名、MAC、动作摘要、`<预设行为>`）。

**二、两条链路**

- 出站：Agent `touchpoint_call` → Client → Server → endpoint dispatch → `capacity.<action>` → 向该 MAC 发 pull → `{ ok, data?, error? }`。
- 入站：硬件 push → 本地化 → 本地 call `notify.agent` → `handle.notify` → Server → Client → Agent。

**三、注意点**

- 每台硬件的 Endpoint Role 在其 registerEndpoint 时创建，能力表来自该设备的 `events.list` 快照。
- 快照按 version / cursor 分页，版本变化或 cursor_stale 要重拉；不稳定不注册。
- 注册前 push 暂存；注册失败/超时丢弃并记 ERROR。
- `notify.agent` 是 PASSIVE，只在 folotoy-passport 本地调用。
- QR / 文件是 server 能力，设备动作是 endpoint 能力。
- `capacity.perceive.role.info` 默认返回 `meta.description`；插件在 Server 树和每台设备的能力表里放同名 ACTIVE 能力覆盖，参数用 `ROLE_INFO_*` 常量。
- endpoint detail 末尾带 `<预设行为>` 段落，供 dsh-touchpoint 定时任务投递后由 Agent 解析；当前对所有设备写死，TODO：未来按设备/Role 差异化，由 Endpoint 侧提供。

---

> **实现同步（AI 可维护）**

本节是「设计」编译成代码的结果，按三块：代码地图与类接口、核心链路流程图、职责边界。

**一、代码地图与类接口**

| 文件 | 内容 |
|---|---|
| `src/touchpoint/server.ts` | `createFolotoyTouchpointServer`、按设备注册 Endpoint、events.list 快照、server 能力（QR / 文件）、`capacity.notify.agent`、`<预设行为>` detail、connect / disconnect / notifyMessage / dispose。 |
| `src/ws-server/index.ts` | 装配：创建 touchpoint server；WS 上线/下线 → connect / disconnect；push → notifyMessage。 |
| `src/ws-server/server.ts` | 连接 / 心跳：连接调 connect，close 与 ping 超时调 disconnect；HTTP `/req` 保留。 |
| `src/ws-server/registry.ts` / `stream.ts` / `localize.ts` / `qr.ts` | 设备注册、pull/push 流、本地化、二维码解析；保持现有职责。 |
| `seed/companion-bot/system/touchpoint/folotoy-passport.md` | 触点提示词。 |
| `seed/conf/conf.yml` | `folotoyPassport.touchpoint.clientId` / `requestTimeoutMs`。 |
| `tests/integration/ws-server.test.ts` | 端点上线、能力发现、role.info、动作、文件、QR、push 投递、下线。 |

`src/touchpoint/server.ts`

```ts
const SERVER = { id: 'folotoy-passport', name: 'FoloToy 硬件触点', description: 'FoloToy 硬件触点' }
const NOTIFY_AGENT = 'capacity.notify.agent'
const QR_PARSE = 'capacity.qr.parse'
const FILE_UPLOAD = 'capacity.file.upload'
const FILE_DOWNLOAD = 'capacity.file.download'

interface FolotoyTouchpointServerOptions { clientId: string; requestTimeoutMs?: number }
interface FolotoyTouchpointDeps { streams: StreamManager; registry: DeviceRegistry }
interface FolotoyTouchpointServer {
  connect(entry: DeviceEntry): Promise<void>
  disconnect(mac: string): void
  notifyMessage(mac: string, action: string, payload: unknown): void
  dispose(): Promise<void>
}
createFolotoyTouchpointServer(ctx, log, options, deps): FolotoyTouchpointServer
```

- 建 server：`createTouchpointServer(ctx, { meta: SERVER, clientId, requestTimeoutMs })`；`handle.startTransport()`；把 `capacity.qr.parse` / `capacity.file.upload` / `capacity.file.download` ACTIVE 节点挂到 `handle.server.role.capacityTree`。
- `online()` / `offline()`：转调 `handle.online()` / `handle.offline()`；由 `ws-server/index.ts` 在 HTTP listening 后调用 online。
- `fetchActionMap(entry)`：cursor 循环调 `streams.request(mac,'events.list',{cursor},sendFrame)`；每页校验 version，变化或 `cursor_stale` 清空重拉（最多 3 次）；返回 action → 硬件事件名映射。
- `connect(entry)`：先 `handle.online()` 确保 Server 已上线；`fetchActionMap` 生成该设备的 `EndpointCapacity[]`（动作 ACTIVE 平铺 + `notify.agent` PASSIVE）；`registerEndpoint({ id: mac, name: deviceName, ip }, capacities)`；Endpoint Role 存入 roles 表；冲刷注册期间的 pending push。
- 设备动作 call：用原硬件事件名向该 MAC 发 pull，返回 `{ ok: true, data }` 或 `{ ok: false, error }`。
- server 能力：QR 调 `parseQrImage`；文件按 `registry.getTarget(device)` 定位硬件，upload 用 `streams.request`，download 用 `streams.sendFile`。
- `disconnect(mac)`：`unregisterEndpoint(mac)`；清理 pending。
- `notifyMessage(mac, action, payload)`：端点已注册 → 本地 `role.call('capacity.notify.agent', { action, hw, meta }, { reply })` → `handle.notify`；未注册则暂存。
- `dispose()`：注销全部端点 → `handle.dispose()`；wrapper 仅在当前 online 时 offline。

`src/ws-server/index.ts`

- `apply`：conf ready 后读 `folotoyPassport`；`touchpoint.clientId` 为空记 error、收件不启动。
- 创建 registry / localize / streams / touchpoint server / dispatch；`startServer` 的 `onConnect` 调 `touchpoint.connect(entry)`，`onDisconnect` 调 `touchpoint.disconnect(mac)`；push 经 `deliverPush` 交给 `notifyMessage`。

**二、核心链路流程图**

设备上线：

```
插件启动 → createTouchpointServer → startTransport（不 online）
HTTP listening → touchpoint.online()
WS open → 确保 Server online → fetchActionMap(mac)（分页 / version 校验 / 重拉）
  → 生成该设备 EndpointCapacity[]
  → registerEndpoint({ id: mac, name: deviceName, meta.ip }, capacities)
    → 建 Endpoint Role + 能力节点（动作 ACTIVE + notify.agent）
    → 上线通知 target=Agent
  → 处理注册期间暂存的 push
```

出站动作：

```
Agent touchpoint_call(capacity_name='capacity.<action>', endpoint_id=MAC)
  → Client.request → Server → 端点分发
    → 动作 ACTIVE call → 向该 MAC 发 pull(原硬件事件名, input)
    → { ok, data?, error? } 作为 reply.output
```

入站推送：

```
硬件 push → 本地化
  → notifyMessage(mac, action, payload)
    → role.call('capacity.notify.agent', { action, hw, meta }, { reply })
    → handle.notify({ target: Agent, source: 端点 Role, output, options: reply })
      → Server → Client → Agent
```

**三、职责边界**

dsh-touchpoint / SDK 提供：

- `createTouchpointServer` 工厂、`EventCenterServerTransport`、Message 协议、Role / 能力树 / 注册表、上下线广播、路由与来源校验。

folotoy-passport 实现：

- Server meta.id / clientId 绑定、QR / 文件 server 能力。
- 每台硬件的 Endpoint 注册 / 注销与能力快照拉取。
- 设备动作 call（pull）与 `capacity.notify.agent` 入站构造。
- WS 连接 / 心跳 / 本地化装配与提示词。

FoloToy 硬件 / WS 提供：

- 设备连接、`events.list` 能力表、pull/push 事件语义；本插件只做映射。

当前状态：单测 / 集成 27/27、typecheck、build 通过。

---

> **依赖**

- `@fateironist/dsh-touchpoint`（同作者）：createTouchpointServer、EventCenterServerTransport、CapacityNode、Role、Message、SDK 再导出。
- `@fateironist/dsh-event-center`（同作者）：dsh-touchpoint 的传输使用；本插件只通过 ctx.eventCenter 注入。
- `@fateironist/dsh-base`（同作者）：log、conf、datahome。
- `@deepseek-ai/cordis`（官方 harness 包）：Context / inject。
- `@deepseek-ai/schemastery`（官方 harness 包）：配置 schema 与 `.volatile()` 标记。
- `ws`（npm 三方包）：设备 WS 服务。
- `jimp` / `jsqr` / `qrcode`（npm 三方包）：二维码图片解码与重新编码。

只记直接机制依赖，不考虑间接依赖。

位置例外：`$datahome/folotoy-passport/ws-server/localize/<日期>/` 媒体文件落盘（数据写入位置）。

---

> **配置**

```yml
folotoyPassport:
  touchpoint:
    clientId: ''                   # 必填：= touchpoint.clients[].sessionId；空则收件不启动
    requestTimeoutMs: 30000

companionBot:
  system-injection:
    system:
      - name: companion-bot:touchpoint.folotoy-passport
        order: 300
        file: /companion-bot/system/touchpoint/folotoy-passport.md
```

WS / 请求 / 本地化配置见 `ws-server-prime.md`；本机制新增 `touchpoint` 段。

---

> **修订记录**

谁、何时、改了哪个部分、一句概括。设计部分的修改只有用户能记。

- 2026-12-04 · AI · 重写 touchpoint-server-prime：以 Server 侧框架契约为核心，多硬件每设备一个 Endpoint；能力改为 `capacity.<action>` + Endpoint 默认 `capacity.notify.agent`；QR / 文件为 server 能力。
- 2026-12-04 · AI · 代码迁移到 dsh-touchpoint：工厂 + 内置 transport、按设备注册、events.list 快照、notify.agent、QR / 文件 server 能力；删除 capability / presence / wake 路径；集成测试改写；27/27、typecheck、build 通过。
- 2026-12-05 · AI（用户拍板）· JSON 不分块：events.list / anim.list 改 cursor（偏移）/ limit 分页并返回 nextCursor；events 快照服务端循环翻页，Agent 动作自行翻页；提示词补分页说明。
- 2026-12-05 · AI · role.info：server 与每台设备的 Endpoint 覆盖 `capacity.perceive.role.info` 返回详细描述；提示词发现链路加 role.info；集成测试补断言；SDK 升 0.0.3。
- 2026-12-06 · AI（用户特例授权）· 显式生命周期：`startTransport()` 不自动 online；HTTP WS server listening 后 online、停止时 offline；设备 connect 前确保 online；dsh-touchpoint 0.1.1、passport 0.1.5；单测 22/22、typecheck、build 通过。
- 2026-12-06 · AI（用户拍板）· Endpoint role.info 的 detail 末尾追加 `<预设行为>` 段落；dsh-touchpoint 定时任务投递后由 Agent 解析执行；当前通用行为写死，TODO 按设备/Role 差异化。
