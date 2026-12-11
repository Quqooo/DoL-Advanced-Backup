// M3：只用内存平台桩和合成 ZIP，实际运行扫描、打包和恢复入口。
import assert from 'node:assert/strict';
import test from 'node:test';
import { zipSync } from 'fflate';
import { load } from '../support/unit.mjs';

const plugin = { name: 'image-db-fixture', setup(build) {
  build.onResolve({ filter: /idb[/]dump$/ }, () => ({ path: 'dump', namespace: 'image-fixture' }));
  build.onLoad({ filter: /^dump$/, namespace: 'image-fixture' }, () => ({ contents: [
    'export const COARSE_MEASURE_BUDGET = {}; export const estimateDatabase = () => null;',
    'export const measureDatabase = name => globalThis.__imageFixture.measure(name);',
    'export const openDbReader = name => globalThis.__imageFixture.reader(name);',
    'export const writeDatabase = (dump, options) => globalThis.__imageFixture.write(dump, options);',
  ].join('\n') }));
} };
const options = { plugins: [plugin] };
const { scan, retryCollector } = await load('app/scan.ts', 'image-roles-scan', options);
const { packTo } = await load('pack/assemble.ts', 'image-roles-pack', options);
const { restorePackage } = await load('restore/index.ts', 'image-roles-restore', options);
const { selectionOf } = await load('core/presets.ts', 'image-roles-presets');
const { idbAddr } = await load('core/address.ts', 'image-roles-address');
const { crc32 } = await load('core/crc32.ts', 'image-roles-crc');
const { IMAGE_ORDER_DB, IMAGE_ORDER_STORE, IMAGE_ORDER_KEY, IMAGE_FILELIST_DB, IMAGE_STORE_DB, GAME_DB } =
  await load('core/constants.ts', 'image-roles-constants');
const active = ['fixture:order/v2', 'fixture:file-list', 'fixture:images'];
const [orderDb, fileListDb, imageDb] = active;
const orderKey = 'fixture:order-key';
const aliases = { [IMAGE_ORDER_DB]: orderDb, [IMAGE_FILELIST_DB]: fileListDb,
  [IMAGE_STORE_DB]: imageDb, [IMAGE_ORDER_KEY]: orderKey };
const roles = ['mods/image-order', 'mods/image-cache', 'mods/image-cache'];
const local = ['local-only', 'shared'];
const incoming = ['shared', 'package-only'];
const union = ['local-only', 'shared', 'package-only'];
const dump = (name, store, key, value) => ({ name, version: 1, stores: [{ name: store, keyPath: null,
  autoIncrement: false, indexes: [], records: [{ key, value }] }] });
const order = (name, store, key, values) => dump(name, store, key, JSON.stringify(values));
const oldOrder = values => order(IMAGE_ORDER_DB, IMAGE_ORDER_STORE, IMAGE_ORDER_KEY, values);
const cache = (name, value) => dump(name, 'fixture-cache', 1, value);

function fixture(t, config = aliases) {
  const dbs = new Map();
  const writes = [], reads = [], opens = [], closes = [];
  let failMeasure = false;
  const set = db => dbs.set(db.name, structuredClone(db));
  const value = name => dbs.get(name)?.stores[0].records[0].value;
  globalThis.__imageFixture = {
    measure(name) {
      if (failMeasure && name === orderDb) { failMeasure = false; throw Error('fixture measurement failure'); }
      return { bytes: 1, count: 1, complete: true, stores: dbs.get(name).stores };
    },
    reader(name) {
      const snapshot = structuredClone(dbs.get(name));
      return { ...snapshot, page: async store => snapshot.stores.find(x => x.name === store).records, close() {} };
    },
    write(db, { recreate }) {
      writes.push([db.name, recreate]);
      set(db);
      return { records: 1, cleared: recreate };
    },
  };
  const empty = { length: 0, key: () => null, getItem: () => null };
  globalThis.window = { idb: { dbName: GAME_DB, active: false }, location: { host: 'fixture.invalid' },
    localStorage: empty, sessionStorage: empty, modUtils: { loaderKeyConfig: { getLoaderKey: key => config[key] ?? key } } };
  const request = result => {
    const req = { result };
    queueMicrotask(() => req.onsuccess());
    return req;
  };
  globalThis.indexedDB = {
    databases: async () => [...dbs.values()].map(({ name, version }) => ({ name, version })),
    open(name) {
      opens.push(name);
      const db = dbs.get(name);
      assert.ok(db, '读取不隐式创建库');
      return request({ close: () => closes.push(name),
        objectStoreNames: { contains: store => db.stores.some(x => x.name === store) },
        transaction(store, mode) {
          assert.equal(mode, 'readonly');
          reads.push([name, store]);
          const rows = db.stores.find(x => x.name === store).records;
          return { objectStore: () => ({ getAll: () => request(rows.map(x => x.value)),
            getAllKeys: () => request(rows.map(x => x.key)) }) };
        },
      });
    },
  };
  t.after(() => { delete globalThis.window; delete globalThis.indexedDB; delete globalThis.__imageFixture; });
  return { set, value, writes, reads, opens, closes, failMeasurement() { failMeasure = true; } };
}

async function packed(names) {
  const chunks = [];
  await packTo({ write: chunk => chunks.push(chunk) }, new Set(names.map(idbAddr)),
    { compression: 'none', skipCompressed: false }, { game: 'test', mod: '1', createdAt: '2026-01-01T00:00:00Z' });
  return Buffer.concat(chunks);
}

