# NapCat 接口：媒体·频道·空间·其他（主文档：地址与参数）

> 适用版本：NapCat main @ commit `ba0a53d`（2026-10-29 自官方仓库 packages/napcat-onebot/action 提取）；容器版本可能存在代差，以 `get_version_info` 实测为准。

> 地址由部署配置注入，占位符 `{NAPCAT_BASE}` 指向 napcat 的 OneBot HTTP 服务；本公共仓库不记载真实地址。

> 响应为统一信封 `{status, retcode, data, wording, echo}`；retcode 全表、返回值示例、排错见副文档 **media-detail.md** 同名小节。

> ⚠ 维护约定：agent 实际调用与本文档不符时（容器版本代差/字段出入/新增接口），**可直接修订本文档**，并在修订处注明实测容器版本（`get_version_info`）与日期。

## 接口一览（44 个）

| 接口 | 功能 |
|---|---|
| `add_custom_face` | 添加自定义表情 |
| `check_url_safely` | URL安全检测 |
| `create_collection` | 创建收藏 |
| `del_group_album_media` | 删相册媒体 |
| `delete_custom_face` | 删自定义表情 |
| `delete_qzone_msg` | 删QQ空间帖 |
| `get_collection_list` | 收藏列表 |
| `get_group_album_media_list` | 相册媒体列表 |
| `get_guild_list` | 频道列表 |
| `get_guild_service_profile` | 频道服务资料 |
| `get_online_clients` | 在线客户端 |
| `get_qun_album_list` | 群相册列表 |
| `get_rkey` | 取图片rkey |
| `get_rkey_server` | 取rkey服务器信息 |
| `get_robot_uin_range` | 机器人号段 |
| `send_qzone_msg` | QQ空间发帖 |
| `set_custom_face_desc` | 改自定义表情描述 |
| `set_group_album_media_like` | 相册点赞 |
| `upload_image_to_qun_album` | 传图到群相册 |
| `upload_images_to_qun_album` | 批量传图到群相册 |
| `upload_video_to_qun_album` | 传视频到群相册 |
| `.ocr_image` |  |
| `cancel_group_album_media_like` |  |
| `comment_qzone_public_feed` |  |
| `delete_qzone_public_comment` |  |
| `delete_qzone_public_reply` |  |
| `do_group_album_comment` |  |
| `fetch_custom_face` |  |
| `fetch_custom_face_detail` |  |
| `forward_qzone_public_feed` |  |
| `get_qzone_public_capabilities` |  |
| `get_qzone_public_comments` |  |
| `get_qzone_public_feed_detail` |  |
| `get_qzone_public_feeds` |  |
| `get_qzone_public_replies` |  |
| `nc_get_packet_status` |  |
| `nc_get_rkey` |  |
| `ocr_image` |  |
| `reply_qzone_public_feed` |  |
| `set_qzone_public_comment_like` |  |
| `set_qzone_public_follow` |  |
| `set_qzone_public_like` |  |
| `set_qzone_public_upvote` |  |
| `translate_en2zh` |  |

## 接口与请求参数

> 调用地址统一为 `POST {NAPCAT_BASE}/<接口名>`，body 为 JSON；下列参数表即 body 字段。

### add_custom_face
**获取自定义表情详情**

| 参数 | 必填 | 说明 |
|---|---|---|
| count | **是** | 获取数量 |

### check_url_safely
**检查URL安全性**

| 参数 | 必填 | 说明 |
|---|---|---|
| url | **是** | 要检查的 URL |

### create_collection
**创建收藏**

| 参数 | 必填 | 说明 |
|---|---|---|
| rawData | **是** | 原始数据 |
| brief | **是** | 简要描述 |

### del_group_album_media
**删除群相册媒体**

| 参数 | 必填 | 说明 |
|---|---|---|
| group_id | **是** | 群号 |
| album_id | **是** | 相册ID |
| lloc | **是** | 媒体ID (lloc) |

### delete_custom_face
**获取自定义表情详情**

| 参数 | 必填 | 说明 |
|---|---|---|
| count | **是** | 获取数量 |

### delete_qzone_msg
**删除QQ空间说说**

| 参数 | 必填 | 说明 |
|---|---|---|
| tid | **是** | 说说 tid (来自 get_qzone_msg_list / send_qzone_msg) |

### get_collection_list
**获取收藏列表**

| 参数 | 必填 | 说明 |
|---|---|---|
| category | **是** | 分类ID |
| count | **是** | 获取数量 |

