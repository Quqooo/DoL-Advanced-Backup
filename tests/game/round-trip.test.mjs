import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { strToU8, unzipSync, zipSync } from 'fflate';
import { startGame } from './host.mjs';

const cache = path.resolve(import.meta.dirname, '../../test-output/Cache');
const fixtureModName = 'Advanced Backup Round Trip Fixture';
const fixtureMod = Buffer.from(zipSync({
  'boot.json': strToU8(JSON.stringify({
    name: fixtureModName,
    version: '1.0.0',
    styleFileList: [],
    scriptFileList: [],
    tweeFileList: [],
    imgFileList: [],
    additionFile: [],
  })),
}));
const modHash = createHash('sha256').update(fixtureMod).digest('hex');

function inGame(page, action, data) {
  return page.evaluate(async ({ action, data }) => (await import('/fixture.mjs'))[action](data), { action, data });
}

async function openBackup(page, filename, mode) {
  await page.locator('[data-advbk-subtab="import"]').click();
  await page.locator(`[data-advbk-mode="${mode}"]`).click();
  await page.locator('[data-advbk-file]').setInputFiles(filename);
  await page.locator('[data-advbk-summary]').waitFor();
}

async function restored(page) {
  const pane = page.locator('[data-advbk-pane="import"]');
  await pane.locator('[data-advbk-summary]').waitFor({ state: 'hidden' });
  await page.waitForFunction(() => document.querySelector('.advbk-toast')?.textContent?.startsWith('已恢复 '));
  assert.match(await page.locator('.advbk-toast').innerText(), /已恢复 [1-9]\d* 项 · 跳过 \d+ · 失败 0(?:$| ·)/);
  assert.equal(await pane.locator('.advbk-notice-error').count(), 0);
}

test('游戏面板导出、合并恢复和干净恢复', { timeout: 360_000 }, async t => {
  await mkdir(cache, { recursive: true });
  const work = await mkdtemp(path.join(cache, 'advbk-game-'));
  const filename = path.join(work, 'backup.zip');
  let baseline;
  let passed = false;
  t.after(() => {
    if (!passed) t.diagnostic(`测试产物保留在 ${work}`);
  });
  const { page, version, errors } = await startGame(t, work);
  t.after(async () => {
    if (passed) await rm(work, { recursive: true, force: true });
    else if (errors.length) t.diagnostic(`游戏页面异常 ${errors.join(' | ')}`);
  });

  t.diagnostic('游戏创建夹具，模组从真实备份面板导出 ZIP');
  {
    assert.equal(await page.evaluate(() => window.AdvancedBackup.version), version);
    await inGame(page, 'seed', fixtureMod.toString('base64'));
    baseline = await inGame(page, 'capture');
    assert.deepEqual(baseline.saves.map(record => record?.slot), [0, 1]);
    assert.deepEqual(baseline.details.map(record => record?.slot), [0, 1]);
    assert.equal(baseline.mod, modHash);
    assert.equal(baseline.idbMod, true);
    assert.equal(baseline.localMod, true);
    assert.equal(baseline.db.rows.length, 2);

    await page.evaluate(() => window.AdvancedBackup.open());
    await page.locator('#overlayTabs span[data-advbk-tab]').click();
    const pane = page.locator('[data-advbk-pane="export"]');
    await pane.locator('[data-advbk-scan="ready"]').waitFor({ timeout: 60_000 });
    await pane.locator('[data-advbk-preset="full"]').click();
    const [download] = await Promise.all([
      page.waitForEvent('download', { timeout: 120_000 }),
      pane.locator('[data-advbk-export]').click(),
    ]);
    assert.match(download.suggestedFilename(), /^AdvancedBackup-\d{8}-\d{6}\.zip$/);
    await download.saveAs(filename);
    const files = unzipSync(await readFile(filename));
    const section = name => JSON.parse(Buffer.from(files[name]).toString('utf8'));
    const manifest = section('manifest.json');
    assert.equal(manifest.app, 'AdvancedBackup');
    assert.equal(manifest.mod, version);
    assert.match(manifest.game, /\d+\.\d+/);
    t.diagnostic(`宿主游戏 ${manifest.game}，高级备份 ${manifest.mod}`);
    assert.ok(files['README.txt']);
    assert.deepEqual(section('saves.json').saves.map(record => record.slot).sort(), [0, 1]);
    const mod = manifest.mods.items.find(item => item.sha256 === modHash);
    assert.equal(mod?.shadow, 'localstorage');
    assert.deepEqual(Buffer.from(files[mod.file]), fixtureMod);
    const entries = section('keys.json').items;
    assert.ok(entries.some(item => item.a === 'ls:advbkRoundTrip' && item.v === baseline.local));
    assert.ok(entries.some(item => item.a === 'ss:advbkRoundTrip' && item.v === baseline.session));
    assert.ok(manifest.sections.some(entry => entry.db === 'advbk-round-trip' && files[entry.file]));
  }

  t.diagnostic('清空夹具后，经恢复页导入同一 ZIP 并对照真实存储');
  {
    await inGame(page, 'clear');
    const cleared = await inGame(page, 'capture');
    assert.deepEqual(cleared, {
      saves: [undefined, undefined], details: [undefined, undefined], mod: null,
      idbMod: false, localMod: false, local: null, session: null, db: null,
    });
    await openBackup(page, filename, 'merge');
    await page.locator('[data-advbk-start-import]').click();
    await restored(page);
    assert.deepEqual(await inGame(page, 'capture'), { ...baseline, localMod: false });
    await page.locator('[data-advbk-answer=""]:visible').click();
  }

  t.diagnostic('干净恢复请用户确认，删除包外存档并保留未分类键');
  {
    await inGame(page, 'addLocalOnly');
    const local = await inGame(page, 'localOnly');
    assert.deepEqual(local, { save: true, details: true, key: 'keep local data' });
    await openBackup(page, filename, 'clean');
    assert.equal(await page.locator('[data-advbk-delete-unclassified]').isChecked(), false);
    await page.locator('[data-advbk-start-import]').click();
    const approval = page.locator('[data-advbk-answer="ok"]:visible');
    await approval.waitFor();
    assert.deepEqual(await inGame(page, 'localOnly'), local);
    await approval.click();
    await restored(page);
    assert.deepEqual(await inGame(page, 'localOnly'), { ...local, save: false, details: false });
    assert.deepEqual(await inGame(page, 'capture'), { ...baseline, localMod: false });
  }

  t.diagnostic('确认重载后，ModLoader 加载恢复的模组');
  await Promise.all([
    page.waitForEvent('framenavigated', {
      predicate: frame => frame === page.mainFrame(),
      timeout: 60_000,
    }),
    page.locator('[data-advbk-answer="ok"]:visible').click(),
  ]);
  await page.waitForFunction(name => window.AdvancedBackup
    && window.modUtils?.getModListName?.().includes(name), fixtureModName, { timeout: 120_000 });

  passed = true;
});
