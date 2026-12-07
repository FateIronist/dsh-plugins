# ws-engine —— qq-napcat 机制 prime

节与节之间用 `---` 分割线；每节开头用引用块行说明本节主体，不用 markdown 标题分节。

---

> **设计（用户专属）**

> **红线规则**：本节仅且只能由用户维护，AI 不得做任何修改——包括改错别字、补条目、调措辞。AI 发现本节有误或需变更，只能向用户报告、由用户亲手修改。违反此规则，本文档失效。

这部分的理念是，将自然语言作为高级编程语言，由 AI 将自然语言编译成各色编程语言，此时黑盒就能极大削弱。
因此这里会有详细的架构设计、机制设计、运行逻辑，并随着深入不断细化。
AI 必须完全收敛到该设计，对任何一个句子都必须遵守，哪怕它是错的也必须先向用户汇报，让用户修改该部分，然后才继续收敛。


0. 顶层抽象
   - qq-napcat 是触点，所有给 Agent 的信息由 event-center 承载。
1. 定位
   - 通过 WS 连接 napcat 接受并处理 napcat 发来的消息，并设置白名单（默认全部）、媒体本地化、发起 Agent 唤醒事件和消息事件等。
2. 机制
   - ws 连接：需配置 WS 地址（非 volatile）、token（volatile）、HTTP 地址（非 volatile）、token（volatile），启动后去连接 napcat，仅维护一个连接，断线自动退避重连 1～30 秒封顶。通过 ping/pong 保活，插件卸载及时清理。
   - 消息标准化：直接用原生 napcat 发回来的原生格式。
   - 媒体本地化
     - 可配置本地化开关 `localize`（volatile）
     - 先过滤：不处理自己的信息，存在 `self_id` 字段（OneBot 11 规范），收到消息时比对 `sender.user_id === self_id`，若相等则屏蔽。
     - **全量拦截**：白名单通过后，所有带 `url`/`file_id` 的媒体段（图片/语音/视频/文件/压缩包，不分档）都下载本地化。其中 `file` 类型只有 `file_id` 没有 `url`，必须先调用 `get_file` 换 `url`。
     - 文件异步下载，下载到 `$datahome/dsh-qq-napcat/ws-engine/localize/日期/文件原url/` 下，包括下载下来的文件和 `handle.json` 句柄文件，句柄内包含下载状态、时间戳等元信息，异步下载失败后要回写句柄。
     - 拿到原消息后提取，针对每一个 url 都创建好对应文件夹和句柄文件，然后异步下载，立刻替换掉原 url 格式为 本地地址（原 url），Agent 拿到消息后可以直接去读本地文件夹看看有没有源文件，若无则根据这个句柄内部状态决定是等待还是做其他处理。
     - 然后针对文件下载，可配置单文件上限（volatile，默认 100MB），超出则正常建立文件夹，但是句柄文件里标注下载状态为 `size` 超出，交给 Agent 判断怎么做。然后每次异步下载前都去文件夹下根据 url 进行匹配判重，若判重则复用，然后若文件夹不在当天日期下则将当前文件夹移动到当天日期下。然后下载下来的文件可以配置保留时间（volatile），默认保留 7d，这里每次文件异步下载完成后都顺手进行一次清理判断。
     - Agent 优先读取本地 url，若本地下载异常可以直接读取远端 url 或者（此处为 Agent 提供一个文件下载脚本，下载到文件夹后并维护句柄文件）调用这个脚本下载文件或者调用 api 去查聊天记录。
---

> **实现同步（AI 可维护）**

本节是「设计」编译成代码的结果。写本节前先读「设计」，只同步、不扩 scope。

> 触点 server 层（端点、能力、notify、提示词）见 `touchpoint-server-prime.md`；本文只保留连接、接收与媒体本地化。

文件结构：

