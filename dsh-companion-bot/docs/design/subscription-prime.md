# subscription-prime

状态：v0.5.0（2026-11-20）收敛检查完成·偏差已处置（事件订阅 + pipe-chain + 唤醒握手 + model 配置）。

---

> **设计（用户专属）**

> **红线规则**：本节仅且只能由用户维护，AI 不得做任何修改——包括改错别字、补条目、调措辞。AI 发现本节有误或需变更，只能向用户报告、由用户亲手修改。违反此规则，本文档失效。

这部分的理念是，将自然语言作为高级编程语言，由 AI 将自然语言编译成各色编程语言，此时黑盒就能极大削弱。
因此这里会有详细的架构设计、机制设计、运行逻辑，并随着深入不断细化。
AI 必须完全收敛到该设计，对任何一个句子都必须遵守，哪怕它是错的也必须先向用户汇报，让用户修改该部分，然后才继续收敛。

1. 
2. 架构
   - 当前设计 companion-bot Agent 严格保持单例。
3. 模型与机制
   - 唤醒：
     - 订阅唤醒事件：`companion-bot.act.wake`，收到以后若当前未唤醒则进入以下流程；若已经唤醒则直接返回 `companion-bot.result.act.wake` 结果为唤醒成功。
     - session复用：当接受到唤醒事件后，检查 wake 事件参数 `sessionId` （必填）对应会话是否存在，若不存在则新建。新建时读取 wake 事件的 model 参数，若不存在（参数无效或者未填）则使用配置项的 model 配置（volatile），若对应 model 配置项未填或无效则使用默认。
     - 独占订阅：当预设 Agent 唤醒后独占订阅 name：`companion-bot.agent.<sessionId>`，独占抢占失败则回滚 Agent 创建；成功后将收到的 event 发送至 pipe-chain，pipe-chain 处理完后将 event 完整 json 直接传给 Agent。
   - pipe-chain：
     - 多个 pipe 组成一个 chain 对 event 进行处理，pipe 可配置优先级，数字越小优先级越大，默认为 100，同优先级按照注册顺序排序，然后这里 pipe 接收 event，发出 event。
     - pipe-chain 默认提供以下 pipe
        - `end`，优先级为 `MAX`，作为 pipe-chain 的最后一个节点，负责将消息 json 发给 Agent。
        - `buffer-queue`，优先级为 `MAX - 1`，负责缓存 event，避免 Agent 频繁激发。
     - `buffer-queue`，提供配置项（volatile）队列大小和超时时间。只有达到队列大小或超时后才会将所有 event 原样包装成一个特殊 event，该 event name 为 `companion-bot.agent`，source 为 `buffer-queue-pipe`，payload 为原样的 event 数组 json，然后将该 event 发给下游 pipe，此处为 `end`。细节是队列从空 → 非空时才会触发超时计时，队列 flush 后会关闭超时计时。
4. 对外服务
   - 无
   - 外部通过调用 event-center 的事件交互方法，发送 `companion-bot.act.wake` 事件，阻塞等待唤醒结果。

---

> **实现同步（AI 可维护）**

本节是「设计」编译成代码的结果。写本节前先读「设计」，只同步、不扩 scope。

文件结构和方法的详细逻辑（流程图）见 [`reference/html/subscription-impl.html`](./reference/html/subscription-impl.html)，细节以本文为准。

文件结构（相对插件根）：

- `src/subscription/index.ts`——装配：非独占订阅 companion-bot.act.wake、agent/created 里建链 + 按 session 独占订阅
  - applySubscription：wake 订阅回调把原 event 传给 wakeUp，wakeUp 成功后用 event-center.reply 回复；agent/created 里建 pipe-chain、独占订阅 `companion-bot.agent.<sessionId>`；旧口径 session 额外订阅全局 `companion-bot.agent`，触点迁移完成后删除；`touchpoint_call` 工具已移交独立 dsh-touchpoint 插件，本插件不再注册
