// 图编码：标记形状、转义层、引用表、数据块与失败策略
import { load, check, eq } from '../support/unit.mjs';
import { installDomStubs } from '../support/dom.mjs';
import { makeRoundTrip } from '../support/graph.mjs';

installDomStubs();

const { encodeValue, collectBlobRefs } = await load('pack/encode.ts', 'graph-encode');
const { createDecoder } = await load('pack/decode.ts', 'graph-encode-decode');
const { BlobTable } = await load('pack/blob.ts', 'graph-encode-blob');
const { bytesToBase64 } = await load('core/format.ts', 'graph-encode-format');
const { assertSupported, countRefs, fieldOfEncoded, isEncodedArray } = await load('pack/graph.ts', 'graph-encode-graph');
const { validateEncoded } = await load('pack/validate.ts', 'graph-encode-validate');

const roundTrip = makeRoundTrip(encodeValue, createDecoder, BlobTable);

/** 打包块按块交出，测试里拼回一条比对 */
function flattenPacked(parts) {
  const total = parts.reduce((sum, part) => sum + part.length, 0);
  const out = new Uint8Array(total);
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}

async function encode(value) {
  const blobs = new BlobTable();
  return { encoded: await encodeValue(value, blobs, 'probe'), blobs };
}

/* ---------- 标量 ---------- */
eq('undefined 有标记', (await encode(undefined)).encoded, { '$ab:undef': true });
eq('NaN 有标记', (await encode(NaN)).encoded, { '$ab:num': 'NaN' });
eq('Infinity 有标记', (await encode(Infinity)).encoded, { '$ab:num': 'Infinity' });
eq('-Infinity 有标记', (await encode(-Infinity)).encoded, { '$ab:num': '-Infinity' });
eq('-0 有标记', (await encode(-0)).encoded, { '$ab:num': '-0' });
eq('bigint 写成十进制字符串', (await encode(123n)).encoded, { '$ab:bigint': '123' });
eq('普通数字原样', (await encode(1.5)).encoded, 1.5);
eq('字符串原样', (await encode('x')).encoded, 'x');

/* ---------- 普通对象与转义层 ---------- */
const plain = await encode({ a: 1, b: 'x' });
eq('普通对象不套转义层', plain.encoded, { a: 1, b: 'x' });
check('普通对象没有 id', !('$ab:id' in plain.encoded));

const reserved = await encode({ '$ab:date': 'literal', name: 'x' });
eq('保留键整体转义', reserved.encoded, { '$ab:obj': { '$ab:date': 'literal', name: 'x' } });

const protoText = '{"__proto__":{"polluted":1},"constructor":2,"$ab:id":3}';
const protoValue = JSON.parse(protoText);
const protoRound = await roundTrip(protoValue);
eq('特殊键往返一致', JSON.stringify(protoRound.decoded), protoText);
check('特殊键不污染原型', Object.prototype.polluted === undefined);
check('__proto__ 是自有数据属性', Object.prototype.hasOwnProperty.call(protoRound.decoded, '__proto__'));
check('原型仍是 Object.prototype', Object.getPrototypeOf(protoRound.decoded) === Object.prototype);

eq('普通字段忽略继承值', fieldOfEncoded(Object.create({ name: 'inherited' }), 'name'), undefined);
eq('转义字段忽略继承值', fieldOfEncoded({ '$ab:obj': Object.create({ name: 'inherited' }) }, 'name'), undefined);
eq('继承的转义标记不参与字段读取', fieldOfEncoded(Object.assign(Object.create({ '$ab:obj': { name: 'wrong' } }), { name: 'own' }), 'name'), 'own');
eq('普通对象自有特殊键可读取', fieldOfEncoded(JSON.parse('{"__proto__":7}'), '__proto__'), 7);
eq('转义对象自有特殊键可读取', fieldOfEncoded({ '$ab:obj': JSON.parse('{"__proto__":8}') }, '__proto__'), 8);

