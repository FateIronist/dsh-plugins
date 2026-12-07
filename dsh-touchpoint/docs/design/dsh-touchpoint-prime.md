# dsh-touchpoint-prime-refactor.md

节与节之间用 `---` 分割线；每节开头用引用块行说明本节主体，不用 markdown 标题分节。

---

> **设计（用户专属）**

> **红线规则**：本节仅且只能由用户维护，AI 不得做任何修改——包括改错别字、补条目、调措辞。AI 发现本节有误或需变更，只能向用户报告、由用户亲手修改。违反此规则，本文档失效。

1. 定位
   - 本插件是 touchpoint 在 DSH 侧的实现方：实现 Client 侧、Client ↔ Server 的传输、Agent 通信（wake / notify）、`touchpoint_call`，以及供触点插件复用的 Server 工厂与 Server 侧传输。
   - 不实现协议（SDK 负责），不实现 Server 业务与端点能力（触点插件负责）。

2. 实现方必须提供的部分

   2.1 通信
   - 需要实现两份事件中心传输，都实现 MessageTransport 四方法，并额外提供 `bind(inbound)` / `start()` / `close()`：
     - `EventCenterClientTransport({ clientId, requestTimeoutMs })`，作为 Client 的 ServerTransport。
     - `EventCenterServerTransport({ serverId, clientId, requestTimeoutMs })`，作为 Server 的 ClientTransport。
   - 主题固定四类：
     - `touchpoint.client.<clientId>.request` / `.notify`
     - `touchpoint.server.<serverId>.request` / `.notify`
     - clientId = sessionId；serverId 由 Server 实现方配置的 meta.id 决定；target 是 Endpoint 时取 target.proxy.meta.id。
     - 四个主题均独占订阅：同名主题只允许一个订阅者。
   - 出站：
     - `send_request`：`eventCenter.interact(对端.request, encode(msg), {source}, timeout)`，等待回程后 `decode` 成 Message 返回。
     - `send_notification`：`eventCenter.publish(对端.notify, encode(msg), {source})`，不等回复。
   - 入站：
     - `start()` 订阅自己的 request / notify 主题；收到事件先 `decode` 还原 Message，再交给 `bind` 进来的 Client / Server。
     - 请求按顺序处理：
       1. 调 `inbound.on_request(msg)`；
       2. 正常返回：用 `eventCenter.reply` 回写回复；
       3. 抛 `dropped`（传输入站同域）：记日志，不回包，直接丢弃；
       4. 抛其他异常：回一条错误消息。
     - 通知只调 `inbound.on_notification(msg)`，始终不回包。
   - wire 编解码：Role 一律 `toInfo` 编码、`Role.fromInfo` 还原；消息本体保持纯 JSON。
   - 传输错误（网络、超时、底层失败）由传输 reject，不进协议 error；业务失败留在 `reply.error`。
   - Server 只按自己的 clientId 定向发送；不做 Client 注册表、发现、广播。

   2.2 Agent 适配器
   - 每个 session 建一个 Agent Role：`new Role({ identity: 'Agent', meta: { id: sessionId, name: 'Agent' } })`。
   - 用 `addAgentCapabilities` 注入两个 ACTIVE 通信能力：
     - `capacity.perceive.wake`：调 companion-bot 的 `wake(ctx, { sessionId, model? })`，成功返回 sessionId；失败记日志并抛出。
     - `capacity.perceive.notify`：把整条 Message JSON 发布到 `companion-bot.agent.<sessionId>`，source 标 `touchpoint-client`；无返回。
   - model 的 provider / model 双空时不传 model，交给 companion-bot 走它自己的优先级。
   - Agent 懒唤醒由 SDK 的 `ensureAgent` 负责；适配器只提供 wake / notify 的回调实现。

   2.3 装配
   - 插件名 `touchpoint`，inject `['conf','log','eventCenter']`；`apply` 注册 `touchpoint` conf 行；挂在 companion-bot preset 下，本包 `cordis.patch.yml` 写 `[]`，真正的 preset 行只写在 dsh-companion-bot 的 patch 里。
   - 配置以 conf ready 后的 `touchpoint` 行为准：`apply` 收到的 config 可能为 undefined，不作配置来源。
   - 按 `touchpoint.clients` 逐条装配：
     1. 先校验所有 sessionId 非空且唯一，避免创建到一半留下半成品；
     2. 每个条目建 Agent Role → 建 `EventCenterClientTransport({ clientId: sessionId })` → 建 `TouchpointClient(transport, agentRole, { id: sessionId, name: 'Client' })`；
     3. `transport.bind(client)` → `transport.start()` → `ctx.effect` 挂 close；
     4. 启动时创建全部 Client，Agent 保持懒唤醒。
   - `agent/created`：按 `agent.session.id` 找到对应 runtime，调 `registerTouchpointTool(agent.ctx, client, log)`；找不到 session 记 debug 跳过。

   2.4 Server 侧供给
   - 本包导出 `./server` 入口：SDK 类 / 类型再导出（含 `addRoleInfo` 与 `ROLE_INFO_*`）、四类主题、`touchpointServerSchema`、`EventCenterServerTransport`、`createTouchpointServer` 工厂。
   - 工厂内部：`new TouchpointServer(transport, meta)` 构造为 offline，不产生 presence → `transport.bind(server)`；`startTransport()` 只订阅 server 主题；`online()` / `offline()` 由实现方显式调用；`dispose()` 仅在当前 online 时 `server.offline()` 并 close 传输；`ctx.effect` 兜底 dispose。
   - 触点插件按以下方式接入：
     1. `createTouchpointServer(ctx, { meta: { id: '<稳定 serverId>' }, clientId, requestTimeoutMs })` 建 Server，`startTransport()` 常驻，但不自动 online；
     2. 物理连接建立时先 `online()`，再 `registerEndpoint(meta, capacities)`，返回 Endpoint Role（proxy=Server）；断开时先 `unregisterEndpoint(id)`，再 `offline()`；
     3. `capacities` 里 ACTIVE 写业务能力，PASSIVE `capacity.notify.agent` 写「端点事件 → Agent 载荷」的构造；
     4. 端点事件到达：先 `role.call('capacity.notify.agent', event, { reply })` 拿载荷与 reply，再用返回值作 output、reply 作 options，以端点 Role 为 source、Agent 为 target 调 `handle.notify`；
     5. 端点主动请求 / 通知走 `handle.request` / `handle.notify`。

   2.5 touchpoint_call
   - Agent 侧唯一入口，每个 `agent/created` 注册一次。
   - 参数：`target=client|server|endpoint`、`server_id`、`endpoint_id`、`capacity_name`、`input`。
   - 所有 target 都走 `client.request`：
     - target=client：target Role 为 Client，source=`client.role`；
     - target=server：target Role 取 server 注册表，source=`client.role`；
     - target=endpoint：target Role 带 Endpoint meta 与 proxy=server，source=`client.role`。
   - 返回回复 Message 的纯 JSON（target / source / output / error）；Role 用 `toInfo` 序列化，保证 dsh-tools 的 lossless 校验通过。
   - 发现链路：`capacity.perceive.servers.list` → server `capacity.perceive.role.info` → `capacity.perceive.endpoints.list` → endpoint `capacity.perceive.role.info` → `capacity.list` → 动作。
   - 参数错误返回 `invalid_target` / `invalid_server` / `invalid_endpoint` / `invalid_capacity`；调用抛错返回 `tool_error`；业务失败看 `error.code`。

