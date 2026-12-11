// 存储层的失败语义：拿不到存储不能报成功
import { load, check, eq } from '../support/unit.mjs';

const { readKey, readStorage, writeKey } = await load('store/local.ts', 'store-local');
const { valueSize } = await load('store/idb/dump.ts', 'store-idb-dump');

// Node 里没有 window：`storage()` 返回 null，写入必须是失败而不是「看起来成功」
eq('没有 window 时读键为空', readKey('probe'), null);
eq('没有 window 时枚举为空', readStorage('local'), []);
eq('没有 window 时写入报失败', writeKey('probe', 'value'), false);

/* ---------- 整库体积估算：嵌套二进制不能漏算 ---------- */

eq('体积：字符串按字符数', valueSize('abcd'), 4);
eq('体积：裸 ArrayBuffer', valueSize(new ArrayBuffer(4096)), 4096);
eq('体积：嵌套 ArrayBuffer 要算进去', valueSize({ name: 'a', data: new ArrayBuffer(4096) }) >= 4096, true);
eq('体积：嵌套 Uint8Array 视图', valueSize({ data: new Uint8Array(2048) }) >= 2048, true);
eq('体积：数组里的二进制', valueSize([new ArrayBuffer(1024), new ArrayBuffer(1024)]) >= 2048, true);
const sparse = [];
sparse[100000] = 'x';
eq('体积：稀疏数组只计算实际索引', valueSize(sparse), 12);
const hugeSparse = [];
hugeSparse[0xffffffff - 1] = 'x';
eq('体积：最大稀疏长度不按空洞遍历', valueSize(hugeSparse), 16);
const atIndexLimit = [];
atIndexLimit[999_999] = 'x';
eq('体积：索引遍历上界内的空洞也正确', valueSize(atIndexLimit), 12);
const aboveIndexLimit = [];
aboveIndexLimit[1_000_000] = 'x';
eq('体积：超过索引上界改走键枚举', valueSize(aboveIndexLimit), 13);
const inherited = [];
inherited[0] = 'own';
Array.prototype[1] = 'inherited';
eq('体积：数组继承索引不计入', valueSize(inherited), 9);
delete Array.prototype[1];

// 结构化克隆允许环：估算不能因此打转
const cyclic = { name: 'x' };
cyclic.self = cyclic;
check('体积：循环引用不死循环', valueSize(cyclic) >= 0);
check('体积：嵌套对象按内容累加', valueSize({ a: 'x'.repeat(100) }) >= 100);

/* ---------- 模组值类型：读不到加载器版本时按 base64 写 ---------- */

const { prefersBinary } = await load('store/mods.ts', 'store-mods');

eq('空版本按 base64 写', prefersBinary('empty', ''), false);
eq('2.59 按 base64 写', prefersBinary('empty', '2.59.0'), false);
eq('2.60 起按二进制写', prefersBinary('empty', '2.60.0'), true);
eq('1.x 按 base64 写', prefersBinary('empty', '1.9.0'), false);
eq('库里已有字符串时按字符串', prefersBinary('string', '2.70.0'), false);
eq('库里已有二进制时按二进制', prefersBinary('uint8array', ''), true);

/* ---------- 游戏库名：idb.init(name) 可以换名，store 用注入口的值 ---------- */

const { useGameDb, gameDbName } = await load('store/saves.ts', 'store-saves');
eq('默认游戏库名', gameDbName(), 'degrees-of-lewdity');
useGameDb('probe-db');
eq('注入的库名生效', gameDbName(), 'probe-db');
useGameDb('');
eq('空名字回落默认', gameDbName(), 'degrees-of-lewdity');

/* ---------- 覆盖写入：同步抛错必须中止事务 ---------- */

const { writeDatabase } = await load('store/idb/dump.ts', 'store-idb-write');
const { putRecords } = await load('store/idb/index.ts', 'store-idb');

/**
 * 够用的假 IndexedDB：只实现被这段逻辑碰到的几个成员。
 *
 * 关键是提交时机——真实实现也在排入请求之后异步提交，所以 `put` 同步抛错时
 * 不主动 `abort` 的话，已排入的 `clear` 会照常落盘。
 */
