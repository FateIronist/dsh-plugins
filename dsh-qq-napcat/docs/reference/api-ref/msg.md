# NapCat 接口：消息收发（主文档：地址与参数）

> 适用版本：NapCat main @ commit `ba0a53d`（2026-10-29 自官方仓库 packages/napcat-onebot/action 提取）；容器版本可能存在代差，以 `get_version_info` 实测为准。

> 地址由部署配置注入，占位符 `{NAPCAT_BASE}` 指向 napcat 的 OneBot HTTP 服务；本公共仓库不记载真实地址。

> 响应为统一信封 `{status, retcode, data, wording, echo}`；retcode 全表、返回值示例、排错见副文档 **msg-detail.md** 同名小节。

> ⚠ 维护约定：agent 实际调用与本文档不符时（容器版本代差/字段出入/新增接口），**可直接修订本文档**，并在修订处注明实测容器版本（`get_version_info`）与日期。

## 接口一览（41 个）

| 接口 | 功能 |
|---|---|
| `click_inline_keyboard_button` | 点击消息内联键盘按钮 |
| `delete_msg` | 撤回消息 |
| `forward_friend_single_msg` | 好友单条转发 |
| `forward_group_single_msg` | 群单条转发 |
| `get_emoji_likes` | 消息表情回应列表 |
| `get_forward_msg` | 取合并转发内容 |
| `get_friend_msg_history` | 取好友聊天记录 |
| `get_group_msg_history` | 取群聊天记录 |
| `get_group_share_link` | 取群分享链接 |
| `get_mini_app_ark` | 取小程序Ark卡片 |
| `get_msg` | 取消息 |
| `get_profile_like` | 资料卡收赞查询 |
| `get_recent_contact` | 最近会话 |
| `get_share_link` | 取链接分享卡片 |
| `mark_group_msg_as_read` | 群消息标已读 |
| `mark_msg_as_read` | 标记消息已读 |
| `mark_private_msg_as_read` | 私聊标已读 |
| `markdown` | 发Markdown消息 |
| `poke` | 戳一戳 |
| `send_ark_share` | 发Ark分享卡片 |
| `send_flash_msg` | 发闪照 |
| `send_forward_msg` | 发合并转发 |
| `send_group_ark_share` | 发群Ark分享卡片 |
| `send_group_forward_msg` | 发群合并转发 |
| `send_group_msg` | 发群聊消息 |
| `send_like` | 点赞 |
| `send_msg` | 发消息（按类型路由） |
| `send_packet` | 底层协议包直发 |
| `send_poke` | 戳一戳 |
| `send_private_forward_msg` | 发私聊合并转发 |
| `send_private_msg` | 发私聊消息 |
| `set_msg_emoji_like` | 消息表情回应 |
| `upload_forward_msg` | 上传合并转发 |
| `.handle_quick_operation` |  |
| `ArkShareGroup` |  |
| `ArkSharePeer` |  |
| `_mark_all_as_read` |  |
| `fetch_emoji_like` |  |
| `fetch_ptt_text` |  |
| `friend_poke` |  |
| `group_poke` |  |

## 接口与请求参数

> 调用地址统一为 `POST {NAPCAT_BASE}/<接口名>`，body 为 JSON；下列参数表即 body 字段。

### click_inline_keyboard_button
**点击内联键盘按钮**

| 参数 | 必填 | 说明 |
|---|---|---|
| group_id | **是** | 群号 |
| bot_appid | **是** | 机器人AppID |
| button_id | **是** | 按钮ID |
| callback_data | **是** | 回调数据 |
| msg_seq | **是** | 消息序列号 |

### delete_msg
**撤回消息**

| 参数 | 必填 | 说明 |
|---|---|---|
| message_id | **是** | 消息ID |

### forward_friend_single_msg
**转发单条消息**

| 参数 | 必填 | 说明 |
|---|---|---|
| message_id | **是** | 消息ID |
| group_id | 否 | 目标群号 |
| user_id | 否 | 目标用户QQ |

### forward_group_single_msg
**转发单条消息**

| 参数 | 必填 | 说明 |
|---|---|---|
| message_id | **是** | 消息ID |
| group_id | 否 | 目标群号 |
| user_id | 否 | 目标用户QQ |

### get_emoji_likes
**获取消息表情点赞列表**

| 参数 | 必填 | 说明 |
|---|---|---|
| group_id | 否 | 群号，短ID可不传 |
| message_id | **是** | 消息ID，可以传递长ID或短ID |
| emoji_id | **是** | 表情ID |
| emoji_type | 否 | 表情类型 |
| count | **是** | 数量，0代表全部 |

### get_forward_msg
**获取合并转发消息**

| 参数 | 必填 | 说明 |
|---|---|---|
| message_id | 否 | 消息ID |
| id | 否 | 消息ID |

