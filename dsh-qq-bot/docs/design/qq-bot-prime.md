# qq-bot —— dsh-qq-bot 机制 prime

节与节之间用 `---` 分割线；每节开头用引用块行说明本节主体，不用 markdown 标题分节。

---

> **设计（用户专属）**

> **红线规则**：本节仅且只能由用户维护，AI 不得做任何修改——包括改错别字、补条目、调措辞。AI 发现本节有误或需变更，只能向用户报告、由用户亲手修改。违反此规则，本文档失效。

这部分的理念是，将自然语言作为高级编程语言，由 AI 将自然语言编译成各色编程语言，此时黑盒就能极大削弱。
因此这里会有详细的架构设计、机制设计、运行逻辑，并随着深入不断细化。
AI 必须完全收敛到该设计，对任何一个句子都必须遵守，哪怕它是错的也必须先向用户汇报，让用户修改该部分，然后才继续收敛。

1. 范围
   - 本文只写 QQ 平台侧：接入、消息模型、过滤门控、媒体本地化、打字与发送映射。
   - 与 Agent 的触点 server 层（注册、能力、通知、提示词）见 `@fateironist/dsh-touchpoint/docs/design/dsh-touchpoint-prime.md` 与 `src/touchpoint/server.ts`，本文不重复。

2. 接入与消息模型
   - 连接：`@tencent-connect/qqbot-nodejs`；配置 `appId` / `appSecret`；心跳与断线 RESUME 由 SDK 内置。
   - 信封：SDK 归一 `InboundMessage`；`kind = c2c | group | guild | dm`；平台新增字段放 `raw`。

3. 过滤与门控模型
   - 自消息：`senderIsBot` 命中丢弃。
   - 白名单：中间件最外层；私聊按 `senderId`、群聊按 `groupOpenid` 比对；`whitelist.private` / `whitelist.group` 读 conf volatile；空数组 = 全允许；未命中截断并记 debug。
   - 门控：`mention-gate` 挂白名单外侧；私聊全收；群聊 `requireMentionInGroup` 默认 false；`ignoreOtherMentions` 默认关闭。

4. 媒体本地化模型
   - 触发与句柄：全量拦截 `attachments[].url`；逐 url 在 `$datahome/qq-bot/localize/<日期>/<编码url>/` 建 `handle.json`（状态 `downloading / done / failed / size-overflow`），异步下载回写。
   - 复用与清理：下载前按 url 判重，命中复用并把目录移入今日日期保热；单文件上限 100MB，超限只建 `size-overflow` 句柄不下载；完成后按保留期 7d 滚动清理。
   - 拦截：消息发出前把 url 改写为「本地地址（原 url）」，Agent 可读本地文件并按句柄状态决定等待或另处理；语音优先 `asr_refer_text` / `voice_wav_url`，自研 ASR 可省。附件 url 有 ttl，本地化是必做；附件原生带 url，无需额外换址。

5. 打字与发送模型
   - 打字：`typingIndicator()` 挂 `mention-gate` 之后；私聊进链即 typing，续期到入站处理结束。
   - 发送映射：QQ SDK 的 `sendText` / `sendMarkdown` / `sendTextWithKeyboard` / `sendImage` / `sendVoice` / `sendVideo` / `sendFile` / `openStream`；参数 `target` / `type` / `content?` / `media?` / `keyboard?`；输出 `{ ok, messageId?, error?, httpStatus?, bizCode? }`；媒体优先 `localPath`；`stream` 仅 c2c 且 `target.msgId` 必填。能力暴露与调用见 `src/touchpoint/server.ts` 与 `seed/companion-bot/system/touchpoint/qq-bot.md`。



---

> **实现同步（AI 可维护）**

本节是「设计」编译成代码的结果。写本节前先读「设计」，只同步、不扩 scope。

文件结构：