function historical(format) {
  const db = oldOrder(incoming);
  const file = format < 3 ? 'idb.json' : 'idb/fixture.json';
  const payload = Buffer.from(JSON.stringify(format < 3 ? { dbs: [db] } : db));
  const manifest = { app: 'AdvancedBackup', format, createdAt: '2026-01-01T00:00:00.000Z', game: 'test', mod: '1',
    options: { compression: 'none', skipCompressed: false }, mods: { items: [] }, blobs: [],
    index: { keys: [], saves: [], legacy: false, dbs: [{ name: db.name, b: payload.length }] },
    sections: [{ id: 'idb', file, entries: 1, bytes: payload.length, crc32: crc32(payload).toString(16).padStart(8, '0'),
      ...(format === 3 ? { db: db.name } : {}) }] };
  return zipSync({ 'manifest.json': Buffer.from(JSON.stringify(manifest)), [file]: payload }, { level: 0 });
}

test('整扫与回退重试识别三个实际图库，预设保留排序并排除两个缓存', async t => {
  const f = fixture(t);
  f.set(order(orderDb, orderDb, orderKey, incoming));
  f.set(cache(fileListDb, 'file list'));
  f.set(cache(imageDb, 'image bytes'));
  const checkScan = (result, collector) => {
    const seen = result.items.filter(x => active.map(idbAddr).includes(x.addr));
    assert.equal(seen.length, 3);
    assert.deepEqual(active.map(name => seen.find(x => x.addr === idbAddr(name)).group), roles);
    assert.ok(seen.every(x => x.collector === collector));
    for (const preset of ['full', 'standard', 'mods']) {
      assert.deepEqual([...selectionOf(preset, seen)], [idbAddr(orderDb)], preset);
    }
  };
  checkScan(await scan(true), 'imagepacks');
  f.failMeasurement();
  const fallback = await scan(true);
  assert.ok(fallback.errors.imagepacks);
  checkScan(fallback, 'other');
  checkScan(await retryCollector('imagepacks'), 'imagepacks');
});

test('同机改名 v3 的四种模式保留布局；排序按数组合并，成功写图库要求重载', async t => {
  const f = fixture(t);
  f.set(order(orderDb, orderDb, orderKey, incoming));
  f.set(cache(fileListDb, 'new list'));
  f.set(cache(imageDb, 'new bytes'));
  const source = await packed(active);
  for (const mode of ['merge', 'missing', 'overwrite', 'clean']) {
    f.set(order(orderDb, orderDb, orderKey, local));
    f.set(oldOrder(['untouched']));
    f.set(cache(fileListDb, 'old list'));
    f.set(cache(imageDb, 'old bytes'));
    f.writes.length = f.reads.length = f.opens.length = f.closes.length = 0;
    const { plan, report } = await restorePackage({ source, mode });
    assert.equal(plan.bundle.manifest.format, 3);
    assert.deepEqual(plan.items.map(x => [x.addr, x.group]), active.map((name, i) => [idbAddr(name), roles[i]]));
    assert.deepEqual(report.failures, [], mode);
    assert.equal(report.needsReload, true, mode);
    const merge = mode === 'merge' || mode === 'missing';
    assert.deepEqual(JSON.parse(f.value(orderDb)), merge ? union : incoming, mode);
    assert.deepEqual(f.reads, merge ? [[orderDb, orderDb]] : [], mode);
    assert.deepEqual(f.opens, merge ? [orderDb] : [], mode);
    assert.deepEqual(f.closes, f.opens, mode);
    const written = mode === 'missing' ? [orderDb] : active;
    assert.deepEqual(f.writes, written.map(name => [name, !merge]), mode);
    assert.equal(f.value(fileListDb), mode === 'missing' ? 'old list' : 'new list', mode);
    assert.equal(f.value(imageDb), mode === 'missing' ? 'old bytes' : 'new bytes', mode);
    assert.deepEqual(JSON.parse(f.value(IMAGE_ORDER_DB)), ['untouched'], mode);
  }
  const { report } = await restorePackage({ source, mode: 'missing', selected: new Set([idbAddr(fileListDb), idbAddr(imageDb)]) });
  assert.equal(report.needsReload, false);
  assert.equal(report.skipped.mods, 2);
});

test('历史默认 v1/v2/v3 仍使用默认物理库；异名布局不自动重定向', async t => {
  const f = fixture(t);
  f.set(order(orderDb, orderDb, orderKey, ['untouched']));
  for (const format of [1, 2, 3]) {
    f.set(oldOrder(local));
    const { plan, report } = await restorePackage({ source: historical(format), mode: 'missing' });
    assert.deepEqual(report.failures, []);
    assert.equal(report.needsReload, true);
    assert.equal(plan.items[0].addr, idbAddr(IMAGE_ORDER_DB));
    assert.equal(plan.items[0].group, roles[0]);
    assert.deepEqual(JSON.parse(f.value(IMAGE_ORDER_DB)), union);
    assert.deepEqual(JSON.parse(f.value(orderDb)), ['untouched']);
  }
  assert.deepEqual(f.reads, Array.from({ length: 3 }, () => [IMAGE_ORDER_DB, IMAGE_ORDER_STORE]));
  assert.deepEqual(f.writes, Array.from({ length: 3 }, () => [IMAGE_ORDER_DB, false]));
});
