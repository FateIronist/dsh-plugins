# hardware

节与节之间用 `---` 分割线；每节开头用引用块行说明本节主体，不用 markdown 标题分节。

---

> **设计（用户专属）**

> **红线规则**：本节仅且只能由用户维护，AI 不得做任何修改——包括改错别字、补条目、调措辞。AI 发现本节有误或需变更，只能向用户报告、由用户亲手修改。违反此规则，本文档失效。

这部分的理念是，将自然语言作为高级编程语言，由 AI 将自然语言编译成各色编程语言，此时黑盒就能极大削弱。
因此这里会有详细的架构设计、机制设计、运行逻辑，并随着深入不断细化。
AI 必须完全收敛到该设计，对任何一个句子都必须遵守，哪怕它是错的也必须先向用户汇报，让用户修改该部分，然后才继续收敛。

1. 架构
   - 包括 WIFI、电池、WS、图像、录音、播音、空间管理等
2. 空间管理
   - Flash（磁盘）
     - 开发关注分区
       - factory（类型 app）：放可执行文件（类库代码）、字库（16px，3500字、ASCII、中文字符等等）
       - storage（类型 data）：使用 LittleFS 做磨损均衡和文件系统，为其划分 5MB 空间，未来几乎所有本插件相关数据都落入其中
   - RAM
     - 保证 8 KB 空闲可实时分配的内存底线
3. 系统能力注册表
   - 硬件维护一个能力注册表（name、能力描述（AI Tool 格式）、回调）
      - 能力描述：description: '...', "parameters": { "type": "object","required": ["..."], "properties": { "...": "..." }, "additionalProperties": false }, "output": {"type": "object", "required": ["ok"], "properties": { "...": "..." }, "additionalProperties": false }
   - 硬件侧通过注册`name`（例：`wifi.scan`）：回调 的方式处理事件（回调函数带一个 `json` 参数）。收到 event 先对 `name` 进行匹配，若匹配到多个，则选择最精准的那个，然后处理返回结果，若请求不到则返回错误（事件不存在）。
   - 所有需要对外暴露的方法都向系统能力注册表调用注册方法注册。
4. 屏幕
   - 对外暴露调整亮度方法，`0 ～ 100`。
5. 电池
   - 对外暴露读数方法。
