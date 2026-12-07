# touchpoint-server-prime-refactor.md

节与节之间用 `---` 分割线；每节开头用引用块行说明本节主体，不用 markdown 标题分节。

---

> **设计（用户专属）**

> **红线规则**：本节仅且只能由用户维护，AI 不得做任何修改——包括改错别字、补条目、调措辞。AI 发现本节有误或需变更，只能向用户报告、由用户亲手修改。违反此规则，本文档失效。

这部分的理念是，将自然语言作为高级编程语言，由 AI 将自然语言编译成各色编程语言，此时黑盒就能极大削弱。
因此这里会有详细的架构设计、机制设计、运行逻辑，并随着深入不断细化。
AI 必须完全收敛到该设计，对任何一个句子都必须遵守，哪怕它是错的也必须先向用户汇报，让用户修改该部分，然后才继续收敛。

1. 框架定位
   - 本文件以 touchpoint Server 侧框架为核心：先写框架提供什么、实现方要接什么，qq-napcat 作为实现方实例。
   - 框架负责：Server 生命周期、Client ↔ Server 传输、消息路由、来源校验、能力树、上下线广播、消息构造。
   - 实现方负责：Server meta.id / clientId、端点注册与 EndpointCapacity 回调、六域能力生成、入站管线、提示词。
   - 拓扑约束：单端点、单 Client（clientId = 对方 sessionId）、单 WS 连接；Server 不维护 Client 注册表；不唤醒 Agent、不直接投递 companion-bot.agent。

2. 框架接入
   - 创建：`createTouchpointServer(ctx, { meta, clientId, requestTimeoutMs })`；qq-napcat 的 meta={ id:'qq-napcat', name:'NapCat OneBot 11', description }；`startTransport()` 常驻但不自动 online；物理连接建立时 `online()`，断开时 `offline()`；卸载时 `dispose()`。
   - 传输：工厂内置 `EventCenterServerTransport`，实现方不自己实现；Server 侧订阅 `touchpoint.server.qq-napcat.request` / `.notify`，出站发 `touchpoint.client.<clientId>.request` / `.notify`。
   - clientId：来自 `qqNapcat.touchpoint.clientId`；为空时收件不启动（记 error），补配置后重挂恢复；配置以 conf ready 后为准。

3. 框架端点契约
   - 注册：WS open 时先 `online()`，再 `registerEndpoint({ id:'qq-napcat', name:'qq-napcat' }, capacities)`；返回 Endpoint Role（proxy=Server），存为端点消息的 source。Server 未 online 时 registerEndpoint 被拒绝。
   - 注销：WS close / 卸载时先 `unregisterEndpoint('qq-napcat')`，再 `offline()`；离线端点从 `capacity.perceive.endpoints.list` 消失。
   - 创建时机：Endpoint Role 在 `registerEndpoint` 时创建；`capacities` 里的 call 在同一时刻挂成该 Role 的能力节点；注销后 Role 随注册表移除，重连重建。
   - 能力表来源：注册时由实现方传入。qq-napcat 当前按 actions 快照静态构建；框架允许按设备 / 连接动态构建。
   - EndpointCapacity：name / type / description / input / output / call；call 统一返回 `Promise<Json>`。
   - 能力类型：ACTIVE 对外可调；PASSIVE 不对外、仅本地 call；Endpoint 默认 PASSIVE `capacity.notify.agent` 必须实现。
   - Endpoint 内置（框架自动挂，不需实现方注册）：`capacity.list`、`capacity.perceive.role.info`、`capacity.perceive.online/offline`。
   - `capacity.perceive.role.info` 默认返回 `{ detail: meta.description }`；实现方注册同名同类型能力即可覆盖，写角色详细描述。
   - qq-napcat 的填充：
     - 六域 FAMILY：`capacity.msg` / `capacity.group` / `capacity.friend` / `capacity.media` / `capacity.file` / `capacity.account`，只分组、无 call。
     - 动作 ACTIVE：`capacity.<域>.<OneBot action>`，来自 `api-engine/actions.ts` 快照；input/output 用通用 OneBot 形状；call 把 input 原样交给 `NapCatEngine.call(<OneBot action>, input)`。
     - 入站 PASSIVE：`capacity.notify.agent`，入参为 OneBot 入站事件，本地调用，回调写 `reply.prompt` 并返回投递给 Agent 的载荷；不对外可调。
   - 只注册 actions 快照内的 action；快照外的 OneBot action 不暴露。
   - server 能力只有内置 `capacity.list` / `capacity.perceive.endpoints.list`，实现方不额外注册。

