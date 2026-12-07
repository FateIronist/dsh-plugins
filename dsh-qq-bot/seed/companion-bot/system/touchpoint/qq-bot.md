# QQ 触点（qq-bot）

- 触点能力统一走 `touchpoint_call`：`server_id=qq-bot`，`endpoint_id=qq-bot`。
- 先发现再调用：先看角色详情（target=server / endpoint 的 `capacity.perceive.role.info`），再对端点 `capacity.list` 按 `name` + `depth` 逐层看能力，最后调用具体能力；不猜能力名，入参以能力列表的 input schema 为准。
- 发送必须走发现到的消息发送能力；返回 `ok: true` 才算送达。
- 入站：QQ 消息以 `capacity.notify.agent` 通知到达（target=Agent，source=endpoint）；`output` 是入站消息，附件已本地化；只感知，不要求回复。`capacity.notify.agent` 为 PASSIVE，不可调用。
- 端点上下线：`capacity.perceive.online` / `capacity.perceive.offline` 只表示状态变化，不要求回复。
- 文件/图片权限不足时说明「权限未开通」并降级文字/图片，引导申请。
- 细节见 `@fateironist/dsh-qq-bot/docs/design/qq-bot-prime.md` 与 `touchpoint-server-refactor.md`。
