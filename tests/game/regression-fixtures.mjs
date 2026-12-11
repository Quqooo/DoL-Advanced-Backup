import { zipSync } from 'fflate';

function fixtureMod(name) {
  const boot = { name, version: '1.0.0', styleFileList: [], scriptFileList: [], tweeFileList: [], imgFileList: [], additionFile: [] };
  return Buffer.from(zipSync({ 'boot.json': new TextEncoder().encode(JSON.stringify(boot)) }, { level: 0 })).toString('base64');
}

/** 探针用的最小样本：写两条同内容模组（IDB 与 LS 各一层）、一份自动存档，验证读路径而不是空库 */
const FIXTURE = `(async () => {
  const base64 = ${JSON.stringify(fixtureMod('AB Synthetic Probe'))};
  const out = { mod: null, copy: null, local: null, save: null };
  try {
    out.mod = await window.modModLoadController.addModIndexDB('probe.mod.zip', base64);
  } catch (error) {
    out.mod = String(error);
  }
  // 同名不同文件名、字节相同：导出时应合并成一个文件
  try {
    out.copy = await window.modModLoadController.addModIndexDB('probe-copy.mod.zip', base64);
  } catch (error) {
    out.copy = String(error);
  }
  // 同一份内容再写一层 localStorage：导出时应记为 shadow
  try {
    out.local = await window.modModLoadController.addModLocalStorage('probe.mod.zip', base64);
  } catch (error) {
    out.local = String(error);
  }
  try {
    out.save = await window.idb.saveState(0, 'probe auto');
  } catch (error) {
    out.save = String(error);
  }
  // 一条未分类的键，供测试干净恢复的删除选项
  localStorage.setItem('advbkFixtureKey', 'fixture');
  return out;
})()`;

/**
 * `AB_RENAME_KEYS=1` 时插进 `<head>`：按 ModLoader 的约定把库名与键名全改掉。
 * 用于验证读侧确实按 `loaderKeyConfig` 解析，而不是写死默认名。
 */
const RENAME_HOOK = `<script>
window.modLoaderKeyConfigWinHookFunction = function (config) {
  var pairs = {
    ModLoader_IndexDBLoader: 'AB_RenamedDB',
    modDataIndexDBZipList: 'abZipList',
    modDataIndexDBZipListHidden: 'abZipListHidden',
    modDataIndexDBZip: 'abZip',
    modDataLocalStorageZipList: 'abLocalList',
    modDataLocalStorageZip: 'abLocalZip'
  };
  Object.keys(pairs).forEach(function (key) { config.config.set(key, pairs[key]); });
};
</script>`;

/**
 * 待删空库的探针映射。清理发生在重载之后，运行期注册的条目那时已经没了，所以写进页面本身。
 *
 * `ModLoaderGui` 是模改构建自带的模组管理器，三个测试版本都在加载列表里；内置表里没有它，
 * 不会盖掉任何既有条目。`AbDropProbe` 不存在，用来造「有归属但没人加载」的库。
 */
const DROP_PROBE_HOOK = `<script>window.AdvancedBackupMapping = [
  { mod: 'ModLoaderGui', label: 'ModLoaderGui', dbs: ['abKeepDb'] },
  { mod: 'AbDropProbe', label: 'AbDropProbe', dbs: ['abDropDb'] }
];</script>`;

