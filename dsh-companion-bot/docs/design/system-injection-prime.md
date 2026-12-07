# system-injection-prime

状态：v0.4.1（2026-11-20）收敛检查完成·偏差已处置（system-prompt 段注入）。

---

> **设计（用户专属）**

> **红线规则**：本节仅且只能由用户维护，AI 不得做任何修改——包括改错别字、补条目、调措辞。AI 发现本节有误或需变更，只能向用户报告、由用户亲手修改。违反此规则，本文档失效。

这部分的理念是，将自然语言作为高级编程语言，由 AI 将自然语言编译成各色编程语言，此时黑盒就能极大削弱。
因此这里会有详细的架构设计、机制设计、运行逻辑，并随着深入不断细化。
AI 必须完全收敛到该设计，对任何一个句子都必须遵守，哪怕它是错的也必须先向用户汇报，让用户修改该部分，然后才继续收敛。

1. 定位
   - 往 agent 系统提示词里注入固定段：用 DSH 官方 `dsh-system-prompt` 的 `ctx.systemPrompt` 注册表，加上 cordis 作用域层——注册在 preset 作用域就只影响本插件的 agent，不污染其他 agent。
2. 模型与机制
   - 提供配置项数组 name、order、file, 数组为 volatile，数组增删、name、order的修改只能重新挂载（和官方注册机制相关），但是数组已有成员修改 file 和 file 内的文本是实时的。
     - `name` 命名：官方人格位直接遮蔽全局同名段；其余用 `companion-bot:<机制名>`。同一作用域内重复注册同名段抛错。
       - 其中机制名是自定义字段，可以有多段，段之间用 "." 隔离，比如 touchpoint.qq-bot、agentbase、character
     - `order` 升序排列，同 `order` 按名称排。
     - `file` 为 md 文档来源路径，`$datahome` 下的相对路径，实时读取。读取到对应文档内容后，用 `<name>` 包裹该文档的 `text`，再拼接入系统提示词。
   - `ctx.systemPrompt.section({ name, order, file })`，经 `ctx.effect` 包装：重挂先拆旧再注册。
   - 提示词约定目录为 `$datahome/companion-bot/system` 下，`file` 配置示例 `/companion-bot/system/Character.md`。其余插件若要注册，则同样放在 seed/companion-bot/system 下，同时补充配置文件中的配置。

---

> **实现同步（AI 可维护）**

本节是「设计」编译成代码的结果。写本节前先读「设计」，只同步、不扩 scope。

文件结构和方法的详细逻辑（流程图）见 [`reference/html/system-injection-impl.html`](./reference/html/system-injection-impl.html)，细节以本文为准。

文件结构（相对插件根）：

- `src/system-injection/index.ts`——段注册
  - applySystemInjection：挂载期读 `readLive(system)` 快照，逐项注册 ctx.systemPrompt.section 并经 ctx.effect 包装——重挂先拆旧再注册；name 为空的项 warn 跳过
  - segment provider：每次组装提示词时按挂载时的 name 在 live 数组里找当前成员，取当前 file；找不到（增删/改名）返回空串
  - renderSection：解析 file 为 $datahome 内绝对路径（路径逃逸拒收），实时读 md 正文，`<name>…</name>` 包裹返回；读失败记 error、返回空串——段缺省不阻塞组装
- `src/conf.ts`——companionBot.system-injection 段 schema：system 数组为 volatile（见配置节）
- `seed/companion-bot/system/*.md`——提示词正文种子，datahome.register 播种到 `$datahome/companion-bot/system/`。默认清单五项（conf.ts systemSchema 默认值，2026-11-21 起）：character(0) / conf(404) / agentbase(408) / message-format(412) / self-map(420)；`seed-updates(430)` 由本包 seed/conf 贡献，负责 pending seed 合并；media-analyze(415)、touchpoint.qq-bot/qq-napcat/folotoy-passport(300) 由各自插件 seed/conf 贡献

坑与约束：

- file 锚定 $datahome 根的相对路径（`/` 与 `$datahome/` 前缀等价）；`companion-bot/system/` 种子由 base 配置为 `replace-with-backup`：更新时旧文进 `$datahome/backup/pending/`，由 seed-updates 段提醒 Agent 合并并删除 pending。
- 数组整体 volatile：已有成员的 file 路径与正文即时生效（provider 按 name 现读 live 数组）；name/order 与增删条目属结构变更，重挂生效。
- 清单内 name 写重会在挂载期抛错——同作用域同名段冲突尽早暴露。
- 路径逃逸防护：解析后的绝对路径必须落在 $datahome 之内，否则记 error、段缺省。
- order 取值出处：官方 SECTION_ORDERS 刻度（system-prompt 包）全表 -1000～10200，
  人格局为 DEPLOYMENT_PERSONA_PREFIX(0) ~ PLAN_POLICY(500)；清单默认 agent-base 段
  取 408——人格局内、避开整百官方位，保证钉在 persona 之后、plan policy 之前；
  同 order 按名称排。

---

> **依赖**

记三类，一条一行，标清被依赖方身份。只记直接机制依赖，不考虑间接依赖。

1. 插件与机制（核心依赖，重要性优先）：
   - @deepseek-ai/dsh-system-prompt（官方）：ctx.systemPrompt.section 注册表
   - @fateironist/dsh-base（同作者）：conf（system 段）、log、datahome（正文目录锚点 + 种子播种）
   - @deepseek-ai/cordis（官方）：作用域层——preset 作用域注册只影响本插件 agent、ctx.effect
