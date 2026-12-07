# dsh 插件挂载架构

这里说明 `plugins/` 下各插件注册在哪一层 context，以及为什么 touchpoint 不放宿主机根。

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
        └── dsh-folotoy-passport touchpoint（isolate folotoyWsServer）
```

## 规则

1. **通用插件挂宿主根**：base、event-center、media。它们提供跨 agent 的公共服务。
2. **touchpoint 挂 companion-bot preset**：qq-bot、qq-napcat、folotoy-passport。它们是 companion-bot 的接入端点，不应出现在宿主根。
3. **只保留一个装配点**：touchpoint 三包的 `cordis.patch.yml` 是空数组；真正的行只写在 `dsh-companion-bot/cordis.patch.yml` 的 preset 里，避免根/preset 双挂。
4. **preset 服务不泄漏根**：touchpoint 如果 `ctx.provide()` 了服务，必须在 preset 行加 `isolate`；当前 `folotoy-passport` 的 `folotoyWsServer` 已 isolate。
5. **preset 在注册时挂载**：`@deepseek-ai/dsh-agent-preset` 的 `plugins` 不是等 agent 创建才挂；preset 注册时就挂载。因此 touchpoint 仍然是开机启动、先于第一条消息，不会出现「没 agent 收不到消息」的死锁。
6. **Server 上下线由触点物理连接驱动**：factory 只 `startTransport()`，不自动 online；连接建立时 `online()` + `registerEndpoint`，断开时 `unregisterEndpoint` + `offline()`。Server 未 online 时 `registerEndpoint` 被拒绝。

## 文件对应

| 位置 | 内容 |
|---|---|
| `dsh-base/cordis.patch.yml` | 根：`base` |
| `dsh-event-center/cordis.patch.yml` | 根：`event-center` |
| `dsh-media/cordis.patch.yml` | 根：`media` |
| `dsh-companion-bot/cordis.patch.yml` | 根：`companion-bot` preset；preset 内：companion-bot + 三个 touchpoint |
| `dsh-qq-bot/cordis.patch.yml` | 空数组，不声明根行 |
| `dsh-qq-napcat/cordis.patch.yml` | 空数组，不声明根行 |
| `dsh-folotoy-passport/cordis.patch.yml` | 空数组，不声明根行 |

三个 touchpoint 只作为 profile 的 `dependencies` 安装，不放进 `dsh.profile.bundles`；`bundles` 只保留根级插件和 preset 声明。preset 行按包名从 node_modules 解析。

## 新增 touchpoint

1. 插件包写进 profile `dependencies` 安装，不放进 `dsh.profile.bundles`；`cordis.patch.yml` 写 `[]`。
2. 在 `dsh-companion-bot/cordis.patch.yml` 的 `preset-companion-bot.plugins` 里加一行。
3. 如果插件 `ctx.provide()` 了服务，给该行加 `isolate`。
4. 同步更新本 README 的层级图和文件对应表。