/** 夹具直写模组库时用：问加载器要当前的库名、仓库名与两个列表键（改名模式下也不写死） */
const MOD_LAYOUT = `const loaderCtor = getter => {
  const sources = [];
  try { sources.push(window.modUtils?.getModLoader?.()); } catch (e) {}
  try { sources.push(window.modUtils?.pSC2DataManager?.getModLoader?.()); } catch (e) {}
  try { sources.push(window.modSC2DataManager?.getModLoader?.()); } catch (e) {}
  for (const loader of sources) {
    try {
      const fn = loader?.[getter];
      if (typeof fn === 'function') { const ctor = fn.call(loader)?.constructor; if (ctor) return ctor; }
    } catch (e) {}
  }
  return null;
};
const layout = (() => {
  const ctor = loaderCtor('getIndexDBLoader') ?? {};
  const thalia = typeof ctor.getModData === 'function' ? ctor.K : undefined;
  return {
    db: thalia?.dbName || ctor.dbName || 'ModLoader_IndexDBLoader',
    store: thalia?.storeName || ctor.storeName || 'ModLoader_IndexDBLoader',
    list: thalia?.list || ctor.modDataIndexDBZipList || 'modDataIndexDBZipList',
    hidden: thalia?.hidden || ctor.modDataIndexDBZipListHidden || 'modDataIndexDBZipListHidden',
    prefix: (thalia?.prefix || ctor.modDataIndexDBZipPrefix || 'modDataIndexDBZip') + ':',
  };
})();
const idbLoader = loaderCtor('getIndexDBLoader');`;

/**
 * 页面侧的读 / 清 / 写工具：恢复要看的是存储里的真实结果，
 * 不能拿模组自己的读路径自证，所以这里直接开库。
 */
