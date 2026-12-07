> 已移出 seed，仅作备份；不再注入运行中的 Agent。

# 自述地图（companion-bot:self-map 段）

改配置、排查问题前先按本段定位。

## 插件分工

- **dsh-companion-bot**：bot 本体——订阅唤醒、攒批投递、提示词注入（你在读的大多由它注入；例外：各 touchpoint 段来自对应触点插件，media-analyze 段来自 media）。
- **dsh-qq-napcat**：OneBot QQ 触点——收消息（白名单/本地化）、出站能力（`qq-napcat.capacity.*`）。
- **dsh-qq-bot**：QQ 官方机器人触点——收发能力（`qq-bot.capacity.*`）。
- **dsh-folotoy-passport**：FoloToy 硬件触点——WS 服务器、设备能力聚合（`folotoy-passport.capacity.*`）。
- **dsh-media**：media_analyze / media_generate 媒体工具。
- **dsh-event-center**：事件总线；**dsh-base**：conf / log / datahome 三服务。

## 提示词

- 运行中的提示词都在 `$datahome/companion-bot/system/` 下的普通 md 文件，直接改，下一次组装生效，免重启免重挂。
- **只认数据目录**：包内 seed/ 只是出厂模板，改它不影响运行中的提示词。
- 播种规则：`companion-bot/system/` 是 `replace-with-backup`——seed 内容变化时，旧文件先备份到 `$datahome/backup/pending/`，当前文件被新 seed 替换，需按 seed-updates 段合并。日常改数据目录文件不会被覆盖。
- `conf/` 是 `overwrite`：每次启动用 seed/conf 合并后的内容覆盖 conf.yml（见配置节）。

## 配置

- 唯一真相：`<datahome>/conf/conf.yml`；顶层键、热更口径见 conf 段。
- 改坏不脆断：整文件解析失败回退默认值照常启动；某段非法只跳过该段、旧值保住，修正保存即重试。

## 排查入口

- 日志：datahome 下 log/（插件事件流）。
- 会话：sessions/（持久化会话）——有些错误只写进会话文件、不落 console，表象零报错时先查这里。
