import assert from 'node:assert/strict';
import test from 'node:test';
import { zipSync } from 'fflate';
import { load } from '../support/unit.mjs';

// One module graph: preview, scan, snapshot selection, export, and tree share the registry.
const api = await load({
  contents: `
    export { inspectPackage, importBundle, deletionsOf } from './src/app/import';
    export { scan } from './src/app/scan';
    export { contextOf } from './src/collect';
    export { publishBootMetas } from './src/collect/bootmetas';
    export { modDataCollector } from './src/collect/moddata';
    export { makeGroupContext } from './src/core/group';
    export { crc32 } from './src/core/crc32';
    export { lsAddr } from './src/core/address';
    export { register, list, ownerOf, selfEntry, resetExternal } from './src/core/mapping';
    export { pack } from './src/pack';
    export { openBundle } from './src/restore/bundle';
    export { snapshotAddrs } from './src/snapshot';
    export { groupTitle, badgesOf } from './src/ui/panel/tree/model';
    export { setLangPref } from './src/ui/i18n';
  `,
}, 'mapping-ownership', { plugins: [{
  name: 'mapping-ownership-fixture',
  setup(build) {
    build.onResolve({ filter: /host[/]game$/ }, () => ({ path: 'game', namespace: 'mapping-fixture' }));
    build.onResolve({ filter: /snapshot[/]auto$/ }, () => ({ path: 'auto', namespace: 'mapping-fixture' }));
    build.onLoad({ filter: /game$/, namespace: 'mapping-fixture' }, () => ({
      contents: 'export const dbName = () => "fixture-game"; export const dbNameReady = () => true; export const waitForDbName = async () => dbName();',
    }));
    build.onLoad({ filter: /auto$/, namespace: 'mapping-fixture' }, () => ({
      contents: 'export const autoSnapshot = input => globalThis.__mappingSnapshot(input);',
    }));
  },
}] });

const SELF_KEY = 'AdvancedBackup:pendingDrop';
const SHARED = 'mapping-fixture.shared';
const FOREIGN = 'mapping-fixture.foreign';
const SPARE = 'mapping-fixture.spare';
const PREFS = 'AdvancedBackup:settings';
const addr = api.lsAddr;
const json = value => new TextEncoder().encode(JSON.stringify(value));
const storage = (data, failWrite = () => false) => ({
  get length() { return data.size; },
  key: i => [...data.keys()][i] ?? null,
  getItem: key => data.get(key) ?? null,
  setItem(key, value) {
    if (failWrite(key)) throw new Error('fixture write refused');
    data.set(key, String(value));
  },
  removeItem: key => data.delete(key),
});

function fixture(label, format = 3) {
  const keys = [SHARED, FOREIGN];
  const payload = json({ items: keys.map(key => ({ a: addr(key), v: 'restored fixture' })) });
  const extras = label === 'bad' ? { 'mapping.json': new TextEncoder().encode('{') }
    : label ? { 'mapping.json': json({ format: 1, entries: [
      { mod: 'Fixture External', label, keys: [{ match: { re: '^mapping-fixture[.]shared$', flags: '' }, badge: label + ' badge' }] },
      { mod: 'AdvancedBackup', label: label + ' self', keys: [FOREIGN] },
    ] }) }
    : {};
  return zipSync({
    ...extras,
    'keys.json': payload,
    'manifest.json': json({
      app: 'AdvancedBackup', format, createdAt: '2026-01-01T00:00:00.000Z', game: 'fixture', mod: '1',
      options: { compression: 'none', skipCompressed: false }, mods: { items: [] }, blobs: [],
      index: { keys: keys.map(key => ({ a: addr(key), b: 16 })), saves: [], legacy: false, dbs: [] },
      sections: [{ id: 'keys', file: 'keys.json', entries: keys.length, bytes: payload.length,
        crc32: api.crc32(payload).toString(16).padStart(8, '0') }],
    }),
  }, { level: 0 });
}

