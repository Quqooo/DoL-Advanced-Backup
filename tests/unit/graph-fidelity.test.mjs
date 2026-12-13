// 合成结构化克隆值、包清单与恢复镜像的保真回归；不碰真实存储。
import assert from 'node:assert/strict';
import test from 'node:test';
import { load } from '../support/unit.mjs';

const { assertSupported } = await load('pack/graph.ts', 'fidelity-graph');
const { encodeValue } = await load('pack/encode.ts', 'fidelity-encode');
const { createDecoder } = await load('pack/decode.ts', 'fidelity-decode');
const { validateEncoded } = await load('pack/validate.ts', 'fidelity-validate');
const { BlobTable } = await load('pack/blob.ts', 'fidelity-blob');
const { openBundle } = await load('restore/bundle.ts', 'fidelity-bundle');
const { planRestore } = await load('restore/plan/index.ts', 'fidelity-plan');
const { prepareMirror } = await load('restore/plan/mirror.ts', 'fidelity-mirror');
const { idbAddr, saveAddr, lsAddr } = await load('core/address.ts', 'fidelity-address');

const errorOf = (type, path) => ({ id: 'unsupportedValue', params: [type, path] });
function rejectsBoth(value, type, path = 'fixture') {
  const blobs = new BlobTable();
  const expected = errorOf(type, path);
  assert.throws(() => assertSupported(value, 'fixture'), expected);
  assert.throws(() => encodeValue(value, blobs, 'fixture'), expected);
  assert.deepEqual(blobs.list(), []);
}

async function roundTrip(value) {
  assertSupported(value, 'fixture');
  const blobs = new BlobTable();
  const encoded = JSON.parse(JSON.stringify(await encodeValue(value, blobs, 'fixture')));
  const blocks = new Map(blobs.list().map(({ blob, bytes }) => [blob.file, bytes]));
  const resolve = file => blocks.get(file) ?? null;
  validateEncoded(encoded, resolve);
  return { encoded, value: createDecoder(3, resolve).decode(encoded) };
}

test('结构化克隆保留密集、稀疏数组上的额外键和共享引用，v3 两条入口一致拒绝', () => {
  for (const length of [2, 4096]) {
    for (const key of ['extra', '01', '-0', '4294967295', '$ab:arr', '__proto__']) {
      const a = new Array(length);
      a[0] = { value: 3 };
      Object.defineProperty(a, key, { value: a[0], enumerable: true });
      const copy = structuredClone(a);
      assert.equal(copy.length, length);
      assert.ok(Object.hasOwn(copy, key));
      assert.equal(copy[0], copy[key]);
      rejectsBoth({ data: copy }, 'Array property', 'fixture/data/' + key);
    }
  }
});

test('不能保真的自有数组属性不执行 getter', () => {
  let reads = 0;
  const a = [1];
  Object.defineProperty(a, 'extra', { get() { reads++; return 3; } });
  rejectsBoth(a, 'Array property', 'fixture/extra');
  const b = [1];
  Object.defineProperty(b, '0', { get() { reads++; return 3; } });
  rejectsBoth(b, 'Array accessor', 'fixture[0]');
  const c = [1];
  Object.defineProperty(c, Symbol.toStringTag, { get() { reads++; return 'Date'; } });
  rejectsBoth(c, 'Array property', 'fixture/Symbol(Symbol.toStringTag)');
  assert.equal(reads, 0);
});

test('普通数组仍保留长度、空洞、环和共享；普通对象仍可转义标记键', async () => {
  for (const length of [5, 4096]) {
    const a = new Array(length);
    const shared = { '$ab:arr': 2 };
    a[0] = shared;
    a[1] = undefined;
    a[3] = a;
    a[length - 1] = shared;
    const { value } = await roundTrip({ a, shared });
    assert.equal(value.a.length, length);
    assert.ok(Object.hasOwn(value.a, 1));
    assert.ok(!Object.hasOwn(value.a, 2));
    assert.equal(value.a[3], value.a);
    assert.equal(value.a[length - 1], value.a[0]);
    assert.equal(value.a[0], value.shared);
    assert.equal(value.shared['$ab:arr'], 2);
  }
});

