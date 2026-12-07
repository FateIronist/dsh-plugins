# touchpoint-behavior-prime.md

节与节之间用 `---` 分割线；每节开头用引用块行说明本节主体，不用 markdown 标题分节。

---

> **设计（用户专属）**

> **红线规则**：本节仅且只能由用户维护，AI 不得做任何修改——包括改错别字、补条目、调措辞。AI 发现本节有误或需变更，只能向用户报告、由用户亲手修改。违反此规则，本文档失效。

（待用户补充。当前实现以《AI 理解》为准。）

---

> **AI 理解（参考）**

本节是 AI 对 dsh-touchpoint 预设行为协议的理解，供实现参考；与设计节冲突时，以设计节为准。

**整体图景**

预设行为是 **dsh-touchpoint 协议**的内容，不属于 touchpoint SDK 协议。SDK 只负责感知与能力调用；dsh-touchpoint 在 Agent Role 上提供定时任务能力，把注册请求经 event-center 委托给 companion-bot；Endpoint 通过 `role.info` 携带预设行为提示；Agent 消费这些提示。

一句话：**Endpoint 声明预设行为，dsh-touchpoint 提供能力入口，companion-bot 管定时任务，Agent 自行执行。**

**一、`<预设行为>` 标签**

- 位置：Endpoint Role 的 `capacity.perceive.role.info` 返回的 `detail` 内。
- 包裹：`<预设行为>` 与 `</预设行为>` 之间是一段自然语言。
- 归属：只有 Endpoint 可以携带；Server / Client / Agent 的 `role.info` 不带预设行为。
- 缺失：detail 中没有该标签的 Endpoint 视为无预设行为。
- 内容：由 Endpoint 实现方决定，dsh-touchpoint 不解析、不规定。

**二、Agent 定时任务能力**

Agent Role 默认挂三个能力：

```
capacity.schedule.save     { taskKey, prompt, intervalSeconds }
capacity.schedule.delete   { taskKey }
capacity.schedule.list     {}
```

- 能力内部固定当前 Agent 的 `sessionId`，不允许指定其他 session。
- 回调通过 `event-center.interact('companion-bot.act.schedule', { action, sessionId, ... })` 委托给 companion-bot。
- 返回 companion-bot 的回复：`{ ok, task?, tasks?, error? }`。

**三、注册与实时视图**

- Client 在 Agent 创建后调用 `capacity.schedule.save`，注册 `behavior-scan`；`enabled=false` 时调用 `delete`。
- companion-bot 不维护内存注册表：每次操作实时读 `sessionPersistence.list()` 和 `ctx.schedule.list()`。
- 只处理本 preset 的 session；title 规范 `[sessionId][taskKey] ...`，同 session 同 `taskKey` 只保留一条。
- session 不存在时先 wake，再建任务。

**四、工具分工**

- touchpoint 感知 / 调用：`touchpoint_call`。
- 定时任务：通用事件工具 `event_publish`，不提供 schedule 专用工具。
- 宿主官方 `schedule_*` 工具不在 companion-bot preset 中挂载。

---

> **实现同步（AI 可维护）**

本节只同步 dsh-touchpoint 自己的实现，不包含 companion-bot 的实现。

**一、代码地图与接口**

| 文件 | 内容 |
|---|---|
| `src/agent-role.ts` | Agent Role 默认能力 `capacity.schedule.save / delete / list`，回调 `event-center.interact('companion-bot.act.schedule', ...)`。 |
| `src/behavior-scan.ts` | `registerBehaviorScan(agentRole, config, log)`：enabled 时调 save，否则调 delete。 |
| `src/client-service.ts` | Agent 创建后注册 `touchpoint_call` 与 behavior-scan；热重挂时为已存在 Agent 补一次。 |
| `src/conf.ts` | `behaviorScan.enabled` / `intervalSeconds`。 |

```ts
// agent-role.ts
const SCHEDULE_TOPIC = 'companion-bot.act.schedule'
// save / delete / list 三个 CapacityNode，call 内固定 sessionId

// behavior-scan.ts
export const BEHAVIOR_SCAN_PROMPT: string
export function registerBehaviorScan(agentRole: Role, config: TouchpointBehaviorScanConfig, log: LogMethods): void
```

**二、核心链路**

```
Client 启动 / agent/created
  → registerBehaviorScan
    → Agent capacity.schedule.save
      → eventCenter.interact('companion-bot.act.schedule', {
          action:'save', sessionId, taskKey:'behavior-scan', prompt, intervalSeconds
        })
      → companion-bot 创建 / 更新任务
```

**三、职责边界**

- dsh-touchpoint：提供 Agent 定时任务能力、注册行为扫描、固定 prompt。
- companion-bot：taskKey 幂等、title 规范、实时 list、wake 兜底、任务清理。
- Agent：收到提醒后按 Endpoint 的 `<预设行为>` 自行执行。

---

> **依赖**

- `@fate-ironist/touchpoint`：Agent Role、CapacityNode。
- `@fateironist/dsh-companion-bot`：wake；companion-bot 的 act.schedule 事件由 event-center 承载。
- `@fateironist/dsh-event-center`：interact / notify。

---

> **配置**

```yml
touchpoint:
  behaviorScan:
    enabled: true          # 默认开启
    intervalSeconds: 300   # 默认 5 分钟，最小 60
```

`<预设行为>` 的内容不在 dsh-touchpoint 配置里，而在各 Endpoint 的 `role.info`。

---

> **修订记录**

谁、何时、改了哪个部分、一句概括。设计部分的修改只有用户能记。

- 2026-12-06 · AI（用户拍板）· 新建 dsh-touchpoint 的预设行为协议：`<预设行为>` 标签、定时节拍、Agent 消费与边界。
- 2026-12-06 · AI（用户纠正）· 去掉 passport 的预设行为与执行约定；恢复 dsh-touchpoint 自己的实现同步。
- 2026-12-06 · AI（用户拍板）· 定时任务改为 Agent 能力 → event-center → companion-bot；实时 list，不维护内存注册表；title `[sessionId][taskKey]`。
