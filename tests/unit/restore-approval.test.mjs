import assert from 'node:assert/strict';
import test from 'node:test';
import { zipSync } from 'fflate';
import { load } from '../support/unit.mjs';

const { inspectPackage, importBundle, importPackage, deletionsOf } = await load('app/import.ts', 'restore-approval', {
  plugins: [{
    name: 'restore-approval-stubs',
    setup(build) {
      const stubs = new Map([
        ['host/game', 'export function dbName() { return "test"; } export function dbNameReady() { return true; } export async function waitForDbName() { return "test"; }'],
        ['./scan', 'export function scan(force) { return globalThis.__approval.scan(force); }'],
        ['snapshot/auto', 'export function autoSnapshot(input) { return globalThis.__approval.snapshot(input); }'],
        ['store/prefs', 'export function readPrefs() { return { restoreMode: "clean", keepSelf: true, autoSnapshot: true }; }'],
      ]);
      for (const [name, contents] of stubs) {
        build.onResolve({ filter: new RegExp(name.replace('.', '[.]') + '$') }, () => ({ path: name, namespace: 'approval' }));
        build.onLoad({ filter: new RegExp('^' + name.replace('.', '[.]') + '$'), namespace: 'approval' }, () => ({ contents }));
      }
    },
  }],
});
const { crc32 } = await load('core/crc32.ts', 'restore-approval-crc');
const json = value => new TextEncoder().encode(JSON.stringify(value));
const incoming = 'approval-fixture-incoming';
const oldKey = 'approval-fixture-old';
const newKey = 'approval-fixture-new';
const keySection = { items: [{ a: 'ls:' + incoming, v: 'saved' }] };

function fixture({ format = 3, sections = [['keys', 'keys.json', keySection, 1]], extras = {}, index } = {}) {
  const files = Object.fromEntries(Object.entries(extras).map(([file, value]) => [file, json(value)]));
  const manifest = {
    app: 'AdvancedBackup', format, createdAt: '2026-01-01T00:00:00.000Z', game: 'test', mod: '1',
    options: { compression: 'none', skipCompressed: false }, mods: { items: [] }, blobs: [],
    index: { keys: [{ a: 'ls:' + incoming, b: 5 }], saves: [], legacy: false, dbs: [], ...index },
    sections: sections.map(([id, file, value, entries, meta]) => {
      const bytes = files[file] = json(value);
      return { id, file, entries, bytes: bytes.length, crc32: crc32(bytes).toString(16).padStart(8, '0'), ...meta };
    }),
  };
  return zipSync({ ...files, 'manifest.json': json(manifest) }, { level: 0 });
}

function setup(t, initial = [[incoming, 'current']]) {
  const data = new Map(initial);
  const calls = [];
  let scans = 0;
  const localStorage = {
    get length() { return data.size; },
    key: index => [...data.keys()][index] ?? null,
    getItem: key => data.get(key) ?? null,
    setItem: (key, value) => { calls.push(['write', key]); data.set(key, String(value)); },
    removeItem: key => { calls.push(['remove', key]); data.delete(key); },
  };
  globalThis.window = { localStorage };
  globalThis.indexedDB = { databases: async () => [] };
  globalThis.__approval = {
    async scan(force) {
      assert.equal(force, true);
      scans++;
      return { items: [...data.keys()].map(key => ({ addr: 'ls:' + key, kind: 'ls', group: 'other' })), errors: {} };
    },
    async snapshot({ scanned, onProgress }) {
      calls.push(['snapshot', ...scanned.items.map(item => item.addr)]);
      onProgress?.({ phase: 'assemble', ratio: 0.5, detail: { unit: 'bytes', done: 10, total: 20 } });
      return { meta: null };
    },
  };
  t.after(() => {
    delete globalThis.window;
    delete globalThis.indexedDB;
    delete globalThis.__approval;
  });
  return { data, calls, scans: () => scans };
}