test('固定 ArrayBuffer 上的全长及零长视图可以往返，并使用既有标记', async () => {
  const buffer = Uint8Array.of(0, 1, 2, 3, 4, 5, 6, 7).buffer;
  const typed = new Uint16Array(buffer, 2);
  const { encoded, value } = await roundTrip({ typed, again: typed, dat: new DataView(buffer, 8, 0), buffer });
  assert.deepEqual(Object.keys(encoded.typed['$ab:view']), ['type', 'buffer', 'byteOffset', 'length']);
  assert.deepEqual(Object.keys(encoded.dat['$ab:view']), ['type', 'buffer', 'byteOffset', 'byteLength']);
  assert.equal(value.typed, value.again);
  assert.equal(value.buffer, value.typed.buffer);
  assert.equal(value.buffer, value.dat.buffer);
  assert.equal(value.typed.byteOffset, 2);
  assert.equal(value.typed.length, 3);
  assert.equal(value.dat.byteOffset, 8);
  assert.equal(value.dat.byteLength, 0);
  assert.deepEqual([...new Uint8Array(value.buffer)], [0, 1, 2, 3, 4, 5, 6, 7]);
});

const rab = typeof ArrayBuffer.prototype.resize === 'function';
test('可证明为固定的伸缩缓冲视图仍保留共享缓冲以及未来 resize 行为', { skip: !rab }, async () => {
  const buffer = new ArrayBuffer(13, { maxByteLength: 24 });
  new Uint8Array(buffer).set(Uint8Array.from({ length: 13 }, (_, i) => i + 1));
  const typed = new Uint32Array(buffer, 4, 1);
  const dat = new DataView(buffer, 1, 4);
  const { value } = await roundTrip({ typed, again: typed, dat, buffer });
  assert.equal(value.buffer.resizable, true);
  assert.equal(value.buffer.maxByteLength, 24);
  assert.equal(value.buffer, value.typed.buffer);
  assert.equal(value.buffer, value.dat.buffer);
  assert.equal(value.typed, value.again);
  assert.deepEqual([...new Uint8Array(value.buffer)], [...new Uint8Array(buffer)]);
  assert.equal(buffer.byteLength, 13);
  value.buffer.resize(20);
  assert.equal(value.typed.length, 1);
  assert.equal(value.dat.byteLength, 4);
  value.buffer.resize(3);
  assert.throws(() => value.typed.values(), TypeError);
  assert.throws(() => value.dat.byteLength, TypeError);
  value.buffer.resize(13);
  assert.equal(value.typed.byteOffset, 4);
  assert.equal(value.dat.byteOffset, 1);
  assert.equal(value.typed.length, 1);
});

test('已跟踪、含不足一个元素尾缀的模糊固定、零长末端和越界视图不猜测', { skip: !rab }, () => {
  const buffer = new ArrayBuffer(13, { maxByteLength: 24 });
  new Uint8Array(buffer).fill(9);
  const fixed = new Uint32Array(buffer, 4, 2); // 同跟踪视图都显示 8 bytes，余下 1 byte
  const tracking = new Uint32Array(buffer, 4);
  const fixedDat = new DataView(buffer, 4, 9);
  const trackingDat = new DataView(buffer, 4);
  const zeroTail = new DataView(buffer, 13, 0);
  const atZero = new Uint8Array(new ArrayBuffer(0, { maxByteLength: 8 }), 0, 0);
  for (const view of [fixed, tracking, fixedDat, trackingDat, zeroTail, atZero]) {
    rejectsBoth({ view }, Object.prototype.toString.call(view).slice(8, -1) + ' (resizable bounds)', 'fixture/view');
  }
  assert.equal(buffer.byteLength, 13);
  assert.deepEqual([...new Uint8Array(buffer)], Array(13).fill(9));
  buffer.resize(5);
  rejectsBoth({ view: fixed }, 'Uint32Array (out of bounds)', 'fixture/view');
  rejectsBoth({ view: fixedDat }, 'DataView (out of bounds)', 'fixture/view');
});