function setup(t, failWrite) {
  api.resetExternal();
  assert.equal(api.register({ mod: 'Fixture External', label: 'Local label', keys: [{ match: SHARED, badge: 'Local badge' }] }), true);
  const data = new Map([[SELF_KEY, '[]'], [SHARED, 'local shared'], [FOREIGN, 'local foreign'], [SPARE, 'local spare'], [PREFS, '{"autoSnapshot":true}']]);
  globalThis.window = { location: { host: 'fixture.invalid' }, localStorage: storage(data, failWrite), sessionStorage: storage(new Map()) };
  globalThis.indexedDB = { databases: async () => [] };
  const snapshots = [];
  globalThis.__mappingSnapshot = ({ scanned }) => {
    snapshots.push(api.snapshotAddrs(scanned.items));
    return { meta: null };
  };
  t.after(() => {
    delete globalThis.window;
    delete globalThis.indexedDB;
    delete globalThis.__mappingSnapshot;
    api.resetExternal();
  });
  return { snapshots, data };
}

function defer() {
  let resolve;
  const promise = new Promise(done => { resolve = done; });
  return { promise, resolve };
}

function item(items, key) {
  return items.find(item => item.addr === addr(key));
}

function labels(item, mapping) {
  return [api.groupTitle(item.group, mapping), api.badgesOf(item, mapping)];
}

test('导出的最小表按界面语言写入内置文案，保留第三方原文', async t => {
  const { data } = setup(t);
  t.after(() => api.setLangPref('auto'));
  const key = 'opt';
  data.set(key, '{}');
  assert.equal(api.register({
    mod: 'Fixture External', label: 'mapOptimization', keys: [{ match: SHARED, badge: 'badgeSettings' }],
  }), true);
  const selected = new Set([addr(key), addr(SHARED)]);
  for (const [lang, label, badge] of [['zh', '原版优化', '设置'], ['en', 'Optimization', 'Settings']]) {
    api.setLangPref(lang);
    const { bytes } = await api.pack(selected, { compression: 'none', skipCompressed: false }, { game: 'fixture', mod: '1' });
    const bundle = await api.openBundle(bytes);
    const mapping = await bundle.readJson('mapping.json');
    assert.equal(mapping.entries.length, 2);
    const builtin = mapping.entries.find(entry => entry.mod === '原版优化');
    assert.equal(builtin.label, label);
    assert.deepEqual(builtin.keys.find(rule => rule.match === key), { match: key, badge });
    const external = mapping.entries.find(entry => entry.mod === 'Fixture External');
    assert.equal(external.label, 'mapOptimization');
    assert.deepEqual(external.keys, [{ match: SHARED, badge: 'badgeSettings' }]);
  }
  assert.equal(api.ownerOf('key', key).label, 'mapOptimization');
});

test('共享地址按首条映射分组，后续映射的已装模组也计入归属', async t => {
  setup(t);
  t.after(() => api.publishBootMetas(new Map()));
  assert.equal(api.register({ mod: 'Shared owner', label: 'Shared owner', keys: [SHARED] }), true);
  api.publishBootMetas(new Map([['shared.zip', { name: 'Shared owner' }]]));
  const context = api.contextOf(new Set(), api.makeGroupContext('fixture.invalid'));
  const { items } = await api.modDataCollector.collect(context);
  const shared = items.filter(entry => entry.addr === addr(SHARED));
  assert.equal(shared.length, 1);
  assert.equal(shared[0].group, 'moddata/Fixture External');
  assert.equal(shared[0].groupSub, 'Shared owner');
  assert.equal(shared[0].flags?.orphan, undefined);
});

