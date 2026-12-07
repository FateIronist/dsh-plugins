# event-center-prime

状态：v0.3（2026-11-20）新增 name 格式校验 · 全链路已收口。

---

> **设计（用户专属）**

> **红线规则**：本节仅且只能由用户维护，AI 不得做任何修改——包括改错别字、补条目、调措辞。AI 发现本节有误或需变更，只能向用户报告、由用户亲手修改。违反此规则，本文档失效。

这部分的理念是，将自然语言作为高级编程语言，由 AI 将自然语言编译成各色编程语言，此时黑盒就能极大削弱。
因此这里会有详细的架构设计、机制设计、运行逻辑，并随着深入不断细化。
AI 必须完全收敛到该设计，对任何一个句子都必须遵守，哪怕它是错的也必须先向用户汇报，让用户修改该部分，然后才继续收敛。

0. 顶层抽象
   - event-center 承载所有信息。
   - 每个插件订阅自己同名前缀主题，意为我消费我名下的事件。而插件名.result.xxx 则是他人订阅用来接受结果。因此要么插件订阅 插件名.xxx 事件与 插件名.result 隔离，要么可以订阅 插件名 但是屏蔽 插件名.result，此处建议前者。
   - 通过 name 导向不同"插件"，通过 interactionId 导向一次"请求-响应"。
1. 背景
   - 这里需要构建一个通用的消息中心，需要兼容 qq napcat、一些别的硬件等等。
2. 模型与机制
   - Event 模型：
     - id：uuid，自动生成，每个事件不一样
     - name：事件名称比如 `插件名.chat.private`，可以根据 "." 隔离，"*" 接受全部
     - payload：json，承载数据
     - meta
       - timestamp：时间戳，事件生成时自动生成
       - interactionId：uuid，发布事件方自动生成，也允许设置，用于一次的请求事件、回复事件的共用标识
       - source：来源，格式同事件名称，一般为插件名，发送方自动生成
   - 事件投递中心模型：
     - 订阅树
       - 根据事件前缀将其组织为树，每个被 "." 隔离的单词就是一个节点，根节点为空节点。该树是动态的，可实时修改。
       - 节点：每个节点维护回调函数变长数组、节点锁、是否独占、独占锁。外部可根据数组的长度判断订阅者数量。
       - 独占功能：父节点独占则同时独占所有子节点，但仅对父节点加锁。子节点独占后父节点无法被独占。即独占时检查根到本节点路径上的节点是否被独占。
       - 订阅：沿着 name 前缀构建一个从根到本节点的所有子节点，并在本节点设置详细状态：注册回调、是否独占、独占锁等等。
       - 取消订阅：加锁然后删除该回调，若当前节点的回调函数数目为 0 且没有子节点，则加节点锁删除该节点，然后释放锁，接着向上重复这一过程，直到遇到回调不为空的节点结束。
       - 投递：发布事件后根据 name 沿着根节点向下找到对应节点，对本节点加锁，发送该事件即调用本节点的所有回调函数传递事件。然后从本节点向上回到父节点，重复这一过程，直到处理完根节点为止。
   - 事件发布方法：参数 name、payload、meta。若 meta 设置了 interactionId 则不自动生成。
   - 常驻订阅方法：参数 name、是否独占、回调函数（参数为 event），返回订阅句柄。
   - 事件回复方法：参数 event（要回复的 event）、payload。其中在内部提取原 event 的 interactionId 以及 name，然后调用事件发布方法复用 interactionId 发送 `原 name 的插件前缀.result.去除插件名前缀剩余部分` 事件。
   - 事件交互方法：参数 name、payload、meta、超时时间、回调函数（参数为 event）。方法内部先生成 event 和 promise1（event 结果 promise），随后对回调函数进行包装：仅接受 interactionId 与当前相同的事件，然后调用原回调，接着将事件写入 promise1。接着将这个包装函数注册常驻订阅（订阅 <插件名前缀>.result.<原事件名去掉插件前缀>），不独占，然后发布事件，然后立刻设置一个超时 promise2 ，超时时返回超时错误。最终返回 promise1 和 promise2 的赛跑结果，事件返回或者超时后清理句柄、定时器等资源。
   - 订阅查询方法：参数 name ，检查该 name 前缀下有哪些订阅者，返回列表 name、是否独占、数量。