4. 框架消息契约
   - 入站：实现方先本地 call `capacity.notify.agent`（入参 OneBot 事件），回调写 `reply.prompt` 并返回投递给 Agent 的载荷。
   - 再构造 Message：target=Agent、source=端点 Role、capacity_name=`capacity.notify.agent`、output=回调返回值、options.prompt 来自回调 reply，调 `handle.notify`；不 wake、不直接 publish。
   - 端点主动请求 / 通知：`handle.request` / `handle.notify`，source 用端点 Role；target=Server/Endpoint 本地处理，target=Client/Agent 经传输；本地 notify 进 `deliverLocalNotification` 口子，当前丢弃。
   - source 规则：端点发起 source=Endpoint Role（proxy=Server）；Client 入站只接 Server/Endpoint；传输入站同域由框架判为传输错误、直接丢弃（不回包）。

5. 框架对 Agent 的暴露
   - 发现顺序：`capacity.perceive.servers.list` → server `capacity.perceive.role.info` → `capacity.perceive.endpoints.list` → endpoint `capacity.perceive.role.info` → `capacity.list`（name + depth）→ `capacity.<域>.<action>`。
   - 调用：`touchpoint_call`，target=endpoint，server_id=qq-napcat，endpoint_id=qq-napcat，capacity_name=capacity.<域>.<OneBot action>，input 放该 OneBot action 参数。
   - 返回：output 为 `{ ok, data?, error?, phase?, retcode?, wording? }`；`ok: true` 才算成功；`phase: transport` 的超时可能已送达，不要盲目重发。
   - 入站：Agent 收到 target=Agent、capacity_name=`capacity.notify.agent` 的 Message，source=endpoint（proxy=Server），output 是 OneBot 消息事件（message_type、user_id、group_id、message_id、message 数组，含本地化后的 attachments）；只感知，不要求回复。
   - 端点状态：`capacity.perceive.online` / `capacity.perceive.offline` 只表示上下线；online 检查续跑任务，offline 暂停 / 取消依赖该端点的任务；查状态用 `capacity.perceive.endpoints.list`。
   - 提示词：`companion-bot:touchpoint.qq-napcat`，order 300，`seed/companion-bot/system/touchpoint/qq-napcat.md`；写 server_id=qq-napcat、endpoint_id=qq-napcat、六域发现、`capacity.<域>.<action>` 调用、`capacity.notify.agent` 入站、媒体 / 超时语义；不出现旧的通知名与 capacities.list view。
   - 工具：Agent 只用 `touchpoint_call`，不新增专属工具。

6. 实现方填充清单（qq-napcat）
   - Server：meta.id = qq-napcat；clientId 取 `qqNapcat.touchpoint.clientId`。
   - Endpoint：id / name = qq-napcat；WS open 注册、close 注销。
   - 能力：六域 FAMILY + `capacity.<域>.<action>` ACTIVE（快照内 action）+ `capacity.notify.agent` PASSIVE + `capacity.perceive.role.info` 覆盖（server / endpoint 各写详细描述）。
   - 能力表在连接注册时构建；多硬件场景（如 passport）每台硬件一个 Endpoint，各自注册自己的能力表。
   - 入站管线：WS 接收标准化 → 白名单 / 自消息 → 媒体本地化 → `notify.agent`。
   - 提示词与 seed 配置；`touchpoint_call` 不新增专属工具。