test('迟到 A 与先完成 B 各自保留分组、标签和角标', async t => {
  setup(t);
  const gate = defer();
  const entered = defer();
  class SlowBlob extends Blob {
    slice(...args) {
      const chunk = super.slice(...args);
      const read = chunk.arrayBuffer.bind(chunk);
      chunk.arrayBuffer = async () => { entered.resolve(); await gate.promise; return read(); };
      return chunk;
    }
  }
  const localMapping = api.list();
  const previews = [];
  const preview = label => (items, mapping) => {
    const shared = item(items, SHARED);
    if (shared) previews.push([label, labels(shared, mapping)]);
  };
  const a = api.inspectPackage(new SlowBlob([fixture('Package A', 2)]), 'merge', preview('A'));
  let planB;
  try {
    await Promise.race([entered.promise, a]);
    planB = await api.inspectPackage(fixture('Package B'), 'clean', preview('B'));
    assert.strictEqual(api.list(), localMapping);
  } finally {
    gate.resolve();
  }
  const planA = await a;
  assert.deepEqual(previews, [['B', ['Package B', ['Package B badge']]], ['A', ['Package A', ['Package A badge']]]]);
  assert.deepEqual(labels(item(planA.items, SHARED), planA.mapping), ['Package A', ['Package A badge']]);
  assert.deepEqual(labels(item(planB.items, SHARED), planB.mapping), ['Package B', ['Package B badge']]);
  assert.equal(item(planB.items, FOREIGN).group, 'moddata/AdvancedBackup');
  assert.equal(item(planB.local, FOREIGN).group, 'other/fixture.invalid');
  assert.equal(item(planB.local, SELF_KEY).flags.self, true);
  assert.equal(api.selfEntry().source, 'builtin');
  assert.deepEqual(api.deletionsOf(planB, planB.available, true), {});
  assert.deepEqual(api.deletionsOf(planB, planB.available, true, true), { other: 1 });

  const cached = await api.scan();
  assert.deepEqual(labels(item(cached.items, SHARED)), ['Local label', ['Local badge']]);
  assert.equal(item(cached.items, FOREIGN).flags?.self, undefined);
  const addrs = api.snapshotAddrs(cached.items);
  assert.equal(addrs.has(addr(SELF_KEY)), false);
  assert.equal(addrs.has(addr(FOREIGN)), true);

  for (const label of [undefined, 'bad']) {
    const fallback = await api.inspectPackage(fixture(label), 'merge');
    assert.deepEqual(labels(item(fallback.items, SHARED), fallback.mapping), ['Local label', ['Local badge']]);
    assert.equal(item(fallback.items, FOREIGN).group, 'other/fixture.invalid');
  }
  assert.equal(api.register({ mod: 'Fixture External', label: 'New local label', keys: [SHARED] }), true);
  assert.equal(api.ownerOf('key', SHARED).label, 'New local label');
  assert.deepEqual(labels(item(planB.items, SHARED), planB.mapping), ['Package B', ['Package B badge']]);
});

test('失败按本机分类保护镜像，自动快照与立即导出使用本机映射', async t => {
  const { snapshots, data } = setup(t, key => key === FOREIGN);
  const plan = await api.inspectPackage(fixture('Package B'), 'clean');
  const result = await api.importBundle({
    bundle: plan.bundle, mode: 'clean', selected: plan.available,
    deleteUnclassified: true,
    async confirmDeletions(counts) { assert.deepEqual(counts, { other: 1 }); return true; },
  });
  assert.deepEqual(result.failures.map(({ category, item }) => [category, item]), [['other', addr(FOREIGN)]]);
  assert.equal(result.deleted, 0);
  assert.equal(data.get(SPARE), 'local spare');
  assert.equal(data.get(SELF_KEY), '[]');
  assert.equal(data.get(SHARED), 'restored fixture');
  assert.deepEqual(snapshots.map(set => [set.has(addr(SELF_KEY)), set.has(addr(PREFS)), set.has(addr(FOREIGN))]), [[false, false, true]]);

  const { bytes } = await api.pack(new Set([addr(SHARED), addr(FOREIGN)]), { compression: 'none', skipCompressed: false }, { game: 'fixture', mod: '1' });
  const exported = await api.openBundle(bytes);
  const mapping = await exported.readJson('mapping.json');
  assert.deepEqual(mapping.entries.map(({ mod, label }) => [mod, label]), [['Fixture External', 'Local label']]);
});
