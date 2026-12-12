// 重载后的空库清理：先判归属，再看记录数，最后才删
import { load, check, eq } from '../support/unit.mjs';

/**
 * 入口要同时导出清理与映射注册：`load()` 每次打包一个新的模块图，
 * 分开载入会得到两份 `core/mapping`，注册的条目传不进清理逻辑。
 */
const { dropPendingEmptyDbs, register, resetExternal } = await load({
  contents: `
    export { dropPendingEmptyDbs } from './src/app/cleanup';
    export { register, resetExternal } from './src/core/mapping';
  `,
}, 'cleanup');
const { addPendingDrop, readPendingDrop } = await load('store/pending-drop.ts', 'cleanup-pending');


/* ---------- 假存储 ---------- */

const memory = new Map();
const area = {
  get length() {
    return memory.size;
  },
  key: index => [...memory.keys()][index] ?? null,
  getItem: key => (memory.has(key) ? memory.get(key) : null),
  setItem: (key, value) => {
    memory.set(key, String(value));
  },
  removeItem: key => {
    memory.delete(key);
  },
};

/** `loaded` 为 `null` 时模拟「拿不到已加载模组名」 */
function fakeHost(loaded) {
  globalThis.window = {
    localStorage: area,
    idb: { dbName: 'degrees-of-lewdity' },
    modUtils: { getModListName: () => (loaded === null ? undefined : [...loaded]) },
  };
}

/**
 * 够用的假 IndexedDB：库名 → 仓库 → 记录数。
 *
 * `open` 只对已存在的库成功——`openDb` 靠 `databases()` 判断存在，
 * 这里同步保持同一条判据，别让探测路径悄悄建出库来。
 */
function fakeIdb(seed) {
  const dbs = new Map(Object.entries(seed).map(([name, stores]) => [name, new Map(Object.entries(stores))]));
  const log = { deleted: [] };
  const handle = name => {
    const stores = dbs.get(name);
    const names = [...stores.keys()];
    names.contains = value => names.includes(value);
    return {
      objectStoreNames: names,
      transaction: () => ({
        error: null,
        objectStore: storeName => ({
          count() {
            const request = {};
            queueMicrotask(() => {
              request.result = stores.get(storeName) ?? 0;
              request.onsuccess?.();
            });
            return request;
          },
        }),
      }),
      close() {},
    };
  };
  globalThis.indexedDB = {
    databases: async () => [...dbs.keys()].map(name => ({ name, version: 1 })),
    open(name) {
      const request = {};
      queueMicrotask(() => {
        if (!dbs.has(name)) {
          request.onerror?.();
          return;
        }
        request.result = handle(name);
        request.onsuccess?.();
      });
      return request;
    },
    deleteDatabase(name) {
      const request = {};
      queueMicrotask(() => {
        dbs.delete(name);
        log.deleted.push(name);
        request.onsuccess?.();
      });
      return request;
    },
  };
  return { dbs, log };
}

const names = async () => (await globalThis.indexedDB.databases()).map(item => item.name).sort();

/* ---------- 判据 ---------- */

resetExternal();
register([
  { mod: 'Gone', label: 'Gone', dbs: ['abDropDb'] },
  { mod: 'GoneFull', label: 'GoneFull', dbs: [/^abFull/] },
  { mod: 'Loaded', label: 'Loaded', dbs: ['abKeepDb', 'abBothDb'] },
  { mod: 'GoneBoth', label: 'GoneBoth', dbs: [/^abBoth/] },
]);

const SEED = {
  abDropDb: { s: 0 },
  abFullDb: { s: 2 },
  abKeepDb: { s: 0 },
  abBothDb: { s: 0 },
  abLooseDb: { s: 0 },
  'degrees-of-lewdity': { saves: 0 },
};

fakeHost(['Loaded', 'SomethingElse']);
const first = fakeIdb(SEED);
addPendingDrop(Object.keys(SEED));
await dropPendingEmptyDbs();

eq('无主且为空的库重载后删除', first.log.deleted.slice().sort(), ['abDropDb']);
eq(
  '其余库原样保留',
  (await names()).filter(name => name in SEED).sort(),
  ['abBothDb', 'abFullDb', 'abKeepDb', 'abLooseDb', 'degrees-of-lewdity'],
);
eq('标记被清空', readPendingDrop(), []);

