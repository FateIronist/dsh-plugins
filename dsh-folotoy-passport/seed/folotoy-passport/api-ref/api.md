# FoloToy Passport API 参考

> 能力调用约定：`capacity.list` 返回的能力事件形如 `folotoy-passport.capacity.act.<action>`；下表的硬件事件名 `folotoy-passport.<action>` 对应 action 部分。

## folotoy-passport.wifi.list

- 请求体（Payload）: `{}`
- 返回（Result）: `{ "list": [{ "ssid", "priority", "rssi", "connected" }] }`

## folotoy-passport.wifi.add

- 请求体（Payload）: `{ "ssid": "string", "pass": "string", "priority": int }`
- 返回（Result）: `{ "ok": bool }`

## folotoy-passport.wifi.remove

- 请求体（Payload）: `{ "ssid": "string" }`
- 返回（Result）: `{ "ok": bool }`

## folotoy-passport.wifi.modify

- 请求体（Payload）: `{ "ssid": "string", "pass"?: "string", "priority"?: int }`
- 返回（Result）: `{ "ok": bool }`

## folotoy-passport.wifi.scan

- 请求体（Payload）: `{}`
- 返回（Result）: `{ "list": [{ "ssid", "rssi", "auth", "in_registry" }] }`

## folotoy-passport.wifi.connect

- 请求体（Payload）: `{ "ssid": "string" }`
- 返回（Result）: `{ "ok": bool }`

## folotoy-passport.wifi.status

- 请求体（Payload）: `{}`
- 返回（Result）: `{ "connected": bool, "ssid"?, "rssi"?, "priority"? }`

## folotoy-passport.battery.read

- 请求体（Payload）: `{}`
- 返回（Result）: `{ "soc": int, "voltage_mv": int }`

## folotoy-passport.display.brightness.set

- 请求体（Payload）: `{ "brightness": 0..100 }`
- 返回（Result）: `{ "ok": bool }`

## folotoy-passport.anim.register

- 请求体（Payload）: `{ "name": "string", "desc"?: "string", "type": 0|1, "is_default": bool }`
- 返回（Result）: `{ "ok": bool }`

## folotoy-passport.anim.delete

- 请求体（Payload）: `{ "name": "string" }`
- 返回（Result）: `{ "ok": bool }`

## folotoy-passport.anim.modify

- 请求体（Payload）: `{ "name": "string", "new_name"?: "string", "desc"?: "string", "set_default"?: bool }`
- 返回（Result）: `{ "ok": bool }`

## folotoy-passport.anim.list

- 请求体（Payload）: `{}`
- 返回（Result）: `{ "list": [{ "id", "name", "desc", "is_default", "type" }] }`

## folotoy-passport.anim.play

- 请求体（Payload）: `{ "name": "string", "type": 0|1 }`
- 返回（Result）: `{ "ok": bool }`

## folotoy-passport.anim.playing

- 请求体（Payload）: `{}`
- 返回（Result）: `{ "list": [{ "name", "type" }] }`

## folotoy-passport.display.modal.open

- 请求体（Payload）: `{ "timeout_ms"?: int, "body": { "type": "qrcode", "version"?: int, "module_px": 3|4, "sequence": "hex" } }`
- 返回（Result）: `{ "ok": bool, "open": bool, "error"?: string }`
- 说明：`timeout_ms` 省略=50000，<0 不超时，0 不播放并关闭已有内容；`sequence` 只含码元区，行优先，1=黑/0=白。

## folotoy-passport.display.modal.close

- 请求体（Payload）: `{}`
- 返回（Result）: `{ "ok": bool, "open": false, "error"?: string }`

## folotoy-passport.display.modal.status

- 请求体（Payload）: `{}`
- 返回（Result）: `{ "ok": bool, "open": bool, "timeout_ms": int, "elapsed_ms": int, "body": object|null }`

## folotoy-passport.display.dialog.open

- 请求体（Payload）: `{ "body": { "pages": [ { "text": "string", "color"?: int, "timeout_ms"?: int } ] } }`
- 返回（Result）: `{ "ok": bool, "open": bool, "total_pages": int, "current_page": int, "error"?: string }`
- 说明：`color` 缺省白色；`timeout_ms` 缺省 50000，<0 不超时，0 跳过该页。

## folotoy-passport.display.dialog.next

- 请求体（Payload）: `{}`
- 返回（Result）: `{ "ok": bool, "open": bool, "total_pages": int, "current_page": int, "error"?: string }`

## folotoy-passport.display.dialog.close

- 请求体（Payload）: `{}`
- 返回（Result）: `{ "ok": bool, "open": false, "error"?: string }`

## folotoy-passport.display.dialog.status

- 请求体（Payload）: `{}`
- 返回（Result）: `{ "ok": bool, "open": bool, "total_pages": int, "current_page": int, "elapsed_ms": int, "body": object|null }`

## 硬件主动推送事件

以下事件只能由硬件主动上报，不能通过能力事件调用。

### folotoy-passport.file.push

- Payload: `{ "filename": "string", "data": "base64" }`
- 到达方式：以 `companion-bot.agent` 事件推送，URL 经本地化后回填到 `meta.url`。