- `src/index.ts`：插件入口——inject conf/log/datahome/eventCenter；注册 conf 行 `qqNapcat`、登记 seed；创建 touchpoint server（clientId 来自 `qqNapcat.touchpoint.clientId`，空则收件不启动）；conf ready 后创建 api-engine 与 WS 连接，`onStateChange` 驱动端点上下线，`onMessage` 经白名单/本地化后交给 touchpoint server；file 段 get_file 换 url 的 `resolveFileUrl` 也在此处（10s 超时兜底，HTTP 基址/token 读 wsEngine 配置）
- `src/ws-engine/connection.ts`：WS 连接——OneBot 11 握手（Bearer token，每次重连实时读 volatile）；断线指数退避 1→30s 封顶重连；ping/pong 保活判定半死连接；open / close / pong 超时回调状态；插件卸载清定时器关连接
- `src/ws-engine/receive.ts`：接收标准化——原生格式透传；self_id 自消息屏蔽（`sender.user_id === self_id`，事件缺 self_id 时打日志放行，不阻塞消息流）；白名单（空数组 = 全允许，默认全允许；私聊按发送者、群聊按群号）；非消息事件与解析失败记日志丢弃
- `src/ws-engine/localize.ts`：媒体本地化——逐 url 建文件夹+handle.json 句柄（状态 downloading/done/failed/size-overflow）→ url 判重（命中复用并把文件夹移动到今天日期下保热）→ 异步下载回写句柄 → 每次完成后按保留期（默认 7d，按日期目录滚动）顺手清理；file 段经 index.ts 注入的 resolveFileUrl 回调换 url；单文件上限（默认 100MB）超出建句柄标注不下载；消息段内 url 即时改写为「本地地址（原 url）」
- `seed/companion-bot/system/touchpoint/qq-napcat.md`：提示词，order 300，改 touchpoint_call 口径
- 已删除：`src/ws-engine/presence.ts`、`src/ws-engine/deliver.ts`、`src/ws-engine/capability-client.ts` 及对应旧测试

当前状态：ws-engine 相关单测随全量 41/41 通过；typecheck、build 通过。

---

> **依赖**

记三类，一条一行，标清被依赖方身份。

- `@fateironist/dsh-base`（同作者 dsh 插件）：conf 服务（conf.yml 唯一真相）、log 服务（moduleLog 模块日志）、datahome 服务（localize 落盘根）
- `@deepseek-ai/cordis`（官方 harness 包）：插件运行时
- `ws`（npm 三方包）：OneBot 11 WS 客户端（握手/收发/ping-pong）

只记直接机制依赖，不考虑间接依赖。

位置例外：`$datahome/dsh-qq-napcat/ws-engine/localize/<日期>/` 媒体文件与 handle.json 落盘（数据写入位置）。

---

> **配置**

本机制配置依赖 `@fateironist/dsh-base` 的 conf 机制：`<datahome>/conf/conf.yml` 为唯一配置来源；行尾注释两档——`# volatile：`（保存即热更，不重挂）、`# 挂载期：`（改动重挂所在行），volatile 判定唯一依据是 schema 的 `.volatile()` 标记。

机制占用的 conf.yml 字段以 yml 代码块全例呈现（只列本机制字段，不抄全局）：

```yml
qqNapcat:
  wsEngine:
    wsUrl: 'ws://127.0.0.1:3000'       # 挂载期：OneBot 11 WS 地址
    wsToken: ''                        # volatile：WS 握手 Bearer，重连实时读，改 token 免重启
    httpUrl: 'http://127.0.0.1:3000'   # 挂载期：NapCat HTTP 基址（get_file 换 url 用）
    httpToken: ''                      # volatile：HTTP Bearer，重连实时读
    localize:
      enabled: true                    # volatile：媒体本地化总开关
      maxFileMb: 100                   # volatile：单文件上限，超出句柄标注 size-overflow
      retentionDays: 7                 # volatile：按日期目录滚动的保留天数
    whitelist:
      private: []                      # volatile：私聊发送者白名单，空 = 全允许
      group: []                        # volatile：群号白名单，空 = 全允许
```

