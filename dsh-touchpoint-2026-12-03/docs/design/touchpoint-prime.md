# touchpoint-prime.md

节与节之间用 `---` 分割线；每节开头用引用块行说明本节主体，不用 markdown 标题分节。

---

> **设计（用户专属）**

> **红线规则**：本节仅且只能由用户维护，AI 不得做任何修改——包括改错别字、补条目、调措辞。AI 发现本节有误或需变更，只能向用户报告、由用户亲手修改。违反此规则，本文档失效。

0. 顶层抽象（touchpoint框架，与所在平台和具体实现无关）
    - touchpoint 是一类交互渠道，endpoint 是具体交互端点。一切皆能力。
    - client 代理 Agent，Server 代理 endpoint。
    - touchpoint server 提供以下服务：
      - 上层
        - 交互端点的注册服务
        - 交互端点向客户端的发现服务
        - 交互端点的能力发现服务
        - 向交互端点发起能力调用的服务
        - 服务端能力发现服务
        - 向服务端发起能力调用的服务
      - 下层
        - 服务端向客户端发送通知的服务
        - 服务端接收客户端请求的服务
    - touchpoint client 提供以下下服务：
      - 上层
        - 服务端注册服务
        - 客户端能力发现服务
        - 向客户端发起能力调用的服务
      - 下层
        - 唤醒 Agent 的服务
        - 接收 Agent 的请求的服务
        - 客户端接收服务端通知的服务
        - 客户端向服务端发起请求的服务