3. 配置与读取时机
   - `touchpoint.clients`：每条 = sessionId + model；sessionId 必填且唯一，同时作为 clientId；model 只作用于该 session 的新建 / 恢复。
   - preset 子插件挂载时 `apply` 的 config 可能为 undefined；配置必须在 conf ready 后从 conf 行读取。

4. 边界
   - 不实现 Server 业务、不实现端点能力。
   - 一个 Server 只绑定一个 Client；多 Agent 由多 Client 实例承载，不做扇出。
   - 文件仅 base64 / url；本地 notify 当前进本地口子丢弃。

---

> **AI 理解（参考）**

本节是 AI 从整体上对本插件的理解，供实现参考；与设计节冲突时，以设计节为准。

**整体图景**

dsh-touchpoint 是 touchpoint 协议在 DSH 侧的接入层：它不定义协议（协议在 SDK `@fate-ironist/touchpoint`），也不实现触点业务（Server / Endpoint 在各触点插件），只做四件事——按配置为每个 session 在 companion-bot preset 里装一对 Client + Agent、把 Client ↔ Server 的消息用 dsh-event-center 送出去和收回来、给 Agent 挂 `touchpoint_call`、给触点插件提供 Server 工厂与 Server 侧传输。

一句话：**SDK 管“说什么”，本插件管“在哪跑、走哪条线、怎么叫醒 Agent”。**