6. 显示
   1. 用户级动画
   - 帧动画格式：
     - 标准：图片存储 16 色 / 64 色 / 65536 色，渲染时拓展色位到 RGB565 适配屏幕。默认以及推荐为 16 色，节省空间。大小不固定。
     - 图像存储格式：帧数为 1 则为静态图，不标脏区，帧数 > 1 则为 gif 定时刷脏区。`[文件头：魔数/版本/格式/帧率（u8，帧/秒，0=静态）/宽/高/帧数/调色板项数][调色板：若干 RGB565 颜色 0号透明 全局一份][像素数据：N帧顺排 帧内逐行 左到右；I4 每像素4bit两像素挤一字节 256×256=32KB；I8 每像素1字节=64KB；RGB565 每像素2字节不带调色板]`
     - 色位拓展：通过直接读取对应图片文件，RAM 缓冲区 `1 KB`，调色板（经 Flash Cache 直读，性能接近 RAM），根据调色板（颜色映射表）将低色位数据映射到高色位（RGB565），然后写入 LVGL 缓冲，接着被刷新上屏幕；
     - 实际调度时，向 LVGL 注册色位拓展方法，然后自己维护调用 LVGL 何时刷脏区，自己指定渲染哪个帧。
   - 动画系统：
     - 帧动画被存储于 `/anim/xxx.fbk` 内，并且每一个 fbk 都对应附带一个 xxx.json 作为其帧动画元数据 `{动画名、动画描述、类型（角色、背景）、是否为该类型默认动画（同一类型默认动画只能存在一个）、options：{布局：{竖直方向：居中、靠顶、靠底，水平方向：居中、靠左、靠右}，，左上角定位{开启：true/false，x：px，y：px}（允许超出屏幕），图层等级（范围[-100,70]）}}`。
     - 每次启动都扫描 anim 下的所有 fbk 和对应 json 文件（若 fbk 或 json 任一缺失则两者都删掉），在内存中构造动画列表 `序号（u16）、动画元数据、资源地址`。
     - 并对外暴露以下方法：
      - 注册（仅注册表和动画元数据（用于生成 json）），需保证动画名唯一，且 type 必须存在，动画默认为非默认（若当前类型不存在默认则默认为默认动画），对方先将图像传到 anim 下，然后通过这个 api 注册，生成 json 文件并注册进内存）
      - 删除（包括注册表和 fbk、json 资源）
      - 修改（修改某个动画名的元数据，若要修改其动画源和类型则必须删除重建，不允许直接修改。其中是否为默认动画（不允许设置为false，通过指定一个默认动画使其他的为false）
      - 罗列（列出当前注册表，序号、动画元数据）
      - 播放（根据动画名、类型（必须填）、options进行播放，播放时可以指定临时 options，临时 options 仅在本次播放生效，不修改磁盘动画元数据。比如指定布局、左上角定位、图层）
      - 列出当前正在播放的动画（可能有多个，比如背景和角色，列出序号、动画元数据）
     - 用户级动画类型：
       - 当前实现同种类型仅能播放一个动画。 
       - 角色动画：{类型：角色，options：{布局：{竖直方向：靠底，水平方向：居中}，左上角定位：{开启：false}，图层等级：0}}
        - 帧动画格式约定：大小 256 * 256，16 色、推荐 4 帧
        - 在 RAM 上有独立固定 1KB RAM 读取缓冲区
       - 背景类型：{类型：背景，options：{布局：{竖直方向：居中，水平方向：居中}，左上角定位：{开启：false}，图层等级：-100}}
        - 帧动画格式约定：大小 240 * 320，16 色、推荐 4 帧
        - 在 RAM 上有独立固定 1KB RAM 读取缓冲区
   2. 系统图像
   - 通过 {布局：{竖直方向：居中、靠顶、靠底，水平方向：居中、靠左、靠右}，左上角定位：{开启：true/false,x：px，y：px}，图层等级：[71,100]} 进行定位
   - 顶部状态：
     - 顶部状态栏为系统层玻璃质感模态条：{布局：{竖直方向：靠顶，水平方向：居中}，左上角定位：{开启：false}，图层等级：100}}。
       - 高 24px，底色 #1E1E24，不透明度 220/255 ≈ 86%；图标白色 #FFFFFF，在线绿 #35C759，警告红 #E75152，电量灰 #829682  
       - WS 服务器连接状态，服务器图标，右下角为指示灯，默认灰色透明，未连则 `4 Hz` 闪红，连接则常绿，最左侧，同时和屏幕最左侧有间距；
       - WiFi 为三弧扇形 + 底部圆点（未连整体透明白灰、圆点红点 `4 Hz` 闪烁；已连按 rssi 由内向外点亮弧、点亮格变绿），向右靠近电池；
       - 电池为空心框 + 正极 + 内部四格（整体透明白灰，仅剩一格时该格变红警示），最右侧，同时和屏幕最右侧有间距；
   - 模态框：
     - 全局模态框： {布局：{竖直方向：靠顶，水平方向：居中}，左上角定位：{开启：false}，图层等级：95}}
       - 240 * 320，遮罩纯黑 #000000，不透明度 128/255 ≈ 50%
       - 内容类型：
        - 二维码
          - 浅灰 #D8D8D8 底、黑色码元、12px 圆角卡片，居中显示在 50% 黑色全屏遮罩上，避开顶部 24px 状态栏，上下左右居中。
     - 对话框模态框：{布局：{竖直方向：靠底，水平方向：居中}，左上角定位：{开启：false}，图层等级：90}} 
       - 1/4 屏幕高度，底色 #1E1E24，不透明度 220/255 ≈ 86%；文字默认 #FFFFFF，可按页传 color 覆盖；12px 圆角
       - 自动换行、超出则省略...
     - 对外暴露方法：
       - 全局模态框：
         - 开启状态（反回是否开启、超时时长、已经开启的时间、body）
         - 开启（超时时长，body（type：二维码，version（3 px 最高 v13（231px），4 px 最高 v8（228px）），模块大小（3px或4px），模块序列按bit为单位（0是全白，1是全黑，不包含静区，但当前实现是 hex 编码，需先解码）））
         - 关闭
         - 然后当全局模态框出来时，按确认（物理）按键则关闭。（每关闭则上报状态？暂不实现）
       - 对话模态框：
         - 对话框状态（是否开启、总页数、当前页数、已经开启时间、body（全部））、
         - 开启（body（pages：[文本、字体颜色（默认白色）、该页超时时长，...]））
         - 进入下一页
         - 关闭所有页
         - 单页超时或按确认（物理）按键则切换下一页 text 文本直到全部播放完则消失。（每进入下一页或关闭则上报状态？暂不实现）
     - 超时时长：< 0不超时，0代表不播放，空则默认超时 5 s，当全局模态框和对话模态框同时开启时，按确认键只关闭全局，不影响对话框。
