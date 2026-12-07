# NapCat 接口：群管理（主文档：地址与参数）

> 适用版本：NapCat main @ commit `ba0a53d`（2026-10-29 自官方仓库 packages/napcat-onebot/action 提取）；容器版本可能存在代差，以 `get_version_info` 实测为准。

> 地址由部署配置注入，占位符 `{NAPCAT_BASE}` 指向 napcat 的 OneBot HTTP 服务；本公共仓库不记载真实地址。

> 响应为统一信封 `{status, retcode, data, wording, echo}`；retcode 全表、返回值示例、排错见副文档 **group-detail.md** 同名小节。

> ⚠ 维护约定：agent 实际调用与本文档不符时（容器版本代差/字段出入/新增接口），**可直接修订本文档**，并在修订处注明实测容器版本（`get_version_info`）与日期。

## 接口一览（45 个）

| 接口 | 功能 |
|---|---|
| `delete_essence_msg` | 删精华消息 |
| `get_ai_characters` | AI语音角色列表 |
| `get_ai_record` | 取AI语音 |
| `get_essence_msg_list` | 精华消息列表 |
| `get_group_at_all_remain` | 剩余@全员次数 |
| `get_group_detail_info` | 群详细信息 |
| `get_group_honor_info` | 群荣誉信息 |
| `get_group_ignore_add_request` | 忽略加群请求 |
| `get_group_ignored_notifies` | 已忽略通知 |
| `get_group_info` | 群信息 |
| `get_group_info_ex` | 群信息（扩展） |
| `get_group_list` | 群列表 |
| `get_group_member_info` | 群员信息 |
| `get_group_member_list` | 群员列表 |
| `get_group_shut_list` | 禁言列表 |
| `get_group_signed_list` | 打卡列表 |
| `get_group_system_msg` | 入群系统通知 |
| `send_group_ai_record` | 发群AI语音 |
| `send_group_sign` | 群打卡（发送） |
| `set_essence_msg` | 设精华消息 |
| `set_group_add_option` | 加群方式设置 |
| `set_group_add_request` | 加群审批 |
| `set_group_admin` | 设/撤管理员 |
| `set_group_ban` | 单人禁言 |
| `set_group_card` | 改群名片 |
| `set_group_kick` | 踢人 |
| `set_group_kick_members` | 批量踢人 |
| `set_group_leave` | 退群 |
| `set_group_member_invite_policy` | 邀入群策略 |
| `set_group_name` | 改群名 |
| `set_group_new_member_history_visibility` | 新人可见历史设置 |
| `set_group_portrait` | 改群头像 |
| `set_group_remark` | 改群备注 |
| `set_group_robot_add_option` | 群机器人设置 |
| `set_group_search` | 群搜索设置 |
| `set_group_sign` | 群打卡（设置） |
| `set_group_special_title` | 设专属头衔 |
| `set_group_todo` | 群待办 |
| `set_group_whole_ban` | 全员禁言 |
| `_del_group_notice` |  |
| `_get_group_notice` |  |
| `_send_group_notice` |  |
| `cancel_group_todo` |  |
| `complete_group_todo` |  |
| `set_group_member_permissions` |  |

## 接口与请求参数

> 调用地址统一为 `POST {NAPCAT_BASE}/<接口名>`，body 为 JSON；下列参数表即 body 字段。

### delete_essence_msg
**移出精华消息**

| 参数 | 必填 | 说明 |
|---|---|---|
| message_id | 否 | 消息ID |
| msg_seq | 否 | 消息序号 |
| msg_random | 否 | 消息随机数 |
| group_id | 否 | 群号 |

### get_ai_characters
**获取AI角色列表**

| 参数 | 必填 | 说明 |
|---|---|---|
| group_id | **是** | 群号 |
| chat_type | **是** | 聊天类型 |

### get_ai_record
**获取 AI 语音**

| 参数 | 必填 | 说明 |
|---|---|---|
| character | **是** | 角色ID |
| group_id | **是** | 群号 |
| text | **是** | 语音文本内容 |

### get_essence_msg_list
**获取群精华消息**

| 参数 | 必填 | 说明 |
|---|---|---|
| group_id | **是** | 群号 |

### get_group_at_all_remain
**获取群艾特全体剩余次数**

| 参数 | 必填 | 说明 |
|---|---|---|
| group_id | **是** | 群号 |

