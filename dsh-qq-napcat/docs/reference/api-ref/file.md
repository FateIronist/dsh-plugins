# NapCat 接口：文件（主文档：地址与参数）

> 适用版本：NapCat main @ commit `ba0a53d`（2026-10-29 自官方仓库 packages/napcat-onebot/action 提取）；容器版本可能存在代差，以 `get_version_info` 实测为准。

> 地址由部署配置注入，占位符 `{NAPCAT_BASE}` 指向 napcat 的 OneBot HTTP 服务；本公共仓库不记载真实地址。

> 响应为统一信封 `{status, retcode, data, wording, echo}`；retcode 全表、返回值示例、排错见副文档 **file-detail.md** 同名小节。

> ⚠ 维护约定：agent 实际调用与本文档不符时（容器版本代差/字段出入/新增接口），**可直接修订本文档**，并在修订处注明实测容器版本（`get_version_info`）与日期。

## 接口一览（35 个）

| 接口 | 功能 |
|---|---|
| `create_flash_task` | 建闪传任务 |
| `create_group_file_folder` | 建群文件夹 |
| `delete_group_file` | 删群文件 |
| `delete_group_folder` | 删群文件夹 |
| `download_file` | 下载文件 |
| `download_file_image_stream` | 流式下载图片 |
| `download_file_record_stream` | 流式下载语音 |
| `download_file_stream` | 流式下载 |
| `download_fileset` | 下载文件集 |
| `get_file` | 取文件 |
| `get_fileset_id` | 取文件集ID |
| `get_fileset_info` | 取文件集信息 |
| `get_flash_file_list` | 闪传文件列表 |
| `get_flash_file_url` | 闪传文件链接 |
| `get_group_file_system_info` | 群文件系统信息 |
| `get_group_file_url` | 群文件下载链接 |
| `get_group_files_by_folder` | 按文件夹取群文件 |
| `get_group_root_files` | 群根目录文件 |
| `get_image` | 取图片 |
| `get_online_file_msg` | 在线文件消息 |
| `get_private_file_url` | 私聊文件下载链接 |
| `get_record` | 取语音 |
| `move_group_file` | 移动群文件 |
| `send_online_file` | 在线发送文件 |
| `send_online_folder` | 在线发送文件夹 |
| `upload_file_stream` | 流式上传 |
| `upload_group_file` | 上传群文件 |
| `upload_private_file` | 上传私聊文件 |
| `cancel_online_file` |  |
| `clean_stream_temp_file` |  |
| `receive_online_file` |  |
| `refuse_online_file` |  |
| `rename_group_file` |  |
| `test_download_stream` |  |
| `trans_group_file` |  |

## 接口与请求参数

> 调用地址统一为 `POST {NAPCAT_BASE}/<接口名>`，body 为 JSON；下列参数表即 body 字段。

### create_flash_task
**创建闪传任务**

| 参数 | 必填 | 说明 |
|---|---|---|
| files | **是** | 文件列表或单个文件路径 |
| name | 否 | 任务名称 |
| thumb_path | 否 | 缩略图路径 |
| validitySeconds | 否 | 文件集有效期（秒），可选 14 天 1209600 / 90 天 7776000 / 180 天 15552000，默认 1209600 |

### create_group_file_folder
**创建群文件目录**

| 参数 | 必填 | 说明 |
|---|---|---|
| group_id | **是** | 群号 |
| folder_name | 否 | 文件夹名称 |
| name | 否 | 文件夹名称 |

### delete_group_file
**删除群文件**

| 参数 | 必填 | 说明 |
|---|---|---|
| group_id | **是** | 群号 |
| file_id | **是** | 文件ID |
| bus_id | 否 | 文件业务ID，默认使用文件列表中的 busid |
| busid | 否 | 文件业务ID，兼容 busid 字段 |

### delete_group_folder
**删除群文件目录**

| 参数 | 必填 | 说明 |
|---|---|---|
| group_id | **是** | 群号 |
| folder_id | 否 | 文件夹ID |
| folder | 否 | 文件夹ID |

### download_file
**下载文件**

| 参数 | 必填 | 说明 |
|---|---|---|
| url | 否 | 下载链接 |
| base64 | 否 | base64数据 |
| name | 否 | 文件名 |
| headers | 否 | 请求头 |

### download_file_image_stream
**下载图片文件流**

| 参数 | 必填 | 说明 |
|---|---|---|
| file | 否 | 文件路径或 URL |
| file_id | 否 | 文件 ID |
| chunk_size | 否 | 分块大小 (字节) |

### download_file_record_stream
**下载语音文件流**

| 参数 | 必填 | 说明 |
|---|---|---|
| file | 否 | 文件路径或 URL |
| file_id | 否 | 文件 ID |
| chunk_size | 否 | 分块大小 (字节) |
| out_format | 否 | 输出格式 |

### download_file_stream
**下载文件流**

| 参数 | 必填 | 说明 |
|---|---|---|
| file | 否 | 文件路径或 URL |
| file_id | 否 | 文件 ID |
| chunk_size | 否 | 分块大小 (字节) |

### download_fileset
**下载文件集**

| 参数 | 必填 | 说明 |
|---|---|---|
| fileset_id | **是** | 文件集 ID |

### get_file
**获取文件**

| 参数 | 必填 | 说明 |
|---|---|---|
| file | 否 | 文件路径、URL或Base64 |
| file_id | 否 | 文件ID |

### get_fileset_id
**获取文件集 ID**

| 参数 | 必填 | 说明 |
|---|---|---|
| share_code | **是** | 分享码或分享链接 |

### get_fileset_info
**获取文件集信息**

| 参数 | 必填 | 说明 |
|---|---|---|
| fileset_id | **是** | 文件集 ID |