- `src/subscription/wake.ts`——唤醒链：session 解析 + agent 创建/恢复 + 对外导出 wake（§3）
  - wake（对外导出，@fateironist/dsh-companion-bot/wake 子路径）：`wake(ctx, { sessionId?, model? })`；`interact('companion-bot.act.wake', payload, …)`，按 1/2/4/8/16s 退避最多 5 次，超出记 error 并 reject（fail-loud）
  - wakeUp：带 `sessionId` → 按 id 查活 Agent/持久化会话，已活短路、存在则 resume、不存在用该 id 新建；不带 `sessionId` → 旧口径（配置 / 最新 session / 新建随机 id），仅供触点迁移前调用方
  - 并发：同一 session 的唤醒按 sessionId 串行，不同 session 并行；旧口径按 preset 串行
  - resolveWakeModel：wake `model` 参数 → 配置项 model → 宿主默认；每级用 `ctx.llm.listModels` 探测，无效/缺失记 warn 后降级，均无则不带模型创建
  - listSessions：session 列表读取，失败按空列表兜底（不阻断唤醒）
- `src/subscription/pipe-chain.ts`——pipe-chain 注册与执行（对外服务落点，CompanionBotPipes 服务类）
  - register：登记 pipe（priority 默认 100，同名重复注册抛错）
  - build：priority 升序、同优先级按注册顺序，从尾到头串链
  - deliver：链头入口，event 按序下传
- `src/subscription/pipes/buffer-queue.ts`——攒批缓冲 pipe
  - process：event 入队，队列空→非空才走表，满 size 或超时到点 flush；配置现读现钳位（size<1→1、timeoutMs<0→0，一次性 warn）
  - flush：关超时表，队列包成特殊 event（name companion-bot.agent、source buffer-queue-pipe、payload 原 event 数组 json）发下游
  - dispose：停表、丢弃剩余
- `src/subscription/pipes/end.ts`——链尾投递 pipe
  - process：现读 volatile 权限配置调 pinPermission，然后把 event 完整 json 发 Agent，一批一次 followup
- `src/conf.ts`——companionBot 行 schema：全名 = 插件名.机制名.配置名树（见配置节）；subscription 段内 preset/sessionId 挂载期、buffer/model volatile

坑与约束：

- agent scope 必须经 setup 绑进本预设 generation（agentPresets.mount）——cordis 事件沿 scope 链向上流、永不下流，缺这步 preset 作用域监听器收不到 agent/created，三机制静默全灭（napcat wake 先例；preset 绑定不经 meta.agentPreset 自动发生）。
- preset 内服务必须声明 isolate realm（companion-bot 行 `isolate: { companionBotPipes: true }`，compaction 组同款）——否则 mountPreset 审计拒收整树：`Preset services require isolate realms: companionBotPipes`，三机制静默全灭。
- 多 session：每个 Agent 独占订阅 `companion-bot.agent.<sessionId>`；同一 session 的唤醒串行、不同 session 并行；不再有全局单例独占锁。
- 旧口径过渡：无 `sessionId` 的 wake 仍按配置 / 最新 session 解析，这类 session 额外订阅全局 `companion-bot.agent`；触点接入新框架后删除该兼容。
- 设计节当前仍写「严格单例」与旧 session 复用句，新口径以用户 2026-12-04 口述为准；AI 不修改设计节，待用户改写。
- 发送方契约：发送方不直接碰事件——await 导出函数 wake(ctx, options)，订阅先行/退避重发/超时兜底全在函数内部；5 次重发无通知则 reject（bot 重启时通知永不到达，由函数 fail-loud 记 error）。
- 唤醒失败（session 解析/创建抛错，含 preset 不存在）：记 error，不发 companion-bot.result.act.wake——fail-loud，不静默降级。
- 对外 wake 是导出函数而非 service（用户拍板 D 方案）：preset 子树服务的 isolate realm 对宿主根不可见（cordis scope 链向上解析），agentPresets.serviceFor 又要求活 agent（wake 主场景恰恰是死 agent，死锁）——service 形态拿不到，函数走 eventCenter（root 层服务）无 realm 阻碍；包子路径 @fateironist/dsh-companion-bot/wake 导出（qq-napcat/agent 双形态先例）。
- preset 配错等挂载期配置错误在唤醒时硬失败属设计口径；sessionId 配错则降级回退（取本预设最新 session）。

