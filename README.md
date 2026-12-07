# dsh 插件挂载架构

这里说明 `dsh-plugins/` 下各插件注册在哪一层 context，以及为什么 touchpoint 不放宿主机根。

## 两层 context

```text
宿主根 context（dsh web / profile loader）
├── dsh-base              conf / datahome / log
├── dsh-event-center      eventCenter
├── dsh-media             media 通用能力
└── agent-preset 行
    └── companion-bot preset 子树
        ├── 原生工具（bash / fs / web / todo ...）
        ├── dsh-companion-bot
        │   ├── agent-base：权限钉扎（event tools 已删除）
        │   ├── system-injection：提示词注入
        │   └── subscription：companion-bot.agent 独占投递 + wake
        ├── dsh-qq-bot          touchpoint
        ├── dsh-qq-napcat       touchpoint
        ├── dsh-folotoy-passport touchpoint（isolate folotoyWsServer）
        └── dsh-mobile-use      touchpoint（规划：云端 Server + 本地 mobile-mcp 桥）
```

## 规则

1. **通用插件挂宿主根**：base、event-center、media。它们提供跨 agent 的公共服务。
2. **touchpoint 挂 companion-bot preset**：qq-bot、qq-napcat、folotoy-passport，以及规划中的 mobile-use。它们是 companion-bot 的接入端点，不应出现在宿主根。
3. **只保留一个装配点**：touchpoint 各包的 `cordis.patch.yml` 是空数组；真正的行只写在 `dsh-companion-bot/cordis.patch.yml` 的 preset 里，避免根/preset 双挂。
4. **preset 服务不泄漏根**：touchpoint 如果 `ctx.provide()` 了服务，必须在 preset 行加 `isolate`；当前 `folotoy-passport` 的 `folotoyWsServer` 已 isolate。
5. **preset 在注册时挂载**：`@deepseek-ai/dsh-agent-preset` 的 `plugins` 不是等 agent 创建才挂；preset 注册时就挂载。因此 touchpoint 仍然是开机启动、先于第一条消息，不会出现「没 agent 收不到消息」的死锁。
6. **Server 上下线由触点物理连接驱动**：factory 只 `startTransport()`，不自动 online；连接建立时 `online()` + `registerEndpoint`，断开时 `unregisterEndpoint` + `offline()`。Server 未 online 时 `registerEndpoint` 被拒绝。mobile-use 的物理连接是本地桥 WSS，桥鉴权连上后 Server 才 online。

## 文件对应

| 位置 | 内容 |
|---|---|
| `dsh-base/cordis.patch.yml` | 根：`base` |
| `dsh-event-center/cordis.patch.yml` | 根：`event-center` |
| `dsh-media/cordis.patch.yml` | 根：`media` |
| `dsh-companion-bot/cordis.patch.yml` | 根：`companion-bot` preset；preset 内：companion-bot + 现有三个 touchpoint + mobile-use（规划） |
| `dsh-qq-bot/cordis.patch.yml` | 空数组，不声明根行 |
| `dsh-qq-napcat/cordis.patch.yml` | 空数组，不声明根行 |
| `dsh-folotoy-passport/cordis.patch.yml` | 空数组，不声明根行 |
| `dsh-mobile-use/cordis.patch.yml` | 规划中；实现后同样写空数组，preset 行挂 companion-bot |

touchpoint 包只作为 profile 的 `dependencies` 安装，不放进 `dsh.profile.bundles`；`bundles` 只保留根级插件和 preset 声明。preset 行按包名从 node_modules 解析。

## 版本与生命周期

- touchpoint 家族按 `大版本.小版本.patch` 管理；同一大版本线下，**同小版本才能共存**；peer 使用 `>=A.B.0 <A.Bnext.0`。
- 当前 0.1 线：SDK `0.1.1`、dsh-touchpoint `0.1.1`、qq-bot `0.1.3`、qq-napcat `0.1.3`、folotoy-passport `0.1.5`。
- 版本规则与机制账本见 [`../project/touchpoint/docs/versioning.md`](../project/touchpoint/docs/versioning.md)。
- Server 构造为 offline；`startTransport()` 不产生 presence；实现方在物理连接建立时显式 `online()`，断开时先注销端点再 `offline()`。

## mobile-use（规划）

- 云端插件 `dsh-mobile-use`：touchpoint Server，WS 监听 `127.0.0.1:47214`，nginx 2053 路径 `/mobile-use/ws`。
- 本地 `mobile-use-bridge`：启动 mobile-mcp（stdio），MCP 就绪后出站连 WSS；不监听公网端口，macOS 用 LaunchAgent 自启。
- 一个 Server 只对应一个本地桥；桥鉴权连接后 Server online，断开后注销全部端点并 offline。
- 设备 = Endpoint，MCP 工具 = 能力；MCP 帧原样透传，本地轮询用请求 id 分流；图片在云端落盘为绝对路径。
- 设计草案：[`dsh-mobile-use/docs/design/mobile-use-design.html`](dsh-mobile-use/docs/design/mobile-use-design.html)。

## 新增 touchpoint

1. 按 `versioning.md` 选定家族 A.B，peer 写 `>=A.B.0 <A.Bnext.0`；同线插件 patch 可不同。
2. 插件包写进 profile `dependencies` 安装，不放进 `dsh.profile.bundles`；`cordis.patch.yml` 写 `[]`。
3. 在 `dsh-companion-bot/cordis.patch.yml` 的 `preset-companion-bot.plugins` 里加一行。
4. 如果插件 `ctx.provide()` 了服务，给该行加 `isolate`。
5. 生命周期按规则 6：`startTransport()` 不自动 online；物理连接建立时 `online()` + `registerEndpoint`，断开时 `unregisterEndpoint` + `offline()`。
6. 同步更新本 README 的层级图、文件对应表、版本线。