### get_group_album_media_list
**获取群相册媒体列表**

| 参数 | 必填 | 说明 |
|---|---|---|
| group_id | **是** | 群号 |
| album_id | **是** | 相册ID |
| attach_info | 否 | 附加信息（用于分页） |

### get_guild_list
**获取频道列表**

无参数（body 传 `{}` 或省略）。

### get_guild_service_profile
**获取频道个人信息**

无参数（body 传 `{}` 或省略）。

### get_online_clients
**获取在线客户端**

无参数（body 传 `{}` 或省略）。

### get_qun_album_list
**获取群相册列表**

| 参数 | 必填 | 说明 |
|---|---|---|
| group_id | **是** | 群号 |
| attach_info | 否 | 附加信息（用于分页，从上一次返回结果中获取） |

### get_rkey
**获取扩展 RKey**

无参数（body 传 `{}` 或省略）。

### get_rkey_server
**获取 RKey 服务器**

无参数（body 传 `{}` 或省略）。

### get_robot_uin_range
**获取机器人 UIN 范围**

无参数（body 传 `{}` 或省略）。

### send_qzone_msg
**发表QQ空间说说**

| 参数 | 必填 | 说明 |
|---|---|---|
| content | **是** | 说说正文 |
| images | 否 |  |
| ugc_right | 否 | 查看权限: 1所有人可见 4好友可见 16部分好友可见 64仅自己可见 128部分好友不可见 |
| target_uins | 否 | ugc_right为16/128时, 权限作用的QQ号数组 |

### set_custom_face_desc
**获取自定义表情详情**

| 参数 | 必填 | 说明 |
|---|---|---|
| count | **是** | 获取数量 |

### set_group_album_media_like
**点赞群相册媒体**

| 参数 | 必填 | 说明 |
|---|---|---|
| group_id | **是** | 群号 |
| album_id | **是** | 相册ID |
| batch_id | **是** | batch_id |
| lloc | 否 | lloc，若对整个上传操作则不填 |

### upload_image_to_qun_album
**上传图片到群相册**

| 参数 | 必填 | 说明 |
|---|---|---|
| group_id | **是** | 群号 |
| album_id | **是** | 相册ID |
| album_name | **是** | 相册名称 |
| file | **是** | 图片路径、URL或Base64 |

### upload_images_to_qun_album
**上传多张图片到群相册**

| 参数 | 必填 | 说明 |
|---|---|---|
| group_id | **是** | 群号 |
| album_id | **是** | 相册ID |
| album_name | **是** | 相册名称 |
| files | **是** | 图片路径、URL或Base64 数组，一次上传多张 |

### upload_video_to_qun_album
**上传视频到群相册**

| 参数 | 必填 | 说明 |
|---|---|---|
| group_id | **是** | 群号 |
| album_id | **是** | 相册ID |
| album_name | **是** | 相册名称 |
| file | **是** | 视频路径、URL或Base64 |

### .ocr_image
**图片 OCR 识别**

| 参数 | 必填 | 说明 |
|---|---|---|
| image | **是** | 图片路径、URL或Base64 |

### cancel_group_album_media_like
**点赞群相册媒体**

| 参数 | 必填 | 说明 |
|---|---|---|
| group_id | **是** | 群号 |
| album_id | **是** | 相册ID |
| batch_id | **是** | batch_id |
| lloc | 否 | lloc，若对整个上传操作则不填 |

### comment_qzone_public_feed
**评论空友爱看动态**

| 参数 | 必填 | 说明 |
|---|---|---|
| feed | **是** | `QzonePublicFeedSchema` |
| content | **是** | `QzonePublicContentSchema }` |

### delete_qzone_public_comment
**删除空友爱看评论**

| 参数 | 必填 | 说明 |
|---|---|---|
| feed | **是** | `QzonePublicFeedSchema` |
| comment | **是** | `QzonePublicCommentSchema }` |

### delete_qzone_public_reply
**删除空友爱看回复**

| 参数 | 必填 | 说明 |
|---|---|---|
| feed | **是** | `QzonePublicFeedSchema` |
| comment | **是** | `QzonePublicCommentSchema` |
| reply | **是** | `QzonePublicReplySchema }` |

### do_group_album_comment
**发表群相册评论**

