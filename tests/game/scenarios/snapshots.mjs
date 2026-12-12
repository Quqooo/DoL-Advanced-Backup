import path from 'node:path';
import { readFile, writeFile } from 'node:fs/promises';
import { unzipSync } from 'fflate';
import { listEntries } from '../../support/zip-info.mjs';
import { rescan, afterLayout } from '../regression-helpers.mjs';

export function createSnapshotsScenarios({ check, UPLOAD_DIR, SHOT }) {
  /**
   * 快照：自动槽滚动、手动快照、从快照恢复、导出为 zip、面板四个入口。
   * 前面的导入已经攒够自动快照，这里从「滚动到 3 份」开始验。
   */
  async function snapshotChecks(cdp) {
    const listed = await cdp.evaluate('window.AdvancedBackup.snapshots.list()');
    const autos = listed.filter(row => row.kind === 'auto');
    check('自动快照滚动保留 3 份', autos.length === 3, autos.map(row => row.id).join(', '));
    check('自动快照按新到旧排列', autos[0].id > autos[autos.length - 1].id, autos.map(row => row.id).join(', '));

    const fallback = await cdp.evaluate(`(async () => {
    const api = window.AdvancedBackup.snapshots;
    const original = IDBObjectStore.prototype.put;
    let blobAttempts = 0, byteAttempts = 0;
    IDBObjectStore.prototype.put = function (record, ...args) {
      if (this.transaction.db.name === 'AdvancedBackup' && this.name === 'payload') {
        if (record.blob instanceof Blob) {
          blobAttempts++;
          throw new DOMException('Blob is not supported', 'DataCloneError');
        }
        if (record.blob instanceof Uint8Array) byteAttempts++;
      }
      return original.call(this, record, ...args);
    };
    try {
      const manual = await api.create('probe');
      const db = await new Promise((resolve, reject) => {
        const req = indexedDB.open('AdvancedBackup');
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      });
      try {
        const tx = db.transaction(['meta', 'payload']);
        const read = req => new Promise((resolve, reject) => {
          req.onsuccess = () => resolve(req.result);
          req.onerror = () => reject(req.error);
        });
        const [metaIds, payloadIds] = await Promise.all([
          read(tx.objectStore('meta').getAllKeys()), read(tx.objectStore('payload').getAllKeys()),
        ]);
        return { manual, metaIds, payloadIds, blobAttempts, byteAttempts };
      } finally {
        db.close();
      }
    } finally {
      IDBObjectStore.prototype.put = original;
    }
  })()`);
    const { manual, metaIds, payloadIds, blobAttempts, byteAttempts } = fallback;
    check('新建手动快照', manual.kind === 'manual' && manual.bytes > 500 && manual.entries >= 3, JSON.stringify({ id: manual.id, bytes: manual.bytes, entries: manual.entries }));
    check('Blob 写入同步异常：回滚后只提交一份二进制快照',
      blobAttempts === 1 && byteAttempts === 1 && metaIds.length === listed.length + 1
        && metaIds.includes(manual.id) && JSON.stringify(metaIds) === JSON.stringify(payloadIds),
      JSON.stringify({ blobAttempts, byteAttempts, metaIds, payloadIds }));

    // 快照 payload 也是几 MB，同样走 HTTP 中转
    await cdp.evaluate(`(async () => {
    const packed = await window.AdvancedBackup.debug.snapshotBase64(${manual.id});
    await window.__ab.upload('snapshot.b64', packed.base64);
    return packed.name;
  })()`);
    const bytes = Buffer.from(await readFile(path.join(UPLOAD_DIR, 'snapshot.b64'), 'utf8'), 'base64');
    const files = unzipSync(new Uint8Array(bytes));
    const text = name => new TextDecoder().decode(files[name]);
    const manifest = JSON.parse(text('manifest.json'));
    const entries = listEntries(bytes);
    check(
      '快照包与导出包同构',
      manifest.app === 'AdvancedBackup' && manifest.format === 3 && Boolean(files['README.txt']) && Boolean(files['saves.json']),
      Object.keys(files).join(', '),
    );
    check(
      '快照恒为 STORE',
      manifest.options.compression === 'none' && entries.every(entry => entry.method === 0),
      `${manifest.options.compression} / ${[...new Set(entries.map(entry => entry.method))].join(',')}`,
    );
    // 自己的键与快照库若进了包，恢复时会把刚删掉的快照写回来
    const snapshotKeys = files['keys.json'] ? JSON.parse(text('keys.json')) : { items: [] };
    const snapshotDbs = Object.keys(files)
      .filter(name => /^idb\/.+\.json$/.test(name))
      .map(name => JSON.parse(text(name)));
    const selfKeys = snapshotKeys.items.filter(entry => entry.a.startsWith('ls:AdvancedBackup'));
    const selfDbs = snapshotDbs.filter(db => db.name === 'AdvancedBackup');
    check(
      '快照不含本模组自身数据',
      selfKeys.length === 0 && selfDbs.length === 0,
      `键 ${selfKeys.map(entry => entry.a).join(',') || '无'} · 库 ${selfDbs.map(db => db.name).join(',') || '无'}`,
    );
    // 内置模组由构建注入，存储层里没有它们；进了快照就会被当成旁加载模组装进 IDB
    const injectedCount = await cdp.evaluate('window.AdvancedBackup.debug.probe().then(probe => probe.mods.injected)');
    const injectedMods = manifest.mods.items.filter(entry => entry.origin === 'local');
    check(
      '快照不含内置模组',
      injectedCount > 0 && injectedMods.length === 0,
      `机器上注入 ${injectedCount} 个，快照里 ${injectedMods.length} 个：${injectedMods.map(entry => entry.name).join(',') || '无'}`,
    );

    // 清空存档与模组后从快照恢复，应与从 zip 恢复等价
    const before = await cdp.evaluate('window.__ab.saves()');
    await cdp.evaluate('window.__ab.wipe([])');
    const cleared = await cdp.evaluate('window.__ab.saves()');
    check('恢复前先清空', cleared.saves.length === 0, JSON.stringify(cleared.saves.length));
    const quota = await cdp.evaluate(`(async () => {
    const api = window.AdvancedBackup.snapshots;
    const original = IDBObjectStore.prototype.put;
    const key = 'abProbeSnapshotQuota';
    localStorage.setItem(key, 'before');
    let attempts = 0;
    IDBObjectStore.prototype.put = function (...args) {
      if (this.transaction.db.name === 'AdvancedBackup' && this.name === 'payload') {
        attempts++;
        throw new DOMException('Quota exceeded', 'QuotaExceededError');
      }
      return original.apply(this, args);
    };
    try {
      await api.restore(${manual.id}, 'merge');
      return { unexpectedSuccess: true };
    } catch (error) {
      return {
        error: error.id, cause: error.params?.[0]?.name, attempts,
        slots: (await window.__ab.saves()).saves.length,
        snapshots: (await api.list()).length,
      };
    } finally {
      IDBObjectStore.prototype.put = original;
      localStorage.removeItem(key);
    }
  })()`);
    check('快照配额失败：不重试、不新增快照、不恢复存档',
      quota.error === 'importSnapshotFailed' && quota.cause === 'QuotaExceededError'
        && quota.attempts === 1 && quota.slots === 0 && quota.snapshots === metaIds.length,
      JSON.stringify(quota));
    const restored = await cdp.evaluate(`window.AdvancedBackup.snapshots.restore(${manual.id}, 'merge')`);
    const after = await cdp.evaluate('window.__ab.saves()');
    check('从快照恢复没有失败项', restored.failed === 0, (restored.failures ?? []).join(' | '));
    if (restored.snapshotEmpty) console.log('  自动快照：扫描为空，未创建');
    if (restored.snapshotTrimFailed) console.log('  自动快照已建，清理旧自动槽失败');
    check(
      '从快照恢复的存档与清空前一致',
      JSON.stringify(before.saves) === JSON.stringify(after.saves),
      JSON.stringify(after.saves.map(item => item.slot)),
    );

    const afterRestore = await cdp.evaluate('window.AdvancedBackup.snapshots.list()');
    check(
      '恢复也会留自动快照',
      afterRestore.filter(row => row.kind === 'auto').length === 3 && afterRestore.length > listed.length,
      `${afterRestore.length} 份：${afterRestore.map(row => `${row.id}:${row.kind}`).join(', ')}`,
    );
    if (cdp.warns.length > 0) console.log(`  模组告警：${cdp.warns.slice(0, 3).join(' | ')}`);

    // 面板：切到快照页 → 新建 → 改名 → 删除
    await cdp.evaluate(`document.querySelector('[data-advbk-subtab="snapshots"]').click(); true`);
    const paneReady = await cdp.waitFor(`document.querySelector('[data-advbk-pane="snapshots"] .advbk-row[data-kind="auto"]')`, 20000);
    const pane = await cdp.evaluate(`(() => {
    const root = document.querySelector('[data-advbk-pane="snapshots"]');
    const rows = [...root.querySelectorAll('.advbk-row')];
    return {
      auto: rows.filter(row => row.dataset.kind === 'auto').length,
      manual: rows.filter(row => row.dataset.kind === 'manual').length,
      empty: rows.filter(row => row.classList.contains('advbk-row-empty')).length,
      note: root.querySelector('.advbk-note')?.textContent ?? '',
    };
  })()`);
    check('快照页列出自动槽', paneReady && pane.auto === 3, JSON.stringify(pane));
    check('快照页有手动快照与体积合计', pane.manual >= 1 && /(份|snapshots)/.test(pane.note) && /(B|KB|MB|GB)/.test(pane.note), pane.note);
    if (SHOT) {
      const shot = await cdp.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true });
      await writeFile(SHOT.replace(/\.png$/i, '-snapshots.png'), Buffer.from(shot.data, 'base64'));
    }

    await cdp.evaluate(`document.querySelector('[data-advbk-snapshot-new]').click(); true`);
    const created = await cdp.waitFor(
      `/(快照已创建|Snapshot created) · /.test(document.querySelector('.advbk-toast')?.textContent ?? '')`,
      60000,
    );
    check('面板新建快照', created);


    // 提示早于收尾：新建完成后还要刷列表，按钮要等任务锁放开才可点
    await cdp.waitFor(
      `document.querySelector('[data-advbk-pane="snapshots"] [data-advbk-snapshot-action="rename"]:not([disabled])')`,
      20000,
    );
    const manualId = await cdp.evaluate(`(() => {
    const row = document.querySelector('[data-advbk-pane="snapshots"] .advbk-row[data-kind="manual"]');
    return row ? Number(row.dataset.snapshot) : 0;
  })()`);
    await cdp.evaluate(`document.querySelector('[data-advbk-pane="snapshots"] .advbk-row[data-snapshot="${manualId}"] [data-advbk-snapshot-action="rename"]').click(); true`);
    const prompted = await cdp.waitFor(`document.querySelector('[data-advbk-input]')`, 20000);
    await cdp.evaluate(`(() => {
    const input = document.querySelector('[data-advbk-input]');
    input.value = 'probe-renamed';
    document.querySelector('[data-advbk-answer="ok"]').click();
    return true;
  })()`);
    await cdp.waitFor(`document.querySelector('[data-advbk-pane="snapshots"] .advbk-row[data-snapshot="${manualId}"] .advbk-row-label')?.textContent === 'probe-renamed'`, 20000);
    const renamed = await cdp.evaluate(`(() => {
    const row = document.querySelector('[data-advbk-pane="snapshots"] .advbk-row[data-snapshot="${manualId}"]');
    return row?.querySelector('.advbk-row-label')?.textContent ?? '';
  })()`);
    check('面板改名快照', prompted && renamed === 'probe-renamed', renamed);

    await cdp.evaluate(`document.querySelector('[data-advbk-pane="snapshots"] .advbk-row[data-snapshot="${manualId}"] [data-advbk-snapshot-action="rename"]').click(); true`);
    await cdp.waitFor(`document.querySelector('[data-advbk-input]')?.value === 'probe-renamed'`, 20000);
    await cdp.evaluate(`document.querySelector('[data-advbk-input]').value = '  '; document.querySelector('[data-advbk-answer="ok"]').click(); true`);
    const labelCleared = await cdp.waitFor(`document.querySelector('[data-advbk-pane="snapshots"] .advbk-row[data-snapshot="${manualId}"] [data-advbk-snapshot-action="restore"]:not([disabled])') && document.querySelector('[data-advbk-pane="snapshots"] .advbk-row[data-snapshot="${manualId}"] .advbk-row-label')?.textContent !== 'probe-renamed'`, 20000);
    check('清空快照名称后恢复默认名称', Boolean(labelCleared), String(labelCleared));

    // 从快照页点「恢复」：切到恢复页时模式应预选干净（回到那一刻的意图），
    // 但这只是这一次的默认值，偏好不能被改写——否则下次导入普通 zip 也默认删数据
    const preset = await cdp.evaluate(`(() => {
    const before = JSON.parse(localStorage.getItem('AdvancedBackup:settings') ?? '{}').restoreMode ?? null;
    document.querySelector('[data-advbk-pane="snapshots"] .advbk-row[data-snapshot="${manualId}"] [data-advbk-snapshot-action="restore"]').click();
    const pane = document.querySelector('[data-advbk-pane="import"]');
    const active = [...(pane?.querySelectorAll('[data-advbk-mode]') ?? [])]
      .filter(node => node.getAttribute('aria-pressed') === 'true')
      .map(node => node.dataset.advbkMode);
    const after = JSON.parse(localStorage.getItem('AdvancedBackup:settings') ?? '{}').restoreMode ?? null;
    return { before, after, active, page: document.querySelector('[data-advbk-pane="snapshots"]')?.hidden ?? null };
  })()`);
    check(
      '快照「恢复」把模式预选为干净且不改偏好',
      preset.active.length === 1 && preset.active[0] === 'clean' && preset.before === preset.after,
      JSON.stringify(preset),
    );
    // 回到快照页继续后面的用例：读取快照会在下一次换来源时被代次守卫作废
    await cdp.evaluate(`document.querySelector('[data-advbk-subtab="snapshots"]').click(); true`);
    await cdp.waitFor(`document.querySelector('[data-advbk-pane="snapshots"] .advbk-row[data-snapshot="${manualId}"] [data-advbk-snapshot-action="delete"]:not([disabled])')`, 20000);

    await cdp.evaluate(`document.querySelector('[data-advbk-pane="snapshots"] .advbk-row[data-snapshot="${manualId}"] [data-advbk-snapshot-action="delete"]').click(); true`);
    const asked = await cdp.waitFor(`document.querySelector('[data-advbk-answer="ok"]')`, 20000);
    // 按钮写的是动作不是结果：「已取消」读起来像已经取消了
    const cancelText = await cdp.evaluate(`document.querySelector('[data-advbk-answer=""]')?.textContent ?? ''`);
    check('确认框的取消按钮写「取消」', /^(取消|Cancel)$/.test(cancelText), cancelText);
    // 对话框开着时行内按钮要锁住：不能一边确认删除、一边又对另一份点恢复
    const lockedRows = await cdp.evaluate(
      `[...document.querySelectorAll('[data-advbk-pane="snapshots"] [data-advbk-snapshot-action]')].every(node => node.disabled)`,
    );
    check('确认框开着时行内按钮全禁用', lockedRows === true, String(lockedRows));
    await cdp.evaluate(`document.querySelector('[data-advbk-answer="ok"]').click(); true`);
    await cdp.waitFor(`!document.querySelector('[data-advbk-pane="snapshots"] .advbk-row[data-snapshot="${manualId}"]')`, 20000);
    const left = await cdp.evaluate(`window.AdvancedBackup.snapshots.list()`);
    check('面板删除快照', asked && !left.some(row => row.id === manualId), `${left.length} 份`);

    // 取消保存对话框不是失败：走屏幕下方提示，不占错误条
    const noticeBefore = await cdp.evaluate(`document.querySelectorAll('[data-advbk-pane="snapshots"] .advbk-notice-error').length`);
    await cdp.evaluate(`(() => {
    window.__abPicker = window.showSaveFilePicker;
    window.showSaveFilePicker = () => Promise.reject(new DOMException('The user aborted a request.', 'AbortError'));
    return true;
  })()`);
    await cdp.evaluate(`document.querySelector('[data-advbk-pane="snapshots"] .advbk-row[data-kind="manual"] [data-advbk-snapshot-action="export"]').click(); true`);
    const pickedCancel = await cdp.waitFor(
      `/(已取消|Cancelled)/.test(document.querySelector('.advbk-toast')?.textContent ?? '')`,
      20000,
    );
    const cancelView = await cdp.evaluate(`(() => ({
    toast: document.querySelector('.advbk-toast')?.textContent ?? '',
    errors: document.querySelectorAll('[data-advbk-pane="snapshots"] .advbk-notice-error').length,
    enabled: !document.querySelector('[data-advbk-pane="snapshots"] [data-advbk-snapshot-action]')?.disabled,
  }))()`);
    await cdp.evaluate(`window.showSaveFilePicker = window.__abPicker; delete window.__abPicker; true`);
    check(
      '取消保存对话框走提示而不是错误条',
      pickedCancel && cancelView.errors === noticeBefore && cancelView.enabled,
      JSON.stringify(cancelView),
    );

    await cdp.evaluate(`document.querySelector('[data-advbk-subtab="export"]').click(); true`);

    // 快照库这时才存在：重扫一次，它那一行应带「快照库」角标（与设置键同一条映射条目）
    await rescan(cdp);
    const badges = await cdp.evaluate(`[...document.querySelectorAll('.advbk-badge')].map(node => node.textContent)`);
    check('快照库带用途角标', badges.includes('快照库'), JSON.stringify(badges));

    // ---- 快照库：能手动勾进包，但恢复时一律跳过，界面上也不许勾 ----
    const dbAddr = 'idb:AdvancedBackup';
    // 前面已验证多快照的滚动和恢复。此处保留最小的一份，避免外置宿主的缓存被重复归档。
    await cdp.evaluate(`(async () => {
    const api = window.AdvancedBackup.snapshots;
    const rows = (await api.list()).sort((a, b) => a.bytes - b.bytes);
    for (const row of rows.slice(1)) await api.remove(row.id);
    return true;
  })()`);
    const snapBefore = await cdp.evaluate('window.AdvancedBackup.snapshots.list()');
    await cdp.evaluate(`window.__ab.packTo('snapdb.b64', ['save:idb/0', '${dbAddr}'])`);
    const snapBytes = Buffer.from(await readFile(path.join(UPLOAD_DIR, 'snapdb.b64'), 'utf8'), 'base64');
    const snapEntries = unzipSync(new Uint8Array(snapBytes), { filter: entry => entry.name === 'manifest.json' });
    const snapDbs = JSON.parse(new TextDecoder().decode(snapEntries['manifest.json'])).index.dbs;
    check(
      '包内可以带上快照库',
      snapDbs.some(db => db.name === 'AdvancedBackup'),
      snapDbs.map(db => db.name).join(', '),
    );

    // 先删一份本机快照再恢复：没被带回来才说明这个库真被跳过了
    const victim = snapBefore.find(row => row.kind === 'manual') ?? snapBefore[0];
    await cdp.evaluate(`window.AdvancedBackup.snapshots.remove(${victim.id})`);
    const snapTrimmed = await cdp.evaluate('window.AdvancedBackup.snapshots.list()');
    check('删掉一份本机快照', !snapTrimmed.some(row => row.id === victim.id), `${snapBefore.length} → ${snapTrimmed.length}`);
    const snapImport = await cdp.evaluate(`window.__ab.importFrom('snapdb.b64', 'merge')`);
    const snapAfter = await cdp.evaluate('window.AdvancedBackup.snapshots.list()');
    check(
      '恢复不写快照库：删掉的快照没被包里那份带回来',
      !snapAfter.some(row => row.id === victim.id),
      `${snapTrimmed.length} → ${snapAfter.length}${snapImport.failed ? ` · 失败 ${snapImport.failures.join(' | ')}` : ''}`,
    );

    // 恢复页：快照库那一行禁用、未勾，悬停给出原因
    await cdp.evaluate(`document.querySelector('[data-advbk-subtab="import"]').click(); true`);
    await cdp.evaluate(`(async () => {
    const raw = await window.__ab.download('snapdb.b64');
    const bytes = Uint8Array.from(atob(raw), char => char.charCodeAt(0));
    const transfer = new DataTransfer();
    transfer.items.add(new File([bytes], 'snapdb.zip', { type: 'application/zip' }));
    const picker = document.querySelector('[data-advbk-pane="import"] input[data-advbk-file]');
    picker.files = transfer.files;
    picker.dispatchEvent(new Event('change'));
    return true;
  })()`);
    const snapTreeReady = await cdp.waitFor(
      `document.querySelector('[data-advbk-pane="import"] .advbk-row[data-addr="${dbAddr}"]')`,
      60000,
    );
    const lockedRow = await cdp.evaluate(`(() => {
    const row = document.querySelector('[data-advbk-pane="import"] .advbk-row[data-addr="${dbAddr}"]');
    const box = row?.querySelector('input[data-advbk-leaf]');
    return row ? {
      disabled: box.disabled,
      checked: box.checked,
      locked: row.classList.contains('advbk-row-locked'),
      title: row.title,
    } : null;
  })()`);
    check(
      '恢复页禁止勾选快照库',
      snapTreeReady && lockedRow?.disabled === true && lockedRow.checked === false
        && lockedRow.locked === true && /避免覆盖本机现有的快照|avoid overwriting existing snapshots/.test(lockedRow.title),
      JSON.stringify(lockedRow),
    );

    // 分组全选也不该把它勾上
    await cdp.evaluate(`(() => {
    const box = document.querySelector('[data-advbk-pane="import"] input[data-advbk-group="moddata/AdvancedBackup"]');
    if (box) box.click();
    return true;
  })()`);
    const groupPick = await cdp.evaluate(
      `document.querySelector('[data-advbk-pane="import"] .advbk-row[data-addr="${dbAddr}"] input[data-advbk-leaf]')?.checked ?? null`,
    );
    check('分组全选不会绕过锁定', groupPick === false, String(groupPick));

    // 关掉「保留本模组」后快照库进删除范围，那一行随之解锁；勾回去立刻重新上锁。
    // 只有干净恢复会删东西，合并模式下调这个开关不该解锁。
    const unlock = await cdp.evaluate(`(() => {
    const pane = document.querySelector('[data-advbk-pane="import"]');
    const prefsKey = 'AdvancedBackup:settings';
    const saved = localStorage.getItem(prefsKey);
    const row = () => pane.querySelector('.advbk-row[data-addr="${dbAddr}"]');
    const state = () => ({
      disabled: row()?.querySelector('input[data-advbk-leaf]')?.disabled ?? null,
      locked: row()?.classList.contains('advbk-row-locked') ?? null,
    });
    const merge = state();
    pane.querySelector('[data-advbk-mode="clean"]').click();
    const clean = state();
    pane.querySelector('[data-advbk-keep-self]').click();
    const dropped = state();
    pane.querySelector('[data-advbk-keep-self]').click();
    const kept = state();
    pane.querySelector('[data-advbk-mode="merge"]').click();
    // 两次切换都写了偏好：还原成进来时的样子，后面的用例按默认模式起跑
    if (saved === null) localStorage.removeItem(prefsKey);
    else localStorage.setItem(prefsKey, saved);
    return { merge, clean, dropped, kept };
  })()`);
    check(
      '关掉「保留本模组」后快照库可勾选',
      unlock.merge.locked === true && unlock.clean.locked === true
        && unlock.dropped.disabled === false && unlock.dropped.locked === false
        && unlock.kept.disabled === true && unlock.kept.locked === true,
      JSON.stringify(unlock),
    );

    await cdp.evaluate(`document.querySelector('[data-advbk-subtab="export"]').click(); true`);

    // 切回备份页可能已触发扫描；等它完成再种槽位，避免前后两轮拿到同一份数据。
    if (!await cdp.waitFor(`document.querySelector('[data-advbk-pane="export"] [data-advbk-refresh]:enabled')`, 30000)) {
      throw new Error('备份页未就绪');
    }
    // ---- 页码可点：点开变成输入框，回车跳页 ----
    // 手动存档分页要 11 条以上才出现，这里补一批空壳槽位（收尾会删掉）
    await cdp.evaluate(`(async () => {
    const db = await new Promise((res, rej) => { const r = indexedDB.open('degrees-of-lewdity', 1); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
    const put = (store, record) => new Promise((res, rej) => { const t = db.transaction(store, 'readwrite'); const r = t.objectStore(store).put(record); r.onsuccess = () => res(); r.onerror = () => rej(r.error); });
    for (let slot = 10; slot <= 22; slot++) {
      await put('saves', { slot, data: { __abProbe: slot } });
      await put('details', { slot, data: { date: Date.now(), title: 'probe ' + slot, metadata: {} } });
    }
    db.close();
    return true;
  })()`);
    // 观察种完槽位后的独立重扫。
    const grown = await cdp.evaluate(`(async () => {
    const pane = document.querySelector('[data-advbk-pane="export"]');
    const before = pane.querySelectorAll('.advbk-row').length;
    const scanCount = window.AdvancedBackup.debug.scanCount();
    pane.querySelector('[data-advbk-refresh]').click();
    const seen = [];
    for (let i = 0; i < 600; i++) {
      seen.push(pane.querySelectorAll('.advbk-row').length);
      if (window.AdvancedBackup.debug.scanCount() > scanCount && pane.querySelector('[data-advbk-scan="ready"]')) break;
      await new Promise(done => setTimeout(done, 8));
    }
    return { before, last: seen[seen.length - 1], min: Math.min(...seen), batches: [...new Set(seen)].length };
  })()`);
    check(
      '新条目在扫描中补进已有的树',
      grown.last > grown.before && grown.min >= grown.before,
      JSON.stringify(grown),
    );
    await afterLayout(cdp);
    await cdp.evaluate(`document.querySelector('[data-advbk-pane="export"] [data-advbk-view="expand"]').click(); true`);

    const pager = await cdp.evaluate(`(() => {
    const label = document.querySelector('[data-advbk-pane="export"] .advbk-page-jump');
    if (!label) return null;
    const text = label.textContent;
    label.click();
    const input = document.querySelector('[data-advbk-pane="export"] .advbk-page-input');
    return {
      text,
      value: input?.value ?? '',
      selected: Boolean(input) && input.selectionStart === 0 && input.selectionEnd === input.value.length,
      focused: document.activeElement === input,
    };
  })()`);
    if (SHOT) {
      const shot = await cdp.send('Page.captureScreenshot', { format: 'png' });
      await writeFile(path.join(UPLOAD_DIR, 'page-jump.png'), Buffer.from(shot.data, 'base64'));
    }
    const pageCount = Number((pager?.text ?? '').match(/\/\s*(\d+)/)?.[1] ?? 0);
    check(
      '点页码变成输入框并选中当前页数',
      pageCount >= 2 && pager.value === '1' && pager.selected,
      JSON.stringify(pager),
    );

    const jumped = await cdp.evaluate(`(() => {
    const input = document.querySelector('[data-advbk-pane="export"] .advbk-page-input');
    if (!input) return null;
    input.value = '2';
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    return {
      text: document.querySelector('[data-advbk-pane="export"] .advbk-page-jump')?.textContent ?? '',
      inputGone: !document.querySelector('[data-advbk-pane="export"] .advbk-page-input'),
    };
  })()`);
    check('回车跳到指定页', /^2\s*\//.test(jumped?.text ?? '') && jumped.inputGone, JSON.stringify(jumped));

    const clamped = await cdp.evaluate(`(() => {
    document.querySelector('[data-advbk-pane="export"] .advbk-page-jump')?.click();
    const input = document.querySelector('[data-advbk-pane="export"] .advbk-page-input');
    if (!input) return '';
    input.value = '${pageCount + 50}';
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    return document.querySelector('[data-advbk-pane="export"] .advbk-page-jump')?.textContent ?? '';
  })()`);
    check('越界页码夹到最后一页', Number(clamped.match(/^(\d+)/)?.[1] ?? 0) === pageCount, clamped);

    // 保持页码和槽数不变，先改标题，再在同一事务中换掉该槽。
    const changeLastSlot = swap => cdp.evaluate(`(async () => {
    const db = await new Promise((res, rej) => { const r = indexedDB.open('degrees-of-lewdity', 1); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
    try {
      await new Promise((res, rej) => {
        const tx = db.transaction(['saves', 'details'], 'readwrite');
        const saves = tx.objectStore('saves');
        const details = tx.objectStore('details');
        if (${swap}) {
          saves.delete(22);
          details.delete(22);
          saves.put({ slot: 23, data: { __abProbe: 23 } });
        }
        details.put({ slot: ${swap ? 23 : 22}, data: { date: Date.now(), title: 'page probe ${swap ? 23 : 22}', metadata: {} } });
        tx.oncomplete = res;
        tx.onabort = () => rej(tx.error);
      });
    } finally { db.close(); }
    return true;
  })()`);
    const pageState = () => cdp.evaluate(`(() => {
    const pane = document.querySelector('[data-advbk-pane="export"]');
    const row = slot => pane.querySelector('.advbk-row[data-addr="save:idb/' + slot + '"]');
    return {
      page: pane.querySelector('.advbk-page-jump')?.textContent,
      oldTitle: row(22)?.querySelector('.advbk-row-label')?.textContent,
      newTitle: row(23)?.querySelector('.advbk-row-label')?.textContent,
    };
  })()`);
    await changeLastSlot(false);
    await rescan(cdp);
    const renamedPage = await pageState();
    check('分页未换页时更新同槽标题', renamedPage.page === clamped && /page probe 22/.test(renamedPage.oldTitle ?? ''), JSON.stringify(renamedPage));
    await changeLastSlot(true);
    await rescan(cdp);
    const swappedPage = await pageState();
    check('分页未换页且总数不变时更新槽位', swappedPage.page === clamped && !swappedPage.oldTitle && /page probe 23/.test(swappedPage.newTitle ?? ''), JSON.stringify(swappedPage));

    // 收尾：删除补充的槽位、修改槽 0 的标题。重扫要同时移除已消失的、更新变化的
    const renamedFrom = await cdp.evaluate(`(async () => {
    const db = await new Promise((res, rej) => { const r = indexedDB.open('degrees-of-lewdity', 1); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
    const del = (store, key) => new Promise((res, rej) => { const t = db.transaction(store, 'readwrite'); const r = t.objectStore(store).delete(key); r.onsuccess = () => res(); r.onerror = () => rej(r.error); });
    const read = (store, key) => new Promise((res, rej) => { const t = db.transaction(store, 'readonly'); const r = t.objectStore(store).get(key); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
    const write = (store, record) => new Promise((res, rej) => { const t = db.transaction(store, 'readwrite'); const r = t.objectStore(store).put(record); r.onsuccess = () => res(); r.onerror = () => rej(r.error); });
    const before = document.querySelector('.advbk-row[data-addr="save:idb/0"] .advbk-row-label')?.textContent ?? '';
    for (let slot = 10; slot <= 23; slot++) { await del('saves', slot); await del('details', slot); }
    const detail = await read('details', 0);
    if (detail) {
      detail.data.title = 'probe auto（改名）';
      await write('details', detail);
    }
    db.close();
    return before;
  })()`);
    await rescan(cdp);
    const afterCleanup = await cdp.evaluate(`(() => {
    const pane = document.querySelector('[data-advbk-pane="export"]');
    return {
      rows: pane.querySelectorAll('.advbk-row').length,
      pager: Boolean(pane.querySelector('.advbk-page-jump')),
      slot22: Boolean(pane.querySelector('.advbk-row[data-addr="save:idb/22"]')),
      slot0: pane.querySelector('.advbk-row[data-addr="save:idb/0"] .advbk-row-label')?.textContent ?? '',
    };
  })()`);
    check(
      '删掉的槽位在重扫后从树里消失',
      afterCleanup.rows < grown.last && !afterCleanup.pager && !afterCleanup.slot22,
      JSON.stringify({ before: grown.last, ...afterCleanup }),
    );
    check(
      '条目内容变了重扫只换那一行',
      afterCleanup.slot0 !== renamedFrom && /改名/.test(afterCleanup.slot0),
      JSON.stringify({ before: renamedFrom, after: afterCleanup.slot0 }),
    );

    // 体积超出扫描预算的库：先显示 —，展开分组时才补量
    await cdp.evaluate(`(async () => {
    const db = await new Promise((res, rej) => {
      const r = indexedDB.open('abBigDb', 1);
      r.onupgradeneeded = () => r.result.createObjectStore('blobs', { keyPath: 'id' });
      r.onsuccess = () => res(r.result);
      r.onerror = () => rej(r.error);
    });
    await new Promise((res, rej) => {
      const tx = db.transaction('blobs', 'readwrite');
      tx.objectStore('blobs').put({ id: 1, text: 'x'.repeat(5 * 1024 * 1024) });
      tx.oncomplete = () => res();
      tx.onerror = () => rej(tx.error);
    });
    db.close();
    return true;
  })()`);
    await rescan(cdp);
    const pending = await cdp.evaluate(`(() => {
    const pane = document.querySelector('[data-advbk-pane="export"]');
    const row = pane.querySelector('.advbk-row[data-addr="idb:abBigDb"]');
    if (!row) return null;
    return {
      size: row.querySelector('.advbk-row-size')?.textContent ?? '',
      title: row.title,
      meta: row.closest('.advbk-group')?.querySelector('.advbk-group-meta')?.textContent ?? '',
      total: pane.querySelector('.advbk-note-text')?.textContent ?? '',
    };
  })()`);
    check('超出预算的库先显示 —', pending?.size === '—', JSON.stringify(pending));
    check('悬停说明什么时候补量', /展开分组或勾选/.test(pending?.title ?? ''), pending?.title ?? '');
    check('分组合计不把未知当 0', /≥|—/.test(pending?.meta ?? ''), pending?.meta ?? '');
    check('顶部合计在缺数时写成下界', /≥|—/.test(pending?.total ?? ''), pending?.total ?? '');

    await cdp.evaluate(`(() => {
    const row = document.querySelector('[data-advbk-pane="export"] .advbk-row[data-addr="idb:abBigDb"]');
    const disclosure = row.closest('.advbk-group').querySelector('button[data-advbk-disclosure]');
    // 这一组在前面「展开全部」时就已经打开：先合上，再打开，走的才是「展开补量」这条路
    if (disclosure.getAttribute('aria-expanded') === 'true') disclosure.click();
    disclosure.click();
    return disclosure.getAttribute('aria-expanded');
  })()`);
    const sizeShown = await cdp.waitFor(`(() => {
    const row = document.querySelector('[data-advbk-pane="export"] .advbk-row[data-addr="idb:abBigDb"]');
    return /MB/.test(row?.querySelector('.advbk-row-size')?.textContent ?? '');
  })()`, 20000);
    const sizeText = await cdp.evaluate(
      `document.querySelector('[data-advbk-pane="export"] .advbk-row[data-addr="idb:abBigDb"]')?.querySelector('.advbk-row-size')?.textContent ?? ''`,
    );
    check('展开分组后补量出体积', sizeShown && /MB/.test(sizeText), sizeText);

    // 收尾：删掉这个库，后面的断言按原来的条目数走
    await cdp.evaluate(`(async () => {
    await new Promise(res => { const r = indexedDB.deleteDatabase('abBigDb'); r.onsuccess = () => res(); r.onerror = () => res(); r.onblocked = () => res(); });
    return true;
  })()`);
    await rescan(cdp);

    // 勾选同样触发补量：不必展开分组，勾上就意味着要进合计
    await cdp.evaluate(`(async () => {
    const db = await new Promise((res, rej) => {
      const r = indexedDB.open('abBigDb2', 1);
      r.onupgradeneeded = () => r.result.createObjectStore('blobs', { keyPath: 'id' });
      r.onsuccess = () => res(r.result);
      r.onerror = () => rej(r.error);
    });
    await new Promise((res, rej) => {
      const tx = db.transaction('blobs', 'readwrite');
      tx.objectStore('blobs').put({ id: 1, text: 'y'.repeat(5 * 1024 * 1024) });
      tx.oncomplete = () => res();
      tx.onerror = () => rej(tx.error);
    });
    db.close();
    return true;
  })()`);
    await rescan(cdp);
    const checkPending = await cdp.evaluate(`(() => {
    const row = document.querySelector('[data-advbk-pane="export"] .advbk-row[data-addr="idb:abBigDb2"]');
    const box = document.querySelector('[data-advbk-pane="export"] input[data-advbk-leaf="idb:abBigDb2"]');
    return {
      size: row?.querySelector('.advbk-row-size')?.textContent ?? '',
      state: row?.dataset.sizeState ?? '',
      title: row?.title ?? '',
      box: Boolean(box),
      disabled: box?.disabled ?? null,
      checked: box?.checked ?? null,
    };
  })()`);
    check('第二个大库同样先显示 —', checkPending.size === '—', JSON.stringify(checkPending));
    const clickedState = await cdp.evaluate(`(() => {
    const box = document.querySelector('[data-advbk-pane="export"] input[data-advbk-leaf="idb:abBigDb2"]');
    // 当前档位可能就是「全量」，新条目已经勾着：先取消，再勾上，走的才是「勾选补量」
    if (box.checked) box.click();
    box.click();
    const row = document.querySelector('[data-advbk-pane="export"] .advbk-row[data-addr="idb:abBigDb2"]');
    return { checked: box.checked, state: row?.dataset.sizeState ?? '', size: row?.querySelector('.advbk-row-size')?.textContent ?? '' };
  })()`);
    check('勾选被接受', clickedState.checked === true, JSON.stringify(clickedState));
    const checkedSize = await cdp.waitFor(`(() => {
    const row = document.querySelector('[data-advbk-pane="export"] .advbk-row[data-addr="idb:abBigDb2"]');
    return /MB/.test(row?.querySelector('.advbk-row-size')?.textContent ?? '');
  })()`, 20000);
    const checkedText = await cdp.evaluate(
      `document.querySelector('[data-advbk-pane="export"] .advbk-row[data-addr="idb:abBigDb2"]')?.querySelector('.advbk-row-size')?.textContent ?? ''`,
    );
    check('勾选后补量出体积', checkedSize && /MB/.test(checkedText), `${checkedText} / ${JSON.stringify(clickedState)}`);

    await cdp.evaluate(`(async () => {
    await new Promise(res => { const r = indexedDB.deleteDatabase('abBigDb2'); r.onsuccess = () => res(); r.onerror = () => res(); r.onblocked = () => res(); });
    return true;
  })()`);
    await rescan(cdp);

    // 两段式补量：先给抽样估算（≈），再换精确值。库要够大，两段之间的窗口才抓得到
    await cdp.evaluate(`(async () => {
    const db = await new Promise((res, rej) => {
      const r = indexedDB.open('abBigDb3', 1);
      r.onupgradeneeded = () => r.result.createObjectStore('blobs', { keyPath: 'id' });
      r.onsuccess = () => res(r.result);
      r.onerror = () => rej(r.error);
    });
    for (let start = 0; start < 2000; start += 500) {
      await new Promise((res, rej) => {
        const tx = db.transaction('blobs', 'readwrite');
        const store = tx.objectStore('blobs');
        for (let i = start; i < start + 500; i++) store.put({ id: i, text: 'z'.repeat(8192) });
        tx.oncomplete = () => res();
        tx.onerror = () => rej(tx.error);
      });
    }
    db.close();
    return true;
  })()`);
    await rescan(cdp);

    const beforeExpand = await cdp.evaluate(`(() => {
    const row = document.querySelector('[data-advbk-pane="export"] .advbk-row[data-addr="idb:abBigDb3"]');
    return { size: row?.querySelector('.advbk-row-size')?.textContent ?? '', state: row?.dataset.sizeState ?? '' };
  })()`);
    check('两千条的大库同样超预算', beforeExpand.state === 'pending' && beforeExpand.size === '—', JSON.stringify(beforeExpand));

    // 行 DOM 会被就地换掉，所以每次都重新查；只记录状态或文本变化的那几步
    await cdp.evaluate(`(() => {
    window.__advbkSizes = [];
    window.__advbkSizeTimer = setInterval(() => {
      const row = document.querySelector('[data-advbk-pane="export"] .advbk-row[data-addr="idb:abBigDb3"]');
      const entry = {
        state: row?.dataset.sizeState ?? 'none',
        text: row?.querySelector('.advbk-row-size')?.textContent ?? '',
        title: row?.title ?? '',
      };
      const last = window.__advbkSizes[window.__advbkSizes.length - 1];
      if (!last || last.state !== entry.state || last.text !== entry.text) window.__advbkSizes.push(entry);
    }, 10);
    const row = document.querySelector('[data-advbk-pane="export"] .advbk-row[data-addr="idb:abBigDb3"]');
    const disclosure = row.closest('.advbk-group').querySelector('button[data-advbk-disclosure]');
    if (disclosure.getAttribute('aria-expanded') === 'true') disclosure.click();
    disclosure.click();
    return true;
  })()`);
    const sizeSettled = await cdp.waitFor(`(() => {
    const row = document.querySelector('[data-advbk-pane="export"] .advbk-row[data-addr="idb:abBigDb3"]');
    return !row?.dataset.sizeState && /MB/.test(row?.querySelector('.advbk-row-size')?.textContent ?? '');
  })()`, 30000);
    const sizeSteps = await cdp.evaluate(`(() => { clearInterval(window.__advbkSizeTimer); return window.__advbkSizes; })()`);
    // 采样间隔 10 ms：最后一格可能还没轮到精确值，直接读当前行
    const settledText = await cdp.evaluate(`(() => {
    const row = document.querySelector('[data-advbk-pane="export"] .advbk-row[data-addr="idb:abBigDb3"]');
    return { text: row?.querySelector('.advbk-row-size')?.textContent ?? '', state: row?.dataset.sizeState ?? null };
  })()`);
    const estimateStep = sizeSteps.find(step => step.state === 'estimate');
    check('补量先给抽样估算', Boolean(estimateStep) && estimateStep.text.startsWith('≈ '), JSON.stringify(sizeSteps));
    check('估算态说明会换精确值', /计算完成后会更新为准确值|updates to the exact size once calculation finishes/.test(estimateStep?.title ?? ''), estimateStep?.title ?? '');
    check(
      '补量最终换成精确值',
      sizeSettled && settledText.state === null && !settledText.text.includes('≈') && /^\d/.test(settledText.text),
      `${JSON.stringify(settledText)} / ${JSON.stringify(sizeSteps)}`,
    );
    // 估算要是漏乘条数（只报样本体积），这里会差出四倍
    const sizeOf = text => {
      const found = /([\d.]+)\s*(B|KB|MB|GB)/.exec(text);
      if (!found) return NaN;
      return Number(found[1]) * { B: 1, KB: 1024, MB: 1024 ** 2, GB: 1024 ** 3 }[found[2]];
    };
    const estimateBytes = sizeOf(estimateStep?.text ?? '');
    const exactBytes = sizeOf(settledText.text);
    const drift = Number.isFinite(estimateBytes) ? Math.abs(estimateBytes - exactBytes) / exactBytes : 1;
    check('抽样估算与精确值相差不到一成', drift < 0.1, `${estimateStep?.text} vs ${settledText.text}（${(drift * 100).toFixed(1)}%）`);

    await cdp.evaluate(`(async () => {
    await new Promise(res => { const r = indexedDB.deleteDatabase('abBigDb3'); r.onsuccess = () => res(); r.onerror = () => res(); r.onblocked = () => res(); });
    return true;
  })()`);
    await rescan(cdp);

    // 窄屏（手机）来源区两个入口各占一行，都得写满整行：原版按钮带 max-width，光靠 align-items 撑不开
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 400, height: 800, deviceScaleFactor: 1, mobile: true });
    await cdp.evaluate(`document.querySelector('[data-advbk-subtab="import"]').click(); true`);
    await afterLayout(cdp);
    const narrow = await cdp.evaluate(`(() => {
    const row = document.querySelector('[data-advbk-pane="import"] .advbk-source-controls');
    const button = row.querySelector('button');
    const select = row.querySelector('select');
    const box = el => el.getBoundingClientRect();
    return {
      direction: getComputedStyle(row).flexDirection,
      button: Math.round(box(button).width),
      select: Math.round(box(select).width),
      row: Math.round(box(row).width),
      stacked: box(select).top >= box(button).bottom,
    };
  })()`);
    check(
      '窄屏下来源两个入口都占整行',
      narrow.direction === 'column' && narrow.stacked && narrow.button === narrow.select && narrow.button === narrow.row,
      JSON.stringify(narrow),
    );
    // 模式行是 inline-flex + overflow: hidden：窄了会裁切而不是折行，得单独量
    const narrowModes = await cdp.evaluate(`(() => {
    const segs = document.querySelector('[data-advbk-pane="import"] .advbk-mode-row .advbk-segments');
    const buttons = [...segs.querySelectorAll('button')];
    return {
      clipped: segs.scrollWidth > Math.ceil(segs.getBoundingClientRect().width) + 1,
      heights: buttons.map(node => Math.round(node.getBoundingClientRect().height)),
      labels: buttons.map(node => node.textContent),
    };
  })()`);
    check(
      '窄屏下四个模式按钮不换行也不裁切',
      !narrowModes.clipped && new Set(narrowModes.heights).size === 1,
      JSON.stringify(narrowModes),
    );
    await cdp.send('Emulation.clearDeviceMetricsOverride', {});
    await cdp.evaluate(`document.querySelector('[data-advbk-subtab="export"]').click(); true`);
  }

  /**
   * 范围预设与取消：勾选树是纯界面状态，读一次快照即可断言。
   * 取消用「同一个 evaluate 里点导出再点取消」，abort 必然早于第一次 await 回来。
   */

  return { snapshotChecks };
}
