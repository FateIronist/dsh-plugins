# e2e 边界异常（②阶段）

> 已作废：2026-11-26 推倒重建后的结果为 `②边界异常.md`；本文件是旧实现产物，仅作历史。

## 结论：通过

12/12 场景通过，driver.summary {pass:12, fail:0, total:12}；被测代码零改动（sha256 基线复核 OK）。

## 用例执行表（用例 | 结果 | 证据位置）

| 用例 | 结果 | 证据 |
|---|---|---|
| 01 前缀边界 | pass | base-2026-11-20.jsonl `00:37:21.109` driver.scenario：chatp/chatx 各 0 投递；空尾段 `s1.chat.` 实际投递 1（未定义行为，仅记录） |
| 02 并发抢锁 | pass | 同 `00:37:21.110`：winners=1 losers=1，loserError 为冲突报错文案 |
| 03 同步抛错隔离 | pass | 同 `00:37:21.114` goodReceived=1；ERROR 级 event-center.handler.failed（subscription=s3.evt, message=s3-boom）`00:37:21.110` |
| 04 Promise reject 隔离 | pass | 同 `00:37:21.115` goodReceived=1 processAlive=true；ERROR 级 handler.failed（s4.evt, s4-async-boom）`00:37:21.115` |
| 05 dispose 幂等 | pass | 同 `00:37:21.116` received=1（连调 3 次无抛错，第二次发布未投递） |
| 06 独占释放重订阅 | pass | 同 `00:37:21.116` blockedError 有值、receivedAfterRelease=1 |
| 07 双向报错 | pass | 同 `00:37:21.117` exSame=true、normChild=true、normSame=true；exDeepOk=true 为设计内行为（见偏差清单） |
| 08 父级不受牵连 | pass | 同 `00:37:21.118` parentSubscribed=true、parentReceived=1、childBlocked=true |
| 09 subscribers 空查询 | pass | 同 `00:37:21.118` count=0、names=[] |
| 10 publish 重入既定行为 | pass | 同 `00:37:21.119` reBSkipped=true（回调内 dispose 后续被跳过）、reDImmediate=1（回调内新订阅立即收到当前事件） |
| 11 异常 payload | pass | 同 `00:37:21.119` delivered=4，null/undefined/深嵌套/中文emoji 全部原样收到 |
| 12 空订阅表发布 | pass | 同 `00:37:21.119` threw=null，返回信封含 id 与 meta.timestamp |

driver.summary：`00:37:21.119` {pass:12, fail:0, total:12}。日志文件：~/Desktop/dsh/tmp/data/fateironist-dsh/logs/base-2026-11-20.jsonl（name=event-center-test-driver）。

## 问题清单（问题 | 处置 | 证据）

1. 驱动 0.1.1 场景 07 预期写错：把「新独占的 deeper name」也断言为抛错，但设计是单向锁——已有普通订阅是新独占的父级前缀时不冲突（父级不受牵连）。**本轮已修**（改断言：同名普通→独占抛错、独占→范围内普通抛错、独占 deeper name 成功仅记录），0.1.2 重跑通过。被测代码行为与 prime 第 3 条一致，非被测缺陷。
2. 驱动 0.1.1 场景 10 事件名写错：回调内新订阅 `re.c.d` 却发布 `re.c.x`，新订阅 name 不匹配当前事件故收不到，违反 prime 第 8 条的前提。**本轮已修**（改发布 `re.c.d.x`），0.1.2 重跑通过，证实活表语义成立。
3. `s1.chat.`（空尾段）实际被投递 1 次：`matches` 按 `startsWith(subName + '.')` 命中，属未定义行为，按派单要求仅记录不断言。**已知不修**。
4. event-center 目录非 git 仓库，`git status` 无法使用；改用 sha256 基线快照复核（~/Desktop/dsh/tmp/event-center-baseline.sha256），src 与 lib 四文件全部 OK，被测代码零改动。

其他：进程输出无 uncaught/unhandled error；DSH 进程已杀。