1. 模型：
    - touchpoint server 提供以下服务：
        - 上层
            - 交互端点的注册服务：
              - touchpoint 服务端维护一个端点注册表
                  - endpoints_register:["endpoint":{"id":"xxx", name:"xxx", meta:{(拓展字段，框架不使用) "ip":""},"state":"online"}]
              - 端点上线、下线会从注册表注册和注销
            - 交互端点向客户端的发现服务：
              - 端点注册会主动向客户端推送上线事件、注销会主动向客户端推送下线事件
                  - {"endpoint":{"id":"xxx", name:"xxx", meta:{(拓展字段，框架不使用) "ip":""},"capacity_name":"notify.endpoint.state","output":{"state":"online"/"offline","prompt":"给 Agent 的提示词（可选）"}}
            - 交互端点的能力发现服务：
              - touchpoint 服务端维护一个 端点：能力 端点能力注册表
              - 端点上线、下线会从能力注册表注册和注销
              - capacities_meta_register:[{"endpoint_id":"xxx", "capacities":["capacity":{"type":"group","name":"groupA","describition":"能力组介绍","capacities":["capacity":{"type":"capacity","name":"groupA.xxx","describition":"能力介绍","input_shema":"AI Tool-json格式","output_schema":"AI Tool-json格式"}]}] / "capacity":{"type":"capacity","name":"xxx.xxx","describition":"能力介绍","input_shema":"AI Tool-json格式","output_schema":"AI Tool-json格式"}}]
              - 此处注册表的 capacities 仅允许两种：1. 扁平-不存在能力组，capacities 下就是详细能力列表。2.层次-存在能力组，第一层一定全是能力组，第二层一定是详细能力，只允许存在一层分组架构。
              - 能力名称约定：按照 xxx.xxx.xxx....组织，比如 wifi.scan / chat.private.send 。而一个能力组下的 name 前缀一定和能力组 name 相同，比如 "group":"chat.private" 下有 chat.private.send_text / chat.private.send_audio 等等。
              - 注册表必须包含能力：
                  - capacities.list 返回能力列表，可以是所有具体能力，也可以是所有能力组，也可以是某个能力组下的具体能力。
            - 向交互端点发起能力调用的服务：
              - touchpoint 服务端维护一个 端点：能力名称：回调函数 注册表
              - capacities_register:[{"endpoint_id":"xxx", "capacities":["capacity":{"name":"xxx","callback": function(JSON input) return JSON output}]}]
              - 调用能力需要指定 endpoint_id、能力 name、JSON input, 返回 JSON output。
                - 请求格式：{"input":{"endpoint":{"id":"xxx"},"capacity_name":"xxx.xxx","input":"JSON"}}}
                - 返回结果：{"output":{"endpoint":{"id":"xxx", name:"xxx", meta:{(拓展字段，框架不使用) "ip":""},"capacity_name":"xxx.xxx","output":"JSON"}}}
              - 注册表必须包含能力：
                  - capacities.list 返回能力列表，可以是所有具体能力，也可以是所有能力组，也可以是某个能力组下的具体能力。
            - 服务端能力发现服务：
              - 服务端维护一个服务端本身的能力注册表
              - capacities_meta_register:["capacity":{"type":"capacity","name":"xxx.xxx","description":"能力介绍","input_shema":"AI Tool-json格式","output_schema":"AI Tool-json格式"}]
              - 约定同服务端端点能力注册表，但是不存在 type:group 类型，只能平铺，因为 server 能力比较少。
              - 注册表必须包含能力：
                - capacities.list 返回能力列表，所有具体能力。
                - endpoints.list 返回端点注册表
            - 向服务端发起能力调用的服务：
              - 服务端维护一个 能力名称：回调函数 服务端能力注册表
              - capacities_register:["capacity":{"name":"xxx","callback": function(JSON input) return JSON output}]
              - 调用能力需要指定 能力 name、JSON input, 返回 JSON output。
                - 请求格式：{"capacity_name":"xxx"","input":"JSON""}}
                - 返回结果：{"output":"JSON""}
              - 注册表必须包含能力：
                - capacities.list 返回能力列表，所有具体能力。
                - endpoints.list 返回端点注册表
        - 下层
            - 服务端向客户端发送通知的服务：《交互端点向客户端的发现服务》
              - 对返回值包装
                - 对 server 的通知能力结果：
                    - 返回结果：{"source":"server","output":{"server":{"server_name":"xxx","description":"触点描述","meta":{(拓展字段，框架不使用)}},"capacity_name":"notify.xxx"","output":"JSON""}}
                - 对 endpoint 的通知能力结果：
                    - 返回结果：{"source":"endpoint","output":{"server":{"server_name":"xxx","description":"触点描述","meta":{(拓展字段，框架不使用)}},"output":{"endpoint":{"id":"xxx", name:"xxx", meta:{(拓展字段，框架不使用) "ip":""},"capacity_name":"notify.xxx","output":"JSON"}}}
            - 服务端接收客户端请求的服务：《向交互端点发起能力调用的服务》、《向服务端发起能力调用的服务》
              - 对请求解包，对返回值包装 
                - 对 server 的能力请求：
                  - 请求格式：{"target":"server","input":{"server":{"server_name":"xxx"},"capacity_name":"xxx"","input":"JSON""}}
                  - 返回结果：{"source":"server","output":{"server":{"server_name":"xxx","description":"触点描述","meta":{(拓展字段，框架不使用)}},"capacity_name":"xxx"","output":"JSON""}}
                - 对 endpoint 的能力请求：
                  - 请求格式：{"target":"endpoint","input":{"server":{"server_name":"xxx"},"input":{"endpoint":{"id":"xxx"},"capacity_name":"xxx.xxx","input":"JSON"}}}
                  - 返回结果：{"source":"endpoint","output":{"server":{"server_name":"xxx","description":"触点描述","meta":{(拓展字段，框架不使用)}},"output":{"endpoint":{"id":"xxx", name:"xxx", meta:{(拓展字段，框架不使用) "ip":""},"capacity_name":"xxx.xxx","output":"JSON"}}}
    - touchpoint client 提供以下下服务：
        - 上层
            - 服务端注册服务：
              - server_register:["server":{"server_name":"xxx","describition":"触点描述", "meta":{(拓展字段，框架不使用)}}]
              - 服务端通过一定方式向客户端注册、注销。
            - 客户端能力发现服务：
              - 客户端能力注册表
              - capacities_meta_register:["capacity":{"type":"capacity","name":"xxx.xxx","describition":"能力介绍","input_shema":"AI Tool-json格式","output_schema":"AI Tool-json格式"}]
              - 约定同服务端能力注册表，但是不存在 type:group 类型，只能平铺，因为 client 能力比较少。
              - 注册表必须包含能力：
                - capacities.list 返回能力列表，所有具体能力。
                - server.list 返回服务端注册表
            - 向客户端发起能力调用的服务：
              - touchpoint 客户端维护一个 能力名称：回调函数 注册表
              - capacities_register:["capacity":{"name":"xxx","callback": function(JSON input) return JSON output}]
              - 调用能力需要指定 能力 name、JSON input, 返回 JSON output。
              - 注册表必须包含能力：
                - capacities.list 返回能力列表，所有具体能力。
                - server.list 返回服务端注册表
        - 下层
            - 唤醒 Agent 的服务：
              - 阻塞等待 Agent 被唤醒，使 Agent 处于能接受并处理信息的状态。未唤醒则阻塞等待唤醒，若已经唤醒则直接返回。
                - 典型实现为创建 session 或者 session 复用。
            - 接收 Agent 的请求的服务：《客户端向服务端发起请求的服务》、《向客户端发起能力调用的服务》、《向交互端点发起能力调用的服务》
              - 接受 Agent 发来的请求，并调用向客户端发起能力调用的服务、向服务端发起能力调用的服务、向交互端点发起能力调用的服务，然后返回 Agent。
              - 对于客户端能力调用请求：
                - 请求格式：{"target":"client","capacity_name":"xxx"","input":"JSON"} 
                - 返回结果：{"source":"client","capacity_name":"xxx"","output":"JSON"}
              - 其他见 touchpoint server 服务模块
            - 客户端接收服务端通知的服务：《唤醒 Agent 的服务》
              - 接受服务端推送的信息，调用唤醒 Agent 的服务，并向 Agent 发送信息
            - 客户端向服务端发起请求的服务：
              - 请求和返回格式见 touchpoint server 服务模块
2. 数据流
    - Agent <---> touchpoint client：唤醒 Agent 的服务、接收 Agent 的请求的服务、客户端向服务端发起请求的服务（内部返回给 Agent）、向客户端发起能力调用的服务（内部返回给 Agent）、客户端接收服务端通知的服务（内部注入 Agent 用户角色信息）
    - touchpoint client <---> touchpoint server：客户端接收服务端通知的服务-服务端向客户端发送通知的服务、客户端接收服务端通知的服务-服务端向客户端发送通知的服务、客户端向服务端发起请求的服务-向服务端发起能力调用的服务
    - touchpoint server <---> endpoint：交互端点的注册服务（上下线注册销毁）、交互端点向客户端的发现服务（上下线发布）、交互端点的能力发现服务（上下线同步能力、方法回调）、向交互端点发起能力调用的服务（方法回调）
3. 约定
    - 有三个角色 client、server、endpoint，各自能力注册表相互独立
    - notify 是特殊能力前缀，不允许占用。notify 能力是被动能力，不被主动注册和调用，且会直接透传给 Agent
    - 所有 output 原生支持携带 prompt 字段，用来提醒 Agent 的行为
    - {"target":"client","capacity_name":"xxx"","input":"JSON"}
      {"target":"server","input":{"server":{"server_name":"xxx"},"capacity_name":"xxx"","input":"JSON""}}
      {"target":"endpoint","input":{"server":{"server_name":"xxx"},"input":{"endpoint":{"id":"xxx"},"capacity_name":"xxx.xxx","input":"JSON"}}}
    - {"source":"client","capacity_name":"xxx"","output":"JSON"}
      {"source":"server","output":{"server":{"server_name":"xxx","description":"触点描述","meta":{(拓展字段，框架不使用)}},"capacity_name":"xxx"","output":"JSON""}}
      {"source":"endpoint","output":{"server":{"server_name":"xxx","description":"触点描述","meta":{(拓展字段，框架不使用)}},"output":{"endpoint":{"id":"xxx", name:"xxx", meta:{(拓展字段，框架不使用) "ip":""},"capacity_name":"xxx.xxx","output":"JSON"}}}

   
---

> **实现同步（AI 可维护）**

本节是「设计」编译成代码的结果。写本节前先读「设计」，只同步、不扩 scope。

当前包是纯 TypeScript SDK / 模板类：不依赖 DSH 插件、Cordis、WS/HTTP；传输由 `TouchpointTransport` 适配。

文件结构：

- `src/protocol.ts`——target/source、AgentRequest、AgentMessage、Capacity、TransportMessage、notify 前缀
- `src/transport.ts`——`TouchpointTransport` 接口
- `src/server.ts`——`TouchpointServer`：server 能力 / endpoint 能力两套注册表、调用、notify
- `src/client.ts`——`TouchpointClient`：server 注册表、client 能力、请求路由、notify 串行投递、AgentPort
- `src/testing.ts`——`MemoryTransport`、`createMemoryTransportPair`、`createFakeAgent`、`flush`
- `src/index.ts`——统一导出
- `tests/touchpoint.test.ts`——覆盖注册、发现、server/endpoint 调用、notify、隔离、错误

角色：

- `TouchpointServer`——代理 endpoint；维护 server 能力、endpoint 注册表与端点能力；响应 client 请求；推送 `notify.*`。
- `TouchpointClient`——代理 Agent；维护 server 注册表与 client 能力；路由 Agent 请求；把 server/endpoint 通知串行透传给 Agent。
- `TouchpointTransport`——只搬 `TransportMessage`；不解释业务。
- `AgentPort`——client 对 Agent 的唯一侵入面：`wake()` 与 `deliver(AgentMessage)`。

注册：

- client 公开 `registerServer(descriptor)` / `removeServer(name)`；DSH 实现由 companion-bot 的 client service 调用。
- `TouchpointServer.start(transport)` 不主动 announce；server 注册走 client service。
- endpoint 注册/注销时，server 通过 transport 推送 `notify.endpoint.state`，可带 `definition.statePrompts.online/offline`。

Server 注册表：

- endpoint 注册表：`id -> { endpoint, capacities, handlers, prompts, statePrompts }`；上线注册、下线删除。
- endpoint 能力：扁平或一层 group；名称前缀必须等于 group 名；`notify.*` 拒绝。
- server 能力：内置 `capacities.list` / `endpoints.list`，另有 `registerServerCapability(capacity, handler, prompt?)`；只允许平铺。
- 调用：`invokeServer` 与 `invokeEndpoint` 分离；`notify.*` 一律 forbidden；结果附上 server/endpoint 注册时维护的 `prompt`。
- 通知：`notifyServer(capacity_name, output, prompt?)` 与 `notifyEndpoint(endpoint_id, capacity_name, output, prompt?)`；`capacity_name` 必须以 `notify.` 开头；不注册。

Client：

- 只维护 server 注册表，不维护 endpoint 表。
- client 能力：内置 `capacities.list` / `server.list`，可 `registerClientCapability(definition, handler, prompt?)`；只允许平铺；`notify.*` 拒绝。
- `handleAgentRequest` 三路：target client / server / endpoint。
  - client：本地执行，返回 `ClientResult`；
  - server / endpoint：经 transport 请求，返回 `ServerResult` / `EndpointResult`。
- transport 方法：请求 `touchpoint.request`，通知 `touchpoint.notify`。
- 通知：只接受 server/endpoint source，按到达顺序串行 `wake + deliver`；不做 endpoint 缓存。

请求/结果：

- target client：`{ target:"client", capacity_name, input }` → `{ source:"client", capacity_name, output|error, prompt? }`
- target server：`{ target:"server", input:{ server:{server_name}, capacity_name, input } }` → `{ source:"server", output:{ server, capacity_name, output|error, prompt? } }`
- target endpoint：`{ target:"endpoint", input:{ server:{server_name}, input:{ endpoint:{id}, capacity_name, input } } }` → `{ source:"endpoint", output:{ server, output:{ endpoint, capacity_name, output|error, prompt? } } }`
- `notify.*` 直接透传 Agent，不经过能力注册表；通知同样可带 `prompt`。
- `prompt` 由 server 端维护，随 output 下发；client 不解释，原样交给 Agent。

当前状态：SDK 已按新设计重写并加入可选 `prompt`；单测 12/12、typecheck、build 通过。companion-bot / qq-bot / qq-napcat 已迁到 0.2 协议；`prompt` 按需填写，不强制。
---

> **依赖**

1. 运行时依赖：无；不依赖 DSH、Cordis、WS/HTTP。
2. 开发依赖：`typescript`、`tsdown`、`vitest`、`@types/node`。
3. 消费方式：companion-bot、qq-bot 等以普通 npm 依赖安装，不使用 `peer` / `dev link`。

---

> **配置**

无。SDK 不读取 `conf.yml`；仅通过构造参数 `TouchpointClientOptions`（`requestTimeoutMs` / `onError`）接收调用方配置。

---

> **修订记录**

1. 2026-11-29 AI：新建触点基础目录与 prime 文档；当前只含文档，不含代码文件。
2. 2026-11-29 AI：同步 server/client 角色、统一 JSON 字段、Agent 请求/结果/错误、端点通知、能力发现输出；不做分页，文件只传 URL。
3. 2026-11-29 AI：统一所有 Agent 消息最终信封为 `{ source:"client|server", payload }`；server 主动通知也由 client 包一层 `source:"server"` 再投递。
4. 2026-11-29 AI：落地纯 TS 框架——`protocol` / `transport` / `server` / `client` / `testing`；`TouchpointClient` 通过 `AgentPort` 侵入 Agent；单测 6/6、typecheck、build 通过。
5. 2026-11-29 AI：补 server 注销——`TouchpointServer.stop()` 发 `server.unregister`；client 处理并删除 server/endpoints，新增 `removeServer`；单测 7/7、typecheck、build 通过。
6. 2026-11-30 AI：按新设计重写 SDK——三 target/source、server/endpoint 能力分离、notify 前缀、client 去 endpoint 表并串行透传；单测 8/8、typecheck、build 通过。
7. 2026-11-30 AI：补齐依赖与配置说明；包版本改为 `0.0.2`；单测 8/8、typecheck、build 通过。
8. 2026-12-01 AI：实现设计约定「所有 output 原生支持 prompt」——结果/通知信封增加可选 `prompt`；server 能力、endpoint 能力、endpoint 上下线、client 能力均可维护提示；包版本改为 `0.0.3`；单测 12/12、typecheck、build 通过。
