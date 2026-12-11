import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { strToU8, unzipSync, zipSync } from 'fflate';
import { startGame } from './host.mjs';
import { RENAME_HOOK } from './regression-fixtures.mjs';

const cache = path.resolve(import.meta.dirname, '../../test-output/Cache');
const ordinary = 'advbk-thalia.zip';
const builtin = 'advbk-thalia-builtin.zip';
const extra = 'advbk-thalia-extra.zip';

function zip(name, size = 0) {
  return Buffer.from(zipSync({
    'boot.json': strToU8(JSON.stringify({
      name, version: '1.0.0', styleFileList: [], scriptFileList: [], tweeFileList: [], imgFileList: [],
    })),
    'fixture.bin': new Uint8Array(size),
  }, { level: 0 }));
}

test('Thalia 分块模组导出与干净恢复保留宿主只读模组', {
  skip: process.env.AB_GAME_THALIA !== '1' && '设置 AB_GAME_THALIA=1 后使用 Thalia 宿主运行',
  timeout: 360_000,
}, async t => {
  await mkdir(cache, { recursive: true });
  const work = await mkdtemp(path.join(cache, 'advbk-thalia-'));
  const bytes = zip('AdvbkThaliaFixture', 2 * 1024 * 1024);
  const packaged = zip('AdvbkThaliaBuiltin');
  const filename = path.join(work, 'backup.zip');
  await writeFile(path.join(work, 'chunked.zip'), bytes);
  // 由 Thalia 启动同步写入只读清单，覆盖真正的内置包路径。
  const catalogue = [{ name: builtin, builtin: true, hash: 'advbk-test', data: packaged.toString('base64') }];
  const head = RENAME_HOOK + `<script>window.modDataValueZipListIndexDB = [
    ...(window.modDataValueZipListIndexDB ?? []), ...${JSON.stringify(catalogue)}
  ];</script>`;
  let passed = false;
  t.after(() => { if (!passed) t.diagnostic(`测试产物保留在 ${work}`); });
  const { page, errors } = await startGame(t, work, { head, transfers: work });
  t.after(async () => {
    if (passed) await rm(work, { recursive: true, force: true });
    else if (errors.length) t.diagnostic(errors.join(' | '));
  });

  const initial = await page.evaluate(async ({ ordinary, builtin }) => {
    const api = window.modModLoadController;
    const loader = window.modUtils.getModLoader().getIndexDBLoader().constructor;
    const raw = new Uint8Array(await (await fetch('/download/chunked.zip')).arrayBuffer());
    await api.addModIndexDB(ordinary, raw);
    const meta = await api.getStoredModInfoIndexDB(ordinary);
    // 缓存已填充。扫描只有调用元数据接口时才记录此模组。
    const describe = loader.getModMetadata;
    window.advbkTestMetadataReads = 0;
    loader.getModMetadata = function (name, ...args) {
      if (name === ordinary) window.advbkTestMetadataReads++;
      return describe.call(this, name, ...args);
    };
    return { db: loader.K.dbName, prefix: loader.K.prefix, name: meta?.name,
      readonly: (await api.loadReadonlyModList()).includes(builtin) };
  }, { ordinary, builtin });
  assert.deepEqual(initial, { db: 'AB_RenamedDB', prefix: 'abZip', name: 'AdvbkThaliaFixture', readonly: true });

  await page.evaluate(() => window.AdvancedBackup.open());
  await page.locator('#overlayTabs span[data-advbk-tab]').click();
  const pane = page.locator('[data-advbk-pane="export"]');
  await pane.locator('[data-advbk-scan="ready"]').waitFor({ timeout: 60_000 });
  const wrapTip = pane.locator('.advbk-option-tip:has([data-advbk-modpack-wrap]) .advbk-option-help');
  assert.match(await wrapTip.getAttribute('tooltip') ?? await wrapTip.innerHTML(),
    /<br\s*\/?>(?:\s*)Thalia 分支.*<br\s*\/?>(?:\s*)Thalia 的 ModLoaderGui.*128 MiB/);
  assert.equal(await pane.locator(`[data-addr="mod:${builtin}"]`).getAttribute('data-group'), 'mods/injected');
  assert.equal(await pane.locator('[data-addr*=":metadata"], [data-addr*=":part:"]').count(), 0);
  assert.ok(await page.evaluate(() => window.advbkTestMetadataReads > 0));
  await pane.locator('[data-advbk-preset="full"]').click();
  const [download] = await Promise.all([page.waitForEvent('download'), pane.locator('[data-advbk-export]').click()]);
  await download.saveAs(filename);
  const files = unzipSync(await readFile(filename));
  const manifest = JSON.parse(Buffer.from(files['manifest.json']).toString());
  const mod = manifest.mods.items.find(item => item.stored === ordinary);
  assert.equal(mod?.sha256, createHash('sha256').update(bytes).digest('hex'));
  assert.deepEqual(Buffer.from(files[mod.file]), bytes);
  assert.ok(!manifest.mods.items.some(item => item.stored === builtin || /:part:|:metadata$/.test(item.stored)));

  await page.evaluate(async ({ ordinary, builtin, extra }) => {
    const api = window.modModLoadController;
    const raw = new Uint8Array(await (await fetch('/download/chunked.zip')).arrayBuffer());
    await api.removeModIndexDB(ordinary);
    await api.addModIndexDB(extra, raw);
    await api.overwriteModIndexDBModList((await api.listModIndexDB()).filter(name => name !== builtin));
    await api.overwriteModIndexDBHiddenModList([...(await api.loadHiddenModList()), builtin]);
  }, { ordinary, builtin, extra });
  await page.locator('[data-advbk-subtab="import"]').click();
  await page.locator('[data-advbk-mode="clean"]').click();
  await page.locator('[data-advbk-file]').setInputFiles(filename);
  await page.locator('[data-advbk-summary]').waitFor();
  await page.locator('[data-advbk-start-import]').click();
  await page.locator('[data-advbk-answer="ok"]:visible').click();
  await page.waitForFunction(() => document.querySelector('.advbk-toast')?.textContent?.startsWith('已恢复 '));
  assert.match(await page.locator('.advbk-toast').innerText(), /失败 0/);

  const restored = await page.evaluate(async ({ ordinary, builtin, extra }) => {
    const api = window.modModLoadController;
    const loader = window.modUtils.getModLoader().getIndexDBLoader().constructor;
    const bytes = await loader.getModData(ordinary);
    const hash = bytes && new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
    const db = await new Promise((resolve, reject) => {
      const request = indexedDB.open(loader.K.dbName);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    const keys = await new Promise((resolve, reject) => {
      const request = db.transaction(loader.K.storeName).objectStore(loader.K.storeName).getAllKeys();
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    }).finally(() => db.close());
    return {
      hash: hash && Array.from(hash, value => value.toString(16).padStart(2, '0')).join(''),
      chunks: keys.filter(key => String(key).startsWith(loader.calcModNameKey(ordinary) + ':part:')).length,
      extraKeys: keys.filter(key => String(key).startsWith(loader.calcModNameKey(extra))),
      builtinPresent: Boolean(await loader.getModData(builtin)),
      builtinEnabled: (await api.listModIndexDB()).includes(builtin),
      builtinHidden: (await api.loadHiddenModList()).includes(builtin),
    };
  }, { ordinary, builtin, extra });
  assert.deepEqual(restored, {
    hash: mod.sha256, chunks: 3, extraKeys: [], builtinPresent: true, builtinEnabled: false, builtinHidden: true,
  });
  passed = true;
});