**一、边界**

- 管：Agent Role（wake / notify）、TouchpointClient 装配、Client / Server 两份 event-center 传输、wire 编解码、`touchpoint_call`、`./server` 工厂。
- 不管：TouchpointServer 业务与端点能力（触点插件自建）、Agent 业务逻辑、协议定义。

**二、装配**

- 挂在 companion-bot preset 下；本包 `cordis.patch.yml` 写 `[]`，真正的 preset 行只写在 dsh-companion-bot 的 patch 里。
- 配置以 conf ready 后的 `touchpoint` 行为准；`apply` 收到的 config 可能为 undefined。
- 按 `touchpoint.clients` 每个 session 建一对 Client + Agent；`clientId = sessionId`；启动创建全部 Client，Agent 懒唤醒；`agent/created` 注册工具。

**三、两条链路**

- Client ↔ Server：Client 传输 interact / publish 到 `touchpoint.server.<serverId>.request` / `.notify`，独占订阅 `touchpoint.client.<clientId>.request` / `.notify`；Server 传输方向相反。请求配对由 event-center 的 interaction 负责，消息不带 id；传输错误 reject，`dropped` 不回包。
- Client ↔ Agent：wake 调 companion-bot 的 `wake(ctx, { sessionId, model })`；notify 把整条 Message JSON 发布到 `companion-bot.agent.<sessionId>`，由既有 subscription 链投递。

**四、消息与工具**

- 新 SDK 的 Message 是唯一交互形态；wire 用 `toInfo` / `fromInfo` 还原 Role。
- `touchpoint_call` 把 Agent 的参数组装成 Message 交给 `client.request`；所有 target 都走 Client，source 固定 `client.role`；返回纯 JSON。
- 发现只靠能力：servers.list → server role.info → endpoints.list → endpoint role.info → capacity.list → 动作。

**五、预设行为扫描**

- dsh-touchpoint 在 Agent Role 挂 `capacity.schedule.save / delete / list`；Client 在 Agent 创建后注册 `behavior-scan`。
- 能力经 `event-center` 委托 companion-bot；companion-bot 负责实时 list、title 规范、wake 与清理。
- 默认开启、300 秒、最小 60；协议细节见 `touchpoint-behavior-prime.md`。

**六、注意点**

- 主题按 Server 的 `meta.id` 路由；serverId 由 Server 实现方配置，稳定即可。
- proxy：Client 持有 Agent 时补 proxy=Client；Server 注册 Endpoint 时补 proxy=Server；传输不改 source / proxy。
- wire 必须 `Role.fromInfo` 还原，否则 SDK 内部 `toInfo` 失败。
- 通知 fire-and-forget；`dropped` 只记日志不回包。
- clientId 复用 sessionId，必须预先配置且唯一；Server 侧静态配置同一个 id。
- 本地 notify 当前进 `deliverLocalNotification` 口子丢弃。

---

> **实现同步（AI 可维护）**

本节是「设计」编译成代码的结果，按三块：代码地图与类接口、核心链路流程图、职责边界。

**一、代码地图与类接口**

