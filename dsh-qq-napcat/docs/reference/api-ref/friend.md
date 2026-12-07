# NapCat 接口：好友与用户（主文档：地址与参数）

> 适用版本：NapCat main @ commit `ba0a53d`（2026-10-29 自官方仓库 packages/napcat-onebot/action 提取）；容器版本可能存在代差，以 `get_version_info` 实测为准。

> 地址由部署配置注入，占位符 `{NAPCAT_BASE}` 指向 napcat 的 OneBot HTTP 服务；本公共仓库不记载真实地址。

> 响应为统一信封 `{status, retcode, data, wording, echo}`；retcode 全表、返回值示例、排错见副文档 **friend-detail.md** 同名小节。

> ⚠ 维护约定：agent 实际调用与本文档不符时（容器版本代差/字段出入/新增接口），**可直接修订本文档**，并在修订处注明实测容器版本（`get_version_info`）与日期。

## 接口一览（9 个）

| 接口 | 功能 |
|---|---|
| `delete_friend` | 删好友 |
| `get_doubt_friends_add_request` | 可疑加好友请求 |
| `get_friend_list` | 好友列表 |
| `get_friends_with_category` | 分组好友列表 |
| `get_stranger_info` | 陌生人信息 |
| `get_unidirectional_friend_list` | 单向好友列表 |
| `set_doubt_friends_add_request` | 处理可疑请求 |
| `set_friend_add_request` | 处理加好友请求 |
| `set_friend_remark` | 改好友备注 |

## 接口与请求参数

> 调用地址统一为 `POST {NAPCAT_BASE}/<接口名>`，body 为 JSON；下列参数表即 body 字段。

### delete_friend
**删除好友**

| 参数 | 必填 | 说明 |
|---|---|---|
| friend_id | 否 | 好友 QQ 号 |
| user_id | 否 | 用户 QQ 号 |
| temp_block | 否 | 是否加入黑名单 |
| temp_both_del | 否 | 是否双向删除 |

### get_doubt_friends_add_request
**获取可疑好友申请**

| 参数 | 必填 | 说明 |
|---|---|---|
| count | **是** | 获取数量 |

### get_friend_list
**获取好友列表**

| 参数 | 必填 | 说明 |
|---|---|---|
| no_cache | 否 | 是否不使用缓存 |

### get_friends_with_category
**获取带分组的好友列表**

无参数（body 传 `{}` 或省略）。

### get_stranger_info
**获取陌生人信息**

| 参数 | 必填 | 说明 |
|---|---|---|
| user_id | **是** | 用户QQ |
| no_cache | **是** | 是否不使用缓存 |

### get_unidirectional_friend_list
**获取单向好友列表**

无参数（body 传 `{}` 或省略）。

### set_doubt_friends_add_request
**处理可疑好友申请**

| 参数 | 必填 | 说明 |
|---|---|---|
| flag | **是** | 请求 flag |
| approve | **是** | 是否同意 (强制为 true) |

### set_friend_add_request
**处理加好友请求**

| 参数 | 必填 | 说明 |
|---|---|---|
| flag | **是** | 加好友请求的 flag (需从上报中获取) |
| approve | 否 | 是否同意请求 |
| remark | 否 | 添加后的好友备注 |

### set_friend_remark
**设置好友备注**

| 参数 | 必填 | 说明 |
|---|---|---|
| user_id | **是** | 对方 QQ 号 |
| remark | **是** | 备注内容 |

> 本文件未涵盖的接口/规则以 napcat-api-source.md（全量）与 INDEX.md 为准，勿凭猜测构造参数。
