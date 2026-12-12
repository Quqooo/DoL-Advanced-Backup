import test from 'node:test';
import assert from 'node:assert/strict';
import { load } from '../support/unit.mjs';

const api = await load({ contents: [
  "export * from './src/core/zipread';",
  "export * from './src/pack/zip';",
  "export * from './src/pack/decode';",
  "export * from './src/pack/validate';",
  "export * from './src/core/legacy';",
  "export * from './src/core/savemeta';",
  "export * from './src/core/modpack';",
  "export * from './src/core/bsonw';",
  "export * from './src/core/naming';",
  "export * from './src/core/version';",
  "export * from './src/store/mods';",
  "export * from './src/store/modkeys';",
  "export * from './src/host/modloader';",
  "export * from './src/restore/apply/keys';",
].join('\n') }, 'review-boundaries');

test('旧存档探测只检查结构，不调用宿主替换的解析器', () => {
  const original = JSON.parse;
  let calls = 0;
  try {
    JSON.parse = () => { calls++; throw Error('host'); };
    const raw = '{"slots":[null],"x":["(revive:eval)","ignored"]}';
    assert.equal(api.legacyHasSave(raw), false);
    assert.equal(api.legacyGameVersionOf(raw), undefined);
    assert.equal(calls, 0);
  } finally { JSON.parse = original; }
});

test('ZIP 读取入口一致拒绝重名、分卷与 ZIP64，按 UTF-8 字节检查名称上限', async () => {
  const entry = { name: 'a', data: Uint8Array.of(1) };
  assert.throws(() => api.zipBytes([{ ...entry, name: '字'.repeat(22000) }]));
  const duplicate = api.zipBytes([entry, entry]);
  assert.deepEqual(api.listZipEntries(duplicate), []);
  assert.equal(await api.readZipEntry(duplicate, 'a'), null);
  assert.deepEqual((await api.openZip(api.bytesSource(duplicate))).entries, []);
  for (const [field, value, type] of [[4, 1, api.ZipMultiVolumeUnsupported], [10, 65535, api.Zip64Unsupported]]) {
    const zip = api.zipBytes([entry]);
    new DataView(zip.buffer).setUint16(zip.length - 22 + field, value, true);
    assert.throws(() => api.listZipEntries(zip), type);
    await assert.rejects(api.readZipEntry(zip, 'a'), type);
    await assert.rejects(api.openZip(api.bytesSource(zip)), type);
  }
});

test('BSON 拒绝 NUL 键与深层文档，容器路径保持原型隔离', async () => {
  assert.throws(() => api.serializeBson({ 'a\0b': 1 }));
  let value = {};
  for (let i = 0; i < 130; i++) value = { inner: value };
  assert.throws(() => api.serializeBson(value), /BSON/);
  const bytes = Uint8Array.of(1);
  const pack = await api.writeModPack([{ name: 'boot.json', bytes: new TextEncoder().encode('{}') }, { name: '__proto__/probeFile', bytes }], 'probe');
  assert.equal(Object.prototype.probeFile, undefined);
  assert.deepEqual(api.readModPackEntry(pack, '__proto__/probeFile'), bytes);
});

test('旧格式限制递归和构造参数，新旧格式都拒绝过长整数', () => {
  const decoder = api.createDecoder(1, () => new Uint8Array(4));
  let value = 1;
  for (let i = 0; i < 515; i++) value = [value];
  assert.throws(() => decoder.decode(value), { id: 'valueDepthExceeded' });
  const big = { '$ab:bigint': '1'.repeat(100001) };
  assert.throws(() => decoder.decode(big));
  assert.throws(() => api.validateEncoded(big, () => null));
  const boxed = { '$ab:boxed': { type: 'BigInt', value: big['$ab:bigint'] } };
  assert.throws(() => api.validateEncoded(boxed, () => null));
  assert.throws(() => api.createDecoder(2, () => null).decode(boxed));
  assert.throws(() => decoder.decode({ '$ab:blob': 'a', '$ab:image': { width: 2, height: 1 } }));
  assert.throws(() => decoder.decode({ '$ab:re': { source: 'a', flags: 'qq' } }));
});

test('文件名截断后无尾点，版本只保留一个前缀', () => {
  assert.equal(api.sanitizeName('a'.repeat(79) + '.more'), 'a'.repeat(79));
  assert.equal(api.sanitizeName('NUL.txt'), '_NUL.txt');
  assert.equal(api.modVersionParts('v1.2.3')[0].text, 'v1.2.3');
});

test('加载器明确拒绝列表更新时通知调用者回退', async t => {
  globalThis.window = { modModLoadController: {
    overwriteModIndexDBModList: () => false,
    overwriteModIndexDBHiddenModList: () => false,
  } };
  t.after(() => { delete globalThis.window; });
  assert.equal(await api.overwriteOrder([]), false);
  assert.equal(await api.overwriteHidden([]), false);
});

test('模组判型跳过控制键和未知值，跨异步边界重开事务', async t => {
  const keys = api.modKeys();
  const reads = [];
  const req = result => {
    const request = { result };
    queueMicrotask(() => request.onsuccess());
    return request;
  };
  const db = {
    close() {},
    transaction() {
      let used = false;
      const read = result => { assert.equal(used, false); used = true; return req(result); };
      return { objectStore: () => ({
        getAllKeys: () => read(['unrelated', keys.list, keys.hidden, keys.prefix + 'unknown', keys.prefix + 'binary']),
        get(key) { reads.push(key); return read(key.endsWith('binary') ? Uint8Array.of(1) : {}); },
      }) };
    },
  };
  globalThis.indexedDB = { databases: async () => [{ name: keys.db }], open: () => req(db) };
  t.after(() => { delete globalThis.indexedDB; });
  assert.equal(await api.probeValueType(), 'uint8array');
  assert.deepEqual(reads, [keys.prefix + 'unknown', keys.prefix + 'binary']);
  assert.equal(typeof db.onversionchange, 'function');
});

test('键写入前的进度回调取消任务后不能继续', async () => {
  const control = new AbortController();
  const item = { addr: 'ls:demo', kind: 'ls', group: 'other' };
  await assert.rejects(api.applyKeys({
    selected: new Set([item.addr]), signal: control.signal, tick: () => control.abort(),
    plan: { items: [item], sections: { keys: { items: [{ a: item.addr, v: 'text' }] } } },
  }), { name: 'AbortError' });
});
