import path from 'node:path';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { crc32 } from 'node:zlib';
import { zipSync, unzipSync } from 'fflate';
import { MOD_LAYOUT, RESTORE_HELPERS } from '../regression-fixtures.mjs';
import { diffLines, fullSelection, hex32, reloadPage, repack, rescan, runImport, afterLayout, waitUntil } from '../regression-helpers.mjs';

export function createRestoreScenarios({ check, UPLOAD_DIR, SHOT }) {
  async function restoreChecks(cdp) {
    await cdp.evaluate(RESTORE_HELPERS);

    // 全新游戏通常还没有成就，先种一条，恢复才有东西可对
    const feats = JSON.stringify({ probe_feat: '2020-01-01', other_feat: '2021-06-01' });
    await cdp.evaluate(`localStorage.setItem('dolFeats', ${JSON.stringify(feats)}); true`);

    // 构造一个无效条目：只写入顺序列表、没有对应的值，导出后包内也会包含这个名字。
    // 直写列表键——2.1.0 的控制器没有 overwriteModIndexDBModList
    await cdp.evaluate(`(async () => {
    ${MOD_LAYOUT}
    const db = await new Promise((res, rej) => { const r = indexedDB.open(layout.db, 1); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
    const get = key => new Promise((res, rej) => { const t = db.transaction(layout.store, 'readonly'); const r = t.objectStore(layout.store).get(key); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
    const list = JSON.parse(await get(layout.list) ?? '[]');
    await new Promise((res, rej) => {
      const t = db.transaction(layout.store, 'readwrite');
      const r = t.objectStore(layout.store).put(JSON.stringify([...list, 'ghost.mod.zip']), layout.list);
      r.onsuccess = () => res();
      r.onerror = () => rej(r.error);
    });
    db.close();
    return true;
  })()`);

    await rescan(cdp);
    const selected = await fullSelection(cdp);
    await cdp.evaluate(`window.__ab.packTo('restore-source.b64', ${JSON.stringify(selected)})`);
    const sourceBase64 = await readFile(path.join(UPLOAD_DIR, 'restore-source.b64'), 'utf8');
    const bytes = Buffer.from(sourceBase64, 'base64');
    const files = unzipSync(new Uint8Array(bytes));
    const text = name => new TextDecoder().decode(files[name]);
    const section = name => (files[name] ? JSON.parse(text(name)) : null);
    const manifest = JSON.parse(text('manifest.json'));
    const savesSection = section('saves.json');
    const orderSection = section('mods.json');
    check(
      '包内的顺序列表包含无效条目',
      Array.isArray(orderSection?.order) && orderSection.order.includes('ghost.mod.zip'),
      JSON.stringify(orderSection?.order),
    );
    const keysSection = section('keys.json') ?? { items: [] };
    // 键分区里的名字是转义过的地址：取回原文才能和存储对照
    const keyName = entry => {
      const raw = entry.a.slice(entry.a.indexOf(':') + 1);
      try {
        return decodeURIComponent(raw);
      } catch {
        return raw;
      }
    };
    const localKeys = keysSection.items.filter(entry => entry.a.startsWith('ls:')).map(keyName);

    await mkdir(UPLOAD_DIR, { recursive: true });
    const source = path.join(UPLOAD_DIR, 'restore-source.zip');
    await writeFile(source, bytes);
    check('恢复用的包里有成就键', keysSection.items.some(entry => entry.a === 'ls:dolFeats'),
      keysSection.items.map(entry => entry.a).join(', '));

    const before = await cdp.evaluate('window.__ab.saves()');
    const modsBefore = await cdp.evaluate('window.__ab.mods()');
    const keyNames = [...new Set(localKeys)];
    const keysBefore = await cdp.evaluate(`window.__ab.keys(${JSON.stringify(keyNames)})`);
    check(
      '导出前有存档与模组',
      before.saves.length >= 1 && modsBefore.idb.length >= 2,
      `${before.saves.length} 槽 / ${modsBefore.idb.length} 模组 / ${keyNames.length} 键`,
    );

    const wipeKeys = keyNames;
    await cdp.evaluate(`window.__ab.wipe(${JSON.stringify(wipeKeys)})`);
    const cleared = await cdp.evaluate(`(async () => {
    const saves = await window.__ab.saves();
    const mods = await window.__ab.mods();
    return {
      saves: saves.saves.length,
      details: saves.details.length,
      idb: mods.idb.length,
      local: mods.local.length,
      feats: localStorage.getItem('dolFeats'),
    };
  })()`);
    check(
      '清空本机存档、模组与键',
      cleared.saves === 0 && cleared.details === 0 && cleared.idb === 0 && cleared.local === 0 && cleared.feats === null,
      JSON.stringify(cleared),
    );

    const merged = await runImport(cdp, 'restore-source.b64', 'merge');
    check('合并恢复没有失败项', merged.failed === 0, (merged.failures ?? []).join(' | '));
    check('合并恢复写入了条目', merged.applied >= 4, JSON.stringify({ applied: merged.applied, skipped: merged.skipped }));
    check('模组有变动时要求重载', merged.needsReload === true);

    const after = await cdp.evaluate('window.__ab.saves()');
    const modsAfter = await cdp.evaluate('window.__ab.mods()');
    const keysAfter = await cdp.evaluate(`window.__ab.keys(${JSON.stringify(keyNames)})`);

    check(
      '存档槽位逐项一致',
      JSON.stringify(before.saves) === JSON.stringify(after.saves),
      diffLines(before.saves, after.saves, '槽'),
    );
    check(
      '存档 details 逐项一致（含 idx）',
      JSON.stringify(before.details) === JSON.stringify(after.details),
      diffLines(before.details, after.details, '槽'),
    );

    const probeSha = manifest.mods.items[0]?.sha256 ?? '';
    check(
      '模组按原键名回到本机',
      ['probe.mod.zip', 'probe-copy.mod.zip'].every(name => modsAfter.idb.includes(name)),
      modsAfter.idb.join(', '),
    );
    check(
      '恢复后顺序列表不含无效模组',
      !modsAfter.idb.includes('ghost.mod.zip'),
      modsAfter.idb.join(', '),
    );
    check(
      '模组字节与包内哈希一致',
      modsAfter.idb.length > 0 && Object.values(modsAfter.hashes).every(item => item.sha === probeSha),
      JSON.stringify(modsAfter.hashes),
    );
    check('模组只写 IDB 层', modsAfter.local.length === 0, modsAfter.local.join(', '));

    const drifted = keysAfter.filter(([, value], index) => value !== keysBefore[index]?.[1]);
    check(
      '本地键逐项一致',
      drifted.length === 0,
      drifted.map(([key, value]) => `${key}=${String(value).slice(0, 24)}`).join(', '),
    );

    // 界面：选文件 → 预览（摘要 + 树）→ 开始恢复 → 状态行给出结果
    await cdp.evaluate(`document.querySelector('[data-advbk-subtab="import"]').click(); true`);
    // 几 MB 的包要读上一会儿：条目应当逐段上树，摘要等本机扫描落地才出来
    await cdp.evaluate(`(() => {
    const pane = document.querySelector('[data-advbk-pane="import"]');
    window.__abStream = { early: 0, done: false };
    const observer = new MutationObserver(() => {
      const rows = pane.querySelectorAll('.advbk-row').length;
      if (pane.querySelector('[data-advbk-summary]:not([hidden])')) {
        window.__abStream.done = true;
        observer.disconnect();
        return;
      }
      window.__abStream.early = Math.max(window.__abStream.early, rows);
    });
    observer.observe(pane, { childList: true, subtree: true, attributes: true, attributeFilter: ['hidden'] });
    return true;
  })()`);
    await cdp.send('DOM.enable');
    const { result: picker } = await cdp.send('Runtime.evaluate', { expression: `document.querySelector('input[data-advbk-file]')` });
    await cdp.send('DOM.setFileInputFiles', { objectId: picker.objectId, files: [source] });
    // 摘要与树是两次渲染（包解析 / 本机扫描），等摘要真的露出来再读
    const previewed = await cdp.waitFor(
      `document.querySelector('[data-advbk-pane="import"] [data-advbk-summary]')?.hidden === false`,
      60000,
    );
    await waitUntil(cdp, `window.__abStream.done`);
    const streamEvidence = await cdp.evaluate('window.__abStream');
    check(
      '读包时条目先上树、摘要随后才出',
      streamEvidence.early > 0 && streamEvidence.done,
      JSON.stringify(streamEvidence),
    );
    const preview = await cdp.evaluate(`(() => {
    const pane = document.querySelector('[data-advbk-pane="import"]');
    return {
      summary: pane?.querySelector('[data-advbk-summary]')?.textContent ?? '',
      rows: pane?.querySelectorAll('.advbk-row').length ?? 0,
      sizes: [...pane?.querySelectorAll('.advbk-row .advbk-row-size') ?? []].map(node => node.textContent ?? ''),
      modes: [...pane.querySelectorAll('[data-advbk-mode]')].map(node => node.dataset.advbkMode),
      start: !pane?.querySelector('[data-advbk-start-import]')?.disabled,
    };
  })()`);
    check('选中包先给摘要再开跑', previewed && /(\d+)/.test(preview.summary), preview.summary.slice(0, 100));
    check('预览树列出包内叶子', preview.rows >= 3, `${preview.rows} 行`);
    const sized = preview.sizes.filter(text => text !== '—' && /\d/.test(text)).length;
    check(
      '恢复页的树带体积而不是一片破折号',
      preview.sizes.length > 0 && sized >= Math.ceil(preview.sizes.length * 0.8),
      `${sized}/${preview.sizes.length}`,
    );
    check('四种恢复模式都在页面上', JSON.stringify(preview.modes) === JSON.stringify(['merge', 'overwrite', 'missing', 'clean']), preview.modes.join(','));
    check('摘要出来才允许开始', preview.start);
    if (SHOT) {
      const shot = await cdp.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true });
      await writeFile(SHOT.replace(/\.png$/i, '-import.png'), Buffer.from(shot.data, 'base64'));
    }
    await cdp.evaluate(`document.querySelector('[data-advbk-start-import]').click(); true`);
    // 点击处理是同步的：这时守卫已经挂上，恢复还没跑完
    const guardedDuringRestore = await cdp.evaluate(`(() => {
    const event = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(event);
    return event.defaultPrevented;
  })()`);
    check('恢复期间挂上刷新守卫', guardedDuringRestore);
    const imported = await cdp.waitFor(
      `/(已恢复|Restored)/.test(document.querySelector('.advbk-toast')?.textContent ?? '')`,
      60000,
    );
    const status = await cdp.evaluate(`document.querySelector('.advbk-toast')?.textContent ?? ''`);
    check('面板导入按钮走完整流程', imported, status);
    // 动了模组就要提醒重载：确认框出来后选「稍后」，后面的断言还在同一个页面里跑
    const reloadAsked = await cdp.waitFor(`document.querySelector('[data-advbk-answer="ok"]')`, 20000);
    check('恢复动了模组后提醒重载', reloadAsked);
    // 守卫要随任务结束撤掉，否则「立即重载」还要再确认一次
    const releasedAfterRestore = await cdp.evaluate(`(() => {
    const event = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(event);
    return !event.defaultPrevented;
  })()`);
    check('恢复结束后撤掉刷新守卫', releasedAfterRestore);
    if (reloadAsked) await cdp.evaluate(`document.querySelector('[data-advbk-answer=""]').click(); true`);

    // 只补缺失：本机这一槽更新就保留本机
    const packedDate = savesSection.details.find(item => item.slot === 0)?.data?.date ?? 0;
    await cdp.evaluate(`window.__ab.touch(0, ${JSON.stringify({ date: packedDate + 3600000, data: { __abProbe: 'local-newer' } })})`);
    const newer = await runImport(cdp, 'restore-source.b64', 'missing');
    const keptState = await cdp.evaluate(`(async () => {
    const saves = await window.__ab.saves();
    return { marker: await window.__ab.marker(0), date: saves.details.find(item => item.slot === 0)?.date ?? 0 };
  })()`);
    check(
      '只补缺失：本机更新的存档保留',
      keptState.marker === 'local-newer' && keptState.date === packedDate + 3600000,
      JSON.stringify(keptState),
    );
    check(
      '只补缺失：已有的模组与键跳过',
      newer.skipped >= 3 && newer.failed === 0,
      JSON.stringify({ applied: newer.applied, skipped: newer.skipped, failed: newer.failed }),
    );

    // 反向：本机更旧也照样保留——补缺只补「本机没有的槽」，不比日期
    await cdp.evaluate(`window.__ab.touch(0, ${JSON.stringify({ date: packedDate - 3600000, data: { __abProbe: 'local-older' } })})`);
    await runImport(cdp, 'restore-source.b64', 'missing');
    const olderState = await cdp.evaluate(`(async () => {
    const saves = await window.__ab.saves();
    return { marker: await window.__ab.marker(0), date: saves.details.find(item => item.slot === 0)?.date ?? 0 };
  })()`);
    check(
      '只补缺失：本机更旧的存档也不覆盖',
      olderState.marker === 'local-older' && olderState.date === packedDate - 3600000,
      JSON.stringify(olderState),
    );

    // 坏包：模组哈希对不上，失败项进报告，其他分区照常写入
    const broken = { ...files };
    broken['manifest.json'] = new TextEncoder().encode(JSON.stringify({
      ...manifest,
      mods: { ...manifest.mods, items: manifest.mods.items.map(item => ({ ...item, sha256: '0'.repeat(64) })) },
    }));
    await writeFile(path.join(UPLOAD_DIR, 'broken.b64'), Buffer.from(zipSync(broken, { level: 0 })).toString('base64'));
    const brokenResult = await runImport(cdp, 'broken.b64', 'merge');
    check(
      '坏包里的模组进报告',
      brokenResult.failed >= 2 && brokenResult.failures.some(line => /校验失败/.test(line)),
      (brokenResult.failures ?? []).join(' | '),
    );
    check(
      '失败项不中断其他分区',
      brokenResult.applied >= 1,
      JSON.stringify({ applied: brokenResult.applied, skipped: brokenResult.skipped }),
    );

  }

  async function cleanChecks(cdp) {
    const source = path.join(UPLOAD_DIR, 'restore-source.zip');
    const files = unzipSync(new Uint8Array(await readFile(source)));
    const text = name => new TextDecoder().decode(files[name]);
    const packedFeats = JSON.parse(text('keys.json')).items.find(entry => entry.a === 'ls:dolFeats')?.v ?? '{}';
    const packedDate = JSON.parse(text('saves.json')).details.find(item => item.slot === 0)?.data?.date ?? 0;

    const seeded = await cdp.evaluate('window.__ab.seed()');
    check(
      '造出本机独有的槽、模组与键',
      seeded.slots.includes(3) && seeded.mods.includes('local-only.mod.zip'),
      JSON.stringify(seeded),
    );

    // 覆盖：包内条目整项写入，本机多出来的保留——删除是干净恢复独有的一步
    await cdp.evaluate(`window.__ab.touch(0, ${JSON.stringify({ date: packedDate + 7200000, data: { __abProbe: 'stale' } })})`);
    await cdp.evaluate(`(() => {
    const feats = JSON.parse(${JSON.stringify(packedFeats)});
    feats.local_only_feat = '2019-01-01';
    localStorage.setItem('dolFeats', JSON.stringify(feats));
    return true;
  })()`);
    const overwritten = await runImport(cdp, 'restore-source.b64', 'overwrite');
    check('覆盖恢复没有失败项', overwritten.failed === 0, (overwritten.failures ?? []).join(' | '));
    // 覆盖只删「手动存档 / 模组 / 解密口令」三组里没勾的：包内没有手动存档，槽不删；模组包会删
    check('覆盖只删这三组里没勾的', overwritten.deleted === 1, `deleted=${overwritten.deleted}`);
    const afterOverwrite = await cdp.evaluate(`(async () => {
    const saves = await window.__ab.saves();
    const mods = await window.__ab.mods();
    return {
      slots: saves.saves.map(item => item.slot),
      date: saves.details.find(item => item.slot === 0)?.date ?? 0,
      marker: await window.__ab.marker(0),
      mods: mods.idb,
      probeKey: localStorage.getItem('advbkProbeKey'),
      feats: localStorage.getItem('dolFeats'),
    };
  })()`);
    check(
      '覆盖：包内的存档槽回到包内状态',
      afterOverwrite.marker === null && afterOverwrite.date === packedDate,
      JSON.stringify({ marker: afterOverwrite.marker, date: afterOverwrite.date }),
    );
    check(
      '覆盖：本机独有的槽与键保留，模组被删',
      afterOverwrite.slots.includes(3)
        && !afterOverwrite.mods.includes('local-only.mod.zip')
        && afterOverwrite.mods.includes('probe.mod.zip')
        && afterOverwrite.probeKey !== null,
      JSON.stringify({ slots: afterOverwrite.slots, mods: afterOverwrite.mods, probeKey: afterOverwrite.probeKey }),
    );
    check('覆盖：进度数据不与本机合并', afterOverwrite.feats === packedFeats, String(afterOverwrite.feats).slice(0, 120));

    // 覆盖那一步已经把本机独有的模组删了，重种一份，干净恢复的删除数才有三项可比
    await cdp.evaluate('window.__ab.seed()');
    const first = await runImport(cdp, 'restore-source.b64', 'clean');
    check('干净恢复没有失败项', first.failed === 0, (first.failures ?? []).join(' | '));
    check('干净恢复报告删除数', first.deleted >= 2, `deleted=${first.deleted}`);

    const afterFirst = await cdp.evaluate(`(async () => {
    const saves = await window.__ab.saves();
    const mods = await window.__ab.mods();
    return {
      slots: saves.saves.map(item => item.slot),
      details: saves.details.map(item => item.slot),
      mods: mods.idb,
      probeKey: localStorage.getItem('advbkProbeKey'),
      selfKey: localStorage.getItem('AdvancedBackup:settings'),
      snapshots: await window.__ab.snapshots(),
    };
  })()`);
    check('本机独有的槽被删掉', JSON.stringify(afterFirst.slots) === '[0]' && JSON.stringify(afterFirst.details) === '[0]', JSON.stringify(afterFirst.slots));
    check(
      '本机独有的模组被删掉、包内的留下',
      !afterFirst.mods.includes('local-only.mod.zip') && afterFirst.mods.includes('probe.mod.zip'),
      afterFirst.mods.join(', '),
    );
    check('干净恢复默认保留未分类键', afterFirst.probeKey === 'local only', String(afterFirst.probeKey));
    check('本模组自身的键保留', afterFirst.selfKey !== null, String(afterFirst.selfKey));
    check('快照库保留且留下自动快照', afterFirst.snapshots.exists && afterFirst.snapshots.count >= 1, JSON.stringify(afterFirst.snapshots));

    // 勾选就是删除的边界：包内有、这次没勾的那一条，本机那份也要删掉
    await cdp.evaluate('window.__ab.seed()');
    const manifest = JSON.parse(text('manifest.json'));
    const packAddrs = [
      ...manifest.index.keys.map(entry => entry.a),
      ...manifest.index.saves.map(entry => `save:idb/${entry.slot}`),
      ...manifest.index.dbs.map(entry => `idb:${entry.name}`),
      ...manifest.mods.items.map(item => `mod:${item.stored}`),
      'modlist:order',
      'modlist:hidden',
    ];
    // 同时验证无效条目的保底处理：取消勾选的模组会被卸载，名字不能留在顺序列表里
    const partial = await runImport(cdp, 'restore-source.b64', 'clean', {
      selected: packAddrs.filter(addr => addr !== 'ls:advbkProbeKey' && addr !== 'mod:probe.mod.zip'),
      deleteUnclassified: true,
    });
    const afterPartial = await cdp.evaluate(`(async () => {
    const mods = await window.__ab.mods();
    return {
      probeKey: localStorage.getItem('advbkProbeKey'),
      feats: localStorage.getItem('dolFeats'),
      mods: mods.idb,
    };
  })()`);
    check(
      '包内没勾的条目也被删掉',
      partial.failed === 0 && afterPartial.probeKey === null && afterPartial.feats !== null,
      JSON.stringify({ failed: partial.failed, deleted: partial.deleted, ...afterPartial }),
    );
    check(
      '被删的模组不留在顺序列表里',
      !afterPartial.mods.includes('probe.mod.zip'),
      afterPartial.mods.join(', '),
    );

    // 写入失败的那一类不删：把 saves 仓的 put 打成抛错
    await cdp.evaluate('window.__ab.seed()');
    await cdp.evaluate(`(() => {
    window.__abPut = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (...args) {
      if (this.name === 'saves') throw new Error('probe failure');
      return window.__abPut.apply(this, args);
    };
    return true;
  })()`);
    const broken = await runImport(cdp, 'restore-source.b64', 'clean');
    const afterBroken = await cdp.evaluate(`(async () => {
    const saves = await window.__ab.saves();
    const mods = await window.__ab.mods();
    return {
      slots: saves.saves.map(item => item.slot),
      mods: mods.idb,
      probeKey: localStorage.getItem('advbkProbeKey'),
    };
  })()`);
    await cdp.evaluate(`(() => { IDBObjectStore.prototype.put = window.__abPut; delete window.__abPut; return true; })()`);

    check('写入失败进报告', broken.failed >= 1, (broken.failures ?? []).join(' | '));
    check('失败分类跳过删除', afterBroken.slots.includes(3), JSON.stringify(afterBroken.slots));
    check('其余已分类数据照常镜像', !afterBroken.mods.includes('local-only.mod.zip') && afterBroken.probeKey === 'local only', JSON.stringify(afterBroken));

    const second = await runImport(cdp, 'restore-source.b64', 'clean');
    const afterSecond = await cdp.evaluate(`window.__ab.saves()`);
    check('修好后重跑能删干净', second.failed === 0 && JSON.stringify(afterSecond.saves.map(item => item.slot)) === '[0]', JSON.stringify(afterSecond.saves.map(item => item.slot)));

    // 界面：干净恢复要预告删除数，动「未识别数据」前再确认一次
    const seededAgain = await cdp.evaluate('window.__ab.seed()');
    check(
      '面板干净恢复前种出本机独有数据',
      seededAgain.slots.includes(3) && seededAgain.mods.includes('local-only.mod.zip'),
      JSON.stringify(seededAgain),
    );
    await cdp.evaluate(`document.querySelector('[data-advbk-subtab="import"]').click(); true`);
    // 说明讲的是「这个包会做什么」：与摘要同进同退，没有包时不摆一句话
    const noteGate = await cdp.evaluate(`(() => {
    const pane = document.querySelector('[data-advbk-pane="import"]');
    return {
      hasPlan: pane.querySelector('[data-advbk-summary]')?.hidden === false,
      noteHidden: pane.querySelector('[data-advbk-mode-note]')?.hidden ?? null,
    };
  })()`);
    check('模式说明与摘要同进同退', noteGate.hasPlan === (noteGate.noteHidden === false), JSON.stringify(noteGate));
    const { result: picker } = await cdp.send('Runtime.evaluate', { expression: `document.querySelector('input[data-advbk-file]')` });
    await cdp.send('DOM.setFileInputFiles', { objectId: picker.objectId, files: [source] });
    await cdp.waitFor(`document.querySelector('[data-advbk-pane="import"] [data-advbk-summary]')?.hidden === false`, 60000);
    await afterLayout(cdp);
    // 默认模式是合并：本机种着独有数据，但「不会删」的模式不该挂出删除预告
    const mergeHint = await cdp.evaluate(`document.querySelector('[data-advbk-pane="import"] [data-advbk-summary]')?.textContent ?? ''`);
    check('非干净恢复不预告删除', !/(删除|delete)/i.test(mergeHint), mergeHint.slice(0, 100));
    // 四句说明都以按钮上的同一个词开头：前缀写在词条里，代码不拼
    const modeNotes = await cdp.evaluate(`(() => {
    const pane = document.querySelector('[data-advbk-pane="import"]');
    const out = [];
    for (const mode of ['merge', 'overwrite', 'missing', 'clean']) {
      pane.querySelector('[data-advbk-mode="' + mode + '"]').click();
      const note = pane.querySelector('[data-advbk-mode-note]');
      out.push({
        mode,
        label: pane.querySelector('[data-advbk-mode="' + mode + '"]').textContent,
        hidden: note.hidden,
        text: note.textContent,
      });
    }
    return out;
  })()`);
    check(
      '四种模式各有一句说明且句首与按钮同词',
      modeNotes.every(row => !row.hidden && row.text.startsWith(row.label)),
      modeNotes.map(row => `${row.mode}:${row.text.slice(0, 10)}`).join(' | '),
    );
    const offered = await cdp.waitFor(
      `[...document.querySelectorAll('[data-advbk-pane="import"] .advbk-note')].some(node => !node.hidden && /(勾选|selected)/.test(node.textContent || ''))`,
      5000,
    );
    const cleanHint = await cdp.evaluate(`(() => {
    const pane = document.querySelector('[data-advbk-pane="import"]');
    const summary = pane.querySelector('[data-advbk-summary]')?.textContent ?? '';
    const notes = [...pane.querySelectorAll('.advbk-note')].filter(node => !node.hidden).map(node => node.textContent);
    const keepSelf = pane.querySelector('[data-advbk-keep-self]');
    return {
      summary,
      notes,
      treeHidden: pane.querySelector('.advbk-tree')?.hidden ?? null,
      forecast: pane.querySelector('[data-advbk-summary]')?.dataset.advbkForecast ?? '',
      keepSelf: keepSelf?.checked ?? null,
      keepSelfHidden: keepSelf?.closest('.advbk-option')?.hidden ?? null,
    };
  })()`);
    check(
      '干净恢复预告删除数且分组树照常可勾',
      /删除/.test(cleanHint.summary) && cleanHint.treeHidden === false,
      `${cleanHint.summary.slice(0, 80)} · tree=${cleanHint.treeHidden} · ${cleanHint.forecast}`,
    );
    check('干净说明讲清勾选与删除', cleanHint.notes.some(text => /(勾选|selected)/.test(text)), String(offered));
    check(
      '干净模式带「保留本模组」且默认勾选',
      cleanHint.keepSelf === true && cleanHint.keepSelfHidden === false,
      JSON.stringify({ keepSelf: cleanHint.keepSelf, hidden: cleanHint.keepSelfHidden }),
    );
    // 「保留本模组」那一行比上面多一个 (?)：它带着原版的 1px 下边框，
    // 若不把它移出布局，同一行会被撑高 1px、行内文字相对邻居下沉 0.5px，
    // 整块黑色卡片跟着变高。切回合并模式再量一次，两次必须完全一致。
    const optionsBox = await cdp.evaluate(`(() => {
    const pane = document.querySelector('[data-advbk-pane="import"]');
    const options = pane.querySelector('.advbk-options');
    if (!options) return null;
    const first = options.querySelector('.advbk-option');
    const read = () => ({
      options: +options.getBoundingClientRect().height.toFixed(3),
      row: +first.getBoundingClientRect().height.toFixed(3),
      top: +(first.getBoundingClientRect().top - options.getBoundingClientRect().top).toFixed(3),
      align: getComputedStyle(first).alignItems,
    });
    const withRow = read();
    pane.querySelector('[data-advbk-mode="merge"]').click();
    const withoutRow = read();
    pane.querySelector('[data-advbk-mode="clean"]').click();
    return { withRow, withoutRow };
  })()`);
    check(
      '多出「保留本模组」行不撑高选项块',
      optionsBox !== null
        && optionsBox.withRow.options === optionsBox.withoutRow.options
        && optionsBox.withRow.row === optionsBox.withoutRow.row
        && optionsBox.withRow.top === optionsBox.withoutRow.top,
      JSON.stringify(optionsBox),
    );
    // 勾选参与删除：换成只勾模组的档，本机的存档 / 进度 / 设置就进了删除名单
    const presetFlip = await cdp.evaluate(`(() => {
    const pane = document.querySelector('[data-advbk-pane="import"]');
    const total = () => Object.values(JSON.parse(pane.querySelector('[data-advbk-summary]')?.dataset.advbkForecast ?? '{}'))
      .reduce((sum, value) => sum + (value ?? 0), 0);
    const full = total();
    pane.querySelector('[data-advbk-preset="mods"]').click();
    const mods = total();
    pane.querySelector('[data-advbk-preset="full"]').click();
    return { full, mods, back: total() };
  })()`);
    check(
      '勾选变少时删除预告变大',
      presetFlip.mods > presetFlip.full && presetFlip.back === presetFlip.full,
      JSON.stringify(presetFlip),
    );
    // 刚选包时的预告不授权删除。选包后新增键，确认必须包含它；取消不得写快照或恢复。
    const unclassified = await cdp.evaluate(`(() => {
    const pane = document.querySelector('[data-advbk-pane="import"]');
    const box = pane.querySelector('[data-advbk-delete-unclassified]');
    const row = box.closest('.advbk-option');
    const tooltip = row.querySelector('.advbk-option-help');
    const count = () => JSON.parse(pane.querySelector('[data-advbk-summary]').dataset.advbkForecast).other ?? 0;
    const initial = { checked: box.checked, visible: !row.hidden, other: count() };
    box.click();
    const optedIn = count();
    pane.querySelector('[data-advbk-mode="merge"]').click();
    const hidden = row.hidden && !box.checked;
    pane.querySelector('[data-advbk-mode="clean"]').click();
    const reset = !box.checked && count() === 0;
    box.click();
    const summary = pane.querySelector('[data-advbk-summary]').textContent;
    const tip = tooltip.getAttribute('tooltip') ?? tooltip.querySelector('span')?.textContent;
    return { initial, optedIn, hidden, reset, summary, tip, separate: !tooltip.closest('label') };
  })()`);
    check('干净恢复默认不删除未分类数据', unclassified.initial.visible && !unclassified.initial.checked && unclassified.initial.other === 0, JSON.stringify(unclassified));
    check('勾选后预告未分类删除，切出干净模式清除勾选', unclassified.optedIn > 0 && unclassified.hidden && unclassified.reset, JSON.stringify(unclassified));
    check('删除预告表明数量为预计值', /预计删除本机 \d+ 项/.test(unclassified.summary), unclassified.summary);
    check('独立说明提示同引擎游戏用户勿勾选', unclassified.separate && /相同引擎.*勿勾选/.test(unclassified.tip), unclassified.tip);
    const otherCount = unclassified.optedIn;
    const beforeConfirm = await cdp.evaluate(`(async () => {
    localStorage.setItem('abProbeLateDeletion', 'late');
    return {
      slots: (await window.__ab.saves()).saves,
      snapshots: (await window.AdvancedBackup.snapshots.list()).map(row => row.id),
    };
  })()`);
    const clickStart = () => cdp.evaluate(`document.querySelector('[data-advbk-start-import]').click(); true`);
    const confirmReady = () => cdp.waitFor(`document.querySelector('[data-advbk-answer="ok"]')`, 20000);
    await clickStart();
    const asked = await confirmReady();
    check('有删除时先二次确认', asked);
    const body = await cdp.evaluate(`(() => {
    const ok = document.querySelector('[data-advbk-answer="ok"]');
    return (ok?.closest('#ui-dialog-body') ?? ok?.parentElement?.parentElement)?.textContent ?? '';
  })()`);
    check('最终确认包含选包后新增的未分类键', new RegExp((otherCount + 1) + ' (?:项未分类|unclassified)').test(body), body.slice(0, 120));
    if (asked) await cdp.evaluate(`document.querySelector('[data-advbk-answer=""]').click(); true`);
    const unlocked = await cdp.waitFor(`document.querySelector('[data-advbk-start-import]:enabled')`, 20000);
    const afterCancel = await cdp.evaluate(`(async () => ({
    late: localStorage.getItem('abProbeLateDeletion'),
    slots: (await window.__ab.saves()).saves,
    snapshots: (await window.AdvancedBackup.snapshots.list()).map(row => row.id),
  }))()`);
    check('取消最终确认不删除、不写存档或快照', unlocked && afterCancel.late === 'late'
      && JSON.stringify(afterCancel.slots) === JSON.stringify(beforeConfirm.slots)
      && JSON.stringify(afterCancel.snapshots) === JSON.stringify(beforeConfirm.snapshots), JSON.stringify(afterCancel.snapshots));

    // 确认期间将同一个地址换成另一个：未列入确认的地址不能因总数相同而被删除。
    // 关闭自动快照，单独验证删除边界；移走扫描时存在的键会触发快照的缺项保护。
    const toggleAutoSnapshot = () => cdp.evaluate(`(() => {
    const checkbox = document.querySelector('[data-advbk-pane="import"] .advbk-options input[type="checkbox"]:not([data-advbk-keep-self])');
    checkbox.click();
    return checkbox.checked;
  })()`);
    await toggleAutoSnapshot();
    await clickStart();
    const askedAgain = await confirmReady();
    if (askedAgain) await cdp.evaluate(`(() => {
    localStorage.removeItem('abProbeLateDeletion');
    localStorage.setItem('abProbeUnconfirmedDeletion', 'keep');
    document.querySelector('[data-advbk-answer="ok"]').click();
    return true;
  })()`);
    const cleaned = await cdp.waitFor(
      `/(已恢复|Restored)/.test(document.querySelector('.advbk-toast')?.textContent ?? '')`,
      60000,
    );
    const cleanStatus = await cdp.evaluate(`document.querySelector('.advbk-toast')?.textContent ?? ''`);
    check('面板干净恢复走完整流程', cleaned, cleanStatus);
    const unconfirmed = await cdp.evaluate(`(() => {
    const value = localStorage.getItem('abProbeUnconfirmedDeletion');
    localStorage.removeItem('abProbeUnconfirmedDeletion');
    return value;
  })()`);
    check('确认期间以同数量替换的未确认键不删除', askedAgain && unconfirmed === 'keep', String(unconfirmed));
    if (otherCount > 0) {
      check('干净恢复报告删除数', /(已删除|Deleted)/.test(cleanStatus), cleanStatus);
    }
    // 干净恢复必然删过东西（镜像），收尾同样会问要不要重载
    const cleanReload = await cdp.waitFor(`document.querySelector('[data-advbk-answer="ok"]')`, 20000);
    check('干净恢复后提醒重载', cleanReload);
    if (cleanReload) await cdp.evaluate(`document.querySelector('[data-advbk-answer=""]').click(); true`);
    await toggleAutoSnapshot();
  }

  /**
   * 干净恢复留下的空库：当页只清记录，重载后才真正删除。
   *
   * 三种库各造一个——有归属但归属模组没加载（删）、归属已加载模组（留）、没有映射（留）。
   * 映射写在页面里而不是运行期注册：清理发生在重载之后，那时运行期注册的条目已经没了。
   */
  async function pendingDropChecks(cdp) {
    const info = await cdp.evaluate(`(() => {
    ${MOD_LAYOUT}
    let loaded = null;
    try {
      const value = window.modUtils?.getModListName?.();
      loaded = Array.isArray(value) ? value : null;
    } catch (error) {
      loaded = null;
    }
    return { loaded, gameDb: 'degrees-of-lewdity', modDb: layout.db };
  })()`);

    // 三个探针库都有仓库、都没有记录：清空之后就是空壳
    await cdp.evaluate(`(async () => {
    for (const name of ['abDropDb', 'abKeepDb', 'abLooseDb']) {
      const db = await new Promise((resolve, reject) => {
        const request = indexedDB.open(name, 1);
        request.onupgradeneeded = () => request.result.createObjectStore('probe', { keyPath: 'id' });
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
      db.close();
    }
    return true;
  })()`);

    // 关掉「保留本模组」：本模组的数据（含快照库）一起进删除范围
    const result = await runImport(cdp, 'restore-source.b64', 'clean', { keepSelf: false, deleteUnclassified: true });
    check('干净恢复没有失败项', result.failed === 0, (result.failures ?? []).join(' | '));
    const marked = await cdp.evaluate(`localStorage.getItem('AdvancedBackup:pendingDrop')`);
    const dropped = marked ? JSON.parse(marked) : [];
    check(
      '干净恢复把清空的库名记进标记',
      ['abDropDb', 'abKeepDb', 'abLooseDb'].every(name => dropped.includes(name)),
      String(marked),
    );
    check(
      '标记不含游戏库与 ModLoader 库',
      ![info.gameDb, info.modDb].some(name => dropped.includes(name)),
      String(marked),
    );
    check('关掉保留本模组后快照库进标记', dropped.includes('AdvancedBackup'), String(marked));

    await reloadPage(cdp);
    const booted = await cdp.waitFor(`window.SugarCube?.State && window.AdvancedBackup`, 180000);
    check('重载后正本已加载', booted);
    // 清理是 :storyready 之后的异步任务：标记被清掉就是跑完了
    const cleared = await cdp.waitFor(`localStorage.getItem('AdvancedBackup:pendingDrop') === null`, 60000);
    const after = await cdp.evaluate(`(async () => ({
    names: (await indexedDB.databases()).map(item => item.name),
    mark: localStorage.getItem('AdvancedBackup:pendingDrop'),
  }))()`);
    check('重载后标记被清空', cleared && after.mark === null, JSON.stringify(after));
    check('关掉保留后快照空库被删除', !after.names.includes('AdvancedBackup'), JSON.stringify(after.names));

    if (!info.loaded) {
      // 拿不到已加载列表时整体放弃：「没有人在用」是假象，删了就是删掉正在用的库
      check('拿不到已加载列表时一个库都不删', after.names.includes('abDropDb'), JSON.stringify(after.names));
      console.log('  跳过归属判据：宿主没有 getModListName');
    } else {
      check('无主空库重载后被删除', !after.names.includes('abDropDb'), JSON.stringify(after.names));
      if (info.loaded.includes('ModLoaderGui')) {
        check('归属已加载模组的库保留', after.names.includes('abKeepDb'), JSON.stringify(after.names));
      } else {
        console.log('  跳过已加载归属断言：ModLoaderGui 不在加载列表里');
      }
      check('没有映射的库保留', after.names.includes('abLooseDb'), JSON.stringify(after.names));
    }

    // 别把探针库留给后面的扫描与导出
    await cdp.evaluate(`(async () => {
    for (const name of ['abDropDb', 'abKeepDb', 'abLooseDb']) {
      await new Promise(resolve => {
        const request = indexedDB.deleteDatabase(name);
        request.onsuccess = () => resolve(true);
        request.onerror = () => resolve(true);
        request.onblocked = () => resolve(true);
      });
    }
    return true;
  })()`);

    // 重载清掉了助手与面板，补回来——后面的用例照常从导出页开始
    await cdp.evaluate(RESTORE_HELPERS);
    // 快照库被真删了：恢复页的快照下拉在后面还要用，补一份回去（顺便验证重建路径）
    const restoredSnap = await cdp.evaluate('window.AdvancedBackup.snapshots.create().then(() => window.AdvancedBackup.snapshots.list().then(rows => rows.length))');
    check('快照空库可继续写入', restoredSnap >= 1, String(restoredSnap));
    await cdp.evaluate(`window.AdvancedBackup.open(); true`);
    const ready = await cdp.waitFor(`document.querySelector('[data-advbk-subtab="export"]')`, 30000);
    check('清理后能重新打开面板', ready);
  }

  /**
   * 各模式的删除范围与合并：
   * 覆盖只删「手动存档 / 模组 / 解密口令」三组里没勾的，补缺的进度与列表按合并走。
   * 用一份自己造的包验——前面那套夹具没有手动存档与解密口令。
   */
  async function scopeChecks(cdp) {
    // 包内：手动槽 3、解密口令 A、剧情标记、成就
    await cdp.evaluate(`window.__ab.seed(3)`);
    await cdp.evaluate(`localStorage.setItem('SimpleCryptWrapper_ProbeMod_password', 'pw-pack')`);
    await cdp.evaluate(`localStorage.setItem('hopelessCycle', 'pack_only')`);
    await cdp.evaluate(`localStorage.setItem('dolFeats', JSON.stringify({ pack_feat: '2020-01-01' }))`);
    await rescan(cdp);
    const selected = await fullSelection(cdp);
    console.log(`  本机选择：${selected.length} 项${selected.includes('ls:hopelessCycle') ? '' : '（缺剧情标记）'}`);
    await cdp.evaluate(`window.__ab.packTo('scoped.b64', ${JSON.stringify(selected)})`);

    // 包外：手动槽 7 + 解密口令 B
    await cdp.evaluate(`window.__ab.seed(7)`);
    await cdp.evaluate(`localStorage.setItem('SimpleCryptWrapper_OtherMod_password', 'pw-local')`);

    const overwrite = await runImport(cdp, 'scoped.b64', 'overwrite');
    const afterOverwrite = await cdp.evaluate(`(async () => ({
    slots: (await window.__ab.saves()).saves.map(item => item.slot),
    packed: localStorage.getItem('SimpleCryptWrapper_ProbeMod_password'),
    other: localStorage.getItem('SimpleCryptWrapper_OtherMod_password'),
  }))()`);
    check(
      '覆盖：手动存档只留勾选的槽',
      overwrite.failed === 0 && afterOverwrite.slots.includes(3) && !afterOverwrite.slots.includes(7),
      JSON.stringify({ failed: overwrite.failed, deleted: overwrite.deleted, slots: afterOverwrite.slots }),
    );
    check(
      '覆盖：解密口令只留勾选的',
      afterOverwrite.packed === 'pw-pack' && afterOverwrite.other === null,
      JSON.stringify({ packed: afterOverwrite.packed, other: afterOverwrite.other }),
    );

    // 合并：成就按语义合并，剧情标记按「其他」整键覆盖（它只是某一刻的单键，并起来没有语义）
    await cdp.evaluate(`(() => {
    localStorage.setItem('hopelessCycle', 'local_only');
    localStorage.setItem('dolFeats', JSON.stringify({ local_only_feat: '2019-01-01' }));
    return true;
  })()`);
    const mergeRun = await runImport(cdp, 'scoped.b64', 'merge');
    const mergedKeys = await cdp.evaluate(`({
    story: localStorage.getItem('hopelessCycle'),
    feats: Object.keys(JSON.parse(localStorage.getItem('dolFeats') || '{}')).sort(),
  })`);
    check(
      '合并：成就合并、剧情标记整键覆盖',
      mergeRun.failed === 0
        && mergedKeys.story === 'pack_only'
        && mergedKeys.feats.includes('local_only_feat')
        && mergedKeys.feats.includes('pack_feat'),
      JSON.stringify({ ...mergedKeys, failed: mergeRun.failed, failures: mergeRun.failures }),
    );

    // 补缺：成就合并、顺序列表并集
    await cdp.evaluate(`(() => {
    localStorage.setItem('dolFeats', JSON.stringify({ local_only_feat: '2019-01-01' }));
    return true;
  })()`);
    await cdp.evaluate(`window.__ab.setOrder(['probe.mod.zip'])`);
    const missing = await runImport(cdp, 'scoped.b64', 'missing');
    const merged = await cdp.evaluate(`(async () => ({
    feats: Object.keys(JSON.parse(localStorage.getItem('dolFeats') || '{}')).sort(),
    mods: (await window.__ab.mods()).idb,
  }))()`);
    check(
      '补缺：成就按合并',
      missing.failed === 0 && merged.feats.includes('local_only_feat') && merged.feats.includes('pack_feat'),
      JSON.stringify(merged.feats),
    );
    check(
      '补缺：顺序列表按并集',
      merged.mods.includes('probe.mod.zip') && merged.mods.includes('probe-copy.mod.zip'),
      merged.mods.join(', '),
    );

    // 无效条目的保底处理：构造两份异常列表（各含一个库中没有的名字），再运行一次恢复。
    // 不勾选两份列表，完全交由对账处理。不变量是「启用 ∪ 禁用 = 已装」，且两份不相交。
    await cdp.evaluate(`(async () => {
    await window.__ab.setOrder(['ghost-order.mod.zip']);
    await window.__ab.setHidden(['ghost-hidden.mod.zip']);
    return true;
  })()`);
    const sweep = await runImport(cdp, 'scoped.b64', 'merge', {
      selected: selected.filter(addr => !addr.startsWith('modlist:')),
    });
    const lists = await cdp.evaluate(`(async () => {
    const lists = await window.__ab.modLists();
    const installed = (await window.__ab.mods()).idb;
    return {
      installed: [...installed].sort(),
      order: lists.order,
      hidden: lists.hidden,
      union: [...new Set([...lists.order, ...lists.hidden])].sort(),
      overlap: lists.order.filter(name => lists.hidden.includes(name)),
    };
  })()`);
    check(
      '两份列表合起来正好等于已装模组',
      sweep.failed === 0 && JSON.stringify(lists.union) === JSON.stringify(lists.installed),
      JSON.stringify({ failed: sweep.failed, union: lists.union, installed: lists.installed }),
    );
    check(
      '两份列表没有交集',
      lists.overlap.length === 0,
      JSON.stringify({ order: lists.order, hidden: lists.hidden }),
    );
    check(
      '列表中的无效条目被清除',
      !lists.order.includes('ghost-order.mod.zip') && !lists.hidden.includes('ghost-hidden.mod.zip'),
      JSON.stringify({ order: lists.order, hidden: lists.hidden }),
    );

    // 交集：同一个名字同时出现在两份列表里。宿主只读启用列表，实际状态是启用，
    // 所以清的是禁用列表里那一份，而不是把模组停掉。
    await cdp.evaluate(`(async () => {
    await window.__ab.setOrder(['probe.mod.zip']);
    await window.__ab.setHidden(['probe.mod.zip', 'ghost-hidden.mod.zip']);
    return true;
  })()`);
    await runImport(cdp, 'scoped.b64', 'merge', {
      selected: selected.filter(addr => !addr.startsWith('modlist:')),
    });
    const deduped = await cdp.evaluate(`(async () => {
    const lists = await window.__ab.modLists();
    const installed = (await window.__ab.mods()).idb;
    return {
      order: lists.order,
      hidden: lists.hidden,
      union: [...new Set([...lists.order, ...lists.hidden])].sort(),
      installed: [...installed].sort(),
      overlap: lists.order.filter(name => lists.hidden.includes(name)),
    };
  })()`);
    check(
      '交集从禁用列表移除、模组仍启用',
      deduped.order.includes('probe.mod.zip') && !deduped.hidden.includes('probe.mod.zip'),
      JSON.stringify({ order: deduped.order, hidden: deduped.hidden }),
    );
    check(
      '去重后仍满足不变量',
      JSON.stringify(deduped.union) === JSON.stringify(deduped.installed) && deduped.overlap.length === 0,
      JSON.stringify(deduped),
    );
  }

  /**
   * 缺仓：包里列了库里没有的仓库，那些记录一条都写不进去。
   * 这一条以前只发警告、照样记「已恢复」，报告与事实相反。
   */
  async function schemaChecks(cdp) {
    const source = path.join(UPLOAD_DIR, 'restore-source.zip');
    const files = unzipSync(new Uint8Array(await readFile(source)));

    // 本机先建好 probe 仓，包内却多列一个 missing 仓
    await cdp.evaluate(`(async () => {
    const db = await new Promise((resolve, reject) => {
      const request = indexedDB.open('abProbeDb', 1);
      request.onupgradeneeded = () => {
        const store = request.result.createObjectStore('probe', { keyPath: 'id' });
        store.put({ id: 'local', ok: 0 });
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    db.close();
    return true;
  })()`);

    // v3 一库一条：先把包内原有的整库条目整体换掉，只留本机刚建的这个库
    for (const name of Object.keys(files)) if (/^idb\/.+\.json$/.test(name)) delete files[name];
    async function importDb(stores, version = 1) {
      const name = 'abProbeDb';
      const file = `idb/${name}.json`;
      const data = new TextEncoder().encode(JSON.stringify({ name, version, stores }));
      repack(files, { [file]: data }, manifest => {
        manifest.index.dbs = [{ name, b: data.length }];
        const entry = { id: 'idb', file, db: name, entries: 1, bytes: data.length, crc32: hex32(crc32(data)) };
        manifest.sections = [...manifest.sections.filter(item => item.id !== 'idb'), entry];
      });
      await writeFile(path.join(UPLOAD_DIR, 'schema-probe.b64'), Buffer.from(zipSync(files, { level: 0 })).toString('base64'));
      return runImport(cdp, 'schema-probe.b64', 'overwrite', { selected: [`idb:${name}`] });
    }

    const probe = { name: 'probe', keyPath: 'id', autoIncrement: false, indexes: [] };
    const result = await importDb([
      { ...probe, records: [{ key: 'k', value: { id: 'k', ok: 1 } }] },
      { ...probe, name: 'missing', records: [] },
    ]);
    const line = (result.failures ?? []).find(text => text.includes('abProbeDb')
      && /结构与备份不兼容，已跳过|has an incompatible structure; skipped/.test(text));
    check(
      '缺仓记为失败而不是「已恢复」',
      result.failed >= 1 && Boolean(line),
      `${result.failed} · ${(result.failures ?? []).join(' | ')}`,
    );

    const readProbe = () => cdp.evaluate(`(async () => {
    const db = await new Promise((resolve, reject) => {
      const request = indexedDB.open('abProbeDb');
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    const value = await new Promise((resolve, reject) => {
      const transaction = db.transaction('probe', 'readonly');
      const request = transaction.objectStore('probe').getAll();
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    db.close();
    return { version: db.version, value };
  })()`);
    const stored = await readProbe();
    check('缺仓时整库不写入', JSON.stringify(stored.value) === JSON.stringify([{ id: 'local', ok: 0 }]), JSON.stringify(stored));

    const mismatch = await importDb([{ ...probe, records: [
      { key: 'first', value: { id: 'first' } },
      { key: 'expected', value: { id: 'different' } },
    ] }]);
    const afterMismatch = await readProbe();
    check('内联主键与包内主键不一致时撤销清空和全部写入', mismatch.failed === 1
      && mismatch.failures.some(text => /主键与备份不一致|primary key that differs/.test(text))
      && JSON.stringify(afterMismatch) === JSON.stringify(stored), JSON.stringify({ mismatch, afterMismatch }));

    const deleteProbe = () => cdp.evaluate(`new Promise(resolve => {
    const request = indexedDB.deleteDatabase('abProbeDb');
    request.onsuccess = () => resolve(true);
    request.onerror = () => resolve(false);
    request.onblocked = () => resolve(false);
  })`);
    await deleteProbe();

    const compound = { ...probe, keyPath: ['group', 'id'], indexes: [{ name: 'lookup', keyPath: 'tag', unique: true, multiEntry: false }] };
    const records = [
      { key: ['a', 1], value: { group: 'a', id: 1, tag: 'same' } },
      { key: ['a', 2], value: { group: 'a', id: 2, tag: 'same' } },
    ];
    const badCreate = await importDb([{ ...compound, records }], 2);
    const exists = await cdp.evaluate(`indexedDB.databases().then(list => list.some(db => db.name === 'abProbeDb'))`);
    check('新库首批写入违反唯一索引时不留下空库', badCreate.failed === 1 && !exists, JSON.stringify({ badCreate, exists }));

    records[1].value.tag = 'different';
    const retried = await importDb([{ ...compound, records }], 3);
    const restored = await readProbe();
    check('修正后可以用包内版本重试并恢复复合主键', retried.failed === 0 && restored.version === 3
      && JSON.stringify(restored.value) === JSON.stringify(records.map(record => record.value)), JSON.stringify(restored));
    await deleteProbe();
  }

  /**
   * 旧包里的 Cookie 条目：不写、不删、给出警告；旧式存档仍按模式补缺 / 覆盖。
   */
  async function missingChecks(cdp) {
    const source = path.join(UPLOAD_DIR, 'restore-source.zip');
    const files = unzipSync(new Uint8Array(await readFile(source)));
    const encoder = new TextEncoder();
    const decoder = new TextDecoder();

    const keys = JSON.parse(decoder.decode(files['keys.json']));
    keys.items.push({ a: 'ck:abProbeCookie', v: 'packed' });
    repack(files, { 'keys.json': encoder.encode(JSON.stringify(keys)) }, manifest => {
      manifest.sections.find(section => section.id === 'keys').entries = keys.items.length;
      manifest.index.keys.push({ a: 'ck:abProbeCookie', b: 8 });
    });
    const saves = JSON.parse(decoder.decode(files['saves.json']));
    saves.legacy = { saves: '{"packed":1}', details: '{"packed":1}' };
    repack(files, { 'saves.json': encoder.encode(JSON.stringify(saves)) }, manifest => {
      const section = manifest.sections.find(item => item.id === 'saves');
      section.entries = saves.saves.length + saves.details.length + (saves.legacy ? 1 : 0);
      manifest.index.legacy = true;
    });
    await writeFile(path.join(UPLOAD_DIR, 'missing-probe.b64'), Buffer.from(zipSync(files, { level: 0 })).toString('base64'));

    const read = `({
    cookie: document.cookie,
    saves: localStorage.getItem('degrees-of-lewdity.saves'),
  })`;
    await cdp.evaluate(`(() => {
    document.cookie = 'abProbeCookie=local; path=/; SameSite=Lax';
    localStorage.setItem('degrees-of-lewdity.saves', '{"local":1}');
    localStorage.setItem('dolSaveDetails', '{"local":1}');
    return true;
  })()`);

    const kept = await runImport(cdp, 'missing-probe.b64', 'missing');
    const afterMissing = await cdp.evaluate(read);
    check(
      '只补缺失：旧式存档保留',
      afterMissing.saves === '{"local":1}',
      JSON.stringify(afterMissing),
    );
    check(
      '旧包 Cookie 不写：本机值不变',
      afterMissing.cookie.includes('abProbeCookie=local') && !afterMissing.cookie.includes('abProbeCookie=packed'),
      JSON.stringify(afterMissing.cookie),
    );
    check('旧包 Cookie 给出警告', kept.warnings >= 1, String(kept.warnings));

    const merged = await runImport(cdp, 'missing-probe.b64', 'merge');
    const afterMerge = await cdp.evaluate(read);
    check(
      '合并：Cookie 仍不写，旧式存档按包覆盖',
      afterMerge.saves === '{"packed":1}' && afterMerge.cookie.includes('abProbeCookie=local')
        && !afterMerge.cookie.includes('abProbeCookie=packed'),
      JSON.stringify(afterMerge),
    );
    check('合并：旧包 Cookie 同样给出警告', merged.warnings >= 1, String(merged.warnings));

    // 别把探针留在后面的扫描里
    await cdp.evaluate(`(() => {
    document.cookie = 'abProbeCookie=; path=/; max-age=0; SameSite=Lax';
    localStorage.removeItem('degrees-of-lewdity.saves');
    localStorage.removeItem('dolSaveDetails');
    return true;
  })()`);
  }

  /**
   * 「其他」页：配置（语言）与四种模式的语义细则。
   * 语言只存偏好、不换运行时语言，所以这里可以安全地改来改去。
   */
  async function otherChecks(cdp) {
    await cdp.evaluate(`document.querySelector('[data-advbk-subtab="other"]').click(); true`);
    // 首次渲染时面板还没进 DOM，排布由 ResizeObserver 在下一帧纠正，读之前先等它
    await afterLayout(cdp);
    const layout = await cdp.evaluate(`(() => {
    const pane = document.querySelector('[data-advbk-pane="other"]');
    return {
      tabs: [...document.querySelectorAll('[data-advbk-subtab]')].map(node => node.dataset.advbkSubtab),
      langs: [...pane.querySelectorAll('[data-advbk-lang]')].map(node => ({ value: node.dataset.advbkLang, active: node.classList.contains('active') })),
      filters: [...pane.querySelectorAll('[data-advbk-spec]')].map(node => node.dataset.advbkSpec),
    };
  })()`);

    /** 排布形态 + 表格结构：宽屏一张表、窄屏按模式分卡（门槛 700px，量的是列表自己的宽度） */
    const specShape = () => cdp.evaluate(`(() => {
    const list = document.querySelector('[data-advbk-pane="other"] .advbk-spec-list');
    const table = list.querySelector('.advbk-spec-table');
    return {
      width: Math.round(list.getBoundingClientRect().width),
      table: !!table,
      cards: list.querySelectorAll('[data-advbk-spec-mode]').length,
      heads: table ? [...table.querySelectorAll('thead th')].map(cell => cell.textContent) : [],
      aligns: table ? [...table.querySelectorAll('thead th')].map(cell => getComputedStyle(cell).textAlign) : [],
      cells: table ? [...table.querySelectorAll('tbody tr')].map(tr => tr.querySelectorAll('td').length) : [],
      names: table ? [...table.querySelectorAll('tbody th')].map(cell => cell.textContent) : [],
      manualOverwrite: table?.querySelector('[data-advbk-spec-row="manual"] td:nth-child(3)')?.textContent,
      otherClean: table?.querySelector('[data-advbk-spec-row="other"] td:last-child')?.textContent,
    };
  })()`);
    check(
      '第四个分页排在快照右侧',
      layout.tabs.join(',') === 'export,import,snapshots,other',
      layout.tabs.join(','),
    );
    // 默认值取自注入前的记录（新 profile 应为 auto）；当前选中项是测试固定的 zh
    const languageDefault = await cdp.evaluate(`sessionStorage.getItem('ab-test-lang-default') || 'auto'`);
    check(
      '语言三个选项、默认自动',
      layout.langs.map(item => item.value).join(',') === 'auto,zh,en'
        && layout.langs.find(item => item.active)?.value === 'zh'
        && languageDefault === 'auto',
      JSON.stringify({ langs: layout.langs, languageDefault }),
    );
    check(
      '细则筛选五个选项',
      layout.filters.join(',') === 'all,merge,overwrite,missing,clean',
      layout.filters.join(','),
    );
    const natural = await specShape();
    check(
      '细则按列表自身宽度选排布',
      natural.width >= 700
        ? natural.table && natural.cards === 0
        : !natural.table && natural.cards === 4,
      JSON.stringify({ width: natural.width, table: natural.table, cards: natural.cards }),
    );

    // 这台机器的面板宽度取决于游戏 UI 缩放：把列表撑过门槛，表格那一侧才测得到结构与表头对齐
    await cdp.evaluate(`document.querySelector('[data-advbk-pane="other"] .advbk-spec-list').style.width = '1000px'; true`);
    await afterLayout(cdp);
    const forced = await specShape();
    await cdp.evaluate(`document.querySelector('[data-advbk-pane="other"] .advbk-spec-list').style.width = ''; true`);
    await afterLayout(cdp);
    const restoredShape = await specShape();
    check(
      '宽屏一张五列表、模式名居中、每行四项',
      forced.table
        && forced.heads.length === 5
        && forced.heads[0] === ''
        && forced.heads.slice(1).join(',') === '合并,覆盖,补缺,干净'
        && forced.aligns.slice(1).every(align => align === 'center')
        && forced.cells.length === 11
        && forced.cells.every(count => count === 4)
        && forced.names.length === 11
        && forced.names[0] === '自动存档、旧式存档'
        && forced.names.slice(-2).join(',') === '外部模组数据,其他',
      JSON.stringify(forced),
    );
    check('覆盖按组删除，干净默认保留其他数据', /本组有勾选/.test(forced.manualOverwrite) && /默认保留/.test(forced.otherClean), JSON.stringify(forced));
    check(
      '撤掉临时宽度后排布回到与宽度相符的一套',
      restoredShape.table === (restoredShape.width >= 700),
      JSON.stringify({ width: restoredShape.width, table: restoredShape.table, cards: restoredShape.cards }),
    );

    // 只显示一个模式：收成清单，每项只剩一行
    const single = await cdp.evaluate(`(() => {
    const pane = document.querySelector('[data-advbk-pane="other"]');
    pane.querySelector('[data-advbk-spec="overwrite"]').click();
    const cards = [...pane.querySelectorAll('[data-advbk-spec-row]')];
    return {
      single: pane.querySelector('.advbk-spec-list')?.classList.contains('is-single') ?? false,
      cards: cards.length,
      names: cards.map(card => card.querySelectorAll('.advbk-spec-name').length),
      first: cards[0]?.textContent ?? '',
    };
  })()`);
    check(
      '只显示一个模式时一项一行',
      single.single && single.cards === 11 && single.names.every(count => count === 1),
      JSON.stringify(single),
    );
    await cdp.evaluate(`document.querySelector('[data-advbk-pane="other"] [data-advbk-spec="all"]').click(); true`);

    // 先让会话里有一份扫完的缓存：重建时缓存非空，才测得到「停在读取中」那个 bug
    await cdp.evaluate(`document.querySelector('[data-advbk-subtab="export"]').click(); true`);
    await cdp.waitFor(`document.querySelector('[data-advbk-pane="export"] [data-advbk-scan="ready"]')`, 30000);
    await cdp.evaluate(`document.querySelector('[data-advbk-subtab="other"]').click(); true`);

    // 语言：整块重建面板，游戏不动。重建后要停在原来那一页
    await cdp.evaluate(`document.querySelector('[data-advbk-pane="other"] [data-advbk-lang="en"]').click(); true`);
    const switched = await cdp.waitFor(
      `document.querySelector('[data-advbk-subtab="export"]')?.textContent === 'Backup'`,
      8000,
    );
    check('切换语言就地重建面板', switched);
    const afterSwitch = await cdp.evaluate(`(() => ({
    active: document.querySelector('[data-advbk-subtab][aria-selected="true"]')?.dataset.advbkSubtab ?? '',
    lang: document.querySelector('[data-advbk-pane="other"] [data-advbk-lang="en"]')?.classList.contains('active') ?? null,
    pref: JSON.parse(localStorage.getItem('AdvancedBackup:settings') || '{}').lang ?? null,
    tabs: [...document.querySelectorAll('[data-advbk-subtab]')].map(node => node.textContent),
  }))()`);
    check(
      '重建后停在原来那一页、偏好已存',
      afterSwitch.active === 'other' && afterSwitch.lang === true && afterSwitch.pref === 'en',
      JSON.stringify(afterSwitch),
    );
    check('四个分页都换成英文', afterSwitch.tabs.join(',') === 'Backup,Restore,Snapshots,Other', afterSwitch.tabs.join(','));

    // 重建后备份页不该停在「读取中…」：会话里还有扫描结果，应当直接画出来
    await cdp.evaluate(`document.querySelector('[data-advbk-subtab="export"]').click(); true`);
    const hydrated = await cdp.evaluate(`(() => {
    const pane = document.querySelector('[data-advbk-pane="export"]');
    return {
      rows: pane.querySelectorAll('.advbk-row').length,
      // 新面板从没跑过 reload，就不该有这个标记；有它说明又重扫了一遍
      scanned: pane.querySelector('[data-advbk-scan]')?.dataset.advbkScan ?? null,
      note: pane.querySelector('.advbk-note-text')?.textContent ?? '',
    };
  })()`);
    check(
      '重建后备份页直接用缓存出树，不重扫',
      hydrated.rows > 0 && hydrated.scanned === null && !/(读取中|Loading)/i.test(hydrated.note),
      JSON.stringify(hydrated),
    );
    await cdp.evaluate(`document.querySelector('[data-advbk-subtab="other"]').click(); true`);

    await cdp.evaluate(`document.querySelector('[data-advbk-pane="other"] [data-advbk-lang="auto"]').click(); true`);
    // 自动判定看游戏正文：构建换成英文版时这里就是英文
    const autoTab = await cdp.evaluate(`(() => {
    const text = (document.querySelector('#passages')?.textContent ?? '') + (document.querySelector('#story-caption')?.textContent ?? '');
    return (text.match(/[\\u3400-\\u4dbf\\u4e00-\\u9fff]/g) ?? []).length >= 10 ? '备份' : 'Backup';
  })()`);
    const restored = await cdp.waitFor(
      `document.querySelector('[data-advbk-subtab="export"]')?.textContent === ${JSON.stringify(autoTab)}`,
      8000,
    );
    check('切回自动同样即时生效', restored, autoTab);
  }

  return { restoreChecks, cleanChecks, pendingDropChecks, scopeChecks, schemaChecks, missingChecks, otherChecks };
}