2. 文件级依赖（实现内部，次要）：src/conf.ts 的 system 段；seed 目录提示词正文
3. 位置例外：`$datahome/companion-bot/system/`——提示词正文读取来源

---

> **配置**

本机制配置依赖 `@fateironist/dsh-base` 的 conf 机制：`<datahome>/conf/conf.yml` 为唯一配置来源；行尾注释两档——`# volatile：`（保存即热更，不重挂）、`# 挂载期：`（改动重挂所在行），volatile 判定唯一依据是 schema 的 `.volatile()` 标记。

机制占用的 conf.yml 字段以 yml 代码块全例呈现（只列本机制字段，不抄全局；全名 = 插件名.机制名.配置名树，深度不限）：

```yml
companionBot:
  system-injection:                # 挂载期：清单结构改动重挂 agent 行；md 正文随时改、免重挂
    system:
      - name: ''                   # 挂载期：段名（官方人格位遮蔽全局同名段；其余 companion-bot:<机制名>）
        order: 0                   # 挂载期：数值位置，升序；同 order 按名称排
        file: ''                   # 挂载期：md 正文路径，锚 $datahome 根的相对路径
```

> 默认清单（character / conf / agent-base / message-format / self-map）由本包 `seed/conf/conf.yml` 贡献；其他插件的 touchpoint 条目也写进各自 `seed/conf/conf.yml`，启动时按 `name` 合并后整份覆盖 conf.yml；`cordis.patch.yml` 只保留装配行。

---

> **修订记录**

谁、何时、改了哪个部分、一句概括。设计部分的修改只有用户能记。

1. 2026-11-20 AI：companion bot 重构基座——空模板首版；旧设计（dsh-napcat `docs/design/sub/system-injection-prime.md` v0.3.3 设计节）以 HTML 注释写入设计节供参考。
2. 2026-11-20 AI：用户授权范围内修补设计节——拼写（succeeded/sessionId/payload/source）、标点空格统一、字面量加反引号（克制）；状态行同步为设计定稿。
3. 2026-11-20 AI：实现同步提案直写（文件结构 + 详细逻辑 + 坑与约束），依赖、配置三节补齐；待拍板。
4. 2026-11-20 AI：拍板后编码完成（src/system-injection/index.ts + seed 树登记）；file 兼容 `$datahome/` 前缀写法，补路径逃逸防护；待收敛检查。
5. 2026-11-20 AI：收敛检查处置——order 408 出处补注（官方 SECTION_ORDERS 人格局 0～500 内、避开整百官方位）；状态行同步。
6. 2026-11-20 AI：用户指令重构——配置项全名化：system 清单归入 system-injection 段（companionBot.system-injection.system[]），配置节改全例树；实现同步详细逻辑迁入 reference/html/system-injection-impl.html（Mermaid 流程图），本文只留文件结构 + 方法职责 + 坑与约束。
7. 2026-11-21 AI：提示词种子补齐（用户拍板 v4 计划）：默认清单 1 项 → 5 项（character 0 / conf 404 / agent-base 408 / message-format 412 / self-map 420，conf.ts systemSchema 默认值同步）；新增 seed 正文——character.md（旧 identity 人格半，原样迁移）、message-format.md（event 信封层，通用）、self-map.md、conf.md（均重写精简）、agentbase.md（重写：身份与回复 + 不阻塞主会话 + 通用化随机浮动定时任务，试验内容删除）；persona 参考稿迁 seed/companion-bot/system/reference/ 存档；单测 25/25、已 build
8. 2026-11-23 AI：用户授权格式润色设计节——dsh-system-prompt/ctx.systemPrompt/ctx.effect/name/order/provider/text 等字面量补反引号，内容主体未动。
9. 2026-11-26 AI：用户把 system 清单改为整体 volatile（元素 field 不再各自 volatile）后，同步实现——schema 的 system 数组 `.volatile()`；applySystemInjection 挂载期按快照注册，provider 每次按挂载 name 在 live 数组找当前 file；已有成员路径/正文实时，name/order/增删重挂。单测 33/33、typecheck 干净、已 build。
10. 2026-11-26 AI：用户指令把插件配置迁入 `seed/conf/conf.yml`：默认 5 条 system 清单写入本包 seed/conf，其他插件 touchpoint 条目也在各自 seed/conf 贡献，启动时按 name 合并后整份覆盖 conf.yml；`cordis.patch.yml` 只留装配行。
11. 2026-11-27 AI：新增 `seed/companion-bot/system/seed-updates.md`（order 430）与 seed/conf 条目：提醒 Agent 检查 `$datahome/backup/pending/`、合并旧备份与新 seed、需要用户决定时经 touchpoint 询问、完成后删除 pending。
12. 2026-11-27 AI：用户指令精简提示词——`conf.md` / `self-map.md` / `message-format.md` 移出 seed（存 `docs/reference/prompts-archive/`），关键速查并入 `agentbase.md`；seed/conf 与 `conf.ts` 默认清单同步为 character / agent-base / seed-updates；各触点与 media 提示词改为简写 + prime 文档引用；单测 34/34、typecheck 干净、已 build。
