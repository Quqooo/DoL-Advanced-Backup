import assert from 'node:assert/strict';
import test from 'node:test';
import { strToU8, zipSync } from 'fflate';
import { load } from '../support/unit.mjs';

const { modsCollector } = await load('collect/mods.ts', 'mod-layer-collector');
const { otherCollector } = await load('collect/other.ts', 'mod-layer-other');
const { mirrorCandidates } = await load('restore/plan/mirror.ts', 'mod-layer-mirror');
const { restorePackage } = await load('restore/index.ts', 'mod-layer-restore');
const { readModNames, openModReader } = await load('store/mods.ts', 'chunked-mod-reader');

const mod = (name, marker = 'old', alias) => zipSync({
  'boot.json': strToU8(JSON.stringify({ name, version: '1', alias })),
  'marker.txt': strToU8(marker),
}, { level: 0 });
const own = mod('RenamedBackup', 'own', ['AdvancedBackup']);
const ordinary = mod('FixtureOnly');
const replacement = mod('FixtureOnly', 'new');
const source = zipSync({ 'manifest.json': strToU8(JSON.stringify({
  app: 'AdvancedBackup', format: 3, createdAt: '2026-01-01T00:00:00.000Z', game: 'fixture', mod: '1',
  options: { compression: 'none', skipCompressed: false }, mods: { items: [] }, blobs: [], sections: [],
  index: { keys: [], saves: [], legacy: false, dbs: [] },
})) }, { level: 0 });

const IK = 'fixture-idb:';
const LK = 'fixture-local:';
const ORDER = 'fixture-order';
const HIDDEN = 'fixture-hidden';
function fixture(t) {
  const idb = new Map([[ORDER, '[]'], [HIDDEN, '[]']]);
  const local = new Map();
  const calls = [];
  const reads = [];
  const failed = new Set();
  let afterIdbRemove;
  const names = map => [...map.keys()];
  const request = work => {
    const req = {};
    queueMicrotask(() => {
      try {
        req.result = work();
      } catch (error) {
        req.error = error;
        req.onerror?.();
        return;
      }
      req.onsuccess?.();
    });
    return req;
  };
  const get = (map, layer, key) => {
    reads.push([layer, key]);
    if (failed.has(layer + ':' + key)) throw new Error('fixture read failed');
    return map.get(key);
  };
  const storage = {
    get length() { return local.size; }, key: i => names(local)[i] ?? null,
    getItem: key => get(local, 'local', key) ?? null,
    removeItem: key => { calls.push(['raw-local', key]); local.delete(key); },
    setItem: (key, value) => local.set(key, String(value)),
  };
  const db = {
    close() {},
    transaction(storeName) {
      assert.equal(storeName, 'fixture-store');
      return { objectStore: () => ({
        get: key => request(() => get(idb, 'idb', key)),
        count: key => request(() => Number(idb.has(key))),
        getKey: key => request(() => idb.has(key) ? key : undefined),
        getAllKeys: () => request(() => names(idb)),
      }) };
    },
  };
  globalThis.window = {
    localStorage: storage,
    modUtils: { getModLoader: () => ({
      getIndexDBLoader: () => ({ constructor: {
        dbName: 'fixture-db', storeName: 'fixture-store', modDataIndexDBZipPrefix: IK.slice(0, -1),
        modDataIndexDBZipList: ORDER, modDataIndexDBZipListHidden: HIDDEN,
      } }),
      getLocalStorageLoader: () => ({ constructor: { modDataLocalStorageZipPrefix: LK.slice(0, -1) } }),
    }) },
    modModLoadController: {
      removeModIndexDB(name) {
        calls.push(['idb', name]);
        idb.delete(IK + name);
        idb.set(ORDER, JSON.stringify(JSON.parse(idb.get(ORDER)).filter(x => x !== name)));
        afterIdbRemove?.();
      },
      removeModLocalStorage(name) { calls.push(['local', name]); local.delete(LK + name); },
      overwriteModIndexDBModList(list) { idb.set(ORDER, JSON.stringify(list)); },
      overwriteModIndexDBHiddenModList(list) { idb.set(HIDDEN, JSON.stringify(list)); },
    },
  };
  globalThis.indexedDB = {
    databases: async () => [{ name: 'fixture-db', version: 1 }],
    open: name => request(() => { assert.equal(name, 'fixture-db'); return db; }),
  };
  t.after(() => { delete globalThis.window; delete globalThis.indexedDB; });
  const onlyNames = (map, prefix) => names(map).filter(key => key.startsWith(prefix)).map(key => key.slice(prefix.length));
  const ctx = {
    claimed: new Set(), completed: new Set(['saves']), group: { mapping: [] },
    storageKeys: kind => kind === 'local' ? names(local) : [],
    modNames: () => readModNames(),
    modLists: async () => ({ enabled: JSON.parse(idb.get(ORDER)), hidden: [], orderPresent: true, orderValid: true }),
  };
  return {
    idb, local, calls, reads, failed, ctx,
    putIdb(name, value = ordinary) {
      idb.set(IK + name, value);
      idb.set(ORDER, JSON.stringify(onlyNames(idb, IK)));
    },
    putLocal(name, value = ordinary) { local.set(LK + name, Buffer.from(value).toString('base64')); },
    afterIdbRemove(fn) { afterIdbRemove = fn; },
    async run(onBeforeWrite, keepSelf = true) {
      const scanned = await modsCollector.collect(ctx);
      return (await restorePackage({ source, mode: 'clean', scanned, keepSelf, onBeforeWrite })).report;
    },
  };
}