---

> **依赖**

记三类，一条一行，标清被依赖方身份。只记直接机制依赖，不考虑间接依赖。

1. 插件与机制（核心依赖，重要性优先）：
   - @fateironist/dsh-event-center（同作者）：subscribe（act.wake 非独占 / `companion-bot.agent.<sessionId>` 独占）+ reply（唤醒结果）
   - @fateironist/dsh-base（同作者）：conf（sessionId 挂载期 / buffer volatile）、log
   - @deepseek-ai/dsh-agent（官方）：agents 服务（create / resume / list）、agent/created 事件
   - @deepseek-ai/dsh-agent-preset-registry（官方）：agentPresets.mount——唤醒时把 agent scope 绑进本预设 generation（inject 声明）
   - @deepseek-ai/dsh-agent-default-model（官方）：agentDefaultModel.currentSelection——model 配置双空时回退宿主默认模型
   - @deepseek-ai/dsh-llm（官方，可选）：`ctx.get('llm').listModels(provider)`——校验 wake/配置里的模型是否存在；服务缺失时跳过校验
   - @deepseek-ai/cordis（官方）：ctx.effect、事件监听
   - agent-base（本插件机制）：pinPermission——投递前钉权限
2. 文件级依赖（实现内部，次要）：src/conf.ts 的 subscription 段；pipe-chain 对外注册服务供外部插件插 pipe；wake 导出函数（./wake 子路径）供宿主 root 插件 await 唤醒（当前消费方 qq-napcat ws-engine）
3. 位置例外：无

---

> **配置**

本机制配置依赖 `@fateironist/dsh-base` 的 conf 机制：`<datahome>/conf/conf.yml` 为唯一配置来源；行尾注释两档——`# volatile：`（保存即热更，不重挂）、`# 挂载期：`（改动重挂所在行），volatile 判定唯一依据是 schema 的 `.volatile()` 标记。

机制占用的 conf.yml 字段以 yml 代码块全例呈现（只列本机制字段，不抄全局；全名 = 插件名.机制名.配置名树，深度不限）：

```yml
companionBot:
  subscription:
    preset: companion-bot            # 挂载期：本行所属 preset id（session 按 header.agentPreset 归组）
    sessionId: ''                    # 挂载期：旧口径唤醒优先复用的 session id；空 = 取本预设最新 session；新 wake 显式 sessionId 时不使用
    buffer:
      size: 10                       # volatile：缓冲条数上限，满即 flush
      timeoutMs: 5000                # volatile：节拍超时——队列空->非空才走表，到点必 flush
    model:
      provider: ''                   # volatile：新建 agent 的模型提供方；双空 = 跟随宿主默认模型
      model: ''                      # volatile：新建 agent 的模型名；存在性不在此处校验，配错由 agent loop 报错
```

> buffer/model 内嵌 subscription 段：dsh-base volatile 支持任意深度嵌套节点，粒度以 .volatile() 标记为准，不再受顶层段限制（旧版按顶层段分列的约束随 base 升级解除）。

> 上述字段由本包 `seed/conf/conf.yml` 贡献；启动时各插件 seed/conf 先合并，再整份覆盖 conf.yml；`cordis.patch.yml` 只保留装配行。

---

> **修订记录**

谁、何时、改了哪个部分、一句概括。设计部分的修改只有用户能记。