7. 边界
   - 实现方不解析 Agent / 工具、不维护 Agent 会话。
   - 不唤醒 Agent、不直接投递 companion-bot.agent；通知只到 Client。
   - 单端点、单 WS 连接；WS 断开即端点离线。
   - 能力只暴露 actions 快照内 action；快照外不动态路由。
   - 文件不在框架内；媒体先本地化，消息里传 localPath 或 URL。
   - 端点能力注册 / 注销随连接状态；离线后端点从 `capacity.perceive.endpoints.list` 消失。

---

> **AI 理解（参考）**

本节是 AI 从整体上对本插件的理解，供实现参考；与设计节冲突时，以设计节为准。

**整体图景**

qq-napcat 在 touchpoint 里扮演 Server 实现方：自己注册一个 `qq-napcat` 端点，把 OneBot 11 的动作快照组织成六域能力树，把入站事件用 PASSIVE `capacity.notify.agent` 构造后通知 Agent；传输、路由、上下线广播都交给 dsh-touchpoint 工厂与 SDK。

一句话：**qq-napcat 只做「OneBot 端点怎么接能力」，不做协议与传输。**

**一、接线**

- 工厂：`createTouchpointServer` 绑定 `clientId`，`startTransport()` 常驻；WS open 时 `online()`，close 时先注销端点再 `offline()`；卸载 `dispose()`。
- 端点：WS open 先 `online()` 再注册、close 先注销再 `offline()`；Endpoint Role 在 registerEndpoint 时创建，能力回调也在此时挂入；注销即移除，重连重建；Role 带 proxy=Server。
- 能力：六域 FAMILY + 动作 ACTIVE（`api-engine/actions.ts` 快照）+ `notify.agent`（PASSIVE，入站构造）；内置能力由框架自动挂；server / endpoint 各覆盖 `capacity.perceive.role.info` 写详细描述。

**二、两条链路**

- 出站：Agent `touchpoint_call` → Client → Server → endpoint dispatch → `capacity.<域>.<action>` → `NapCatEngine.call` → CallResult。
- 入站：OneBot 事件 → WS 接收标准化 / 白名单 / 本地化 → 本地 call `notify.agent` → `handle.notify` → Server → Client → Agent。

**三、注意点**

- 能力只暴露 actions 快照内 action。
- 六域用 FAMILY 分组，避免 flat 列表过长；发现用 name + depth。
- `notify.agent` 是 PASSIVE，只在 qq-napcat 本地调用。
- server 不 wake、不直接 publish companion-bot.agent；本地 notify 当前丢弃。
- clientId 空则收件不启动。
- `capacity.perceive.role.info` 默认返回 `meta.description`；插件在 Server 树和端点能力表里放同名 ACTIVE 能力覆盖，参数用 `ROLE_INFO_*` 常量。

---

> **实现同步（AI 可维护）**

本节是「设计」编译成代码的结果，按三块：代码地图与类接口、核心链路流程图、职责边界。

**一、代码地图与类接口**

| 文件 | 内容 |
|---|---|
| `src/touchpoint/capabilities.ts` | 按 `ACTION_CATEGORIES` 生成 `EndpointCapacity[]`（六域 FAMILY + 动作 ACTIVE）。 |
| `src/touchpoint/server.ts` | `createQqNapcatTouchpointServer`、`capacity.notify.agent`、connect / disconnect / notifyMessage / dispose。 |
| `src/index.ts` | conf ready 后读 clientId、创建 server、WS / API 引擎、connection / message 事件。 |
| `src/api-engine/actions.ts` | 六域 action 快照。 |
| `src/api-engine/engine.ts` | `engine.call(action, params)` → `CallResult`。 |
| `src/ws-engine/connection.ts` / `receive.ts` / `localize.ts` | 连接、入站标准化与媒体本地化。 |
| `seed/companion-bot/system/touchpoint/qq-napcat.md` | 触点提示词。 |
| `seed/conf/conf.yml` | `qqNapcat.touchpoint.clientId` / `requestTimeoutMs`。 |
| `tests/unit/touchpoint-server.test.ts` | server 在线、role.info、六域 / 动作发现、动作调用、PASSIVE 外调被拒、入站本地构造、dispose。 |

