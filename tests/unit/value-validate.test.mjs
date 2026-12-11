// 写入前校验：引用、id、范围、数据块与资源上限，结果必须与解码器一致地拒绝
import { load, check } from '../support/unit.mjs';
import { installDomStubs } from '../support/dom.mjs';
import { seeded } from '../support/graph.mjs';

installDomStubs();

const { validateEncoded } = await load('pack/validate.ts', 'validate');
const { createDecoder } = await load('pack/decode.ts', 'validate-decode');
const { encodeValue } = await load('pack/encode.ts', 'validate-encode');
const { BlobTable } = await load('pack/blob.ts', 'validate-blob');

const resolve = file => (file === 'buf' ? new Uint8Array(8) : file === 'img' ? new Uint8Array(4) : null);

function rejects(label, value, id, resolver = resolve) {
  let error = null;
  try {
    validateEncoded(value, resolver);
  } catch (caught) {
    error = caught;
  }
  check(label, error?.id === id, `${error?.id ?? 'no error'} · ${error?.message ?? ''}`);
  let decodedError;
  try {
    createDecoder(2, resolver).decode(value);
  } catch (caught) {
    decodedError = caught;
  }
  check(`${label}：解码同步拒绝`, Boolean(decodedError?.id), decodedError?.message ?? 'no error');
}

function accepts(label, value, resolver = resolve) {
  let error;
  try {
    validateEncoded(value, resolver);
    createDecoder(2, resolver).decode(value);
  } catch (caught) {
    error = caught;
  }
  check(`${label}：预检与解码均通过`, !error, `${error?.id} · ${error?.message}`);
}

/* ---------- 引用与 id ---------- */
rejects('前向引用被拒', { '$ab:ref': 0 }, 'valueRefUnknown');
rejects('重复 id 被拒', { a: { '$ab:id': 0 }, b: { '$ab:id': 0 } }, 'valueIdDuplicate');
rejects('引用 id 非法被拒', { '$ab:ref': '0' }, 'valueRefInvalid');
rejects('负数 id 被拒', { a: { '$ab:id': -1 } }, 'valueShapeInvalid');
rejects('未知标记被拒', { '$ab:wat': 1 }, 'valueTagUnknown');
rejects('标记夹带未知键被拒', { '$ab:map': [], '$ab:wat': 1 }, 'valueTagUnknown');

/* ---------- 数据块 ---------- */
rejects('缓冲缺块被拒', { '$ab:buffer': true, '$ab:blob': 'missing' }, 'bundleMissingEntry');
rejects('Blob 缺块被拒', { '$ab:blob': 'missing', '$ab:mime': 'x' }, 'bundleMissingEntry');
rejects('打包块范围越界被拒', { '$ab:blob': 'img', '$ab:range': [0, 9] }, 'valueRangeInvalid');
rejects('打包块范围类型不对被拒', { '$ab:blob': 'img', '$ab:range': [0] }, 'valueShapeInvalid');

/* ---------- 视图 ---------- */
rejects('视图类型不在白名单被拒', { '$ab:view': { type: 'Float16Array', buffer: { '$ab:buffer': true, '$ab:blob': 'buf' }, byteOffset: 0, length: 1 } }, 'valueShapeInvalid');
rejects('视图偏移越界被拒', { '$ab:view': { type: 'Uint8Array', buffer: { '$ab:buffer': true, '$ab:blob': 'buf' }, byteOffset: 4, length: 8 } }, 'valueRangeInvalid');
rejects('DataView 越界被拒', { '$ab:view': { type: 'DataView', buffer: { '$ab:buffer': true, '$ab:blob': 'buf' }, byteOffset: 4, byteLength: 8 } }, 'valueRangeInvalid');
rejects('引用缓冲的视图越界被拒', {
  a: { '$ab:buffer': true, '$ab:blob': 'buf', '$ab:id': 0 },
  b: { '$ab:view': { type: 'Uint8Array', buffer: { '$ab:ref': 0 }, byteOffset: 4, length: 8 } },
}, 'valueRangeInvalid');
// 引用指向的不是缓冲：解码器会拒绝，预检也必须拒绝
rejects('视图缓冲指向非缓冲被拒', {
  a: { '$ab:id': 0, x: 1 },
  b: { '$ab:view': { type: 'Uint8Array', buffer: { '$ab:ref': 0 }, byteOffset: 0, length: 1 } },
}, 'valueShapeInvalid');
rejects('视图缓冲不是编码节点被拒', { '$ab:view': { type: 'Uint8Array', buffer: {}, byteOffset: 0, length: 1 } }, 'valueShapeInvalid');

