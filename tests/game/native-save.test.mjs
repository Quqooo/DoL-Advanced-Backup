import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { isDeepStrictEqual } from 'node:util';
import { unzipSync } from 'fflate';
import { startGame } from './host.mjs';

const cache = path.resolve(import.meta.dirname, '../../test-output/Cache');
const slot = 1;
const savedMarker = { name: '原生存档对照', values: [1, 3, 5] };

test('备份包内的原生存档与游戏导出一致，并可从文件导入', { timeout: 360_000 }, async t => {
  await mkdir(cache, { recursive: true });
  const work = await mkdtemp(path.join(cache, 'advbk-native-save-'));
  const { page, errors } = await startGame(t, work, { transfers: work });
  let passed = false;
  t.after(async () => {
    if (passed) await rm(work, { recursive: true, force: true });
    else {
      t.diagnostic('测试产物保留在 ' + work);
      if (errors.length) t.diagnostic('游戏页面异常 ' + errors.join(' | '));
    }
  });

  const saved = await page.evaluate(marker => {
    const { Engine, State } = window.SugarCube;
    Engine.play('Start2');
    Engine.play('Orphanage Intro');
    // 暂停场景自动存档，避免它与手动槽位争用写锁。
    State.variables.options.autosaveDisabled = true;
    State.variables.advbkNativeSave = marker;
    Engine.play('Bedroom');
    return { passage: State.passage, turns: State.turns };
  }, savedMarker);
  assert.equal(saved.passage, 'Bedroom');
  await page.waitForFunction(async slot => {
    if (await window.idb.getItem(slot)) return true;
    await window.idb.saveState(slot, 'Advanced Backup native save fixture');
    return Boolean(await window.idb.getItem(slot));
  }, slot, { timeout: 10_000, polling: 100 });

  await page.evaluate(() => window.AdvancedBackup.open());
  await page.locator('#overlayTabs span[data-advbk-tab]').click();
  const pane = page.locator('[data-advbk-pane="export"]');
  await pane.locator('[data-advbk-scan="ready"]').waitFor({ timeout: 60_000 });
  await pane.locator('[data-advbk-preset="mods"]').click();
  const nativeSaves = pane.locator('[data-advbk-native-saves]');
  assert.equal(await nativeSaves.isChecked(), false);
  assert.equal(await nativeSaves.isDisabled(), true);
  for (const group of ['game', 'saves', 'saves/manual']) {
    const disclosure = pane.locator(`[data-advbk-disclosure="${group}"]`);
    if (await disclosure.getAttribute('aria-expanded') === 'false') await disclosure.click();
  }
  await pane.locator(`[data-advbk-leaf="save:idb/${slot}"]`).check();
  await nativeSaves.check();

  const [backup] = await Promise.all([
    page.waitForEvent('download', { timeout: 120_000 }),
    pane.locator('[data-advbk-export]').click(),
  ]);
  const backupFile = path.join(work, 'backup.zip');
  await backup.saveAs(backupFile);
  const files = unzipSync(await readFile(backupFile), { filter: entry => entry.name.startsWith('saves/') && entry.name.endsWith('.save') });
  const names = Object.keys(files);
  assert.equal(names.length, 1, '包内应有且仅有勾选槽位的原生存档');
  assert.match(names[0], /^saves\/#1-DoL-\d{8}-\d{6}\.save$/);
  const exportedFile = path.join(work, 'backup-native.save');
  await writeFile(exportedFile, files[names[0]]);

  const [native] = await Promise.all([
    page.waitForEvent('download', { timeout: 120_000 }),
    page.evaluate(async ({ slot, name }) => {
      window.closeOverlay();
      const { State, Save } = window.SugarCube;
      delete State.variables.advbkNativeSave;
      // 对照只运行游戏读槽钩子。附带模组的读档迁移由后面的实际文件导入验证。
      const extra = [...Save.onLoad.handlers].filter(handler => handler !== window.onLoad);
      for (const handler of extra) Save.onLoad.delete(handler);
      const documentEvents = window.jQuery(document);
      const event = ':historyupdate.advbkNativeReference';
      let exported = false;
      documentEvents.on(event, () => {
        if (exported || State.variables.advbkNativeSave?.name !== name) return;
        exported = true;
        Save.export('advbk-native-reference');
      });
      try {
        await window.idb.loadState(slot);
        if (!exported) throw new Error('原生读槽未在激活存档状态时导出对照存档');
      } finally {
        documentEvents.off(event);
        for (const handler of extra) Save.onLoad.add(handler);
      }
    }, { slot, name: savedMarker.name }),
  ]);
  assert.match(native.suggestedFilename(), /\.save$/);
  await native.saveAs(path.join(work, 'game-native.save'));

  const decoded = await page.evaluate(async () => {
    const { State, Story } = window.SugarCube;
    const { LZString } = window;
    return Promise.all(['backup-native.save', 'game-native.save'].map(async file => {
      const response = await fetch('/download/' + file);
      if (!response.ok) throw new Error('无法读取 ' + file);
      const text = await response.text();
      const payload = LZString.decompressFromBase64(text);
      if (!payload) throw new Error('无法解码原生存档 ' + file);
      const offset = LZString.compressToBase64(payload).length;
      const tail = text.slice(offset);
      const trailer = tail ? JSON.parse(LZString.decompressFromBase64(tail)) : null;
      if (tail && trailer?.[Story.domId] !== offset) throw new Error('原生存档长度标记不符 ' + file);
      const save = JSON.parse(payload);
      delete save.date;
      if (save.state.jdelta) {
        save.state.history = State.jdeltaDecode(save.state.delta, save.state.jdelta);
        delete save.state.jdelta;
      } else {
        save.state.history = State.deltaDecode(save.state.delta);
      }
      delete save.state.delta;
      // 游戏时间、版本和保存次数属于存档内容，只排除载入和运行时统计。
      for (const { variables } of save.state.history) {
        if (!variables.saveDetails) continue;
        delete variables.saveDetails.loadCount;
        delete variables.saveDetails.loadTime;
        delete variables.saveDetails.playTime;
      }
      return { hasTrailer: Boolean(tail), save };
    }));
  });
  const [fromBackup, fromGame] = decoded;
  if (!isDeepStrictEqual(fromBackup, fromGame)) {
    await writeFile(path.join(work, 'backup-decoded.json'), JSON.stringify(fromBackup, null, 2));
    await writeFile(path.join(work, 'game-decoded.json'), JSON.stringify(fromGame, null, 2));
    assert.fail('原生存档解码后不一致，详见保留的 JSON');
  }
  const { state } = fromBackup.save;
  assert.deepEqual(state.history[state.realIndex ?? state.index].variables.advbkNativeSave, savedMarker);

  await page.evaluate(() => { delete window.SugarCube.State.variables.advbkNativeSave; });
  await page.evaluate(() => window.AdvancedBackup.open());
  await page.locator('#overlayTabs').getByRole('button', { name: /^(?:Export\/Import|导出\/载入|导出\/导入)$/ }).click();
  await page.locator('#saveImport').setInputFiles(exportedFile);
  await page.waitForFunction(marker => window.SugarCube.State.variables.advbkNativeSave?.name === marker.name, savedMarker);
  assert.deepEqual(await page.evaluate(() => {
    const { State } = window.SugarCube;
    return { passage: State.passage, turns: State.turns, marker: State.variables.advbkNativeSave };
  }), { ...saved, marker: savedMarker });

  assert.deepEqual(errors, []);
  passed = true;
});