/* ---------- 引用表 ---------- */
const shared = { x: 1 };
const sharedGraph = await encode({ left: shared, right: shared });
eq('共享节点首次带 id', sharedGraph.encoded.left, { x: 1, '$ab:id': 0 });
eq('共享节点后续写引用', sharedGraph.encoded.right, { '$ab:ref': 0 });

const unique = await encode({ left: { x: 1 }, right: { x: 1 } });
check('不共享的节点不写 id', !JSON.stringify(unique.encoded).includes('$ab:id'));

const cyclic = { name: 'a' };
cyclic.self = cyclic;
eq('环写后向引用', (await encode(cyclic)).encoded, { name: 'a', self: { '$ab:ref': 0 }, '$ab:id': 0 });

const arrayCycle = [];
arrayCycle.push(arrayCycle);
eq('自引用数组用 $ab:arr', (await encode(arrayCycle)).encoded, { '$ab:arr': [{ '$ab:ref': 0 }], '$ab:id': 0 });

/* ---------- 数组与稀疏 ---------- */
eq('空洞写标记', (await encode([1, , 3])).encoded, [1, { '$ab:hole': true }, 3]);
eq('尾部空洞靠长度保留', (await encode([1, , ])).encoded.length, 2);

const sparse = Object.assign(new Array(4096), { 0: 'a', 4095: 'z' });
const sparseEncoded = (await encode(sparse)).encoded;
eq('长稀疏数组用稀疏形态', sparseEncoded['$ab:sparse'], { length: 4096, items: [[0, 'a'], [4095, 'z']] });

const shortSparse = Object.assign(new Array(100), { 5: 'a' });
const shortEncoded = (await encode(shortSparse)).encoded;
check('短数组仍用密集形态', Array.isArray(shortEncoded) && shortEncoded[4]['$ab:hole'] === true);
eq('短数组长度保留', shortEncoded.length, 100);

/* ---------- Map / Set ---------- */
const key = { k: 1 };
const mapEncoded = (await encode(new Map([[key, key], ['s', 2]]))).encoded;
eq('Map 写成键值对数组', mapEncoded['$ab:map'][1], ['s', 2]);
eq('Map 键与值共享同一 id', [mapEncoded['$ab:map'][0][0], mapEncoded['$ab:map'][0][1]], [{ k: 1, '$ab:id': 0 }, { '$ab:ref': 0 }]);
eq('Set 写成数组', (await encode(new Set([1, 2]))).encoded, { '$ab:set': [1, 2] });

/* ---------- RegExp.lastIndex ---------- */
const invalidLastIndices = [
  ['负数', -1], ['小数', 0.5], ['超出安全整数', Number.MAX_SAFE_INTEGER + 1],
  ['NaN', NaN], ['Infinity', Infinity], ['负 Infinity', -Infinity],
  ['字符串', '1'], ['undefined', undefined], ['null', null], ['布尔', true],
  ['对象', {}], ['bigint', 1n], ['Symbol', Symbol('index')], ['函数', () => 1],
];
for (const [label, lastIndex] of invalidLastIndices) {
  const regexp = /a+/gi;
  regexp.lastIndex = lastIndex;
  const blobs = new BlobTable();
  for (const [channel, run] of [
    ['countRefs', () => countRefs({ nested: [regexp] }, 'probe')],
    ['assertSupported', () => assertSupported({ nested: [regexp] }, 'probe')],
    ['encodeValue', () => encodeValue({ nested: [regexp] }, blobs, 'probe')],
  ]) {
    let error;
    try { await run(); } catch (caught) { error = caught; }
    check(`${channel} 拒绝 lastIndex ${label} 并保留路径`, error?.id === 'unsupportedValue'
      && error.params?.[0] === 'RegExp.lastIndex' && error.params?.[1] === 'probe/nested[0]/lastIndex',
    JSON.stringify(error?.params));
  }
  check(`lastIndex ${label} 在写入数据块前中止`, blobs.list().length === 0 && (await blobs.packed()) === null);
}

