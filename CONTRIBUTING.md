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

## 真游戏端到端测试

```sh
npm run pack
npm run test:game         # 完整宿主回归与面板导出、恢复
npm run test:game:smoke   # 只跑面板导出与恢复
npm run test:game:matrix  # 逐版运行完整宿主回归
```

测试使用已安装的 Playwright Chromium 和真实 ModLoader 游戏构建。默认从主仓库同级 `games/manifest.json` 选取 DoL 0.5.12.13。可通过 `AB_GAME_ROOT` 指定其他清单目录。也可用 `AB_GAME_HTML` 指定构建，外置图片用 `AB_GAME_IMAGES` 指定，旁加载图片包用 `AB_GAME_IMAGE_PACK` 指定。若已有模组 ZIP，可用 `AB_MOD_ZIP` 指定并省去打包步骤。

冒烟用例从面板下载 ZIP，经恢复页重新导入，再独立读取游戏存储核对结果。完整回归还覆盖存档弹窗、选择预设、会话存储、ZIP 和 ZSTD、恢复范围与失败处理、快照、库结构、包内映射、自恢复包和 ModLoader 装包兼容。可用 `AB_BSDTAR` 指定额外验证第三方解包的 bsdtar，Windows 默认使用系统自带的 tar。失败时运行产物留在 `test-output/Cache/`。

原生存档用例随 `npm run test:game` 运行，也可单独执行 `node --test tests/game/native-save.test.mjs`。用例对照同一槽位的模组副本和游戏原生导出，再用原版文件选择器导入模组副本。

使用 Thalia 构建时，将 `AB_GAME_HTML` 指向原始游戏 HTML，外置的 Thalia 脚本和样式按构建布局放在同目录。设置 `AB_GAME_THALIA=1` 后，`npm run test:game` 也会运行 Thalia 专项，覆盖自定义存储键、分块模组包的完整性、干净恢复卸载和宿主内置模组的启停状态。

矩阵读取同级 `games/manifest.json`。从 `0.4.3.3-chs-alpha2.2.0` 起，与 DoLModLoaderBuild 同源、正文未汉化的 chs 本体可作为官方等价宿主。矩阵按清单加载对应的图片包或同目录图片。0.4.2.7 使用包含 ModLoader 的独立 official 构建。也可以显式选择清单中的其他 ModLoader 构建。

```sh
npm run test:game:matrix -- --root /path/to/games --host 0.5.12.13
npm run test:game:matrix -- --rename
```

重复传入 `--host` 可选择多个版本或清单条目 ID。加 `--rename` 会追加 ModLoader 存储改名变体，`--rename-only` 只运行该变体。日志保存在 `test-output/game-matrix/`，并记录旧加载器的能力跳过项。

## 性能基准

使用 `npm run bench` 运行合成数据基准。测量范围、可复现参数和本地备份包输入见 [性能基准说明](benchmarks/README.md)。
