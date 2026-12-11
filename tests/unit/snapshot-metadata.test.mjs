// 合成快照夹具：IDB 事件/事务在内存中执行，不读取浏览器或用户数据。
import assert from 'node:assert/strict';
import test from 'node:test';
import { load, item } from '../support/unit.mjs';

const { putSnapshot, getSnapshotMeta } = await load('store/snapshots.ts', 'snapshot-metadata-store');
const { createSnapshot, loadSnapshot, renameSnapshot, deleteSnapshotById } = await load('snapshot/index.ts', 'snapshot-metadata-api', {
  plugins: [{
    name: 'synthetic-snapshot-pack',
    setup(build) {
      const mocks = {
        '../pack': 'export async function packBlob() { return globalThis.snapshotFixture.pack; }',
        '../restore/bundle': 'export async function openBundle(payload) { return globalThis.snapshotFixture.openBundle(payload); }',
        '../host/env': 'export async function storageEstimate() { return null; }',
      };
      build.onResolve({ filter: /^\.\.\/(pack|restore\/bundle|host\/env)$/ }, ({ path }) => ({ path, namespace: 'snap-fixture' }));
      build.onLoad({ filter: /.*/, namespace: 'snap-fixture' }, ({ path }) => ({ contents: mocks[path], loader: 'js' }));
    },
  }],
});

const manifest = { format: 3, game: 'fixture', mod: 'fixture', sections: [{ id: 'ls', entries: 1 }] };
const originalMeta = {
  kind: 'manual', createdAt: '2026-01-01T00:00:00Z', label: '原名称',
  bytes: 0, entries: 0, scope: [], format: 1, gameVersion: 'old', modVersion: 'old',
};

function fixture(t) {
  const api = {
    meta: new Map(), payload: new Map(), transactions: [], closes: 0, reads: 0,
    pack: { manifest, size: 3, blob: new Blob(['old']) },
    openBundle: async () => ({ manifest }),
  };
  globalThis.snapshotFixture = api;
  // FIFO 串行启动，事务中的写入暂存至 complete；abort 丢弃整次修改。
  let nextId = 1;
  const queue = [];
  let busy = false;
  const start = () => {
    if (busy || !queue.length) return;
    busy = true;
    queue.shift()();
  };
  const db = {
    close() { api.closes++; },
    transaction(names, mode) {
      const stores = Array.isArray(names) ? names : [names];
      const info = { stores, mode, requests: [], state: 'pending' };
      api.transactions.push(info);
      const operations = [];
      let rows, ended = false, generated;
      const end = (ok) => {
        if (ended) return;
        ended = true;
        info.state = ok ? 'committed' : 'aborted';
        if (ok && mode === 'readwrite') {
          for (const name of stores) api[name] = rows[name];
          nextId = generated;
        }
        if (ok) tx.oncomplete?.(); else tx.onabort?.();
        busy = false;
        queueMicrotask(start);
      };
      const enqueue = (name, method, op, asyncError) => {
        assert.ok(stores.includes(name), name);
        info.requests.push([name, method]);
        const request = {};
        operations.push(() => {
          if (asyncError) {
            request.error = tx.error = asyncError;
            request.onerror?.();
            end(false);
            return;
          }
          request.result = op(rows[name]);
          request.onsuccess?.();
        });
        return request;
      };
      const tx = {
        abort: () => queueMicrotask(() => end(false)),
        objectStore: name => ({
          get: id => enqueue(name, 'get', rows => structuredClone(rows.get(id))),
          getKey: id => enqueue(name, 'getKey', rows => rows.has(id) ? id : undefined),
          add(value) {
            const asyncError = name === 'meta' ? api.onAdd?.(value, tx) : undefined;
            return enqueue(name, 'add', rows => {
              const id = value.id ?? generated++;
              assert.ok(!rows.has(id));
              rows.set(id, structuredClone({ ...value, id }));
              return id;
            }, asyncError);
          },
          put(value) {
            const asyncError = name === 'payload' ? api.onPayload?.(value.blob, tx) : undefined;
            return enqueue(name, 'put', rows => rows.set(value.id, structuredClone(value)), asyncError);
          },
          delete: id => enqueue(name, 'delete', rows => rows.delete(id)),
        }),
      };
      const step = () => {
        if (ended) return;
        const op = operations.shift();
        if (!op) return end(true);
        op();
        queueMicrotask(step);
      };
      queue.push(() => {
        rows = Object.fromEntries(stores.map(name => [name, new Map(api[name])]));
        generated = nextId;
        step();
      });
      queueMicrotask(start);
      return tx;
    },
  };
  globalThis.indexedDB = { open: () => {
    const request = { result: db };
    queueMicrotask(() => { api.onOpen?.(); request.onsuccess(); });
    return request;
  } };
  t.after(() => {
    delete globalThis.indexedDB;
    delete globalThis.snapshotFixture;
  });
  return api;
}

