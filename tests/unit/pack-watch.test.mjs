// 巡检使用真实存储适配与合成 ZIP；假定时器与存储请求控制交接时机。
import { load, check, eq } from '../support/unit.mjs';

const { MOD_DB, MOD_KEY_PREFIX_BASE, MOD_LOCAL_PREFIX_BASE, SELF_PACK_INNER, SELF_SCRIPT } =
  await load('core/constants.ts', 'pack-watch-constants');
const { zipBytes, crc32 } = await load('pack/zip.ts', 'pack-watch-zip');
const { writeModPack, readModPackEntry } = await load('core/modpack.ts', 'pack-watch-modpack');
const { isRestorePack } = await load('app/packStore.ts', 'pack-watch-store');
const { startPackWatch } = await load('app/packWatch.ts', 'pack-watch');

const entry = (name, data = new Uint8Array([1])) => ({ name, data, size: data.length, crc: crc32(data), method: 0 });
const restoreA = await zipBytes([entry('manifest.json'), entry('boot.json'), entry(SELF_SCRIPT)]);
const restoreB = await zipBytes([entry('manifest.json', new Uint8Array([2])), entry('boot.json'), entry(SELF_SCRIPT)]);
const inner = await zipBytes([entry('manifest.json'), entry('data/large.bin', new Uint8Array(8 * 1024 * 1024))]);
const wrapped = await writeModPack([
  { name: 'boot.json', bytes: new Uint8Array([1]) },
  { name: SELF_SCRIPT, bytes: new Uint8Array([1]) },
  { name: SELF_PACK_INNER, bytes: inner },
], 'test');
const padded = new Uint8Array(wrapped.length + 11);
padded.set(wrapped, 7);
const view = padded.subarray(7, 7 + wrapped.length);
let copied = 0;
const slice = Uint8Array.prototype.slice;
let recognized;
try {
  Uint8Array.prototype.slice = function (...args) {
    const out = slice.apply(this, args);
    copied += out.byteLength;
    return out;
  };
  recognized = isRestorePack(view);
} finally {
  Uint8Array.prototype.slice = slice;
}
check('有非零 offset 的大套壳恢复包可识别', recognized);
eq('巡检内层目录不复制 Uint8Array', copied, 0);
const copiedEntry = readModPackEntry(view, SELF_PACK_INNER);
check('对外读容器条目仍交出独立字节', copiedEntry.buffer !== view.buffer && copiedEntry.length === inner.length);

const idb = new Map();
const local = new Map([['unrelated', 'not a mod']]);
const ordinary = new Uint8Array(1024 * 1024);
const logs = { values: [], removed: [], notices: [], lists: 0 };
const idbKey = name => MOD_KEY_PREFIX_BASE + ':' + name;
const localKey = name => MOD_LOCAL_PREFIX_BASE + ':' + name;
const setLocal = (name, bytes) => local.set(localKey(name), Buffer.from(bytes).toString('base64'));
let intercept = (key, value) => value;
let occupied = true;
let tick;
let handoff = async () => {};
const deferred = () => {
  let resolve;
  const promise = new Promise(done => { resolve = done; });
  return { promise, resolve };
};

function request(read) {
  const req = {};
  queueMicrotask(async () => {
    try {
      req.result = await read();
      req.onsuccess();
    } catch (error) {
      req.error = error;
      req.onerror();
    }
  });
  return req;
}
const db = {
  transaction: () => ({ objectStore: () => ({
    getAllKeys: () => request(() => [...idb.keys()]),
    get: key => request(() => {
      logs.values.push(key);
      return intercept(key, idb.get(key));
    }),
  }) }),
  close() {},
};
globalThis.indexedDB = {
  databases: async () => { logs.lists++; return [{ name: MOD_DB, version: 1 }]; },
  open: () => request(() => db),
};
globalThis.document = { visibilityState: 'visible', querySelector: () => occupied ? {} : null };
globalThis.window = {
  setInterval(callback) { tick = callback; return 1; },
  localStorage: {
    get length() { return local.size; },
    key: index => [...local.keys()][index] ?? null,
    getItem: key => { logs.values.push(key); return local.get(key) ?? null; },
  },
  modModLoadController: {
    removeModIndexDB(name) { logs.removed.push('idb:' + name); return idb.delete(idbKey(name)); },
    removeModLocalStorage(name) { logs.removed.push('local:' + name); return local.delete(localKey(name)); },
  },
};
startPackWatch(async (pack, removed) => {
  logs.notices.push([pack.layer, pack.name, removed, Buffer.from(pack.bytes).toString('base64')]);
  await handoff();
});
const noticeNames = () => logs.notices.map(([layer, name, removed]) => [layer + ':' + name, removed]);
const restoreB64 = Buffer.from(restoreA).toString('base64');