### get_flash_file_list
**获取闪传文件列表**

| 参数 | 必填 | 说明 |
|---|---|---|
| fileset_id | **是** | 文件集 ID |

### get_flash_file_url
**获取闪传文件链接**

| 参数 | 必填 | 说明 |
|---|---|---|
| fileset_id | **是** | 文件集 ID |
| file_name | 否 | 文件名 |
| file_index | 否 | 文件索引 |

### get_group_file_system_info
**获取群文件系统信息**

| 参数 | 必填 | 说明 |
|---|---|---|
| group_id | **是** | 群号 |

### get_group_file_url
**获取群文件URL**

| 参数 | 必填 | 说明 |
|---|---|---|
| group_id | **是** | 群号 |
| file_id | **是** | 文件ID |

### get_group_files_by_folder
**获取群文件夹文件列表**

| 参数 | 必填 | 说明 |
|---|---|---|
| group_id | **是** | 群号 |
| folder_id | 否 | 文件夹ID |
| folder | 否 | 文件夹ID |
| file_count | **是** | 文件数量 |

### get_group_root_files
**获取群根目录文件列表**

| 参数 | 必填 | 说明 |
|---|---|---|
| group_id | **是** | 群号 |
| file_count | **是** | 文件数量 |

### get_image
**获取图片**

| 参数 | 必填 | 说明 |
|---|---|---|
| file | 否 | 文件路径、URL或Base64 |
| file_id | 否 | 文件ID |

### get_online_file_msg
**获取在线文件消息**

| 参数 | 必填 | 说明 |
|---|---|---|
| user_id | **是** | 用户 QQ |

### get_private_file_url
**获取私聊文件URL**

| 参数 | 必填 | 说明 |
|---|---|---|
| file_id | **是** | 文件ID |

### get_record
**获取语音**

| 参数 | 必填 | 说明 |
|---|---|---|
| file | 否 | 文件路径、URL或Base64 |
| file_id | 否 | 文件ID |
| out_format | **是** | 输出格式 |

### move_group_file
**移动群文件**

| 参数 | 必填 | 说明 |
|---|---|---|
| group_id | **是** | 群号 |
| file_id | **是** | 文件ID |
| current_parent_directory | **是** | 当前父目录 |
| target_parent_directory | **是** | 目标父目录 |

### send_online_file
**发送在线文件**

| 参数 | 必填 | 说明 |
|---|---|---|
| user_id | **是** | 用户 QQ |
| file_path | **是** | 本地文件路径 |
| file_name | 否 | 文件名 (可选) |

### send_online_folder
**发送在线文件夹**

| 参数 | 必填 | 说明 |
|---|---|---|
| user_id | **是** | 用户 QQ |
| folder_path | **是** | 本地文件夹路径 |
| folder_name | 否 | 文件夹名称 (可选) |

### upload_file_stream
**上传文件流**

| 参数 | 必填 | 说明 |
|---|---|---|
| stream_id | **是** | 流 ID |
| chunk_data | 否 | 分块数据 (Base64) |
| chunk_index | 否 | 分块索引 |
| total_chunks | 否 | 总分块数 |
| file_size | 否 | 文件总大小 |
| expected_sha256 | 否 | 期望的 SHA256 |
| is_complete | 否 | 是否完成 |
| filename | 否 | 文件名 |
| reset | 否 | 是否重置 |
| verify_only | 否 | 是否仅验证 |
| file_retention | **是** | 文件保留时间 (毫秒) |

### upload_group_file
**上传群文件**

| 参数 | 必填 | 说明 |
|---|---|---|
| group_id | **是** | 群号 |
| file | **是** | 资源路径或URL |
| name | **是** | 文件名 |
| folder | 否 | 父目录 ID |
| folder_id | 否 | 父目录 ID (兼容性字段) |
| upload_file | **是** | 是否执行上传 |

### upload_private_file
**上传私聊文件**

| 参数 | 必填 | 说明 |
|---|---|---|
| user_id | **是** | 用户 QQ |
| file | **是** | 资源路径或URL |
| name | **是** | 文件名 |
| upload_file | **是** | 是否执行上传 |

### cancel_online_file
**取消在线文件**

| 参数 | 必填 | 说明 |
|---|---|---|
| user_id | **是** | 用户 QQ |
| msg_id | **是** | 消息 ID |

### clean_stream_temp_file
**清理流式传输临时文件**

无参数（body 传 `{}` 或省略）。

### receive_online_file
**接收在线文件**

| 参数 | 必填 | 说明 |
|---|---|---|
| user_id | **是** | 用户 QQ |
| msg_id | **是** | 消息 ID |
| element_id | **是** | 元素 ID |

### refuse_online_file
**拒绝在线文件**

| 参数 | 必填 | 说明 |
|---|---|---|
| user_id | **是** | 用户 QQ |
| msg_id | **是** | 消息 ID |
| element_id | **是** | 元素 ID |

### rename_group_file
**重命名群文件**

| 参数 | 必填 | 说明 |
|---|---|---|
| group_id | **是** | 群号 |
| file_id | **是** | 文件ID |
| current_parent_directory | **是** | 当前父目录 |
| new_name | **是** | 新文件名 |

### test_download_stream
**测试下载流**

| 参数 | 必填 | 说明 |
|---|---|---|
| error | 否 | 是否触发测试错误 |

### trans_group_file
**传输群文件**

| 参数 | 必填 | 说明 |
|---|---|---|
| group_id | **是** | 群号 |
| file_id | **是** | 文件ID |

> 本文件未涵盖的接口/规则以 napcat-api-source.md（全量）与 INDEX.md 为准，勿凭猜测构造参数。