/* ---------- 数组与空洞 ---------- */
rejects('普通数组里的空洞标记必须是 true', [1, { '$ab:hole': 1 }], 'valueShapeInvalid');
rejects('普通数组里的空洞标记不能夹带键', [{ '$ab:hole': true, '$ab:wat': 1 }], 'valueTagUnknown');
rejects('带 id 数组里的空洞标记必须是 true', { '$ab:arr': [{ '$ab:hole': 'yes' }], '$ab:id': 0 }, 'valueShapeInvalid');
rejects('Set 里不接受空洞标记', { '$ab:set': [{ '$ab:hole': true }] }, 'valueShapeInvalid');

/* ---------- 缓冲与图像 ---------- */
rejects('不可调整的缓冲不接受上限字段', { '$ab:buffer': true, '$ab:blob': 'buf', '$ab:maxByteLength': 16 }, 'valueShapeInvalid');
rejects('可调整缓冲的上限小于长度被拒', { '$ab:buffer': true, '$ab:blob': 'buf', '$ab:resizable': true, '$ab:maxByteLength': 4 }, 'valueShapeInvalid');
rejects('图像字节数与尺寸不符被拒', { '$ab:image': { width: 2, height: 2 }, '$ab:blob': 'img' }, 'valueShapeInvalid');

/* ---------- 资源上限 ---------- */
let deep = 1;
for (let index = 0; index < 600; index++) deep = [deep];
rejects('嵌套过深被拒', deep, 'valueDepthExceeded');
rejects('节点过多被拒', new Array(1000001).fill({}), 'valueNodeLimit');

/* ---------- 正常结构通过 ---------- */
let passed = true;
try {
  validateEncoded({
    a: 1,
    b: { '$ab:undef': true },
    c: [1, { '$ab:hole': true }, 3],
    d: { '$ab:date': 'invalid' },
    e: { '$ab:sparse': { length: 4096, items: [[0, 'x']] } },
    f: { '$ab:view': { type: 'Uint8Array', buffer: { '$ab:buffer': true, '$ab:blob': 'buf' }, byteOffset: 0, length: 8 } },
    g: { '$ab:error': { type: 'Error', message: 'x' } },
    h: { '$ab:obj': { '$ab:date': 'literal' } },
  }, resolve);
} catch {
  passed = false;
}
check('合法结构通过校验', passed);

