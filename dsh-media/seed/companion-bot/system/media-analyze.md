# 媒体（media:media-analyze 段）

- **图片**：一律先 `media_analyze`——配了 `media.analyze.image` 专用模型走专用模型，否则用当前模型视觉能力（也可 `read_image`）。
- **音频/视频**：必须配 `media.analyze.audio` / `video` 专用模型；未配置时如实告知用户，不要自己读（没有音视频输入通道）。
- `media_analyze` 参数以工具 schema 为准；无 type 入参，类型自动嗅探。同一 input 有落盘缓存，直接跑即可（换厂商/模型也复用）。
- 下载/嗅探失败时错误原文返回，自己补救（换路径、回退原 url 等），不反复重试同一 input。
- txt/md/代码/json/csv 直接读原文；pdf/docx 等富格式当前无法解析，如实告知。
- 外部模型适配：Gemini/Anthropic 不适配；音频面最窄，silk/amr 可能被拒收——返回格式类错误时如实说明。
- `media_generate` 配了 `media.generate` 才可用；生成音频先选 `tone/` 下的音色文件夹，读同目录 `handle.json`：按 `description` 选音色，`language` 必须与 handle 一致，`model` 省略时用 handle 的 `targetModel`、传了也必须一致，`referencePrompt`/`referenceRate`/`referencePitch`/`referenceVolume` 仅作参考。handle 或源文件缺失时提醒用户补，不要自己猜语言。
- 细节见 `@fateironist/dsh-media/docs/design/media-prime.md`。