function countedBlob(api, hook) {
  const blob = new Blob(['old']);
  blob.arrayBuffer = async () => {
    api.reads++;
    assert.equal(api.transactions[0].state, 'aborted');
    hook?.();
    return new Uint8Array([1, 2, 3]).buffer;
  };
  return blob;
}

for (const mode of ['同步', '请求错误']) {
  test(mode + '模式下 Blob DataCloneError 回滚后仅回退一次', async t => {
    const api = fixture(t);
    api.onPayload = payload => {
      if (!(payload instanceof Blob)) return;
      const error = new DOMException('fixture', 'DataCloneError');
      if (mode === '同步') throw error;
      return error;
    };
    const id = await putSnapshot(originalMeta, countedBlob(api));
    assert.equal(api.reads, 1);
    assert.deepEqual(api.transactions.map(tx => tx.state), ['aborted', 'committed']);
    assert.deepEqual([...api.meta.keys()], [id]);
    assert.deepEqual([...api.payload.get(id).blob], [1, 2, 3]);
  });
}

for (const [label, error, fail] of [
  ['普通 TypeError', new TypeError('fixture'), 'payload'],
  ['普通伪同名 DataCloneError', Object.assign(new Error('fixture'), { name: 'DataCloneError' }), 'payload'],
  ['QuotaExceededError', new DOMException('fixture', 'QuotaExceededError'), 'payload'],
  ['配额请求异常', new DOMException('fixture', 'QuotaExceededError'), 'payload-request'],
  ['元数据 DataCloneError', new DOMException('fixture', 'DataCloneError'), 'meta'],
  ['元数据请求 DataCloneError', new DOMException('fixture', 'DataCloneError'), 'meta-request'],
]) {
  test(label + ' 原样报错，不整包展开或重试', async t => {
    const api = fixture(t);
    const inject = () => {
      if (fail.endsWith('-request')) return error;
      throw error;
    };
    if (fail.startsWith('meta')) api.onAdd = inject;
    else api.onPayload = inject;
    await assert.rejects(putSnapshot(originalMeta, countedBlob(api)), actual => actual === error);
    assert.equal(api.reads, 0);
    assert.equal(api.transactions.length, 1);
    assert.equal(api.meta.size, 0);
    assert.equal(api.payload.size, 0);
  });
}

test('字节回退再失败只报告原异常，不开启第三个事务', async t => {
  const api = fixture(t);
  const error = new DOMException('fixture', 'DataCloneError');
  api.onPayload = () => { throw error; };
  await assert.rejects(putSnapshot(originalMeta, countedBlob(api)), actual => actual === error);
  assert.equal(api.reads, 1);
  assert.deepEqual(api.transactions.map(tx => tx.state), ['aborted', 'aborted']);
  assert.equal(api.meta.size, 0);
  assert.equal(api.payload.size, 0);
});

async function pauseLoad(api, id) {
  let resume;
  let started;
  const pause = new Promise(resolve => { resume = resolve; });
  const signal = new Promise(resolve => { started = resolve; });
  api.openBundle = async payload => {
    assert.equal(await payload.text(), 'old');
    started();
    await pause;
    return { manifest };
  };
  const pending = loadSnapshot(id);
  await signal;
  return { pending, resume };
}

test('改名与删除是双仓原子操作；孤儿元数据不可改名', async t => {
  const api = fixture(t);
  const id = await putSnapshot(originalMeta, new Blob(['old']));
  const rename = renameSnapshot(id, 'renamed');
  const remove = deleteSnapshotById(id);
  assert.equal(await rename, true);
  await remove;
  assert.equal(await renameSnapshot(id, 'too late'), false);
  assert.equal(api.meta.size, 0);
  assert.equal(api.payload.size, 0);
  api.meta.set(id, { ...originalMeta, id });
  assert.equal(await renameSnapshot(id, 'orphan'), false);
  assert.equal(api.meta.get(id).label, originalMeta.label);
  assert.deepEqual(api.transactions[1].stores, ['meta', 'payload']);
  assert.deepEqual(api.transactions[1].requests, [['meta', 'get'], ['payload', 'getKey'], ['meta', 'put']]);
});