### get_group_detail_info
**获取群详细信息**

| 参数 | 必填 | 说明 |
|---|---|---|
| group_id | **是** | 群号 |

### get_group_honor_info
**获取群荣誉信息**

| 参数 | 必填 | 说明 |
|---|---|---|
| group_id | **是** | 群号 |
| type | 否 | 荣誉类型 |

### get_group_ignore_add_request
**获取群被忽略的加群请求**

无参数（body 传 `{}` 或省略）。

### get_group_ignored_notifies
**获取群忽略通知**

无参数（body 传 `{}` 或省略）。

### get_group_info
**获取群信息**

| 参数 | 必填 | 说明 |
|---|---|---|
| group_id | **是** | 群号 |

### get_group_info_ex
**获取群详细信息 (扩展)**

| 参数 | 必填 | 说明 |
|---|---|---|
| group_id | **是** | 群号 |

### get_group_list
**获取群列表**

| 参数 | 必填 | 说明 |
|---|---|---|
| no_cache | 否 | 是否不使用缓存 |

### get_group_member_info
**获取群成员信息**

| 参数 | 必填 | 说明 |
|---|---|---|
| group_id | **是** | 群号 |
| user_id | **是** | QQ号 |
| no_cache | 否 | 是否不使用缓存 |

### get_group_member_list
**获取群成员列表**

| 参数 | 必填 | 说明 |
|---|---|---|
| group_id | **是** | 群号 |
| no_cache | 否 | 是否不使用缓存 |

### get_group_shut_list
**获取群禁言列表**

| 参数 | 必填 | 说明 |
|---|---|---|
| group_id | **是** | 群号 |

### get_group_signed_list
**获取群组今日打卡列表**

| 参数 | 必填 | 说明 |
|---|---|---|
| group_id | **是** | 群号 |

### get_group_system_msg
**获取群系统消息**

| 参数 | 必填 | 说明 |
|---|---|---|
| count | **是** | 获取的消息数量 |

### send_group_ai_record
**发送群 AI 语音**

| 参数 | 必填 | 说明 |
|---|---|---|
| character | **是** | 角色ID |
| group_id | **是** | 群号 |
| text | **是** | 语音文本内容 |

### send_group_sign
**群打卡**

| 参数 | 必填 | 说明 |
|---|---|---|
| group_id | **是** | 群号 |

### set_essence_msg
**设置精华消息**

| 参数 | 必填 | 说明 |
|---|---|---|
| message_id | **是** | 消息ID |

### set_group_add_option
**设置群加群选项**

| 参数 | 必填 | 说明 |
|---|---|---|
| group_id | **是** | 群号 |
| add_type | **是** | 加群方式 |
| group_question | 否 | 加群问题 |
| group_answer | 否 | 加群答案 |

### set_group_add_request
**处理加群请求**

| 参数 | 必填 | 说明 |
|---|---|---|
| flag | **是** | 请求flag |
| approve | 否 | 是否同意 |
| reason | 否 | 拒绝理由 |
| count | 否 | 搜索通知数量 |

### set_group_admin
**设置群管理员**

| 参数 | 必填 | 说明 |
|---|---|---|
| group_id | **是** | 群号 |
| user_id | **是** | 用户QQ |
| enable | 否 | 是否设置为管理员 |

### set_group_ban
**群组禁言**

| 参数 | 必填 | 说明 |
|---|---|---|
| group_id | **是** | 群号 |
| user_id | **是** | 用户QQ |
| duration | **是** | 禁言时长(秒) |

### set_group_card
**设置群名片**

| 参数 | 必填 | 说明 |
|---|---|---|
| group_id | **是** | 群号 |
| user_id | **是** | 用户QQ |
| card | 否 | 群名片 |

### set_group_kick
**群组踢人**

| 参数 | 必填 | 说明 |
|---|---|---|
| group_id | **是** | 群号 |
| user_id | **是** | 用户QQ |
| reject_add_request | 否 | 是否拒绝加群请求 |

### set_group_kick_members
**批量踢出群成员**

| 参数 | 必填 | 说明 |
|---|---|---|
| group_id | **是** | 群号 |
| user_id | **是** | QQ号列表 |
| reject_add_request | 否 | 是否拒绝加群请求 |

### set_group_leave
**退出群组**

