# log-prime

状态：v0.3.5（2026-11-15）设计节坑点移至实现同步末节 · `spec` 权威制原始文档；实现与本文不符时回改本文或修正实现。

---

> **设计（用户专属）**

> **红线规则**：本节仅且只能由用户维护，AI 不得做任何修改——包括改错别字、补条目、调措辞。AI 发现本节有误或需变更，只能向用户报告、由用户亲手修改。违反此规则，本文档失效。

1. 基础
   - 此处复用 DSH 原生 log 体系（`ctx.logger`）。
   - 配置如下：

```yml
log:                              # 根/agent 两行共用同一形状
  outputs:                        # volatile：额外文件输出清单
    - path: 'src/'                # volatile：TS 源路径前缀（log4j logger 语义），命中即路由到此输出
      level: INFO                 # volatile：该输出级别
      outputType: file                  # volatile：输出目的地类型（当前仅 file）
      file: '/root'                    # volatile：该输出日志文件路径（相对 $datahome），仅路径，其下文件由脚本根据特定规则生成，一般每天生成一个日志文件
      maxSize: 10MB                # volatile：单个日志文件最大大小
      retentionPeriod: 7d           # volatile：日志文件滚动日期
```

   - 这里默认存在如上的根日志配置。
2. 机制
   - `path` 为路径匹配，可以是一个目录（其下所有类），也可以是一个文件的精确路径，根据 logger 名称匹配，比如 `agent.api.call` 能命中 `agent/api/call` 或 `agent/` 等等。若多条 output 规则命中同一个文件，则**每个命中的输出各自记录**——各按自己的 level 过滤、写入各自的目的地。
   - `level`：ERROR（内部失败）/ WARN（外部拒绝与异常）/ INFO（常规结果）/ DEBUG（参数与细节）；默认等级 INFO。
   - `outputType` 为输出类型，目前默认 file，也仅有 file，未来可能会拓展 `stdout`、tcp 等。
   - `file` 文件输出路径，相对 `$datahome/logs/`，可以多级目录比如 `agent/api/`，不存在则新建；这里 `$datahome` 使用 conf 对外暴露的方法进行实时解析获取；其下会根据以日期命名，每天生成一个日志文件；
   - `maxSize` 单个日志文件的最大尺寸，超出则截断文件头部，给后部分留出空间，一般每次截断 1/5 的头部。
   - `retentionPeriod` 最多保留几天的日志文件，超出则删除最旧的。
3. 安全与运维
   - 脱敏：任何级别递归脱敏 token、Authorization、Cookie、密码；所有级别共用 4KB 单字符串上限（超长截断 + 省略标注），DEBUG 的原始参数与响应同样适用。
4. 其他外部插件不需要导入本机制 servce，但是需要配置依赖本插件，在 `cordis.patch.yml` 里声明装配依赖，因为 log 本质是对 dsh 内置 log 机制的配置。

---

> **实现同步（AI 可维护）**

本节是「设计」编译成代码的结果。写本节前先读「设计」，只同步、不扩 scope。

> 详细实现同步（文件结构、方法流程图）见 [`reference/html/log-impl.html`](./reference/html/log-impl.html)。

经 2026-11-19 实机测试后，当前代码的关键同步点如下：

1. `Log.start()` 同步挂载 `ctx.logger.exporter()`，不依赖 `await conf.whenReady()`。每条日志进入导出器时，再实时 `readLive(base.log)` 读取当前输出规则，因此 `log.outputs` 热更后立即生效。
2. `path` 为空字符串（或省略，schema 默认 `''`）时作为兜底规则：所有未命中其他路径规则的 logger 都会写到该输出。
3. 文件写入按日切分：`file` 基名后追加 `YYYY-MM-DD`，位于 `$datahome/logs/` 下。单文件超过 `maxSize` 时截断头部约 1/5 内容；超过 `retentionPeriod` 的历史文件自动删除。
4. 敏感字段（token、Authorization、Cookie、password 等）在序列化前递归脱敏；字符串超长按 4KB 截断。

---

> **依赖**

1. 插件与机制（核心依赖，重要性优先）：
   - `@deepseek-ai/cordis`：`Service` / `Context` / `LoggerType` / `Message` / `ctx.logger.exporter`。
   - `@deepseek-ai/schemastery`：log schema。
   - Node.js `>=24.9.0`：DSH 引擎硬性要求。
   - Node `node:fs` / `node:fs/promises`：日志文件写入、截断、清理。
2. 文件级依赖（实现内部，次要）：
   - `src/conf.ts` Conf service：读取 base.log 配置。
   - `src/conf/volatile.ts` readLive：运行时读取活引用。
   - `src/data-home.ts` DataHome service：解析 $datahome 路径。
   - `src/schema.ts` logSchema：校验配置。
3. 位置例外：
   - 配置文件：`base.log` 字段来自 `$datahome/conf/conf.yml`。
   - 输出位置：`$datahome/logs/` 下按日文件。

---

> **配置**
本机制配置由 base 自身 conf 机制承载：`<datahome>/conf/conf.yml` 为唯一配置来源；行尾注释两档——`# volatile：`（保存即热更，不重挂）、`# 挂载期：`（改动重挂所在行），volatile 判定唯一依据是 schema 的 `.volatile()` 标记。


机制占用的 conf.yml 字段以 yml 代码块全例呈现（只列本机制字段，不抄全局）：

```yml
base:
  log:                              # volatile：日志配置，保存即热更
    outputs:                        # volatile：输出规则列表
      - path: ''                    # volatile：logger 名匹配路径；空字符串兜底；可省略，默认 ''
        level: INFO                 # volatile：该输出级别
        outputType: file            # volatile：输出类型，当前仅 file；可省略，默认 file
        file: 'base.jsonl'          # volatile：相对 $datahome/logs/ 的文件基名
        maxSize: 10MB               # volatile：单文件上限；可省略，默认 10MB
        retentionPeriod: 7d         # volatile：日志保留天数；可省略，默认 7d
      - path: 'agent/'              # volatile：目录前缀，命中 agent 下所有 logger
        level: DEBUG                # volatile：该输出级别
        outputType: file            # volatile：输出类型
        file: 'agent/all.jsonl'     # volatile：相对 $datahome/logs/ 的文件基名
        maxSize: 10MB               # volatile：单文件上限
        retentionPeriod: 7d         # volatile：日志保留天数
```

---

> **修订记录**

谁、何时、改了哪个部分、一句概括。设计部分的修改只有用户能记。

1. 2026-11-19 AI：实机测试后补充实现同步关键同步点，标注 Node >=24.9.0 要求、`path` 默认值、空字符串兜底语义。
2. 2026-11-19 AI：补充「实现同步」「依赖」「配置」三节，按新模板同步代码。
3. 2026-11-19 AI：将实现同步的 HTML 流程图迁到 `design/reference/log-impl.html`，prime 文档改为引用。
4. 2026-11-20 AI：依赖节格式改为「插件与机制优先、文件级依赖殿后」，条目内容不变。
5. 2026-11-20 AI：配置节开头补「配置依赖 dsh-base conf 机制」声明与 volatile/挂载期 两档标注说明，字段标注本身不变。
6. 2026-11-20 AI：用户指令对齐 prime-structure 规范——实现同步 HTML 迁入 reference/html/ 子目录，文档引用链接同步更新。
7. 2026-11-23 AI：用户授权格式润色设计节——path/level/outputType/file/maxSize/retentionPeriod 配置键补反引号，内容主体未动。