// 一库两模组：一条前缀规则、一条全等规则命中同一个库名，只要有一个模组在用它就留着
fakeHost(['Loaded']);
const shared = fakeIdb(SEED);
addPendingDrop(['abBothDb', 'abDropDb']);
await dropPendingEmptyDbs();
eq('共享库按归属保留，只删无主空库', shared.log.deleted, ['abDropDb']);

for (const mod of ['customNpcModel', 'npcm', 'V2.1-自定义npc模型']) {
  fakeHost([mod]);
  const npc = fakeIdb({ NPCModelDB: { imgs: 0, sfx: 0 } });
  addPendingDrop(['NPCModelDB']);
  await dropPendingEmptyDbs();
  eq(`已加载 ${mod} 时保留 NPC 模型空库`, npc.log.deleted, []);
}

// 拿不到已加载列表：那时「没有模组在用它」是假象，一个都不能删
fakeHost(null);
const blind = fakeIdb(SEED);
addPendingDrop(['abDropDb']);
await dropPendingEmptyDbs();
eq('拿不到已加载列表时全部跳过', blind.log.deleted, []);
eq('跳过时标记仍然被清', readPendingDrop(), []);

// 库列表不可判定（`databases()` 不可用）：同样跳过，且不能改用无版本 open 探测
fakeHost(['Loaded']);
const listed = fakeIdb(SEED);
delete globalThis.indexedDB.databases;
addPendingDrop(['abDropDb']);
await dropPendingEmptyDbs();
eq('库列表不可用时全部跳过', listed.log.deleted, []);
eq('不可判定时标记仍然被清', readPendingDrop(), []);

// 保护库即便被写进标记也不删
fakeHost(['Loaded']);
const guarded = fakeIdb(SEED);
addPendingDrop(['degrees-of-lewdity']);
await dropPendingEmptyDbs();
eq('受保护的库不删', guarded.log.deleted, []);

// 旧标记可能混入改名的宿主库。清理须等游戏从占位名切换，再按真实库名剔除两者。
fakeHost(['Loaded']);
window.idb.dbName = 'idb';
window.modUtils.getModLoader = () => ({ getIndexDBLoader: () => ({ constructor: { dbName: 'abHostMod' } }) });
register([{ mod: 'GoneRenamed', label: 'GoneRenamed', dbs: ['abHostSave', 'abHostMod'] }]);
const renamed = fakeIdb({ abHostSave: { saves: 0 }, abHostMod: { data: 0 }, abDropDb: { s: 0 } });
addPendingDrop(['abHostSave', 'abHostMod', 'abDropDb']);
const gameReady = dropPendingEmptyDbs();
eq('宿主占位名期间不删库', renamed.log.deleted, []);
addPendingDrop(['later']);
window.idb.dbName = 'abHostSave';
await gameReady;
eq('清理期间新增的库名留到下次处理', readPendingDrop(), ['later']);
eq('旧标记中的动态宿主库保留，普通空库能清理', renamed.log.deleted, ['abDropDb']);

// 快照库是本模组自己的库：归属判据永远拦它，能进标记只可能是关掉了「保留本模组」
fakeHost(['Loaded', 'AdvancedBackup']);
const snap = fakeIdb({ AdvancedBackup: { meta: 0 } });
addPendingDrop(['AdvancedBackup']);
await dropPendingEmptyDbs();
eq('快照空库按明确同意删除', snap.log.deleted, ['AdvancedBackup']);

// 清空失败时记录还在：标记记的是「将要清空」，这一步由记录数复查兜住
fakeHost(['Loaded', 'AdvancedBackup']);
const snapFull = fakeIdb({ AdvancedBackup: { meta: 2, payload: 1 } });
addPendingDrop(['AdvancedBackup']);
await dropPendingEmptyDbs();
eq('快照库里还有快照时不删', snapFull.log.deleted, []);

// 空标记不做任何事：每次启动都会走到这里
fakeHost(['Loaded']);
const idle = fakeIdb(SEED);
await dropPendingEmptyDbs();
eq('没有标记时不碰任何库', idle.log.deleted, []);

delete globalThis.indexedDB;
delete globalThis.window;

check('清理探针全局', typeof globalThis.indexedDB === 'undefined' && typeof globalThis.window === 'undefined');