- `src/index.ts`：平台入口——inject conf/log/datahome/eventCenter；注册 `qqBot` conf 行、登记 seed；读 `qqBot.touchpoint.clientId`，为空则记 error、QQ 收件不启动；否则创建 dsh-touchpoint server（细节见 `src/touchpoint/server.ts` 与 `@fateironist/dsh-touchpoint/docs/design/dsh-touchpoint-prime.md`），`startTransport()` 常驻但不自动 online；conf ready 后建 `QQBot`，中间件链按序装：白名单（最外层）→ `messageFilter({ skipSelfEcho: true, dedup: false })` → `mentionGate`（`resolveConfig` 现读 `requireMentionInGroup`/`ignoreOtherMentions`）→ `typingIndicator()`；`connection` 事件 connected 时 `online()` + 注册端点，disconnected/idle 时注销端点 + `offline()`；`message` 事件本地化后交给 touchpoint server；卸载 `bot.stop()`
- `src/engine/send.ts`：发送纯映射——`dispatchSend(bot, args)`、`SEND_*_SCHEMA`、能力描述；text/markdown/keyboard/媒体/stream 映射 QQ SDK 发送面；输出 `{ ok, messageId?, error?, httpStatus?, bizCode? }`
- `src/conf.ts`：qqBot 配置 schema——`appId`/`appSecret`（挂载期）、`touchpoint.clientId` / `touchpoint.requestTimeoutMs`（挂载期）、`localize`/`whitelist`/`gate`（volatile 整段）；类型、默认值、volatile 口径唯一出处
- `src/engine/whitelist.ts`：自研薄 filter——`adjudicate` 纯函数（私聊按 `senderId`、群聊按 `groupOpenid`，空数组 = 全允许，命中放行、未命中截断；`guild`/`dm` 不在设计口径内，直通——运行时这两类在 SDK 层即被丢弃）+ `whitelistMiddleware`（每条现读 volatile，拒绝记 debug）
- `src/engine/localize.ts`：媒体本地化——遍历顶层 `attachments` 与 `msgElements[].attachments`；语音优先 `voice_wav_url`（`asr_refer_text` 原样留在信封）；逐 url 建 `$datahome/qq-bot/localize/<日期>/<编码url>/` + `handle.json`（`downloading/done/failed/size-overflow`），判重命中把文件夹搬到今天保热，异步下载回写句柄，完成后按保留期顺手清理；同步把该 url 字段改写为「本地路径（原 url）」；单文件超限建句柄标注不下载
- `src/sdk-logger.ts`：SDK Logger（`info/error/warn/debug(string, meta)`）→ dsh log 结构化字段的适配器
- `seed/conf/conf.yml`：贡献 `qqBot.*` 全量配置；提示词条目见 touchpoint-server-refactor.md
- `cordis.patch.yml`：空，由 companion-bot preset 装配

已知取舍标注（不扩设计 scope）：
- `messageFilter` 的 `dedup` 显式关掉——设计只要求自消息屏蔽，去重属未列机制
- `stream` 为单次事件一口气发完（已拍板；不保留跨事件增量状态）
- 白名单只覆盖 `private`/`group` 两类；`guild`/`dm` 在 SDK `deriveReplyTarget` 即返回 null 被忽略
- 白名单按设计「中间件最外层」注册在最前，自消息屏蔽紧随其后

---

> **依赖**

记三类，一条一行，标清被依赖方身份。

- `@tencent-connect/qqbot-nodejs`（腾讯官方 SDK）：QQBot 门面（WS 网关心跳/RESUME、消息归一信封 `InboundMessage`、中间件 `messageFilter/mentionGate/typingIndicator`）、发送面（`sendText/sendMarkdown/sendMedia/openStream`）、媒体上传（`uploadMedia`，含大文件分块）
- `@fateironist/dsh-base`（同作者 dsh 插件）：conf 服务（conf.yml 唯一真相，volatile 任意深度热更）、log 服务（moduleLog）、datahome 服务（seed 物化 + localize 落盘根）
- `@deepseek-ai/cordis`（官方 harness 包）：插件运行时
- `@deepseek-ai/schemastery`（官方 harness 包）：配置 schema 与 `.volatile()` 标记

只记直接机制依赖，不考虑间接依赖。

位置例外：`$datahome/qq-bot/localize/<日期>/` 媒体文件与 `handle.json` 落盘（数据写入位置）。

---

> **配置**

本机制配置依赖 `@fateironist/dsh-base` 的 conf 机制：`<datahome>/conf/conf.yml` 为唯一配置来源；行尾注释两档——`# volatile：`（保存即热更，不重挂）、`# 挂载期：`（改动重挂所在行），volatile 判定唯一依据是 schema 的 `.volatile()` 标记。

机制占用的 conf.yml 字段以 yml 代码块全例呈现（只列本机制字段，不抄全局）：

```yml
qqBot:
  appId: ''                        # 挂载期：QQ 开放平台 AppID
  appSecret: ''                    # 挂载期：AppSecret，改动重挂本行
  localize:
    enabled: true                  # volatile：媒体本地化总开关
    maxFileMb: 100                 # volatile：单文件上限，超出句柄标注 size-overflow
    retentionDays: 7               # volatile：按日期目录滚动的保留天数
  whitelist:
    private: []                    # volatile：私聊 senderId 白名单，空 = 全允许
    group: []                      # volatile：群 groupOpenid 白名单，空 = 全允许
  gate:
    requireMentionInGroup: false   # volatile：群聊是否要求 @bot（默认不要求）
    ignoreOtherMentions: false     # volatile：@了别人没 @bot 的消息是否跳过（仅 requireMentionInGroup=true 时生效）
```

上述 `qqBot` 字段由 `seed/conf/conf.yml` 贡献：启动时各插件 seed/conf 先合并，再整份覆盖 conf.yml；提示词条目见 touchpoint-server-refactor.md。

---

> **修订记录**

谁、何时、改了哪个部分、一句概括。设计部分的修改只有用户能记。