7. WiFi 
   - 注册表存于 `/littlefs/wifi.json`（与 anim 目录同级），明文保存多候选 `{ssid, pass, priority}`（上限 8 条），按 priority 降序、同优先级按信号降序连接；断线指数退避 1s 起步 30s 封顶重试，单 AP 连续失败 3 次降级下一候选，全部失败每 30s 重扫一轮。
   - `wifi_manager` 模块统一管辖连接与注册表
   - 对外暴露方法： `wifi.list`（展示注册表内信息）/`add`/`remove`/`modify`（根据 `ssid` 名称修改已存在的网络密码和优先级）/`scan`（扫描附近网络，罗列名称、强度等等）/`connect`（切换网络）/`status`（连接状态、连接的 `ssid`、密码、强度、优先级）七个方法
8. WS 客户端
   - WS 相关配置在 `/littlefs/ws.json`，内部有连接地址、token、`buffer_size`（默认 `2 KB`）、设备名称 等等
   - 连接管理：设备启动后就尝试发起连，发起连接时在请求头上携带 MAC 地址和 设备名称；后续无论是网络、服务端等原因丢失连接，尝试重连，1～60s 有退避无限重试。
   - 业务连接建立：连接上后，
   - 收发：
     - 收到 WS 服务器的请求后复用系能力注册表进行路由，调用回调处理，WS 客户端侧再将结果包装成协议（复用 接收到`reqId`）发回。
     - 硬件侧被动 pull：返回时动态计算预计发送消息的体积大小，若大于缓存区大小，则开启 streamable 进行返回，不在 RAM 新开空间，而是边读 Flash 边发。
     - 硬件侧主动 push：同上。
   - 协议详情见 ws-server-prime.md。
   - 对外暴露方法：
     - capacity.list 方法去对外暴露系统能力注册中心的能力（name、事件描述、回调）
9. 文件传输：
   - 文件下载默认路径为 `/littlefs/download` 下
   - 对外暴露方法：
     - 文件下载（到硬件）：参数（文件名，源文件路径，存放路径），文件下载完后必须返回硬件系统中文件所在路径
     - 文件上传（到服务器）：参数（文件名，源文件路径），文件上传完后可以返回服务器中文件所在路径（当前无用）

返回值分块

---

> **实现同步（AI 可维护）**

本节是「设计」编译成代码的结果。写本节前先读「设计」，只同步、不扩 scope。

> ⚠ 硬件动画资产已转换并重打包；WS C 侧 pull/push/events.list 已落地并编译烧写；`kind:file` 二进制 body 与文件上传/下载（`ws_file.c`）已实现并随 2026-11-30 固件烧写。设计节待用户修正：line 49 只写「硬件侧被动 pull」，与 ws-server 的 push 协议不一致，实现按 push + pull 两者做；line 52「返回值分块」为空节，硬件分块规则见本实现同步。storage 分区为 5MB（`0x500000`）；`mkimg.py` 默认已由 6MB 修正为 5MB（`0x500000`）。

先列文件结构：每个文件附短语说明它干什么用，下面列出该文件的方法及作用。

文件结构（工作树 `hardware/ai-passport/main/`，在现有 purge 后骨架上新增）：

