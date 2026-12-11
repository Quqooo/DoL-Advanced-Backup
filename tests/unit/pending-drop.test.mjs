// 待删标记：并集、剔除、脏数据丢弃、受保护库
import { load, check, eq } from '../support/unit.mjs';

/**
 * 入口要同时导出标记与库名注入：`load()` 每次打包一个新的模块图，
 * 分开载入会得到两份 `store/saves`，注进去的名字传不到受保护库判断里。
 */
const { addPendingDrop, clearPendingDrop, isProtectedDb, readPendingDrop, removePendingDrop, useGameDb } =
  await load({
    contents: `
      export * from './src/store/pending-drop';
      export { useGameDb } from './src/store/saves';
    `,
  }, 'pending-drop');
const { PENDING_DROP_KEY } = await load('core/constants.ts', 'constants-pending');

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

globalThis.window = { localStorage: area };

const stored = () => area.getItem(PENDING_DROP_KEY);

/* ---------- 读写 ---------- */

eq('空标记读出空数组', readPendingDrop(), []);
eq('空标记不写键', stored(), null);

addPendingDrop(['a', 'b']);
eq('写入按数组存', stored(), '["a","b"]');
eq('读回来与写入一致', readPendingDrop(), ['a', 'b']);

addPendingDrop(['b', 'c']);
eq('再写取并集', readPendingDrop(), ['a', 'b', 'c']);

addPendingDrop(['a']);
eq('重复项不改变内容', stored(), '["a","b","c"]');

addPendingDrop([]);
eq('空输入不写', stored(), '["a","b","c"]');

removePendingDrop(['b']);
eq('剔除一项', readPendingDrop(), ['a', 'c']);

removePendingDrop(['没有这项']);
eq('剔除不存在的项不动内容', readPendingDrop(), ['a', 'c']);

removePendingDrop(['a', 'c']);
eq('全部剔除后删掉键', stored(), null);

/* ---------- 坏数据整份丢弃 ---------- */

for (const [label, raw] of [
  ['不是 JSON', 'not json'],
  ['不是数组', '"a"'],
  ['项不是字符串', '["a",1]'],
  ['空对象', '{"a":1}'],
]) {
  area.setItem(PENDING_DROP_KEY, raw);
  eq(`脏数据整份丢弃：${label}`, readPendingDrop(), []);
}

area.setItem(PENDING_DROP_KEY, '["a","a","b"]');
eq('存储里的重复项读时去重', readPendingDrop(), ['a', 'b']);

clearPendingDrop();
eq('清空后没有键', stored(), null);

/* ---------- 受保护的库 ---------- */

check('游戏库受保护', isProtectedDb('degrees-of-lewdity'));
check('ModLoader 库受保护', isProtectedDb('ModLoader_IndexDBLoader'));
// 快照库属于本模组的数据：关掉「保留本模组」时干净恢复会把它记进标记，那时必须删得掉
check('快照库不无条件受保护', !isProtectedDb('AdvancedBackup'));
check('别的库不受保护', !isProtectedDb('maplebirch'));
check('前缀相似的库不受保护', !isProtectedDb('AdvancedBackupCache'));

// 游戏库名取 `idb.init()` 注入的那一份，不写死默认名
useGameDb('probe-game-db');
check('注入的游戏库名受保护', isProtectedDb('probe-game-db'));
check('换名后默认名不再受保护', !isProtectedDb('degrees-of-lewdity'));
useGameDb('');
