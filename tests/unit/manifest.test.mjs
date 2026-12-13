import { load, check, eq } from '../support/unit.mjs';

const { createManifest, parseManifest, dbFilesOf, MANIFEST_APP, FORMAT_WRITE } = await load('core/manifest.ts', 'manifest');

const base = createManifest({
  game: '0.5.12.13',
  mod: '1.0.0',
  options: { compression: 'standard', skipCompressed: true },
  createdAt: '2026-10-27T00:00:00.000Z',
});

eq('应用名', MANIFEST_APP, 'AdvancedBackup');
eq('格式号', FORMAT_WRITE, 3);
eq('新建清单的格式号', base.format, 3);

const round = parseManifest(JSON.parse(JSON.stringify(base)));
check('自建清单可被解析', round.ok, round.ok ? '' : round.error);
if (round.ok) eq('解析后保持一致', round.manifest.createdAt, base.createdAt);

const withSections = parseManifest({
  ...base,
  sections: [{ id: 'saves', file: 'saves.json', entries: 3, bytes: 100, crc32: '0a1b2c3d' }],
  mods: { items: [{ name: 'X', file: 'mods/X.zip', sha256: 'ff', bytes: 1, crc32: 'deadbeef' }] },
  blobs: [{ sha256: 'aa', file: 'data/aa.bin', bytes: 2 }],
});
check('带分区的清单可解析', withSections.ok, withSections.ok ? '' : withSections.error);

const index = { keys: [{ a: 'ls:probe', b: 12 }], saves: [{ slot: 0, b: 30 }], legacy: false, dbs: [{ name: 'db', b: 99 }] };
const withIndex = parseManifest({ ...base, index });
check('带索引的清单可解析', withIndex.ok, withIndex.ok ? '' : withIndex.error);
if (withIndex.ok) eq('索引原样保留', withIndex.manifest.index.saves[0].b, 30);

// 存档名称是后加的可选字段：新包带它，旧包不带，两种都要能读
const named = parseManifest({ ...base, index: { ...index, saves: [{ slot: 0, id: 31895, name: '我的进度', b: 30 }] } });
check('索引带存档名称可解析', named.ok, named.ok ? '' : named.error);
if (named.ok) eq('存档名称随索引保留', named.manifest.index.saves[0].name, '我的进度');
const legacyIndex = parseManifest({ ...base, index: { ...index, saves: [{ slot: 0, id: 31895, b: 30 }] } });
check('没有名称的旧索引照常可读', legacyIndex.ok && legacyIndex.manifest.index.saves[0].name === undefined,
  JSON.stringify(legacyIndex));
const negativeMetadata = parseManifest({
  ...base, index: { ...index, saves: [{ slot: 0, date: -1, id: -42, b: 30 }] },
});
check('负时间戳与负存档 ID 作为合法元数据保留', negativeMetadata.ok, JSON.stringify(negativeMetadata));
if (negativeMetadata.ok) eq('负元数据原值保留',
  [negativeMetadata.manifest.index.saves[0].date, negativeMetadata.manifest.index.saves[0].id], [-1, -42]);

// 索引条目里的未知字段一律放行：旧版本读到新版本写的字段不能拒收整包
const future = parseManifest({ ...base, index: { ...index, saves: [{ slot: 0, b: 30, futureField: 'x' }] } });
check('索引条目的未知字段不拒绝', future.ok, future.ok ? '' : future.error);

// 读端接受 1 与 2：旧包必须继续能读
for (const format of [1, 2, 3]) {
  const old = parseManifest({ ...base, format });
  check(`格式 ${format} 可解析`, old.ok && old.manifest.format === format, JSON.stringify(old));
}

// v3：整库一库一条，分区上必须带库名；库文件名由清单给出
const dbSections = [
  { id: 'idb', file: 'idb/alpha.json', db: 'alpha', entries: 1, bytes: 10, crc32: '00000000' },
  { id: 'idb', file: 'idb/beta.json', db: 'beta', entries: 1, bytes: 20, crc32: '00000000' },
];
const withDbs = parseManifest({ ...base, sections: dbSections });
check('v3 整库分区可解析', withDbs.ok, withDbs.ok ? '' : withDbs.error);
eq('v3 库文件表', [...dbFilesOf({ format: 3, sections: dbSections })], [['alpha', 'idb/alpha.json'], ['beta', 'idb/beta.json']]);
eq('v2 没有库文件表', dbFilesOf({ format: 2, sections: [{ ...dbSections[0], file: 'idb.json', db: undefined }] }).size, 0);

