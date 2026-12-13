// 恢复性能评审 §3.3 / §5：用实际 applyPlan 和双仓事务路径，桩只替代平台。
import { load, check, eq } from '../support/unit.mjs';

const { applyPlan } = await load('restore/apply/index.ts', 'p2-restore-apply');
const { collectBlobRefs } = await load('pack/encode.ts', 'p2-restore-refs');
const { validateEncoded } = await load('pack/validate.ts', 'p2-restore-validate');
const { idbAddr, saveAddr } = await load('core/address.ts', 'p2-restore-address');
const { GAME_DB } = await load('core/constants.ts', 'p2-restore-constants');

async function rejection(run) {
  try { await run(); return null; } catch (error) { return error; }
}

// 所有读写先落入事务副本；同步抛错时只丢弃副本，不改变原有两仓记录。
function memoryIdb(data, { failDetailDelete } = {}) {
  const log = { enumerations: 0, opens: [], transactions: [], commits: [], aborts: 0, writes: [] };
  const deletionError = new DOMException('details delete failure', 'DataError');
  globalThis.window = { localStorage: { length: 0, getItem: () => null } };
  globalThis.indexedDB = {
    async databases() {
      log.enumerations++;
      return Object.keys(data).map(name => ({ name, version: 1 }));
    },
    open(name) {
      log.opens.push(name);
      const stores = data[name];
      if (!stores) throw new Error('Unexpected DB open: ' + name);
      const request = {};
      const db = {
        name,
        close() {},
        objectStoreNames: Object.assign(Object.keys(stores), { contains: key => key in stores }),
        transaction(names, mode) {
          if (mode !== 'readwrite') throw new Error('Unexpected mode: ' + mode);
          log.transactions.push([name, names, mode]);
          const staged = Object.fromEntries(names.map(store => [store, new Map(stores[store])]));
          let aborted = false;
          const tx = {
            abort() { aborted = true; log.aborts++; },
            objectStore(store) {
              const rows = staged[store];
              const keyPath = name === GAME_DB ? 'slot' : null;
              return {
                keyPath, autoIncrement: false, indexNames: [],
                count(key) {
                  const request = {};
                  queueMicrotask(() => { if (!aborted) { request.result = Number(rows.has(key)); request.onsuccess?.(); } });
                  return request;
                },
                put(value, key = value.slot) { log.writes.push([name, store, 'put', key]); rows.set(key, value); },
                clear() { log.writes.push([name, store, 'clear']); rows.clear(); },
                delete(key) {
                  log.writes.push([name, store, 'delete', key]);
                  if (store === 'details' && key === failDetailDelete) throw deletionError;
                  rows.delete(key);
                },
              };
            },
          };
          setImmediate(() => {
            if (aborted) return;
            Object.assign(stores, staged);
            log.commits.push(name);
            tx.oncomplete?.();
          });
          return tx;
        },
      };
      queueMicrotask(() => { request.result = db; request.onsuccess?.(); });
      return request;
    },
  };
  return { log, deletionError };
}

const refs = new Set();
collectBlobRefs({ '$ab:obj': { '$ab:blob': 'data/literal', nested: [
  { '$ab:blob': 'data/real' }, { ordinary: { '$ab:blob': 'data/ordinary' } },
] } }, refs);
eq('转义键不被当成块引用，但其值仍被遍历', [...refs], ['data/real', 'data/ordinary']);
let deep = { '$ab:blob': 'data/deep' };
for (let i = 0; i < 10_000; i++) deep = { child: deep };
const depthError = await rejection(() => collectBlobRefs(deep, new Set(), 'synthetic-depth'));
eq('超深引用收集抛受控错误而非 RangeError', [depthError?.id, depthError?.params], ['valueDepthExceeded', ['synthetic-depth']]);
let sparse = { '$ab:buffer': true, '$ab:blob': 'data/sparse' };
for (let i = 0; i < 500; i++) sparse = { '$ab:sparse': { length: 1_000_000, items: [[999_999, sparse]] } };
const sparseBlocks = new Set();
collectBlobRefs(sparse, sparseBlocks);
validateEncoded(sparse, () => new Uint8Array(1));
eq('合法深层稀疏数组的 JSON 包装不消耗逻辑深度', [...sparseBlocks], ['data/sparse']);