const badRegexp = /x/g;
badRegexp.lastIndex = -1;
for (const [label, value, path] of [
  ['根节点', badRegexp, 'probe/lastIndex'],
  ['Map 键', new Map([[badRegexp, 1]]), 'probe/lastIndex'],
  ['Map 值', new Map([['x', badRegexp]]), 'probe/lastIndex'],
  ['Set', new Set([badRegexp]), 'probe/lastIndex'],
  ['Error.cause', Object.assign(new Error('x'), { cause: badRegexp }), 'probe/cause/lastIndex'],
]) {
  let error;
  try { assertSupported(value, 'probe'); } catch (caught) { error = caught; }
  check(`${label} 预扫描识别非法 lastIndex`, error?.id === 'unsupportedValue'
    && error.params?.[0] === 'RegExp.lastIndex' && error.params?.[1] === path);
}

for (const lastIndex of [0, 3, Number.MAX_SAFE_INTEGER]) {
  const regexp = /a+/gi;
  regexp.lastIndex = lastIndex;
  assertSupported(regexp, 'probe');
  const result = await roundTrip({ left: regexp, right: regexp });
  validateEncoded(result.encoded, () => null);
  eq(`正常 lastIndex ${lastIndex} 保持 format 2 字段`, result.encoded.left['$ab:re'], {
    source: regexp.source, flags: regexp.flags, lastIndex,
  });
  check(`正常 lastIndex ${lastIndex} 往返值与共享关系保留`, result.decoded.left instanceof RegExp
    && result.decoded.left.source === regexp.source && result.decoded.left.flags === regexp.flags
    && result.decoded.left.lastIndex === lastIndex && result.decoded.left === result.decoded.right);
}

// 前一个二进制节点异步编码时，正则仍可能被外部改动；实际编码也要检查。
const changedRegexp = /x/g;
const changingBlobs = new BlobTable();
const changingEncoded = encodeValue({ binary: new ArrayBuffer(1), regexp: changedRegexp }, changingBlobs, 'probe');
changedRegexp.lastIndex = -1;
let changedError;
try { await changingEncoded; } catch (caught) { changedError = caught; }
check('预扫描后变化的 lastIndex 在实际编码时仍被拒绝', changedError?.id === 'unsupportedValue'
  && changedError.params?.[0] === 'RegExp.lastIndex' && changedError.params?.[1] === 'probe/regexp/lastIndex');

/* ---------- 缓冲与视图 ---------- */
const buffer = new ArrayBuffer(8);
new Uint8Array(buffer).set([1, 2, 3, 4, 5, 6, 7, 8]);
const viewA = new Uint8Array(buffer, 0, 4);
const viewB = new Uint8Array(buffer, 4, 4);
const views = await encode({ views: [viewA, viewB] });
const first = views.encoded.views[0]['$ab:view'];
const second = views.encoded.views[1]['$ab:view'];
eq('视图保存完整缓冲', views.blobs.list().map(item => item.blob.bytes), [8]);
eq('视图记录偏移与长度', [first.byteOffset, first.length, second.byteOffset, second.length], [0, 4, 4, 4]);
eq('第二个视图引用同一缓冲', second.buffer, { '$ab:ref': 0 });

const dataView = await encode(new DataView(buffer, 2, 3));
eq('DataView 用 byteLength', [dataView.encoded['$ab:view'].byteOffset, dataView.encoded['$ab:view'].byteLength], [2, 3]);

/* ---------- Blob / File / ImageData ---------- */
const blob = new Blob([new Uint8Array([1, 2, 3])], { type: 'x/y' });
const blobEncoded = (await encode({ left: blob, right: blob })).encoded;
check('Blob 指向数据块', typeof blobEncoded.left['$ab:blob'] === 'string');
eq('Blob 同一对象写引用', blobEncoded.right, { '$ab:ref': 0 });
eq('Blob 记下 MIME', blobEncoded.left['$ab:mime'], 'x/y');

