# api-engine —— qq-napcat 机制 prime

节与节之间用 `---` 分割线；每节开头用引用块行说明本节主体，不用 markdown 标题分节。

---

> **设计（用户专属）**

> **红线规则**：本节仅且只能由用户维护，AI 不得做任何修改——包括改错别字、补条目、调措辞。AI 发现本节有误或需变更，只能向用户报告、由用户亲手修改。违反此规则，本文档失效。

这部分的理念是，将自然语言作为高级编程语言，由 AI 将自然语言编译成各色编程语言，此时黑盒就能极大削弱。
因此这里会有详细的架构设计、机制设计、运行逻辑，并随着深入不断细化。
AI 必须完全收敛到该设计，对任何一个句子都必须遵守，哪怕它是错的也必须先向用户汇报，让用户修改该部分，然后才继续收敛。


1. 顶层抽象
   - api engine 作为入口，在 ws-engine 客户端订阅事件后被回调调用。
2. 核心引擎
   - 提供一个 api 引擎，用于发起调用，该工具分层：入口、`delayBlockingQueue`、`filter-chain`、请求客户端。然后需要配置 napcat 的 http 地址（非 volatile）和 token（volatile）。
   - 入口：用于传入参数、载荷、目标地址等等。
   - `delayBlockingQueue`：空时阻塞队头，满时阻塞队尾，容量可配置（volatile），默认 100，每个成员携带 `delay`（ms 为单位）、`isTyping`、`timeoutTime`（时间戳）字段。
   - `filter-chain`：多个 filter 串起，每个 filter 可以配置优先级（数字，默认 100，越大越靠后，同级时按照注册顺序），三个钩子：`beforeQueue`（入队前，可拦截）、`before`（出队后）、`after`（收尾，逆序）。
     - 内置 `risk` filter，优先级 100，根据一定规则计算 delay、判断是否需要发送正在输入中 `isTyping`。
     - 内置 `log` filter，优先级 100，记录日志。
     - 内置 `timeout` filter，优先级 100，可配置 timeout 时间（volatile，默认 60000 ms，用于 + 调用时的时间戳，计算超时的时间点），`beforeQueue` 中计算并设置。
   - 请求客户端：发起 HTTP 请求，并返回响应。
3. 详细机制
   - 请求经过入口后先走 `filter-chain` 的 `beforeQueue` 方法。
   - 其中会经过 `risk` filter 的 `beforeQueue`，其可配置（volatile）基础 delay 时间（全局通用，不区分 url，先做这个简单实现）、随机浮动时间上限、打字时长关键变量数值、delay 时间上限。
   - 对于文本类信息（私聊、群聊、qq空间、qq空间回复等等）**delayMs = baseMs + perCharMs × 字数 + 随机(0~jitterMs)**，对于非私聊信息请求 **delayMs = baseMs + 随机(0~jitterMs)**，其中文件类发送是 **delayMs = baseMs + 随机(0~jitterMs)**。若超出上限则 delay 为配置值。然后根据是否为私聊判断 `isTyping`。
   - 然后进入 `delayBlockingQueue`，请求客户端另开单线程循环消费 `delayBlockingQueue`，因为是阻塞队列，因此不会导致 cpu 爆满。
   - 出队时先走 `filter-chain` 的 `before`，然后根据 `timeoutTime` 判断是否超时。之后循环 sleep，每秒循环一次，每次循环都先判断是否超时，然后若 `isTyping` 为 true 则发送正在输入中事件，然后 sleep 1s；然后发起正式请求，请求时需要根据 `timeoutTime` 算出剩余超时时间，超时时打断 HTTP 请求。
   - **`set_input_status` 协议**：`event_type` 1 = 输入中，2～3 秒自动过期；2 = 无任何渲染，等于无效；0 = 长驻语音态。
   - 请求结束后走 `after`（收尾，逆序）。


---

> **实现同步（AI 可维护）**

本节是「设计」编译成代码的结果。写本节前先读「设计」，只同步、不扩 scope。

> 触点能力发现与事件回复已拆到 `touchpoint-server-prime.md`；`actions.ts` 仍是六域能力快照，`engine.call` 由 server 的能力 handler 调用。

文件结构：