> 上述字段与同一行 `apiEngine` 段都由本包 `seed/conf/conf.yml` 贡献；启动时各插件 seed/conf 先合并，再整份覆盖 conf.yml；`cordis.patch.yml` 只保留装配行。

---

> **修订记录**

谁、何时、改了哪个部分、一句概括。设计部分的修改只有用户能记。

- 2026-11-20 · 用户 · 设计节重构定稿（定位/机制两段：投递链路改走 companion-bot 事件契约，媒体本地化按 url 文件夹+日期滚动保热）
- 2026-11-20 · AI · 实现同步节初版直写（文件结构 + ws-engine-impl.html 流程图 + 依赖 + 配置）· 闸口 1 已拍板
- 2026-11-20 · AI · 编码完成并回同步（依赖节 cordis/eventCenter 拆条，与落地实现一致）· typecheck 干净、单测 35/35 过
- 2026-11-20 · AI · 闸口 2 收敛检查处置：receive.ts 自消息屏蔽改 sender.user_id 优先（设计口径，顶层 user_id 兜底）；index.ts 删 segmentsOf 死调用；resolveFileUrl 归位描述从 localize.ts 行挪到 index.ts 行 · 复测 PASS（单测 36/36，随 api-engine.md 同轮复验）
- 2026-11-21 · AI · 事件契约改名同步（用户拍板，companion-bot 两设计节用户已亲手修订）：deliver.ts 订阅/发布改 companion-bot.act.wake-succeeded / companion-bot.act.wake（连字符-点号边界根除 event-center 前缀匹配回环）；实现同步 deliver.ts 行、依赖节事件名同步；源码/单测/e2e 脚本同改；单测 36/36、已 build
- 2026-11-23 · AI · 用户授权格式润色设计节：localize/self_id/sender.user_id/url/file_id/get_file/路径/size 等字面量补反引号，顿号空格与 `1 -〉30 秒`→`1～30 秒` 统一，内容主体未动
- 2026-11-23 · AI · 用户拍板 D 方案（subscription-prime §3 同步修订）：deliver 不再自握手事件，改 await dsh-companion-bot 导出的 wake 函数（./wake 子路径；重发/超时兜底移入函数内部，3 次）；实现同步 deliver.ts 行、依赖节改写；源码（deliver.ts 重写、package.json 补 companion-bot 依赖、tsdown external 补 ./wake）、单测改写（vi.mock wake）；单测 37/37、typecheck 干净、已 build
- 2026-11-24 · AI · 用户授权特例：设计节补 volatile 标注（WS/HTTP 地址非 volatile、token volatile、localize 开关 volatile、单文件上限与保留时间 volatile）与事件 group 标注（`companion-bot.agent` → group：*），内容主体未动
- 2026-11-26 · AI · 按触点模型重构：投递改新 event-center `publish(name, payload, meta)`；实现同步节按 wake 内部 interact 口径改写（1/2/4/8/16s 共 5 次）；根侧入口加 api-engine 能力装配；单测 47/47、typecheck、build 通过
- 2026-11-26 · AI · 用户指令把插件配置迁入 seed/conf 后，同步配置节：`qqNapcat.wsEngine` 与 `apiEngine` 同由本包 seed/conf 贡献，`cordis.patch.yml` 只留装配行
- 2026-11-27 · AI · 全链路 presence 编码：`src/capability.ts` 迁到 `src/ws-engine/capability-client.ts`，ws-engine 订阅并特判 `presence.state`，其余交 api-engine；`connection.ts` 增连接状态回调；新增 `presence.ts`；`capacity.list` 增加 presence 项；提示词补上下线感知；单测 50/50、typecheck、build 通过
- 2026-11-30 · AI · 按 touchpoint server 拆分：ws-engine 只保留连接、接收、本地化；presence / deliver / capability-client 迁入 `touchpoint-server-prime.md` 对应实现并删除；单测 41/41、typecheck、build 通过