3. 对外提供服务
   - 事件发布方法
   - 常驻订阅方法
   - 事件回复方法
   - 事件交互方法
   - 订阅查询方法


> **实现同步（AI 可维护）**

本节是「设计」编译成代码的结果。写本节前先读「设计」，只同步、不扩 scope。

> 详细实现同步（文件结构、方法流程图）见 [`reference/html/event-center-impl.html`](./reference/html/event-center-impl.html)。

依据 2026-11-25 设计节（推倒重建），实现提案如下（尚未编码，拍板后开工）：

1. 文件结构
   - `src/index.ts`：插件入口，实例化 EventCenter，随插件生命周期挂载为 `ctx.eventCenter`；导出 `EventCenter` / `resultNameOf` / `InteractionTimeoutError` 与类型。
   - `src/event.ts`：`EventEnvelope` / `EventMeta` 类型、`createEvent`（内部）、name / source 校验。
   - `src/event-center.ts`：EventCenter service：订阅树、`publish` / `subscribe` / `subscribers` / `interact` / `dispatch`；日志经 base `moduleLog` 打出。
2. Event 模型（按设计第 2 节重建）
   - 信封：`{ id, name, payload, meta }`；`meta` 含 `timestamp` / `interactionId` / `source`，顶层不再有 `source` / `resname`，group 已按用户拍板删除。
   - `createEvent`：`id` / `timestamp` / `interactionId` 自动生成，显式 `timestamp` / `interactionId` 原样保留（回复透传）；`source` 取 `meta.source`，缺失抛错。
   - 校验：name 非空、按 `.` 分段每段非空；`*` 只允许作为完整 name（接受全部），段内出现 `*` 非法；source 同 name 规则。
3. 订阅树（按设计第 2 节）
   - 根节点空名；每个 `.` 段一个节点；节点持有 callbacks、节点锁 `locked`、独占标志 `exclusive`、独占锁 `exclusiveOwner`。
   - `*` 订阅：根节点单独维护通配回调表，投递时全收；`*` 独占等价于锁整个 name 空间。
   - 订阅：沿 name 建路径，末端登记回调；`*` 走根通配表。
   - 独占只看 name 路径：祖先独占 → 拒绝；本节点子树已有回调或独占 → 拒绝；独占建立后其子树任何新订阅拒绝；非独占订阅只被祖先独占拦截。
   - 取消订阅：删除回调；节点及子树回调数为 0 时从父节点剪枝，向上重复；通配订阅从通配表删除。
4. 投递与节点锁
   - 先投根通配回调；再沿事件 name 从根逐段走到最深已存在节点，每个节点加锁并调用其回调（祖先订阅因此收到后代事件）；路径中断即停止，不向未命中的后代节点投递（订阅更长 name 不收父事件）。
   - 每节点投递时回调用快照；节点锁用于投递期间的退订：已锁定节点上的 `unsubscribe` 入 pending，解锁后执行。
   - 本轮投递（含其嵌套派发）中新建的订阅不接收本次事件，下一次投递开始接收。
   - 回调同步抛错 catch 记日志；返回 Promise 的挂 catch 不等待；单个失败不影响其他订阅者。
   - 投递顺序：根通配回调按注册序 → 命中节点到根路径按叶→根、节点内回调按注册序。
5. 对外方法
   - `publish(name, payload, meta): EventEnvelope`：`meta.source` 必填；`createEvent` + `dispatch`，返回完整信封。
   - `reply(event, payload): EventEnvelope`：结果名按约定 4 从 `event.name` 推导；复用 `event.meta.interactionId`；`source` 取原 name 首段；`publish` + `dispatch`。
   - `subscribe(name, exclusive, handler): SubscriptionHandle`：参数顺序按设计（name、是否独占、回调）；返回幂等 dispose；内部挂 `ctx.effect`，dispose 同时回收该 effect，避免长期累积。
   - `subscribers(name = '*'): { subscriptions: { name, exclusive }[], count }`：name 为前缀（含本节点及后代，`*` 查全部，根通配订阅计入）；根通配在前，其后为前缀节点及后代按深度优先（子节点注册序），重复 name 逐条出现，`count = subscriptions.length`。
   - `interact(name, payload, meta, timeout, callback): Promise<EventEnvelope>`：见第 6 条。
