import assert from 'node:assert/strict';
import test from 'node:test';
import { zipSync } from 'fflate';
import { load } from '../support/unit.mjs';

const entry = {
  contents: `
    export { useGameDb } from './src/store/db-identity';
    export { listAddrs, writeAddr, removeAddr } from './src/store/address';
    export { mirrorCandidates } from './src/restore/plan/mirror';
    export { restorePackage } from './src/restore';
    export { modDataCollector } from './src/collect/moddata';
    export { makeGroupContext } from './src/core/group';
    export { register } from './src/core/mapping';
    export { idbAddr, saveAddr, modAddr } from './src/core/address';
    export { crc32 } from './src/core/crc32';
  `,
};
const api = await load(entry, 'host-db-protection', { plugins: [{
  name: 'host-db-dump-stub',
  setup(build) {
    build.onResolve({ filter: /idb[/]dump$/ }, () => ({ path: 'dump', namespace: 'test-db' }));
    build.onLoad({ filter: /^dump$/, namespace: 'test-db' }, () => ({ contents: `
      export const measureDatabase = async name => { globalThis.__c1.measured.push(name); return { bytes: 1, count: 1, complete: true, stores: [] }; };
      export const writeDatabase = async (dump, options) => {
        globalThis.__c1.writes.push([dump.name, options.recreate]);
        return { records: 1, cleared: options.recreate };
      };
    ` }));
  },
}] });

const game = 'custom/game:value';
const loader = 'custom/loader';
const ordinary = 'degrees-of-lewdity';
const dump = name => ({ name, version: 1, stores: [{ name: 's', records: [{ key: 1, value: 'fixture' }] }] });
const json = value => new TextEncoder().encode(JSON.stringify(value));
const item = (addr, kind, group = 'other') => ({ addr, kind, group });
const order = { orderPresent: false, hiddenPresent: false, enabled: [], hidden: [] };
function setup(t) {
  const opens = [];
  globalThis.document = {};
  globalThis.__c1 = { measured: [], writes: [] };
  globalThis.window = { modUtils: { getModLoader: () => ({ getIndexDBLoader: () => ({ constructor: { dbName: loader } }) }) } };
  globalThis.indexedDB = {
    databases: async () => [game, loader, ordinary].map(name => ({ name, version: 1 })),
    open(name) { opens.push(name); throw Error('unexpected open'); },
  };
  api.useGameDb(game);
  t.after(() => { for (const key of ['window', 'document', 'indexedDB', '__c1']) delete globalThis[key]; });
  return { opens, ...globalThis.__c1 };
}

function bundle(name, format) {
  const legacy = format < 3;
  const file = legacy ? 'idb.json' : 'idb/fixture.json';
  const payload = json(legacy ? { dbs: [dump(name)] } : dump(name));
  const manifest = {
    app: 'AdvancedBackup', format, createdAt: '2026-01-01T00:00:00.000Z', game: 'test', mod: '1',
    options: { compression: 'none', skipCompressed: false }, mods: { items: [] }, blobs: [],
    index: { keys: [], saves: [], legacy: false, dbs: [{ name, b: 1, n: 1 }] },
    sections: [{ id: 'idb', file, entries: 1, bytes: payload.length,
      crc32: api.crc32(payload).toString(16).padStart(8, '0'), ...(legacy ? {} : { db: name }) }],
  };
  return zipSync({ 'manifest.json': json(manifest), [file]: payload }, { level: 0 });
}

test('本机映射不能把动态宿主库变成整库条目，槽位和模组仍参与各自的范围', async t => {
  const { measured } = setup(t);
  api.register([{ mod: 'Fixture', label: 'Fixture', dbs: [game, loader, ordinary] }]);
  const ctx = { bootMetas: [], storageKeys: () => [], claimed: new Set(), group: api.makeGroupContext('https://fixture.invalid') };
  assert.deepEqual((await api.modDataCollector.collect(ctx)).items.map(x => x.addr), [api.idbAddr(ordinary)]);
  assert.deepEqual(measured, [ordinary]);
  const addrs = await api.listAddrs({ completed: new Set(['saves']), storageKeys: () => [],
    modNames: async () => ({ idb: ['addon'], local: [] }), modLists: async () => order });
  assert.deepEqual(addrs.map(x => x.addr), [api.idbAddr(ordinary), api.modAddr('addon')]);
  const save = item(api.saveAddr(2), 'save', 'saves/manual');
  const mod = item(api.modAddr('addon'), 'mod', 'mods/external');
  const local = [save, mod, item('idb:custom%2fgame%3avalue', 'idb'), item(api.idbAddr(loader), 'idb'), item(api.idbAddr(ordinary), 'idb')];
  assert.deepEqual(api.mirrorCandidates(local, new Set([save.addr, mod.addr]), false, 'all').map(x => x.addr), [api.idbAddr(ordinary)]);
});

test('v1–v3 四模式均在确认和写入前拒绝整库别名，且不保留无关默认名', async t => {
  const { writes, opens } = setup(t);
  indexedDB.databases = async () => [{ name: ordinary, version: 1 }];
  let confirmed = 0;
  for (const mode of ['merge', 'overwrite', 'missing', 'clean']) {
    for (const format of [1, 2, 3]) {
      for (const name of [game, loader]) {
        await assert.rejects(api.restorePackage({ source: bundle(name, format), mode,
          onBeforeWrite: async () => { confirmed++; } }), { id: 'hostDbReserved' });
      }
    }
    // 普通同名库在宿主改名后仍可恢复，补缺遇到已有库则跳过。
    const result = await api.restorePackage({ source: bundle(ordinary, 3), mode });
    assert.equal(result.report.failures.length, 0);
  }
  assert.equal(confirmed, 0);
  assert.deepEqual(writes, [[ordinary, false], [ordinary, true], [ordinary, true]]);
  assert.deepEqual(opens, []);
});

test('存储边界再次检查规范化库名、负载身份及宿主身份未就绪', async t => {
  const { opens, writes } = setup(t);
  await assert.rejects(api.writeAddr('idb:custom%2fgame%3avalue', { form: 'db', value: dump(game) }), { id: 'hostDbReserved' });
  assert.equal((await api.removeAddr('idb:custom%2fgame%3avalue')).error.id, 'hostDbReserved');
  await assert.rejects(api.writeAddr(api.idbAddr(ordinary), { form: 'db', value: dump(game) }), { id: 'addrMismatch' });
  api.useGameDb(undefined);
  assert.equal((await api.removeAddr(api.idbAddr(ordinary))).error.id, 'hostDbUnknown');
  assert.equal((await api.removeAddr(api.saveAddr(1))).error.id, 'dbNameUnknown');
  api.useGameDb(game);
  delete window.modUtils;
  await assert.rejects(api.writeAddr(api.idbAddr(ordinary), { form: 'db', value: dump(ordinary) }), { id: 'hostDbUnknown' });
  assert.deepEqual(opens, []);
  assert.deepEqual(writes, []);
});