const RESTORE_HELPERS = `(() => {
  const GAME_DB = 'degrees-of-lewdity';
  // 加载器的库名与键前缀可能被改名（AB_RENAME_KEYS），问它自己，别写死
  const modLayout = () => {
    ${MOD_LAYOUT.replace(/`/g, '\\`')}
    return { ...layout, idbLoader };
  };
  const open = (name, version) => new Promise((resolve, reject) => {
    const request = indexedDB.open(name, version);
    request.onerror = () => reject(request.error);
    request.onsuccess = () => resolve(request.result);
  });
  const tx = (db, store, mode, act) => new Promise((resolve, reject) => {
    const transaction = db.transaction(store, mode);
    const request = act(transaction.objectStore(store));
    transaction.oncomplete = () => resolve(request ? request.result : undefined);
    transaction.onerror = () => reject(transaction.error);
    transaction.onabort = () => reject(transaction.error);
  });
  const strip = value => {
    if (value instanceof Date) return value.toISOString();
    if (Array.isArray(value)) return value.map(strip);
    if (ArrayBuffer.isView(value)) return Array.from(new Uint8Array(value.buffer, value.byteOffset, value.byteLength));
    if (value && typeof value === 'object') {
      const out = {};
      for (const [key, item] of Object.entries(value)) {
        if (item === undefined) continue;
        out[key] = strip(item);
      }
      return out;
    }
    return value;
  };
  const digest = value => {
    // 包是原生 JSON，undefined 键不落盘，对照前先抹平
    const text = JSON.stringify(strip(value)) ?? 'null';
    let hash = 2166136261;
    for (let index = 0; index < text.length; index++) {
      hash ^= text.charCodeAt(index);
      hash = Math.imul(hash, 16777619);
    }
    return { size: text.length, hash: (hash >>> 0).toString(16), text: text.length <= 500 ? text : text.slice(0, 500) + '…' };
  };
  const sha256 = async value => {
    const bytes = typeof value === 'string' ? Uint8Array.from(atob(value), char => char.charCodeAt(0)) : value;
    const buffer = await crypto.subtle.digest('SHA-256', bytes);
    return [...new Uint8Array(buffer)].map(byte => byte.toString(16).padStart(2, '0')).join('');
  };
  window.__ab = {
    async saves() {
      const db = await open(GAME_DB, 1);
      const saves = await tx(db, 'saves', 'readonly', store => store.getAll());
      const details = await tx(db, 'details', 'readonly', store => store.getAll());
      db.close();
      const bySlot = list => [...list].sort((left, right) => left.slot - right.slot);
      return {
        saves: bySlot(saves).map(item => ({ slot: item.slot, ...digest(item.data) })),
        details: bySlot(details).map(item => ({
          slot: item.slot,
          date: item.data?.date ?? 0,
          idx: item.data?.idx ?? null,
          ...digest(item.data),
        })),
      };
    },
    async mods() {
      const layout = modLayout();
      const controller = window.modModLoadController;
      // 常规恢复断言对照用户安装层，内置模组的保留与分块另有 Thalia 专项验证。
      const builtin = new Set(await controller.loadReadonlyModList?.());
      const idb = (await controller.listModIndexDB()).filter(name => !builtin.has(name));
      const local = await controller.listModLocalStorage();
      const hashes = {};
      const db = await open(layout.db, 1);
      for (const name of idb) {
        const value = typeof layout.idbLoader?.getModData === 'function'
          ? await layout.idbLoader.getModData(name)
          : await tx(db, layout.store, 'readonly', store => store.get(layout.prefix + name));
        const kind = value instanceof Uint8Array ? 'bytes' : typeof value;
        hashes[name] = { type: kind, sha: kind === 'bytes' || kind === 'string' ? await sha256(value) : '' };
      }
      db.close();
      return { idb, local, hashes };
    },
    keys(names) {
      return names.map(name => [name, localStorage.getItem(name)]);
    },
    async marker(slot) {
      const db = await open(GAME_DB, 1);
      const record = await tx(db, 'saves', 'readonly', store => store.get(slot));
      db.close();
      return record?.data?.__abProbe ?? null;
    },
    /** 把某一槽改成本机更"新/旧"的样子，用来验只补缺失的比较方向 */
    async touch(slot, patch) {
      const db = await open(GAME_DB, 1);
      const detail = await tx(db, 'details', 'readonly', store => store.get(slot));
      const save = await tx(db, 'saves', 'readonly', store => store.get(slot));
      if (detail) {
        detail.data.date = patch.date;
        await tx(db, 'details', 'readwrite', store => store.put(detail));
      }
      if (save) {
        Object.assign(save.data, patch.data ?? {});
        await tx(db, 'saves', 'readwrite', store => store.put(save));
      }
      db.close();
      return detail?.data?.date ?? 0;
    },
    async wipe(keys) {
      const db = await open(GAME_DB, 1);
      await tx(db, 'saves', 'readwrite', store => store.clear());
      await tx(db, 'details', 'readwrite', store => store.clear());
      db.close();
      const controller = window.modModLoadController;
      for (const name of await controller.listModIndexDB()) await controller.removeModIndexDB(name);
      for (const name of await controller.listModLocalStorage()) await controller.removeModLocalStorage(name);
      for (const key of keys) localStorage.removeItem(key);
      return { keys: keys.length };
    },
    /** 直接改顺序列表：老加载器（<2.21）没有控制器接口，落到 IDB 的键上 */
    async setOrder(list) {
      const controller = window.modModLoadController;
      if (typeof controller?.overwriteModIndexDBModList === 'function') {
        return controller.overwriteModIndexDBModList(list);
      }
      const layout = modLayout();
      const db = await open(layout.db, 1);
      await tx(db, layout.store, 'readwrite', store => (
        store.keyPath !== null ? store.put(JSON.stringify(list)) : store.put(JSON.stringify(list), layout.list)
      ));
      db.close();
      return true;
    },
    /** 两份模组列表：直接读 IDB 的键（顺序那份是加载器的「已安装」清单） */
    async modLists() {
      const layout = modLayout();
      const db = await open(layout.db, 1);
      const read = key => tx(db, layout.store, 'readonly', store => store.get(key));
      const [order, hidden] = await Promise.all([read(layout.list), read(layout.hidden)]);
      db.close();
      const parse = raw => {
        if (typeof raw !== 'string') return [];
        try {
          const value = JSON.parse(raw);
          return Array.isArray(value) ? value : [];
        } catch {
          return [];
        }
      };
      const builtin = new Set(await window.modModLoadController.loadReadonlyModList?.());
      return { order: parse(order).filter(name => !builtin.has(name)), hidden: parse(hidden).filter(name => !builtin.has(name)) };
    },
    /** 构造一个无效禁用项：名字在列表中，库中没有对应包 */
    async setHidden(list) {
      const layout = modLayout();
      const db = await open(layout.db, 1);
      await tx(db, layout.store, 'readwrite', store => store.put(JSON.stringify(list), layout.hidden));
      db.close();
      return true;
    },
    /** 干净恢复要删的就是这些：本机独有的槽、模组、未识别键。槽号可换，用来造「包外的手动槽」 */
    async seed(slot = 3) {
      const db = await open(GAME_DB, 1);
      const record = await tx(db, 'saves', 'readonly', store => store.get(0));
      const detail = await tx(db, 'details', 'readonly', store => store.get(0));
      if (record) await tx(db, 'saves', 'readwrite', store => store.put({ ...record, slot }));
      if (detail) await tx(db, 'details', 'readwrite', store => store.put({ ...detail, slot }));
      db.close();
      await window.modModLoadController.addModIndexDB('local-only.mod.zip', ${JSON.stringify(fixtureMod('AB Local Only Probe'))});
      localStorage.setItem('advbkProbeKey', 'local only');
      // 本模组自身的键：镜像必须放过它
      localStorage.setItem('AdvancedBackup:settings', JSON.stringify({ restoreMode: 'merge', autoSnapshot: true }));
      const saves = await window.__ab.saves();
      const mods = await window.__ab.mods();
      return { slots: saves.saves.map(item => item.slot), mods: mods.idb };
    },
    async snapshots() {
      const names = (await indexedDB.databases()).map(item => item.name);
      if (!names.includes('AdvancedBackup')) return { exists: false, count: 0 };
      const db = await open('AdvancedBackup', 1);
      const rows = await tx(db, 'meta', 'readonly', store => store.getAll());
      db.close();
      return { exists: true, count: rows.length, kinds: rows.map(row => row.kind) };
    },
    /** 包与快照都可能有几 MB：走 HTTP 中转，别用 CDP 搬大字符串 */
    async upload(name, base64) {
      const response = await fetch('/upload/' + encodeURIComponent(name), { method: 'POST', body: base64 });
      if (!response.ok) throw new Error('上传失败：' + name);
      return Number(await response.text());
    },
    async download(name) {
      const response = await fetch('/download/' + encodeURIComponent(name));
      if (!response.ok) throw new Error('下载失败：' + name);
      return response.text();
    },
    /** 打包并上传，返回包名；selected 为地址数组，缺省表示全部条目 */
    async packTo(name, selected, options) {
      const packed = await window.AdvancedBackup.debug.packBase64(
        selected || options ? { ...(selected ? { selected } : {}), ...(options ? { options } : {}) } : {},
      );
      await window.__ab.upload(name, packed.base64);
      return packed.name;
    },
    /** 从已上传的包恢复；进度回调用于长任务排障 */
    async importFrom(name, mode, onProgress, extra) {
      const text = await window.__ab.download(name);
      const bytes = Uint8Array.from(atob(text), char => char.charCodeAt(0));
      return window.AdvancedBackup.import({ bytes, mode, ...(onProgress ? { onProgress } : {}), ...(extra || {}) });
    },
    /** 长任务在后台跑，进度写进 __abJob；测试侧轮询，卡住时还能读出走到哪一步 */
    startImport(name, mode, extra) {
      const job = { done: false, error: '', steps: [], result: null };
      window.__abJob = job;
      window.__ab
        .importFrom(name, mode, info => job.steps.push(info.phase + ':' + Math.round(info.ratio * 100) + '%' + (info.label ? ' ' + info.label : '')), extra)
        .then(result => { job.result = result; job.done = true; }, error => { job.error = String(error); job.done = true; });
      return true;
    },
  };
  return true;
})()`;

export { FIXTURE, MOD_LAYOUT, RESTORE_HELPERS, RENAME_HOOK, DROP_PROBE_HOOK };