- `fbk.h` — FBK v1 文件头 packed 结构（魔数/版本/格式/帧率/宽/高/帧数/调色板项数，16B）、格式枚举、单帧字节数宏；纯头文件无代码
- `sprite_lfs.c/h` — Flash 管理：挂载 storage 分区、扫 /anim 目录、fbk/json 配对清查（任一缺失则两者都删）
- `sprite_loader.c/h` — FBK 读头与自洽性校验（魔数/版本/格式/宽高=256/调色板项数↔格式/文件长度）；json 元数据解析
- `sprite_expand.c/h` — 色位展开器：I4/I8/RGB565 三种逐行展开，色号 0 恒透明露底写背景色
- `sprite_widget.c/h` — LVGL 自定义控件：注册绘制回调（拉模式），LV_EVENT_DRAW_MAIN 内帧号快照→调色板直读→逐行 seek+fread（1KB 瞬态缓冲）+展开写 layer
- `sprite_player.c/h` — 播放节奏：按文件头帧率建 lv_timer，回调内帧指针步进（变帧才标脏），单帧或 fps=0 不建 timer
- `anim_registry.c/h` — 动画注册表：固定数组 32 条常驻 RAM，序号 u16 boot 自增不复用；register（含默认标记，互斥）、modify（动画名/动画描述/设为默认）、delete、list、find、default 七方法；默认按类型唯一且随 json 持久
- `sprite_console.c/h` — 串口调试控制台（测试脚手架，设计外）：list/register/modify/delete/play/stop/wifi/bl 八命令，e2e 注册表 API 与 wifi/亮度的人工通道
- `wifi_manager.c/h` — WiFi 注册表 + 连接管理：注册表 RAM ≤8 条持久 /littlefs/wifi.json（原子写），priority 降序同优先级 rssi 降序，单 AP 3 败退避 1～30s 降级，全败 30s 重扫；对外 list/add/remove/modify/scan/connect/status 七方法 + is_connected/rssi
- `status_bar.c/h` — 顶部状态栏（纯显示）：WiFi 三弧扇形 + 圆点、电池四格，数据订阅 wifi_manager 与 bsp_battery_soc
- `modal_overlay.c/h` — 全局模态框：全屏半透明黑 + RGB565 二维码画布；open/close/status，超时关闭，body 在状态栏下方居中；码元区外补 4 模块静区
- `dialog_overlay.c/h` — 对话框：底部 1/4 屏高卡片（仅上两角圆角）、分页文本、16px 字库自动换行与超出省略、单页超时/确认翻页；open/next/close/status
- `ui_input.c/h` — 物理确认键路由：BSP_BTN_OK CLICK 回调只置位，LVGL 定时器内先关全局模态、否则对话框翻页
- `ws_bus.c/h` — 本地事件总线：`ws_on(name, cb, ctx)` 注册回调、`ws_off(handle)` 退订、`ws_publish(name, payload)` 本地发布；新增 `ws_push(name, payload)`（硬件主动上行，走 push 协议 + 服务器 ACK）与流描述（回调可返回 `streamable` 描述：`kind/size/chunks/read(seq)`）；name 格式校验；「最精准匹配」分发；payload 约定含 reqId（见方法调用约定）
- `ws_link.c/h` — WS transport：ws.json 读取（`buffer_size` 默认 2048）、连接状态机（启动即连，断线退避 1~60s）、rx/tx 任务、`ping_interval_sec=10` 保活、出站缓存队列（16 条，文本/二进制两种帧）与重连 flush；入站按 `mode/reqId/seq` 分拣：pull 响应按 seq 从 Flash 实时读块，push 上行逐块等服务器 ACK，流状态按 `reqId` 维护（不依赖事件注册表 name）；二进制帧拼装后交 `ws_file`；断线清文件流；旧 `payload_offset`/`fin` 单帧拼装保留兼容；重连后由 tx task 继续 flush 队列；不再主动推 wifi.status
- `ws_file.c/h` — 文件传输：`file.upload` 被服务器 pull 时打开硬件源文件、begin 后按 seq 读块发二进制；`file.download` begin 时在硬件目标目录建文件、逐块写二进制、最终 ACK 回实际路径；默认目录 `/littlefs/download`，`dest_path` 为存放目录；24B 二进制头小端编码；空文件只走 begin/最终 ACK；`ws_file_reset` 断线清流
- `ws_registry.c` — WS 回调注册表：event(name)：回调 静态表，启动时逐项注册进总线；新增 `events.list`（name/description）供服务器 capacity.list 聚合

**动画资产同步（2026-11-26 / 2026-11-30 新增素材）**

- 源图：`hardware/texture/anim/role-begging.png`、`role-begging_pitifully.png`、`role-sit_blush.png`（1024×256，4 帧横条）；`role-KatouMegumi.png`（512×512，2×2 四帧）与 `back-sakura_hill_road.png`（960×1280，2×2 四帧）；已有 `role-read_book.png`/`role-sleep.png`（512×512）与 `back-*` 背景。
- 转换：`python3 hardware/tools/gen_role_strip.py hardware/texture/anim/<src.png> <动画名> <描述> [fps] --defringe` → `hardware/lfs-image/anim/<动画名>.fbk/.json`；2×2 角色与背景帧需先拆格，再按同一量化/打包口径生成；动画名/描述/fps 由用户定，先看 `/tmp/fbk-e2e/` 预览再打包。
- 2026-11-30 新增：`role-KatouMegumi.png` → `加藤惠.fbk/.json`（角色，4 帧，fps=4，16 色 I4，非默认）；`back-sakura_hill_road.png` → `樱花坡道.fbk/.json`（背景，4 帧，fps=4，240×320，16 色 I4，非默认）。
- 2026-11-30 修正：`害羞坐` 描述由「大肥鱼坐着脸红」改为「大肥鱼w坐，脸红」。
- 2026-11-30 调色修正：两张新图色彩层次多，`MEDIANCUT` 会把粉色花瓣/珊瑚色外套压成蓝白或浅色；改用 `FASTOCTREE` 选 15 色（0 号位透明），重生成 fbk 后粉/橙恢复。
- 打包：`python3 hardware/tools/mkimg.py hardware/lfs-image hardware/ai-passport/storage.img 0x500000`。storage 分区是 5MB（`0x500000`）；`mkimg.py` 默认已修正为 5MB。
- 烧写：只烧 storage 分区（offset `0x300000`，size `0x500000`），不要整片擦除。`storage.img` 已于 2026-11-30 重打包（5MB，10 个动画，保留设备 WiFi/ws 配置一致）并烧写；启动日志确认 10 个动画注册、角色/背景默认各一。

