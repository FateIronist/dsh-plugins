# 音色目录

每个音色一个文件夹，文件夹名用户指定；调用 `media_generate` 时把文件夹名作为 `voice` 传。

```
tone/<音色名>/
├── source.wav     # 参考音频：10–20s，干净人声，无 BGM/噪声/其他人
└── handle.json    # 必须手写：language / description / referencePrompt / referenceRate / referencePitch / referenceVolume
```

`handle.json` 示例：

```json
{
  "voiceId": null,
  "targetModel": null,
  "language": "ja",
  "durationMs": null,
  "description": "加藤惠，正常语气，日语",
  "referencePrompt": "温柔舒缓的女声，语速稍慢，语气低柔，尾音自然",
  "referenceRate": 1.0,
  "referencePitch": 1.0,
  "referenceVolume": 50
}
```

- `language` 必填；调用时的 `language` 必须与它完全一致；
- `description / referencePrompt / referenceRate / referencePitch / referenceVolume` 是给 Agent 参考的音色级参数；
- `voiceId / targetModel / durationMs` 由脚本建音色时自动补写，不要手填；
- handle 缺失不会自动创建，直接报错。
