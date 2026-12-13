import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { bundle } from '../support/bundle.mjs';

let server;
let browser;
let origin;

before(async () => {
  const fixture = await bundle({
    entryPoints: [fileURLToPath(new URL('./storage.fixture.mjs', import.meta.url))],
    format: 'esm',
  });
  server = createServer((request, response) => {
    if (request.url === '/storage.mjs') {
      response.writeHead(200, { 'Content-Type': 'text/javascript; charset=utf-8' }).end(fixture);
    } else if (request.url === '/') {
      response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }).end('<!doctype html><title>Storage tests</title>');
    } else {
      response.writeHead(404).end();
    }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  origin = `http://127.0.0.1:${server.address().port}`;
  browser = await chromium.launch({ channel: process.env.ADVBK_CHROMIUM_CHANNEL || undefined });
});

after(async () => {
  try {
    await browser?.close();
  } finally {
    if (server?.listening) {
      await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    }
  }
});

function storageTest(name, run) {
  test(name, { timeout: 30_000 }, async t => {
    const page = await browser.newPage();
    t.after(() => page.close());
    await page.goto(origin);
    await run(page);
  });
}

function store(name, keyPath, records, indexes = []) {
  return { name, keyPath, records, indexes, autoIncrement: false };
}

storageTest('覆盖恢复的复合主键错配会回滚全部仓的清空和写入', async page => {
  const name = 'compound-keys';
  const original = {
    name,
    version: 5,
    stores: [
      store('compounds', ['group', 'id'], [
        { key: ['old', 1], value: { group: 'old', id: 1 } },
      ]),
      store('unselected', null, [{ key: 'local', value: '原有记录' }]),
    ],
  };
  const invalid = {
    name,
    version: 5,
    stores: [
      store('compounds', ['group', 'id'], [
        { key: ['new', 1], value: { group: 'new', id: 1 } },
        { key: ['new', 2], value: { group: 'new', id: 3 } },
      ]),
    ],
  };

  const result = await page.evaluate(async ({ original, invalid }) => {
    const { seedDatabase, overwriteDatabase, databaseState } = await import('/storage.mjs');
    await seedDatabase(original);
    const before = await databaseState(original.name);
    const write = await overwriteDatabase(invalid);
    return { write, before, after: await databaseState(original.name) };
  }, { original, invalid });

  assert.deepEqual(result.write, { error: 'dbRecordKeyMismatch' });
  assert.deepEqual(result.after, result.before);
});

storageTest('新库首批记录违反唯一索引时不留下空库，修正后按包内版本建库', async page => {
  const name = 'unique-index';
  const first = { key: ['a', 1], value: { group: 'a', id: 1, tag: 'same' } };
  const duplicate = { key: ['a', 2], value: { group: 'a', id: 2, tag: 'same' } };
  const corrected = { ...duplicate, value: { ...duplicate.value, tag: 'different' } };
  const uniqueTag = { name: 'by-tag', keyPath: 'tag', unique: true, multiEntry: false };
  const invalid = {
    name,
    version: 2,
    stores: [store('records', ['group', 'id'], [first, duplicate], [uniqueTag])],
  };
  const valid = {
    name,
    version: 3,
    stores: [store('records', ['group', 'id'], [first, corrected], [uniqueTag])],
  };

  const result = await page.evaluate(async ({ invalid, valid }) => {
    const { overwriteDatabase, databaseState } = await import('/storage.mjs');
    const failed = await overwriteDatabase(invalid);
    const afterFailure = await databaseState(invalid.name);
    const retry = await overwriteDatabase(valid);
    return { failed, afterFailure, retry, restored: await databaseState(valid.name) };
  }, { invalid, valid });

  assert.ok(result.failed.error, '唯一索引冲突应导致写入失败');
  assert.equal(result.afterFailure, null);
  assert.deepEqual(result.retry, { outcome: { records: 2, cleared: true } });
  assert.deepEqual(result.restored, {
    version: 3,
    stores: [{
      name: 'records',
      keyPath: ['group', 'id'],
      indexes: [uniqueTag],
      keys: [first.key, corrected.key],
      values: [first.value, corrected.value],
    }],
  });
});

storageTest('普通库的备份含缺失仓时保留本机全部记录与版本', async page => {
  const existing = store('present', null, [{ key: 'local', value: '旧记录' }]);
  const incoming = store('present', null, [{ key: 'incoming', value: '新记录' }]);
  const name = 'regular';
  const original = { name, version: 2, stores: [existing] };
  const invalid = { name, version: 4, stores: [incoming, store('missing', null, [])] };

  const result = await page.evaluate(async ({ original, invalid }) => {
    const { seedDatabase, overwriteDatabase, databaseState } = await import('/storage.mjs');
    await seedDatabase(original);
    const write = await overwriteDatabase(invalid);
    return { write, restored: await databaseState(original.name) };
  }, { original, invalid });

  assert.deepEqual(result, {
    write: { error: 'dbSchemaMismatch' },
    restored: {
      version: 2,
      stores: [{ name: 'present', keyPath: null, indexes: [], keys: ['local'], values: ['旧记录'] }],
    },
  });
});