### get_friend_msg_history
**获取好友历史消息**

| 参数 | 必填 | 说明 |
|---|---|---|
| user_id | **是** | 用户QQ |
| message_seq | 否 | 起始消息序号 |
| count | **是** | 获取消息数量 |
| reverse_order | **是** | 是否反向排序 |
| disable_get_url | **是** | 是否禁用获取URL |
| parse_mult_msg | **是** | 是否解析合并消息 |
| quick_reply | **是** | 是否快速回复 |
| reverseOrder | **是** | 是否反向排序(旧版本兼容) |

### get_group_msg_history
**获取群历史消息**

| 参数 | 必填 | 说明 |
|---|---|---|
| group_id | **是** | 群号 |
| message_seq | 否 | 起始消息序号 |
| count | **是** | 获取消息数量 |
| reverse_order | **是** | 是否反向排序 |
| disable_get_url | **是** | 是否禁用获取URL |
| parse_mult_msg | **是** | 是否解析合并消息 |
| quick_reply | **是** | 是否快速回复 |
| reverseOrder | **是** | 是否反向排序(旧版本兼容) |

### get_group_share_link
**获取群分享链接**

| 参数 | 必填 | 说明 |
|---|---|---|
| group_id | **是** | 群号 |
| need_short_url | 否 | 是否返回短链 (qm.qq.com/q/xxx)，false 返回完整 universal-share 链接 |
| src_id | 否 | 分享来源 ID |
| additional_param | 否 | 附加参数 |

### get_mini_app_ark
**获取小程序 Ark**

参数结构复杂，schema 原文见副文档。

### get_msg
**获取消息**

| 参数 | 必填 | 说明 |
|---|---|---|
| message_id | **是** | 消息ID |

### get_profile_like
**获取资料点赞**

| 参数 | 必填 | 说明 |
|---|---|---|
| user_id | 否 | QQ号 |
| start | **是** | 起始位置 |
| count | **是** | 获取数量 |

### get_recent_contact
**获取最近会话**

| 参数 | 必填 | 说明 |
|---|---|---|
| count | **是** | 获取的数量 |

### get_share_link
**获取文件分享链接**

| 参数 | 必填 | 说明 |
|---|---|---|
| fileset_id | **是** | 文件集 ID |

### mark_group_msg_as_read
**标记消息已读**

| 参数 | 必填 | 说明 |
|---|---|---|
| user_id | 否 | 用户QQ |
| group_id | 否 | 群号 |
| message_id | 否 | 消息ID |

### mark_msg_as_read
**标记消息已读**

| 参数 | 必填 | 说明 |
|---|---|---|
| user_id | 否 | 用户QQ |
| group_id | 否 | 群号 |
| message_id | 否 | 消息ID |

### mark_private_msg_as_read
**标记消息已读**

| 参数 | 必填 | 说明 |
|---|---|---|
| user_id | 否 | 用户QQ |
| group_id | 否 | 群号 |
| message_id | 否 | 消息ID |

### send_ark_share
**分享用户 (Ark)**

| 参数 | 必填 | 说明 |
|---|---|---|
| user_id | 否 | QQ号 |
| group_id | 否 | 群号 |
| phone_number | **是** | 手机号 |

### send_flash_msg
**发送闪传消息**

| 参数 | 必填 | 说明 |
|---|---|---|
| fileset_id | **是** | 文件集 ID |
| user_id | 否 | 用户 QQ |
| group_id | 否 | 群号 |

### send_forward_msg
**发送合并转发消息**

| 参数 | 必填 | 说明 |
|---|---|---|
| messages | — |  |
| message | — | 消息段构造，见 msg-detail.md「消息段格式」 |

### send_group_ark_share
**分享用户 (Ark)**

| 参数 | 必填 | 说明 |
|---|---|---|
| user_id | 否 | QQ号 |
| group_id | 否 | 群号 |
| phone_number | **是** | 手机号 |

### send_group_forward_msg
**发送合并转发消息**

| 参数 | 必填 | 说明 |
|---|---|---|
| messages | — |  |
| message | — | 消息段构造，见 msg-detail.md「消息段格式」 |

### send_group_msg
**发送群消息**

| 参数 | 必填 | 说明 |
|---|---|---|
| message_type | 否 | 消息类型 (private/group) |
| user_id | 否 | 用户QQ |
| group_id | 否 | 群号 |
| message | **是** | 消息段构造，见 msg-detail.md「消息段格式」 |
| auto_escape | 否 | 是否作为纯文本发送 |
| source | 否 | 合并转发来源 |
| news | 否 | 合并转发新闻 |
| summary | 否 | 合并转发摘要 |
| prompt | 否 | 合并转发提示 |
| timeout | 否 | 自定义发送超时(毫秒)，覆盖自动计算值 |

