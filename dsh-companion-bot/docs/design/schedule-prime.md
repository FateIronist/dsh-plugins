# schedule-prime.md

节与节之间用 `---` 分割线；每节开头用引用块行说明本节主体，不用 markdown 标题分节。

---

> **设计（用户专属）**

> **红线规则**：本节仅且只能由用户维护，AI 不得做任何修改——包括改错别字、补条目、调措辞。AI 发现本节有误或需变更，只能向用户报告、由用户亲手修改。违反此规则，本文档失效。

（待用户补充。当前实现以《AI 理解》为准。）

---

> **AI 理解（参考）**

**定位**

companion-bot 是定时任务的唯一管理者。它订阅 `companion-bot.act.schedule`，用宿主 `ctx.schedule` 创建 / 更新 / 删除任务；dsh-touchpoint 与 Agent 只通过事件调用，不直接操作宿主 schedule。

**一、事件协议**

主题：`companion-bot.act.schedule`，模式 interact。

payload：

```ts
{
  action: 'save' | 'delete' | 'list'
  sessionId: string
  taskKey?: string
  prompt?: string
  intervalSeconds?: number
}
```

- `save`：创建或更新；同 `(sessionId, taskKey)` 幂等。
- `delete`：删除该 session 的指定 taskKey 任务，即时删宿主任务。
- `list`：列出该 session 的任务。
- 回复：`{ ok, task?, tasks?, error? }`。

**二、实时视图**

不维护内存注册表。每次操作实时读：

- `sessionPersistence.list()`，按 `agentPreset === preset` 过滤；
- `ctx.schedule.list()`，解析 title。

只处理本 preset session 的任务；其他 preset / 其他插件的任务不碰。

**三、title 规范**

```
[sessionId][taskKey] <可读标题>
```

- `sessionId` 冗余保留，强调区分不同 session；
- `taskKey` 同 session 内唯一；
- 解析正则 `^\[([^\]]+)\]\[([^\]]+)\]`；
- 同 `(sessionId, taskKey)` 多条保留最新，其余删除；title 不合规、target 与 title session 不一致的删除。

**四、wake 兜底**

`save` 时若 `sessionPersistence.stat(sessionId)` 为空：

1. 直接 `wake(ctx, { sessionId })`；
2. wake 创建 session + Agent；
3. 再创建任务。

不等待下次启动。

**五、工具与提示词**

- 新增通用工具 `event_publish`：`{ mode:'interact'|'notify', topic, payload, timeoutMs? }`，不限制主题。
- 移除官方 `@deepseek-ai/dsh-tool-schedule`，避免 Agent 绕过 companion-bot 直接建任务。
- 系统提示词新增 `companion-bot:schedules` 段，写事件协议、title 规范、工具选择。

**六、边界**

- 不合并多台设备，不解析 `<预设行为>`。
- 不规定 taskKey 的业务含义；由调用方决定。
- 任务到点只投递 prompt，执行由 Agent 负责。

---

> **实现同步（AI 可维护）**

**一、代码地图与接口**

| 文件 | 内容 |
|---|---|
| `src/schedule/index.ts` | `applyScheduleService`：订阅 act.schedule，实时 list，save/delete/list，wake 兜底，清理。 |
| `src/schedule/tool.ts` | `registerEventPublishTool`：通用 `event_publish` 工具。 |
| `src/subscription/index.ts` | `agent/created` 时注册 `event_publish`。 |
| `src/index.ts` | conf ready 后 `applyScheduleService`。 |
| `cordis.patch.yml` | 移除 `tool-schedule`。 |
| `seed/companion-bot/system/schedules.md` | 定时任务命名规范与工具选择。 |
| `seed/conf/conf.yml` | `companion-bot:schedules` order 295。 |

```ts
export const SCHEDULE_TOPIC = 'companion-bot.act.schedule'
export const MIN_INTERVAL_SECONDS = 60

export interface ScheduleDeps { wake: typeof wake }
export function applyScheduleService(ctx, log, preset, deps?): void

export const EVENT_PUBLISH_TOOL_NAME = 'event_publish'
export function registerEventPublishTool(agentCtx, ctx, log): void
```

**二、核心链路**

```
save
  → sessionPersistence.stat(sessionId)
      为空 → wake(ctx, { sessionId })
  → sessionPersistence.list() 过滤 preset
  → ctx.schedule.list() 解析 title
  → 清理重复 / 不合规 / 非受管
  → (sessionId, taskKey) 存在 → edit(update)
   不存在 → create，title=[sessionId][taskKey] ...
```

**三、职责边界**

- companion-bot：事件协议、实时视图、title 规范、wake 兜底、任务清理、通用事件工具。
- dsh-touchpoint：Agent schedule 能力与行为扫描注册。
- Agent：用 `event_publish` 或 schedule 能力操作任务；touchpoint 操作用 `touchpoint_call`。

---

> **依赖**

- 宿主 `schedule` 服务：`ctx.get('schedule')`，由 deployment 挂载。
- 宿主 `sessionPersistence`：读取 preset session 与 stat。
- `@fateironist/dsh-event-center`：subscribe / reply。
- `@deepseek-ai/dsh-tools`：`event_publish` 工具。
- 本插件 `subscription/wake`：session 不存在时创建并唤醒。

---

> **配置**

事件协议本身无配置；定时任务频率由调用方（如 `touchpoint.behaviorScan.intervalSeconds`）决定。

系统提示词清单新增：

```yml
- name: companion-bot:schedules
  order: 295
  file: /companion-bot/system/schedules.md
```

---

> **修订记录**

谁、何时、改了哪个部分、一句概括。设计部分的修改只有用户能记。

- 2026-12-06 · AI（用户拍板）· 新建：companion-bot 作为定时任务唯一管理者；act.schedule 事件、实时 list、title `[sessionId][taskKey]`、wake 兜底、`event_publish` 工具、移除官方 schedule 工具。