- 2026-11-24 · 用户（对话口述，AI 原样转录）· 设计节首条定稿：门控 = 官方 SDK mention-gate + 外侧白名单过滤（语义对齐 napcat 白名单）
- 2026-11-24 · AI · 按用户指令重写参考注释：以 napcat ws-engine/api-engine 功能机制为骨架逐条对照 SDK 复用/自研判定（四张参考：收逐条、发逐条、自研清单、待拍板五项）
- 2026-11-24 · AI · 参考注释改为仿用户 prime 格式：编号分节（定位/机制收/机制发/自研清单/待拍板）+ 破折号条目 + 行文口吻对齐 api-engine-prime.md 习惯，内容未动
- 2026-11-24 · AI · 按用户指令展开 napcat 引用：白名单/门控/媒体本地化/投递/提示词注入全部写全机制不再引述，自研清单同步改写，顺带修复用户编辑残留的两处断句
- 2026-11-26 · AI · 按新触点设计重构：删除 `qqbot_send` 与 preset 子插件；新增 `qq-bot.capacity.list` / `qq-bot.chat.send` 事件能力；入站投递切新 event-center API；提示词迁到 `seed/companion-bot/system/touchpoint/qq-bot.md` 并由 `seed/conf/conf.yml` 贡献；单测 61/61、typecheck、build 通过
- 2026-11-26 · AI · seed/conf 规则改 overwrite 后同步措辞：实现同步与配置节的「首次安装并入」改为「启动时并入/覆盖」
- 2026-11-26 · AI · 用户指令把插件配置迁入 `seed/conf/conf.yml`：补齐 `qqBot.*` 全量默认值，与 touchpoint 条目同文件贡献；`cordis.patch.yml` 只留装配行
- 2026-11-24 · AI · ⚠️ 红线违例自我回退记录：误将下方已拍板注释（语音双轨 + 第 3 节机制发）转正为正文并记了「用户拍板 AI 转录」，违反「注释转正文必须用户亲手」；已回退为注释并在注释头标注拍板状态，待用户亲手转正。该转正条目已删。
- 2026-11-24 · AI（用户授权格式润色设计节）· 设计节字符润色：代码字面量补反引号、句号前空格与断行修正、空行理齐，内容主体未动
- 2026-11-24 · AI（用户授权纠错字段名）· 设计节三处字面量改 SDK 归一字段名：`author.isBot`→`senderIsBot`、`author.id`→`senderId`、`group_openid`→`groupOpenid`，语义与句式未动
- 2026-11-24 · AI · 实现同步节初版直写（文件结构 + `qq-bot-impl.html` 流程图 + 依赖 + 配置），含已知取舍与设计字段口径偏差上报 · 待闸口 1 拍板
- 2026-11-24 · 用户（对话口述，AI 原样转录）· 门控：`requireMentionInGroup` 可配置，默认 false（群聊默认不要求 @bot）
- 2026-11-24 · AI · 闸口 1 已拍板：`dedup` 关、流式单次发完、`guild`/`dm` 直通、门控默认 false、字段名已对齐；第二节定稿
- 2026-11-24 · 用户 · 设计节打字状态措辞改为「续期到入站处理结束」（用户亲手修改，AI 未动设计节）
- 2026-11-24 · AI（用户授权）· 闸口 2 处置同步：实现同步节标注 `guild`/`dm` 实际在 SDK 层被忽略、mentionGate 静态默认同钉 false；配置节补 `ignoreOtherMentions` 依赖 `requireMentionInGroup=true`
- 2026-11-27 · AI · 全链路 presence 编码：新增 `src/presence.ts`，监听 SDK `connection`，单端点 `endpoints:[{id:'qq-bot',name:'qq-bot',state}]`，上下线先 wake 再 publish；`capability.list` 增加 `presence.state`；提示词补上下线感知；单测 65/65、typecheck、build 通过
- 2026-11-28 · AI · 私聊无回复处置：QQ 触点提示词补文本回复最小参数（`type:"text"`）与「必须检查返回 payload 的 `ok`」；根因在 companion-bot `event_interact` 渲染不显示 payload，已另行修复；单测 65/65 通过
- 2026-11-28 · AI · 能力明细对齐 AI tool 形状：`input` 更名为 `parameters`，`event` 保持调用事件名；`parameters`/`output` 补字段级 description、枚举说明与 `additionalProperties`；prompt 同步改 `description/parameters`；单测 65/65、typecheck 通过
- 2026-11-30 · AI · 按 touchpoint-server 拆分：平台侧保留接入/过滤/本地化/发送；server 层（端点、能力、通知、提示词）移入 touchpoint-server.md；代码迁移完成；单测 58/58、typecheck、build 通过
- 2026-12-04 · AI · 迁移到新 SDK + dsh-touchpoint：inject 去掉 touchpointRegistry；`qqBot.touchpoint.clientId` 为空则收件不启动；conf 增 touchpoint 段；单测 58/58、typecheck、build 通过
- 2026-12-06 · AI（用户特例授权）· 显式生命周期：`startTransport()` 不自动 online；bot connected 时 online + 注册端点，disconnected/idle 时注销端点 + offline；dsh-touchpoint 0.1.1、qq-bot 0.1.3；单测 59/59、typecheck、build 通过。