`src/touchpoint/capabilities.ts`

```ts
const CAPABILITY_INPUT_SCHEMA: JsonObject
const CAPABILITY_OUTPUT_SCHEMA: JsonObject
type NapcatActionInvoke = (action: string, input?: JsonValue) => Promise<JsonValue>
buildEndpointCapacities(invoke: NapcatActionInvoke): EndpointCapacity[]
```

- 六域 FAMILY：`capacity.<域>`，description 取域描述，无 call。
- 动作 ACTIVE：`capacity.<域>.<OneBot action>`，input/output 通用 OneBot 形状，`call: input => invoke(action, input)`。

`src/touchpoint/server.ts`

```ts
const SERVER = { id: 'qq-napcat', name: 'NapCat OneBot 11', description: 'NapCat OneBot 11 触点' }
const ENDPOINT = { id: 'qq-napcat', name: 'qq-napcat' }
const NOTIFY_AGENT = 'capacity.notify.agent'

interface QqNapcatTouchpointServerOptions { clientId: string; requestTimeoutMs?: number }
interface QqNapcatTouchpointServer {
  connect(engine: NapcatEngine): void
  disconnect(): void
  notifyMessage(message: unknown): void
  dispose(): Promise<void>
}
createQqNapcatTouchpointServer(ctx, log, options): QqNapcatTouchpointServer
```

- 建 server：`createTouchpointServer(ctx, { meta: SERVER, clientId, requestTimeoutMs })`；`handle.startTransport()`；不自动 online。
- `invoke(action, input)`：engine 未连接返回 `{ ok:false, error:'qq-napcat 未连接' }`；否则 `engine.call(action, input)` 转 JSON。
- `capabilities`：`buildEndpointCapacities(invoke)` + `capacity.notify.agent`（PASSIVE，call 写 `reply.prompt='QQ 收到一条消息'` 并原样返回事件）。
- `connect(engine)`：保存 engine；生命周期串行化；先 `handle.online()`，再 `registerEndpoint(ENDPOINT, capabilities)`——该调用创建 Endpoint Role 并把每个 EndpointCapacity.call 挂成节点；成功后保存 `endpointRole`；失败回滚并记 error。
- `disconnect()`：清 engine；串行执行 `unregisterEndpoint(ENDPOINT.id)`，然后 `handle.offline()`；清 endpointRole。
- `notifyMessage(message)`：未在线或已 dispose 跳过；`role.call('capacity.notify.agent', message, { reply })`；构造 Message（target=Agent、source=role、capacity_name=capacity.notify.agent、output、options=reply）→ `handle.notify`；异常记 `touchpoint.notify.failed`。
- `dispose()`：串行执行先 `unregisterEndpoint`，再 `handle.dispose()`；wrapper 仅在当前 online 时 offline。

`src/index.ts`

- `apply(ctx, config = {} as QqNapcatConfig)`：注册 conf 行、登记 seed；`conf.whenReady()` → `conf.get('qqNapcat')`；clientId 为空记 `qqnapcat.touchpoint.disabled` 并返回；否则 `createQqNapcatTouchpointServer` + `ctx.effect` dispose → `startEngines`。
- `startEngines`：创建 `NapCatEngine` 与 WS 连接；`onStateChange` 驱动 `connect(engine)` / `disconnect()`；`onMessage` 接收标准化 / 白名单 / 本地化后调 `notifyMessage`。

`src/api-engine/actions.ts`

- `ACTION_CATEGORIES`：六域（msg / group / friend / media / file / account）及 action 名与描述；只注册快照内 action。

**二、核心链路流程图**

出站动作：