/* ---------- 字段与构造合法性 ---------- */
const bufferNode = { '$ab:buffer': true, '$ab:blob': 'buf' };
const pointNode = { '$ab:dom': { type: 'DOMPoint', v: [0, 0, 0, 1] } };
const matrixNode = { '$ab:dom': { type: 'DOMMatrix', m: [1, 0, 0, 1, 0, 0], is2D: true } };
const imageNode = { '$ab:image': { width: 1, height: 1 }, '$ab:blob': 'img' };
for (const [label, node, id = 'valueShapeInvalid'] of [
  ['缓冲标记不是 true', { '$ab:buffer': false, '$ab:blob': 'buf' }],
  ['MIME 类型错误', { '$ab:blob': 'buf', '$ab:mime': 1 }],
  ['range 夹带 File', { '$ab:blob': 'buf', '$ab:range': [0, 1], '$ab:file': { name: 'a', lastModified: 0 } }],
  ['range 夹带 id', { '$ab:blob': 'buf', '$ab:range': [0, 1], '$ab:id': 0 }],
  ['File 缺名字', { '$ab:blob': 'buf', '$ab:file': { lastModified: 0 } }],
  ['File 名字类型错误', { '$ab:blob': 'buf', '$ab:file': { name: 1, lastModified: 0 } }],
  ['File 缺时间', { '$ab:blob': 'buf', '$ab:file': { name: 'a' } }],
  ['File 时间非有限数', { '$ab:blob': 'buf', '$ab:file': { name: 'a', lastModified: Infinity } }],
  ['File 时间类型错误', { '$ab:blob': 'buf', '$ab:file': { name: 'a', lastModified: '0' } }],
  ['date 类型错误', { '$ab:date': 0 }],
  ['date 无法解析', { '$ab:date': 'not a date' }],
  ['re source 类型错误', { '$ab:re': { source: 0, flags: '' } }],
  ['re flags 类型错误', { '$ab:re': { source: '', flags: 0 } }],
  ['re 非法 flag', { '$ab:re': { source: '', flags: 'z' } }],
  ['re 重复 flag', { '$ab:re': { source: '', flags: 'gg' } }],
  ['re 互斥 uv flags', { '$ab:re': { source: '', flags: 'uv' } }],
  ['re 非法 source', { '$ab:re': { source: '[', flags: '' } }],
  ['re source 与 u 不兼容', { '$ab:re': { source: '\\a', flags: 'u' } }],
  ['re lastIndex 负数', { '$ab:re': { source: '', flags: '', lastIndex: -1 } }],
  ['re lastIndex 小数', { '$ab:re': { source: '', flags: '', lastIndex: 0.5 } }],
  ['re lastIndex 类型错误', { '$ab:re': { source: '', flags: '', lastIndex: '0' } }],
  ['boxed 未知类型', { '$ab:boxed': { type: 'Symbol', value: 'x' } }],
  ['boxed Number 值不是数字', { '$ab:boxed': { type: 'Number', value: '1' } }],
  ['boxed String 值不是字符串', { '$ab:boxed': { type: 'String', value: 1 } }],
  ['boxed Boolean 值不是布尔', { '$ab:boxed': { type: 'Boolean', value: 1 } }],
  ['boxed BigInt 值不是字符串', { '$ab:boxed': { type: 'BigInt', value: 1 } }],
  ['boxed BigInt 非十进制', { '$ab:boxed': { type: 'BigInt', value: '1.5' } }],
  ['num 未知值', { '$ab:num': '1' }],
  ['bigint 非字符串', { '$ab:bigint': 1 }],
  ['bigint 非十进制', { '$ab:bigint': '0xff' }],
  ['undef 必须为 true', { '$ab:undef': false }],
  ['image colorSpace 非字符串', { ...imageNode, '$ab:image': { width: 1, height: 1, colorSpace: 1 } }],
  ['Error message 非字符串', { '$ab:error': { message: 1 } }],
  ['Error stack 非字符串', { '$ab:error': { stack: 1 } }],
  ['DOMException name 非字符串', { '$ab:domerror': { name: 1, message: 'x' } }],
  ['DOMException message 非字符串', { '$ab:domerror': { name: 'Error', message: 1 } }],
  ['点分量数量错误', { '$ab:dom': { type: 'DOMPoint', v: [0, 0] } }],
  ['点分量不是数字', { '$ab:dom': { type: 'DOMPoint', v: [0, 0, '0', 1] } }],
  ['点缺 v 却带 m', { '$ab:dom': { type: 'DOMPoint', m: [0, 0, 0, 1] } }],
  ['矩阵缺 m 却带 v', { '$ab:dom': { type: 'DOMMatrix', v: [1, 0, 0, 1, 0, 0], is2D: true } }],
  ['矩阵分量数量错误', { '$ab:dom': { type: 'DOMMatrix', m: [1], is2D: true } }],
  ['矩阵 is2D 类型错误', { '$ab:dom': { ...matrixNode['$ab:dom'], is2D: 1 } }],
  ['矩阵 is2D 与构造结果不符', { '$ab:dom': { ...matrixNode['$ab:dom'], is2D: false } }],
  ['四边形点数错误', { '$ab:dom': { type: 'DOMQuad', p: [] } }],
  ['四边形顶点不是 DOMPoint', { '$ab:dom': { type: 'DOMQuad', p: [pointNode, pointNode, pointNode, {}] } }],
  ['视图缓冲为空值', { '$ab:view': { type: 'Uint8Array', buffer: null, byteOffset: 0, length: 0 } }],
  ['视图自引用尚未定义', { '$ab:view': { type: 'Uint8Array', buffer: { '$ab:ref': 0 }, byteOffset: 0, length: 0 }, '$ab:id': 0 }, 'valueRefUnknown'],
  ['装箱值自引用尚未定义', { '$ab:boxed': { type: 'Number', value: { '$ab:ref': 0 } }, '$ab:id': 0 }, 'valueRefUnknown'],
  ['几何分量自引用尚未定义', { '$ab:dom': { type: 'DOMPoint', v: [{ '$ab:ref': 0 }, 0, 0, 1] }, '$ab:id': 0 }, 'valueRefUnknown'],
]) {
  rejects(label, node, id);
}

for (const [label, value] of [
  ['num', { '$ab:num': 'NaN' }],
  ['bigint', { '$ab:bigint': '10' }],
  ['undef', { '$ab:undef': true }],
]) {
  rejects(`${label} 不允许 id`, { ...value, '$ab:id': 0 }, 'valueTagUnknown');
}
rejects('视图偏移未对齐', { '$ab:view': { type: 'Uint16Array', buffer: bufferNode, byteOffset: 1, length: 1 } }, 'valueRangeInvalid');
rejects('视图 id 与内部缓冲 id 重复', {
  '$ab:view': { type: 'Uint8Array', buffer: { ...bufferNode, '$ab:id': 0 }, byteOffset: 0, length: 1 }, '$ab:id': 0,
}, 'valueIdDuplicate');
rejects('ref 不能夹带其他键', { '$ab:ref': 0, x: 1 }, 'valueRefInvalid');