test('both collectors inspect the shadow layer and keep occupied, unknown, or aliased identities protected', async t => {
  const f = fixture(t);
  f.putIdb('shadow'); f.putLocal('shadow', own);
  f.putIdb('primary', own); f.putLocal('primary');
  f.putIdb('AdvancedBackup'); // a storage name is not a boot identity
  f.putIdb('corrupt'); f.putLocal('corrupt', new Uint8Array([1]));
  f.putIdb('unreadable'); f.putLocal('unreadable');
  f.failed.add('idb:' + IK + 'unreadable');
  for (const collect of [modsCollector, otherCollector]) {
    const { items } = await collect.collect(f.ctx);
    const row = name => items.find(item => item.addr === 'mod:' + name);
    assert.equal(row('shadow').flags.self, true);
    assert.equal(row('primary').flags.self, true);
    assert.equal(row('corrupt').flags.modIdentityUnknown, true);
    assert.equal(row('unreadable').flags.modIdentityUnknown, true);
    assert.equal(row('AdvancedBackup').flags?.self, undefined);
    const drops = keepSelf => mirrorCandidates(items, new Set(), keepSelf, 'all').map(x => x.addr);
    assert.deepEqual(drops(true).filter(addr => addr.startsWith('mod:')), ['mod:AdvancedBackup']);
    assert.equal(drops(false).filter(addr => addr.startsWith('mod:')).length, 5);
    assert.equal(drops(false).filter(addr => addr.startsWith('ls:')).length, 0);
    if (collect === otherCollector) assert.ok(items.some(item => item.addr.startsWith('ls:')), 'exercise fallback raw keys');
    if (collect === modsCollector) assert.equal(row('shadow').label, 'FixtureOnly', 'display still uses the IDB winner');
  }
});

test('Thalia 缓存用于扫描，分块缺失的主记录不能按空层卸载', async t => {
  const f = fixture(t);
  const name = 'chunked';
  const missing = 'incomplete';
  const boot = { name: 'ChunkedFixture', version: '1.0.0' };
  f.putIdb(name, [100, 2, ordinary.length, 'abc-123']);
  f.putIdb(missing, [100, 2, ordinary.length, 'abc-456']);
  f.putLocal(missing);
  f.idb.set(IK + name + ':metadata', { byteLength: ordinary.length });
  f.idb.set(IK + name + ':part:abc-123:0', ordinary.subarray(0, 100));
  f.idb.set(IK + missing + ':part:abc-456:0', ordinary.subarray(0, 100));
  const reads = [];
  const host = window.modUtils.getModLoader();
  const ctor = {
    K: { dbName: 'fixture-db', storeName: 'fixture-store', prefix: IK.slice(0, -1), list: ORDER, hidden: HIDDEN },
    async loadReadonlyModList() { return []; },
    async getModMetadata(name) { return name === 'chunked' ? boot : undefined; },
    async getModData(name) {
      reads.push(name);
      if (name === 'chunked' && f.idb.has(IK + name)) return ordinary;
    },
  };
  window.modUtils.getModLoader = () => ({ ...host, getIndexDBLoader: () => ({ constructor: ctor }) });
  assert.deepEqual((await readModNames()).idb, [name, missing]);
  const scan = await modsCollector.collect(f.ctx);
  assert.equal(scan.items.find(item => item.addr === 'mod:chunked').label, boot.name);
  assert.equal(scan.items.find(item => item.addr === 'mod:chunked').bytes, ordinary.length);
  assert.deepEqual(reads, [missing]);

  const reader = await openModReader();
  try {
    assert.deepEqual(await reader.readLayer('idb', name), ordinary);
    await assert.rejects(reader.readLayer('idb', missing), { id: 'modArchiveUnreadable' });
  } finally {
    reader.close();
  }
  const report = await f.run(async () => {}, false);
  assert.deepEqual(report.failures.map(item => item.item), ['mod:incomplete']);
  assert.ok(f.idb.has(IK + missing) && f.local.has(LK + missing));
  assert.ok(!f.calls.some(([, name]) => name === missing));
});

