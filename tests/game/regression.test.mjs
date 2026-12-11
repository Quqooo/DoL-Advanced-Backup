import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { unzipSync } from 'fflate';
import { gameCdp } from './cdp.mjs';
import { startGame } from './host.mjs';
import { DROP_PROBE_HOOK, FIXTURE, MOD_LAYOUT, RENAME_HOOK } from './regression-fixtures.mjs';
import { loaderAtLeast } from './regression-helpers.mjs';
import { createArchivesScenarios } from './scenarios/archives.mjs';
import { createPanelScenarios } from './scenarios/panel.mjs';
import { createRestoreScenarios } from './scenarios/restore.mjs';
import { createSnapshotsScenarios } from './scenarios/snapshots.mjs';

const cache = path.resolve(import.meta.dirname, '../../test-output/Cache');

const timeout = process.env.AB_GAME_THALIA === '1' ? 1_500_000 : 600_000;
test('真游戏兼容性回归', { timeout }, async t => {
  await mkdir(cache, { recursive: true });
  const work = await mkdtemp(path.join(cache, 'advbk-regression-'));
  const results = [];
  const skips = [];
  const rename = process.env.AB_RENAME_KEYS === '1';
  const check = (name, ok, detail = '') => {
    results.push({ name, ok: Boolean(ok) });
    console.log(`[${ok ? 'PASS' : 'FAIL'}] ${name}${!ok && detail ? ` — ${detail}` : ''}`);
  };
  const skip = (name, reason) => {
    skips.push(name);
    console.log(`[SKIP] ${name} — ${reason}`);
  };

  let cdp;
  let passed = false;
  t.after(() => {
    if (!passed) t.diagnostic(`测试产物保留在 ${work}`);
  });
  const env = await startGame(t, work, {
    head: DROP_PROBE_HOOK + (rename ? RENAME_HOOK : ''),
    transfers: work,
    regression: true,
    onPage: async (page, context) => {
      await page.setViewportSize({ width: 1400, height: 1000 });
      cdp = await gameCdp(page, context);
    },
  });
  t.after(async () => {
    if (!passed) {
      const diagnostics = { errors: cdp.errors, dialogs: cdp.dialogs, logs: cdp.logs, trace: cdp.trace };
      await writeFile(path.join(work, 'browser.json'), JSON.stringify(diagnostics, null, 2));
    } else if (!process.env.AB_SCREENSHOT) {
      await rm(work, { recursive: true, force: true });
    } else {
      t.diagnostic(`截图保留在 ${work}`);
    }
  });

  const fixture = await cdp.evaluate(FIXTURE);
  const api = await cdp.evaluate('({ api: window.AdvancedBackup?.api, version: window.AdvancedBackup?.version })');
  assert.deepEqual(api, { api: 1, version: env.version });
  check('映射表注册接口可用', await cdp.evaluate(`typeof window.AdvancedBackup.mapping?.register === 'function'
    && window.AdvancedBackup.mapping.list().length >= 3`));
  const host = await cdp.evaluate(`(() => {
    ${MOD_LAYOUT}
    const local = loaderCtor('getLocalStorageLoader') ?? {};
    return { game: String(window.StartConfig?.version ?? window.SugarCube?.StartConfig?.version ?? ''),
      version: String(window.modUtils?.version ?? ''), layout,
      localList: local.modDataLocalStorageZipList, localPrefix: local.modDataLocalStorageZipPrefix };
  })()`);
  if (process.env.AB_GAME_EXPECTED_VERSION) {
    assert.equal(host.game.split('-')[0], process.env.AB_GAME_EXPECTED_VERSION);
  }
  console.log(`DoL ${host.game} · ModLoader ${host.version} · ${JSON.stringify(host.layout)}`);
  if (rename) {
    if (loaderAtLeast(host.version, 2, 21) === false) skip('改名存储布局', `ModLoader ${host.version} 不支持改名`);
    else check('改名存储布局实际生效', host.layout.db === 'AB_RenamedDB' && host.layout.list === 'abZipList'
      && host.layout.hidden === 'abZipListHidden' && host.layout.prefix === 'abZip:'
      && host.localList === 'abLocalList' && host.localPrefix === 'abLocalZip', JSON.stringify(host));
  }

  const context = {
    check, skip,
    UPLOAD_DIR: work,
    SHOT: process.env.AB_SCREENSHOT ? path.join(work, 'panel.png') : null,
    makeTemp: prefix => mkdtemp(path.join(work, prefix)),
    VERSION: env.version,
    SELF_STORE_KEY: `AdvancedBackup-${env.version}.mod.zip`,
    modScript: unzipSync(env.zip, { filter: entry => entry.name === 'advanced-backup.js' })['advanced-backup.js'],
  };
  const panel = createPanelScenarios(context);
  const archives = createArchivesScenarios(context);
  const restore = createRestoreScenarios(context);
  const snapshots = createSnapshotsScenarios(context);

  // 先生成其余场景会用到的 ZIP 与快照，再运行会重载游戏或更换模组输入的用例。
  await panel.panelChecks(cdp);
  await panel.sessionChecks(cdp);
  await panel.presetChecks(cdp);
  await panel.failureChecks(cdp);
  await archives.packChecks(cdp, fixture);
  await archives.exportSkipChecks(cdp);
  await restore.restoreChecks(cdp);
  await archives.zstdChecks(cdp);
  await restore.cleanChecks(cdp);
  await restore.scopeChecks(cdp);
  await snapshots.snapshotChecks(cdp);
  await restore.schemaChecks(cdp);
  await restore.missingChecks(cdp);
  await restore.otherChecks(cdp);
  check('没有原生弹窗', cdp.dialogs.length === 0, cdp.dialogs.join(' | '));
  check('没有未捕获异常', cdp.errors.length === 0, cdp.errors.slice(0, 2).join(' | '));
  await restore.pendingDropChecks(cdp);
  await archives.packMappingChecks(cdp);
  await archives.selfRestoreChecks(cdp, env);
  await archives.probe93Checks(cdp);

  const failures = results.filter(result => !result.ok).map(result => result.name);
  assert.deepEqual(failures, []);
  passed = true;
  console.log(`回归完成：${results.length} 项通过，${skips.length} 项跳过`);
});
