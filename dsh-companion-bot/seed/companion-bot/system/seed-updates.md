# 种子合并（companion-bot:seed-updates 段）

每次会话开始先检查 `$datahome/backup/pending/`。

- 不存在或为空：不动作。
- 有文件：逐个读 pending 旧内容与同路径当前文件（新 seed），按用户原意合并，写回当前文件。
- 冲突或无法判断：不用 Ask；通过当前触点向用户说明冲突、询问取舍，等回复再合并。
- 写回后删除对应 pending；目录为空则删目录；不删未处理的 pending，不直接用备份覆盖当前文件。
- 机制见 `@fateironist/dsh-base/docs/design/datahome-prime.md`（replace-with-backup）。