const binary = file => ({ '$ab:buffer': true, '$ab:blob': file });
const ranged = (file, offset, size) => ({ '$ab:blob': file, '$ab:range': [offset, size], '$ab:mime': 'x/test' });
const db = (name, values) => ({ name, version: 1, stores: [{ name: 's', records: values.map((value, key) => ({ key, value })) }] });
function dbFixture(dbs, blocks, { onReadDb } = {}) {
  const files = new Map(dbs.map(row => ['idb/' + row.name + '.json', row]));
  const reads = [];
  const blockReads = [];
  const bundle = {
    manifest: {
      format: 3,
      index: { keys: [], saves: [], legacy: false, dbs: dbs.map(({ name }) => ({ name })) },
      sections: [...files].map(([file, { name }]) => ({ id: 'idb', db: name, file })),
      blobs: [...blocks].map(([file, { size }]) => ({ file, bytes: size })),
    },
    has: file => files.has(file) || blocks.has(file),
    async readJson(file) {
      reads.push(file);
      onReadDb?.(file);
      return structuredClone(files.get(file));
    },
    async read(file) {
      const { size, fill } = blocks.get(file);
      const bytes = new Uint8Array(size).fill(fill);
      reads.push(file);
      blockReads.push({ file, bytes: bytes.byteLength });
      return bytes;
    },
  };
  const plan = {
    mode: 'overwrite', bundle, sections: {}, loadSections: async () => ({}), local: [], warnings: [], protected: new Set(),
    items: dbs.map(({ name }) => ({ addr: idbAddr(name), kind: 'idb', group: 'other/test' })),
  };
  const data = Object.fromEntries(dbs.map(({ name }) => [name, { s: new Map([[100, 'old']]) }]));
  return { plan, data, reads, blockReads, selected: new Set(dbs.filter(row => row.name !== 'unselected').map(row => idbAddr(row.name))) };
}

const basicBlocks = new Map([
  ['data/shared', { size: 4, fill: 7 }], ['data/bad', { size: 2, fill: 1 }], ['data/unselected', { size: 1, fill: 99 }],
]);
const basicDbs = [db('a', [binary('data/shared')]), db('b', [ranged('data/shared', 1, 2)]), db('unselected', [binary('data/unselected')])];
for (const [label, change, expected = 'bundleAddressMismatch'] of [
  ['缺主键', store => delete store.records[0].key],
  ['缺记录值', store => delete store.records[0].value],
  ['重复主键', store => store.records.push({ key: 0, value: 2 }), 'dbRecordKeyMismatch'],
  ['错误自增类型', store => store.autoIncrement = 'false'],
  ['空复合键', store => store.keyPath = []],
  ['重复索引', store => store.indexes = Array(2).fill({ name: 'i', keyPath: 'k', unique: false, multiEntry: false })],
  ['记录数不符', (_, section) => section.records = 2],
]) {
  const bad = db('b', [1]);
  const fixture = dbFixture([basicDbs[0], bad], basicBlocks);
  change(bad.stores[0], fixture.plan.bundle.manifest.sections[1]);
  const { log } = memoryIdb(fixture.data);
  let snapshots = 0;
  const error = await rejection(() => applyPlan({ ...fixture, onBeforeWrite: async () => { snapshots++; } }));
  eq(label + '在快照与任何写入前拒绝', [error?.id, snapshots, log.transactions], [expected, 0, []]);
}
let run = dbFixture([basicDbs[0], db('b', [ranged('data/shared', 1, 2), ranged('data/bad', 1, 2)]), basicDbs[2]], basicBlocks);
let { log } = memoryIdb(run.data);
const badRange = await rejection(() => applyPlan(run));
eq('后一个 v3 库按真实块长度校验 range', badRange?.id, 'valueRangeInvalid');
eq('后库坏块时早库也未进入事务或枚举', [log.enumerations, log.opens, log.writes], [0, [], []]);
eq('失败预检只读选中块，重复引用共享块只读一次', run.blockReads.map(row => row.file), ['data/shared', 'data/bad']);
eq('先前库本机值不受失败影响', [...run.data.a.s], [[100, 'old']]);

run = dbFixture(basicDbs, basicBlocks);
({ log } = memoryIdb(run.data));
let progress = [];
const report = await applyPlan({ ...run, onProgress: tick => progress.push(tick) });
eq('选中的两个 v3 库写入成功', [report.failures, log.commits], [[], ['a', 'b']]);
eq('共享块恢复为准确的二进制与范围内容', [[...new Uint8Array(run.data.a.s.get(0))], run.data.b.s.get(0)], [[7, 7, 7, 7], 'data:x/test;base64,Bwc=']);
eq('v3 一库预检一次、写入一次，未选库与块都不读', run.reads,
  ['idb/a.json', 'data/shared', 'idb/b.json', 'idb/a.json', 'idb/b.json']);
