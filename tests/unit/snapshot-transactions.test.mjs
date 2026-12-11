// 快照元数据更新与删除：abort-only 事务必须结束 Promise 并关闭连接
import assert from 'node:assert/strict';
import test from 'node:test';
import { load } from '../support/unit.mjs';

const { renameStoredSnapshot, deleteSnapshot } = await load('store/snapshots.ts', 'snapshot-transactions-real-idb');

const transactions = [];
const databases = [];
globalThis.indexedDB = {
  open() {
    const request = {};
    const db = {
      closed: 0,
      close() { this.closed++; },
      transaction() {
        const tx = { error: null, onabort: null, oncomplete: null, onerror: null };
        tx.objectStore = () => ({ get: () => ({}), getKey: () => ({}), put() {}, delete() {} });
        tx.abort = () => { tx.onabort?.(); };
        transactions.push(tx);
        return tx;
      },
    };
    databases.push(db);
    queueMicrotask(() => { request.result = db; request.onsuccess?.(); });
    return request;
  },
};

test('元数据更新与快照删除在事务 abort 后拒绝并关闭连接', async t => {
  t.after(() => { delete globalThis.indexedDB; });
  const update = renameStoredSnapshot(1, 'fixture-rename');
  while (transactions.length < 1) await new Promise(setImmediate);
  transactions[0].abort();
  await assert.rejects(update, error => error.id === 'snapshotMetaFailed');

  const removal = deleteSnapshot(1);
  while (transactions.length < 2) await new Promise(setImmediate);
  transactions[1].abort();
  await assert.rejects(removal, error => error.id === 'snapshotDeleteFailed');
  assert.deepEqual(databases.map(db => db.closed), [1, 1]);
});
