// 恢复：包解析、条目计划、合并规则
import { load, check, eq } from '../support/unit.mjs';

const { openBundle } = await load('restore/bundle.ts', 'restore-bundle');
const { mergeFeats, mergeOrderList, isDateString } = await load('restore/merge.ts', 'merge');
const { summarize } = await load('restore/report.ts', 'report');
const { failureLines } = await load('ui/error-text.ts', 'error-text');
const { planRestore, storedNameOf, modAddrOf, skipsDb, mirrorCandidates, forecastDeletions, mirrorScopeOf, itemsOfPackage } =
  await load('restore/plan/index.ts', 'plan');
const { keepInstalled, skipsSelf, writeModList } = await load('restore/mods.ts', 'restore-mods');
const { categoriesOfKinds } = await load('restore/apply/state.ts', 'restore-apply-state');
const { withoutDisabled, reconciledOrder, reconciledHidden } = await load('restore/apply/mods.ts', 'restore-apply-mods');
const { zipBytes, crc32 } = await load('pack/zip.ts', 'zip');
const { hex32 } = await load('core/format.ts', 'format');
const { makeGroupContext } = await load('core/group.ts', 'group');
const { currentOrigin } = await load('host/env.ts', 'env');
const { isNewer } = await load('core/version.ts', 'version-for-restore');

const { readSections, verifySectionIndex } = await load('restore/plan/sections.ts', 'restore-index-validation');
const { loadBlobs } = await load('restore/bundle.ts', 'restore-blob-validation');
const indexed = { manifest: { index: { keys: [{ a: 'ls:a' }], saves: [{ slot: 1 }], dbs: [{ name: 'db' }], legacy: false } } };
const payload = { keys: { items: [{ a: 'ls:a', v: 'v' }] }, saves: { saves: [{ slot: 1, data: {} }], details: [] }, idb: { dbs: [{ name: 'db', stores: [] }] } };
verifySectionIndex(indexed, payload);
for (const mutate of [
  value => { value.keys.items[0].a = 'ls:b'; },
  value => { value.keys.items.push(value.keys.items[0]); },
  value => { value.saves.saves[0].slot = 2; },
  value => { value.idb.dbs[0].name = 'other'; },
  value => { value.saves.details = [{ slot: 2 }]; },
  value => { value.saves.legacy = { saves: 'extra' }; },
]) {
  const value = structuredClone(payload); mutate(value);
  let rejected = false;
  try { verifySectionIndex(indexed, value); } catch (error) { rejected = error.id === 'bundleAddressMismatch'; }
  check('载荷地址错配或重复在写入前拒绝', rejected);
}
for (const field of ['saves', 'details']) {
  const rejected = await readSections({
    manifest: { format: 2, index: { keys: [], saves: [{ slot: 1 }], dbs: [], legacy: false },
      sections: [{ id: 'saves', file: 'saves.json', bytes: 0 }] },
    has: () => true,
    readJson: async () => ({ saves: [{ slot: 1, data: {} }], details: [], [field]: [{ slot: 2 ** 53, data: {} }] }),
  }).then(() => false, error => error.id === 'bundleSectionShape');
  check(`拒绝 ${field} 分区中超出安全整数范围的槽号`, rejected);
}
for (const blobs of [[], [{ file: 'data/missing' }]]) {
  let rejected = false;
  try { await loadBlobs({ manifest: { blobs }, has: () => false }, new Set(['data/missing'])); } catch { rejected = true; }
  check('缺失或未登记引用严格拒绝', rejected);
}

const encoder = new TextEncoder();
const json = value => encoder.encode(JSON.stringify(value));

/* ---------- 逐库切片预检 ---------- */
const { openDbSections } = await load('restore/apply/dbs.ts', 'restore-db-slices');
const { applyPlan } = await load('restore/apply/index.ts', 'restore-preflight');
const dbRows = [
  { name: 'a', version: 1, stores: [{ name: 's', records: [{ key: 1, value: { '$ab:blob': 'data/shared' } }] }] },
  { name: 'b', version: 1, stores: [{ name: 's', records: [{ key: 1, value: { '$ab:blob': 'data/shared' } }, { key: 2, value: { '$ab:blob': 'data/bad', '$ab:range': [0, 99] } }] }] },
  { name: 'unselected', version: 1, stores: [{ name: 's', records: [{ key: 1, value: { '$ab:blob': 'data/unselected' } }] }] },
];
const reads = [];
let wholeReads = 0;
const sliceBundle = {
  manifest: {
    format: 2,
    sections: [{ id: 'idb', file: 'idb.json' }],
    index: { keys: [], saves: [], legacy: false, dbs: dbRows.map(db => ({ name: db.name })) },
    blobs: ['data/shared', 'data/bad', 'data/unselected'].map(file => ({ file })),
  },
  has: () => true,
  read: async file => { reads.push(file); return file === 'idb.json' ? json({ dbs: dbRows }) : new Uint8Array([1]); },
  readJson: async () => { wholeReads++; throw new Error('禁止全分区解析'); },
};
const slicePlan = {
  bundle: sliceBundle, mode: 'overwrite', warnings: [], local: [],
  sections: { idb: { dbs: dbRows.map(db => ({ ...db, stores: db.stores.map(store => ({ ...store, records: [] })) })) } },
  items: dbRows.map(db => ({ addr: `idb:${db.name}`, kind: 'idb', group: 'other/test' })),
};
const sliced = await openDbSections(slicePlan);
eq('共用切片入口只解析指定库', (await sliced('b')).name, 'b');
let mismatchRejected = false;
try { await sliced('unknown'); } catch { mismatchRejected = true; }
check('切片库名不在骨架直接拒绝', mismatchRejected);
const refreshed = await openDbSections(slicePlan);
eq('同一预览包重新提供字节时不沿用上轮整库切片', reads.filter(file => file === 'idb.json').length, 2);
eq('刷新后仍能读取原库', (await refreshed('a')).name, 'a');
reads.length = 0;
let preflightRejected = false;
let enumerated = 0;
globalThis.indexedDB = { databases: async () => { enumerated++; throw new Error('不应进入写入阶段'); } };
try { await applyPlan({ plan: slicePlan, selected: new Set(['idb:a', 'idb:b']) }); } catch (error) { preflightRejected = error.id === 'blobInvalid' || error.id === 'valueRangeInvalid'; if (!preflightRejected) console.log('预检错误', error.id, error.message); }
check('后一个库范围错误在写入前拒绝', preflightRejected);
eq('预检失败不进入写入准备', enumerated, 0);
const slotCount = 256;
let slotReads = 0;
const indexedSlot = slot => ({ get slot() { slotReads++; return slot; } });
const saveSlots = Array.from({ length: slotCount }, (_, i) => indexedSlot(i + 1));
const saveRecords = saveSlots.map((_, i) => ({ data: {}, get slot() { slotReads++; return i + 1; } }));
const saveDetails = saveSlots.map((_, i) => ({
  data: i === slotCount - 1 ? { '$ab:blob': 'data/missing' } : {},
  get slot() { slotReads++; return i + 1; },
}));
const saveItems = Array.from({ length: slotCount }, (_, i) => ({
  addr: `save:idb/${i + 1}`, kind: 'save', group: 'saves/manual',
}));
const savePlan = {
  ...slicePlan, items: saveItems, sections: { saves: { saves: saveRecords, details: saveDetails } },
  bundle: { ...sliceBundle, manifest: { ...sliceBundle.manifest, blobs: [],
    index: { keys: [], saves: saveSlots, dbs: [], legacy: false } } },
};
const missingSaveBlob = await applyPlan({ plan: savePlan, selected: new Set(saveItems.map(item => item.addr)) })
  .then(() => undefined, error => error.id);