| 文件 | 内容 |
|---|---|
| `src/index.ts` | 插件入口：name / inject / apply；conf 行注册；conf ready 后装配；对外导出。 |
| `src/conf.ts` | `touchpoint` 的 clients / model schema；Server 实现方嵌入的 `touchpointServerSchema`。 |
| `src/topics.ts` | `clientTopics(clientId)` / `serverTopics(serverId)` 四类主题。 |
| `src/wire.ts` | `encodeMessage` / `decodeMessage` / `decodeRole` / `isRecord`。 |
| `src/transport/common.ts` | `Inbound`、`bindRequest`、`handleRequest`、`bindNotification`、`errorReply`。 |
| `src/transport/client-transport.ts` | `EventCenterClientTransport`。 |
| `src/transport/server-transport.ts` | `EventCenterServerTransport`。 |
| `src/agent-role.ts` | `createAgentRole`：wake / notify 两个 ACTIVE 回调。 |
| `src/client-service.ts` | `applyTouchpointClients`：校验与逐 session 装配；`agent/created` 注册工具。 |
| `src/behavior-scan.ts` | `registerBehaviorScan`：通过 Agent 的 schedule 能力注册 / 删除行为扫描任务；`BEHAVIOR_SCAN_PROMPT`。 |
| `src/tool.ts` | `touchpoint_call`：参数、组装、调用与结果渲染。 |
| `src/server.ts` | `./server` 入口：SDK 再导出、`EventCenterServerTransport`、`createTouchpointServer` 工厂。 |

`src/conf.ts`

```ts
interface TouchpointModelConfig { provider: string; model: string }
interface TouchpointClientConfig { sessionId: string; model: TouchpointModelConfig }
interface TouchpointBehaviorScanConfig { enabled: boolean; intervalSeconds: number }
interface TouchpointConfig { clients: TouchpointClientConfig[]; behaviorScan: TouchpointBehaviorScanConfig }
modelSchema / touchpointClientSchema / behaviorScanSchema / touchpointSchema
interface TouchpointServerConfig { clientId: string; requestTimeoutMs: number }
touchpointServerSchema
```

- `touchpointClientSchema`：sessionId 必填，model 默认双空。
- `touchpointSchema`：clients 默认空数组。
- `touchpointServerSchema`：clientId 必填，requestTimeoutMs 默认 30000。

`src/topics.ts`

- `clientTopics(clientId): { request: 'touchpoint.client.<id>.request', notify: 'touchpoint.client.<id>.notify' }`。
- `serverTopics(serverId)`：同上换成 `touchpoint.server.<id>.*`。

`src/wire.ts`

- `encodeMessage(message): JsonValue`：`JSON.parse(JSON.stringify(message))`，Role 经 `toJSON` → `toInfo`。
- `decodeMessage(payload): Message`：校验 payload 是对象、mode ∈ req / notify、capacity_name 非空；target / source 交给 `decodeRole`；按需带 input / output / error / options。
- `decodeRole(value, field)`：校验对象与 identity ∈ 四角色，`Role.fromInfo` 还原。
- `isRecord(value)`：非 null、非数组的对象判定。

`src/transport/common.ts`

- `Inbound { on_request(msg): Promise<Message>; on_notification(msg): void }`。
- `bindRequest(ctx, topic, inbound, log)`：`subscribe(topic, true, ...)` 独占订阅；收到事件调 `handleRequest`。
- `handleRequest`：`decodeMessage` → `inbound()`（未绑定抛错）→ `await on_request`；成功 `replySafely(ctx, event, JSON.parse(JSON.stringify(reply)))`；异常时若 `TouchpointError.code === 'dropped'` 记 debug 并直接返回（不回包），否则记 warn 并用 `errorReply` 回错误消息。
- `bindNotification(ctx, topic, inbound, log)`：订阅后 `isRecord` → `decodeMessage` → `on_notification`；异常只记 warn。
- `errorReply(request, error)`：两端互换（target=request.source、source=request.target）、带 `toMessageError(error)`。

`src/transport/client-transport.ts`