const file = new File([new Uint8Array([1, 2])], 'a.png', { type: 'image/png', lastModified: 1760000000000 });
const fileEncoded = (await encode(file)).encoded;
eq('File 记下名字与修改时间', fileEncoded['$ab:file'], { name: 'a.png', lastModified: 1760000000000 });

const image = new ImageData(new Uint8ClampedArray([1, 2, 3, 4]), 1, 1);
const imageEncoded = (await encode(image)).encoded;
eq('ImageData 记下尺寸', [imageEncoded['$ab:image'].width, imageEncoded['$ab:image'].height], [1, 1]);
eq('ImageData 记下 colorSpace', imageEncoded['$ab:image'].colorSpace, 'srgb');

/* ---------- Error / DOMException ---------- */
const error = new TypeError('boom');
const errorEncoded = (await encode(error)).encoded['$ab:error'];
eq('Error 记下构造器', errorEncoded.type, 'TypeError');
eq('Error 记下 message', errorEncoded.message, 'boom');
eq('Error 记下 stack', errorEncoded.stack, error.stack);

const noStack = new Error('x');
Object.defineProperty(noStack, 'stack', { value: undefined, writable: true, configurable: true });
eq('没有栈时写 null', (await encode(noStack)).encoded['$ab:error'].stack, null);

const withCause = new Error('outer');
withCause.cause = withCause;
const causeEncoded = (await encode(withCause)).encoded;
eq('Error cause 自环', causeEncoded['$ab:error'].cause, { '$ab:ref': 0 });

const domError = new DOMException('failed', 'AbortError');
eq('DOMException 只写 name 与 message', (await encode(domError)).encoded, { '$ab:domerror': { name: 'AbortError', message: 'failed' } });

/* ---------- 几何类型 ---------- */
const matrix2d = new DOMMatrix([2, 0, 0, 2, 10, 20]);
eq('2D 矩阵写 6 个分量', (await encode(matrix2d)).encoded, {
  '$ab:dom': { type: 'DOMMatrix', m: [2, 0, 0, 2, 10, 20], is2D: true },
});
const matrix3d = new DOMMatrix([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 1, 2, 3, 1]);
const matrix3dEncoded = (await encode(matrix3d)).encoded['$ab:dom'];
eq('3D 矩阵写 16 个分量', [matrix3dEncoded.m.length, matrix3dEncoded.is2D], [16, false]);
eq('点写四个分量', (await encode(new DOMPoint(1, 2, 3, 4))).encoded['$ab:dom'].v, [1, 2, 3, 4]);
eq('矩形写四边', (await encode(new DOMRect(1, 2, 3, 4))).encoded['$ab:dom'].v, [1, 2, 3, 4]);
const point = new DOMPoint(1, 2, 3, 4);
const quadEncoded = (await encode(new DOMQuad(point, point, point, point))).encoded['$ab:dom'];
eq('四边形顶点按值编码', quadEncoded.p[1], { '$ab:dom': { type: 'DOMPoint', v: [1, 2, 3, 4] } });

/* ---------- 装箱原始值 ---------- */
eq('装箱 Number', (await encode(new Number(-0))).encoded, { '$ab:boxed': { type: 'Number', value: { '$ab:num': '-0' } } });
eq('装箱 String', (await encode(new String('x'))).encoded, { '$ab:boxed': { type: 'String', value: 'x' } });
eq('装箱 Boolean', (await encode(new Boolean(true))).encoded, { '$ab:boxed': { type: 'Boolean', value: true } });
eq('装箱 BigInt', (await encode(Object(10n))).encoded, { '$ab:boxed': { type: 'BigInt', value: '10' } });

/* ---------- data URL ---------- */
const pngBytes = new Uint8Array(4096).fill(7);
const canonical = `data:image/png;base64,${bytesToBase64(pngBytes)}`;
const canonicalEncoded = (await encode(canonical)).encoded;
eq('规范 data URL 拆成数据块', canonicalEncoded['$ab:mime'], 'image/png');
eq('数据块记下范围', canonicalEncoded['$ab:range'][1], 4096);

