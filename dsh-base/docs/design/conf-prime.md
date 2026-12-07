# conf-prime

状态：v0.3.5（2026-11-15）设计节坑点移至实现同步末节 · `spec` 权威制原始文档；实现与本文不符时回改本文或修正实现。

---

> **设计（用户专属）**

> **红线规则**：本节仅且只能由用户维护，AI 不得做任何修改——包括改错别字、补条目、调措辞。AI 发现本节有误或需变更，只能向用户报告、由用户亲手修改。违反此规则，本文档失效。

1. 配置文件
   - `<datahome>/conf/conf.yml` 是最高优先级配置，覆盖其他一切配置，对于自定义配置，它是唯一配置文件来源，`cordis.patch.yml` 只留装配图纸（行声明、`preset plugins` 结构）。
   - 读取时以键值为单位，`conf.yml` 里写了则用其内部的，即使值非法（log 报错，然后使用默认值）。
   - 其他插件可以在 `seed/conf/conf.yml` 配置自己的专属配置项，然后 `seed/conf/` 下的所有文件 seed 播种规则 rule 为 `overwrite`，policy 为 merge，合并后为 `seed/conf/` 下仅有一个 conf.yml。
2. 配置类型
   - `volatile` 字段：运行期现读——保存即对下一次使用生效，插件不重挂。
   - 非 `volatile` 字段：开机定稿——改动重启后生效，运行期读取不感知变更。
3. 机制
   - 依赖 dsh 内部 schema 机制，所有插件通过 schema 声明配置及其默认值。然后 base 暴露 conf service，其他插件在 `apply` 里注册 schema；`ready` 触发后 base 统一 resolve 配置，并通过 `conf.whenReady()` 通知其他插件。其他插件在 `ready` 里 `await conf.whenReady()` 再读配置，就不赌 `ready` 的事件监听顺序。
   - 通过 Node `fs` 监听 `conf.yml` 文件，不依赖 `hmr`（官方主要是为开发、测试提供的机制）。然后通过监听修改的钩子，去修改 `volatile` 活引用。其监听支持任意深度的配置。
4. 对外方法
   - `volatile.ts` 对外提供 `read`（读，`volatile`/非 `volatile`）、`writeVolatile`。
   - `boot.ts` 负责初始化，`ready` 后才读取 `conf.yml` 写入初始值，然后通过 `conf.whenReady()` 通知其他插件配置读取完成。
   - `watch.ts` 被 `boot.ts` 在读取 `conf.yml` 后、`conf.whenReady()` 前调用，负责通过 Node `fs` 监听 `conf.yml`。在文件事件中 100ms 去抖，然后全量重读 `conf.yml` 逐段应用——`volatile` 段 `writeLive` 热提交、非 `volatile` 段 diff 报警不动。
5. 异常策略
   - `conf.yml` 解析失败：`error` 日志 + 回退纯 `cordis` 值，插件照常启动，不脆断。
   - 段级校验失败：该段跳过、旧值保住，其他段照常处理。
   - 内置目录监听出错：只告警不退出，开机定稿仍有效，热更暂停至下次重挂。
6. 配置规范
   - 配置项全名规范为 `插件名.机制名.配置名...` 点号路径、深度不限，机制名与设计文档名对齐，小驼峰，全名即 yml 树位置。
   - 对于数组类型的配置，若需 volatile 则仅需对该数组配置项标记为 volatile，其内部任意修改则可以触发整个数组的更新。


---

> **实现同步（AI 可维护）**

本节是「设计」编译成代码的结果。写本节前先读「设计」，只同步、不扩 scope。

> 详细实现同步（文件结构、方法流程图）见 [`reference/html/conf-impl.html`](./reference/html/conf-impl.html)。

经 2026-11-19 实机测试后，当前代码的关键同步点如下：

1. 生命周期：base 插件的 `apply` 先实例化 `DataHome`、`Conf`、`Log` 三个 Service，随后通过 `ctx.effect()` 注册一个 `setImmediate` 延迟启动任务。延迟是为了让同批加载的其他插件在 `Conf.start()` 处理注册前完成 `ctx.conf.register()`。
2. 启动顺序：`datahome.start()` → `conf.start()` → `log.start()` → `conf.ready()`。`conf.ready()` 显式解析 `conf.whenReady()` 的 Promise，确保日志导出器先挂载、其他插件再读到就绪信号。
3. `Log.start()` 同步挂载 `ctx.logger.exporter()`，每条日志触发时再 `readLive(base.log)` 读取当前配置；这样既能捕捉启动期日志，也能天然支持 `log` 段热更。
4. 插件读取 `volatile` 段时，必须调用 `readLive(ref)` 解包活引用（例如 `readLive(ctx.conf.get('driver').runtime).message`），直接访问 `ref.message` 得到的是 `undefined`。
5. `conf.yml` 首次不存在时由 `src/conf/boot.ts` 写入；已存在时只补缺失行键，不会删除用户新增的键。
6. `seed/conf/` 合并发生在 `conf.start()` 之前：`datahome.start()` 先按层1 `policy: merge` 合并多个 seed 的同名 YAML（映射递归、数组前者优先/后者去重追加），再按层2 `rule: overwrite` 落盘——每次启动用合并结果整份覆盖 `conf.yml`；随后 conf 才读取。默认配置稳定前的临时口径：新插件配置项每次启动都会进入现有 profile，用户对 conf.yml 的改动重启即失效。各插件 conf 行配置由各自 `seed/conf/conf.yml` 贡献（base 自身也有一份），`cordis.patch.yml` 只保留装配行；合并后的 conf.yml 即全量配置。旧 `base.seed` 不再读取。

