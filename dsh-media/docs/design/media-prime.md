# media-prime 多模态分析、生成工具

节与节之间用 `---` 分割线；每节开头用引用块行说明本节主体，不用 markdown 标题分节。

---

> **设计（用户专属）**

> **红线规则**：本节仅且只能由用户维护，AI 不得做任何修改——包括改错别字、补条目、调措辞。AI 发现本节有误或需变更，只能向用户报告、由用户亲手修改。违反此规则，本文档失效。

这部分的理念是，将自然语言作为高级编程语言，由 AI 将自然语言编译成各色编程语言，此时黑盒就能极大削弱。
因此这里会有详细的架构设计、机制设计、运行逻辑，并随着深入不断细化。
AI 必须完全收敛到该设计，对任何一个句子都必须遵守，哪怕它是错的也必须先向用户汇报，让用户修改该部分，然后才继续收敛。

1. 总览
   - 提供两套工具。`media_analyze` 解析媒体，返回文字理解。`media_generate`
     生成媒体，当前只支持语音合成，将来可扩图像与视频。
   - 代码分三层：抽象模板-策略模式-具体实现。抽象模板只定接口，不认厂商。策略层保存一张注册表，
     按「类型×厂商」找到具体实现（具体是厂商-媒体类型）。
   - 配置按照「类型×厂商」分隔（整行 volatile），每个配置内部又标注厂商名、`api` 地址、模型名称、`apikey` 等等。
2. 解析（`media_analyze`）
   - 工具分析内部区分三种类型：1. 本地文件绝对路径。2. url。3. base64 直传。但工具只对外提供一个接口，入参为 `String` 类型的 `input`。内部解析区分三种输入：1. 本地文件绝对路径（以 `/` 开头）。2. url（`http(s)://` 开头）。3. base64 直传，必须带 `data:<mime>;base64,` 前缀，无前缀视为非法入参报错返回 agent。
   - 媒体类型（`image/audio/video`）不靠入参声明，由实现嗅探：本地路径按扩展名（`ext→kind` 映射表）；url 与 base64 从 MIME/路径片段嗅探；嗅探不出时报错返回 agent，由 agent 补充信息重试（url 无扩展名场景兜底，不静默猜测）。
   - 这里有一个配置项，都是 volatile，可以开启解析结果缓存。具体机制是在 `$datahome/media/analyze/cache` 下，根据 `input` 的哈希作为文件夹名，然后文件夹下包含两个文件，`understanding.md` 和 `handle.json`，前者是多模态解析结果，后者是句柄文件，包括文件的 `input`（绝对路径、URL或者base64）、时间、模型等等。然后这些缓存可配置保留时间默认 7d，每次解析完成后都扫一遍文件夹，看其创建时间，超过保留时间就删除。解析工具内部，每次根据 `input` 的哈希去 cache 下进行匹配，匹配到则复用，并提醒 Agent 这是复用的理解缓存，Agent 大部分情况不需要告知用户，除非用户表示读的不对，或者缓存过期。
   - 目前对于本地下载类都是转为 base64 再通过 `string` 上传，并且 url 也是 `string` 上传，本质为同一通道。若文件过大可以直传 url，或者将本地文件上传 OSS 然后通过 OSS 的 url 作为入参数（当前无相关实现，仅作为提醒）。
   - 然后对于视频处理，若视频过大，还可以通过抽帧的方式进行解析。这里可以通过入口的参数配置视频是否抽帧，多少 ms 抽一帧，agent 的 prompt 仅为最后一行，第一行 prompt 为脚本生成，中间的消息是抽帧抽出的图片。
   - `image/vedio/audio:host` 不发起任何调用。它返回一句自然语言指令，让模型
     自己读文件、自己分析。（因为主模型模态未知且类型众多无法适配）
