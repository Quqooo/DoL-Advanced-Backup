# 性能基准

准备 Node.js 22 和 npm，然后运行 `npm ci`。从仓库根目录执行基准。

```sh
npm run bench
npm run bench -- --case all --size small --rounds 3 --warmup 1
npm run pack
npm run bench -- --case browser --size medium
```

默认执行五组 Node.js 基准。使用 `--case all` 加入真实 Chromium 测量，先按 [真游戏宿主说明](../CONTRIBUTING.md#真游戏端到端测试) 准备 Chromium、游戏和模组构建。可以重复传入 `--case` 选择多个场景。

| 场景 | 计时范围 |
| --- | --- |
| `graph` | 编码和 JSON 序列化、JSON 解析和解码，覆盖存档、共享对象、大块二进制、共享缓冲区 |
| `tree` | 生成分组树和连续更新体积时重建树模型 |
| `export` | 使用存储桩执行 `packTo`，分别统计计数、Blob 和文件写入 |
| `compression` | 对同一批真实包分区字节执行 STORE、Deflate 和 ZSTD 压缩，逐分区检查可无损解码 |
| `pipeline` | 分别打开包、生成恢复计划、建树、读取分区、遍历载荷校验与解码 |
| `browser` | 按钮触发重扫、IndexedDB 量体积、OPFS 和 Blob 导出、启用与关闭快照时的恢复、ZIP 与 ModPack 句柄恢复 |

合成夹具支持 `small`、`medium` 和 `large`，默认种子为 `314159`。用 `--seed` 指定其他种子。Node.js 使用合成存档、浏览器键、数据库与预先打包的模组 ZIP。Chromium 使用真实游戏环境和在该环境生成的合成存储数据。测试不会读取或上传个人备份。

## 比较修改前后

在两个源码版本上使用同一运行环境、参数、种子和宿主。也可以生成一份固定的合成包，或自行准备本地备份包，然后让两次测试读取同一文件。

```sh
npm run bench -- --case pipeline --size medium --write-fixture ./test-output/fixture.zip
npm run bench -- --input ./test-output/fixture.zip --output ./test-output/before.json
npm run bench -- --input ./test-output/fixture.zip --output ./test-output/after.json
```

`--input` 默认运行 `compression` 和 `pipeline`，支持可读的普通备份 ZIP 和 ModPack。输入包和报告可留在 `test-output/`。不带 `--output` 时，报告写入 `test-output/benchmarks/run-*/report.json`。报告路径与生成的夹具路径必须是新文件。控制台显示排除预热后的中位数，JSON 保留各轮原始数据、环境、提交、工作区状态和夹具标识。用报告中的输入 SHA-256 确认比较的是同一份本地包。合成包的压缩结果可能随 Node.js 版本变化，用固定输入包比较读端时可避免这一差异。

每个基准场景使用独立进程。报告的 Node.js RSS、堆和 ArrayBuffer 是采样峰值，短于采样间隔的峰值可能漏记。Chromium 记录渲染器 JS 堆和长任务。两端的内存指标各自比较。计时不包含夹具准备、生成报告和测量后的完整性断言。计数写入校验长度，Blob 与文件写入额外比对包哈希。浏览器的 OPFS 导出以文件句柄替代系统选择器，恢复每轮会用事先改动的记录确认写入真实生效。
