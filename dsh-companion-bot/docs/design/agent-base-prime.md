# agent-base-prime

状态：v0.4.1（2026-11-20）收敛检查完成·偏差已处置（权限钉扎 + 随机浮动定时任务）。

---

> **设计（用户专属）**

> **红线规则**：本节仅且只能由用户维护，AI 不得做任何修改——包括改错别字、补条目、调措辞。AI 发现本节有误或需变更，只能向用户报告、由用户亲手修改。违反此规则，本文档失效。

这部分的理念是，将自然语言作为高级编程语言，由 AI 将自然语言编译成各色编程语言，此时黑盒就能极大削弱。
因此这里会有详细的架构设计、机制设计、运行逻辑，并随着深入不断细化。
AI 必须完全收敛到该设计，对任何一个句子都必须遵守，哪怕它是错的也必须先向用户汇报，让用户修改该部分，然后才继续收敛。

1. bot 审批、沙箱权限
   - bot 会话无人看守，发起审批会阻塞，因此需提前配置 审批 和 沙箱权限。
   - 提供配置项（volatile），可以配置 审批 和 沙箱权限，审批默认为 `never`，沙箱默认为 `danger-full-access`。
   - 挂一个用户发送消息后的钩子，每次都直接通过 dsh-base 的 conf 机制实时读取 volatile 配置，将审批和沙箱权限重新设置。
   - 此处委托在 `subscription-prime.md` 机制里的 `end.ts` pipe 里实现。
2. 随机浮动定时任务
   - 定点式定时发言容易被风控盯上，而宿主定时服务只支持固定时刻——所以不改代码，靠任务提示词让 agent 自己续期、自己掷随机数。
   - 做法：不建周期任务，建一次性任务链。每次任务投递时，提示词末尾带续期指令——「把下一次改到 基准 ± 浮动分钟，别选整点半点、别和上次重复」。默认 30 分钟一次、浮动 ±10 分钟，参数先问用户再建。
   - 对应和社交媒体等有风控相关的定时任务一般为随机浮动，其余可为传统定时任务。设置完成后需要提醒用户，是随机浮动定时任务还是固定定时任务。
   - 此处通过 `system-injection` 机制注入 `agent-base` 的提示词进行实现。
---

> **实现同步（AI 可维护）**

本节是「设计」编译成代码的结果。写本节前先读「设计」，只同步、不扩 scope。

文件结构和方法的详细逻辑（流程图）见 [`reference/html/agent-base-impl.html`](./reference/html/agent-base-impl.html)，细节以本文为准。

文件结构（相对插件根）：

- `src/agent-base/permission.ts`——权限钉扎
  - createPermissionPinner：工厂闭包内取 approval 服务引用与限频计时，重挂自动重置；返回 pinPermission
  - pinPermission：现读 volatile 配置期望值——approval 旋钮（服务缺失限频 warn 跳过 / setPolicy 写入 / 抛错记 error）、sandbox 旋钮（setSandboxMode 写入 / 抛错记 error），两旋钮互不阻断投递；调用时机在 subscription 的 end pipe 发送每个批次前（见 subscription-prime），创建时不钉、首条投递自然覆盖
- `src/agent-base/tools.ts`——已删除；`event_interact` / `event_subscribers` 两个 Agent 工具移除，能力调用待迁移到 touchpoint client
- `src/conf.ts`——companionBot.agent-base 段 schema：permission 为 volatile 嵌套节点（见配置节）
- `seed/companion-bot/system/agentbase.md`——随机浮动定时任务提示词种子，落点 `$datahome/companion-bot/system/agentbase.md`，经 system-injection 注册；无代码，续期链完全由 agent 按提示词执行，宿主 dsh-schedule 提供一次性任务服务

坑与约束：

- 权限插件宿主单例：dsh-sandbox-policy / dsh-user-approval 不挂进 preset plugins（重复注册令唤醒失败），宿主挂一次即可。
- cordis inject 显式声明 approval 服务，未声明的访问直接抛错；approval 工厂期结构类型直取（napcat 先例），宿主没挂 user-approval 时该行为 pending 挡下（官方 base 捆绑恒有）。
- @deepseek-ai/dsh-sandbox-policy 是硬依赖（收敛偏差②处置 A，用户拍板）：静态导入，宿主缺包加载期即失败，不做 optional peer 探测。
- 钉扎必须在批次进 Agent 之前完成（end pipe 发送前）。

---

> **依赖**

记三类，一条一行，标清被依赖方身份。只记直接机制依赖，不考虑间接依赖。

1. 插件与机制（核心依赖，重要性优先）：
   - @fateironist/dsh-base（同作者）：conf（permission 段 volatile 实时读）、log
   - @deepseek-ai/dsh-user-approval（官方）：setPolicy 审批写路径；显式 inject，不加包依赖
   - @deepseek-ai/dsh-sandbox-policy（官方）：setSandboxMode 沙箱写路径；硬依赖（静态导入，宿主缺包加载期失败）
   - @deepseek-ai/dsh-schedule（官方）：随机浮动定时任务的一次性任务链宿主服务（agent 经工具使用）
   - @fateironist/dsh-event-center（同作者）：wake / agent 投递事件通道；Agent 能力工具已删除
   - @deepseek-ai/cordis（官方）：ctx.effect
   - system-injection（本插件机制）：agentbase.md 提示词注入通道