test('Float16Array 一律在预扫与编码入口用同样的 unsupportedValue 拒绝',
  { skip: typeof globalThis.Float16Array !== 'function' }, () => {
    rejectsBoth({ view: structuredClone(new globalThis.Float16Array([1, 2])) }, 'Float16Array', 'fixture/view');
  });

// 库读句柄与槽位由合成数据提供；宿主库身份也用确定性桩，不绕过 C1 判据的行为。
const storage = { name: 'fidelity-storage', setup(build) {
  const stubs = {
    '../store/idb': 'export const databases = async () => [...globalThis.__fidelityDB].map(([name]) => ({ name }));',
    '../store/idb/dump': 'export const openDbReader = async name => globalThis.__fidelityDB.get(name);',
    '../store/saves': 'export const readLegacy = () => ({ saves: null, details: null }); export const readSaveSlots = async () => globalThis.__fidelitySaves;',
    '../store/local': 'export const listStorageKeys = () => []; export const readKey = () => null;',
    '../store/mods': 'export const readIdbModLists = async () => ({}); export const openModReader = async () => { throw Error("unexpected mod reader"); };',
  };
  build.onResolve({ filter: /store[/]/ }, args => (/[/\\]pack[/\\]/.test(args.importer) && Object.hasOwn(stubs, args.path)
    ? { path: args.path, namespace: 'fidelity-storage' } : undefined));
  build.onResolve({ filter: /db-identity$/ }, args => /[/\\](?:whole-db|mirror)\.ts$/.test(args.importer)
    ? { path: 'game', namespace: 'fidelity-storage' } : undefined);
  build.onResolve({ filter: /modkeys$/ }, args => args.importer.includes('whole-db')
    ? { path: 'mod', namespace: 'fidelity-storage' } : undefined);
  build.onLoad({ filter: /.*/, namespace: 'fidelity-storage' }, args => ({ loader: 'js', contents:
    args.path === 'game' ? 'export const confirmedGameDb = () => "fixture-game";'
    : args.path === 'mod' ? 'export const confirmedModDb = () => "fixture-loader";' : stubs[args.path] }));
} };
const { packTo } = await load('pack/assemble.ts', 'fidelity-pack', { plugins: [storage] });
const { prepareMirror: fixtureMirror } = await load('restore/plan/mirror.ts', 'fidelity-mirror-fixture', { plugins: [storage] });

const db = (value, close = () => {}) => ({
  version: 1, stores: [{ name: 'records', keyPath: null, autoIncrement: false, indexes: [] }],
  page: async () => [{ key: 1, value }], close,
});
const local = (addr, kind, group = 'other') => ({ addr, kind, group });

async function packageWith(selection, policy, chunks = []) {
  await packTo({ write: chunk => chunks.push(chunk) }, new Set(selection),
    { compression: 'none', skipCompressed: false, onUnsupported: policy },
    { game: 'test', mod: '1', createdAt: '2026-01-01T00:00:00Z' });
  return openBundle(Buffer.concat(chunks));
}