eq('按槽预检仍检查最后一份详情的引用', missingSaveBlob, 'bundleMissingEntry');
check('地址校验与载荷预检按槽数线性读取', slotReads >= slotCount && slotReads <= 6 * slotCount, String(slotReads));
eq('预检不调用全分区 readJson', wholeReads, 0);
eq('多个库共用块只读一次', reads.filter(file => file === 'data/shared').length, 1);
check('未选中库的块不读取', !reads.includes('data/unselected'));
eq('预检分区字节只读取一次', reads.filter(file => file === 'idb.json').length, 1);
delete globalThis.indexedDB;

/* ---------- v3：整库一库一条分区 ---------- */
const v3Dbs = [
  { name: 'alpha', version: 1, stores: [{ name: 's', records: [{ key: 1, value: 1 }] }] },
  { name: 'beta', version: 1, stores: [{ name: 's', records: [] }] },
];
const v3Files = new Map(v3Dbs.map(db => [db.name, `idb/${db.name}.json`]));
const v3Reads = [];
const v3Bundle = {
  manifest: {
    format: 3,
    sections: [...v3Files].map(([name, file]) => ({ id: 'idb', file, db: name, entries: 1, bytes: 1, crc32: '00000000' })),
    index: { keys: [], saves: [], legacy: false, dbs: v3Dbs.map(db => ({ name: db.name, b: 1 })) },
    blobs: [],
  },
  has: file => [...v3Files.values()].includes(file),
  read: async file => {
    v3Reads.push(file);
    const db = v3Dbs.find(item => v3Files.get(item.name) === file);
    if (!db) throw new Error(`没有条目 ${file}`);
    return json(db);
  },
  readJson: async file => JSON.parse(new TextDecoder().decode(await v3Bundle.read(file))),
};
const v3Plan = { bundle: v3Bundle, mode: 'overwrite', warnings: [], local: [], sections: {}, items: [] };
const v3SectionOf = await openDbSections(v3Plan);
eq('v3 按库取对应文件', (await v3SectionOf('beta')).name, 'beta');
eq('v3 只读请求的那一条', v3Reads, ['idb/beta.json']);
let v3Missing = false;
try { await v3SectionOf('missing'); } catch { v3Missing = true; }
check('v3 库名不在清单直接拒绝', v3Missing);

// 计划阶段不读整库：库名与索引的对齐只靠清单里的分区元数据
const v3Sections = await readSections(v3Bundle);
check('v3 的计划分区不含整库骨架', v3Sections.idb === undefined);
eq('v3 读分区时没有碰整库', v3Reads, ['idb/beta.json']);
verifySectionIndex(v3Bundle, v3Sections);
const v3Broken = {
  ...v3Bundle,
  manifest: { ...v3Bundle.manifest, index: { ...v3Bundle.manifest.index, dbs: [{ name: 'alpha', b: 1 }] } },
};
let v3Mismatch = false;
try { verifySectionIndex(v3Broken, {}); } catch (error) { v3Mismatch = error.id === 'bundleAddressMismatch'; }
check('v3 索引与分区库数不符被拒绝', v3Mismatch);

const v3DupStore = {
  ...v3Bundle,
  read: async () => json({ name: 'alpha', version: 1, stores: [{ name: 's', records: [] }, { name: 's', records: [] }] }),
  readJson: async file => JSON.parse(new TextDecoder().decode(await v3DupStore.read(file))),
};
let v3Dup = false;
try { await (await openDbSections({ ...v3Plan, bundle: v3DupStore }))('alpha'); } catch (error) { v3Dup = error.id === 'bundleAddressMismatch'; }
check('v3 仓名重复被拒绝', v3Dup);

const v3EmptyStore = {
  ...v3Bundle,
  read: async () => json({ name: 'alpha', version: 1, stores: [{ name: '', records: [] }] }),
  readJson: async file => JSON.parse(new TextDecoder().decode(await v3EmptyStore.read(file))),
};
eq('合法空仓名原样保留',
  (await (await openDbSections({ ...v3Plan, bundle: v3EmptyStore }))('alpha')).stores[0].name, '');
const v3MissingStoreName = {
  ...v3Bundle,
  read: async () => json({ name: 'alpha', version: 1, stores: [{ records: [] }] }),
  readJson: async file => JSON.parse(new TextDecoder().decode(await v3MissingStoreName.read(file))),
};
let v3MissingStoreNameRejected = false;
try { await (await openDbSections({ ...v3Plan, bundle: v3MissingStoreName }))('alpha'); }
catch (error) { v3MissingStoreNameRejected = error.id === 'bundleAddressMismatch'; }
check('缺失仓名仍被拒绝', v3MissingStoreNameRejected);

/* ---------- 合并规则 ---------- */

eq('isDateString 认 ISO 日期', isDateString('2021-05-01'), true);
eq('isDateString 认带时间', isDateString('2021-05-01T10:00:00Z'), true);
eq('isDateString 不认斜杠', isDateString('2021/05/01'), false);
eq('isDateString 不认数字', isDateString(2021), false);

