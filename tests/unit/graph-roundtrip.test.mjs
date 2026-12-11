// 图往返：固定夹具与 sameGraph 的逐项比较
import { load, check, eq } from '../support/unit.mjs';
import { installDomStubs } from '../support/dom.mjs';
import { makeRoundTrip } from '../support/graph.mjs';

installDomStubs();

const { encodeValue } = await load('pack/encode.ts', 'graph-round-encode');
const { createDecoder } = await load('pack/decode.ts', 'graph-round-decode');
const { BlobTable } = await load('pack/blob.ts', 'graph-round-blob');
const { sameGraph } = await load('tests/support/samegraph.ts', 'graph-same');

const roundTrip = makeRoundTrip(encodeValue, createDecoder, BlobTable);

async function exchange(name, value) {
  const result = await roundTrip(value);
  check(`${name} 图等价`, await sameGraph(value, result.decoded), result.text.slice(0, 300));
  return result;
}

/* ---------- 标量 ---------- */
await exchange('标量', [null, true, false, 0, -0, 1.5, NaN, Infinity, -Infinity, 123n, 'x', '']);
await exchange('转义字符串', ['\ud800', 'a\u0000b', '中文', 'data:text/plain;base64,AAAA']);

/* ---------- 普通对象与属性存在性 ---------- */
await exchange('普通对象', { a: 1, b: 'x', c: null });
await exchange('undefined 键', { a: undefined, b: 1 });
await exchange('特殊键', JSON.parse('{"__proto__":{"x":1},"constructor":2,"prototype":3,"$ab:date":"literal"}'));
await exchange('嵌套对象', { a: { b: { c: { d: [1, { e: 2 }] } } } });

/* ---------- 数组 ---------- */
await exchange('密集数组', [1, 2, 3]);
await exchange('空洞数组', [1, , 3]);
await exchange('尾部空洞', [1, 2, , ]);
await exchange('长稀疏数组', Object.assign(new Array(4096), { 0: 'a', 4095: 'z' }));
await exchange('短稀疏数组', Object.assign(new Array(100), { 5: 'a' }));

/* ---------- 共享与环 ---------- */
const shared = { x: 1 };
const topology = { left: shared, right: shared, list: [shared, shared] };
const topologyRound = await exchange('共享引用', topology);
check('共享引用还原成同一个对象', topologyRound.decoded.left === topologyRound.decoded.right
  && topologyRound.decoded.left === topologyRound.decoded.list[0]);

const cyclic = { name: 'a' };
cyclic.self = cyclic;
await exchange('自环', cyclic);

const mutualA = { name: 'a' };
const mutualB = { name: 'b', other: mutualA };
mutualA.other = mutualB;
await exchange('互环', mutualA);

const map = new Map();
map.set(map, map);
await exchange('Map 自环', map);

/* ---------- Map / Set ---------- */
const mapKey = { k: 1 };
await exchange('Map', new Map([[mapKey, mapKey], ['s', 2], [1, 'one']]));
await exchange('Set', new Set([1, 'a', { b: 2 }]));

/* ---------- 时间与正则 ---------- */
await exchange('Date', new Date('2026-11-03T00:00:00.000Z'));
await exchange('非法 Date', new Date(Number.NaN));
await exchange('RegExp', Object.assign(/a+/gi, { lastIndex: 0 }));

/* ---------- 缓冲与视图 ---------- */
const buffer = new ArrayBuffer(16);
new Uint8Array(buffer).set(Array.from({ length: 16 }, (_item, index) => index));
await exchange('ArrayBuffer', buffer);
await exchange('共享缓冲的两个视图', [new Uint8Array(buffer, 0, 8), new Uint8Array(buffer, 8, 8)]);
await exchange('DataView', new DataView(buffer, 3, 5));
await exchange('大端视图', new Float64Array(buffer, 0, 2));
await exchange('BigInt 视图', new BigInt64Array(8));

const resizable = new ArrayBuffer(8, { maxByteLength: 16 });
new Uint8Array(resizable).set([1, 2, 3, 4, 5, 6, 7, 8]);
await exchange('可调整缓冲', resizable);

/* ---------- Blob / File / ImageData ---------- */
await exchange('Blob', new Blob([new Uint8Array([1, 2, 3])], { type: 'x/y' }));
await exchange('空 MIME Blob', new Blob([new Uint8Array([1])], { type: '' }));
await exchange('File', new File([new Uint8Array([1, 2])], 'a.png', { type: 'image/png', lastModified: 1760000000000 }));
await exchange('ImageData', new ImageData(new Uint8ClampedArray([1, 2, 3, 4]), 1, 1));
await exchange('共享 Blob', (() => {
  const blob = new Blob([new Uint8Array([9])], { type: 'z' });
  return { left: blob, right: blob };
})());

/* ---------- Error / DOMException ---------- */
await exchange('Error', new Error('boom'));
await exchange('TypeError', new TypeError('bad'));
await exchange('无栈 Error', (() => {
  const error = new Error('x');
  Object.defineProperty(error, 'stack', { value: undefined, writable: true, configurable: true });
  return error;
})());
await exchange('Error cause 自环', (() => {
  const error = new Error('outer');
  error.cause = error;
  return error;
})());
await exchange('DOMException', new DOMException('failed', 'AbortError'));

/* ---------- 几何 ---------- */
await exchange('2D 矩阵', new DOMMatrix([2, 0, 0, 2, 10, 20]));
await exchange('3D 矩阵', new DOMMatrix([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 1, 2, 3, 1]));
await exchange('只读矩阵', new DOMMatrixReadOnly([1, 0, 0, 1, 5, 6]));
await exchange('点', new DOMPoint(1, 2, 3, 4));
await exchange('只读点', new DOMPointReadOnly(1, 2, 3, 4));
await exchange('矩形', new DOMRect(1, 2, 3, 4));
await exchange('只读矩形', new DOMRectReadOnly(1, 2, 3, 4));
await exchange('四边形共享点', (() => {
  const point = new DOMPoint(1, 2, 3, 4);
  return new DOMQuad(point, point, point, point);
})());

/* ---------- 装箱 ---------- */
await exchange('装箱 Number', new Number(-0));
await exchange('装箱 String', new String('x'));
await exchange('装箱 Boolean', new Boolean(false));
await exchange('装箱 BigInt', Object(10n));

/* ---------- 比较器本身的判别力 ---------- */
const differentTopology = () => ({ left: { x: 1 }, right: { x: 1 } });
const sameTopology = () => {
  const item = { x: 1 };
  return { left: item, right: item };
};
check('值相同但拓扑不同判不等', !(await sameGraph(differentTopology(), sameTopology())));
check('同构图判相等', await sameGraph(sameTopology(), sameTopology()));
check('undefined 键与缺键判不等', !(await sameGraph({ a: undefined }, {})));
check('-0 与 0 判不等', !(await sameGraph(-0, 0)));
check('NaN 与 NaN 判相等', await sameGraph(NaN, NaN));
check('空洞与 null 判不等', !(await sameGraph([1, , 3], [1, null, 3])));
check('不同构造器的视图判不等', !(await sameGraph(new Uint8Array([1]), new Int8Array([1]))));
check('不同 Error 子类判不等', !(await sameGraph(new Error('x'), new TypeError('x'))));
check('不同原型判不等', !(await sameGraph({}, Object.assign(Object.create(null), {}))));