const unpadded = `data:image/png;base64,${bytesToBase64(pngBytes).replace(/=+$/, '')}`;
check('缺 padding 的 data URL 原样保留', typeof (await encode(unpadded)).encoded === 'string');

// 覆盖无补位、一个补位、两个补位及所有尾字符，防止低 2/4 位判据写反。
const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
for (const padding of [0, 1, 2]) {
  const bytes = new Uint8Array(4095 + (padding === 0 ? 0 : 3 - padding)).fill(1);
  const url = `data:image/png;base64,${bytesToBase64(bytes)}`;
  const result = await roundTrip(url);
  check(`${padding} 个补位的规范 data URL 拆块`, typeof result.encoded === 'object');
  eq(`${padding} 个补位的规范 data URL 往返逐字相同`, result.decoded, url);
  if (padding === 0) continue;
  for (let tail = 0; tail < alphabet.length; tail++) {
    const payload = `${'AAAA'.repeat(300)}${padding === 1 ? 'AA' : 'A'}${alphabet[tail]}${'='.repeat(padding)}`;
    const input = `data:image/png;base64,${payload}`;
    const canonical = (tail & (padding === 1 ? 3 : 15)) === 0;
    const result = await roundTrip(input);
    check(`${padding} 个补位尾字符 ${alphabet[tail]} 按规范决定拆块`, (typeof result.encoded === 'object') === canonical);
    eq(`${padding} 个补位尾字符 ${alphabet[tail]} 往返逐字相同`, result.decoded, input);
    if (!canonical) {
      check(`${padding} 个补位尾字符 ${alphabet[tail]} 不产生二进制块`, result.blobs.list().length === 0 && (await result.blobs.packed()) === null);
    }
  }
}

const padded = bytesToBase64(new Uint8Array(4096).fill(1));
check(
  '补位换成空白的 data URL 原样保留',
  typeof (await encode(`data:image/png;base64,${padded.slice(0, -1)} `)).encoded === 'string',
);
check(
  '补位出现在中间的 data URL 原样保留',
  typeof (await encode(`data:image/png;base64,${'AAAA'.repeat(300)}=AAA`)).encoded === 'string',
);

for (const [label, tail] of [['末尾换行', 'AAA\n'], ['URL 安全字母表', 'AA-_']]) {
  const url = `data:image/png;base64,${'AAAA'.repeat(300)}${tail}`;
  const result = await roundTrip(url);
  eq(`${label} 不拆块`, result.encoded, url);
  eq(`${label} 往返逐字相同`, result.decoded, url);
}

const emptyMime = `data:;base64,${bytesToBase64(pngBytes)}`;
eq('空 MIME 不被改写', (await encode(emptyMime)).encoded['$ab:mime'], '');

const short = 'data:text/plain;base64,AAAA';
eq('短 data URL 不转换', (await encode(short)).encoded, short);