// 组合标记的判据不能受 JSON 属性顺序影响。
for (const node of [
  { ...bufferNode }, imageNode,
  { '$ab:blob': 'buf', '$ab:range': [0, 1] },
  { '$ab:blob': 'buf', '$ab:file': { name: 'a', lastModified: 0 } },
]) {
  accepts('组合标记倒序', Object.fromEntries(Object.entries(node).reverse()));
}
for (const key of ['$ab:mime', '$ab:file', '$ab:range']) {
  const value = key === '$ab:mime' ? '' : key === '$ab:file' ? { name: 'a', lastModified: 0 } : [0, 1];
  for (const entries of [Object.entries({ ...imageNode, [key]: value }), Object.entries({ ...imageNode, [key]: value }).reverse()]) {
    rejects(`ImageData 禁止混入 ${key}`, Object.fromEntries(entries), 'valueTagUnknown');
  }
}

/* ---------- 平台构造器与选项 ---------- */
for (const [name, node] of [
  ['BigInt64Array', { '$ab:view': { type: 'BigInt64Array', buffer: bufferNode, byteOffset: 0, length: 1 } }],
  ['DataView', { '$ab:view': { type: 'DataView', buffer: bufferNode, byteOffset: 0, byteLength: 1 } }],
  ['ImageData', imageNode],
  ['File', { '$ab:blob': 'buf', '$ab:file': { name: 'a', lastModified: 0 } }],
  ['Blob', { '$ab:blob': 'buf' }],
  ['TypeError', { '$ab:error': { type: 'TypeError' } }],
  ['DOMException', { '$ab:domerror': { name: 'Error', message: 'x' } }],
  ['DOMPoint', pointNode],
]) {
  const saved = globalThis[name];
  // resolver 不依赖正在移除的 Uint8Array 构造器。
  const blocks = new Map([['buf', resolve('buf')], ['img', resolve('img')]]);
  try {
    globalThis[name] = undefined;
    rejects(`${name} 构造器缺失`, node, 'valueShapeInvalid', file => blocks.get(file) ?? null);
  } finally {
    globalThis[name] = saved;
  }
}
const OriginalImageData = globalThis.ImageData;
try {
  globalThis.ImageData = class extends OriginalImageData {
    constructor(source, width, height, settings) {
      const options = typeof source === 'number' ? height : settings;
      if (options?.colorSpace && !['srgb', 'display-p3'].includes(options.colorSpace)) throw new TypeError('colorSpace');
      super(source, width, height, settings);
    }
  };
  rejects('平台拒绝未知 colorSpace', { ...imageNode, '$ab:image': { width: 1, height: 1, colorSpace: 'unknown' } }, 'valueShapeInvalid');
  accepts('平台接受 display-p3', { ...imageNode, '$ab:image': { width: 1, height: 1, colorSpace: 'display-p3' } });
} finally {
  globalThis.ImageData = OriginalImageData;
}

/* ---------- 正常类型、共享与循环 ---------- */
for (const [label, node] of [
  ['规范日期', { '$ab:date': '2026-11-05T00:00:00.000Z' }],
  ['无效日期哨兵', { '$ab:date': 'invalid' }],
  ['合法正则', { '$ab:re': { source: 'a+b', flags: 'gi', lastIndex: 2 } }],
  ['非 u 模式接受转义', { '$ab:re': { source: '\\a', flags: '' } }],
  ['装箱 Number 标记', { '$ab:boxed': { type: 'Number', value: { '$ab:num': '-0' } } }],
  ['装箱 String', { '$ab:boxed': { type: 'String', value: 'x' } }],
  ['装箱 Boolean', { '$ab:boxed': { type: 'Boolean', value: false } }],
  ['装箱 BigInt', { '$ab:boxed': { type: 'BigInt', value: '-10' } }],
  ['Error 未知类型回退', { '$ab:error': { type: 'CustomError', stack: null } }],
  ['Error cause 自环', { '$ab:error': { cause: { '$ab:ref': 0 } }, '$ab:id': 0 }],
  ['Map 自环', { '$ab:map': [[{ '$ab:ref': 0 }, { '$ab:ref': 0 }]], '$ab:id': 0 }],
  ['Set 自环', { '$ab:set': [{ '$ab:ref': 0 }], '$ab:id': 0 }],
  ['数组自环', { '$ab:arr': [{ '$ab:ref': 0 }], '$ab:id': 0 }],
  ['稀疏数组自环', { '$ab:sparse': { length: 4, items: [[0, { '$ab:ref': 0 }]] }, '$ab:id': 0 }],
  ['点数字标记', { '$ab:dom': { type: 'DOMPoint', v: [{ '$ab:num': 'NaN' }, { '$ab:num': '-0' }, 0, 1] } }],
  ['四边形引用已定义顶点', { a: { ...pointNode, '$ab:id': 0 }, b: { '$ab:dom': { type: 'DOMQuad', p: Array(4).fill({ '$ab:ref': 0 }) } } }],
  ['矩阵', matrixNode],
  ['可调整缓冲', { ...bufferNode, '$ab:resizable': true, '$ab:maxByteLength': 16 }],
  ['共享缓冲视图', { a: { ...bufferNode, '$ab:id': 0 }, b: { '$ab:view': { type: 'Uint16Array', buffer: { '$ab:ref': 0 }, byteOffset: 2, length: 3 } } }],
]) {
  accepts(label, node);
}

