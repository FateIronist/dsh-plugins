# @fateironist/dsh-media

DSH media 插件（第 2 号插件，见 `plugins/手稿.md`）。

能力范围待定（TODO），当前为骨架：cordis 插件入口 + 空配置 schema + bundle patch。

## 结构

- `src/index.ts` — 插件入口（`name = 'media'`）
- `src/schema.ts` — schemastery 配置 schema
- `cordis.patch.yml` — bundle patch 声明

## 开发

```bash
pnpm install
pnpm typecheck   # tsgo --noEmit
pnpm test        # vitest run
pnpm build       # tsdown + 类型声明
```

要求 Node `^22.19.0 || >=24.0.0`，包管理器 pnpm 11。