eq('mergeFeats 无本机数据时照抄', mergeFeats(null, { a: '2021-01-01' }), { a: '2021-01-01' });

const merged = mergeFeats(
  { old_feat: '2021-05-01', specialClothes: ['x'], seeds: ['s1'], points: 5 },
  { new_feat: '2022-01-01', old_feat: '2020-01-01', specialClothes: ['x', 'y'], seeds: ['s2'], points: 9 },
);
eq('成就日期取更早', merged.old_feat, '2020-01-01');
eq('数组取并集', merged.specialClothes, ['x', 'y']);
eq('数组并集也去重', merged.seeds, ['s1', 's2']);
eq('数值取较大', merged.points, 9);
eq('包内新增键进来', merged.new_feat, '2022-01-01');
eq('本机独有键保留', mergeFeats({ only_local: '2020-01-01' }, {}).only_local, '2020-01-01');
eq('类型不同时包内覆盖', mergeFeats({ points: [1] }, { points: 3 }).points, 3);
eq('本机更早时不被推后', mergeFeats({ a: '2019-01-01' }, { a: '2021-01-01' }).a, '2019-01-01');
const protoMerged = mergeFeats(JSON.parse('{"__proto__":{"local":1}}'), JSON.parse('{"__proto__":{"incoming":2}}'));
check('mergeFeats 保留 __proto__ 自有键', Object.prototype.hasOwnProperty.call(protoMerged, '__proto__'));
check('mergeFeats 不污染全局原型', Object.prototype.local === undefined && Object.prototype.incoming === undefined);
check('mergeFeats 返回普通对象原型', Object.getPrototypeOf(protoMerged) === Object.prototype);
eq('mergeFeats 序列化保留特殊键', JSON.stringify(protoMerged), '{"__proto__":{"incoming":2}}');
for (const local of [null, {}]) {
  const special = mergeFeats(local, JSON.parse('{"__proto__":["incoming"],"constructor":3,"toString":4}'));
  check('新增 __proto__ 保持自有数据属性', Object.hasOwn(special, '__proto__') && Object.getPrototypeOf(special) === Object.prototype);
  eq('特殊键按包内值写入', [special.__proto__, special.constructor, special.toString], [['incoming'], 3, 4]);
}
Object.defineProperty(Object.prototype, 'mergeProbe', { value: [99], configurable: true });
try {
  eq('默认原型上的同名数组不参与并集', mergeFeats({}, { mergeProbe: [3] }).mergeProbe, [3]);
} finally {
  delete Object.prototype.mergeProbe;
}
eq('mergeFeats 不把继承键当当前值', mergeFeats(Object.create({ points: 99 }), { points: 3 }).points, 3);

/* ---------- 模组映射 ---------- */

eq('storedNameOf 用 stored 字段', storedNameOf({ name: 'P', file: 'mods/x.zip', stored: 'probe.mod.zip' }), 'probe.mod.zip');
eq('storedNameOf 缺 stored 时退回文件名', storedNameOf({ name: 'P', file: 'mods/x.zip' }), 'x.zip');
eq('模组地址按存储键', modAddrOf({ name: 'P', file: 'mods/x.zip', stored: 'probe.mod.zip' }), 'mod:probe.mod.zip');
const { itemsOfMods } = await load('restore/plan/items.ts', 'restore-duplicate-mods');
const duplicateMods = {
  manifest: { mods: { items: [
    { name: 'A', file: 'mods/a.zip', stored: 'same.zip' },
    { name: 'B', file: 'mods/b.zip', stored: 'same.zip' },
  ] } },
  has: () => true,
};
let duplicateRejected = false;
try { itemsOfMods(duplicateMods, {}); } catch (error) { duplicateRejected = error.id === 'bundleAddressMismatch'; }
check('重复模组存储地址在计划阶段拒绝', duplicateRejected);
eq('isNewer 高位更大', isNewer('1.1.0', '1.0.0'), true);
eq('isNewer 相同', isNewer('1.0.0', '1.0.0'), false);
eq('isNewer 位数不同按缺位补零', isNewer('0.5.12.13', '0.5.13'), false);

/* ---------- 包解析与计划 ---------- */

const MOD_BYTES = encoder.encode('PK\u0003\u0004probe');
const KEYS = { items: [{ a: 'ls:dolFeats', v: '{}' }, { a: 'ls:advbkProbeKey', v: '1' }] };
const SAVES = {
  engine: 'idb',
  saves: [{ slot: 0, data: { index: 0 } }],
  details: [{ slot: 0, data: { idx: 3, date: 1761700000000, title: '探针存档', metadata: { saveId: 54008 } } }],
  legacy: null,
};
const IDB = {
  dbs: [{
    name: 'someone-else',
    version: 1,
    stores: [{ name: 'store', keyPath: 'id', autoIncrement: false, indexes: [], records: [{ key: 'k', value: 'v' }] }],
  }],
};
const LISTS = { order: ['probe.mod.zip'], hidden: null };

const PACK = {
  'keys.json': json(KEYS),
  'saves.json': json(SAVES),
  'idb.json': json(IDB),
  'mods.json': json(LISTS),
  'mods/probe.zip': MOD_BYTES,
};

/** 清单一律按包内文件现算：分区大小与 CRC 必须和中央目录对得上，否则打开就被拦下 */
function manifestOf(overrides = {}) {
  const section = (id, file, entries, extra = {}) => ({
    id,
    file,
    entries,
    bytes: PACK[file].length,
    crc32: hex32(crc32(PACK[file])),
    ...extra,
  });
  return {
    app: 'AdvancedBackup',
    format: 1,
    createdAt: '2026-01-01T00:00:00.000Z',
    game: '0.5.12.13',
    mod: '1.0.0',
    options: { compression: 'none', skipCompressed: false },
    sections: [
      section('keys', 'keys.json', KEYS.items.length),
      // 一份 saves + 一份 details = 两条记录，但只有一个槽
      section('saves', 'saves.json', 2, { slots: 1 }),
      section('idb', 'idb.json', IDB.dbs.length, { dbs: IDB.dbs.length }),
      section('mods', 'mods.json', 1),
    ],
    mods: {
      items: [{
        name: 'Probe',
        version: '1.2.0',
        nick: { cn: '探针', en: 'Probe' },
        file: 'mods/probe.zip',
        stored: 'probe.mod.zip',
        sha256: 'a'.repeat(64),
        bytes: MOD_BYTES.length,
        crc32: hex32(crc32(MOD_BYTES)),
      }],
    },
    blobs: [],
    index: {
      keys: KEYS.items.map(entry => ({ a: entry.a, b: entry.v.length + 2 })),
      saves: [{ slot: 0, title: '探针存档', date: 1761700000000, id: 54008, b: 40 }],
      legacy: false,
      dbs: [{ name: 'someone-else', b: 60 }],
    },
    ...overrides,
  };
}