- `EventCenterClientTransport({ clientId, requestTimeoutMs })`；字段 `ctx / clientId / timeoutMs / log / inbound / disposers`。
- `bind(inbound)` 保存角色侧；`start()` 订阅 `clientTopics(clientId)` 的 request / notify；`close()` 退订。
- `send_request(msg)`：`serverIdOf(msg.target)` 取 serverId，缺失抛 `invalid_input`；`eventCenter.interact(serverTopics(serverId).request, encode(msg), { source: 'touchpoint-client' }, timeout)`；`decodeMessage` 返回；失败 warn 后 throw。
- `send_notification(msg)`：同样取 serverId；`publish(serverTopics(serverId).notify, encode(msg), { source: 'touchpoint-client' })`。
- `on_request` / `on_notification`：转交 `inbound`；未绑定抛 `unsupported`。
- `serverIdOf(target)`：Server 取 `meta.id`；Endpoint 取 `proxy.meta.id`；其他 undefined。
- `logInputError`：目标缺 serverId 时记 `touchpoint.transport.invalid_target`。

`src/transport/server-transport.ts`

- `EventCenterServerTransport({ serverId, clientId, requestTimeoutMs })`；constructor 校验 serverId / clientId 非空。
- `start()` 订阅 `serverTopics(serverId)` 的 request / notify；`close()` 退订。
- `send_request`：`interact(clientTopics(clientId).request, encode(msg), { source: 'touchpoint-server.<serverId>' }, timeout)`，`decodeMessage` 返回。
- `send_notification`：`publish(clientTopics(clientId).notify, ...)`。
- `on_request` / `on_notification`：转交 `inbound`；未绑定抛 `unsupported`。

`src/agent-role.ts`

```ts
function createAgentRole(ctx: Context, log: LogMethods, config: TouchpointClientConfig): Role
```

- 建 `new Role({ identity: 'Agent', meta: { id: config.sessionId, name: 'Agent' } })`。
- model 仅当 provider / model 都非空时透传。
- `addAgentCapabilities(role.capacityTree, { wake, notify })`：
  - wake：`wake(ctx, { sessionId, model? })`；失败 warn 后抛出；成功返回 sessionId。
  - notify：`eventCenter.publish('companion-bot.agent.<sessionId>', message, { source: 'touchpoint-client' })`；失败 error 后抛出；返回 null。

`src/client-service.ts`

- `TouchpointClientRuntime { client: TouchpointClient; transport: EventCenterClientTransport }`。
- `applyTouchpointClients(ctx, log, config): Map<string, TouchpointClientRuntime>`：
  1. 先校验所有 sessionId 非空且唯一，失败直接抛错；
  2. 每个条目：`createAgentRole` → `new EventCenterClientTransport({ clientId: sessionId })` → `new TouchpointClient(transport, agentRole, { id: sessionId, name: 'Client' })`；
  3. `transport.bind(client)` → `transport.start()` → `ctx.effect` 挂 close；
  4. `ctx.on('agent/created')`：按 `agent.session.id` 查 runtime，命中则 `registerTouchpointTool(agent.ctx, client, log)`，未命中记 debug；
  5. 记 info `touchpoint.clients.applied`。

`src/tool.ts`

- `TOUCHPOINT_CALL_TOOL_NAME = 'touchpoint_call'`；`RENDER_LIMIT = 8000`。
- `renderValue(value)`：JSON 字符串化，超过上限截断。
- `toJson(value)`：`JSON.parse(JSON.stringify(value))`，把 Role 类实例转纯 JSON。
- `toolError(capacity, code, message)`：返回 `{ source: 'client', capacity_name, error }`。
- `serverRoleInfo(client, serverId)`：注册表有则 `toInfo`，否则 `{ identity: 'Server', meta: { id } }`。
- `registerTouchpointTool(agentCtx, client, log)`：`defineTool` 注册；参数 target / server_id / endpoint_id / capacity_name / input；`agentCtx.effect` 兜底 dispose。
- `execute`：
  - 校验 target 与 capacity_name；
  - target=client：`client.request({ mode:'req', target: Client Role, source: client.role, capacity_name, input? })`；
  - target=server / endpoint：必须有 server_id；endpoint 还必须有 endpoint_id；target Role 带 proxy=server；同样 `client.request`，source=`client.role`；
  - 返回 `toJson(reply)`；异常按 `tool_error` 返回。

`src/index.ts`