/* ---------- lastIndex 的快照跳过策略 ---------- */
const sectionState = {
  saves: [
    { slot: 0, data: { regexp: badRegexp } },
    { slot: 1, data: { ok: true } },
    { slot: 2, data: { ok: true } },
  ],
  details: [
    { slot: 0, data: {} },
    { slot: 1, data: { title: '标题', date: 1761700000000, metadata: { saveName: '我的进度', saveId: 31895 } } },
    { slot: 2, data: { regexp: badRegexp } },
  ],
  databases: [
    { name: 'bad', records: [{ key: 0, value: { ok: true } }, { key: 1, value: { regexp: badRegexp } }] },
    { name: 'good', records: [{ key: 0, value: { ok: true } }] },
  ],
};
globalThis.regexpSectionState = sectionState;
const { buildSections } = await load('pack/sections.ts', 'graph-encode-sections', {
  plugins: [{
    name: 'regexp-section-stubs',
    setup(build) {
      const stubs = {
        '../store/saves': `export const readSaveSlots = async slots => {
          const { saves, details } = globalThis.regexpSectionState;
          return { saves: saves.filter(row => slots.has(row.slot)), details: details.filter(row => slots.has(row.slot)) };
        }; export const readLegacy = () => ({ saves: null, details: null });`,
        '../store/local': 'export const listStorageKeys = () => []; export const readKey = () => null;',
        '../store/mods': 'export const readIdbModLists = async () => ({});',
        '../store/idb': 'export const databases = async () => globalThis.regexpSectionState.databases.map(({ name }) => ({ name }));',
        '../store/idb/dump': `export const openDbReader = async name => {
          const db = globalThis.regexpSectionState.databases.find(db => db.name === name);
          return { version: 1, stores: [{ name: 'items', keyPath: null, autoIncrement: false, indexes: [] }],
            page: async (_store, after) => after === undefined ? db.records : [], close() {} };
        };`,
      };
      build.onResolve({ filter: /^\.\.\/store\/(saves|local|mods|idb(?:\/dump)?)$/ }, args => ({ path: args.path, namespace: 'regexp-section' }));
      build.onLoad({ filter: /.*/, namespace: 'regexp-section' }, args => ({ contents: stubs[args.path], loader: 'js' }));
    },
  }],
});
try {
  const sections = new Map();
  const tasks = new Map();
  const built = await buildSections({
    selected: new Set(['save:idb/0', 'save:idb/1', 'save:idb/2', 'idb:bad', 'idb:good']),
    blobs: new BlobTable(),
    onUnsupported: 'skip',
    async onSection(task) {
      const chunks = [];
      await task.write({ write(chunk) { chunks.push(Buffer.from(chunk)); } });
      sections.set(task.file, JSON.parse(Buffer.concat(chunks).toString('utf8')));
      tasks.set(task.file, task);
    },
  });
  eq('非法正则的存档本体、详情和整库均标记跳过', [...built.skipped].sort(), ['idb:bad', 'save:idb/0', 'save:idb/2']);
  eq('非法正则所在槽及详情不写入分区', sections.get('saves.json').saves.map(row => row.slot), [1]);
  eq('仅保留合法槽的详情', sections.get('saves.json').details.map(row => row.slot), [1]);
  eq('整库预检跳过坏库且保留好库', sections.get('idb/good.json').name, 'good');
  eq('整库分区记下记录条数', tasks.get('idb/good.json').records, 1);
  eq('整库分区按库计数', tasks.get('idb/good.json').entries, 1);
  eq('跳过槽不进入存档索引', built.index.saves.map(row => row.slot), [1]);
  eq('存档索引带名称与 ID', [built.index.saves[0].name, built.index.saves[0].id], ['我的进度', 31895]);
  eq('跳过库不进入整库索引', built.index.dbs.map(db => db.name), ['good']);

  // 文件名取库名：非法字符换下划线，过滤后撞名时追加序号
  globalThis.regexpSectionState = {
    ...sectionState,
    saves: [],
    details: [],
    databases: [{ name: 'a/b', records: [] }, { name: 'a:b', records: [] }],
  };
  const dbFiles = [];
  await buildSections({
    selected: new Set(['idb:a/b', 'idb:a:b']),
    blobs: new BlobTable(),
    async onSection(task) { dbFiles.push(task.file); },
  });
  eq('库文件以库名命名，撞名时追加序号', dbFiles, ['idb/a_b.json', 'idb/a_b~2.json']);
  globalThis.regexpSectionState = sectionState;

  // 死亡槽独有图片必须回收；共享图片保留，存活槽的偏移在序列化前同步更新。
  const imageA = `data:image/png;base64,${bytesToBase64(new Uint8Array(2048).fill(1))}`;
  const imageB = `data:image/png;base64,${bytesToBase64(new Uint8Array(2048).fill(2))}`;
  const imageC = `data:image/png;base64,${bytesToBase64(new Uint8Array(2048).fill(3))}`;
  const packedState = {
    ...sectionState,
    saves: [
      { slot: 0, data: { deadOnly: imageA, shared: imageB } },
      { slot: 1, data: { shared: imageB, live: imageC } },
    ],
    details: [{ slot: 0, data: { regexp: badRegexp } }, { slot: 1, data: {} }],
    databases: [],
  };
  globalThis.regexpSectionState = packedState;
  const packedBlobs = new BlobTable();
  const packedSections = new Map();
  const packedBuilt = await buildSections({
    selected: new Set(['save:idb/0', 'save:idb/1']),
    blobs: packedBlobs,
    onUnsupported: 'skip',
    async onSection(task) {
      const chunks = [];
      await task.write({ write(chunk) { chunks.push(Buffer.from(chunk)); } });
      packedSections.set(task.file, JSON.parse(Buffer.concat(chunks).toString('utf8')));
    },
  });
  const packed = await packedBlobs.packed();
  const packedBytes = flattenPacked(packed.parts);
  eq('死亡槽独有图片不进入打包块', packedBytes.length, 4096);
  check('打包块只含共享与存活图片', packedBytes.every((value, index) => value === (index < 2048 ? 2 : 3)));
  eq('共享图片去重且位于首个区间', packed.count, 2);
  const liveSave = packedSections.get('saves.json').saves[0].data;
  eq('共享图片偏移保留为零', liveSave.shared['$ab:range'], [0, 2048]);
  eq('存活图片偏移在序列化前更新', liveSave.live['$ab:range'], [2048, 2048]);
  const { createDecoder: decodePacked } = await load('pack/decode.ts', 'graph-packed-retain-decode');
  const decodedLive = decodePacked(2, file => file === packed.file ? packedBytes : null).decode(liveSave);
  eq('回收后共享图片逐字还原', decodedLive.shared, imageB);
  eq('回收后存活图片逐字还原', decodedLive.live, imageC);
  eq('跳过地址仍只记录死亡槽', [...packedBuilt.skipped], ['save:idb/0']);

  globalThis.regexpSectionState = { ...packedState, saves: [packedState.saves[0]], details: [packedState.details[0]] };
  const emptyBlobs = new BlobTable();
  await buildSections({
    selected: new Set(['save:idb/0']), blobs: emptyBlobs, onUnsupported: 'skip', async onSection() {},
  });
  eq('全部槽跳过后不保留空打包块', await emptyBlobs.packed(), null);
  globalThis.regexpSectionState = sectionState;

  let asked = 0;
  const callbackBuilt = await buildSections({
    selected: new Set(['save:idb/0', 'save:idb/1', 'save:idb/2', 'idb:bad', 'idb:good']),
    blobs: new BlobTable(),
    onUnsupported: async error => {
      asked += 1;
      return error?.id === 'unsupportedValue' ? 'skip' : 'abort';
    },
    async onSection(task) {
      await task.write({ write() {} });
    },
  });
  eq('询问一次后跳过本次全部不支持项', asked, 1);
  eq('询问跳过的地址与直接跳过一致', [...callbackBuilt.skipped].sort(), ['idb:bad', 'save:idb/0', 'save:idb/2']);

  let abortAsked = 0;
  let callbackAbort;
  try {
    await buildSections({
      selected: new Set(['save:idb/0']),
      blobs: new BlobTable(),
      onUnsupported: async () => { abortAsked += 1; return 'abort'; },
      async onSection() {},
    });
  } catch (caught) { callbackAbort = caught; }
  eq('询问一次后按用户选择中止', abortAsked, 1);
  check('中止保留原始不支持错误', callbackAbort?.id === 'unsupportedValue'
    && callbackAbort.params?.[0] === 'RegExp.lastIndex');
  let abortError;
  try {
    await buildSections({ selected: new Set(['save:idb/0']), blobs: new BlobTable(), onSection: async () => {} });
  } catch (caught) { abortError = caught; }
  check('默认导出中止且错误保留 lastIndex 路径', abortError?.id === 'unsupportedValue'
    && abortError.params?.[0] === 'RegExp.lastIndex' && abortError.params?.[1] === 'saves/0/regexp/lastIndex');
} finally {
  delete globalThis.regexpSectionState;
}