test('不支持的整库与槽位进入 partial 清单，镜像实际候选不删除它们', async (t) => {
  t.after(() => { delete globalThis.__fidelityDB; delete globalThis.__fidelitySaves; });
  const bad = structuredClone(Object.assign([1, 2], { extra: 'fixture' }));
  const goodDb = idbAddr('good');
  const badDb = idbAddr('bad');
  const typedDb = idbAddr('typed');
  const slot = saveAddr(1);
  const validSlot = saveAddr(2);
  const skipType = typeof globalThis.Float16Array === 'function';
  let opensClosed = 0;
  globalThis.__fidelityDB = new Map([
    ['good', db('ok', () => opensClosed++)], ['bad', db(bad, () => opensClosed++)],
    ...(skipType ? [['typed', db(new globalThis.Float16Array([2]), () => opensClosed++)]] : []),
  ]);
  globalThis.__fidelitySaves = {
    saves: [{ slot: 1, data: { history: [] } }, { slot: 2, data: { history: [] } }],
    details: [{ slot: 1, data: { nested: bad } }, { slot: 2, data: { title: 'kept' } }],
  };

  const rejectedChunks = [];
  await assert.rejects(() => packageWith([badDb], undefined, rejectedChunks), errorOf('Array property', 'bad/records/extra'));
  assert.deepEqual(rejectedChunks, []);
  if (skipType) {
    const confirmed = [];
    const typedOnly = await packageWith([goodDb, typedDb], error => { confirmed.push(error.params); return 'skip'; });
    assert.deepEqual(confirmed, [['Float16Array', 'typed/records']]);
    assert.deepEqual(typedOnly.manifest.options.skipped, [typedDb]);
  }

  const confirmed = [];
  const bundle = await packageWith([goodDb, badDb, slot, validSlot, ...(skipType ? [typedDb] : [])],
    error => { confirmed.push(error.params); return 'skip'; });
  assert.deepEqual(confirmed, [['Array property', 'saves/1/details/nested/extra']]);
  assert.equal(opensClosed, skipType ? 6 : 3);
  assert.equal(bundle.manifest.format, 3);
  assert.equal(bundle.manifest.options.partial, true);
  const skipped = [slot, badDb, ...(skipType ? [typedDb] : [])];
  assert.deepEqual(bundle.manifest.options.skipped, skipped);
  assert.deepEqual(bundle.manifest.index.dbs.map(x => x.name), ['good']);
  assert.deepEqual(bundle.manifest.index.saves.map(x => x.slot), [2]);
  const saves = await bundle.readJson('saves.json');
  assert.deepEqual(saves.saves.map(x => x.slot), [2]);
  assert.deepEqual(saves.details.map(x => x.slot), [2]);
  assert.equal(bundle.has('idb/bad.json'), false);
  assert.equal(bundle.has('idb/typed.json'), false);

  const extraKey = lsAddr('extra');
  const extraSlot = saveAddr(3);
  const extraDb = idbAddr('extra');
  const scanned = { items: [local(slot, 'save', 'saves/manual'), local(badDb, 'idb'), local(typedDb, 'idb'),
    local(extraSlot, 'save', 'saves/manual'), local(extraDb, 'idb'), local(extraKey, 'ls')].filter(x => skipType || x.addr !== typedDb) };
  const plan = await planRestore({ bundle, mode: 'clean', scanned });
  assert.deepEqual([...plan.protected], skipped);
  assert.ok(plan.warnings.some(x => x.code === 'partial-package'));
  assert.deepEqual(fixtureMirror(plan, plan.available, false).candidates.map(x => x.addr), [extraSlot]);
  assert.deepEqual(fixtureMirror(plan, plan.available, false, true).candidates.map(x => x.addr), [extraSlot, extraDb, extraKey]);
  // 同样校验覆盖模式的手动槽镜像；补缺/合并无删除范围。
  assert.deepEqual(fixtureMirror({ ...plan, mode: 'overwrite' }, plan.available, false).candidates.map(x => x.addr), [extraSlot]);
  assert.deepEqual(prepareMirror({ ...plan, mode: 'missing' }, plan.available, false).candidates, []);
  assert.deepEqual(prepareMirror({ ...plan, mode: 'merge' }, plan.available, false).candidates, []);
});

test('历史 v2/v3 的显式长度标记仍按固定视图读取', { skip: !rab }, () => {
  const bytes = Uint8Array.of(1, 2, 3, 4);
  const buffer = { '$ab:buffer': true, '$ab:blob': 'buf', '$ab:resizable': true, '$ab:maxByteLength': 8 };
  const marker = { '$ab:view': { type: 'Uint8Array', byteOffset: 0, length: 4, buffer } };
  for (const format of [2, 3]) {
    const view = createDecoder(format, () => bytes).decode(marker);
    assert.deepEqual([...view], [...bytes]);
    view.buffer.resize(8);
    assert.equal(view.length, 4);
  }
});