3. 生成（`media_generate`）
   - 生成产物放到 `$datahome/media/generate/<类型>/` 下，以时间-6位随机串组织（不复用，仅审计），其内部包括生成的文件和句柄 `handle.json` 文件，其文件内包含主题、内容、`md5`、文件大小、时长等元信息。不同类型的产物目录可以单独配置清理策略（volatile，目前仅提供按日期滚动，默认为 7d），然后每次在生成完成后顺手检查进行清理。
   - **生成次数限制（按日）**：image/video/audio 各设每日上限，默认 20/3/20，volatile 热更。**计数文件**：`<datahome>/media/generate/meta.json` 只记一天——`{date, image, audio, video}` 四个字段；读取时 date 非当天 → 日期重写为当天、三计数清零后再判断。**计数时机**：调用成功（实现返回产物）才 +1，失败/报错不计。**错误处理**：达到上限时返回今日某类型生成次数达到上限的报错。
   - 当前只有 audio 的生成实现，目前阿里云的 audio 需要提前建音色、ws 接受音频，但也存在实时克隆、http 接受的厂家。因此此处有一目录 `$datahome/media/generate/voice/tone/<文件夹>/` 下保存音色源文件和 `handle.json` 句柄（音色 id、包括语言、时长、描述、目标模型、参考提示词、参考语速、参考音调、参考音量等元信息），文件夹名称用户可以指定，默认为音色文件名称。

   - audio： 提示词提醒 Agent 先去选择合适音色然后读音色句柄文件，参考配置然后才发起调用。
     - 参数 `model（强制校验和音色句柄文件目标模型相同）、text、language（脚本检测强制和克隆音色同语言）、voice（音色文件夹）、instruction（短句提示词）、rate（语速）、pitch（音调）、volume（响度）`
     - 若无音色则报错，让 agent 提醒用户增加音色文件；若配置了，则检查对于文件夹是否存在以及内部是否有源文件，无则报错提醒 agent，存在则判断句柄文件是否存在，不存在则报错；然后分两条路（此处都是脚本内部行为，不交给 agent 决策，除非遇到脚本无法处理的错误），对于提前建音色的 api，先检查句柄 json 是否有音色 id，若无则调用 api 创建，若有则直接复用，若音色 id 过期或出错则重新创建音色并写回句柄文件；对于实时的直接上传源音色文件。






---

> **实现同步（AI 可维护）**

本节是「设计」编译成代码的结果。写本节前先读「设计」，只同步、不扩 scope。

可视化速览：[media-impl.html](./reference/html/media-impl.html)（输入三分 × 类型嗅探 × 哈希缓存：各文件流程图与注册表映射，细节以本文为准）

文件结构：

