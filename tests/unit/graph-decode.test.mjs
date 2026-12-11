// 图解码：严格校验、引用规则、资源限制与原型处理
import { load, check, eq } from '../support/unit.mjs';
import { installDomStubs } from '../support/dom.mjs';

installDomStubs();

const { createDecoder } = await load('pack/decode.ts', 'graph-decode');

const empty = () => createDecoder(2, () => null);
const decode = (value, resolve = () => null) => createDecoder(2, resolve).decode(value);

function rejects(label, value, id, resolve) {
  let error = null;
  try {
    decode(value, resolve);
  } catch (caught) {
    error = caught;
  }
  check(label, error?.id === id, `${error?.id ?? 'no error'} · ${error?.message ?? ''}`);
}

/* ---------- 标记与形状 ---------- */
rejects('未知标记报错', { '$ab:wat': 1 }, 'valueTagUnknown');
rejects('引用带其他键报错', { '$ab:ref': 0, extra: 1 }, 'valueRefInvalid');
rejects('前向引用报错', { '$ab:ref': 0 }, 'valueRefUnknown');
rejects('引用 id 类型不对报错', { '$ab:ref': '0' }, 'valueRefInvalid');
rejects('重复 id 报错', { a: { '$ab:id': 0 }, b: { '$ab:id': 0 } }, 'valueIdDuplicate');
rejects('负数 id 报错', { a: { '$ab:id': -1 } }, 'valueShapeInvalid');
rejects('转义层夹带其他键报错', { '$ab:obj': {}, extra: 1 }, 'valueShapeInvalid');
rejects('转义层不是对象报错', { '$ab:obj': [] }, 'valueShapeInvalid');
rejects('num 取值非法报错', { '$ab:num': '1' }, 'valueShapeInvalid');
rejects('bigint 不是整数字符串报错', { '$ab:bigint': '1.5' }, 'valueShapeInvalid');
rejects('date 非法报错', { '$ab:date': 'not-a-date' }, 'valueShapeInvalid');
rejects('正则 flags 非法报错', { '$ab:re': { source: 'a', flags: 'zz' } }, 'valueShapeInvalid');
rejects('正则 lastIndex 非法报错', { '$ab:re': { source: 'a', flags: '', lastIndex: -1 } }, 'valueShapeInvalid');
rejects('空洞出现在数组之外报错', { a: { '$ab:hole': true } }, 'valueShapeInvalid');
rejects('空洞标记不是 true 报错', [1, { '$ab:hole': 1 }], 'valueShapeInvalid');
rejects('undef 不是 true 报错', { '$ab:undef': 1 }, 'valueShapeInvalid');
rejects('map 不是数组报错', { '$ab:map': {} }, 'valueShapeInvalid');
rejects('map 键值对长度不对报错', { '$ab:map': [[1]] }, 'valueShapeInvalid');
rejects('set 不是数组报错', { '$ab:set': {} }, 'valueShapeInvalid');
rejects('boxed 类型不支持报错', { '$ab:boxed': { type: 'Symbol', value: 1 } }, 'valueShapeInvalid');
rejects('boxed 值类型不对报错', { '$ab:boxed': { type: 'String', value: 1 } }, 'valueShapeInvalid');
rejects('dom 类型不在白名单报错', { '$ab:dom': { type: 'Node', v: [1, 2, 3, 4] } }, 'valueShapeInvalid');
rejects('矩形分量数量不对报错', { '$ab:dom': { type: 'DOMRect', v: [1, 2, 3] } }, 'valueShapeInvalid');
rejects('矩阵分量数量不对报错', { '$ab:dom': { type: 'DOMMatrix', m: [1, 2], is2D: true } }, 'valueShapeInvalid');

/* ---------- 视图 ---------- */
const resolveBuffer = file => (file === 'buf' ? new Uint8Array(8) : null);
rejects('视图类型不在白名单报错', { '$ab:view': { type: 'Float16Array', buffer: { '$ab:buffer': true, '$ab:blob': 'buf' }, byteOffset: 0, length: 1 } }, 'valueShapeInvalid', resolveBuffer);
rejects('视图偏移越界报错', { '$ab:view': { type: 'Uint8Array', buffer: { '$ab:buffer': true, '$ab:blob': 'buf' }, byteOffset: 4, length: 8 } }, 'valueRangeInvalid', resolveBuffer);
rejects('视图偏移未对齐报错', { '$ab:view': { type: 'Uint16Array', buffer: { '$ab:buffer': true, '$ab:blob': 'buf' }, byteOffset: 1, length: 2 } }, 'valueRangeInvalid', resolveBuffer);
rejects('DataView 越界报错', { '$ab:view': { type: 'DataView', buffer: { '$ab:buffer': true, '$ab:blob': 'buf' }, byteOffset: 4, byteLength: 8 } }, 'valueRangeInvalid', resolveBuffer);
rejects('缓冲缺块报错', { '$ab:buffer': true, '$ab:blob': 'missing' }, 'bundleMissingEntry');

