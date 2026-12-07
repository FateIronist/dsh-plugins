# NapCat 接口：账号·登录·系统（主文档：地址与参数）

> 适用版本：NapCat main @ commit `ba0a53d`（2026-10-29 自官方仓库 packages/napcat-onebot/action 提取）；容器版本可能存在代差，以 `get_version_info` 实测为准。

> 地址由部署配置注入，占位符 `{NAPCAT_BASE}` 指向 napcat 的 OneBot HTTP 服务；本公共仓库不记载真实地址。

> 响应为统一信封 `{status, retcode, data, wording, echo}`；retcode 全表、返回值示例、排错见副文档 **account-detail.md** 同名小节。

> ⚠ 维护约定：agent 实际调用与本文档不符时（容器版本代差/字段出入/新增接口），**可直接修订本文档**，并在修订处注明实测容器版本（`get_version_info`）与日期。

## 接口一览（21 个）

| 接口 | 功能 |
|---|---|
| `get_clientkey` | 取ClientKey |
| `get_cookies` | 取Cookies |
| `get_credentials` | 取网页凭据 |
| `get_csrf_token` | 取CSRF Token |
| `get_login_info` | 登录号信息 |
| `get_status` | 运行状态 |
| `get_version_info` | NapCat 版本信息 |
| `set_diy_online_status` | 设自定义在线状态 |
| `set_input_status` | 好友输入状态 |
| `set_online_status` | 设在线状态 |
| `set_qq_avatar` | 改头像 |
| `set_qq_profile` | 改资料 |
| `set_restart` | 重启NapCat |
| `set_self_longnick` | 改签名 |
| `_get_model_show` |  |
| `_set_model_show` |  |
| `bot_exit` |  |
| `can_send_image` |  |
| `can_send_record` |  |
| `clean_cache` |  |
| `nc_get_user_status` |  |

## 接口与请求参数

> 调用地址统一为 `POST {NAPCAT_BASE}/<接口名>`，body 为 JSON；下列参数表即 body 字段。

### get_clientkey
**获取ClientKey**

无参数（body 传 `{}` 或省略）。

### get_cookies
**获取 Cookies**

| 参数 | 必填 | 说明 |
|---|---|---|
| domain | **是** | 需要获取 cookies 的域名 |

### get_credentials
**获取登录凭证**

| 参数 | 必填 | 说明 |
|---|---|---|
| domain | **是** | 需要获取 cookies 的域名 |

### get_csrf_token
**获取 CSRF Token**

无参数（body 传 `{}` 或省略）。

### get_login_info
**获取登录号信息**

无参数（body 传 `{}` 或省略）。

### get_status
**获取运行状态**

无参数（body 传 `{}` 或省略）。

### get_version_info
**获取版本信息**

| 参数 | 必填 | 说明 |
|---|---|---|
| app_name | **是** | 应用名称 |
| protocol_version | **是** | 协议版本 |
| app_version | **是** | 应用版本 |

### set_diy_online_status
**设置自定义在线状态**

| 参数 | 必填 | 说明 |
|---|---|---|
| face_id | **是** | 图标ID |
| face_type | **是** | 图标类型 |
| wording | **是** | 状态文字内容 |

### set_input_status
**设置输入状态**

| 参数 | 必填 | 说明 |
|---|---|---|
| user_id | **是** | QQ号 |
| event_type | **是** | 事件类型 |

### set_online_status
**设置在线状态**

| 参数 | 必填 | 说明 |
|---|---|---|
| status | **是** | 在线状态 |
| ext_status | **是** | 扩展状态 |
| battery_status | **是** | 电量状态 |

### set_qq_avatar
**设置QQ头像**

| 参数 | 必填 | 说明 |
|---|---|---|
| file | **是** | 图片路径、URL或Base64 |

### set_qq_profile
**设置QQ资料**

| 参数 | 必填 | 说明 |
|---|---|---|
| nickname | **是** | 昵称 |
| personal_note | 否 | 个性签名 |
| sex | 否 | 性别 (0: 未知, 1: 男, 2: 女) |

### set_restart
**重启服务**

无参数（body 传 `{}` 或省略）。

### set_self_longnick
**设置个性签名**

| 参数 | 必填 | 说明 |
|---|---|---|
| longNick | **是** | 签名内容 |

### _get_model_show
**获取机型显示**

| 参数 | 必填 | 说明 |
|---|---|---|
| model | 否 | 模型名称 |

### _set_model_show
**设置机型**

无参数（body 传 `{}` 或省略）。

### bot_exit
**退出登录**

无参数（body 传 `{}` 或省略）。

### can_send_image
**是否可以发送图片**

无参数（body 传 `{}` 或省略）。

### can_send_record
**是否可以发送语音**

无参数（body 传 `{}` 或省略）。

### clean_cache
**清理缓存**

无参数（body 传 `{}` 或省略）。

### nc_get_user_status
**获取用户在线状态**

| 参数 | 必填 | 说明 |
|---|---|---|
| user_id | **是** | QQ号 |

> 本文件未涵盖的接口/规则以 napcat-api-source.md（全量）与 INDEX.md 为准，勿凭猜测构造参数。
