// 分块 JSON 写入器：输出必须与 JSON.stringify 逐字节一致
import { load, check, eq } from '../support/unit.mjs';

const { createJsonWriter, jsonStringByteLength } = await load('core/jsonwrite.ts', 'jsonwrite');

const encoder = new TextEncoder();
const decoder = new TextDecoder();

/** 跑一遍 writer，把分块拼回字符串 */
async function render(value, chunkSize) {
  const chunks = [];
  const writer = createJsonWriter({ write: chunk => { chunks.push(chunk); } }, chunkSize);
  writer.value(value);
  await writer.flush();
  const total = chunks.reduce((sum, chunk) => sum + chunk.length, 0);
  const out = new Uint8Array(total);
  let at = 0;
  for (const chunk of chunks) {
    out.set(chunk, at);
    at += chunk.length;
  }
  return { data: Buffer.from(out), text: decoder.decode(out), chunks: chunks.length, bytes: total };
}

/** 与 JSON.stringify 比字节；chunkSize 给小值可以逼出「一条值跨多块」 */
async function same(name, value, chunkSize) {
  const got = await render(value, chunkSize);
  const want = JSON.stringify(value);
  const ok = got.data.equals(Buffer.from(want, 'utf8'));
  check(name, ok, ok ? '' : `\n  got  ${got.text.slice(0, 120)}\n  want ${want.slice(0, 120)}`);
  return got;
}

/* ---------- 标量 ---------- */
await same('null', null);
await same('true / false', [true, false]);
await same('整数', [0, 1, -1, 42, 9007199254740991]);
await same('-0 按 0 写', [-0]);
await same('小数', [1.5, -0.25, 1e-7, 1.7976931348623157e308]);
await same('大数指数形式', [1e21, 1e-21]);
// JSON 没有这三个值，必须写成 null；写成 NaN / Infinity 会让整包解析失败
await same('NaN / ±Infinity 落 null', [Number.NaN, Infinity, -Infinity]);
await same('空字符串', ['', { a: '' }]);

/* ---------- 字符串转义 ---------- */
await same('引号与反斜杠', ['a"b', 'a\\b', '"\\"']);
await same('控制字符', ['\u0000\u0001\t\n\r\u001f']);
await same('中文', ['中文测试', { 键: '值' }]);
await same('emoji（代理对）', ['😀🎉', { 表情: '👍' }]);
// 孤立代理：encodeInto 会换成 U+FFFD，必须走 JSON.stringify 的 \udXXX
await same('孤立代理', ['\ud800', 'a\udfffb']);
await same('带引号的键', [{ 'a"b': 1, 'c\\d': 2, '键\n名': 3 }]);
await same('斜杠不转义', ['a/b', '</script>']);

/* ---------- 结构 ---------- */
await same('空对象与空数组', [{}, [], { a: {}, b: [] }]);
await same('嵌套', [{ a: [1, { b: [2, { c: null }] }] }]);
await same('对象里的 undefined 丢键', [{ a: 1, b: undefined, c: 2 }]);
await same('数组里的 undefined 写 null', [[1, undefined, 3]]);
await same('稀疏数组', [[1, , 3]]); // eslint-disable-line no-sparse-arrays
await same('Date 走 toJSON', [new Date(0)]);
await same('自定义 toJSON', [{ toJSON: () => ({ a: 1 }) }]);
await same('toJSON 返回标量', [{ toJSON: () => 'x' }]);

/* ---------- 分块边界 ---------- */
// 一条 300 KB 的字符串远大于默认 256 KB 缓冲，逼出「单条值撑大缓冲」
const long = 'x'.repeat(300 * 1024);
const longMixed = `${'中'.repeat(50_000)}${'😀'.repeat(10_000)}`;
await same('超长 ASCII 字符串', [long]);
await same('超长混合字符串', [longMixed]);
await same('超长字符串跨块', [long.slice(0, 200_000), '中间', long.slice(0, 200_000)]);

// 转义分支每个码元写 6 字节（`\uXXXX`）：单条字符串超过缓冲时不能截断。
// 43690 个控制字符正好越过默认 256 KB 的 3 倍上界，是这条缺陷的原始触发点。
await same('全控制字符 43690 个', ['\u0001'.repeat(43_690)]);
await same('ASCII 与控制字符各 5 万', [`${'a'.repeat(50_000)}${'\u0001'.repeat(50_000)}`]);
await same('长转义字符串后接普通值', ['\u0001'.repeat(43_690), 'tail']);

// 极小分块：每条值都会被切成多块，拼接顺序不能乱
const tiny = await same('极小分块', { a: [1, 'two', { b: null }], c: true, d: Array.from({ length: 50 }, (_, i) => i) }, 8);
check('极小分块确实切了多块', tiny.chunks >= 2, `chunks=${tiny.chunks}`);
const tinyLong = await same('极小分块 + 长字符串', ['中'.repeat(500), 'x'.repeat(500)], 8);
check('长字符串在极小分块下也切了多块', tinyLong.chunks > 3, `chunks=${tinyLong.chunks}`);

