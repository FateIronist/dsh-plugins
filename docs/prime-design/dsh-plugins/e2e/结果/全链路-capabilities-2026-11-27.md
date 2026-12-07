# 全链路 capabilities e2e（2026-11-27）

装配：pnpm profile `full-run/profiles/full-e2e`，所有自研插件以 tgz 安装（base / event-center / companion-bot / qq-bot / qq-napcat / folotoy-passport / media / driver）；官方 host base 由 `@deepseek-ai/dsh-base` bundle 提供。驱动包在 profile 内启动假 NapCat（HTTP+WS :3000）与假 FoloToy 硬件（WS :47213），通过 event-center 的 `interact` 调各触点能力。

结果：13/13 PASS（`~/Desktop/dsh/tmp/full-e2e/results.json`）。

| # | 用例 | 结果 | 证据 |
|---|---|---|---|
| 1 | 假 NapCat 起 HTTP+WS | PASS | :3000 |
| 2 | 假 FoloToy 硬件连上 ws-server | PASS | :47213 |
| 3 | `qq-bot.capacity.list` 发现发送能力 | PASS | `qq-bot.capacity.act.chat.send` |
| 4 | `qq-napcat.capacity.list` 六域目录 | PASS | msg/group/friend/media/file/account |
| 5 | `qq-napcat.capacity.act.get_login_info` 经假 NapCat HTTP 往返 | PASS | `{ok:true,data:{user_id:10086}}` |
| 6 | `folotoy-passport.capacity.list` 聚合硬件 events.list + devices.list | PASS | e2e.echo/e2e.big/e2e.file/devices.list |
| 7 | folotoy 单帧 action 往返 | PASS | `{ok:true,data:{echo:{v:1}}}` |
| 8 | folotoy streamable action 自动按 seq 拉块 | PASS | `{ok:true,data:{echo:{big:true,v:2}}}` |
| 9 | folotoy file 结果分片落 localize 并回 url | PASS | 文件内容 `hello-file` |
| 10 | folotoy push 小包服务器 ACK | PASS | `{reqId:'push-small',ok:true}` |
| 11 | folotoy push 大包逐块 ACK | PASS | seq 0/1 均 ACK |
| 12 | folotoy 二维码能力 `display.modal.open` | PASS | `{ok:true,open:true}` |
| 13 | folotoy 字幕能力 `display.dialog.open` | PASS | `total_pages:1` |

限制：

- `qq-bot.capacity.act.chat.send` 未发真实 QQ 消息（无 appId/appSecret），本轮只验证发现；发送路径由 qq-bot 单测覆盖。
- 硬件 WS 用假硬件客户端验证新 pull/push/ACK 协议；设备上的 C 固件仍是单帧版本，真实硬件 e2e 待 C 侧改造与烧写。
- `storage.img` 已用 5MB 重打包并包含新动画（讨饭 / 可怜讨饭 / 害羞坐），烧写待执行。
