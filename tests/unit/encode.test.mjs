// 结构化克隆值 → JSON 安全形状：字符串原样、二进制走 data/、旧包能读
import { load, check, eq } from '../support/unit.mjs';
import { installDomStubs } from '../support/dom.mjs';

installDomStubs();

const { encodeValue, collectBlobRefs } = await load('pack/encode.ts', 'encode');
const { createDecoder } = await load('pack/decode.ts', 'encode-decode');
const { BlobTable } = await load('pack/blob.ts', 'blob');
const { bytesToBase64 } = await load('core/format.ts', 'format');

/** 打包块按块交出，测试里拼回一条比对 */
const flatten = parts => {
  const total = parts.reduce((sum, part) => sum + part.length, 0);
  const out = new Uint8Array(total);
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
};

async function roundTrip(value) {
  const blobs = new BlobTable();
  const encoded = await encodeValue(value, blobs, 'probe');
  const text = JSON.stringify(encoded);
  const table = new Map(blobs.list().map(item => [item.blob.file, item.bytes]));
  // 打包块不在 list() 里：它是一整条拼起来的图片流
  const packed = await blobs.packed();
  if (packed) table.set(packed.file, flatten(packed.parts));
  return {
    encoded: JSON.parse(text),
    blobs,
    decoded: createDecoder(2, file => table.get(file) ?? null).decode(JSON.parse(text)),
  };
}

/* ---------- 原型与转义层 ---------- */
for (const text of ['{"__proto__":{"safe":1},"constructor":2}', '{"$ab:date":"literal","__proto__":{"safe":1}}']) {
  const original = JSON.parse(text);
  const result = await roundTrip(original);
  eq('特殊属性往返保留', JSON.stringify(result.decoded), text);
  check('特殊属性不污染原型', Object.prototype.safe === undefined);
}

/* ---------- 旧包的数据块引用：格式 1 解码仍严格 ---------- */
for (const range of [[-1, 1], [0, -1], [0, 4], [4, 0], [0.5, 1], ['0', 1], [0], [0, 1, 2], null]) {
  let failed = false;
  try { createDecoder(1, () => new Uint8Array(3)).decode({ '$ab:blob': 'data/x', '$ab:range': range }); } catch (error) { failed = error.id === 'blobInvalid'; }
  check(`非法范围拒绝 ${JSON.stringify(range)}`, failed);
}
for (const marker of [{ '$ab:blob': 'missing' }, { '$ab:blob': 'missing', '$ab:range': [0, 1] }, { '$ab:blob': 1 }]) {
  let failed = false;
  try { createDecoder(1, () => null).decode(marker); } catch { failed = true; }
  check('缺块或错误引用类型不能解码为 null', failed);
}
eq('允许范围末端零长度', createDecoder(1, () => new Uint8Array(3)).decode({ '$ab:blob': 'x', '$ab:range': [3, 0] }), 'data:application/octet-stream;base64,');

/* ---------- data URL ---------- */
const image = `data:image/png;base64,${bytesToBase64(new Uint8Array(4096).fill(7))}`;
const plain = await roundTrip({ image, text: 'x'.repeat(8192) });
check('data URL 拆成打包块引用', plain.encoded.image['$ab:blob'] === 'data/images.bin', JSON.stringify(plain.encoded.image));
eq('data URL 记下偏移与长度', plain.encoded.image['$ab:range'], [0, 4096]);
eq('data URL 记下 mime', plain.encoded.image['$ab:mime'], 'image/png');
eq('data URL 能原样解回', plain.decoded.image, image);
eq('长字符串仍原样保留', plain.encoded.text.length, 8192);
eq('字符串不产生内容寻址数据块', plain.blobs.size, 0);

const packedRefs = new Set();
collectBlobRefs(plain.encoded, packedRefs);
check('引用收集到打包块', packedRefs.has('data/images.bin'), [...packedRefs].join(','));

const twiceImage = await roundTrip({ a: image, b: image });
eq('相同图片共用偏移', twiceImage.encoded.b['$ab:range'], twiceImage.encoded.a['$ab:range']);
eq('打包块按内容去重', (await twiceImage.blobs.packed()).bytes, 4096);
eq('去重后仍能解回', [twiceImage.decoded.a, twiceImage.decoded.b], [image, image]);