---

> **依赖**

1. 插件与机制（核心依赖，重要性优先）：
   - `@deepseek-ai/cordis`：`Service` / `Context` / `ctx.logger`。
   - `@deepseek-ai/schemastery`：schema 定义、校验、`.volatile()` 标记。
   - `yaml`：conf.yml 解析与生成。
   - Node.js `>=24.9.0`：DSH 引擎的硬性要求，低版本会报 `Unsupported engine` 警告。
   - Node `node:fs` / `node:path`：文件读写、目录监听。
2. 文件级依赖（实现内部，次要）：
   - `src/data-home.ts` DataHome service：conf 需要它提供 `$datahome` 路径。
   - `src/log.ts` moduleLog：conf 内部打结构化日志。
   - `src/schema.ts`：base 行 schema 定义。
3. 位置例外：
   - `$datahome/conf/conf.yml`：conf 唯一自定义配置来源。
   - 其他插件通过 `__dirname + '/seed'` 等注册的种子源目录（对 conf 是间接位置，conf 不直接读取）。

---

> **配置**
本机制配置由 base 自身 conf 机制承载：`<datahome>/conf/conf.yml` 为唯一配置来源；行尾注释两档——`# volatile：`（保存即热更，不重挂）、`# 挂载期：`（改动重挂所在行），volatile 判定唯一依据是 schema 的 `.volatile()` 标记。


机制占用的 conf.yml 字段以 yml 代码块全例呈现（只列本机制字段，不抄全局）：

```yml
base:                              # 挂载期：base 行键，由 conf 统一管理
  datahome:                        # 挂载期：datahome 机制段（全名 base.datahome.*）
    seed:                          # 挂载期：种子规则
      rule: create-if-not-absent   # 挂载期：层2默认落盘策略
      policy: merge                # 挂载期：层1默认预合并策略
      rules:
        - path: 'conf/'            # 挂载期：seed/conf/ 下的文件
          rule: overwrite          # 挂载期：每次启动用合并结果覆盖 conf.yml
          policy: merge            # 挂载期：多个插件同名文件先合并
  log:                             # volatile：日志输出配置，保存即热更
    outputs:                       # volatile：输出规则列表
      - path: ''                   # volatile：logger 名匹配路径；空字符串兜底；可省略，schema 默认 ''
        level: INFO                # volatile：该输出级别
        outputType: file           # volatile：输出类型，当前仅 file；可省略，默认 file
        file: 'base.jsonl'         # volatile：相对 $datahome/logs/ 的文件基名
        maxSize: 10MB              # volatile：单文件上限；可省略，默认 10MB
        retentionPeriod: 7d        # volatile：日志保留天数；可省略，默认 7d
napcat:                            # 挂载期：其他插件注册的行键示例
  # 具体字段由各插件 schema 定义
```

> 本文件中每个行键的默认值由对应插件的 `seed/conf/conf.yml` 贡献；启动时各 seed/conf 先按层1合并，再整份覆盖本文件。

---

> **修订记录**

谁、何时、改了哪个部分、一句概括。设计部分的修改只有用户能记。

1. 2026-11-19 AI：实机测试后补充实现同步关键同步点，标注 Node >=24.9.0 要求、`path` 默认值、volatile 读取必须用 `readLive`。
2. 2026-11-19 AI：补充「实现同步」「依赖」「配置」三节，按新模板同步代码。
3. 2026-11-19 AI：将实现同步的 HTML 流程图迁到 `design/reference/conf-impl.html`，prime 文档改为引用。
4. 2026-11-20 AI：依赖节格式改为「插件与机制优先、文件级依赖殿后」，条目内容不变。
5. 2026-11-20 AI：配置节开头补「配置依赖 dsh-base conf 机制」声明与 volatile/挂载期 两档标注说明，字段标注本身不变。
6. 2026-11-20 AI：用户指令对齐 prime-structure 规范——实现同步 HTML 迁入 reference/html/ 子目录，文档引用链接同步更新。
7. 2026-11-20 AI：用户指令配置项全名化——seed 归入 datahome 机制段（base.datahome.seed），配置节改全例树；schema/data-home 读取路径同步。
8. 2026-11-23 AI：用户授权格式润色设计节——`插件名.机制名.配置名` 路径模板补反引号，内容主体未动。
9. 2026-11-26 AI：用户更新设计明确 `seed/conf/` 的 `rule` 与 `policy` 均为 merge 后，同步「实现同步」第 6 条与配置示例：seed/conf 在 conf.start 之前先做层1预合并、再与现有 conf.yml 层2合并；旧 `base.seed` 不再读取。
10. 2026-11-26 AI：用户把 `seed/conf/` 改为层1 `policy: merge`、层2 `rule: create-if-not-absent` 后，同步实现同步第 6 条与配置示例：目标 conf.yml 存在时 seed/conf 整份跳过，仅首次安装写入。
11. 2026-11-26 AI：用户把 `seed/conf/` 层2 `rule` 改为 `overwrite` 后，同步实现同步第 6 条与配置示例：每次启动用合并结果覆盖 conf.yml，用户改动重启即失效（默认配置稳定前的临时口径）；dsh-base 单测 38/38、typecheck、build 通过。
12. 2026-11-26 AI：用户指令把各插件配置迁入各自 `seed/conf/conf.yml` 后，同步实现同步第 6 条与配置节：每个行键默认值由对应插件 seed/conf 贡献，`cordis.patch.yml` 只留装配行，合并结果即全量 conf.yml；dsh-base 单测 38/38、typecheck、build 通过。