### send_like
**点赞**

| 参数 | 必填 | 说明 |
|---|---|---|
| user_id | **是** | 对方 QQ 号 |
| times | **是** | 点赞次数 |

### send_msg
**发送消息**

| 参数 | 必填 | 说明 |
|---|---|---|
| message_type | 否 | 消息类型 (private/group) |
| user_id | 否 | 用户QQ |
| group_id | 否 | 群号 |
| message | **是** | 消息段构造，见 msg-detail.md「消息段格式」 |
| auto_escape | 否 | 是否作为纯文本发送 |
| source | 否 | 合并转发来源 |
| news | 否 | 合并转发新闻 |
| summary | 否 | 合并转发摘要 |
| prompt | 否 | 合并转发提示 |
| timeout | 否 | 自定义发送超时(毫秒)，覆盖自动计算值 |

### send_packet
**发送原始数据包**

| 参数 | 必填 | 说明 |
|---|---|---|
| cmd | **是** | 命令字 |
| data | **是** | 十六进制数据 |
| rsp | **是** | 是否等待响应 |

### send_poke
**发送戳一戳**

| 参数 | 必填 | 说明 |
|---|---|---|
| group_id | 否 | 群号 |
| user_id | **是** | 用户QQ |
| target_id | 否 | 目标QQ |

### send_private_forward_msg
**发送合并转发消息**

| 参数 | 必填 | 说明 |
|---|---|---|
| messages | — |  |
| message | — | 消息段构造，见 msg-detail.md「消息段格式」 |

### send_private_msg
**发送私聊消息**

| 参数 | 必填 | 说明 |
|---|---|---|
| message_type | 否 | 消息类型 (private/group) |
| user_id | 否 | 用户QQ |
| group_id | 否 | 群号 |
| message | **是** | 消息段构造，见 msg-detail.md「消息段格式」 |
| auto_escape | 否 | 是否作为纯文本发送 |
| source | 否 | 合并转发来源 |
| news | 否 | 合并转发新闻 |
| summary | 否 | 合并转发摘要 |
| prompt | 否 | 合并转发提示 |
| timeout | 否 | 自定义发送超时(毫秒)，覆盖自动计算值 |

### set_msg_emoji_like
**设置消息表情点赞**

| 参数 | 必填 | 说明 |
|---|---|---|
| message_id | **是** | 消息ID |
| emoji_id | **是** | 表情ID |
| set | 否 | 是否设置 |

### .handle_quick_operation
**处理快速操作**

| 参数 | 必填 | 说明 |
|---|---|---|
| context | **是** | `QuickActionEventSchema` |
| operation | **是** | `QuickActionSchema` |

### ArkShareGroup
**分享用户 (Ark)**

| 参数 | 必填 | 说明 |
|---|---|---|
| user_id | 否 | QQ号 |
| group_id | 否 | 群号 |
| phone_number | **是** | 手机号 |

### ArkSharePeer
**分享用户 (Ark)**

| 参数 | 必填 | 说明 |
|---|---|---|
| user_id | 否 | QQ号 |
| group_id | 否 | 群号 |
| phone_number | **是** | 手机号 |

### _mark_all_as_read
**标记消息已读**

| 参数 | 必填 | 说明 |
|---|---|---|
| user_id | 否 | 用户QQ |
| group_id | 否 | 群号 |
| message_id | 否 | 消息ID |

### fetch_emoji_like
**获取表情点赞详情**

| 参数 | 必填 | 说明 |
|---|---|---|
| message_id | **是** | 消息ID |
| emojiId | **是** | 表情ID |
| emojiType | **是** | 表情类型 |
| count | **是** | 获取数量 |
| cookie | **是** | 分页Cookie |

### fetch_ptt_text
**获取语音转文字结果**

| 参数 | 必填 | 说明 |
|---|---|---|
| message_id | **是** | 消息ID |

### friend_poke
**发送戳一戳**

| 参数 | 必填 | 说明 |
|---|---|---|
| group_id | 否 | 群号 |
| user_id | **是** | 用户QQ |
| target_id | 否 | 目标QQ |

### group_poke
**发送戳一戳**

| 参数 | 必填 | 说明 |
|---|---|---|
| group_id | 否 | 群号 |
| user_id | **是** | 用户QQ |
| target_id | 否 | 目标QQ |

### markdown
**发Markdown消息**（源码版未收录详情，待补）

### poke
**戳一戳**（源码版未收录详情，待补）

### upload_forward_msg
**上传合并转发**（源码版未收录详情，待补）

> 本文件未涵盖的接口/规则以 napcat-api-source.md（全量）与 INDEX.md 为准，勿凭猜测构造参数。
