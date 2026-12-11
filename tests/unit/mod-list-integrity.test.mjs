import assert from 'node:assert/strict';
import test from 'node:test';
import { load } from '../support/unit.mjs';

const records = new Map();
let exists = true;
const db = {
  objectStoreNames: ['ModLoader_IndexDBLoader'],
  close() {},
  transaction() {
    const tx = { objectStore() { return store; }, abort() { queueMicrotask(() => tx.onabort?.()); } };
    setTimeout(() => tx.oncomplete?.(), 0);
    return tx;
  },
};
const req = result => {
  const request = { result, error: null };
  queueMicrotask(() => request.onsuccess?.());
  return request;
};
const store = {
  get(key) { return req(records.get(key)); },
  getAll() { return req([...records.values()]); },
  getAllKeys() { return req([...records.keys()]); },
  count(key) { return req(records.has(key) ? 1 : 0); },
  openCursor(key) {
    const cursor = records.has(key) ? {
      value: records.get(key),
      delete() { records.delete(key); },
    } : null;
    return req(cursor);
  },
};
globalThis.indexedDB = {
  async databases() { return exists ? [{ name: 'ModLoader_IndexDBLoader' }] : []; },
  open() {
    const request = {};
    queueMicrotask(() => { request.result = db; request.onsuccess?.(); });
    return request;
  },
};

const { readIdbModLists, readIdbMods, writeModList } = await load('store/mods.ts', 'mod-list-integrity');

test('valid empty, absent and corrupt IDB lists remain distinct', async () => {
  records.clear();
  records.set('modDataIndexDBZipList', '[]');
  records.set('modDataIndexDBZipListHidden', '["valid",42]');
  const lists = await readIdbModLists();
  assert.equal(lists.orderPresent, true);
  assert.equal(lists.orderValid, true);
  assert.deepEqual(lists.enabled, []);
  assert.equal(lists.hiddenPresent, true);
  assert.equal(lists.hiddenValid, false);
  assert.deepEqual(lists.hidden, []);
  const full = await readIdbMods();
  assert.equal(full.hiddenPresent, true);
  assert.equal(full.hiddenValid, false);
  records.clear();
  const absent = await readIdbModLists();
  assert.equal(absent.orderPresent, false);
  assert.equal(absent.orderValid, false);
  assert.deepEqual(absent.enabled, []);
});

test('delete only removes a valid present list and preserves corruption', async () => {
  records.clear();
  assert.equal(await writeModList('order', null), false, 'absent key is not a successful deletion');
  records.set('modDataIndexDBZipList', '["a",false]');
  await assert.rejects(writeModList('order', null));
  assert.equal(records.get('modDataIndexDBZipList'), '["a",false]');
  records.set('modDataIndexDBZipList', '["a"]');
  assert.equal(await writeModList('order', null), true);
  assert.equal(records.has('modDataIndexDBZipList'), false);
});

test('unavailable old-host database leaves deletion unknown, not fabricated', async () => {
  exists = false;
  assert.equal(await writeModList('hidden', null), false);
  exists = true;
  delete globalThis.indexedDB;
});