6. interact
   - 结果名：多段 `<首段>.result.<其余>`；单段 `<首段>.result`（如 `foo` → `foo.result`）。
   - 先 `createEvent` 得到信封与 `interactionId`，再订阅、再分发同一信封；`publish` 只是 `createEvent + dispatch` 的公开入口，两者不互相调用，保证订阅与请求共用同一 interactionId。
   - 订阅 resultName，不独占；wrapper 只接受同 interactionId、只结算一次；`try { return callback(event) } finally { resolveEvent(event) }`，回调抛错仍结算，错误交投递层记录。
   - 递送请求后创建超时 Promise；`timeout` 必须是正有限数；到点 reject `InteractionTimeoutError`（`code = 'EVENT_CENTER_INTERACTION_TIMEOUT'`，携带 `eventName` / `interactionId` / `timeoutMs`），timer `unref()`。
   - 返回 `Promise.race([eventPromise, timeoutPromise])`；`finally` 清定时器 + dispose（含 effect 回收）。订阅随调用方 fiber 自动拆除；不处理 event-center 自身重挂。
7. 重入语义（既定行为）：投递中同一节点上的退订按节点锁延后到本次投递结束；快照内已排队的订阅者仍可能收到本次事件；本次投递中新建的订阅（含嵌套派发期间）不收本次事件，之后按新表。
8. 导出面：`EventCenter`、`resultNameOf`、`InteractionTimeoutError`；类型 `EventEnvelope` / `EventMeta` / `EventHandler` / `InteractMeta` / `PublishMeta` / `SubscriptionHandle` / `SubscribersResult`。`matches` / `within` / `groupsOverlap` / `createEvent` / 校验器不再对外导出。
9. 测试：单测覆盖树匹配/通配/独占/剪枝、publish、subscribe 句柄与 effect 回收、subscribers 查询、interact 正常/超时/过滤/重复/回调抛错/校验、createEvent 字段；旧 resname、顶层 source、group、扁平数组相关用例删除重建。
10. 迁移：qq/napcat/companion-bot 本轮不兼容（用户拍板），随触点重构适配新 API；本轮只跑 event-center 本体的 profile 驱动。

---

> **依赖**

1. 插件与机制（核心依赖，重要性优先）：
   - `@fateironist/dsh-base`：`log` 机制——本插件全部日志经 base 的 `moduleLog` 打出，由 base 的 exporter 落盘 `$datahome/logs/`；入口 `inject = ['log']`，Cordis 保证 base 先于本插件加载。
   - `@deepseek-ai/cordis`：`Service` / `Context` / `ctx.effect` / `ctx.logger`。
   - Node.js `>=24.9.0`：DSH 引擎的硬性要求，低版本会报 `Unsupported engine` 警告。
   - Node `node:crypto`：`randomUUID` 生成事件 id。
2. 文件级依赖（实现内部，次要）：`src/index.ts` → `src/event-center.ts` → `src/event.ts` 内部互引，无其他外部文件依赖。需要队列模式的消费方自行实现（v0.1 不提供）。
3. 位置例外：无。

---

> **配置**
本机制配置依赖 `@fateironist/dsh-base` 的 conf 机制：`<datahome>/conf/conf.yml` 为唯一配置来源；行尾注释两档——`# volatile：`（保存即热更，不重挂）、`# 挂载期：`（改动重挂所在行），volatile 判定唯一依据是 schema 的 `.volatile()` 标记。


机制占用的 conf.yml 字段以 yml 代码块全例呈现（只列本机制字段，不抄全局）：

v0.1 不占 conf.yml 字段。

---