- `src/index.ts`：插件入口——inject conf/log/datahome/tools/systemPrompt（前三个来自 dsh-base，tools 来自 dsh-agent，systemPrompt 来自官方 system-prompt 包），注册 conf 行 mediaSchema + 登记 seed 目录 + 注册两个工具 + 注册 media-analyze 系统提示词段（order 415，`$datahome/companion-bot/system/media-analyze.md` 懒读，仿 napcat agent.ts；renderPromptSection 为纯函数可单测），datahome 路径注入工具运行依赖
- `src/schema.ts`：schemastery 配置 schema——analyze.cache（开关+保留天数）、analyze 三槽（image/audio/video × provider+aliyun 厂商段）、generate.caps 日上限、generate.audio 槽（合成/复刻端点、apiKey、instruction、preprocess、volumeNormalization、maxPromptAudioLength、retentionDays），整行 volatile
- `src/core/types.ts`：抽象模板——MediaAnalyzer / MediaGenerator 接口与统一类型；MediaAnalyzer 三方法（analyzeFile / analyzeUrl / analyzeBase64），接口不收类型参数
- `src/core/sniff.ts`：输入三分（本地路径 / url / data-URI base64）+ 类型嗅探（ext→kind 映射表 / MIME 顶级），嗅探不出抛错
- `src/core/registry.ts`：策略层——「类型：厂商」注册表（解析六键 + 生成一键）、按键取实现、生成侧 kind→方法名分发
- `src/analyze/tool.ts`：media_analyze 工具层——classifyInput → 缓存命中判定 → 取槽 → 选实现 → 按通道调三方法之一 → 写缓存 + 顺手扫描清理
- `src/analyze/cache.ts`：理解缓存——input 哈希为文件夹名，understanding.md + handle.json（input 截断存储，只记录不参与命中），按 retentionDays 滚动删除
- `src/analyze/providers/aliyun-image.ts`：image×aliyun 实现——本地/ url / base64 三通道均转 image_url part
- `src/analyze/providers/aliyun-audio.ts`：audio×aliyun 实现——协议只认 base64，input_audio part + format 字段
- `src/analyze/providers/aliyun-video.ts`：video×aliyun 实现——file 整文件直传 / frames 本地抽帧（首行脚本前言 + 中间帧图 + 末行 agent prompt）/ auto 按体积自定
- `src/analyze/providers/host-image.ts` / `host-audio.ts` / `host-video.ts`：host×3 实现——不发起任何调用，返回自然语言自服务指令（同形各一份不共享）
- `src/generate/tool.ts`：media_generate 工具层——入参 voice/language 必填、model 校验 → 读 `tone/<voice>/handle.json`（缺失/语言不一致/无源文件直接报错）→ 参考参数合并（调用 > handle reference* > 代码默认）→ 日上限判定 → 取实现 → 调用 → 产物落盘（时间戳-随机串 + handle.json，audio 时长走帧头解析）→ 落盘成功才计数 → 顺手清理
- `src/generate/voice-asset.ts`：音色素材层——`tone/<voice>/source.* + handle.json` 的读取/校验/回写；handle 缺失不自动创建；language 强制；voiceId/targetModel/durationMs 只由脚本回写，保留人写 description/referencePrompt/referenceRate/referencePitch/referenceVolume
- `src/generate/caps.ts`：按日计数——meta.json 只记一天，日期过期重写清零，落盘成功才 +1
- `src/generate/mp3-duration.ts`：mp3 时长零依赖解析——逐帧扫 MPEG 帧头累加（仅 Layer III），解析不出返回 null
- `src/generate/providers/aliyun-audio.ts`：audio×aliyun 实现——音色七步自愈（入参 voice 指定 voice/tone/<文件夹>/ 源音频 + 句柄；handle 缺失报错、language/model 强制一致、voiceId 空/绑模漂移/失效重刻）+ ws 合成 + HTTP 复刻（language_hints + preprocess + volumeNormalization + max_prompt_audio_length），音色绑死 targetModel

文件结构和文件的详细设计用 HTML 组织：每个文件/类/方法占一个 `<h3>` 小节，方法逻辑用流程图表示（推荐 Mermaid：`flowchart TD`），分支写成判断菱形 + 是/否两条出边，循环写成回到起点的回边。文件结构本身已在正文清单列出，HTML 不再重复。

HTML 内不写运行时不会执行的细节（如具体错误码字符串、路径常量），只写逻辑结构。
HTML 文件放到 prime 文档所在目录的 reference/html/ 下，本文档里进行引用。

---

> **依赖**

记三类，一条一行，标清被依赖方身份。

- `@fateironist/dsh-base`（同作者 dsh 插件）：conf 服务（volatile 配置行 media）、log 服务（moduleLog 模块日志）、datahome 服务（缓存/产物/音色落盘根）——仅此一家作者插件，media 独立后不依赖 ws-engine（至多依赖 base，设计拍板）
- `@deepseek-ai/dsh-tools`（官方 harness 包）：defineTool 工具定义
- `@deepseek-ai/dsh-system-prompt`（官方 harness 包）：ctx.systemPrompt.section 注册表（media-analyze 提示词段注入）
- `@deepseek-ai/dsh-agent`（官方 harness 包）：tools 服务（两工具的注册落点）
- `@deepseek-ai/cordis` / `@deepseek-ai/schemastery`（官方 harness 包）：插件运行时与配置 schema
- `ws`（npm 三方包）：aliyun-audio 的 ws 语音合成通道