test('历史快照获代次，修复和并发改名共存，Blob 不物化', async t => {
  const api = fixture(t);
  const id = 42;
  api.meta.set(id, { ...originalMeta, id });
  api.payload.set(id, { id, blob: new Blob(['old']) });
  const { pending, resume } = await pauseLoad(api, id);
  assert.equal(typeof api.payload.get(id).generation, 'string');
  await renameSnapshot(id, 'concurrent');
  resume();
  const loaded = await pending;
  assert.ok(loaded.payload instanceof Blob);
  assert.equal(loaded.meta.label, 'concurrent');
  assert.equal(loaded.meta.repaired, true);
  assert.deepEqual(await getSnapshotMeta(id), loaded.meta);
  assert.equal(loaded.meta.bytes, 3);
  assert.equal(loaded.meta.gameVersion, manifest.game);
});

for (const replacement of ['none', 'new snapshot', 'unstamped same-size payload']) {
  test('迟到修复不覆盖：' + replacement, async t => {
    const api = fixture(t);
    const id = await putSnapshot(originalMeta, new Blob(['old']));
    const { pending, resume } = await pauseLoad(api, id);
    if (replacement === 'unstamped same-size payload') {
      api.payload.set(id, { id, blob: new Blob(['new']) });
    } else {
      await deleteSnapshotById(id);
      if (replacement === 'new snapshot') await putSnapshot({ ...originalMeta, id }, new Blob(['new']));
    }
    resume();
    assert.equal(await pending, null);
    assert.equal(api.meta.get(id)?.repaired, undefined);
    assert.equal(api.meta.get(id)?.bytes, replacement === 'none' ? undefined : 0);
    assert.equal(await api.payload.get(id)?.blob.text(), replacement === 'none' ? undefined : 'new');
  });
}

test('并发更新缓存时只合成本次返回值，不覆盖已提交的索引', async t => {
  const api = fixture(t);
  const id = await putSnapshot(originalMeta, new Blob(['old']));
  const { pending, resume } = await pauseLoad(api, id);
  api.meta.set(id, { ...api.meta.get(id), bytes: 99, label: 'other metadata update' });
  resume();
  const loaded = await pending;
  assert.equal(loaded.meta.bytes, 3);
  assert.equal(loaded.meta.label, 'other metadata update');
  assert.equal(api.meta.get(id).bytes, 99);
  assert.equal(api.meta.get(id).repaired, undefined);
});

const scanInput = { kind: 'manual', scanned: { items: [item('ls:fixture')], errors: {} }, game: 'fixture', mod: 'fixture' };
for (const stage of ['write progress', 'open', 'before conversion', 'after conversion', 'in transaction']) {
  test('快照取消边界：' + stage, async t => {
    const api = fixture(t);
    const controller = new AbortController();
    const cancel = () => controller.abort();
    if (stage === 'open') api.onOpen = cancel;
    if (stage === 'in transaction') api.onAdd = cancel;
    if (stage.includes('conversion')) {
      api.pack.blob = countedBlob(api, stage === 'after conversion' ? cancel : undefined);
      api.onPayload = () => {
        if (stage === 'before conversion') cancel();
        throw new DOMException('fixture', 'DataCloneError');
      };
    }
    const pending = createSnapshot({
      ...scanInput, signal: controller.signal,
      onProgress: ({ phase }) => { if (phase === 'write' && stage === 'write progress') cancel(); },
    });
    if (stage === 'in transaction') {
      assert.ok((await pending).id);
      assert.equal(api.meta.size, 1);
      assert.equal(api.payload.size, 1);
      assert.equal(api.transactions[0].state, 'committed');
    } else {
      await assert.rejects(pending, { name: 'AbortError' });
      assert.equal(api.meta.size, 0);
      assert.equal(api.payload.size, 0);
      assert.equal(api.transactions.length, stage.includes('conversion') ? 1 : 0);
      assert.equal(api.reads, stage === 'after conversion' ? 1 : 0);
    }
  });
}