| 参数 | 必填 | 说明 |
|---|---|---|
| group_id | **是** | 群号 |
| album_id | **是** | 相册 ID |
| lloc | 否 | 图片 ID；不传或为空时评论整个上传批次，此时必须提供 batch_id |
| batch_id | 否 | 上传批次 ID，可取自 get_group_album_media_list 返回的 batch.link_id 或 media[].batch_id |
| content | **是** | 评论内容 |

### fetch_custom_face
**获取自定义表情**

| 参数 | 必填 | 说明 |
|---|---|---|
| count | **是** | 获取数量 |

### fetch_custom_face_detail
**获取自定义表情详情**

| 参数 | 必填 | 说明 |
|---|---|---|
| count | **是** | 获取数量 |

### forward_qzone_public_feed
**转发空友爱看动态**

| 参数 | 必填 | 说明 |
|---|---|---|
| feed | **是** | `QzonePublicFeedSchema` |
| reason | 否 | 转发附言，默认空字符串；数字或布尔值会转为文本 |

### get_qzone_public_capabilities
**获取空友爱看接口能力**

无参数（body 传 `{}` 或省略）。

### get_qzone_public_comments
**获取空友爱看评论**

| 参数 | 必填 | 说明 |
|---|---|---|
| feed | **是** | `QzonePublicFeedSchema` |
| cursor | **是** | 动态详情或上一评论页返回的非空 attach_info；数字或布尔值会转为文本 |

### get_qzone_public_feed_detail
**获取空友爱看动态详情**

| 参数 | 必填 | 说明 |
|---|---|---|
| feed | **是** | `QzonePublicFeedSchema }` |

### get_qzone_public_feeds
**获取空友爱看动态**

| 参数 | 必填 | 说明 |
|---|---|---|
| cursor | 否 | 上一页返回的非空 next_cursor，首次请求可省略；数字或布尔值会转为文本 |

### get_qzone_public_replies
**获取空友爱看评论回复**

| 参数 | 必填 | 说明 |
|---|---|---|
| feed | **是** | `QzonePublicFeedSchema` |
| comment | **是** | `QzonePublicCommentSchema` |
| cursor | 否 | 回复分页游标，默认为空字符串；空字符串时使用 comment.reply_attach_info；数字或布尔值会转为文本 |
| page_size | 否 | 每页回复数量，默认 20；有限数字或非空数值字符串，向零截断后应大于等于 1 |

### nc_get_packet_status
**获取Packet状态**

无参数（body 传 `{}` 或省略）。

### nc_get_rkey
**获取 RKey**

无参数（body 传 `{}` 或省略）。

### ocr_image
**图片 OCR 识别**

| 参数 | 必填 | 说明 |
|---|---|---|
| image | **是** | 图片路径、URL或Base64 |

### reply_qzone_public_feed
**回复空友爱看评论**

| 参数 | 必填 | 说明 |
|---|---|---|
| feed | **是** | `QzonePublicFeedSchema` |
| comment | **是** | `QzonePublicCommentSchema` |
| content | **是** | `QzonePublicContentSchema` |
| reply | 否 | `QzonePublicReplySchema` |

### set_qzone_public_comment_like
**设置空友爱看评论或回复赞**

| 参数 | 必填 | 说明 |
|---|---|---|
| feed | **是** | `QzonePublicFeedSchema` |
| comment | **是** | `QzonePublicCommentSchema` |
| reply | 否 | `QzonePublicReplySchema` |
| enable | **是** | `QzonePublicEnableSchema` |

### set_qzone_public_follow
**蹲或取消蹲空友爱看作者**

| 参数 | 必填 | 说明 |
|---|---|---|
| feed | **是** | `QzonePublicFeedSchema` |
| enable | **是** | `QzonePublicEnableSchema }` |

### set_qzone_public_like
**设置空友爱看普通赞**

| 参数 | 必填 | 说明 |
|---|---|---|
| feed | **是** | `QzonePublicFeedSchema` |
| enable | **是** | `QzonePublicEnableSchema }` |

### set_qzone_public_upvote
**推或取消推空友爱看动态**

| 参数 | 必填 | 说明 |
|---|---|---|
| feed | **是** | `QzonePublicFeedSchema` |
| enable | **是** | `QzonePublicEnableSchema }` |

### translate_en2zh
**英文单词翻译**

| 参数 | 必填 | 说明 |
|---|---|---|
| words | **是** | 待翻译单词列表 |

> 本文件未涵盖的接口/规则以 napcat-api-source.md（全量）与 INDEX.md 为准，勿凭猜测构造参数。