const exception = new DOMException('failed', 'AbortError');
const blobs = new BlobTable();
const sharedException = JSON.parse(JSON.stringify(await encodeValue({ a: exception, b: exception }, blobs, 'probe')));
accepts('编码器产出的共享 DOMException', sharedException);
const restoredException = createDecoder(2, resolve).decode(sharedException);
check('DOMException 首次有 id、后续引用同一实例', sharedException.a['$ab:id'] === 0
  && sharedException.b['$ab:ref'] === 0 && restoredException.a === restoredException.b
  && restoredException.a.name === exception.name && restoredException.a.message === exception.message);
rejects('DOMException 重复 id', [sharedException.a, sharedException.a], 'valueIdDuplicate');

// 只提供长度的块：预检若尝试复制、切片或编码二进制就会失败。
const metadataOnly = new Proxy({ length: 8 }, {
  get(target, key) {
    if (key === 'length') return target.length;
    throw new Error(`不应读取二进制 ${String(key)}`);
  },
});
let lightweight = true;
try {
  validateEncoded([bufferNode, { '$ab:blob': 'buf', '$ab:range': [0, 8] },
    { '$ab:image': { width: 2, height: 1, colorSpace: 'srgb' }, '$ab:blob': 'buf' }], () => metadataOnly);
} catch {
  lightweight = false;
}
check('预检只读取二进制长度', lightweight);

/* ---------- 固定种子结构变异，双向比较接受判据 ---------- */
const random = seeded(0x1105);
const samples = [bufferNode, pointNode, matrixNode, imageNode,
  { '$ab:re': { source: 'a', flags: 'g', lastIndex: 0 } },
  { '$ab:boxed': { type: 'Number', value: 1 } },
  { '$ab:error': { type: 'Error', message: 'x', stack: null } },
  { '$ab:domerror': { name: 'Error', message: 'x' } },
  { '$ab:blob': 'buf', '$ab:file': { name: 'a', lastModified: 0 } },
  { '$ab:blob': 'buf', '$ab:range': [0, 1] },
  { '$ab:num': 'NaN' }, { '$ab:bigint': '1' }, { '$ab:undef': true }, { '$ab:date': 'invalid' },
];
const replacements = [null, false, 0, -1, 0.5, '', 'x', [], {}, { '$ab:ref': 0 }];
let mismatch;
for (let round = 0; round < 1500; round++) {
  const node = structuredClone(samples[Math.floor(random() * samples.length)]);
  const key = Object.keys(node)[Math.floor(random() * Object.keys(node).length)];
  const target = node[key] && typeof node[key] === 'object' && !Array.isArray(node[key]) ? node[key] : node;
  const field = Object.keys(target)[Math.floor(random() * Object.keys(target).length)];
  if (random() < 0.2) delete target[field];
  else target[field] = structuredClone(replacements[Math.floor(random() * replacements.length)]);
  const entries = Object.entries(node);
  const reordered = Object.fromEntries(random() < 0.5 ? entries.reverse() : entries);
  let validated = true;
  let decoded = true;
  try { validateEncoded(reordered, resolve); } catch { validated = false; }
  try { createDecoder(2, resolve).decode(reordered); } catch { decoded = false; }
  if (validated !== decoded) { mismatch = { round, node: reordered, validated, decoded }; break; }
}
check('1500 轮结构变异的接受/拒绝判据一致', !mismatch, JSON.stringify(mismatch));
