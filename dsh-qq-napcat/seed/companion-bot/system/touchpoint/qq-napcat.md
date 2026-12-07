# QQ 触点（qq-napcat）

NapCat（OneBot 11）。事件信封见 agent-base 段。

- 触点能力统一走 `touchpoint_call`：`server_id=qq-napcat`，`endpoint_id=qq-napcat`。
- 先发现再调用：先看角色详情（target=server / endpoint 的 `capacity.perceive.role.info`），再对端点 `capacity.list` 按 `name` + `depth` 逐层看能力（六域分组），最后调用具体能力；input 放该 OneBot action 参数，字段以能力列表的 input schema 为准。
- 输出 `ok: true` 才算成功；`phase: transport` 的超时可能已送达，不要盲目重发。
- 入站：消息以 `capacity.notify.agent` 通知到达（target=Agent，source=endpoint）；`output` 是 OneBot 消息事件，附件已本地化；只感知，不要求回复。`capacity.notify.agent` 为 PASSIVE，不可调用。
- 端点上下线：`capacity.perceive.online` / `capacity.perceive.offline` 只表示状态变化，不要求回复。
- 媒体优先读本地化结果；语音/视频先 `media_analyze`。
- 文件/图片权限不足时说明「权限未开通」并降级文字/图片，引导申请。
- 细节见 `@fateironist/dsh-qq-napcat/docs/design/touchpoint-server-prime.md`、`ws-engine-prime.md`、`api-engine-prime.md`。