const other = `data:image/jpeg;base64,${bytesToBase64(new Uint8Array(2048).fill(3))}`;
const two = await roundTrip({ a: image, b: other });
eq('不同图片偏移递增', two.encoded.b['$ab:range'], [4096, 2048]);
eq('打包块是两份之和', (await two.blobs.packed()).bytes, 4096 + 2048);
eq('两份都能解回', [two.decoded.a, two.decoded.b], [image, other]);
eq('第二张的 mime 跟着走', two.encoded.b['$ab:mime'], 'image/jpeg');

const tiny = 'data:image/png;base64,AAAA';
eq('太短的 data URL 不拆', (await roundTrip({ tiny })).encoded.tiny, tiny);
const plainUrl = `data:text/plain,${'x'.repeat(2048)}`;
eq('非 base64 的 data URL 不拆', (await roundTrip({ plainUrl })).encoded.plainUrl, plainUrl);

const badUrl = `data:image/png;base64,${'!'.repeat(1200)}`;
eq('非法 base64 原样保留', (await roundTrip({ badUrl })).encoded.badUrl, badUrl);
const urlSafeUrl = `data:image/png;base64,${'a-_b'.repeat(400)}`;
eq('URL 安全字母表原样保留', (await roundTrip({ urlSafeUrl })).encoded.urlSafeUrl, urlSafeUrl);

/* ---------- 二进制 ---------- */
const binary = await roundTrip({ blob: new Uint8Array([1, 2, 3]) });
check('二进制指向 data/ 文件', String(binary.encoded.blob['$ab:view'].buffer['$ab:blob']).startsWith('data/'));
eq('二进制记下完整缓冲', binary.encoded.blob['$ab:view'].buffer['$ab:buffer'], true);
eq('二进制解回字节', [...binary.decoded.blob], [1, 2, 3]);

const twice = await roundTrip({ a: new Uint8Array([9, 9, 9]), b: new Uint8Array([9, 9, 9]) });
eq('同内容只存一份', twice.blobs.size, 1);
check('数据块不收集来源路径', twice.blobs.list().every(item => !Object.hasOwn(item.blob, 'sources')));
eq('两处引用同一个文件', twice.encoded.a['$ab:view'].buffer['$ab:blob'], twice.encoded.b['$ab:view'].buffer['$ab:blob']);

const view = await roundTrip({ view: new DataView(new Uint8Array([4, 5]).buffer) });
eq('视图记住构造名', view.encoded.view['$ab:view'].type, 'DataView');
check('视图解回 DataView', view.decoded.view instanceof DataView);

/* ---------- 日期、undefined、集合 ---------- */
const dated = await roundTrip({ at: new Date('2026-10-29T00:00:00.000Z') });
eq('日期走 $ab:date', dated.encoded.at['$ab:date'], '2026-10-29T00:00:00.000Z');
eq('日期解回 Date', dated.decoded.at instanceof Date, true);

const holes = await roundTrip({ gone: undefined, kept: null });
eq('undefined 有标记', holes.encoded.gone, { '$ab:undef': true });
check('undefined 键存在', Object.prototype.hasOwnProperty.call(holes.decoded, 'gone'));
eq('null 保留', holes.decoded.kept, null);

const collections = await roundTrip({
  map: new Map([['a', 1], ['b', { deep: true }]]),
  set: new Set([1, 'x']),
});
eq('Map 解回 Map', collections.decoded.map instanceof Map, true);
eq('Map 的键值都在', [...collections.decoded.map], [['a', 1], ['b', { deep: true }]]);
eq('Set 解回 Set', collections.decoded.set instanceof Set, true);
eq('Set 的元素都在', [...collections.decoded.set], [1, 'x']);

/* ---------- 数字与 BigInt ---------- */
const numbers = await roundTrip({ nan: NaN, inf: Infinity, ninf: -Infinity, zero: -0 });
check('NaN 还是 NaN', Number.isNaN(numbers.decoded.nan));
eq('Infinity 保留', numbers.decoded.inf, Infinity);
eq('-Infinity 保留', numbers.decoded.ninf, -Infinity);
check('-0 保留', Object.is(numbers.decoded.zero, -0));

