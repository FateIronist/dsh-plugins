# datahome-prime

状态：v0.3.5（2026-11-15）设计节坑点移至实现同步末节 · `spec` 权威制原始文档；实现与本文不符时回改本文或修正实现。

---

> **设计（用户专属）**

> **红线规则**：本节仅且只能由用户维护，AI 不得做任何修改——包括改错别字、补条目、调措辞。AI 发现本节有误或需变更，只能向用户报告、由用户亲手修改。违反此规则，本文档失效。


1. `$datahome` 定义与定位
   - 插件运行时有诸多需要读取、动态修改、存储的数据，需要一个数据目录，称为 `$datahome`，下文以 `$datahome` 指代其实际所在位置。
   - `$datahome` 根直接复用 DSH 官方工具包 `@deepseek-ai/dsh-home-paths` 的 `resolveDshHome()`，降级链：`$DSH_HOME` 环境变量 > `~/.dsh`（默认）。
   - `$datahome` = `resolveDshHome()` 结果下的 `/data/fateironist-dsh/` 子目录，即默认 `~/.dsh/data/fateironist-dsh/`。
2. 种子树
   - 项目内 `seed/` 目录作为种子文件夹；seed 基础路径为 `$datahome`，即若 `seed/conf/conf.yml` 则启动时会复制到路径 `~/.dsh/data/fateironist-dsh/conf/conf.yml` 下。
   - 其复制规则可以配置（非 volatile）：
     - `path` 路径匹配，默认存在一个全局的配置，`path` 为 `/`，若一个文件被多个 `path` 匹配到则动态计算各自匹配到多少文件，以最具体路径优先级最高，应用它的规则；
     - `rule` seed 到 $datahome 下的复制规则，枚举 `create-if-not-absent` / `overwrite`  / `replace-with-backup`，默认 `create-if-not-absent`。`replace-with-backup` 时，先将原文备份在 `$datahome/backup/pending/同样的路径` 下，然后新建新文件。若 pending 已经存在，即上一次未合并则记录日志并跳过。（文档写在此处略微越界：system 提示词需要提醒 Agent 去检查 pending 目录在不在，若存咋则进行合并，需要用户决定的则询问用户（不能用 Ask 工具，因为是后台跑的，需要通过 touchpoint 询问用户），合并完成后需要删除 pending 目录）
     - `policy` 多个插件 seed 路径下存在同路径同文件的合并规则，枚举 `use-first`、`use-end`、`merge`，默认 `merge`， `merge`当前仅支持 yml 的配置项合并（数组是合并，单键冲突时后面丢弃，保留前面的），其他文件不支持。
3. 挂载时初始化流程
   - 插件一旦加载，在 `apply` 首步检查 `$datahome` 是否存在且层级完整，否则建立（无条件 `mkdir -p`，先于一切播种）。对于首次加载，即 `<datahome>/conf/conf.yml` 不存在时，将 seed 注册的文件全部播种到 `$datahome` 下，若存在则自己读取 `<datahome>/conf/conf.yml` 的配置进行播种，不依赖 conf 机制，而是自己直接解析。
   - 随后检查 `$datahome` 下各文件是否存在，按命中策略执行播种。
4. 语义细节
   - 挂载期生效：播种仅发生在插件挂载时；seed 配置为挂载期配置，改动重挂该行后在下次播种生效，无运行时热更触发点。
   - 种子缺失容错：种子子树中不存在的路径直接跳过，不报错。
5. 对其他插件提供 service，配置留在本插件，每个插件在 `apply` 里用 `datahome.register(__dirname + '/seed')` 把种子目录注册给   base；base 启动时按 conf 规则统一把这些种子树应用到 `$datahome`。

---

> **实现同步（AI 可维护）**

本节是「设计」编译成代码的结果。写本节前先读「设计」，只同步、不扩 scope。

> 详细实现同步（文件结构、方法流程图）见 [`reference/html/datahome-impl.html`](./reference/html/datahome-impl.html)。

经 2026-11-19 实机测试后，当前代码的关键同步点如下：