/* ---------- 稀疏数组 ---------- */
rejects('稀疏长度非法报错', { '$ab:sparse': { length: -1, items: [] } }, 'valueShapeInvalid');
rejects('稀疏索引越界报错', { '$ab:sparse': { length: 2, items: [[2, 1]] } }, 'valueShapeInvalid');
rejects('稀疏索引乱序报错', { '$ab:sparse': { length: 4, items: [[2, 1], [1, 2]] } }, 'valueShapeInvalid');
rejects('稀疏索引重复报错', { '$ab:sparse': { length: 4, items: [[1, 1], [1, 2]] } }, 'valueShapeInvalid');

/* ---------- 资源限制 ---------- */
let deep = 1;
for (let index = 0; index < 600; index++) deep = [deep];
rejects('嵌套过深报错', deep, 'valueDepthExceeded');
rejects('节点过多报错', new Array(1000001).fill({}), 'valueNodeLimit');

/* ---------- 正常还原 ---------- */
eq('转义层还原字面量键', decode({ '$ab:obj': { '$ab:date': 'literal' } }), { '$ab:date': 'literal' });
eq('反转义后原型仍是 Object.prototype', Object.getPrototypeOf(decode({ '$ab:obj': { a: 1 } })), Object.prototype);

const special = decode(JSON.parse('{"__proto__":{"polluted":1},"constructor":2}'));
check('__proto__ 是自有数据属性', Object.prototype.hasOwnProperty.call(special, '__proto__'));
check('__proto__ 不改原型', Object.getPrototypeOf(special) === Object.prototype);
eq('constructor 是自有属性', Object.prototype.hasOwnProperty.call(special, 'constructor'), true);
check('解码不污染 Object.prototype', Object.prototype.polluted === undefined);

const cyclic = { name: 'a', self: { '$ab:ref': 0 }, '$ab:id': 0 };
const cycleValue = decode(cyclic);
check('后向引用还原成同一个对象', cycleValue.self === cycleValue);

const mapValue = decode({ '$ab:map': [[{ '$ab:id': 0 }, { '$ab:ref': 0 }]] });
eq('Map 自引用成立', [...mapValue.keys()][0] === [...mapValue.values()][0], true);

const setValue = decode({ '$ab:set': [{ '$ab:id': 0 }] });
eq('Set 元素还原', [...setValue][0] instanceof Object, true);

const sparse = decode({ '$ab:sparse': { length: 4096, items: [[0, 'a'], [4095, 'z']] } });
eq('稀疏数组长度', sparse.length, 4096);
check('稀疏数组空洞保留', !(1 in sparse));

const image = decode({ '$ab:image': { width: 1, height: 1 }, '$ab:blob': 'img' }, file => (file === 'img' ? new Uint8Array([1, 2, 3, 4]) : null));
eq('ImageData 还原', [image.width, image.height, [...image.data]], [1, 1, [1, 2, 3, 4]]);

const domerror = decode({ '$ab:domerror': { name: 'AbortError', message: 'x' } });
check('DOMException 还原', domerror instanceof DOMException && domerror.name === 'AbortError' && domerror.code === 20);

const matrix = decode({ '$ab:dom': { type: 'DOMMatrix', m: [2, 0, 0, 2, 10, 20], is2D: true } });
eq('矩阵还原', [matrix.a, matrix.b, matrix.c, matrix.d, matrix.e, matrix.f, matrix.is2D], [2, 0, 0, 2, 10, 20, true]);
rejects('矩阵 is2D 不一致报错', { '$ab:dom': { type: 'DOMMatrix', m: [2, 0, 0, 2, 10, 20, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1], is2D: true } }, 'valueShapeInvalid');

const error = decode({ '$ab:error': { type: 'RangeError', message: 'x', stack: null } });
check('Error 还原构造器与栈', error instanceof RangeError && error.stack === undefined, String(error.stack));

const unknownError = decode({ '$ab:error': { type: 'WeirdError', message: 'x' } });
check('未知 Error 类型退回 Error', unknownError.constructor === Error && unknownError.message === 'x');

/* ---------- 格式 1：宽松 ---------- */
const v1 = createDecoder(1, () => null);
eq('v1 未知标记按普通对象处理', JSON.stringify(v1.decode({ '$ab:wat': 1 })), JSON.stringify({ '$ab:wat': 1 }));
eq('v1 普通对象保留原型', Object.getPrototypeOf(v1.decode({ a: 1 })), Object.prototype);
eq('v1 转义层还原', JSON.stringify(v1.decode({ '$ab:obj': { '$ab:date': 'x' } })), '{"$ab:date":"x"}');
