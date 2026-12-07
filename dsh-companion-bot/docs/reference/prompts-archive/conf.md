> 已移出 seed，仅作备份；不再注入运行中的 Agent。

# 配置说明（companion-bot:conf 段）

改任何配置前先按本段对齐规则，再去动文件。

## 配置在哪

- **唯一真相**：`<datahome>/conf/conf.yml`（datahome 见 self-map 段）。
- 顶层六键：`base`（datahome/log）、`qqBot`（QQ 官方机器人）、`qqNapcat`（OneBot QQ）、`companionBot`（bot 本体）、`folotoyPassport`（硬件触点）、`media`（媒体）。
- 缺键、缺段都有默认值兜底；写了的键赢，没写的键用默认。

## 生效时机

- **保存即热更（volatile）**：
  - `base.log` 整段。
  - `qqBot`：localize、whitelist、gate 整段。
  - `qqNapcat`：wsEngine.{wsToken, httpToken, localize, whitelist}、apiEngine.{token, queue, risk, timeout}。
  - `companionBot`：subscription.{buffer, model}、agent-base.permission、system-injection.system（已有段的 file/正文实时；增删段、改 name/order 需重挂）。
  - `folotoyPassport`：wsServer.token、req.timeoutMs、localize.retentionDays。
  - `media` 整行。
  - 底层是内置目录监听，不依赖宿主 hmr。
- **挂载期（改动需重挂对应行才生效）**：`qqBot.{appId, appSecret}`、`qqNapcat.wsEngine.{wsUrl, httpUrl}`、`qqNapcat.apiEngine.httpUrl`、`folotoyPassport.wsServer.{host, port}`、`companionBot.subscription.{preset, sessionId}`、`base.datahome.seed`。

## 读取与回退

- 逐键合并，不是整段替换；数组整体替换（不逐项合并）。
- 改坏不脆断：整文件解析失败 → 回退默认值照常启动；某段非法 → 只跳过该段、旧值保住，修正后保存即重试。
- 删某个键 = 还原默认值；改回去的正确姿势是删掉那个键，不用记原值。

## 各段索引

| 要调什么 | 位置 |
|---|---|
| QQ 官方机器人连接 | qqBot.{appId, appSecret} |
| QQ 官方机器人白名单 / @门槛 | qqBot.whitelist.{private,group}、qqBot.gate.* |
| NapCat 连接地址 / token | qqNapcat.wsEngine.{wsUrl,wsToken,httpUrl,httpToken}、qqNapcat.apiEngine.{httpUrl,token} |
| NapCat 白名单（空=全允许） / 本地化 | qqNapcat.wsEngine.{whitelist,localize} |
| NapCat 出站队列/延迟/超时 | qqNapcat.apiEngine.{queue.capacity, risk.*, timeout.budgetMs} |
| 唤醒用哪个预设 / 固定哪个会话 | companionBot.subscription.{preset,sessionId} |
| 攒批缓冲 / 新建 agent 的模型 | companionBot.subscription.buffer.*、subscription.model.*（双空=跟随宿主默认） |
| 权限钉扎 | companionBot.agent-base.permission.{approval,sandbox} |
| 提示词清单（增删段、调顺序） | companionBot.system-injection.system[]（name/order/file） |
| FoloToy WS 监听 / token / 超时 / 本地保留 | folotoyPassport.wsServer.{host,port,token}、req.timeoutMs、localize.retentionDays |
| 媒体解析模型 / 生成 / 缓存 / 日限额 | media.analyze.{image,audio,video}.{provider,aliyun.*}、media.analyze.cache.*、media.generate.{caps.*, audio.aliyun.*} |
| 日志输出 | base.log.outputs[] |
| seed 落盘规则 | base.datahome.seed.{rule,policy,rules[]} |