只记直接机制依赖，不考虑间接依赖。

---

> **配置**
本机制配置依赖 `@fateironist/dsh-base` 的 conf 机制：`<datahome>/conf/conf.yml` 为唯一配置来源；行尾注释两档——`# volatile：`（保存即热更，不重挂）、`# 挂载期：`（改动重挂所在行），volatile 判定唯一依据是 schema 的 `.volatile()` 标记。


机制占用的 conf.yml 字段以 yml 代码块全例呈现（只列本机制字段，不抄全局）：

```yml
media:
  analyze:
    cache:
      enabled: true        # volatile：理解缓存开关
      retentionDays: 7     # volatile：缓存保留天数，过期滚删
    image:
      provider: host       # volatile：厂商枚举（host | aliyun）
      aliyun:
        enabled: false     # volatile：该槽开关
        model: ''          # volatile：模型名
        baseUrl: ''        # volatile：OpenAI 兼容端点
        apiKey: ''         # volatile：凭证（日志递归脱敏）
    audio:
      provider: host       # volatile：厂商枚举（形状同 image）
      aliyun: { enabled: false, model: '', baseUrl: '', apiKey: '' }  # volatile：形状同 image
    video:
      provider: host       # volatile：厂商枚举（形状同 image）
      aliyun: { enabled: false, model: '', baseUrl: '', apiKey: '' }  # volatile：形状同 image
  generate:
    caps:
      image: 20            # volatile：每日生成上限
      video: 3             # volatile：每日生成上限
      audio: 20            # volatile：每日生成上限
    audio:
      provider: aliyun     # volatile：厂商枚举（当前仅 aliyun）
      aliyun:
        enabled: false     # volatile：该槽开关
        model: 'qwen-audio-3.1-tts-plus'  # volatile：缺省厂商默认型号
        baseUrl: ''        # volatile：ws 合成端点（wss://...）
        enrollBaseUrl: ''  # volatile：HTTP 复刻端点（https://...）
        apiKey: ''         # volatile：凭证（日志递归脱敏）
        instruction: ''    # volatile：默认语气指令
        preprocess: true   # volatile：复刻前预处理参考音频（降噪/增强/规整）
        volumeNormalization: true  # volatile：复刻前参考音频音量归一化
        maxPromptAudioLength: 30   # volatile：参考音频最大使用秒数（上限）
        retentionDays: 7   # volatile：该类型产物清理策略（按日期滚动）
```

> 上述字段由本包 `seed/conf/conf.yml` 贡献；启动时各插件 seed/conf 先合并，再整份覆盖 conf.yml；`cordis.patch.yml` 只保留装配行。

---

> **修订记录**

谁、何时、改了哪个部分、一句概括。设计部分的修改只有用户能记。

- 2026-11-19 · AI · 实现同步节初版直写（文件结构 + media-impl.html 流程图 + 依赖 + 配置）· 闸口1 待拍板
- 2026-11-19 · AI · 闸口1 拍板通过，编码完成（16 源文件，typecheck + build 过）
- 2026-11-19 · AI · 闸口2 收敛检查（代码逻辑 2 偏差 / e2e 链路零偏差）+ 偏差处置：生成 model 默认值拍板保留 qwen-audio-3.1-tts-plus（配置节已同步）；产物 handle 时长改 mp3 帧头零依赖解析（新增 src/generate/mp3-duration.ts）；计数时机改产物落盘成功才 +1（设计节 line 31 原句「调用成功（实现返回产物）才 +1」需用户亲手对齐）；analyze 缓存 handle 的 input 改截断存储（≤96 字符原样，超出留前 64 + 长度）；caps 并发超卖暂不处理；缓存命中不触发 sweep 维持现状
- 2026-11-20 · AI · 闸口3 处置（e2e①绿 34 用例 / 单元测试绿 293 用例 / 行覆盖 98.91%）：修 3 个测试期发现的被测代码 bug——① sniff.ts 裸 url search()=-1 误砍尾字符；② aliyun-audio analyzeUrl format 剥查询串 + extnameOf 改 basename 感知（域名点段不再污染）；③ 音色重刻再败错误文案统一「重刻」（enrollAndWriteHandle 不内包 classify）。3 个 it.fails 回归锚已翻转正用例