idb.set(idbKey('same.zip'), ordinary);
idb.set(idbKey('try-again.zip'), restoreA);
setLocal('existing.zip', restoreA);
await tick();
eq('占用中的首轮不读取或认领', [logs.lists, logs.values.length], [0, 0]);
occupied = false;
const readStarted = deferred();
const readDelayed = deferred();
let failInitial = true;
intercept = (key, value) => {
  if (key === idbKey('same.zip')) { readStarted.resolve(); return readDelayed.promise; }
  if (key === idbKey('try-again.zip') && failInitial) {
    failInitial = false;
    throw new Error('synthetic read failure');
  }
  return value;
};
const firstTick = tick();
await readStarted.promise;
const listsWhileReading = logs.lists;
await tick();
await tick();
eq('慢读跨两个周期仍只有一次巡检', logs.lists, listsWhileReading);
eq('下一条必须等当前大模组读取完成', logs.values, [idbKey('same.zip')]);
readDelayed.resolve(ordinary);
await firstTick;
eq('占用结束后发现并移除原有包', noticeNames(), [['local:existing.zip', true]]);
eq('另一条读取失败仍处理同一批的恢复包', logs.removed, ['local:existing.zip']);
check('键枚举不读取无关 Web Storage 值', !logs.values.includes('unrelated'));

setLocal('same.zip', restoreA);
const handoffStarted = deferred();
const handoffDelayed = deferred();
handoff = () => { handoffStarted.resolve(); return handoffDelayed.promise; };
const secondTick = tick();
await handoffStarted.promise;
eq('同批全部移除，只交接首个；失败的前一轮条目重试', noticeNames(), [
  ['local:existing.zip', true], ['idb:try-again.zip', true],
]);
eq('跨层同名新包被发现，同名普通 IDB 模组不删除', logs.removed, [
  'local:existing.zip', 'idb:try-again.zip', 'local:same.zip',
]);
check('已检查的同名普通 IDB 模组既不重读也不删',
  logs.values.filter(key => key === idbKey('same.zip')).length === 1 && idb.has(idbKey('same.zip')));
const listsWhileHandoff = logs.lists;
await tick();
await tick();
eq('交接尚未完成也不重启巡检', logs.lists, listsWhileHandoff);
handoffDelayed.resolve();
await secondTick;
handoff = async () => {};

const stale = idbKey('stale.zip');
const flaky = idbKey('recheck-flaky.zip');
const absent = idbKey('vanishing.zip');
const counts = new Map();
for (const key of [stale, flaky, absent]) idb.set(key, restoreA);
setLocal('valid.zip', restoreA);
intercept = (key, value) => {
  const count = (counts.get(key) ?? 0) + 1;
  counts.set(key, count);
  if (count !== 2) return value;
  if (key === stale) { idb.set(key, restoreB); return restoreB; }
  if (key === flaky) throw new Error('synthetic recheck failure');
  if (key === absent) { idb.delete(key); return undefined; }
  return value;
};
await tick();
eq('替换、读不到或不存在的条目不卸载，继续处理有效包', logs.removed.slice(3), ['local:valid.zip']);
eq('首个候选过期时只展示后续复核成功的包', logs.notices.at(-1), ['local', 'valid.zip', true, restoreB64]);
await tick();
eq('复核失败或变更的地址保留为未检查，下轮复核后再删', logs.removed.slice(4), [
  'idb:stale.zip', 'idb:recheck-flaky.zip',
]);
eq('替换前的字节不交接，下一轮展示新识别的内容', logs.notices.at(-1), [
  'idb', 'stale.zip', true, Buffer.from(restoreB).toString('base64'),
]);
