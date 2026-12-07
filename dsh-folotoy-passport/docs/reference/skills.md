# ai-passport skills 速览

来源：ai-passport 仓库 `skills/` 目录（官方索引见其 `README.zh_CN.md`）。这 8 个 skill 是「AI 在 ai-passport 仓库里开发固件」的工作流，每个 skill 一个目录，`SKILL.zh_CN.md` 顶部 frontmatter 的 description 是触发指纹。

## 核心五个（passport-*，官方标为必需）

- **passport-develop**
  - 主入口：把一句需求变成应用实现 + 测试 + 交付，按需协调其余技能。
  - 触发边界：不用于纯咨询、仅日志诊断或发布。

- **passport-setup**
  - 准备 ESP-IDF 5.5.3 开发环境；不覆盖已有安装、不假定能访问 USB。
  - 触发边界：不管固件运行时崩溃。

- **passport-build**
  - 统一构建门禁，产出已校验的可烧录合并固件 + 匹配 ELF/MAP。
  - 触发边界：只打包不烧录、不提交、不发布。

- **passport-device-test**
  - 拿到授权后才发现设备、刷写、有界串口观察。
  - 触发边界：编译通过绝不自动烧录；不因编译成功而自行触发。

- **passport-debug**
  - 拿日志和匹配符号诊断崩溃、重启、栈异常、看门狗、中文空白、黑屏、无声。
  - 触发边界：仅在用户要求时实施修复；不管工具链安装问题。

- 这五个覆盖固件开发全生命周期：环境 → 写 → 构建 → 刷机 → 排障。
- 权限边界卡得死：构建不授权烧录、诊断不授权改码、装技能不等于授予 USB/联网/Git/发布权限。

## 发布后三个（往上游 FoloToy 回馈）

- **issue-suggestions**
  - 固件发布后，把开发者本人遇到的改进点整理成 issue 提交到上游 ai-passport 项目。

- **experience-pr**
  - 固件发布后，收集可复用的开发经验，作为文档 PR 提交到上游。

- **plays-archive**
  - 固件发布后，把已发布应用归档到上游 `docs/reference/<username>/<app-name>/`。
  - 附 AI 生成的双语功能说明（纯文本）；封面图只记录文件名与格式，不提交图片。

## 对本插件的参考判断

- 8 个 skill 全是固件开发侧工作流，没有设备运行时协议（BLE 连接方式、数据格式）的说明。
- `dsh-folotoy-passport` 插件设计的主要输入在另外两处：
  - `demo/claude-buddy-port` 分支：加密 BLE + 协议解析的参考实现（需单独拉分支，不在 main 里）。
  - `AGENTS.zh_CN.md` 及其引用的硬件开发指南。