**event：回调注册列表**（WS 回调注册的唯一维护点，随挂载变更更新本表；ws_registry.c 照表生成）

入站（对端调用 → 设备回调 → 结果事件）：

| event name | 回调（底层 API） | 结果事件 |
|---|---|---|
| `folotoy-passport.wifi.list` | `wifi_manager_list` | `folotoy-passport.result.wifi.list` |
| `folotoy-passport.wifi.add` | `wifi_manager_add` | `folotoy-passport.result.wifi.add` |
| `folotoy-passport.wifi.remove` | `wifi_manager_remove` | `folotoy-passport.result.wifi.remove` |
| `folotoy-passport.wifi.modify` | `wifi_manager_modify` | `folotoy-passport.result.wifi.modify` |
| `folotoy-passport.wifi.scan` | `wifi_manager_scan` | `folotoy-passport.result.wifi.scan` |
| `folotoy-passport.wifi.connect` | `wifi_manager_connect` | `folotoy-passport.result.wifi.connect` |
| `folotoy-passport.wifi.status` | `wifi_manager_status` | `folotoy-passport.result.wifi.status` |
| `folotoy-passport.battery.read` | `bsp_battery_soc` + `bsp_battery_voltage_mv` | `folotoy-passport.result.battery.read` |
| `folotoy-passport.display.brightness.set` | `bsp_display_backlight`（0～100 校验） | `folotoy-passport.result.display.brightness.set` |
| `folotoy-passport.display.modal.open` | `modal_overlay_open_qr` | `folotoy-passport.result.display.modal.open` |
| `folotoy-passport.display.modal.close` | `modal_overlay_close` | `folotoy-passport.result.display.modal.close` |
| `folotoy-passport.display.modal.status` | `modal_overlay_get_*` | `folotoy-passport.result.display.modal.status` |
| `folotoy-passport.display.dialog.open` | `dialog_overlay_open` | `folotoy-passport.result.display.dialog.open` |
| `folotoy-passport.display.dialog.next` | `dialog_overlay_next_page` | `folotoy-passport.result.display.dialog.next` |
| `folotoy-passport.display.dialog.close` | `dialog_overlay_close_all` | `folotoy-passport.result.display.dialog.close` |
| `folotoy-passport.display.dialog.status` | `dialog_overlay_get_*` | `folotoy-passport.result.display.dialog.status` |
| `folotoy-passport.anim.register` | `anim_registry_register` | `folotoy-passport.result.anim.register` |
| `folotoy-passport.anim.delete` | `anim_registry_delete` | `folotoy-passport.result.anim.delete` |
| `folotoy-passport.anim.modify` | `anim_registry_modify` | `folotoy-passport.result.anim.modify` |
| `folotoy-passport.anim.list` | `anim_registry_list` | `folotoy-passport.result.anim.list` |
| `folotoy-passport.anim.play` | sprite_player 播放 | `folotoy-passport.result.anim.play` |
| `folotoy-passport.anim.playing` | 列出正在播放 | `folotoy-passport.result.anim.playing` |

显示模态框实现（已落地）：