const validation = progress.filter(tick => tick.phase === 'validate' && tick.label);
eq('预检按库报告进度', [...new Set(validation.map(tick => tick.label))], ['a', 'b']);
check('第二个库从前一个库预检完成的位置开始', validation.find(tick => tick.label === 'b').ratio > 0);
check('恢复进度单调递增', progress.every(({ ratio }, i) => i === 0 || ratio >= progress[i - 1].ratio));

for (const boundary of ['next-db', 'apply']) {
  run = dbFixture(basicDbs, basicBlocks);
  ({ log } = memoryIdb(run.data));
  const controller = new AbortController();
  const error = await rejection(() => applyPlan({ ...run, signal: controller.signal, onProgress({ phase, label, waiting }) {
    if (phase === 'validate' && (boundary === 'next-db' ? label === 'b' : !label && !waiting)) controller.abort();
  } }));
  eq('在 ' + boundary + ' 边界取消不进入任何写入准备', [error?.name, log.enumerations, log.transactions], ['AbortError', 0, []]);
  check('在 ' + boundary + ' 边界取消不读取多余的库', run.reads.filter(file => file === 'idb/b.json').length === Number(boundary === 'apply'));
}
{
  const controller = new AbortController();
  run = dbFixture(basicDbs, basicBlocks, { onReadDb: () => controller.abort() });
  ({ log } = memoryIdb(run.data));
  const error = await rejection(() => applyPlan({ ...run, signal: controller.signal }));
  eq('库读取期间取消则不再加载任何引用块', [error?.name, run.blockReads, log.transactions], ['AbortError', [], []]);
}

{
  const { plan, data } = dbFixture([], new Map());
  plan.bundle.manifest.index.legacy = true;
  plan.items = [{ addr: 'save:legacy', kind: 'save-legacy', group: 'saves/legacy' }];
  plan.sections = { saves: { saves: [], details: [], legacy: { saves: '{"slots":[null]}', details: null } } };
  const { log } = memoryIdb(data);
  const error = await rejection(() => applyPlan({ plan, selected: new Set(['save:legacy']) }));
  eq('旧存档空壳不能覆盖本机存档', [error?.id, log.enumerations], ['saveUndecodable', 0]);
}
{
  const { plan, data } = dbFixture([basicDbs[0]], basicBlocks);
  const mod = { name: 'probe', stored: 'probe.zip', file: 'mods/probe.zip', bytes: 4, sha256: '0'.repeat(64) };
  plan.bundle.manifest.mods = { items: [mod] };
  plan.items.push({ addr: 'mod:probe.zip', kind: 'mod', group: 'mods/external' });
  const read = plan.bundle.read;
  plan.bundle.read = file => file === mod.file ? new Uint8Array(4) : read(file);
  const { log } = memoryIdb(data);
  let snapshots = 0;
  const error = await rejection(() => applyPlan({ plan, selected: new Set(['idb:a', 'mod:probe.zip']),
    onBeforeWrite: async () => { snapshots++; } }));
  eq('同长度模组哈希不符时不建快照或写入前面的库', [error?.id, snapshots, log.transactions], ['modVerifyFailed', 0, []]);
}
const row = (slot, title) => ({ slot, data: { title } });
function saveFixture(mode, { saves = [row(1, 'new')], details = [], previousSaves = [row(1, 'old')], failDetailDelete } = {}) {
  const game = { saves: new Map(previousSaves.map(record => [record.slot, record])), details: new Map([1, 2].map(slot => [slot, row(slot, 'old-detail')])) };
  const memory = memoryIdb({ [GAME_DB]: game }, { failDetailDelete });
  const items = saves.map(({ slot }) => ({ addr: saveAddr(slot), kind: 'save', group: 'saves/manual' }));
  const plan = {
    bundle: { manifest: { format: 3, index: { keys: [], saves, legacy: false, dbs: [] }, sections: [], blobs: [] } },
    mode, items, local: [], warnings: [], protected: new Set(), sections: { saves: { saves, details } },
  };
  return { ...memory, game, apply: () => applyPlan({ plan, selected: new Set(items.map(row => row.addr)) }) };
}
for (const mode of ['overwrite', 'clean']) {
  const f = saveFixture(mode);
  const outcome = await f.apply();
  eq(mode + ' 缺详情则保存存档并只清同槽旧详情', [f.game.saves.get(1), f.game.details.has(1), f.game.details.get(2), outcome.applied],
    [row(1, 'new'), false, row(2, 'old-detail'), { saves: 1 }]);
  eq(mode + ' 在同一双仓事务写存档并删除详情', f.log.transactions, [[GAME_DB, ['saves', 'details'], 'readwrite']]);
}
for (const data of [null, [], { '$ab:date': '2026-11-20T00:00:00Z' }]) {
  const f = saveFixture('overwrite', { details: [{ slot: 1, data }] });
  eq('无效详情在预检阶段拒绝', (await rejection(f.apply))?.id, 'saveUndecodable');
  const invalid = saveFixture('clean', { saves: [row(2, 'valid'), { slot: 1, data }] });
  eq('无效存档本体在预检阶段拒绝整批', [(await rejection(invalid.apply))?.id, invalid.log.enumerations], ['saveUndecodable', 0]);
  eq('无效详情不删除旧详情也不覆盖存档', [f.game.saves.get(1), f.game.details.get(1), f.log.transactions], [row(1, 'old'), row(1, 'old-detail'), []]);
}
{
  const f = saveFixture('overwrite', { details: [{ slot: 1, data: { '$ab:num': 'invalid' } }] });
  eq('异常编码详情预检拒绝，未启动写入', [(await rejection(f.apply))?.id, f.log.transactions], ['valueShapeInvalid', []]);
}
{
  const f = saveFixture('clean', { saves: [row(1, 'new'), row(2, 'new')], details: [row(1, 'new-detail')], previousSaves: [row(1, 'old'), row(2, 'old')], failDetailDelete: 2 });
  const outcome = await f.apply();
  check('同步详情删除错误原样报告', outcome.failures[0]?.error === f.deletionError);
  eq('同步删除失败回滚同事务中的全部槽和两仓请求',
    [[...f.game.saves.values()], [...f.game.details.values()], f.log.commits, f.log.aborts],
    [[row(1, 'old'), row(2, 'old')], [row(1, 'old-detail'), row(2, 'old-detail')], [], 1]);
}
for (const details of [[], [row(1, 'new-detail')]]) {
  const f = saveFixture('missing', { details });
  const outcome = await f.apply();
  eq('补缺不改已有槽的存档和详情', [f.game.saves.get(1), f.game.details.get(1), f.log.writes, outcome.skipped],
    [row(1, 'old'), row(1, 'old-detail'), [], { saves: 1 }]);
}
{
  const f = saveFixture('missing', { previousSaves: [] });
  const outcome = await f.apply();
  eq('补缺时新写存档没有详情，不删除本机孤立详情', [f.game.saves.get(1), f.game.details.get(1), outcome.applied],
    [row(1, 'new'), row(1, 'old-detail'), { saves: 1 }]);
}
{
  const f = saveFixture('merge');
  await f.apply();
  eq('合并模式缺详情保留本机详情', [f.game.saves.get(1), f.game.details.get(1)], [row(1, 'new'), row(1, 'old-detail')]);
}