/* ---------- 不支持的类型 ---------- */
async function rejection(label, value, type) {
  let error = null;
  try {
    await encode(value);
  } catch (caught) {
    error = caught;
  }
  check(
    `${label} 报 unsupportedValue`,
    error?.id === 'unsupportedValue' && error.params?.[0] === type && String(error.params?.[1]).length > 0,
    JSON.stringify(error?.params),
  );
}

await rejection('函数', () => 1, 'Function');
await rejection('Symbol', Symbol('x'), 'Symbol');
await rejection('WeakMap', new WeakMap(), 'WeakMap');
await rejection('Promise', Promise.resolve(1), 'Promise');
// Node 有真的 CryptoKey 构造器但不允许直接 new；用带同名标签的对象即可测到分类
const tagged = name => ({ [Symbol.toStringTag]: name });
await rejection('CryptoKey', tagged('CryptoKey'), 'CryptoKey');
await rejection('FileList', tagged('FileList'), 'FileList');
await rejection('ImageBitmap', tagged('ImageBitmap'), 'ImageBitmap');

let nestedPath = '';
try {
  await encode({ a: { b: [tagged('FileList')] } });
} catch (error) {
  nestedPath = String(error.params?.[1] ?? '');
}
check('错误带路径', nestedPath.includes('/a/b[0]'), nestedPath);