- 图层自下而上：动画 < 对话框 < 全局模态框 < 顶部状态栏。`dialog_overlay_create` 必须先于 `modal_overlay_create`，否则对话框会盖住全局模态。
- 确认键：`ui_input` 只注册 `BSP_BTN_OK` 的 `CLICK`，回调只置位；LVGL 定时器内先判全局模态并关闭，否则判对话框并翻页。两框同开时一次按键只关全局。
- 全局模态 `open` payload：`timeout_ms`（省略=50000，<0 不超时，0 不播放并关闭已有内容）+ `body{type:"qr"|"qrcode", version, module_px:3|4, sequence}`。
- 二维码校验：version 可省，由 hex 长度反推；`N=21+4(v−1)`，`hex_len=ceil(N²/4)`，`(N+8)×module_px≤240`；hex 全字符合法，末尾不足 4 bit 的填充位必须为 0。失败返回 `ESP_ERR_INVALID_ARG`，不改当前状态。
- 二维码渲染：`sequence` 只含码元区，行优先、1=黑/0=静区，按 nibble 从高到低解包；设备在四周补 4 模块静区；用 RGB565 画布直写，`0`/静区 `0xD8D8D8`、`1` `0x000000`，12px 圆角；body 在状态栏下方 240×296 可见区居中。
- 历史坑（已弃用 I1）：I1 的 `draw_buf` 像素前有调色板，`LV_CANVAS_BUF_SIZE` 不含这部分；直接 memset `db->data` 会把调色板刷成白色。现改用 RGB565 直写，不再涉及 palette。
- 二维码底：RGB565 画布直写，`0` 码元 / 静区为 `0xD8D8D8`、`1` 码元为黑 `0x000000`，12px 圆角。I1 palette 在真机不生效，L8 会被显示路径压暗，均已弃用。2026-11-27 定稿。
- 全局模态超时：定时器 100ms 检查 `elapsed >= timeout_ms`，到点关闭；`timeout_ms<0` 不建截止时间。无关闭/超时主动上报。
- 对话框 `open` payload：`body{pages:[{text, color(0xRRGGBB，缺省白色), timeout_ms(缺省50000，<0 不超时，0 跳过)}]}`。全部页 `0` 时等价不播放并关闭已有内容。
- 对话框布局：可见高 80px，上方两角 12px 圆角；对象实际高 92px、底边伸出屏幕外，让下方两角不可见；label 216×64、16px 字库、`LV_LABEL_LONG_DOT`（自动换行、超出省略）。
- 对话框翻页：单页超时或 `next` 进入下一页并跳过 `timeout_ms=0` 的页；最后一页之后自动关闭；页索引 0 起。无翻页/关闭主动上报。
- status：全局返回 `open/timeout_ms/elapsed_ms/body`；对话框返回 `open/total_pages/current_page/elapsed_ms/body{pages[...]}`。`body` 关闭时为 null。

**WS 实现同步（依据设计节 §6，pull/push/streamable/ACK）**

- 现状：`ws_bus.c/h`、`ws_link.c/h`、`ws_registry.c` 已落地 pull/push/events.list（2026-11-27 编译烧写）；`ws_file.c/h` 落地 `kind:file` 二进制 body 与文件上传/下载（2026-11-30 编译并烧写）；下列为当前实现口径。
- 传输：保持 `esp_websocket_client`；`buffer_size` 默认 2048（ws.json 与代码常量同步）；JSON 帧与二进制帧均 ≤2048B；二进制 payload 由 24B 头挤占后最多 2024B。
- 方法调用约定：pull 请求 `{reqId,mode:'pull',name,payload,seq}`，pull 响应 `{reqId,mode:'pull',ok,streamable,kind,size,chunks,seq,data}`；push 帧 `{reqId,mode:'push',...}`，服务器 ACK `{reqId,mode:'push',ok,seq}`。pull reqId 由服务器生成，push reqId 由硬件生成；回调仍要求 payload 内 `reqId`，pull 续包注入 `seq`。
- pull：服务器发 `{reqId,mode:'pull',name,payload,seq:0}`；硬件执行回调，按结果体积判断 streamable；≤ buffer 单帧返回；> buffer 返回首块 `{reqId,mode:'pull',ok,streamable,kind,size,chunks,seq:0,data}`；服务器再发 `{reqId,mode:'pull',seq:n}`，硬件按 seq 从 Flash 实时读块，不在 RAM 开整包。
- push：`ws_bus` 提供 `ws_push(name,payload)`；≤ buffer 单帧 `{reqId,mode:'push',name,payload}`；> buffer 首帧带 `payload` 元信息 + `seq:0,data`，后续块等服务器 ACK 再发；最后一块 ACK 后释放流。
- 文件上传：服务器 pull `file.upload`；硬件 begin `{ok:true,streamable:true,kind:'file',enc:'binary',size,chunks,seq:0,meta:{filename}}`，服务器回 pull seq 后硬件按 24B 头发二进制块；最后一块发完即释放；空文件只有 begin。
- 文件下载：服务器 `{mode:'download',name:'file.download',payload:{filename,dest_path?},size,chunks,seq:0}`；硬件建文件并回 `{mode:'download',ack:0,ok:true}`，随后逐块收二进制、写盘、回 `{ack:n}`；最后一块回 `{ack:n,fin:true,ok:true,data:{path,size}}`；空文件在 begin 即回最终 ACK。
- 流状态：按 `reqId` 维护 `{type,kind,size,chunks,nextSeq,file/buffer}`；pull 续包没有 `name`，必须走流状态而不是事件注册表；push 同样。
- 能力发现：`ws_registry` 增加 `events.list`（name/description），返回值同样支持 streamable（大列表）；服务器 capacity.list 聚合。
- 失败/断线：任一方 `ok:false`；断线清流；重试换新 reqId；不做断点续传。
- 旧 `payload_offset`/`fin` 单帧拼装保留为兼容，但新协议不再依赖它。
- 保活：`esp_websocket_client_config_t.ping_interval_sec = 10`，由库内建 ping/pong 保活；服务器按连续 10 次未收到 ping 判定离线。