function fakeDb({ keyPath = 'id', failPut = false, dbName = 'probe-db', stores = { store: keyPath }, exists = true } = {}) {
  const log = { cleared: 0, clearedStores: [], puts: [], opens: [], aborted: false, commits: 0 };
  const names = Object.keys(stores);
  names.contains = name => names.includes(name);
  const indexNames = [];
  indexNames.contains = name => indexNames.includes(name);
  const objectStore = name => ({
    keyPath: stores[name],
    autoIncrement: false,
    indexNames,
    clear() {
      log.cleared++;
      log.clearedStores.push(name);
    },
    put() {
      if (failPut) throw new Error('DataError');
      log.puts.push(name);
      return {};
    },
  });
  const tx = {
    error: null,
    objectStore,
    abort() {
      log.aborted = true;
    },
  };
  const db = {
    objectStoreNames: names,
    transaction() {
      // 提交排在当前任务之后：与真实实现一致，也给调用方留出挂处理器的时机
      queueMicrotask(() => {
        if (log.aborted) return;
        log.commits++;
        tx.oncomplete?.();
      });
      return tx;
    },
    close() {},
  };
  globalThis.indexedDB = {
    databases: async () => exists ? [{ name: dbName, version: 1 }] : [],
    open(...args) {
      log.opens.push(args);
      const request = {};
      queueMicrotask(() => {
        request.result = db;
        request.onsuccess?.();
      });
      return request;
    },
  };
  return { log, db };
}

const dump = {
  name: 'probe-db',
  version: 1,
  stores: [{ name: 'store', keyPath: 'id', autoIncrement: false, indexes: [], records: [{ key: 'k', value: { id: 'k', a: 1 } }] }],
};

async function rejection(run) {
  try {
    await run();
    return null;
  } catch (error) {
    return error;
  }
}

const broken = fakeDb({ failPut: true });
const failed = await rejection(() => writeDatabase(dump, { recreate: true }));
check('整库覆盖写入失败时报错', failed !== null);
check('同步抛错后事务被中止', broken.log.aborted);
eq('同步抛错后不提交', broken.log.commits, 0);

const good = fakeDb();
const outcome = await writeDatabase(dump, { recreate: true });
eq('正常路径写入记录数', outcome.records, 1);
eq('正常路径标记为清空式写入', outcome.cleared, true);
eq('正常路径照常提交', good.log.commits, 1);

const single = fakeDb({ keyPath: null, failPut: true });
const singleFailed = await rejection(() => putRecords(single.db, 'store', [{ key: 'k', value: 1 }]));
check('单仓写入失败时报错', singleFailed !== null);
check('单仓写入同步抛错也中止事务', single.log.aborted);
eq('单仓写入失败不提交', single.log.commits, 0);

const missingStore = fakeDb();
const missingDump = { ...dump, stores: [...dump.stores, { ...dump.stores[0], name: 'absent' }] };
check('缺仓整库拒绝', await rejection(() => writeDatabase(missingDump, { recreate: true })) !== null);
eq('缺仓不排 clear', missingStore.log.cleared, 0);
eq('缺仓不提交任何事务', missingStore.log.commits, 0);

const mapleDump = { ...missingDump, name: 'maplebirch', stores: [
  { ...dump.stores[0], indexes: [{ name: 'lookup', keyPath: 'id', unique: false, multiEntry: false }] },
  missingDump.stores[1],
  { ...dump.stores[0], name: 'differentKey' },
] };
const mapleStores = { store: 'id', localOnly: 'id', differentKey: null };
const maple = fakeDb({ dbName: 'maplebirch', stores: mapleStores });
const mapleResult = await writeDatabase(mapleDump, { recreate: true });
eq('特殊库缺仓、缺索引时仍写入兼容仓，无结构警告', mapleResult, { records: 1, cleared: true });
eq('特殊库只打开已有库，无升级', maple.log.opens, [['maplebirch']]);
eq('特殊库仅清空可写仓', maple.log.clearedStores, ['store']);
eq('特殊库仅写入可写仓', maple.log.puts, ['store']);
eq('特殊库仍在同一事务提交', maple.log.commits, 1);
const mapleMerge = fakeDb({ dbName: 'maplebirch', stores: mapleStores });
eq('合并模式也容许特殊库缺仓', (await writeDatabase(mapleDump)).records, 1);
eq('合并模式不清空', mapleMerge.log.cleared, 0);
const mapleNoMatch = fakeDb({ dbName: 'maplebirch', stores: { differentKey: null, localOnly: 'id' } });
eq('特殊库无可写仓时跳过', (await writeDatabase(mapleDump, { recreate: true })).skipped, true);
eq('特殊库无可写仓时保留本机仓', mapleNoMatch.log.cleared, 0);
const mapleAbsent = fakeDb({ dbName: 'maplebirch', exists: false });
eq('特殊库不存在时跳过', (await writeDatabase(mapleDump, { recreate: true })).skipped, true);
eq('特殊库不存在时不新建', mapleAbsent.log.opens, []);
const mapleWriteError = fakeDb({ dbName: 'maplebirch', stores: mapleStores, failPut: true });
check('特殊库实际写入失败仍报错', await rejection(() => writeDatabase(mapleDump, { recreate: true })) !== null);
eq('特殊库写入失败不提交事务', mapleWriteError.log.commits, 0);
const mismatch = fakeDb({ keyPath: null });
check('keyPath 不匹配拒绝', await rejection(() => writeDatabase(dump, { recreate: true })) !== null);
eq('结构不兼容不排 clear', mismatch.log.cleared, 0);
check('结构不兼容中止事务', mismatch.log.aborted);
const { databases, openDb } = await load('store/idb/index.ts', 'store-strict-read');
let opened = 0;
globalThis.indexedDB = { databases: async () => { throw new Error('blocked'); }, open: () => { opened++; } };
check('枚举异常不是空列表', await rejection(databases) !== null);
check('未知库状态不能作为不存在', await rejection(() => openDb('unknown')) !== null);
eq('未知状态不尝试打开建库', opened, 0);
delete globalThis.indexedDB.databases;
check('枚举不支持严格失败', await rejection(databases) !== null);