> **修订记录**

谁、何时、改了哪个部分、一句概括。设计部分的修改只有用户能记。

1. 2026-11-19 AI：依据设计节首版补全「实现同步」「依赖」「配置」三节与 reference HTML；独占锁按「同步临界区原子抢占」语义落地，编码尚未开工。
2. 2026-11-19 AI：全量命名对齐 event center（`src/hub.ts` → `src/event-center.ts`，骨架 package / cordis.patch / 入口占位同步改名）；设计节仅修标点与中英间距，未改内容。
3. 2026-11-20 AI：设计节新增订阅查询方法；实现同步、单测、reference HTML 同步加入 `subscribers(name)`。
4. 2026-11-20 AI：收敛检查后拍板落定——超 scope 三项（publish 返回信封、createEvent 显式覆盖、导出 matches/within）保留并补进本节第 7 条；重入语义定为保持活表（第 8 条）；subscribe options 维持必传；补充三方法签名。代码未因此改动。
5. 2026-11-20 AI：用户拍板加 name 格式校验，落地为第 9 条；单测 +6（34/34），lib 重建。注意：e2e② 驱动场景 01 中 `s1.chat.` 空尾段从「未定义行为」变为「publish 抛错」，驱动若重跑需同步改断言。
6. 2026-11-20 AI：用户指令依赖 base 插件——`package.json` peer/dev 依赖补 `@fateironist/dsh-base`，tsdown external 外置；代码日志全面改走 base `moduleLog`（入口 apply 日志 + handler 异常日志），`inject = ['log']` 保证加载顺序；依赖节按「插件与机制优先、文件级依赖殿后」重写。单测 34/34，lib 重建。
7. 2026-11-20 AI：配置节开头补「配置依赖 dsh-base conf 机制」声明与 volatile/挂载期 两档标注说明，字段标注本身不变。
8. 2026-11-20 AI：用户指令对齐 prime-structure 规范——实现同步 HTML 迁入 reference/html/ 子目录，文档引用链接同步更新。
9. 2026-11-23 AI：用户授权格式润色设计节——裸代码字面量补反引号（事件名/name/payload 模板）、半角标点统一，内容主体未动。
10. 2026-11-23 AI：用户拍板加 group 机制（设计节 meta.group + 订阅/发布 group 参数）——独占锁按 name+group（'*' 独占等价锁整个 name，锁范围 = name 前缀内且 group 相交）；group 非空字符串校验（新增第 10 条）；publish 第二参数 Option `{ group? }`（优先于 input.meta.group，缺省 '*'）；存量订阅/发布零改动（默认全兼容，逐个统计见订阅方清单：companion-bot 三处订阅 + napcat 发布均默认 group）；单测 +6（40/40，含存量 createEvent 断言补 group 字段）、typecheck 干净、已 build。
11. 2026-11-23 AI：用户拍板加 responseName 字段（设计节顶层，空则不回复、非空则将结果发此 name 的 event）——信封与 input 顶层 `responseName?: string`；缺省/空串不进信封（= 不回复），非空必须合法 name 且禁 `'*'`（回信地址必须具体，新增第 11 条）；分发/订阅匹配均不看 responseName（纯约定字段）；存量事件零改动（均缺省 = 不回复）；校验器 `isValidResponseName` / `assertValidResponseName` 从入口导出；单测 +3（43/43）、typecheck 干净、已 build。
12. 2026-11-23 AI：用户拍板 responseName 全量重命名为 resname（设计节措辞用户已亲手改）——信封/input 字段、校验器（`isValidResName` / `assertValidResName`）、错误文案、实现同步第 7/11 条同步；单测 43/43、typecheck 干净、已 build。
13. 2026-11-25 AI：用户拍板新增事件交互方法与相关口径后，仅同步「实现同步」（设计节由用户亲手更新，AI 未改）——第 1 条补 `meta.interactionId` 与 `interact`；第 7 条补方法签名；新增第 12 条 interact 实现提案（结果名含单段规则、createEvent 单点生成 interactionId、内部 dispatch、一次性订阅、超时错误、赛跑与清理、生命周期）。
14. 2026-11-25 AI：interact 编码完成——`createEvent` 自动生成/原样保留 `meta.interactionId`；`EventCenter` 新增 `interact`、`resultNameOf`、`InteractionTimeoutError`；`interact` 内部另写与 publish 同语义的 dispatch，存量 `publish` 未改。文件结构/签名/导出同步第 1、7、12 条；单测 57/57（新增 14 例）、typecheck 干净、已 build；新增本功能驱动插件与 `ec-interact` profile，legal 阶段 5/5。
15. 2026-11-25 AI：用户拍板「推倒重建」——「实现同步」1-10 条整体重写为订阅树版本：删除顶层 `source` / `resname`，`source` 进 `meta` 且缺失抛错；保留 `*` 全收订阅；独占只看 name 路径，group 不参与（保持树与锁简单）；`subscribers` 返回 `{ subscriptions, count }`；新增快照 + 节点锁的投递/重入语义；`interact` 复用 `createEvent` + 内部 `dispatch`，不再写成"另写一份"。上一轮 interact 增量实现、测试与收敛产物按新方案重写。设计节由用户维护，AI 未改。
16. 2026-11-25 AI：用户从设计节整体删除 group 机制并补回订阅查询方法后，同步「实现同步」——EventMeta 去掉 group；publish 去掉 Option/group；subscribe 参数改为 name、exclusive、handler；投递不再按 group 过滤；`subscribers(name)` 返回 `{ subscriptions: { name, exclusive }[], count }`；导出类型去掉 PublishOptions、增加 SubscribersResult。设计节由用户维护，AI 未改。
17. 2026-11-25 AI：按重建方案完成编码——订阅树（通配/独占/剪枝/节点锁）、publish/subscribe/subscribers/interact 全部落地；Event 无 group/resname，source 必填；投递按设计第 37 条改为叶→根；单测 41/41、typecheck 干净、已 build；驱动适配新 API（0.1.1），`ec-interact` profile 用 v8 pack 重装，legal 4/4。设计第 36 条剪枝条件已由用户补“且没有子节点”，与实现一致。
18. 2026-11-26 AI：用户拍板禁止段内 `*`——`isValidName` 收紧为 `*` 仅允许作为完整 name，`a.*` 等直接非法；单测 +1（42/42）、typecheck 干净、已 build；pack v9 重装 `ec-interact` profile，legal 4/4；闸口 2 放行，进入 e2e①。
19. 2026-11-26 AI：e2e① 合法路径 9/9、e2e② 边界异常 13/13（驱动扩展到 0.1.4，新增 edge-ext 用例）；阶段②预期内 1 条 `event-center.handler.failed`（回调抛错用例）；已知不修：独占冲突错误只带冲突节点段名，不带完整路径。产物：`e2e/结果/①合法全链路.md`、`②边界异常.md`、`e2e/覆盖矩阵.md`、`e2e/用例/①②`。
20. 2026-11-26 AI：推倒重建全链路收口——单测 42/42；e2e① 9/9、② 13/13、③ 暴力 10/10（连续两轮，驱动 0.1.6；全场景 <3000ms、清理 0）；收敛轮 2 零偏差；覆盖矩阵 EP-1–EP-7 全覆盖。旧 `e2e-edge.md` / `e2e-stress.md` 已标作废。已知不修：独占冲突错误只带段名；收敛观察项（嵌套投递顺序、投递中查询、effect 顺序、Node 版本声明）记录在轮 2 报告。
21. 2026-11-26 AI：修复独占冲突错误只带段名——沿路径累计完整前缀后写入错误文案；单测补完整路径断言；驱动 0.1.7 补完整路径断言；pack v10，回归 legal 9/9、edge 13/13、stress 10/10（edge 预期内 1 条 handler.failed）。
22. 2026-11-26 AI：设计节新增事件回复方法后，实现 `reply(event, payload)`——结果名按约定 4 推导、复用原 interactionId、source 取原 name 首段；单测覆盖多段/单段与 interactionId 复用；实现同步第 5 条同步。