function buildZip(overrides = {}, drop = []) {
  const files = { ...PACK, 'manifest.json': json(manifestOf()), ...overrides };
  return zipBytes(
    Object.entries(files)
      .filter(([name]) => !drop.includes(name))
      .map(([name, data]) => ({ name, data, method: 0 })),
  );
}

const bundle = await openBundle(buildZip());
for (const address of ['ls:%61', 'ss:folder%2fkey', 'ls:bad%']) {
  for (const field of ['index', 'skipped']) {
    const manifest = manifestOf();
    if (field === 'index') manifest.index.keys[0].a = address;
    else manifest.options.skipped = [address];
    const rejected = await openBundle(buildZip({ 'manifest.json': json(manifest) }))
      .then(() => false, error => error.id === 'bundleShape');
    check(`恢复前拒绝 ${field} 中未经规范转义的键地址 ${address}`, rejected);
  }
}
eq('manifest 原样读出', bundle.manifest.app, 'AdvancedBackup');
eq('包内条目可枚举', bundle.has('mods/probe.zip'), true);
eq('readJson 能解分区', (await bundle.readJson('saves.json')).saves[0].slot, 0);
eq('缺条目时 has 为假', bundle.has('other.json'), false);

const plan = await planRestore({ bundle, mode: 'merge' });
eq('计划列出全部可恢复地址', [...plan.available].sort(), [
  'idb:someone-else',
  'ls:advbkProbeKey',
  'ls:dolFeats',
  'mod:probe.mod.zip',
  'modlist:order',
  'save:idb/0',
]);
eq('分组按地址重算', plan.items.find(item => item.addr === 'ls:dolFeats').group, 'progress/feats');
eq('模组分组按清单来源层', plan.items.find(item => item.addr === 'mod:probe.mod.zip').group, 'mods/external');
// 恢复页的行要与导出页同构：存档带标题 / 时间 / ID，模组带昵称
eq(
  '存档条目带上标题、时间与 ID',
  (() => {
    const item = plan.items.find(entry => entry.addr === 'save:idb/0');
    return [item.label, item.mtime, item.saveId];
  })(),
  ['探针存档', 1761700000000, 54008],
);
eq('模组条目带上昵称', plan.items.find(item => item.addr === 'mod:probe.mod.zip').nick, { cn: '探针', en: 'Probe' });
eq('未识别库归其他', plan.items.find(item => item.addr === 'idb:someone-else').group, 'other');
eq('干净包没有警告', plan.warnings, []);
// 树只用了索引：分区要到写入前才读，选包不必等上百 MB 的 idb.json
eq('计划阶段不解分区', Object.keys(plan.sections).length, 0);
const loaded = await plan.loadSections();
eq('写入前加载分区', loaded.saves.saves[0].slot, 0);
eq('分区读一次就缓存', await plan.loadSections(), loaded);
for (const format of [1, 2]) {
  const compatible = await openBundle(buildZip({ 'manifest.json': json(manifestOf({ format })) }));
  const legacyPlan = await planRestore({ bundle: compatible, mode: 'merge' });
  legacyPlan.sections = await legacyPlan.loadSections();
  eq(`v${format} 按登记的 idb.json 兼容读库`,
    (await (await openDbSections(legacyPlan))('someone-else')).stores[0].records,
    [{ key: 'k', value: 'v' }]);
}

const v3DbFile = 'idb/collision~2.json';
const v3DbBytes = json(IDB.dbs[0]);
const v3Manifest = manifestOf({ format: 3 });
v3Manifest.sections[2] = {
  id: 'idb', db: IDB.dbs[0].name, file: v3DbFile, entries: 1, records: 1, bytes: v3DbBytes.length, crc32: hex32(crc32(v3DbBytes)),
};
const v3ZipBundle = await openBundle(buildZip({ 'manifest.json': json(v3Manifest), [v3DbFile]: v3DbBytes }));
const v3ZipPlan = await planRestore({ bundle: v3ZipBundle, mode: 'merge' });
v3ZipPlan.sections = await v3ZipPlan.loadSections();
check('实际 v3 包不读取旧式整库分区', !v3ZipPlan.sections.idb);
eq('实际 v3 包通过清单选择改名的库分区', (await (await openDbSections(v3ZipPlan))('someone-else')).stores[0].records,
  [{ key: 'k', value: 'v' }]);

// 索引是第二份数据：它建出来的条目必须与完整分区建出来的逐项对齐
const rowKey = item => [
  item.addr,
  item.kind,
  item.label ?? '',
  item.mtime ?? 0,
  item.saveId ?? 0,
  item.order ?? -1,
].join('|');
const viaSections = itemsOfPackage(bundle, loaded, makeGroupContext(currentOrigin()));
eq('索引与完整分区建树一致', plan.items.map(rowKey).sort(), viaSections.map(rowKey).sort());
check('索引条目带体积', plan.items.every(item => typeof item.bytes === 'number'));

/* ---------- 部分包：导出时跳过的地址受保护 ---------- */
// 这些地址不在包里，本机却有；镜像若拿它们当「多余」就会删掉唯一一份数据
const partialBundle = await openBundle(buildZip({
  'manifest.json': json(manifestOf({
    options: { compression: 'none', skipCompressed: false, partial: true, skipped: ['save:idb/0'] },
  })),
}));
const partialPlan = await planRestore({ bundle: partialBundle, mode: 'clean' });
check('部分包带缺口警告', partialPlan.warnings.some(warning => warning.code === 'partial-package'));
check('跳过地址进入保护集', partialPlan.protected.has('save:idb/0'));
const partialLocal = [
  { addr: 'save:idb/0', kind: 'save', group: 'saves/manual' },
  { addr: 'ls:only-local', kind: 'ls', group: 'settings/global' },
];
const guarded = new Set([...partialPlan.available, ...partialPlan.protected]);
const partialCandidates = mirrorCandidates(partialLocal, guarded, true, 'all');
check('跳过地址不参与镜像删除', !partialCandidates.some(item => item.addr === 'save:idb/0'));
check('未勾选的其他条目仍进删除名单', partialCandidates.some(item => item.addr === 'ls:only-local'));