const { writeSaves, deleteSaves, writeLegacy } = await load('store/saves.ts', 'store-save-atomic');
function saveDb(failDetail = false, existing = false, transactionError = null, transactionEvent = transactionError ? 'error' : 'complete') {
  const log = { scopes: [], aborted: false, puts: [], deletes: [], committed: false };
  const db = {
    close() {},
    transaction(names, mode) {
      log.scopes.push([names, mode]);
      const tx = {
        error: transactionError,
        abort() { log.aborted = true; },
        objectStore(name) { return {
          put(value) { if (failDetail && name === 'details') throw new Error('quota'); log.puts.push([name, value.slot]); },
          delete(slot) { if (failDetail && name === 'details') throw new Error('quota'); log.deletes.push([name, slot]); },
          count() { const req = {}; queueMicrotask(() => { req.result = existing ? 1 : 0; req.onsuccess?.(); }); return req; },
        }; },
      };
      setImmediate(() => {
        if (log.aborted) return;
        if (transactionEvent !== 'complete') tx[`on${transactionEvent}`]?.();
        else {
          log.committed = true;
          tx.oncomplete?.();
        }
      });
      return tx;
    },
  };
  globalThis.indexedDB = {
    databases: async () => [{ name: 'degrees-of-lewdity' }],
    open() { const req = {}; queueMicrotask(() => { req.result = db; req.onsuccess?.(); }); return req; },
  };
  return log;
}
let pair = saveDb(true);
check('详情写同步失败向外报告', await rejection(() => writeSaves([{ slot: 1, data: {} }], [{ slot: 1, data: {} }])) !== null);
check('详情写失败中止双仓事务', pair.aborted);
eq('双仓只开一个事务', pair.scopes, [[['saves', 'details'], 'readwrite']]);
for (const event of ['error', 'abort']) {
  const txError = new DOMException('事务失败', 'QuotaExceededError');
  saveDb(false, false, txError, event);
  check(`${event} 保留 tx.error 引用`, await rejection(() => writeSaves([{ slot: 1, data: {} }], [])) === txError);
  saveDb(false, false, null, event);
  eq(`${event} 无原生错误时回落业务错误`, (await rejection(() => writeSaves([{ slot: 1, data: {} }], [])))?.id, 'saveTransactionFailed');
}
pair = saveDb(true);
check('详情删除失败向外报告', await rejection(() => deleteSaves([1])) !== null);
check('详情删除失败中止双仓事务', pair.aborted);
pair = saveDb(false, true);
eq('补缺以真实 saves 存在性跳过', [...await writeSaves([{ slot: 1, data: {} }], [], true)], []);
eq('补缺不覆盖已有 saves', pair.puts, []);
pair = saveDb(false, false);
eq('补缺检查写入同事务', [...await writeSaves([{ slot: 1, data: {} }], [{ slot: 1, data: {} }], true)], [1]);
eq('补缺两仓一起写', pair.puts.length, 2);
const { LEGACY_SAVES_KEY, LEGACY_DETAILS_KEY } = await load('core/constants.ts', 'store-legacy-keys');
const memory = new Map([[LEGACY_SAVES_KEY, 'old-save'], [LEGACY_DETAILS_KEY, 'old-detail']]);
globalThis.window = { localStorage: {
  getItem: key => memory.get(key) ?? null,
  setItem(key, value) { if (value === 'bad-detail') throw new Error('quota'); memory.set(key, value); },
  removeItem: key => memory.delete(key),
} };
check('legacy 第二键失败明确报错', await rejection(() => writeLegacy({ saves: 'new-save', details: 'bad-detail' })) !== null);
eq('legacy 第一键被补偿', memory.get(LEGACY_SAVES_KEY), 'old-save');
eq('legacy 第二键原值保留', memory.get(LEGACY_DETAILS_KEY), 'old-detail');
writeLegacy({ saves: 'new-save', details: null });
eq('补缺只写 saves 时保留已有 details', memory.get(LEGACY_DETAILS_KEY), 'old-detail');
writeLegacy({ saves: null, details: 'new-detail' });
eq('补缺只写 details 时保留已有 saves', memory.get(LEGACY_SAVES_KEY), 'new-save');
writeLegacy({ saves: 'replace-save', details: null }, { removeMissingDetails: true });
eq('覆盖缺 details 时明确删除', memory.has(LEGACY_DETAILS_KEY), false);
writeLegacy({ saves: null, details: null });
eq('两边都缺时两个键都不动', [memory.get(LEGACY_SAVES_KEY), memory.has(LEGACY_DETAILS_KEY)], ['replace-save', false]);
delete globalThis.window;

