# @fate-ironist/dsh-touchpoint

Touchpoint 框架 SDK：与插件、传输方式无关的协议模型 + Server / Client 模板。

## 模型

- 消息是唯一交互形态：`mode`（req / notify）、`target`（接收方角色）、`source`（发送方角色）、`capacity_name`、`input`、`output`、`error`、`options`。
- 请求与回复都是 `req`：角色两端互换、`input` → `output`；区分由传输层上下文决定，消息不带 id。
- 能力树按点分路径组织（capacity / capacity.l1 / capacity.l1.l2）；每个前缀都是一个节点。
  - `ACTIVE`：对外可调用；`PASSIVE`：由发送方本地生成，树中仅作感知展示；`FAMILY`：只作分组。
- 内置能力：`capacity.list`、`capacity.perceive.list`、`capacity.perceive.online` / `offline`。
- 业务错误进回复的 `error`（code / message / details）；传输错误由底层 reject。

## Server

```ts
const server = new TouchpointServer({
  meta: { id: 'server-1', name: 'Demo' },
  clientTransport: serverSide, // MessageTransport
})
await server.online()

server.role.capacityTree.add(new CapacityNode({ name: 'capacity.demo', type: 'FAMILY' }))
server.role.capacityTree.add(
  new CapacityNode({
    name: 'capacity.demo.echo',
    type: 'ACTIVE',
    call: (input) => input ?? null,
  }),
)

// 端点上线：绑定端点回程 + 注册，注册钩子负责通知 Agent
server.registerEndpoint(endpointRole, endpointServerSide)
server.unregisterEndpoint('ep-1')
```

端点侧入站处理器用 `createEndpointHandler(endpointRole)`。各传输的入站分别绑到
`server.handleMessage`、`client.handleMessage`、`server.handleEndpointMessage(id, msg)`。

## Client

```ts
const client = new TouchpointClient({
  meta: { name: 'Client' },
  serverTransport: clientSide,
  agentTransport: agentClientSide,
  agent: { wake, deliver },
})

const reply = await client.requestServer({
  serverId: 'server-1',
  capacity_name: 'capacity.demo.echo',
  input: { hello: 'world' },
})
const endpointReply = await client.requestEndpoint({
  serverId: 'server-1',
  endpointId: 'ep-1',
  capacity_name: 'capacity.ep.ping',
})
```

`requestServer` / `requestEndpoint` 返回回复消息；`reply.error` 非空即失败，`reply.output` 可同时带部分结果。

## 边界

- 只考虑带原生回程的传输（HTTP / event-center / 进程内）；配对由传输层负责，消息不带 id。
- 不做文件流式；文件只有 base64 与 URL 引用两种形态。
- 不依赖 Cordis / DSH 插件。

## 测试

```bash
pnpm test
```

`MemoryTransport` / `createMemoryTransportPair` / `createFakeAgent` / `flush` 用于进程内全链路测试。