1. 2026-11-20 AI：companion bot 重构基座——空模板首版；旧设计（dsh-napcat `docs/design/sub/subscription-prime.md` v0.5.4 设计节）以 HTML 注释写入设计节供参考。
2. 2026-11-20 AI：用户授权范围内修补设计节——拼写（succeeded/sessionId/payload/source）、标点空格统一、字面量加反引号（克制）；状态行同步为设计定稿。
3. 2026-11-20 AI：实现同步提案直写（文件结构 + 各文件详细逻辑 + 坑与约束），依赖、配置三节补齐；待拍板。
4. 2026-11-20 AI：拍板后编码完成（src/subscription/* + src/conf.ts + cordis.patch.yml preset 声明）；配置节 buffer 因 dsh-base volatile 顶层段粒度独立成段，附修正说明；待收敛检查。
5. 2026-11-20 AI：上宿主实测——preset 挂载被审计拒收（服务泄漏宿主根），cordis.patch.yml companion-bot 行补 isolate realm 声明；坑与约束同步。
6. 2026-11-20 AI：上宿主实测——agent 创建缺 setup 绑定，agent/created 事件过滤挡掉 preset 作用域监听器（创建流程 silent 全灭）；wake.ts 补 setup（agentPresets.mount），依赖节补 registry，实测唤醒→独占订阅→succeeded→投递全链路通。
7. 2026-11-20 AI：收敛检查处置——① wake 订阅 dispose 转挂本插件 ctx.effect（event-center 锚宿主根，不转挂重挂后残留双回调）；② 设计节补 model 配置，实现同步 wake.ts resolveModel 条（配置双空回退宿主默认模型）+ 三条防御兜底（sessionId 查无/resume 失败/list 失败）；buffer 配置运行期钳位（size<1→1、timeoutMs<0→0，一次性 warn）；配置节补 model 段，依赖节补 agent-default-model。
8. 2026-11-20 AI：用户指令全量改名——filter-chain → pipe-chain、filter → pipe（pipe 可承载缓存队列这类偏阻塞语义，filter 不能）；设计节措辞由用户本人修订（红线），AI 同步实现同步/坑与约束/依赖三节、源码（pipe-chain.ts、pipes/、CompanionBotPipes 服务、AgentPipe 类型）、测试、cordis.patch.yml isolate realm（companionBotPipes）、reference/html 两文件与 test driver；flush 包装 event 的 source 字面量由 buffer-queue-filter 改为 buffer-queue-pipe（随设计节措辞）；e2e 历史结果文档留原样不改。
9. 2026-11-21 AI：e2e 阶段①抓 D1——session 已活时 wakeUp 提前返回不发 wake.succeeded，qq-napcat deliverer 每条消息都等确认，第二条起重试 5 次全丢弃；用户拍板方案 A，已活短路分支补发 wake.succeeded（source=companion-bot-agent:<sessionId>）；实现同步 wakeUp 条同步；单测 25/25、typecheck 干净、已 build。
10. 2026-11-21 AI：D1 补发引入 D4 事件风暴回环（event-center 点号前缀匹配令 wake.succeeded 命中 wake 订阅，publish→onWake→wakeUp→补发 无限循环，单轮 10.7 万条事件）；wake 订阅回调加本名过滤（event.name !== 'companion-bot.wake' 即return），对齐设计「订阅 name：companion-bot.wake」精确语义；单测 25/25、typecheck 干净、已 build。
11. 2026-11-21 AI：用户拍板事件改名（两设计节用户已亲手修订）——companion-bot.wake / companion-bot.wake.succeeded → companion-bot.act.wake / companion-bot.act.wake-succeeded；连字符-点号边界令前缀匹配不再越界，entry 10 的本名过滤随之撤除（命名层面根除回环）；实现同步/坑与约束/依赖三节同步，源码（index.ts/wake.ts）、单测、e2e 脚本同改；单测 25/25、typecheck 干净、已 build。
12. 2026-11-23 AI：用户授权格式润色设计节——`空 -> 非空` 箭头统一为 `空 → 非空`，内容主体未动。
13. 2026-11-23 AI：用户拍板 D 方案——§3 对外 wake 从 service 形态改为导出函数（preset 子树 isolate realm 对宿主根不可见，serviceFor 要求活 agent 与 wake 主场景死锁）；实现同步 wake.ts 补 wake 条 + tool.ts 条目 + index.ts applySubscription 条、坑与约束补函数非 service 一条、发送方契约改写、依赖节补 dsh-tools 与 ./wake 子路径；源码（service.ts 删除、wake.ts 并入 wake 函数、index.ts 去服务注册、package.json ./wake 子路径导出、tsdown 双入口、cordis.patch.yml 撤 companionBot realm）、测试（wake-service.test.ts → wake-export.test.ts）；单测 34/34、typecheck 干净、已 build。
14. 2026-11-23 AI：event-center group 机制落地（用户拍板：独占锁 name+group、group 非空校验、publish 第二参数 Option）——publish_event 工具加可选 group 参数（agent 侧唯一设置渠道，execute 透传 publish 第二参数）；实现同步 tool.ts 条同步；单测 +1（group 落 meta/缺省 */空串抛错，35/35）；存量订阅/发布零改动（默认全兼容）。
15. 2026-11-23 AI：event-center responseName 落地（用户拍板迁移）——act.wake 发布补 responseName: companion-bot.result.act.wake（空 = 不回复语义下请求-回执事件必须声明，否则等待方语义被「不回复」吞掉）；publish_event 工具加可选 response_name 参数（agent 侧唯一设置渠道，非空进信封顶层，'*' 与非法 name 抛错）；实现同步 wake.ts / tool.ts 条同步；单测 +2（act.wake 携 responseName、response_name 落信封/缺省无字段/非法抛错，37/37）、typecheck 干净、已 build。
16. 2026-11-23 AI：用户拍板 responseName 全量重命名为 resname——act.wake 发布字段、publish_event 工具参数 response_name → res_name、断言与文档同步；单测 37/37、typecheck 干净、已 build。
17. 2026-11-24 AI（用户授权特例）：设计节事件名首次出现处补「（group：*）」、`sessionId` 标注统一为「（非 volatile）」、model 配置补「（volatile）」、buffer-queue 配置项补「（volatile）」，内容主体未动。
18. 2026-11-26 AI：event-center 推倒重建后适配 companion-bot 本体——`subscribe(name, boolean, handler)`、`publish(name, payload, { source })`、EventMeta 改用 `source/interactionId`；移除 group/res_name（新 event-center 不再提供），publish_event 工具参数收敛为 name/payload；buffer-queue 合成事件 meta 补 source/interactionId。
19. 2026-11-26 AI：按触点设计把 wake 切到 `interact`——5 次 1/2/4/8/16s 退避，发送侧去掉存活短路；wakeUp 在已活/resume/create 成功路径统一 `eventCenter.reply(event, {})`，复用 interactionId；agent/created 不再直接发结果。单测 33/33、typecheck 干净、已 build。
20. 2026-11-26 AI：按 agent-base 设计删除 publish_event 工具（`src/subscription/tool.ts` 与测试移除），agent/created 改注册 agent-base 的两个通用工具 `event_interact` / `event_subscribers`；subscription 实现同步、依赖节同步。单测 34/34、typecheck 干净、已 build。
21. 2026-11-26 AI：用户指令把插件配置迁入 `seed/conf/conf.yml`：`companionBot.subscription.*` 全量默认值写入本包 seed/conf；`cordis.patch.yml` 只留装配行。
22. 2026-11-28 AI：wakeUp 增加模块级串行队列——多 touchpoint 同时上线时避免并发 resolve 不到 agent 而创建多个 session、第二个在独占订阅处冲突；单测 34/34、typecheck、build 通过。
23. 2026-11-29 AI：按用户指令删除 `event_interact` / `event_subscribers` 及 agent/created 注册；能力调用待迁移到 touchpoint client。
24. 2026-11-29 AI：agent/created 注册 `touchpoint_call`；client 实例由 root ctx 传入，工具返回 `{source,payload}`。
25. 2026-12-04 AI：按用户口述改造多 session——wake 支持 `sessionId`/`model`；指定 id 时复用/恢复/新建，同 session 串行、不同 session 并行；agent 独占订阅 `companion-bot.agent.<sessionId>`；模型按 wake 参数→配置→默认选择，`ctx.llm.listModels` 校验，无效 warn 后降级；无 sessionId 保留旧口径并额外订阅全局 `companion-bot.agent` 过渡；单测 47/47、typecheck 通过。设计节仍为旧单例文本，待用户改写。