const { openDbReader } = await load('store/idb/dump.ts', 'store-consistent-reader');
const source = { a: [{ key: 1, value: 'before-a' }, { key: 2, value: 'second' }], b: [{ key: 1, value: 'before-b' }] };
let readTransactions = 0;
let scope;
let closed = false;
const storeNames = ['a', 'b'];
const readerDb = {
  version: 1, objectStoreNames: storeNames, close() { closed = true; },
  transaction(names, mode) {
    readTransactions++; scope = [names, mode];
    const snapshot = structuredClone(source);
    let pending = names.length;
    const tx = { objectStore(name) { return {
      keyPath: null, autoIncrement: false, indexNames: [],
      openCursor() {
        const req = {}; let pos = 0;
        const next = () => queueMicrotask(() => {
          const row = snapshot[name][pos++];
          req.result = row ? { ...row, continue: next } : null;
          req.onsuccess?.();
          if (!row && --pending === 0) tx.oncomplete?.();
        });
        next(); return req;
      },
    }; } };
    return tx;
  },
};
globalThis.indexedDB = {
  databases: async () => [{ name: 'consistent' }],
  cmp: (a, b) => a === b ? 0 : a < b ? -1 : 1,
  open() { const req = {}; queueMicrotask(() => { req.result = readerDb; req.onsuccess?.(); }); return req; },
};
const reader = await openDbReader('consistent');
eq('整库所有仓库共用只读事务', scope, [['a', 'b'], 'readonly']);
source.a.splice(1); source.b[0].value = 'after-b';
eq('跨页变动不漏原记录', (await reader.page('a', 1, 1))[0].value, 'second');
eq('跨仓读取保持同一快照', (await reader.page('b', undefined, 1))[0].value, 'before-b');
eq('分页不重新开启事务', readTransactions, 1);
check('缓存完成后关闭库连接', closed);
eq('after 小于首键从头读取', (await reader.page('a', 0, 10)).map(row => row.key), [1, 2]);
eq('after 位于键间取后继', (await reader.page('a', 1.5, 10)).map(row => row.key), [2]);
eq('after 等于尾键返回空页', await reader.page('a', 2, 10), []);
eq('after 大于尾键返回空页', await reader.page('a', 3, 10), []);
reader.close();
source.a = Array.from({ length: 65536 }, (_, key) => ({ key, value: key }));
const largeReader = await openDbReader('consistent');
let comparisons = 0;
globalThis.indexedDB.cmp = (a, b) => { comparisons++; return a === b ? 0 : a < b ? -1 : 1; };
eq('大库末页上界定位', (await largeReader.page('a', 65000, 3)).map(row => row.key), [65001, 65002, 65003]);
check('65536 条末页定位比较不超过17次', comparisons <= 17);
largeReader.close();
source.a = [{ key: new Date(1000), value: 'first' }, { key: new Date(2000), value: 'second' }];
const dateReader = await openDbReader('consistent');
globalThis.indexedDB.cmp = (a, b) => Number(a) - Number(b);
eq('使用 cmp 值等价语义排除不同实例同日期键', (await dateReader.page('a', new Date(1000), 1))[0].value, 'second');
dateReader.close();
delete globalThis.indexedDB;