const big = await roundTrip({ big: 12345678901234567890n });
eq('BigInt 走字符串', big.encoded.big['$ab:bigint'], '12345678901234567890');
check('BigInt 解回', big.decoded.big === 12345678901234567890n);

/* ---------- 视图类型 ---------- */
const typed = await roundTrip({
  ints: new Int32Array([1, -2, 3]),
  floats: new Float64Array([1.5, -2.25]),
  clamped: new Uint8ClampedArray([7, 8]),
});
eq('Int32Array 记住构造名', typed.encoded.ints['$ab:view'].type, 'Int32Array');
check('Int32Array 解回 Int32Array', typed.decoded.ints instanceof Int32Array);
eq('Int32Array 的值不变', [...typed.decoded.ints], [1, -2, 3]);
check('Float64Array 解回 Float64Array', typed.decoded.floats instanceof Float64Array);
eq('Float64Array 的值不变', [...typed.decoded.floats], [1.5, -2.25]);
check('Uint8ClampedArray 解回原类型', typed.decoded.clamped instanceof Uint8ClampedArray);
eq('Uint8ClampedArray 的值不变', [...typed.decoded.clamped], [7, 8]);

const buffer = await roundTrip({ buf: new Uint8Array([1, 2, 3]).buffer });
eq('ArrayBuffer 带标记', buffer.encoded.buf['$ab:buffer'], true);
check('ArrayBuffer 解回 ArrayBuffer', buffer.decoded.buf instanceof ArrayBuffer);
eq('ArrayBuffer 的字节不变', [...new Uint8Array(buffer.decoded.buf)], [1, 2, 3]);

/* ---------- RegExp 与 Blob / File ---------- */
const pattern = await roundTrip({ re: /ab+c/gi });
check('RegExp 解回 RegExp', pattern.decoded.re instanceof RegExp);
eq('RegExp 的 flags 保留', pattern.decoded.re.flags, 'gi');

const blobValue = new Blob([new Uint8Array([4, 5, 6])], { type: 'image/png' });
const blobEcho = await roundTrip({ file: blobValue });
check('Blob 解回 Blob', blobEcho.decoded.file instanceof Blob);
eq('Blob 的 MIME 保留', blobEcho.decoded.file.type, 'image/png');
eq('Blob 的字节不变', [...new Uint8Array(await blobEcho.decoded.file.arrayBuffer())], [4, 5, 6]);

if (typeof File === 'function') {
  const fileEcho = await roundTrip({ f: new File([new Uint8Array([9])], 'a.bin', { type: 'text/plain', lastModified: 1234 }) });
  check('File 解回 File', fileEcho.decoded.f instanceof File);
  eq('File 的名字保留', fileEcho.decoded.f.name, 'a.bin');
  eq('File 的修改时间保留', fileEcho.decoded.f.lastModified, 1234);
}

/* ---------- 引用闭合 ---------- */
const nested = await roundTrip({ map: new Map([['k', new Uint8Array([1, 2])]]) });
const nestedRefs = new Set();
collectBlobRefs(nested.encoded, nestedRefs);
eq('Map 里的数据块能被收集', [...nestedRefs], [nested.encoded.map['$ab:map'][0][1]['$ab:view'].buffer['$ab:blob']]);

const refs = new Set();
collectBlobRefs(twice.encoded, refs);
eq('数据块进引用集合', [...refs], [twice.encoded.a['$ab:view'].buffer['$ab:blob']]);

/* ---------- 旧包的 base64 前缀 ---------- */
const legacy = { '$ab:blob': 'data/legacy.bin', '$ab:b64': 'data:image/png;base64,' };
eq(
  '旧包的 base64 引用拼回字符串',
  createDecoder(1, () => new Uint8Array([1, 2, 3])).decode(legacy),
  `data:image/png;base64,${bytesToBase64(new Uint8Array([1, 2, 3]))}`,
);

/* ---------- 同步快路径与异步对齐 ---------- */
const syncBlobs = new BlobTable();
const syncOnly = encodeValue({ a: 1, b: 'x', c: null, d: [1, 2] }, syncBlobs, 'probe');
eq('纯标量同步返回', typeof syncOnly?.then, 'undefined');
eq('纯标量不产生数据块', syncBlobs.size, 0);