storageTest('由模组管理的数据库仅覆盖兼容的现有仓', async page => {
  const name = 'maplebirch';
  const original = {
    name,
    version: 2,
    stores: [
      store('kept', null, [{ key: 'local', value: '仍需保留' }]),
      store('shared', null, [{ key: 'local', value: '将被覆盖' }]),
    ],
  };
  const missingIndex = { name: 'by-tag', keyPath: 'tag', unique: false, multiEntry: false };
  const dump = {
    name,
    version: 3,
    stores: [
      store('missing', null, []),
      store('kept', 'id', [{ key: 'package', value: { id: 'package' } }]),
      store('shared', null, [{ key: 'package', value: { tag: '已恢复' } }], [missingIndex]),
    ],
  };

  const result = await page.evaluate(async ({ original, dump }) => {
    const { seedDatabase, overwriteDatabase, databaseState } = await import('/storage.mjs');
    const absent = await overwriteDatabase(dump);
    const before = await databaseState(original.name);
    await seedDatabase(original);
    const write = await overwriteDatabase(dump);
    return { absent, before, write, restored: await databaseState(original.name) };
  }, { original, dump });

  assert.deepEqual(result.absent, { outcome: { records: 0, cleared: false, skipped: true } });
  assert.equal(result.before, null);
  assert.deepEqual(result.write, { outcome: { records: 1, cleared: true } });
  assert.deepEqual(result.restored, {
    version: 2,
    stores: [
      { name: 'kept', keyPath: null, indexes: [], keys: ['local'], values: ['仍需保留'] },
      { name: 'shared', keyPath: null, indexes: [], keys: ['package'], values: [{ tag: '已恢复' }] },
    ],
  });
});

storageTest('清除 Thalia 模组列表时保留内置成员', async page => {
  const layout = {
    dbName: 'renamed-thalia', storeName: 'mods', prefix: 'package',
    list: 'enabled', hidden: 'disabled', readonly: 'builtins',
  };
  const original = { name: layout.dbName, version: 1, stores: [store(layout.storeName, null, [
    { key: layout.list, value: '["builtin-on","normal-on"]' },
    { key: layout.hidden, value: '["normal-off","builtin-off"]' },
    { key: layout.readonly, value: '["builtin-on","builtin-off"]' },
  ])] };
  const result = await page.evaluate(async ({ original, layout }) => {
    const { seedDatabase, writeModList, databaseState } = await import('/storage.mjs');
    await seedDatabase(original);
    const host = { K: layout, getModData() {}, loadReadonlyModList() {} };
    window.modUtils = { getModLoader: () => ({ getIndexDBLoader: () => ({ constructor: host }) }) };
    const changes = [await writeModList('order', null), await writeModList('hidden', null)];
    const { stores: [stored] } = await databaseState(layout.dbName);
    const lists = Object.fromEntries(stored.keys.map((key, index) => [key, JSON.parse(stored.values[index])]));
    return { changes, lists, unchanged: await writeModList('hidden', null) };
  }, { original, layout });
  assert.deepEqual(result, {
    changes: [true, true], unchanged: false,
    lists: { builtins: ['builtin-on', 'builtin-off'], disabled: ['builtin-off'], enabled: ['builtin-on'] },
  });
});

storageTest('补缺不会写入枚举后才出现的同版本库', async page => {
  const original = { name: 'late', version: 1, stores: [store('s', null, [{ key: 1, value: 'local' }])] };
  const result = await page.evaluate(async original => {
    const { seedDatabase, writeDatabase, databaseState } = await import('/storage.mjs');
    await seedDatabase(original);
    const before = await databaseState(original.name);
    original.stores[0].records[0].value = 'incoming';
    const normal = await writeDatabase(original, { createOnly: true });
    indexedDB.databases = async () => [];
    let race;
    try { race = await writeDatabase(original, { createOnly: true }); }
    finally { delete indexedDB.databases; }
    return { normal, race, before, after: await databaseState(original.name) };
  }, original);
  assert.deepEqual(result.normal, { records: 0, cleared: false, skipped: true });
  assert.deepEqual(result.race, result.normal);
  assert.deepEqual(result.after, result.before);
});

storageTest('整库预检按浏览器主键语义拒绝等值复合键、日期和二进制键', async page => {
  const results = await page.evaluate(async () => {
    const { useGameDb, applyPlan, databaseState } = await import('/storage.mjs');
    useGameDb('game');
    window.modUtils = { version: '2.20.0' };
    const date = { '$ab:date': '2026-12-13T00:00:00Z' };
    const binary = { '$ab:buffer': true, '$ab:blob': 'data/key' };
    const outcomes = [];
    for (const keys of [[[1], [2], [1]], [date, date], [binary, binary], [null], [0, { '$ab:num': '-0' }], [1, '1', date, binary, [1]]]) {
      const records = keys.map((key, value) => ({ key, value }));
      const db = { name: 'probe', version: 1, stores: [{ name: 's', records }] };
      const bundle = {
        manifest: {
          format: 3, options: { compression: 'none' },
          sections: [{ id: 'idb', db: 'probe', file: 'db.json', records: records.length }],
          blobs: [{ file: 'data/key', bytes: 1 }],
          index: { keys: [], saves: [], legacy: false, dbs: [{ name: 'probe' }] },
        },
        has: () => true,
        read: async () => new Uint8Array([1]),
        readJson: async () => structuredClone(db),
      };
      const plan = { bundle, mode: 'overwrite', warnings: [], sections: {}, loadSections: async () => ({}),
        items: [{ kind: 'idb', addr: 'idb:probe', group: 'other' }], local: [], protected: new Set() };
      let snapshots = 0;
      const result = await applyPlan({ plan, selected: new Set(['idb:probe']), onBeforeWrite: async () => { snapshots++; } })
        .then(report => report.failures.length ? 'failed' : 'ok', error => error.id);
      outcomes.push([result, snapshots, (await databaseState('probe'))?.stores[0].keys.length ?? 0]);
    }
    return outcomes;
  });
  assert.deepEqual(results, [...Array(5).fill(['dbRecordKeyMismatch', 0, 0]), ['ok', 1, 5]]);
});