1. `DataHome` Service 在 `apply` 中即被实例化，但真正的目录创建与播种推迟到 base 插件的 `setImmediate` 启动任务里执行，确保所有插件的 `ctx.datahome.register(seedDir)` 先注册完毕。
2. 播种配置读取 `$datahome/conf/conf.yml` 的 `base.datahome.seed`，新结构 `{ rule, policy, rules[] }`：`rule` 为层2默认落盘策略（缺省 `create-if-not-absent`），`policy` 为层1默认预合并策略（缺省 `merge`），`rules[]` 可分别覆盖两项。文件不存在时用 `DEFAULT_SEED`（含 `conf/` rule `overwrite`、policy `merge`）。路径匹配按“匹配文件数最少的规则最具体”，两层各自独立解析。
3. 层1（seed 内合并）：`collectSeedGroups` 按 `datahome.register` 顺序收集同名文件；`policy` 取 `use-first` / `use-end` / `merge`。`merge` 仅支持 YAML：映射递归合并、标量冲突保留先注册者、数组按“前者优先，后者按 name/值去重追加”；非 YAML 降级 `use-first` 并打 error；结果是一份虚拟 seed。
4. 层2（seed → datahome）：`rule` 取 `create-if-not-absent` / `overwrite` / `replace-with-backup`；不支持 `merge`（层2不做 YAML 合并）。`create-if-not-absent` 用 `wx` 写入，`EEXIST` 静默跳过。`replace-with-backup`：目标存在时先复制到 `$datahome/backup/pending/<相对路径>`，再写新 seed；pending 已存在则跳过本次更新并记 warn，等 Agent 合并；目标不存在直接写。状态文件 `$datahome/backup/seed-state.json` 记录上次 seed 的 sha256：seed hash 未变时不动用户文件；发生变化且当前文件与 seed 不同才备份/写入。
5. 启动顺序：`datahome.start()` 先于 `conf.start()`。`seed/conf/` 默认层1 `policy: merge`（多个插件先合成一份 conf），层2 `rule: replace-with-backup`（seed 变化时旧 conf.yml 进 pending，再写合并结果）；pending 未处理时跳过后续更新。提示词目录 `companion-bot/system/` 由 base `seed/conf/conf.yml` 配置为 `replace-with-backup`：更新时旧文进 `$datahome/backup/pending/`，由 companion-bot 的 `seed-updates` 提示词提醒 Agent 合并，合并后删除 pending。各插件 conf 行配置由各自 `seed/conf/conf.yml` 贡献（base 自身也有一份，含 seed 规则与 log 输出），`cordis.patch.yml` 只保留装配行；合并结果即全量 conf.yml。旧 `base.seed` 不再读取；覆盖写入会整份替换 conf.yml，未被 seed 贡献的键不再保留。

---

> **依赖**

1. 插件与机制（核心依赖，重要性优先）：
   - `@deepseek-ai/dsh-home-paths`：resolveDshHome，定位 $datahome 根目录。
   - `@deepseek-ai/cordis`：`Service` / `Context`。
   - `yaml`：读取 `$datahome/conf/conf.yml` 里的 seed 配置。
   - Node.js `>=24.9.0`：DSH 引擎硬性要求。
   - Node `node:fs` / `node:path`：目录创建、文件复制、递归遍历。
2. 文件级依赖（实现内部，次要）：
   - `src/log.ts` moduleLog：播种过程打 info/debug/error 日志。
   - `src/schema.ts` seedSchema：校验 seed 配置。
3. 位置例外：
   - 源位置：各插件通过 `datahome.register(__dirname + '/seed')` 提供的 `seed/` 目录。
   - 目标位置：`$datahome` 根目录。
   - 规则位置：`$datahome/conf/conf.yml` 中 `base.datahome.seed` 字段。

---

> **配置**
本机制配置由 base 自身 conf 机制承载：`<datahome>/conf/conf.yml` 为唯一配置来源；行尾注释两档——`# volatile：`（保存即热更，不重挂）、`# 挂载期：`（改动重挂所在行），volatile 判定唯一依据是 schema 的 `.volatile()` 标记。


机制占用的 conf.yml 字段以 yml 代码块全例呈现（只列本机制字段，不抄全局）：

```yml
base:
  datahome:                          # 挂载期：datahome 机制段（全名 base.datahome.*）
    seed:                            # 挂载期：种子规则，仅挂载时读取一次
      rule: create-if-not-absent     # 挂载期：层2默认落盘策略
      policy: merge                  # 挂载期：层1默认预合并策略
      rules:                         # 挂载期：匹配规则列表
        - path: 'conf/'              # 挂载期：命中 conf/ 目录下全部文件
          rule: replace-with-backup  # 挂载期：旧 conf.yml 进 pending，再写合并结果
          policy: merge              # 挂载期：层1先跨插件合并同名文件
        - path: 'companion-bot/system/' # 挂载期：提示词正文种子
          rule: replace-with-backup # 挂载期：旧文备份到 backup/pending，新 seed 写入，等 Agent 合并
          policy: merge
```

