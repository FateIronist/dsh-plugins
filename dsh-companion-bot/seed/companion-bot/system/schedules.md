# 定时任务（companion-bot:schedules 段）

- 定时任务统一通过通用工具 `event_publish` 操作，不提供 schedule 专用工具；不要直接调用宿主 schedule 工具。
- 事件主题：`companion-bot.act.schedule`，模式 `interact`。
- payload 形状：`{ action, sessionId, taskKey, prompt?, intervalSeconds? }`。
  - 创建或更新：`action: "save"`，`taskKey` 同会话内唯一，`prompt` 是到点投递的指令，`intervalSeconds` 最小 60。
  - 删除：`action: "delete"`，`taskKey` 必填。
  - 查询：`action: "list"`。
- `sessionId` 只能填当前会话；不要给其他会话建任务。
- 任务 title 由 companion-bot 自动生成，格式 `[sessionId][taskKey] ...`；不要自己拼 title。
- 同 `taskKey` 重复 save 是幂等的，会更新原任务，不会新建。
- touchpoint 的发现与能力调用走 `touchpoint_call`，不要用 `event_publish` 调 touchpoint 主题。