test('选包后新增其他键：用执行扫描确认，取消不建快照、不写入，也不删除', async t => {
  const { data, calls, scans } = setup(t);
  const idb = ['idb', 'idb.json', { dbs: [] }, 0];
  const plan = await inspectPackage(fixture({ format: 2, sections: [['keys', 'keys.json', keySection, 1], idb] }), 'clean');
  const legacyBytes = await plan.bundle.read('idb.json');
  assert.equal(await plan.bundle.read('idb.json'), legacyBytes, '旧式分区在一次恢复内复用字节');
  const read = plan.bundle.read;
  const readJson = plan.bundle.readJson;
  const sectionReads = [];
  plan.bundle.read = path => { sectionReads.push(path); return read(path); };
  plan.bundle.readJson = path => { sectionReads.push(path); return readJson(path); };
  assert.deepEqual(deletionsOf(plan, plan.available, true), {});
  data.set(oldKey, 'new since preview');
  await assert.rejects(importBundle({
    bundle: plan.bundle, mode: 'clean', selected: plan.available,
    deleteUnclassified: true,
    async confirmDeletions(counts) {
      assert.deepEqual(counts, { other: 1 });
      assert.deepEqual(calls, []);
      calls.push(['confirm']);
      return false;
    },
  }), { name: 'AbortError' });
  assert.equal(scans(), 2);
  assert.deepEqual(sectionReads, [], '拒绝删除后不读取分区载荷');
  assert.notEqual(await plan.bundle.read('idb.json'), legacyBytes, '取消后预览包不再持有旧式整库缓存');
  assert.deepEqual(calls, [['confirm']]);
  assert.deepEqual([...data], [[incoming, 'current'], [oldKey, 'new since preview']]);
});

test('确认后同数量换地址：不会删除未经确认的新地址', async t => {
  const { data, calls, scans } = setup(t, [[incoming, 'current'], [oldKey, 'original']]);
  const plan = await inspectPackage(fixture(), 'clean');
  const progress = [];
  const result = await importBundle({
    bundle: plan.bundle, mode: 'clean', selected: plan.available,
    deleteUnclassified: true,
    onProgress: info => progress.push(info),
    async confirmDeletions(counts) {
      assert.deepEqual(counts, { other: 1 });
      assert.deepEqual(calls, []);
      calls.push(['confirm']);
      data.delete(oldKey);
      data.set(newKey, 'untouched');
      return true;
    },
  });
  assert.equal(scans(), 2, '确认后不采用另一份扫描');
  assert.deepEqual(calls, [['confirm'], ['snapshot', 'ls:' + incoming, 'ls:' + oldKey], ['write', incoming]]);
  assert.equal(result.applied, 1);
  assert.equal(result.deleted, 0);
  assert.equal(data.get(newKey), 'untouched');
  assert.equal(data.get(incoming), 'saved');
  const phases = ['confirm', 'unpack', 'snapshot', 'validate', 'apply', 'remove'];
  const boundaries = phases.map(phase => progress.findIndex(info => info.phase === phase));
  assert.ok(boundaries.every((index, pos) => index >= 0 && (pos === 0 || index > boundaries[pos - 1])));
  assert.ok(progress.some(info => info.context === 'snapshot' && info.detail?.done === 10));
  assert.ok(progress.every((info, index) => index === 0 || info.ratio >= progress[index - 1].ratio));
  assert.equal(progress.at(-1).ratio, 1);
});