for (const field of ['stored', 'version']) {
  const entry = { name: 'X', file: 'mods/X.zip', sha256: 'ff', bytes: 1, crc32: 'deadbeef', [field]: [] };
  check('模组字段类型异常被拒绝 ' + field, !parseManifest({ ...base, mods: { items: [entry] } }).ok);
}

const cases = [
  ['应用名不符', { ...base, app: 'dol-data-sync' }, 'app'],
  ['更高格式号', { ...base, format: 4 }, 'newer'],
  ['格式号不是整数', { ...base, format: 1.5 }, 'shape'],
  ['格式号为 0', { ...base, format: 0 }, 'shape'],
  ['格式号为负', { ...base, format: -1 }, 'shape'],
  ['不是对象', 'nope', 'shape'],
  ['缺少 sections', { ...base, sections: undefined }, 'shape'],
  ['缺少 mods', { ...base, mods: undefined }, 'shape'],
  ['分区缺 file', { ...base, sections: [{ id: 'saves' }] }, 'shape'],
  ['分区缺 crc32', { ...base, sections: [{ id: 'saves', file: 'saves.json', entries: 1, bytes: 1 }] }, 'shape'],
  ['模组缺 sha256', { ...base, mods: { items: [{ file: 'x' }] } }, 'shape'],
  ['模组缺 crc32', { ...base, mods: { items: [{ file: 'x', sha256: 'ff', bytes: 1 }] } }, 'shape'],
  ['blob 缺 sha256', { ...base, blobs: [{ file: 'x' }] }, 'shape'],
  ['缺少 index', { ...base, index: undefined }, 'shape'],
  ['index 不是对象', { ...base, index: [] }, 'shape'],
  ['index 键不是数组', { ...base, index: { ...index, keys: {} } }, 'shape'],
  ['index 键缺大小', { ...base, index: { ...index, keys: [{ a: 'ls:x' }] } }, 'shape'],
  ['index 存档缺槽号', { ...base, index: { ...index, saves: [{ b: 1 }] } }, 'shape'],
  ['index 存档槽号非整数', { ...base, index: { ...index, saves: [{ slot: 1.5, b: 1 }] } }, 'shape'],
  ['index 存档槽号超出安全整数范围', { ...base, index: { ...index, saves: [{ slot: 2 ** 53, b: 1 }] } }, 'shape'],
  ['index 存档名称不是字符串', { ...base, index: { ...index, saves: [{ slot: 0, name: 7, b: 1 }] } }, 'shape'],
  ['index 日期不是有限数', { ...base, index: { ...index, saves: [{ slot: 0, date: Infinity, b: 1 }] } }, 'shape'],
  ['index ID 不是有限数', { ...base, index: { ...index, saves: [{ slot: 0, id: NaN, b: 1 }] } }, 'shape'],
  ['index legacy 不是布尔', { ...base, index: { ...index, legacy: 'no' } }, 'shape'],
  ['index 库缺名字', { ...base, index: { ...index, dbs: [{ b: 1 }] } }, 'shape'],
  ['partial 不是布尔', { ...base, options: { ...base.options, partial: 'yes' } }, 'shape'],
  ['skipped 不是数组', { ...base, options: { ...base.options, skipped: 'ls:a' } }, 'shape'],
  ['skipped 含非字符串', { ...base, options: { ...base.options, skipped: [1] } }, 'shape'],
  ['v3 整库分区缺库名', { ...base, sections: [{ ...dbSections[0], db: undefined }] }, 'shape'],
  ['分区库名不是字符串', { ...base, sections: [{ ...dbSections[0], db: 1 }] }, 'shape'],
];

for (const [name, input, error] of cases) {
  const result = parseManifest(input);
  check(`${name} 被拒绝`, result.ok === false && result.error === error, JSON.stringify(result));
}