// 预扫描与编码必须同判：跳过策略用 assertSupported 决定整库是否进包，
// 它漏判就会在写入阶段抛出，导致整次快照失败而不是跳过这一类
for (const [label, value, type] of [
  ['数组里的函数', [1, () => 1], 'Function'],
  ['Map 值里的函数', new Map([['k', () => 1]]), 'Function'],
  ['Map 键里的符号', new Map([[Symbol('k'), 1]]), 'Symbol'],
  ['Set 里的符号', new Set([Symbol('s')]), 'Symbol'],
  ['Error.cause 里的函数', Object.assign(new Error('x'), { cause: () => 1 }), 'Function'],
]) {
  let scanned = null;
  try {
    assertSupported(value);
  } catch (caught) {
    scanned = caught;
  }
  check(
    `${label} 在预扫描阶段就被拒绝`,
    scanned?.id === 'unsupportedValue' && scanned.params?.[0] === type,
    JSON.stringify(scanned?.params),
  );
}

/* ---------- 编码结果的字段读取 ---------- */
check('普通编码对象直接取字段', isEncodedArray(fieldOfEncoded({ delta: [1] }, 'delta')));
check('带 id 的数组识别为数组', isEncodedArray(fieldOfEncoded({ delta: { '$ab:arr': [1], '$ab:id': 0 } }, 'delta')));
check('转义层里的字段也能取到', isEncodedArray(fieldOfEncoded({ '$ab:obj': { delta: [1] } }, 'delta')));
check('非数组不是数组', !isEncodedArray(fieldOfEncoded({ delta: 'x' }, 'delta')));
check('缺字段安全返回', fieldOfEncoded({}, 'delta') === undefined);

/* ---------- 引用收集 ---------- */
const refs = new Set();
collectBlobRefs({
  '$ab:view': { type: 'Uint8Array', buffer: { '$ab:buffer': true, '$ab:blob': 'data/a.bin' }, byteOffset: 0, length: 1 },
  '$ab:error': { type: 'Error', cause: { '$ab:blob': 'data/b.bin' } },
  '$ab:dom': { type: 'DOMQuad', p: [{ '$ab:blob': 'data/c.bin' }] },
  '$ab:ref': 0,
}, refs);
eq('引用收集认识新标记', [...refs].sort(), ['data/a.bin', 'data/b.bin', 'data/c.bin']);

const literalRefs = new Set();
collectBlobRefs({ '$ab:obj': { '$ab:blob': 'literal' } }, literalRefs);
eq('转义层里的同名键不是引用', [...literalRefs], []);