> 上述 base 配置与各插件行配置都由各自插件的 `seed/conf/conf.yml` 贡献；启动时先合并，再整份覆盖 `$datahome/conf/conf.yml`。

---

> **修订记录**

谁、何时、改了哪个部分、一句概括。设计部分的修改只有用户能记。

1. 2026-11-19 AI：实机测试后补充实现同步关键同步点，标注 Node >=24.9.0 要求。
2. 2026-11-19 AI：补充「实现同步」「依赖」「配置」三节，按新模板同步代码。
3. 2026-11-19 AI：将实现同步的 HTML 流程图迁到 `design/reference/datahome-impl.html`，prime 文档改为引用。
4. 2026-11-20 AI：依赖节格式改为「插件与机制优先、文件级依赖殿后」，条目内容不变。
5. 2026-11-20 AI：配置节开头补「配置依赖 dsh-base conf 机制」声明与 volatile/挂载期 两档标注说明，字段标注本身不变。
6. 2026-11-20 AI：用户指令对齐 prime-structure 规范——实现同步 HTML 迁入 reference/html/ 子目录，文档引用链接同步更新。
7. 2026-11-20 AI：用户指令配置项全名化——seed 归入 datahome 机制段（base.datahome.seed），配置节改全例树；schema/data-home 读取路径同步。
8. 2026-11-23 AI：用户授权格式润色设计节——`$datahome`/`path`/`rule` 等字面量补反引号，内容主体未动。
9. 2026-11-24 AI（用户授权特例）：设计节 seed 复制规则首次出现处补「（非 volatile）」标注，内容主体未动。
10. 2026-11-26 AI：用户更新设计新增层1 `policy` / 层2 `rule` 两套 seed 规则后，同步「实现同步」与配置示例：层1 `use-first`/`use-end`/`merge`，层2 `create-if-not-absent`/`overwrite`/`merge`；`merge` 仅支持 YAML，非 YAML 降级并记 error；读取路径统一 `base.datahome.seed`，旧 `base.seed` 不再读取。代码、schema、cordis.patch、单测 34/34、build 已同步。
11. 2026-11-26 AI：用户明确数组也要合并后，补 YAML 数组语义——层1 前者优先、后者按 name/值去重追加；层2 现有数组优先、seed 去重追加；新增数组单测 2 例，单测 37/37、typecheck 干净、已 build。
12. 2026-11-26 AI：用户把 `seed/conf/` 默认规则改为层1 `policy: merge`、层2 `rule: create-if-not-absent` 后，同步 `DEFAULT_SEED`、`cordis.patch.yml`、实现同步与配置示例：目标 conf.yml 已存在时 seed/conf 整份跳过，仅首次安装写入。
13. 2026-11-26 AI：用户把 `seed/conf/` 层2 `rule` 改为 `overwrite` 后，同步 `DEFAULT_SEED`、`cordis.patch.yml`、实现同步第 2/5 条与配置示例：每次启动用层1合并结果整份覆盖 conf.yml，用户改动重启即失效（默认配置稳定前的临时口径）；新增默认规则单测，单测 38/38、typecheck、build 通过。
14. 2026-11-26 AI：用户指令把各插件配置迁入各自 `seed/conf/conf.yml` 后，dsh-base 补 `seed` 目录注册并新增 `seed/conf/conf.yml`（`base.datahome.seed` + `base.log`），`cordis.patch.yml` 只留行声明；实现同步第 5 条与配置节同步；跨插件 seed 合并探针验证 6 个插件段与 7 条 system-injection 均正确合并，单测 38/38、typecheck、build 通过。
15. 2026-11-27 AI：用户在设计节新增 `replace-with-backup` 并指定 pending 合并后，同步 schema/`applyMergedSeeds`（旧文备份到 `$datahome/backup/pending/<rel>`，pending 已存在则跳过并 warn，目标不存在直接写）、base `seed/conf` 的 `companion-bot/system/` 规则、实现同步第 4/5 条与配置示例；新增 `backup/seed-state.json` hash 状态避免每次启动重复备份；新增单测，dsh-base 测试/typecheck/build 通过。
16. 2026-11-28 AI：用户删掉层2 `rule: merge` 后，schema/`applyMergedSeeds` 移除 merge 分支、非 YAML 降级与 `fillMissingYaml`，层1 `policy: merge` 保留；单测 38/38、typecheck、build 通过。