test('干净恢复默认保护未分类数据，明确勾选后才列入预告、确认和删除', async t => {
  const { data } = setup(t, [[incoming, 'current'], [oldKey, 'local only']]);
  const plan = await inspectPackage(fixture(), 'clean');
  assert.deepEqual(deletionsOf(plan, plan.available, true), {});
  assert.deepEqual(deletionsOf(plan, plan.available, true, true), { other: 1 });
  const preserved = await importBundle({
    bundle: plan.bundle, mode: 'clean', selected: plan.available,
    confirmDeletions() { assert.fail('未勾选时不应确认删除未分类数据'); },
  });
  assert.equal(preserved.deleted, 0);
  assert.equal(data.get(oldKey), 'local only');
  assert.equal(data.get(incoming), 'saved');
  const removed = await importBundle({
    bundle: plan.bundle, mode: 'clean', selected: plan.available,
    deleteUnclassified: true,
    async confirmDeletions(counts) { assert.deepEqual(counts, { other: 1 }); return true; },
  });
  assert.equal(removed.deleted, 1);
  assert.equal(data.has(oldKey), false);
});

test('未登记分区不读；同一包的模组列表只读一次，null 和 [] 各保留含义', async t => {
  setup(t);
  const extras = { 'keys.json': { invalid: true }, 'saves.json': { invalid: true }, 'idb.json': { invalid: true }, 'mods.json': { invalid: true } };
  for (const format of [1, 2, 3]) {
    const plan = await inspectPackage(fixture({ format, sections: [], index: { keys: [] }, extras }), 'clean');
    assert.equal(plan.available.size, 0);
    assert.deepEqual(await plan.loadSections(), {});
  }
  const plan = await inspectPackage(fixture({ sections: [['mods', 'mods.json', { order: [], hidden: null }, 1]], index: { keys: [] } }), 'clean');
  assert.deepEqual([...plan.available], ['modlist:order']);
  const read = plan.bundle.readJson;
  plan.bundle.readJson = path => {
    assert.notEqual(path, 'mods.json', '写入准备不得再读已经检查的列表');
    return read(path);
  };
  assert.deepEqual((await plan.loadSections()).mods, { order: [], hidden: null });
  await importBundle({ bundle: plan.bundle, mode: 'merge', selected: [] });
});

test('分区路径、重复声明与错误字段都在快照或写入之前拒绝', async t => {
  const { calls } = setup(t, [[incoming, 'current'], [oldKey, 'original']]);
  const badSections = [
    [['keys', 'alternate.json', keySection, 1]],
    [['keys', 'keys.json', keySection, 1], ['keys', 'keys.json', keySection, 1]],
    [['keys', 'keys.json', { items: [{ a: {}, v: 'saved' }] }, 1]],
    [['keys', 'keys.json', { items: [{ a: 'ls:' + incoming, v: {} }] }, 1]],
    [['keys', 'keys.json', { items: {'0': keySection.items[0]} }, 1]],
    [['mods', 'mods.json', { order: [1], hidden: null }, 1]],
    [['mods', 'mods.json', { order: [], hidden: ['ok', {}] }, 2]],
    [['mods', 'mods.json', { order: [] }, 1]],
    [['saves', 'saves.json', { saves: [], details: [], legacy: { saves: [], details: null } }, 1]],
    [['idb', 'idb.json', { dbs: [] }, 1, { db: 'declared' }]],
    [['idb', 'idb/one.json', {}, 1, { db: 'same' }], ['idb', 'idb/two.json', {}, 1, { db: 'same' }]],
    [['idb', 'idb/same.json', {}, 1, { db: 'one' }], ['idb', 'idb/same.json', {}, 1, { db: 'two' }]],
  ];
  for (const sections of badSections) {
    const keys = sections.some(([id]) => id === 'keys') ? undefined : [];
    const source = fixture({ sections, extras: { 'keys.json': keySection }, ...(keys ? { index: { keys } } : {}) });
    await assert.rejects(importPackage({ source, mode: 'clean' }), error => error.id === 'bundleSectionShape');
  }
  const source = fixture({ format: 2, sections: [['idb', 'idb.json', { dbs: {} }, 0]], index: { keys: [] } });
  await assert.rejects(importPackage({ source, mode: 'clean' }), error => error.id === 'bundleSectionShape');
  assert.deepEqual(calls, []);
});
