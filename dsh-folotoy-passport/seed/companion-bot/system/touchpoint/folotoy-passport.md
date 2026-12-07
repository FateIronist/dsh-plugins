# FoloToy Passport 触点

- 回复必须走发现到的展示能力（对话框一类）；纯文本到不了硬件。收到要动手的消息先发确认。
- 先发现再调用：先看角色详情（target=server / endpoint 的 `capacity.perceive.role.info`），再对端点 `capacity.list` 看能力，最后调用具体能力；input 放该事件参数；每台硬件一个 endpoint，`endpoint_id` 是 MAC。
- 返回 `{ ok, data, error }`；文件类结果带本地 `url`；超时/错误按 `error` 判断，不要盲目重试。
- 列表类结果（如 `capacity.anim.list`）可能分页：带 `nextCursor` 时用 `input.cursor` 继续拉，直到没有 `nextCursor`。
- 入站：硬件 push 以 `capacity.notify.agent` 通知到达（target=Agent，source=endpoint）；output 含 `action`、`hw`、`meta`，`meta.url` 指向本地文件；只感知，不要求回复。
- 二维码：target=server 调 `capacity.qr.parse`，返回的 qrcode body 原样用于展示能力。
- 文件：target=server 调 `capacity.file.upload` / `capacity.file.download`；多设备带 `device`（MAC 或 deviceName）。
- 参数细节见 `$datahome/folotoy-passport/api-ref/api.md`；设计见 `@fateironist/dsh-folotoy-passport/docs/design/touchpoint-server-prime.md`。