- `name = 'touchpoint'`；`inject = ['conf','log','eventCenter']`。
- `apply(ctx, config = { clients: [] })`：`conf.register('touchpoint', touchpointSchema, config)` → `conf.whenReady()` → `conf.get('touchpoint')`（失败记 error 返回）→ `applyTouchpointClients`。
- 导出：`EventCenterClientTransport`、topics、`TOUCHPOINT_CALL_TOOL_NAME` / `registerTouchpointTool`、schemas、配置类型、`TouchpointClientRuntime`。

`src/server.ts`

- 再导出 SDK 的类 / 类型与 `buildReply` / `buildPresence` / `mergeOptions` / `roleEntry` / `toMessageError` 等；另再导出 `addRoleInfo`、`ROLE_INFO_CAPACITY` / `ROLE_INFO_DESCRIPTION` / `ROLE_INFO_OUTPUT`；导出 `EventCenterServerTransport`、topics、`touchpointServerSchema`。
- `TouchpointServerOptions { meta: Meta; clientId: string; requestTimeoutMs?: number }`。
- `TouchpointServerHandle { server; transport; startTransport(); online(); offline(); start(); dispose(); registerEndpoint(meta, capacities): Promise<Role>; unregisterEndpoint(id): Promise<void>; request(msg): Promise<Message>; notify(msg): void }`。
- `createTouchpointServer(ctx, options)`：校验 meta.id 与 clientId → `new EventCenterServerTransport(ctx, { serverId: meta.id, clientId, requestTimeoutMs })` → `new TouchpointServer(transport, meta)`（构造 offline）→ `transport.bind(server)`；`startTransport()` 只订阅；`online()` / `offline()` 显式调用且幂等；`start()` 等价于 `startTransport()`；`dispose()` 仅在 online 时 `server.offline()` + close；`ctx.effect` 兜底 dispose。

**二、核心链路流程图**

工具调用（Agent → Endpoint）：

```
agent.touchpoint_call(...)
  → client.request({ source: client.role, target, capacity_name, input })
    target=Client  → Client 本地 dispatch
    target=Server/Endpoint → EventCenterClientTransport.send_request
      interact(touchpoint.server.<serverId>.request, encode(msg))
        → EventCenterServerTransport 入站 bindRequest
          → server.on_request → routeRequest → dispatchTo
            → 端点 ACTIVE 能力 call
          → buildReply → eventCenter.reply
      → decodeMessage(reply)
  → toJson(reply) 返回纯 JSON
```

端点事件 → Agent：

```
端点插件
  role.call('capacity.notify.agent', event, { reply })
  handle.notify({ target: Agent, source: 端点 Role, output, options })
    → EventCenterServerTransport.send_notification
      publish(touchpoint.client.<clientId>.notify, encode(msg))
        → EventCenterClientTransport 入站 bindNotification
          → client.on_notification → deliverToAgent
            ensureAgent → agent.call('capacity.perceive.notify', 整条 Message JSON)
              → publish(companion-bot.agent.<sessionId>)
```

上下线 → Agent：

```
Server 自身：
server.online() / offline()
  → announce target=Client
  → client.on_notification target=Client → servers.register / unregister
  → Client 注册表钩子 → target=Agent 的 online / offline

Endpoint：
server.registerEndpoint / unregisterEndpoint
  → endpoints.register / unregister → announce target=Agent
  → EventCenterServerTransport.send_notification
  → EventCenterClientTransport 入站 → client.on_notification
    target=Agent → deliverToAgent
    target=Client → handleClientNotification（维护 servers 表）
```

Agent 唤醒：

```
client.ensureAgent()
  → agentRole.call('capacity.perceive.wake')
    → createAgentRole 的 wake 回调
      → companion-bot wake(ctx, { sessionId, model? })
```

传输入站请求：

```
decodeMessage
  → inbound.on_request(msg)
    正常返回 → eventCenter.reply(回复)
    抛 dropped → 记日志，不回包
    抛其他异常 → errorReply 回包
```

**三、职责边界**

SDK 提供：

- 协议类型、Message、TouchpointError、toMessageError。
- Role / RoleInfo / Meta / RoleRegistry；id 生成与 proxy 规则。
- CapacityTree / CapacityNode / 默认能力 / CapacityContext。
- TouchpointClient / TouchpointServer：来源校验、权威 source、target 路由、ACTIVE 分发、回复与错误、上下线通知、ensureAgent / deliverToAgent。
- Message 构造：buildReply / buildPresence / mergeOptions。