// 64 字节块：分别把代理对放在切片的 UTF-16 边界和 UTF-8 目标边界。
const crossing = [
  'x'.repeat(63) + '😀'.repeat(100),
  '中'.repeat(21) + '😀'.repeat(100),
  'x'.repeat(63) + '\ud800' + '😀'.repeat(100) + '\u0000\n\\"\udfff',
  '中文'.repeat(100),
];
for (const [index, text] of crossing.entries()) {
  await same('跨块字符串 bytes ' + index, { prefix: 1, [text]: text, suffix: 2 }, 64);
  eq('跨块字符串字节计数 ' + index, jsonStringByteLength(text), Buffer.byteLength(JSON.stringify(text)));
}
eq('长 ASCII 字符串字节计数', jsonStringByteLength(long), long.length + 2);
eq('长混合字符串字节计数', jsonStringByteLength(longMixed), Buffer.byteLength(JSON.stringify(longMixed)));
const isolatedLarge = '界😀'.repeat(3000) + '\ud800';
await same('大字符串仍转义孤立代理项', isolatedLarge);
const wellFormedDescriptor = Object.getOwnPropertyDescriptor(String.prototype, 'isWellFormed');
if (wellFormedDescriptor) {
  let legacyWriter;
  try {
    Object.defineProperty(String.prototype, 'isWellFormed', { ...wellFormedDescriptor, value: undefined });
    legacyWriter = (await load('core/jsonwrite.ts', 'jsonwrite-old-webview')).createJsonWriter;
  } finally {
    Object.defineProperty(String.prototype, 'isWellFormed', wellFormedDescriptor);
  }
  const chunks = [];
  const writer = legacyWriter({ write: chunk => { chunks.push(chunk); } }, 64);
  writer.value([longMixed, isolatedLarge]);
  await writer.flush();
  check('无原生代理项检查时仍逐字节一致', Buffer.concat(chunks).equals(Buffer.from(JSON.stringify([longMixed, isolatedLarge]))));
}
{
  const chunks = [];
  const writer = createJsonWriter({ write: chunk => { chunks.push(chunk); } }, 64);
  const text = JSON.stringify({ [crossing[0]]: crossing[2] });
  writer.raw('[');
  writer.raw(text);
  writer.raw(']');
  await writer.flush();
  check('大 raw 片段分块且 UTF-8 原样保留', chunks.every(chunk => chunk.length <= 64)
    && Buffer.concat(chunks).equals(Buffer.from('[' + text + ']')));
}

/* ---------- 字节数 ---------- */
const sized = await render({ a: '中文' }, 64);
eq('UTF-8 字节数与编码结果一致', sized.bytes, encoder.encode(JSON.stringify({ a: '中文' })).length);

/* ---------- 异步 sink ---------- */
{
  const seen = [];
  const writer = createJsonWriter({
    async write(chunk) {
      await new Promise(resolve => setTimeout(resolve, 1));
      seen.push(decoder.decode(chunk));
    },
  }, 64);
  writer.value({ a: 'x'.repeat(100), b: 1 });
  await writer.flush();
  eq('异步 sink 按顺序拼接', seen.join(''), JSON.stringify({ a: 'x'.repeat(100), b: 1 }));
}

/* ---------- 错误传播 ---------- */
{
  const writer = createJsonWriter({ write: async () => { throw new Error('boom'); } }, 64);
  writer.value({ a: 'x'.repeat(200) });
  let caught = null;
  try {
    await writer.flush();
  } catch (error) {
    caught = error;
  }
  eq('sink 出错时 flush 抛出', caught?.message, 'boom');
}

/* ---------- flush 可以反复调 ---------- */
{
  const chunks = [];
  const writer = createJsonWriter({ write: chunk => { chunks.push(chunk.slice()); } }, 64);
  writer.value({ a: 1 });
  await writer.flush();
  await writer.flush();
  eq('重复 flush 不重复输出', decoder.decode(chunks[0]), '{"a":1}');
  eq('重复 flush 不产生新块', chunks.length, 1);
}

// SugarCube 可以替换 JSON.stringify；转义仍须走模块捕获的原生方法。
{
  const original = JSON.stringify;
  const text = '\ud800"\u0000';
  JSON._real_stringify = original;
  try {
    const native = await load('core/jsonwrite.ts', 'jsonwrite-native');
    JSON.stringify = () => '"patched"';
    const chunks = [];
    const writer = native.createJsonWriter({ write: chunk => { chunks.push(chunk); } });
    writer.value(text);
    await writer.flush();
    check('转义不经过 SugarCube 的 stringify', Buffer.concat(chunks).equals(Buffer.from(original(text))));
    check('大小计数也用原生转义', native.jsonStringByteLength(text) === Buffer.byteLength(original(text)));
  } finally {
    JSON.stringify = original;
    delete JSON._real_stringify;
  }
}