/* ---------- 边读边交：本机扫描还没落地，已读出的段先上树 ---------- */

async function waitFor(predicate, ms = 2000) {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    if (predicate()) return true;
    await new Promise(done => setTimeout(done, 5));
  }
  return predicate();
}

let releaseScan;
const scanLands = new Promise(resolve => {
  releaseScan = resolve;
});
const parts = [];
const streaming = planRestore({
  bundle,
  mode: 'merge',
  scanned: scanLands,
  onItems: part => parts.push([...part]),
});
// 索引条目不等本机扫描；模组与两份列表要按本机现状补版本对照，排在它们之后
check('本机扫描未落地时先交索引条目', await waitFor(() => parts.length >= 1), `${parts.length} 批`);
check('先交的批次里不含模组', parts.flat().every(item => item.kind !== 'mod'));
releaseScan({ items: [] });
const streamed = await streaming;
const flat = parts.flat();
eq('分段交出的条目与计划一致', flat.map(item => item.addr), streamed.items.map(item => item.addr));
check('交出的是计划里的同一批对象', flat.every(item => streamed.items.includes(item)));

const scanned = {
  items: [
    { addr: 'save:idb/0', kind: 'save', group: 'saves' },
    { addr: 'save:idb/3', kind: 'save', group: 'saves' },
    { addr: 'mod:probe.mod.zip', kind: 'mod', group: 'mods/external' },
    { addr: 'mod:local-only.mod.zip', kind: 'mod', group: 'mods/external' },
    { addr: 'ls:advbkProbeKey', kind: 'ls', group: 'other' },
    { addr: 'ls:extra', kind: 'ls', group: 'other' },
  ],
};
// 计数对象按分类名排序后再比：属性顺序不影响语义，但 JSON.stringify 会
const counts = value => Object.fromEntries(Object.entries(value).sort(([left], [right]) => left.localeCompare(right)));

const planned = await planRestore({ bundle, mode: 'clean', scanned });
eq('计划带上本机现状供删除预告用', planned.local.length, scanned.items.length);

// 删除名单只看勾选：本机有、这次没勾的一律算多余（干净 = 还原到包里的状态）
const picked = new Set(['save:idb/0', 'mod:probe.mod.zip', 'ls:advbkProbeKey']);
eq(
  '没勾选的本机条目按分类计数',
  counts(forecastDeletions(planned.local, picked, true, 'all')),
  counts({ saves: 1, mods: 1, other: 1 }),
);
// 包内根本没带的分类也照删——这是新语义与「按分类圈范围」的分界
eq(
  '包内没有的分类同样计入',
  counts(forecastDeletions(planned.local, new Set(), true, 'all')),
  counts({ saves: 2, mods: 2, other: 2 }),
);

// 删除范围：干净是整机，合并与补缺不删，覆盖只碰手动存档 / 模组包 / 解密口令
eq('干净恢复默认只删除已分类数据', mirrorScopeOf('clean', planned.items, picked), 'classified');
eq('勾选删除未分类数据后干净恢复范围包含其他', mirrorScopeOf('clean', planned.items, picked, true), 'all');
eq(
  '合并与补缺不删任何东西',
  [mirrorScopeOf('merge', planned.items, picked), mirrorScopeOf('missing', planned.items, picked)],
  [null, null],
);
const overwriteScope = mirrorScopeOf('overwrite', planned.items, picked);
eq('覆盖只把手动存档 / 模组包 / 解密口令纳入范围', [...overwriteScope], ['mods/external']);
eq(
  '自动存档与「其他」不进删除范围',
  counts(forecastDeletions(planned.local, picked, true, overwriteScope)),
  counts({ mods: 1 }),
);
eq(
  '整组未勾时这组当作不存在',
  mirrorScopeOf('overwrite', planned.items, new Set(['save:idb/0', 'ls:advbkProbeKey'])),
  null,
);

// 手动存档：勾了其中一槽，未勾的与包内没有的手动槽都删；自动槽不删
const localSaves = [
  { addr: 'save:idb/0', kind: 'save', group: 'saves' },
  { addr: 'save:idb/2', kind: 'save', group: 'saves/manual' },
  { addr: 'save:idb/5', kind: 'save', group: 'saves/manual' },
];
const packManual = [{ addr: 'save:idb/2', kind: 'save', group: 'saves/manual' }];
const manualScope = mirrorScopeOf('overwrite', packManual, new Set(['save:idb/2']));
eq(
  '手动存档只留勾选的槽',
  counts(forecastDeletions(localSaves, new Set(['save:idb/2']), true, manualScope)),
  counts({ saves: 1 }),
);
eq('手动存档整组未勾时不动', mirrorScopeOf('overwrite', packManual, new Set()), null);

// 「保留本模组」：默认豁免，关掉之后本模组的包与数据也会被删
const selfItems = [
  { addr: 'mod:AdvancedBackup.mod.zip', kind: 'mod', group: 'mods/external', flags: { self: true } },
  { addr: 'ls:AdvancedBackup:settings', kind: 'ls', group: 'moddata/AdvancedBackup', flags: { self: true } },
];
eq('默认保留本模组', counts(forecastDeletions(selfItems, new Set(), true, 'all')), {});
eq('关掉保留后本模组也删', counts(forecastDeletions(selfItems, new Set(), false, 'all')), counts({ mods: 1, moddata: 1 }));

// 注入的模组不在存储层里，永远不进删除名单；快照库属于本模组，跟着「保留本模组」走
const untouchable = [
  { addr: 'mod:inj.mod.zip', kind: 'mod', group: 'mods/injected', flags: { injected: true } },
  { addr: 'idb:AdvancedBackup', kind: 'idb', group: 'moddata/AdvancedBackup' },
];
eq('注入模组永不参与镜像', counts(forecastDeletions([untouchable[0]], new Set(), false, 'all')), {});
eq('默认保留快照库', counts(forecastDeletions([untouchable[1]], new Set(), true, 'all')), {});
eq('关掉保留后快照库进删除名单', counts(forecastDeletions([untouchable[1]], new Set(), false, 'all')), counts({ moddata: 1 }));