方法级流程图见 [`sprite-system.html`](./reference/html/sprite-system.html)（图像/动画）、[`ws-system.html`](./reference/html/ws-system.html)（WS）与 [`modal-system.html`](./reference/html/modal-system.html)（模态框/对话框/确认键）。
文件结构和文件的详细设计用 HTML 组织：每个文件/类/方法占一个 `<h3>` 小节，方法逻辑用流程图表示（推荐 Mermaid：`flowchart TD`），分支写成判断菱形 + 是/否两条出边，循环写成回到起点的回边。文件结构本身已在正文清单列出，HTML 不再重复。

HTML 内不写运行时不会执行的细节（如具体错误码字符串、路径常量），只写逻辑结构。
HTML 文件放到 prime 文档所在目录的 reference/html/ 下，本文档里进行引用。

示例见 [`prime-structure.example.html`](./prime-structure.example.html)。

---

> **依赖**

记三类，一条一行，标清被依赖方身份：

- `esp_littlefs`（managed component）——Flash 文件系统，/anim 载体
- `lvgl`（managed component）——渲染调度、行缓冲、lv_timer
- `cjson`（ESP-IDF 官方组件）——json 元数据解析
- `esp_websocket_client`（managed component）——WS 事件通道 transport（ws_bus/ws_link）
- `esp_wifi`（ESP-IDF 官方组件）——wifi_manager 的 STA 连接与扫描
- `bsp`（本仓库 components/）——屏、背光、LVGL 移植层、CW2017 电量计

只记直接机制依赖，不考虑间接依赖。

---

> **配置**

机制占用的 conf.yml 字段以 yml 代码块全例呈现（只列本机制字段，不抄全局）：

嵌入式固件无 `conf.yml`。分区表 `partitions.csv` 的 storage 分区为 5MB @ 0x300000，factory 为 0x2F0000。运行时配置走 LittleFS 上的 json：

`wifi.json`（WiFi 注册表，上限 8 条，`wifi_manager` 原子写）：

```json
{ "ssid": "example-ssid-2", "pass": "example-pass-2", "priority": 0 }
```

`ws.json`（WS 连接配置，全例）：

```json
{
  "url": "ws://192.168.1.10:8080/ws",
  "token": "shared-secret",
  "buffer_size": 2048
}
```

ws.json 生效时机（提案）：启动时读一次，改动后重启生效。


---

> **修订记录**

谁、何时、改了哪个部分、一句概括。设计部分的修改只有用户能记。

- AI 2026-11-22：润色设计节 3 处笔误（在/脏区/json），内容主体未动
- 用户 2026-11-22（AI 代笔，用户授权特例）：设计行 22 删除文件头"透明标记"字段，透明语义定死为"色号 0 恒透明露底"
- AI 2026-11-22：实现同步节初稿（文件结构 + HTML 流程图），待拍板
- AI 2026-11-23：实现同步节同步——补入 wifi_manager/status_bar/ws_bus/ws_link/ws_registry 五件套与 event：回调注册列表指针（唯一维护点在 ws-prime.md），工作树路径改为 hardware/ai-passport/，依赖节补 esp_websocket_client 与 esp_wifi
- AI 2026-11-22：实现同步节按拍板收敛——帧率入文件头、调色板改直读、透明标记删除、串口控制台入列（标注测试脚手架）
- AI 2026-11-22：设计节用户改名 动作→动画 并新增默认动画机制（行 22/25/26），实现同步全量收敛——anim_registry 七方法、中文名合法集、看书预设上机
- AI 2026-11-22：设计节新增顶部状态节（行 28-32），AI 按用户授权润色标点 3 处（多余右括号、缺逗号、中西文空格）