- 2026-11-20 · AI · 配置节开头补「配置依赖 dsh-base conf 机制」声明与 volatile/挂载期 两档标注说明，字段标注本身不变
- 2026-11-21 · AI · 提示词种子补齐（用户拍板 v4 计划）：新增 media-analyze 系统提示词段——inject +systemPrompt、datahome.register 登记 seed、index.ts 注册 section（order 415，段名 media:media-analyze，正文 `$datahome/companion-bot/system/media-analyze.md` 懒读现改现生效；正文按新工具口径重写：单 input 入参无 type、嗅探、集中哈希缓存复用语义）；新增依赖 @deepseek-ai/dsh-system-prompt；单测 258/258、已 build
- 2026-11-21 · AI · 线上缺陷修复（用户报障）：create_voice 请求体补 `prefix` 字段（远端必填，缺则 400「prefix should not be empty」，句柄缺失时自愈重刻必败）——EnrollInput 增 prefix（取音色文件夹名 conf voice），请求体/协议注释/buildEnrollInput 同步；部署期用户已手工复刻并写回 handle.json 兜住线上，本修复让删句柄后的自动重刻恢复可用；单测断言体同步、258/258、typecheck 干净、已 build
- 2026-11-21 · AI · 线上缺陷修复②（用户报障，承上条 prefix 修复）：远端 create_voice 的 prefix 仅认字母数字（"should be english letter and number"，连字符被拒）——prefix 改由音色文件夹名剥除非字母数字（voice-ref → voiceref，与用户手工复刻值一致）；新增清洗单测用例；单测 259/259、typecheck 干净、已 build
- 2026-11-23 · AI · 用户授权格式润色设计节：media_analyze/media_generate 标题、`String`/`input`/路径/文件名等字面量补反引号，多余空格清理，内容主体未动
- 2026-11-24 · AI · 用户授权特例：设计节配置首次出现处补 volatile 标注（类型×厂商配置段「整行 volatile」、清理策略「volatile」、默认克隆音色配置「volatile」），内容主体未动
- 2026-11-26 · AI · 用户指令把插件配置迁入 `seed/conf/conf.yml`：`media.*` 全量默认值写入本包 seed/conf；`cordis.patch.yml` 只留装配行
- 2026-11-30 · AI · 用户设计改动同步：音色改为每次入参 voice 指定、删除 conf 默认音色——schema/seed conf 移除 voice，`media_generate` 增 voice 参数，AudioGenerateInput 增 voice，provider 七步自愈改用入参（中文文件夹名 prefix 用 v+8 位哈希兜底，≤10），产物 handle voice 记入参；seed 建 `media/generate/voice/tone/` 占位说明；测试 325/325、typecheck/build 过
- 2026-12-01 · AI · 用户设计改动同步（音色句柄/语言强制/参考参数）：新增 `src/generate/voice-asset.ts`；handle 必须手写 language/description/referencePrompt/referenceRate/referencePitch/referenceVolume，脚本只补 voiceId/targetModel/durationMs；`media_generate` 增必填 language 与 model 校验；provider 复刻带 language_hints/extra_input/max_prompt_audio_length，合成带 language_hints；conf 增 preprocess/volumeNormalization/maxPromptAudioLength；seed tone 补 handle 模板与 README；media-analyze 提示词同步；测试 331/331、typecheck/build 过