// 合成块的实际长度，不是清单估值。输入不持有源块；当前预检缓存不逐出，
// 所以结束边界累计唯一读取字节就是块驻留峰值（不等于进程/浏览器内存峰值）。
const blockBytes = 8 * 1024 * 1024;
const scenarios = [
  ['one-large-db', [[0, 1, 2]], 3],
  ['disjoint-dbs', [[0], [1], [2]], 3],
  ['shared-dbs', [[0], [0], [0]], 1],
];
for (const [scenario, perDb, expectedReads] of scenarios) {
  const defs = new Map([0, 1, 2, 3].map(index => ['data/measured-' + index, { size: blockBytes, fill: index + 1 }]));
  const dbs = perDb.map((indices, index) => db('measured-' + index, indices.map(i => binary('data/measured-' + i))));
  run = dbFixture([...dbs, db('unselected', [binary('data/measured-3')])], defs);
  ({ log } = memoryIdb(run.data));
  let atBoundary = null;
  const outcome = await applyPlan({ ...run, onProgress({ phase, label, waiting }) {
    if (phase === 'validate' && !label && !waiting) atBoundary = run.blockReads.reduce((total, read) => total + read.bytes, 0);
  } });
  const demands = perDb.reduce((total, indices) => total + new Set(indices).size, 0);
  const after = run.blockReads.reduce((total, read) => total + read.bytes, 0);
  const values = perDb.map((indices, idx) => indices.map((_, key) => {
    const value = new Uint8Array(run.data['measured-' + idx].s.get(key));
    return [value.length, value[0], value[value.length - 1]];
  }));
  eq(scenario + ' measured block reads and decoded contents',
    [run.blockReads.length, atBoundary, after, values, outcome.failures],
    [expectedReads, expectedReads * blockBytes, expectedReads * blockBytes, perDb.map(indices => indices.map(i => [blockBytes, i + 1, i + 1])), []]);
  console.log('MEASURE', scenario, JSON.stringify({ blockReads: run.blockReads.length, cacheHits: demands - run.blockReads.length,
    cumulativeReadBytes: after, preflightCachedBlockBytes: atBoundary, writingReadBytes: after - atBoundary }));
}