const newer = await openBundle(buildZip({
  'manifest.json': json(manifestOf({ mod: '9.0.0' })),
}));
const newerPlan = await planRestore({ bundle: newer, mode: 'merge' });
eq('包版本更高时给警告', newerPlan.warnings.map(item => item.code), ['newer-package']);

// 数据块缺失不阻断建树：它只影响写入，树上该出现的行照常出现
const broken = await openBundle(buildZip({
  'manifest.json': json(manifestOf({
    blobs: [{ sha256: 'b'.repeat(64), file: 'data/missing.bin', bytes: 10 }],
  })),
}));
const brokenPlan = await planRestore({ bundle: broken, mode: 'merge' });
eq('登记了但缺文件时给警告', brokenPlan.warnings.map(item => item.code), ['missing-entry']);

/* ---------- 错误码 ---------- */

async function errorOf(bytes) {
  try {
    await openBundle(bytes);
    return 'no-error';
  } catch (error) {
    return error.code ?? error.message;
  }
}

eq('非 zip 报 zip', await errorOf(encoder.encode('not a zip at all')), 'zip');
eq('缺 manifest 报 manifest', await errorOf(zipBytes([{ name: 'a.txt', data: encoder.encode('x'), method: 0 }])), 'manifest');
eq('app 不符报 manifest', await errorOf(buildZip({ 'manifest.json': json(manifestOf({ app: 'Other' })) })), 'manifest');
eq('更高格式报 manifest', await errorOf(buildZip({ 'manifest.json': json(manifestOf({ format: 3 })) })), 'manifest');
eq('格式号为 0 报 manifest', await errorOf(buildZip({ 'manifest.json': json(manifestOf({ format: 0 })) })), 'manifest');
eq('manifest 非 JSON 报 json', await errorOf(buildZip({ 'manifest.json': encoder.encode('{oops') })), 'json');

// 不解压也能发现包被动过：改一个字节、抽掉一个文件、索引与分区不同源
const tampered = PACK['keys.json'].slice();
tampered[0] ^= 0x01;
eq('分区 CRC 不符报 verify', await errorOf(buildZip({ 'keys.json': tampered })), 'verify');
eq('分区缺失报 verify', await errorOf(buildZip({}, ['keys.json'])), 'verify');
eq(
  '索引条数与分区不符报 verify',
  await errorOf(buildZip({
    'manifest.json': json(manifestOf({ index: { keys: [], saves: [], legacy: false, dbs: [] } })),
  })),
  'verify',
);

// 载荷被换掉、中央目录没动：打开时看不出来，读到分区才发现。
// 判据是「实际字节的 CRC」，与「清单与中央目录对不上」是两件事。
function corruptPayload(zip, needle) {
  for (let at = 0; at + needle.length <= zip.length; at++) {
    let hit = true;
    for (let index = 0; index < needle.length; index++) {
      if (zip[at + index] !== needle[index]) {
        hit = false;
        break;
      }
    }
    if (!hit) continue;
    const copy = zip.slice();
    copy[at] ^= 0x01;
    return copy;
  }
  throw new Error('payload not found');
}

const payloadBroken = await openBundle(corruptPayload(buildZip(), PACK['keys.json']));
let payloadError = 'no-error';
try {
  await payloadBroken.readJson('keys.json');
} catch (error) {
  payloadError = `${error.code}:${error.id}`;
}
eq('载荷损坏在读取时报 CRC 不符', payloadError, 'verify:bundleCrcMismatch');

// 槽数 / 库数与索引精确对照：索引少一条也要拦（旧判据只查「索引多出来」）
const withCounts = patch => {
  const base = manifestOf();
  return json({
    ...base,
    sections: base.sections.map(section => (section.id in patch ? { ...section, ...patch[section.id] } : section)),
  });
};
eq('存档槽数与索引不符报 verify', await errorOf(buildZip({ 'manifest.json': withCounts({ saves: { slots: 2 } }) })), 'verify');
eq('存档槽数与索引一致时通过', await errorOf(buildZip({ 'manifest.json': withCounts({ saves: { slots: 1 } }) })), 'no-error');
eq('库数与索引不符报 verify', await errorOf(buildZip({ 'manifest.json': withCounts({ idb: { dbs: 0 } }) })), 'verify');
eq('库数与索引一致时通过', await errorOf(buildZip({ 'manifest.json': withCounts({ idb: { dbs: IDB.dbs.length } }) })), 'no-error');
eq(
  '老包没有槽数时按上界放行',
  await errorOf(buildZip({
    'manifest.json': json({
      ...manifestOf(),
      sections: manifestOf().sections.map(section => {
        const { slots, dbs, ...rest } = section;
        return rest;
      }),
    }),
  })),
  'no-error',
);

/* ---------- 报告 ---------- */

const report = {
  mode: 'merge',
  applied: { saves: 2, mods: 1 },
  skipped: { progress: 3 },
  failures: Array.from({ length: 7 }, (_, index) => ({ category: 'mods', item: `m${index}`, error: '坏了' })),
  warnings: [{ code: 'newer-package' }],
  needsReload: true,
};
eq('summarize 汇总四类计数', summarize(report), { applied: 3, skipped: 3, failed: 7, warnings: 1 });
eq('failureLines 默认截断到 5 条', failureLines(report.failures).length, 5);
eq('failureLines 带条目名', failureLines(report.failures)[0], 'm0：坏了');

// 「别覆盖自己」只在正本里成立；恢复包在跑时包里那份正本必须照装
check('正本里同版本跳过自己', skipsSelf({ name: 'AdvancedBackup', version: '1.0.0' }, false, '1.0.0'));
check('正本里旧版本也跳过', skipsSelf({ name: 'AdvancedBackup', version: '0.9.0' }, false, '1.0.0'));
check('正本里新版本照装', !skipsSelf({ name: 'AdvancedBackup', version: '1.1.0' }, false, '1.0.0'));
check('恢复包在跑时照装正本', !skipsSelf({ name: 'AdvancedBackup', version: '1.0.0' }, true, '1.0.0'));
check('别的模组不受影响', !skipsSelf({ name: 'OtherMod', version: '0.1.0' }, false, '1.0.0'));