本插件实现：

- `EventCenterClientTransport` / `EventCenterServerTransport`：四方法 + bind / start / close；入站请求的回复与 `dropped` 丢弃。
- wire 编解码。
- Agent Role 的 wake / notify 回调。
- client-service 装配与 `agent/created` 工具注册。
- `touchpoint_call`。
- `./server` 工厂与 SDK 再导出。

触点插件实现：

- 用 `createTouchpointServer` 建 Server，配稳定 meta.id 与 clientId，`startTransport()` 常驻但不自动 online。
- 物理连接建立时 `online()` 再 `registerEndpoint`；断开时先 `unregisterEndpoint` 再 `offline()`。
- EndpointCapacity：ACTIVE 业务能力；PASSIVE `capacity.notify.agent` 构造 Agent 载荷。
- 端点事件：先本地 call `notify.agent`，再 `handle.notify` 发通知。
- 端点主动请求 / 通知走 `handle.request` / `handle.notify`。

DSH 宿主装配：

- profile dependencies 安装本包与触点插件；companion-bot preset 里挂 `touchpoint` 行（先于 server 插件）。
- conf 配 `touchpoint.clients`，sessionId 与各 Server 的 clientId 对齐。

---

> **依赖**

- `@fate-ironist/touchpoint`（同作者）：TouchpointClient / TouchpointServer、Role、addAgentCapabilities、Message、MessageTransport、TouchpointError。
- `@fateironist/dsh-event-center`（同作者）：传输的 interact / publish / subscribe / reply。
- `@fateironist/dsh-companion-bot`（同作者）：`./wake` 导出的 wake；`companion-bot.agent.<sessionId>` 的既有 subscription 链。
- `@deepseek-ai/dsh-tools`（官方）：defineTool，注册 `touchpoint_call`。
- `@deepseek-ai/dsh-agent`（官方）：Agent / agent/created 类型。
- `@deepseek-ai/cordis`（官方）：Context / inject / effect。
- `@fateironist/dsh-base`（同作者）：moduleLog。
- `@deepseek-ai/schemastery`（官方）：配置 schema。

---

> **配置**

```yaml
touchpoint:
  clients:
    - sessionId: companion-bot-xxxx   # 必填且唯一；同时作为 clientId，Server 侧引用同一个 id
      model:
        provider: ""
        model: ""
    - sessionId: companion-bot-yyyy
      model:
        provider: ""
        model: ""
  behaviorScan:
    enabled: true          # 默认开启
    intervalSeconds: 300   # 默认 5 分钟，最小 60
```

- 每个条目 = 一对 Client + Agent，启动时全部创建。
- model 只作用于该 session 的新建 / 恢复；双空跟随宿主默认。
- preset 子插件挂载时 apply 的 config 可能为 undefined；配置以 conf ready 后的行为准。

---

> **修订记录**

谁、何时、改了哪个部分、一句概括。设计部分的修改只有用户能记。

- 2026-12-04 · AI · 新建 dsh-touchpoint 的 refactor 文件：设计节按「实现方接入」角度重写；补齐 AI 理解、实现同步（代码地图 / 链路 / 职责）、依赖、配置、修订记录。
- 2026-12-05 · AI · role.info：`./server` 再导出 `addRoleInfo` / `ROLE_INFO_*`；`touchpoint_call` 描述与发现链路加 role.info；SDK 升 0.0.3。
- 2026-12-06 · AI（用户特例授权）· 显式生命周期：SDK 构造 offline、registerEndpoint 要求 online；工厂拆 `startTransport` / `online` / `offline`，不再自动上线；触点插件按物理连接边界驱动上下线；SDK 0.1.1、dsh-touchpoint 0.1.1。
- 2026-12-06 · AI（用户拍板）· 预设行为扫描：`behaviorScan` 配置；Agent Role 挂 schedule 能力，经 event-center 委托 companion-bot；详见 `touchpoint-behavior-prime.md`。
