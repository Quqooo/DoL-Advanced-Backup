// 字节级 JSON 扫描：区间、计数与替换都要与 JSON.parse 的结果一致
import { load, check, eq } from '../support/unit.mjs';

const { jsonRange, findKeyRange, splitElements, countElements, extract, textOf } = await load(
  'core/jsonscan.ts',
  'jsonscan',
);

const encoder = new TextEncoder();
const decoder = new TextDecoder();
const bytesOf = text => encoder.encode(text);
const rangeOf = text => jsonRange(bytesOf(text));

/** 取某个顶层键的值，解码后再解析：与 JSON.parse 逐层比对用 */
function valueOf(text, key) {
  const bytes = bytesOf(text);
  const range = findKeyRange(bytes, jsonRange(bytes), key);
  return range ? JSON.parse(textOf(bytes, range)) : undefined;
}

/** 顶层数组的每个元素解析出来 */
function elementsOf(text, key) {
  const bytes = bytesOf(text);
  const range = findKeyRange(bytes, jsonRange(bytes), key);
  if (!range) return null;
  return splitElements(bytes, range).map(item => JSON.parse(textOf(bytes, item)));
}

const sample = {
  name: 'idb',
  version: 1,
  nested: { a: [1, 2, { b: null }], c: true },
  list: [1, 'two', false, null, { deep: [3] }],
  empty: [],
  nothing: null,
};

const pretty = JSON.stringify(sample, null, 2);
const compact = JSON.stringify(sample);
eq('紧凑写法的顶层键', valueOf(compact, 'list'), sample.list);
eq('缩进写法的顶层键', valueOf(pretty, 'list'), sample.list);
eq('嵌套对象', valueOf(pretty, 'nested'), sample.nested);
eq('空数组', valueOf(pretty, 'empty'), []);
eq('null 值', valueOf(pretty, 'nothing'), null);
eq('数字值', valueOf(pretty, 'version'), 1);
eq('不存在的键', valueOf(pretty, 'missing'), undefined);

eq('数组元素逐个解析', elementsOf(pretty, 'list'), sample.list);
eq('空数组没有元素', elementsOf(pretty, 'empty'), []);
eq('元素个数与长度一致', countElements(bytesOf(pretty), findKeyRange(bytesOf(pretty), rangeOf(pretty), 'list')), sample.list.length);

// 键名出现在**字符串值**里时不能被当结构：这是最容易写错的一处
const trap = JSON.stringify({
  note: '他说 "records":[1,2,3] 就这么多',
  records: [{ k: 1 }, { k: 2 }],
  tail: 'end',
});
const trapBytes = bytesOf(trap);
const trapRange = findKeyRange(trapBytes, jsonRange(trapBytes), 'records');
eq('字符串里的同名字面量不干扰定位', JSON.parse(textOf(trapBytes, trapRange)), [{ k: 1 }, { k: 2 }]);
eq('陷阱文档的元素数', countElements(trapBytes, trapRange), 2);
eq('陷阱文档后面的键仍可读', valueOf(trap, 'tail'), 'end');

// 转义、中文、emoji、孤立代理：字符串边界必须靠转义跳过，不能按字节数猜
const tricky = {
  a: '中文 "引号" \\反斜杠\\',
  b: '😀 emoji',
  records: [{ v: '中文 } 假花括号 ] 假方括号' }, { v: 'x' }],
};
const trickyText = JSON.stringify(tricky, null, 1);
eq('含转义与多字节的文档仍能定位', JSON.parse(textOf(bytesOf(trickyText), findKeyRange(bytesOf(trickyText), jsonRange(bytesOf(trickyText)), 'records'))), tricky.records);

// 换行与制表符夹在结构里
const spaced = '{\n\t"dbs" :\t [\n {"name":"a"}\n ,\t{"name":"b"}\n ]\n}\n';
eq('空白不影响定位', elementsOf(spaced, 'dbs'), [{ name: 'a' }, { name: 'b' }]);

// 数字后面紧跟花括号：不能被当成容器起始
const numbers = '{"n":12345,"m":-1.5e10,"ok":true,"no":null,"arr":[1,2,3]}';
eq('数字边界', valueOf(numbers, 'n'), 12345);
eq('负数与科学计数', valueOf(numbers, 'm'), -1.5e10);
eq('布尔', valueOf(numbers, 'ok'), true);
eq('null 边界', valueOf(numbers, 'no'), null);
eq('数字数组', valueOf(numbers, 'arr'), [1, 2, 3]);

// 替换：把 records 那一坨换成 []，结果仍是合法 JSON，其余字段原样
const bigText = JSON.stringify({
  name: 'i18n-cache',
  version: 1,
  stores: [{ name: 'kv', records: Array.from({ length: 50 }, (_, i) => ({ k: `k${i}`, v: '中'.repeat(i) })) }],
});
const bigBytes = bytesOf(bigText);
const storesRange = findKeyRange(bigBytes, jsonRange(bigBytes), 'stores');
const storeRange = splitElements(bigBytes, storesRange)[0];
const recordsRange = findKeyRange(bigBytes, storeRange, 'records');
// 只摘 records：解析出来就是仓的元信息，records 为空
const storeBytes = extract(bigBytes, storeRange, recordsRange);
const storeObj = JSON.parse(textOf(storeBytes, jsonRange(storeBytes)));
eq('移除 records 后仍是合法 JSON', storeObj.name, 'kv');
eq('移除后 records 为空', storeObj.records, []);
eq('移除前条数', countElements(bigBytes, recordsRange), 50);
// 整段解析仍然是原样：区间计算没有动到别的字节
eq('原字节未被改动', JSON.parse(decoder.decode(bigBytes)).stores[0].records.length, 50);
eq('整段条数一致', countElements(bigBytes, recordsRange), JSON.parse(decoder.decode(bigBytes)).stores[0].records.length);

// 结构坏了要返回 null，不能抛也不能瞎给区间
eq('不是对象时找不到键', findKeyRange(bytesOf('[1,2]'), rangeOf('[1,2]'), 'a'), null);
eq('空对象', findKeyRange(bytesOf('{}'), rangeOf('{}'), 'a'), null);
eq('截断的文档', findKeyRange(bytesOf('{"a":[1,2'), jsonRange(bytesOf('{"a":[1,2')), 'b'), null);

// 空白包裹的整段
const padded = '\n  {"a":1}  \n';
const paddedBytes = bytesOf(padded);
eq('前导空白被跳过', paddedBytes[jsonRange(paddedBytes).start], 0x7b);
eq('尾部空白被跳过', decoder.decode(paddedBytes.subarray(jsonRange(paddedBytes).start, jsonRange(paddedBytes).end)), '{"a":1}');

check('区间都是左闭右开', textOf(bytesOf(pretty), findKeyRange(bytesOf(pretty), rangeOf(pretty), 'version')) === '1');

const rawSpaced = bytesOf('  {"\\u0064bs":[1],"库":2}');
for (const key of ['dbs', '库']) {
  check('空白和转义键 ' + key, !!findKeyRange(rawSpaced, { start: 0, end: rawSpaced.length }, key));
}