test('confirmation freezes the exact candidate set, both layer hashes, and absence', async t => {
  const f = fixture(t);
  f.putIdb('changed'); f.putLocal('changed');
  f.putIdb('moved'); f.putLocal('vanished');
  f.putIdb('kept', own); f.putLocal('kept');
  f.putIdb('unchanged'); f.putLocal('unchanged');
  f.putLocal('local-only');
  f.putIdb('idb-only');
  const report = await f.run(async (_plan, counts) => {
    assert.deepEqual(counts, { mods: 6 });
    assert.deepEqual(f.calls, []);
    f.putIdb('changed', replacement); // identical boot name/version and size
    f.idb.delete(IK + 'moved'); f.putLocal('moved'); // same bytes, unconfirmed layer
    f.local.delete(LK + 'vanished');
    f.putIdb('new-name');
  });
  assert.deepEqual(report.deleted, { mods: 3 });
  assert.deepEqual(report.failures.map(x => x.item).sort(), ['mod:changed', 'mod:moved']);
  assert.deepEqual(f.idb.get(IK + 'changed'), replacement);
  assert.ok(f.local.has(LK + 'changed'));
  assert.ok(f.local.has(LK + 'moved'));
  assert.ok(f.idb.has(IK + 'new-name'));
  assert.ok(f.idb.has(IK + 'kept') && f.local.has(LK + 'kept'));
  assert.deepEqual(f.calls.sort(), [['idb', 'idb-only'], ['idb', 'unchanged'], ['local', 'local-only'], ['local', 'unchanged']]);
});

test('read failure protects both layers before and after confirmation even with keepSelf off', async t => {
  const f = fixture(t);
  f.putIdb('before'); f.putLocal('before');
  f.putIdb('after'); f.putLocal('after');
  f.failed.add('idb:' + IK + 'before');
  const report = await f.run(async (_plan, counts) => {
    assert.deepEqual(counts, { mods: 1 });
    f.failed.add('local:' + LK + 'after');
  }, false);
  assert.deepEqual(report.deleted, {});
  assert.deepEqual(report.failures.map(x => x.item).sort(), ['mod:after', 'mod:before']);
  assert.deepEqual(f.calls, []);
  for (const name of ['before', 'after']) assert.ok(f.idb.has(IK + name) && f.local.has(LK + name));
});

test('an explicit keepSelf override still only removes verified copies; local replacement during IDB uninstall is protected', async t => {
  const f = fixture(t);
  f.putIdb('self', own); f.putLocal('self');
  f.putIdb('two'); f.putLocal('two');
  f.afterIdbRemove(() => { if (!f.idb.has(IK + 'two')) f.putLocal('two', replacement); });
  const report = await f.run(async (_plan, counts) => { assert.deepEqual(counts, { mods: 2 }); }, false);
  assert.deepEqual(report.deleted, { mods: 1 });
  assert.deepEqual(report.failures.map(x => x.item), ['mod:two']);
  assert.ok(!f.idb.has(IK + 'self') && !f.local.has(LK + 'self'));
  assert.equal(f.local.get(LK + 'two'), Buffer.from(replacement).toString('base64'));
});

test('注入包重扫隔离元数据，原位置换包后重新识别身份', async t => {
  const { ctx } = fixture(t);
  const injected = window.modDataValueZipList = [Buffer.from(own).toString('base64')];
  const scan = async () => (await modsCollector.collect(ctx)).items.find(item => item.flags?.injected);
  const first = await scan();
  first.modAlias.length = 0;
  assert.equal((await scan()).flags.self, true);
  injected[0] = Buffer.from(ordinary).toString('base64');
  const changed = await scan();
  assert.equal(changed.label, 'FixtureOnly');
  assert.equal(changed.flags.self, undefined);
});