| 参数 | 必填 | 说明 |
|---|---|---|
| group_id | **是** | 群号 |
| is_dismiss | 否 | 是否解散 |

### set_group_member_invite_policy
**设置群成员邀请策略**

| 参数 | 必填 | 说明 |
|---|---|---|
| group_id | **是** | 群号 |
| policy | **是** | `MemberInvitePolicySchema` |

### set_group_name
**设置群名称**

| 参数 | 必填 | 说明 |
|---|---|---|
| group_id | **是** | 群号 |
| group_name | **是** | 群名称 |

### set_group_new_member_history_visibility
**设置新成员历史消息可见性**

| 参数 | 必填 | 说明 |
|---|---|---|
| group_id | **是** | 群号 |
| visible | **是** | 新成员默认可见最近聊天记录 |

### set_group_portrait
**设置群头像**

| 参数 | 必填 | 说明 |
|---|---|---|
| file | **是** | 头像文件路径或 URL |
| group_id | **是** | 群号 |

### set_group_remark
**设置群备注**

| 参数 | 必填 | 说明 |
|---|---|---|
| group_id | **是** | 群号 |
| remark | **是** | 备注 |

### set_group_robot_add_option
**设置群机器人加群选项**

| 参数 | 必填 | 说明 |
|---|---|---|
| group_id | **是** | 群号 |
| robot_member_switch | 否 | 机器人成员开关 |
| robot_member_examine | 否 | 机器人成员审核 |

### set_group_search
**设置群搜索选项**

| 参数 | 必填 | 说明 |
|---|---|---|
| group_id | **是** | 群号 |
| no_code_finger_open | 否 | 未知 |
| no_finger_open | 否 | 未知 |

### set_group_sign
**群打卡**

| 参数 | 必填 | 说明 |
|---|---|---|
| group_id | **是** | 群号 |

### set_group_special_title
**设置专属头衔**

| 参数 | 必填 | 说明 |
|---|---|---|
| group_id | **是** | 群号 |
| user_id | **是** | QQ号 |
| special_title | **是** | 专属头衔 |

### set_group_todo
**设置群待办**

| 参数 | 必填 | 说明 |
|---|---|---|
| group_id | **是** | 群号 |
| message_id | 否 | 消息ID |
| message_seq | 否 | 消息Seq (可选) |

### set_group_whole_ban
**全员禁言**

| 参数 | 必填 | 说明 |
|---|---|---|
| group_id | **是** | 群号 |
| enable | 否 | 是否开启全员禁言 |

### _del_group_notice
**删除群公告**

| 参数 | 必填 | 说明 |
|---|---|---|
| group_id | **是** | 群号 |
| notice_id | **是** | 公告ID |

### _get_group_notice
**获取群公告**

| 参数 | 必填 | 说明 |
|---|---|---|
| group_id | **是** | 群号 |

### _send_group_notice
**发送群公告**

| 参数 | 必填 | 说明 |
|---|---|---|
| group_id | **是** | 群号 |
| content | **是** | 公告内容 |
| image | 否 | 公告图片路径或 URL |
| pinned | **是** | 是否置顶 (0/1) |
| type | **是** | 类型 (默认为 1) |
| confirm_required | **是** | 是否需要确认 (0/1) |
| is_show_edit_card | **是** | 是否显示修改群名片引导 (0/1) |
| tip_window_type | **是** | 弹窗类型 (默认为 0) |

### cancel_group_todo
**取消群待办**

| 参数 | 必填 | 说明 |
|---|---|---|
| group_id | **是** | 群号 |
| message_id | 否 | 消息ID |
| message_seq | 否 | 消息Seq (可选) |

### complete_group_todo
**完成群待办**

| 参数 | 必填 | 说明 |
|---|---|---|
| group_id | **是** | 群号 |
| message_id | 否 | 消息ID |
| message_seq | 否 | 消息Seq (可选) |

### set_group_member_permissions
**设置群成员功能权限**

| 参数 | 必填 | 说明 |
|---|---|---|
| group_id | **是** | 群号 |
| allow_member_upload_album | 否 | 允许成员上传群相册 |
| allow_member_temporary_session | 否 | 允许成员发起临时会话 |
| allow_member_create_group | 否 | 允许成员发起新的群聊 |

> 本文件未涵盖的接口/规则以 napcat-api-source.md（全量）与 INDEX.md 为准，勿凭猜测构造参数。
