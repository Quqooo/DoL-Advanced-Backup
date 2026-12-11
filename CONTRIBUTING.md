# 开发与测试

准备 Node.js 22 和 npm。从新的检出目录执行以下命令。

```sh
npm ci
npm run typecheck
npm test
npx playwright install chromium
npm run test:browser
npm run pack
npm run test:build
```

Linux 上如需同时安装 Chromium 的系统依赖，使用 `npx playwright install --with-deps chromium`。已经安装 Microsoft Edge 时，也可以将环境变量 `ADVBK_CHROMIUM_CHANNEL` 设为 `msedge`，让浏览器测试使用本机 Edge。

| 目录 | 验证范围 |
| --- | --- |
| `tests/unit/` | 包格式、值编解码、恢复计划和其他可在 Node.js 中验证的行为 |
| `tests/browser/` | 在 Chromium 的独立上下文中验证真实 IndexedDB 的读写、约束和事务回滚 |
| `tests/build/` | 在 `npm run pack` 后检查模组产物 |

可用 `node --test tests/unit/save-slots.test.mjs` 单独运行一个文件。若需要用 7-Zip 实测分卷解压，将 `AB_7Z` 设为完整 7-Zip 可执行文件的路径。未设置时，分卷结构测试照常运行，实际解压测试会标记为跳过。

GitHub Actions 在 PR 和 `main` 推送时运行上述检查，并保存模组 ZIP。测试使用合成数据，可以在没有游戏构建和个人备份的环境运行。