2. 文件级依赖（实现内部，次要）：src/conf.ts 的 permission 段；seed 提示词经 system-injection 注册
3. 位置例外：无

---

> **配置**

本机制配置依赖 `@fateironist/dsh-base` 的 conf 机制：`<datahome>/conf/conf.yml` 为唯一配置来源；行尾注释两档——`# volatile：`（保存即热更，不重挂）、`# 挂载期：`（改动重挂所在行），volatile 判定唯一依据是 schema 的 `.volatile()` 标记。

机制占用的 conf.yml 字段以 yml 代码块全例呈现（只列本机制字段，不抄全局；全名 = 插件名.机制名.配置名树，深度不限）：

```yml
companionBot:
  agent-base:
    permission:
      approval: never                # volatile：越界后行为（ask 找人批 / never 直接拒）
      sandbox: danger-full-access    # volatile：会话边界（read-only / workspace-write / danger-full-access）
```

---

> **修订记录**

谁、何时、改了哪个部分、一句概括。设计部分的修改只有用户能记。

1. 2026-11-20 AI：companion bot 重构基座——空模板首版；旧设计（dsh-napcat `docs/design/sub/agent-base-prime.md` v0.4.4 设计节）以 HTML 注释写入设计节供参考。
2. 2026-11-20 AI：用户授权范围内修补设计节——拼写（succeeded/sessionId/payload/source）、标点空格统一、字面量加反引号（克制）；状态行同步为设计定稿。
3. 2026-11-20 AI：实现同步提案直写（文件结构 + 详细逻辑 + 坑与约束），依赖、配置三节补齐（配置节首行补 dsh-base conf 承载声明）；待拍板。
4. 2026-11-20 AI：拍板后编码完成（src/agent-base/permission.ts + seed/companion-bot/system/agentbase.md）；对账投影（旧实现的 sessionProjections 比对）未纳入——设计节无此机制，按 pre-delivery 现钉收敛；待收敛检查。
5. 2026-11-20 AI：上宿主实测——try/catch 探测 optional 服务与 cordis inject 语义不合（声明后访问不抛，未声明必抛），改 napcat 先例：approval 进 inject、工厂期直取；实测双旋钮钉扎全过。
6. 2026-11-20 AI：收敛检查处置——② sandbox-policy 定硬依赖（用户拍板 A：静态导入、加载期失败，依赖节与实现同步同步改写）；④ 种子 agentbase.md 第 3 条补「用户未给定基准/浮动参数时先问用户再建任务」（设计节「参数先问用户再建」原文落种子）。
7. 2026-11-20 AI：用户指令重构——配置项全名化：permission 归入 agent-base 段（companionBot.agent-base.permission.*），配置节改全例树；实现同步详细逻辑迁入 reference/html/agent-base-impl.html（Mermaid 流程图），本文只留文件结构 + 方法职责 + 坑与约束。
8. 2026-11-20 AI：用户指令同步改名——end filter → end pipe（委托落点文件 end.ts 迁至 src/subscription/pipes/）；实现同步与 reference/html/agent-base-impl.html 措辞同步，机制语义不变。
9. 2026-11-23 AI：用户授权格式润色设计节——subscription-prime.md/end.ts/system-injection 等字面量补反引号，内容主体未动。
10. 2026-11-24 AI（用户授权特例）：设计节审批/沙箱配置项首次出现处补「（volatile）」标注，内容主体未动。
11. 2026-11-26 AI：设计节新增「对 Agent 工具」两个通用事件工具后，实现 `src/agent-base/tools.ts`：event_interact（interact 阻塞、source 自动 agent 身份、结构化超时/错误）与 event_subscribers（subscribers 查询）；agent/created 注册，删除原 publish_event 工具；单测 34/34、typecheck 干净、已 build。
12. 2026-11-28 AI：修复 event_interact 在 agent context 下取不到 eventCenter——registerEventTools 改为由插件根 context 传入 eventCenter，不再用 agentCtx.eventCenter；单测 34/34、typecheck、build 通过。
13. 2026-11-28 AI：修复 event_interact 渲染只回事件名导致 Agent 看不到能力返回 payload（QQ 私聊因此拿不到 `type` 报错仍误判成功、无回复）——渲染追加回复 payload JSON（上限 4000 字符），失败带 `code/message`；新增渲染单测；单测 35/35、build 通过。
14. 2026-11-29 AI：按用户指令删除 `event_interact` / `event_subscribers` 两个 Agent 工具及其测试、注册、`dsh-tools` 依赖；能力调用待迁移到 touchpoint client。