- `src/index.ts`：插件入口（根侧）——inject conf/log/datahome/eventCenter；注册 conf 行 `qqNapcat`、登记 seed；创建 touchpoint server（clientId 来自 `qqNapcat.touchpoint.clientId`，空则收件不启动）；conf ready 后创建 api-engine 与 WS 连接，动作能力回调通过 `engine.call` 出站
- `src/api-engine/actions.ts`：六域 action 快照——按 msg/group/friend/media/file/account 列出 action 名与描述（源自 docs/reference/api-ref 备份）；touchpoint server 用它生成 endpoint 能力组；未入表 action 不暴露
- `src/api-engine/engine.ts`：出站入口——`call(action, params)`；由 touchpoint server 的能力 handler 调用
- `src/conf.ts`：schemastery 配置 schema——wsEngine 段（连接四件套 + localize + whitelist）与 apiEngine 段（httpUrl/token/queue/risk/timeout）同行两机制段
- `src/api-engine/filter-chain.ts`：filter 注册表——priority 稳定排序（默认 100，大者靠后，同级注册序）、beforeQueue/before/after 三钩子编排；beforeQueue 可拦截（拦截即返回，不产生 timeoutTime，不耗预算）
- `src/api-engine/filters.ts`：内置三 filter 同文件——timeout（beforeQueue 中 timeoutTime = 调用时刻 + budgetMs，写入成员）/ risk（beforeQueue 算 delay：文本类 base+perChar×字数+随机（0～jitterMs 闭区间），其余 base+随机，超 maxDelayMs 取配置值；私聊目标判 isTyping）/ log（调用全周期日志：开始 debug/成功 info/超时与失败 warn）
- `src/api-engine/queue.ts`：DelayBlockingQueue——队头空阻塞/队尾满阻塞，容量 volatile 读；成员 `{action, params, args, delay, isTyping, timeoutTime, resolve}`；两侧 park 都支持 AbortSignal 打断
- `src/api-engine/engine.ts`：入口 call() + 单消费循环——runBeforeQueue（拦截即返回）→ push（队尾 park 按 deadline 现造 AbortSignal.timeout(remaining) 闹钟，abort 即 phase=queue 超时返回）→ 循环 pop → before 链 → 超时检查 → 1s 切片循环（先查超时，isTyping 则发 set_input_status，睡满 delay 为止）→ 正式请求 → after 链（逆序，拦截/超时/成功同一根管道）→ resolve；超时是返回值不是异常，消费循环永不抛
- `src/api-engine/transport.ts`：请求客户端——HTTP POST 全址+Bearer；`AbortSignal.timeout(min(剩余超时, transportMs))` 打断 NapCat 卡住（transportMs 为代码常量 30s，设计未单列，实现兜底）
- `seed/conf/conf.yml`：贡献 `qqNapcat.*` 全量配置；提示词条目见 touchpoint-server-prime.md

已知缺陷标注（设计拍板接受，为简化实现）：**队列内缓冲等待消费期间的超时不主动**——成员入队后躺队列里，要等消费循环 pop 到才检查 deadline；消费循环单线程串行，前一条 transport 挂死则后面积压成员不会主动超时，只能等前一条结束。注：原备案的「队尾等容量期间不主动叫醒」在编码时已被 deadline 闹钟堵上（park 带 AbortSignal，超时主动唤醒返回 phase=queue），本缺陷是同一简化思路下剩余的口子。

---

> **依赖**

记三类，一条一行，标清被依赖方身份。

- `@fateironist/dsh-base`（同作者 dsh 插件）：conf 服务（conf.yml 唯一真相，volatile 任意深度热更）、log 服务（moduleLog 模块日志）、datahome 服务（句柄/语料落盘根）
- `@deepseek-ai/cordis`（官方 harness 包）：插件运行时
- `@deepseek-ai/schemastery`（官方 harness 包）：配置 schema 与 .volatile() 标记

只记直接机制依赖，不考虑间接依赖。

位置例外：`docs/reference/api-ref/` 历史语料备份（不再 seed 到 datahome）。

---

> **配置**

本机制配置依赖 `@fateironist/dsh-base` 的 conf 机制：`<datahome>/conf/conf.yml` 为唯一配置来源；行尾注释两档——`# volatile：`（保存即热更，不重挂）、`# 挂载期：`（改动重挂所在行），volatile 判定唯一依据是 schema 的 `.volatile()` 标记。

机制占用的 conf.yml 字段以 yml 代码块全例呈现（只列本机制字段，不抄全局）：

```yml
qqNapcat:
  apiEngine:
    httpUrl: 'http://127.0.0.1:3000'  # 挂载期：NapCat HTTP 基址，全址收死在配置
    token: ''                          # volatile：Bearer 凭证
    queue:
      capacity: 100                    # volatile：队尾阻塞容量
    risk:
      baseMs: 500                      # volatile：基础延迟（全局通用，不区分 action）
      perCharMs: 50                    # volatile：文本类每字延迟
      jitterMs: 300                    # volatile：随机浮动上限
      maxDelayMs: 10000                # volatile：delay 上限，超出取配置值
    timeout:
      budgetMs: 60000                  # volatile：整条调用总预算，timeout filter 算 timeoutTime 用
```

> `qqNapcat` 字段由 `seed/conf/conf.yml` 贡献；提示词条目见 touchpoint-server-prime.md；启动时各插件 seed/conf 先合并，再整份覆盖 conf.yml；`cordis.patch.yml` 只保留装配行。

---

> **修订记录**

谁、何时、改了哪个部分、一句概括。设计部分的修改只有用户能记。