// 列表里只留真正装得上的：包里带着这台机器没有的模组名时不能写进列表
eq(
  '未安装的名字被剔掉',
  keepInstalled(['probe.mod.zip', 'ghost.mod.zip', 'probe-copy.mod.zip'], new Set(['probe.mod.zip', 'probe-copy.mod.zip'])),
  ['probe.mod.zip', 'probe-copy.mod.zip'],
);
eq('全都没装就是空列表', keepInstalled(['ghost.mod.zip'], new Set()), []);
eq('顺序保持不变', keepInstalled(['b.zip', 'a.zip'], new Set(['a.zip', 'b.zip'])), ['b.zip', 'a.zip']);

// 图像包排序是「一条记录存一个数组」：合并要在数组层面做，记录级 put 等于整段替换
eq('图像包排序以本机顺序为基准合并', mergeOrderList(['a', 'b'], ['b', 'c']), ['a', 'b', 'c']);
eq('本机没有排序时照抄包内', mergeOrderList([], ['x', 'y']), ['x', 'y']);
eq('包内没有新类型时保持本机原样', mergeOrderList(['a', 'b'], ['a']), ['a', 'b']);

// 快照库一律不写：本机的回滚点不能被包里的那份覆盖；恢复包自己跑恢复时例外
check('恢复跳过快照库', skipsDb('idb:AdvancedBackup', false));
check('恢复包自己跑时不跳过', !skipsDb('idb:AdvancedBackup', true));
check('别的库照写', !skipsDb('idb:degrees-of-lewdity', false) && !skipsDb('idb:maplebirch', false));

// 干净恢复的镜像名单：注入的模组不在存储层里，删不掉，也不该算进「已删除」
const mirrorLocal = [
  { addr: 'mod:a.mod.zip', kind: 'mod', group: 'mods/external' },
  { addr: 'mod:inj.mod.zip', kind: 'mod', group: 'mods/injected', flags: { injected: true } },
  { addr: 'ls:weather', kind: 'ls', group: 'progress/world' },
];
eq(
  '镜像名单跳过注入的模组',
  mirrorCandidates(mirrorLocal, new Set(['ls:weather']), true, 'all').map(item => item.addr),
  ['mod:a.mod.zip'],
);

// 列表写入优先走控制器：2.21 起键名由 loaderKeyConfig 决定，只有控制器能解析改名后的键
const listCalls = [];
globalThis.window = {
  modModLoadController: {
    overwriteModIndexDBModList: list => { listCalls.push(['order', list]); },
    overwriteModIndexDBHiddenModList: list => { listCalls.push(['hidden', list]); },
  },
};
await writeModList('modlist:order', ['a.mod.zip', 'a.mod.zip']);
await writeModList('modlist:hidden', ['b.mod.zip']);
// 控制器拒收重复项（只打日志、不写），交出去之前必须先去重
eq('列表写入走控制器且已去重', listCalls, [['order', ['a.mod.zip']], ['hidden', ['b.mod.zip']]]);

// 接口不在就退回直写存储：Node 里没有 IndexedDB，直写必然失败，正好证明没再走控制器
delete globalThis.window.modModLoadController.overwriteModIndexDBModList;
let fellBack = false;
try {
  await writeModList('modlist:order', ['c.mod.zip']);
} catch {
  fellBack = true;
}
check('接口不在时退回直写存储', fellBack && listCalls.length === 2);

/* ---------- 整步失败要覆盖它碰过的全部分类 ---------- */

// 键这一步横跨四个一级分类：整步抛错时只记 settings，其余三类会被镜像误删
const keyItems = [
  { addr: 'ls:dolFeats', kind: 'ls', group: 'progress/feats' },
  { addr: 'ls:dolTheme', kind: 'ls', group: 'settings/theme' },
  { addr: 'ss:degrees-of-lewdity.state', kind: 'ss', group: 'session/state' },
  { addr: 'ls:advbkProbeKey', kind: 'ls', group: 'other/127.0.0.1' },
  { addr: 'idb:probe', kind: 'idb', group: 'moddata/探针' },
];
const allAddr = new Set(keyItems.map(item => item.addr));
eq(
  '键这一步横跨全部分类',
  categoriesOfKinds(keyItems, allAddr, ['ls', 'ss']).sort(),
  ['other', 'progress', 'session', 'settings'],
);
eq('整库这一步按自己的种类算', categoriesOfKinds(keyItems, allAddr, ['idb']), ['moddata']);
eq('没选中的条目不算', categoriesOfKinds(keyItems, new Set(['ls:dolTheme']), ['ls', 'ss']), ['settings']);

/* ---------- 禁用优先：两份列表不能有交集 ---------- */

// 宿主只看顺序列表，同时出现在两份列表里等于把「禁用」的模组又启用了
eq('禁用项从启用列表移除', withoutDisabled(['a.mod.zip', 'b.mod.zip', 'c.mod.zip'], ['b.mod.zip']), ['a.mod.zip', 'c.mod.zip']);
eq('没有交集时原样返回', withoutDisabled(['a.mod.zip'], ['b.mod.zip']), ['a.mod.zip']);
eq('禁用列表为空时原样返回', withoutDisabled(['a.mod.zip', 'b.mod.zip'], []), ['a.mod.zip', 'b.mod.zip']);

/* ---------- 顺序列表对账：干净恢复未勾选 order 时不能停用本机全部模组 ---------- */

eq('没有顺序列表时已装模组全部写回', reconciledOrder([], ['a.mod.zip', 'b.mod.zip'], []), ['a.mod.zip', 'b.mod.zip']);
eq('已有顺序在前，缺的补在后面', reconciledOrder(['b.mod.zip'], ['a.mod.zip', 'b.mod.zip'], []), ['b.mod.zip', 'a.mod.zip']);
eq('禁用项不进启用列表', reconciledOrder(['a.mod.zip', 'c.mod.zip'], ['a.mod.zip', 'b.mod.zip', 'c.mod.zip'], ['b.mod.zip']), ['a.mod.zip', 'c.mod.zip']);
eq('列表中的无效条目被清除', reconciledOrder(['a.mod.zip', 'gone.mod.zip'], ['a.mod.zip'], []), ['a.mod.zip']);
eq('全部禁用时不写任何名字', reconciledOrder([], ['a.mod.zip', 'b.mod.zip'], ['a.mod.zip', 'b.mod.zip']), []);