const mixedBlobs = new BlobTable();
const mixed = await encodeValue({ first: 'x', second: new Uint8Array([1]), third: 3 }, mixedBlobs, 'probe');
eq('异步子项之后的键仍在', Object.keys(mixed), ['first', 'second', 'third']);
eq('异步子项之前的值不变', mixed.first, 'x');
eq('异步子项之后的值不变', mixed.third, 3);
check('异步子项指向数据块', String(mixed.second['$ab:view'].buffer['$ab:blob']).startsWith('data/'));

const mixedArrayBlobs = new BlobTable();
const mixedArray = await encodeValue([1, new Uint8Array([2]), 3], mixedArrayBlobs, 'probe');
eq('数组里混二进制仍按下标对齐', [mixedArray[0], typeof mixedArray[1]['$ab:view'].buffer['$ab:blob'], mixedArray[2]], [1, 'string', 3]);

/* ---------- 环与共享：写引用，不再写 null ---------- */
{
  const node = { name: 'x' };
  node.self = node;
  const looped = await roundTrip({ node });
  eq('自引用写成引用', looped.encoded.node.self, { '$ab:ref': 0 });
  eq('自引用解回同一个对象', looped.decoded.node.self === looped.decoded.node, true);
}
{
  const list = [1];
  list.push(list);
  const looped = await roundTrip({ list });
  eq('数组自引用写成引用', looped.encoded.list['$ab:arr'][1], { '$ab:ref': 0 });
  eq('数组自引用解回自身', looped.decoded.list[1] === looped.decoded.list, true);
}
{
  const shared = { v: 1 };
  const diamond = await roundTrip({ a: shared, b: shared });
  eq('重复引用第一次带 id', Object.keys(diamond.encoded.a), ['v', '$ab:id']);
  eq('重复引用第二次写引用', diamond.encoded.b, { '$ab:ref': 0 });
  eq('重复引用解回同一个对象', diamond.decoded.a === diamond.decoded.b, true);
}
{
  const map = new Map();
  map.set('self', map);
  const looped = await roundTrip({ map });
  eq('Map 自引用写成引用', looped.encoded.map['$ab:map'][0][1], { '$ab:ref': 0 });
  eq('Map 自引用解回自身', looped.decoded.map.get('self') === looped.decoded.map, true);
}

/* ---------- 普通对象自带 $ab: 键 ---------- */
{
  const record = { '$ab:date': '2020-01-01T00:00:00.000Z', payload: 42 };
  const trip = await roundTrip({ record });
  eq('带 $ab:date 的对象走转义层', trip.encoded.record['$ab:obj']['$ab:date'], '2020-01-01T00:00:00.000Z');
  check('解回来仍是普通对象', !(trip.decoded.record instanceof Date));
  eq('对象其余字段不丢', trip.decoded.record.payload, 42);
  eq('对象键原样保留', trip.decoded.record['$ab:date'], '2020-01-01T00:00:00.000Z');
}
{
  const record = { '$ab:blob': 'data/not-really.bin', note: 'x' };
  const trip = await roundTrip({ record });
  const literal = new Set();
  collectBlobRefs(trip.encoded, literal);
  eq('字面量 $ab:blob 不进引用集合', [...literal], []);
  eq('字面量 $ab:blob 原样解回', trip.decoded.record, record);
}
{
  const record = { '$ab:map': [], data: new Uint8Array([7, 8]) };
  const trip = await roundTrip({ record });
  const collected = new Set();
  collectBlobRefs(trip.encoded, collected);
  eq('转义层里的真数据块仍被收集', collected.size, 1);
  check('字面量 $ab:map 不变成 Map', !(trip.decoded.record instanceof Map));
  eq('嵌套二进制解回字节', [...trip.decoded.record.data], [7, 8]);
}
{
  const trip = await roundTrip({ outer: { inner: { '$ab:num': 'NaN' } } });
  eq('嵌套层单独转义', trip.encoded.outer.inner['$ab:obj']['$ab:num'], 'NaN');
  check('嵌套层解回普通对象', !Number.isNaN(trip.decoded.outer.inner));
  eq('嵌套层键保留', trip.decoded.outer.inner['$ab:num'], 'NaN');
}
{
  const record = { '$ab:obj': { nested: true } };
  const trip = await roundTrip({ record });
  eq('$ab:obj 键也能往返', trip.decoded.record, record);
}
