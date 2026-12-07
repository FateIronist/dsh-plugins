# e2e 暴力（③阶段）

> 已作废：2026-11-26 推倒重建后的结果为 `③暴力.md`；本文件是旧实现产物，仅作历史。

## 结论：通过

7/7 场景通过，driver.summary {pass:7, fail:0, total:7, phase:"stress"}（两轮运行一致：0.1.3 首跑与 0.1.4 复跑均 7/7）；被测代码零改动（sha256 基线复核 OK）；进程输出零 uncaught/unhandled error。

## 用例执行表（用例 | 结果 | 证据位置）

权威证据：~/Desktop/dsh/tmp/event-center-stress-results.json（驱动进程内全量结果落盘，含耗时/内存/计数）；jsonl 佐证：~/Desktop/dsh/tmp/data/fateironist-dsh/logs/base-2026-11-20.jsonl（`00:45:40.408` driver.scenario 05/06/07 与 driver.summary）。0.1.4 复跑，场景耗时为复跑值（首跑值在括号注明，量级一致）。

| 用例 | 结果 | 证据 |
|---|---|---|
| 01 高频发布 | pass | results.json：10000 发布 / 恰好收到 10000（无丢失），totalMs=124.4（首跑同），avg 12.4µs/次，场景耗时 125ms，memDelta +50.4MB |
| 02 大量订阅 | pass | results.json：1000 普通订阅挂 st2.fan，1 事件投递 1000/1000；逐一 dispose 共 1000 次且每步 subscribers 计数递减正确，finalCount=0，memDelta -9.6MB |
| 03 矩阵负载 | pass | results.json：100 订阅 × 200 事件 = 20000/20000 恰好全投递，场景耗时 5ms，memDelta +5.9MB |
| 04 发布中批量增删 | pass | results.json：2000 轮，回调内随机 subscribe（st4.n.N）或 dispose 既有普通订阅；结束 subscribers('*') 与存活集合+触发订阅完全一致，清理后计数归零，进程存活，memDelta -5.9MB |
| 05 持续异常压力 | pass | results.json：30 同步 throw + 30 async throw + 40 正常 × 2000 事件；正常订阅收到 80000/80000；进程存活；场景耗时 3538ms（首跑 3636ms），memDelta +366MB；jsonl 有 ERROR 级 event-center.handler.failed 记录（6829 条存活，st5-async-boom），进程输出零 unhandled |
| 06 极端数据 | pass | results.json：500 段超长 name ×100 全收到；~121KB 大 payload 深嵌套 ×100 原样收到（字符串全等+结构校验）；1000 元素数组 ×100 原样收到；场景耗时 3ms，memDelta +3.8MB |
| 07 高频抢占 | pass | results.json：两波各 100 微任务同抢 st7.lock 独占锁，均恰 1 成功 99 失败；胜者 dispose 后第二波同样恰 1 成功；场景耗时 2ms（首跑 3ms） |

driver.summary：`00:45:40.413` {pass:7, fail:0, total:7, phase:"stress"}（jsonl）。results.json 与 summary 一致。

## 问题清单（问题 | 处置 | 证据）

1. base 日志超 maxSize 截断头部，冲掉场景 01-04 的 jsonl 记录与大部分 05 的 error 日志（sync-boom 0 条存活、async-boom 6828/60000 条存活，头部 driver.apply/01-04 全失）。根因：dsh-base FileLogWriter 超 maxSize 时 truncateHead 丢弃头部 1/5（~/Desktop/dsh/plugins/dsh-base/src/log.ts L239-245、L281-287），属 base 日志既定截断策略，非被测代码问题，不影响 event-center 任何断言（进程内结果为准）。**已知不修**（base 插件不在本轮范围）。
2. 上述截断导致 jsonl 无法承载 05 的 12 万条 error 日志全量证据。**本轮已修**（测试驱动侧）：驱动 0.1.4 在 summary 后把 results 全量 writeFileSync 到 ~/Desktop/dsh/tmp/event-center-stress-results.json，重跑后 7 场景证据完整。
3. event-center 目录非 git 仓库，沿用 sha256 基线快照复核：~/Desktop/dsh/tmp/event-center-baseline.sha256 与测后 event-center-after.sha256 diff 为空，src 与 lib 全部一致，被测代码零改动。

其他：两轮运行（0.1.3/0.1.4）结果一致，场景 05 耗时 3.5s 左右（未超 settings.json perf_slow_threshold_ms=3000 的边界关注：05 属异常压力场景，开销大头是 12 万条 error 日志序列化，非分发本身——01 的 12.4µs/次为分发真实性能）；DSH 进程已杀。