// 禁用列表同样清除多余名字：保留已卸载包的名字会使下次「启用」多出一项
eq('禁用列表只留还装着的', reconciledHidden(['a.mod.zip', 'gone.mod.zip'], ['a.mod.zip', 'b.mod.zip'], []), ['a.mod.zip']);
eq('禁用列表全都没装就是空', reconciledHidden(['gone.mod.zip'], ['a.mod.zip'], []), []);
// 交集：宿主只读启用列表，实际状态是启用，因此重复项从禁用列表移除
eq(
  '与启用重复的从禁用列表移除',
  reconciledHidden(['a.mod.zip', 'b.mod.zip'], ['a.mod.zip', 'b.mod.zip'], ['a.mod.zip']),
  ['b.mod.zip'],
);

// 不变量：启用 ∪ 禁用 = 已安装，且两份不相交。四种模式写出来的列表都过这一条
for (const [label, enabled, hidden, installed] of [
  ['干净没勾列表', [], [], ['a.mod.zip', 'b.mod.zip']],
  ['覆盖替换成包内', ['a.mod.zip'], [], ['a.mod.zip', 'b.mod.zip']],
  ['合并并集含无效条目', ['a.mod.zip', 'gone.mod.zip'], [], ['a.mod.zip', 'b.mod.zip']],
  ['禁用与启用混着', ['a.mod.zip'], ['b.mod.zip'], ['a.mod.zip', 'b.mod.zip']],
  ['两份列表重复', ['a.mod.zip'], ['a.mod.zip', 'b.mod.zip'], ['a.mod.zip', 'b.mod.zip']],
]) {
  const blocked = reconciledHidden(hidden, installed, enabled);
  const order = reconciledOrder(enabled, installed, blocked);
  const sum = [...new Set([...order, ...blocked])].sort();
  eq(`两份列表合起来正好等于已装（${label}）`, sum, [...installed].sort());
  eq(`两份列表不重叠（${label}）`, order.filter(name => blocked.includes(name)), []);
}

eq('已经一致时结果不变', reconciledOrder(['a.mod.zip'], ['a.mod.zip'], []), ['a.mod.zip']);

/* ---------- 镜像：清空的库进待删标记 ---------- */

const { mirrorPlan } = await load('restore/clean.ts', 'restore-clean');
const { clearPendingDrop, readPendingDrop } = await load('store/pending-drop.ts', 'restore-pending');

// 镜像会真的去删：给 localStorage 一个能读能删的存储，IndexedDB 只留「库不存在」
const area = new Map([['abDropKey', 'x']]);
globalThis.window = {
  localStorage: {
    get length() {
      return area.size;
    },
    key: index => [...area.keys()][index] ?? null,
    getItem: key => (area.has(key) ? area.get(key) : null),
    setItem: (key, value) => {
      area.set(key, String(value));
    },
    removeItem: key => {
      if (key === 'abDropKey' && globalThis.__abFailDelete) throw new Error('delete failed');
      area.delete(key);
    },
  },
};
globalThis.indexedDB = { databases: async () => [] };

const mirrorItems = [
  { addr: 'idb:abDropDb', kind: 'idb', group: 'moddata/Gone' },
  { addr: 'idb:degrees-of-lewdity', kind: 'idb', group: 'other/host' },
  { addr: 'idb:AdvancedBackup', kind: 'idb', group: 'moddata/AdvancedBackup' },
  { addr: 'ls:abDropKey', kind: 'ls', group: 'other/host' },
];

async function runMirror(overrides = {}) {
  const { keepSelf, scope, ...options } = { keepSelf: true, scope: 'all', failed: new Set(), selfPack: false, ...overrides };
  const candidates = mirrorCandidates(mirrorItems, new Set(), keepSelf, scope);
  return mirrorPlan({ candidates, ...options });
}

clearPendingDrop();
const cleanRun = await runMirror();
eq('干净恢复把清空的库名记进标记', readPendingDrop(), ['abDropDb']);
check('键照常删掉', !area.has('abDropKey'));
eq('游戏库与快照库不进标记', readPendingDrop().filter(name => name !== 'abDropDb'), []);
eq('库清不掉时不计入已删除', cleanRun.deleted.moddata, undefined);

clearPendingDrop();
await runMirror({ selfPack: true });
eq('恢复包自己跑时不写标记', readPendingDrop(), []);

clearPendingDrop();
await runMirror({ failed: new Set(['moddata']) });
eq('写入失败的分类不写标记', readPendingDrop(), []);

// 快照库属于本模组的数据：勾着「保留本模组」时留着，关掉才随本模组一起删
clearPendingDrop();
await runMirror({ keepSelf: false });
eq('关掉保留本模组后快照库进标记', readPendingDrop(), ['abDropDb', 'AdvancedBackup']);

// 覆盖模式只在那三组里删，idb 条目落在别处，不产生库候选
clearPendingDrop();
await runMirror({ scope: new Set(['saves/manual']) });
eq('覆盖模式不产生库候选', readPendingDrop(), []);

// 删除失败必须进入报告，不能与「原本不存在」共用 false。
globalThis.__abFailDelete = true;
area.set('abDropKey', 'x');
const failedDelete = await runMirror();
eq('删除失败写入对应分类', failedDelete.failures.map(entry => [entry.category, entry.item, entry.error.id]), [['other', 'ls:abDropKey', 'deleteFailed']]);
eq('删除失败不累计删除数', failedDelete.deleted.other, undefined);
check('删除失败保留原值', area.get('abDropKey') === 'x');
globalThis.__abFailDelete = false;

const { removeAddr } = await load('store/address.ts', 'restore-remove-addr');
eq('原本不存在与删除失败分开', await removeAddr('ls:absent'), { status: 'absent' });
eq('实际删除返回成功', await removeAddr('ls:abDropKey'), { status: 'deleted' });

delete globalThis.__abFailDelete;
delete globalThis.indexedDB;
delete globalThis.window;
check('清理探针全局', typeof globalThis.indexedDB === 'undefined' && typeof globalThis.window === 'undefined');