- 2026-11-20 · 用户 · 设计节重构定稿（机制/核心引擎/详细机制三段，timeoutTime 时间戳方案，risk/log/timeout 三内置 filter）
- 2026-11-20 · AI · 实现同步节初版直写（文件结构 + api-engine-impl.html 流程图 + 已知缺陷标注 + 依赖 + 配置）· 闸口 1 已拍板
- 2026-11-20 · AI · 编码完成并回同步（实现同步节按落地代码校准：tool.ts 与 filters/ 三文件合入 agent.ts/filters.ts；已知缺陷改注队列缓冲等待；依赖节 cordis/eventCenter 拆条）· typecheck 干净、单测 35/35 过、build 出 lib/index.js + lib/agent.js
- 2026-11-20 · AI · 闸口 2 收敛检查处置（双 agent 并行：代码逻辑 6 偏差 + e2e 链路 16 项 14 PASS 2 FAIL）→ 全部收敛修：agent.ts 补 inject datahome（preset 侧挂载必炸）+ sendTyping 接线（isTyping 死链路）+ PROMPT_FILE 修正；receive.ts 自消息屏蔽改 sender.user_id 优先（设计口径）；index.ts 删 segmentsOf 死调用；seed 布局对齐设计（conf/system → system）并清嵌套 api-ref/api-ref 重复；位置例外路径改正 · 复测 PASS（preset 裸挂可装配 / prompt 段现读生效 / set_input_status 冒烟 3 次上行 event_type=1）
- 2026-11-21 · AI · 事件契约改名同步（用户拍板，companion-bot 两设计节用户已亲手修订）：依赖节 wake 事件名改 companion-bot.act.wake / companion-bot.act.wake-succeeded（连字符-点号边界根除 event-center 前缀匹配回环，D4 本名过滤随之撤除）；deliver.ts 实现同步见 ws-engine.md 修订记录；单测 36/36、已 build
- 2026-11-21 · AI · 提示词种子补齐（用户拍板 v4 计划）：seed 命名空间 qq-napcat/ → companion-bot/（api-ref 语料 + system/api-engine.md 随迁，agent.ts PROMPT_FILE 同步）；api-engine.md 正文重写——送达铁律 + 旧 ws-message 的 QQ payload 层并入（段数组/at 识别/多来源分回/媒体兜底），通用执行纪律迁 companion-bot agentbase 段；单测 36/36、已 build。**设计节 line 17 路径句（seed/qq-napcat/...）按红线未动，需用户亲手对齐**
- 2026-11-23 · AI · 用户授权格式润色设计节：seed 路径/delayBlockingQueue/filter-chain/钩子名/set_input_status/event_type 等字面量补反引号 + 逗号空格清理，内容主体未动
- 2026-11-23 · AI · 依赖节纠错：companion-bot 条的事件契约子句系初版从 ws-engine 依赖节误抄（本机制代码不发送/订阅 wake 事件，agent.ts 连 eventCenter 都不 inject），删契约留装配依赖；恰逢 D 方案 wake 契约归属变更（ws-engine deliver 改走导出函数），一并澄清
- 2026-11-24 · AI · 用户授权特例：设计节补 volatile 标注（http 地址非 volatile、token volatile、队列容量 volatile、timeout filter volatile、risk filter 参数 volatile），内容主体未动
- 2026-11-26 · AI · 按触点模型重构：新增 `qq-napcat.capacity.list`（六域目录）/ `qq-napcat.capacity.act.<action>`（每个 OneBot action 一个事件）；api-engine 移到根侧并挂 `applyCapability`；删除 preset 侧 `agent` 子插件与 `napcat_call` 工具；提示词迁 `seed/companion-bot/system/touchpoint/qq-napcat.md` 并由 `seed/conf/conf.yml` 贡献；`delayMs` 字段对齐设计改名 `delay`；单测 47/47、typecheck、build 通过
- 2026-11-26 · AI · 用户指令把插件配置迁入 `seed/conf/conf.yml`：补齐 `qqNapcat.*` 全量默认值，与 touchpoint 条目同文件贡献；`cordis.patch.yml` 只留装配行
- 2026-11-27 · AI · 全链路 presence 编码：api-engine 不再持有 event-center 订阅，只保留 `engine.call`；能力订阅、发现与 `presence.state` 特判迁到 `src/ws-engine/capability-client.ts`；typecheck、build 通过
- 2026-11-27 · AI · 用户指令将 api-ref 移出 seed：`seed/companion-bot/api-ref/` → `docs/reference/api-ref/` 留作备份；提示词删除 api-ref 段；actions.ts 快照来源改 docs 备份；能力 input 描述改为按 action 参数表构造。
- 2026-11-28 · AI · 能力明细对齐 AI tool 形状：`input` 更名为 `parameters`，`event` 保持调用事件名；`parameters`/`output` 补字段级 description、枚举说明与 `additionalProperties`（OneBot 参数保持开放）；单测 50/50、typecheck 通过。
- 2026-11-30 · AI · 按 touchpoint server 拆分：api-engine 只保留引擎与 action 快照；能力发现/回复迁到 touchpoint-server-prime.md；单测 41/41、typecheck、build 通过