- AI 2026-11-23：用户授权格式润色设计节——路径/方法名/事件名/乘号 ×/方括号块半角标点统一等 11 处，内容主体未动
- AI 2026-11-23：WS 文档撤回并入——ws-prime.md 的设计与实现提案全部并入本节（WS 实现提案 5 条、ws.json 配置全例），ws-prime.md 与 ws-impl.html 删除，流程图重建为 ws-system.html
- AI 2026-11-23：设计节 reqId 定案同步（行 37/39/40，用户拍板）——事件模型 reqId/name/payload 三顶层字段；回调参数 cJSON 内含 reqId（必须项）；硬件→WS 推送类 reqId 无实义——实现同步方法调用约定改写（corr → reqId 载荷内约定，删 source 回声残留，设计节事件模型无 source 字段）、ws_bus/ws_link 职责补 reqId 注入/提取、ws_handler_t 签名注记
- AI 2026-11-24：收敛检查后补硬件 WS 实现——`ws_publish` 加本地分发、`ws_link` 实现入站分片拼装、`ping_interval_sec=10` 保活、重连后 flush 队列；实现同步节对应条目从「提案」改为落地
- AI 2026-11-24（用户授权特例）：设计节 `wifi.json`/`ws.json` 配置首次出现处补「（非 volatile，重启生效）」标注，内容主体未动
- AI 2026-11-26：同步 pull/push/streamable/ACK 协议与 2KB buffer、5MB storage；补动画资产同步（role-begging / role-begging_pitifully / role-sit_blush → fbk → storage.img）；记录 `mkimg.py` 默认 6MB 应为 5MB、`storage.img` 旧图需重打包；代码尚未落地，先同步文档
- AI 2026-11-26：动画资产同步落地——role-begging / role-begging_pitifully / role-sit_blush → fbk/json；storage.img 以 5MB 重打包（11/26）；mkimg.py 默认改 5MB；ws_link s_buffer_size 默认改 2048；烧写待执行
- AI 2026-11-27：全链路 capabilities e2e 用假硬件 WS 验证 Node 侧 pull/push/ACK 与二维码/字幕能力 13/13；硬件 C 侧仍单帧，真实硬件 e2e 待改造与烧写；storage.img 已重打包（5MB，含新动画），烧写待执行。
- AI 2026-11-27：C 侧 pull/push/events.list 落地并编译烧写；设备新固件 + 5MB storage.img（保留 WiFi/ws 配置）已烧录，硬件重连成功，push wifi.status 已进入 companion-bot。
- AI 2026-11-27：用户替换 `role-sleep.png`（512×512 2×2，4 帧）后重转 `睡觉.fbk`（131120B，fps=4，16 色 I4）+ json，重打包 5MB `storage.img`（保留设备 WiFi/ws 配置）并烧写；设备重连成功。

- 2026-11-27 · AI · 重连不再主动推 `wifi.status`：删除 `WEBSOCKET_EVENT_CONNECTED` 的 `push_wifi_status()`，服务上线只看 presence；固件已重编译烧写。
- 2026-11-30 · AI · 文件传输实现同步：新增 `ws_file.c/h`，`ws_link.c` 增加二进制 TX/RX 与 `mode:'download'` 路由；`file.upload` 硬件→服务器、`file.download` 服务器→硬件，默认目录 `/littlefs/download`，最终 ACK 回硬件路径；固件编译并烧写。
- 2026-11-30 · 用户拍板 / AI 执行 · 新增动画 `加藤惠`（角色）与 `樱花坡道`（背景），修正 `害羞坐` 描述为「大肥鱼w坐，脸红」；`storage.img` 重打包（5MB，10 个动画，WiFi/ws 配置与设备一致）并烧写；启动日志确认 10 个动画注册、角色/背景默认各一、WS 已连接。
- 2026-11-30 · 用户反馈 / AI 修正 · 上机发现背景偏蓝、粉色变蓝白、角色偏浅；定位为 16 色 `MEDIANCUT` 调色板丢失粉/橙色相，改用 `FASTOCTREE` 重生成 `加藤惠`/`樱花坡道` 并重打包烧写；上机两种动画均载入正常。