```
Agent touchpoint_call(capacity_name='capacity.<域>.<action>', input)
  → Client.request → Server / Endpoint dispatch
    → ACTIVE 能力 call
      → invoke(action, input) → engine.call(action, input)
      → CallResult 作为 reply.output
```

入站通知：

```
OneBot 事件 → WS 接收标准化 / 白名单 / 本地化
  → touchpoint.notifyMessage
    → endpointRole.call('capacity.notify.agent', event, { reply })
    → handle.notify({ target: Agent, source: endpointRole, output, options: reply })
      → Server → Client → Agent
```

连接：

```
插件启动 → createTouchpointServer → startTransport（不 online）
WS open  → touchpoint.connect(engine) → handle.online() → registerEndpoint(ENDPOINT, capabilities)
WS close → touchpoint.disconnect() → unregisterEndpoint(ENDPOINT.id) → handle.offline()
```

**三、职责边界**

dsh-touchpoint / SDK 提供：

- `createTouchpointServer` 工厂、`EventCenterServerTransport`、Message 协议、Role / 能力树 / 注册表、上下线广播、路由与来源校验。

qq-napcat 实现：

- Server meta.id / clientId 绑定、`start` / `dispose` 生命周期。
- 六域 FAMILY + 动作 ACTIVE（快照）+ `capacity.notify.agent` PASSIVE。
- WS 连接状态驱动端点注册 / 注销。
- 入站管线与 `notifyMessage` 的「本地 call → notify」。
- 发送引擎映射与提示词。

NapCat / OneBot 11 提供：

- WS / HTTP 接口与 OneBot action 语义；本插件只做映射。

---

> **依赖**

- `@fateironist/dsh-touchpoint`（同作者）：createTouchpointServer、EventCenterServerTransport、Role、Message、SDK 再导出。
- `@fateironist/dsh-event-center`（同作者）：dsh-touchpoint 的传输使用；本插件只通过 ctx.eventCenter 注入。
- `@fateironist/dsh-base`（同作者）：log。
- `@deepseek-ai/cordis`（官方 harness 包）：Context / inject。
- `@deepseek-ai/schemastery`（官方 harness 包）：配置 schema 与 `.volatile()` 标记。
- `ws`（npm 三方包）：OneBot 11 WS 客户端。

只记直接机制依赖，不考虑间接依赖。

位置例外：`$datahome/dsh-qq-napcat/ws-engine/localize/<日期>/` 媒体文件与 handle.json 落盘（数据写入位置）。

---

> **配置**

```yml
qqNapcat:
  touchpoint:
    clientId: ''                   # 必填：= touchpoint.clients[].sessionId；空则收件不启动
    requestTimeoutMs: 30000

companionBot:
  system-injection:
    system:
      - name: companion-bot:touchpoint.qq-napcat
        order: 300
        file: /companion-bot/system/touchpoint/qq-napcat.md
```

WS/API 连接配置见 `ws-engine-prime.md` 与 `api-engine-prime.md`。

---

> **修订记录**

谁、何时、改了哪个部分、一句概括。设计部分的修改只有用户能记。

- 2026-12-04 · AI · 新建 touchpoint-server-prime 的 refactor 文件：设计节按「Server 实现方接入」角度重写；补齐 AI 理解、实现同步（代码地图 / 链路 / 职责）、依赖、配置、修订记录。
- 2026-12-04 · AI · 补 Endpoint Role 创建时机与回调注册时机、能力表来源，以及多硬件（passport）每设备一端点的扩展说明。
- 2026-12-05 · AI · role.info：server 与端点覆盖 `capacity.perceive.role.info` 返回详细描述；提示词发现链路加 role.info；单测补断言；SDK 升 0.0.3。
- 2026-12-06 · AI（用户特例授权）· 显式生命周期：`startTransport()` 不自动 online；NapCat WS open 时 online + 注册端点，close 时注销端点 + offline；dsh-touchpoint 0.1.1、qq-napcat 0.1.3；单测 42/42、typecheck、build 通过。
