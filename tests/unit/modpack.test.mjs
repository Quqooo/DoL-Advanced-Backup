// ModPack 容器（ModLoader 2.5+）：只解元数据，不解文件数据
import { load, check, eq } from '../support/unit.mjs';

const { isModPack, readModPackMeta } = await load('core/modpack.ts', 'modpack');
const { readBootMeta } = await load('core/bootmeta.ts', 'modpack-bootmeta');

const encoder = new TextEncoder();
const BLOCK = 64;
const MAGIC = 'JeremieModLoader';

/* ---------- 最小 BSON 写入器：只写本格式用到的三种类型，一律用 number[] ---------- */

const cstring = key => [...encoder.encode(key), 0];

const int32 = value => {
  const out = new DataView(new ArrayBuffer(4));
  out.setInt32(0, value, true);
  return [...new Uint8Array(out.buffer)];
};

const bsonString = (key, value) => {
  const bytes = [...encoder.encode(value)];
  return [0x02, ...cstring(key), ...int32(bytes.length + 1), ...bytes, 0];
};

const bsonInt32 = (key, value) => [0x10, ...cstring(key), ...int32(value)];

const bsonDocument = entries => {
  const body = entries.flat();
  return [...int32(4 + body.length + 1), ...body, 0];
};

const bsonDoc = (key, entries) => [0x03, ...cstring(key), ...bsonDocument(entries)];

const uint64 = value => {
  const out = new DataView(new ArrayBuffer(8));
  out.setBigUint64(0, BigInt(value), true);
  return [...new Uint8Array(out.buffer)];
};

/** 拼一个 ModPack：魔数（补齐 64）+ 三个偏移 + BSON 元数据 + boot.json 数据 */
function buildModPack({ name, version, encrypted = false }) {
  const boot = [...encoder.encode(JSON.stringify({ name, version, scriptFileList: [] }))];
  const meta = bsonDocument([
    bsonString('name', name),
    bsonInt32('protocolVersion', 1),
    bsonInt32('blockSize', BLOCK),
    bsonDoc('bootJsonFile', [bsonInt32('b', 0), bsonInt32('e', 1), bsonInt32('l', boot.length)]),
    ...(encrypted ? [bsonDoc('cryptoInfo', [bsonString('Xchacha20NonceBase64', 'bm9uY2U=')])] : []),
  ]);

  const magic = new Array(BLOCK).fill(0);
  for (const [index, byte] of encoder.encode(MAGIC).entries()) magic[index] = byte;
  const metaStart = BLOCK + 24;
  return Uint8Array.from([
    ...magic,
    ...uint64(metaStart),
    ...uint64(metaStart + meta.length),
    ...uint64(metaStart + meta.length),
    ...meta,
    ...boot,
  ]);
}

/* ---------- 断言 ---------- */

const plain = buildModPack({ name: 'Probe Pack', version: '9.9.9' });
check('认出 ModPack 魔数', isModPack(plain));
eq('读出名字与版本', readModPackMeta(plain), { name: 'Probe Pack', version: '9.9.9', encrypted: false });
eq('readBootMeta 也走 ModPack', await readBootMeta(plain), { name: 'Probe Pack', version: '9.9.9' });

const encrypted = buildModPack({ name: 'Secret Pack', version: '1.0.0', encrypted: true });
eq('加密包只给名字', readModPackMeta(encrypted), { name: 'Secret Pack', encrypted: true });

check('普通 zip 不算 ModPack', !isModPack(Uint8Array.of(0x50, 0x4b, 0x03, 0x04, 0, 0, 0, 0)));
eq('不是 ModPack 时返回 null', readModPackMeta(Uint8Array.of(0x50, 0x4b, 0x03, 0x04)), null);
eq('全零不算 ModPack', readModPackMeta(new Uint8Array(120)), null);

// 偏移越界的包不应让调用方抛错，只应读不出名字
const broken = plain.slice();
new DataView(broken.buffer).setBigUint64(BLOCK + 8, 999999n, true);
eq('元数据终点越界返回 null', readModPackMeta(broken), null);

/* ---------- BSON 边界：恶意构造的容器不能卡住解析 ---------- */

const { listModPackEntries } = await load('core/modpack.ts', 'modpack-entries');

/**
 * 造一个「元数据段可以随便填」的容器：只写魔数与三个偏移，段内字节由调用方给。
 * 三个偏移都指向同一段，`metaEnd` 就是这段的长度。
 */
function containerWith(metaBytes) {
  const magic = new Array(BLOCK).fill(0);
  for (const [index, byte] of encoder.encode(MAGIC).entries()) magic[index] = byte;
  const metaStart = BLOCK + 24;
  return {
    bytes: Uint8Array.from([
      ...magic,
      ...uint64(metaStart),
      ...uint64(metaStart + metaBytes.length),
      ...uint64(metaStart + metaBytes.length),
      ...metaBytes,
    ]),
    metaStart,
  };
}

const view = (bytes, at) => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getInt32(at, true);

/**
 * 两个元素互相指回：a 的子文档 `next` 落到 b，b 的子文档 `next` 又回到 a。
 * 修边界之前这是一个死循环——父循环的 `at` 在两点之间反复横跳，永不前进。
 */
{
  const body = [
    0x03, 0x61, 0x00, ...int32(5), 0, // a：空子文档，next 指向下一个元素
    0x03, 0x62, 0x00, ...int32(-11), 0, // b：负长度，next 退回 a
  ];
  const doc = [...int32(4 + body.length + 1), ...body, 0];
  const { bytes } = containerWith(doc);
  const started = Date.now();
  const names = listModPackEntries(bytes);
  eq('元素互相指回时不死循环', names, []);
  check('互相指回的包立即返回', Date.now() - started < 1000);
}

// 文档长度小于 5：`end <= start`，修复前循环条件直接失效
{
  const doc = [...int32(4), 0];
  eq('文档长度过小返回 null', listModPackEntries(containerWith(doc).bytes), []);
  const zero = [...int32(0), 0];
  eq('长度为 0 返回 null', listModPackEntries(containerWith(zero).bytes), []);
  const negative = [...int32(-5), 0];
  eq('负长度返回 null', listModPackEntries(containerWith(negative).bytes), []);
}

// 子文档长度越过父文档：子元素不得把父级后续元素当成自己的内容
{
  const child = [...int32(60), 0]; // 声称 60 字节，父文档远没这么多
  const body = [0x03, 0x61, 0x00, ...child];
  const doc = [...int32(4 + body.length + 1), ...body, 0];
  eq('子文档越过父级返回 null', listModPackEntries(containerWith(doc).bytes), []);
}

// 字符串长度越过文档结尾
{
  const body = [0x02, 0x61, 0x00, ...int32(999), 0x41, 0x42, 0x00];
  const doc = [...int32(4 + body.length + 1), ...body, 0];
  eq('字符串长度越界返回 null', listModPackEntries(containerWith(doc).bytes), []);
  const negative = [0x02, 0x61, 0x00, ...int32(-1), 0x00];
  const negativeDoc = [...int32(4 + negative.length + 1), ...negative, 0];
  eq('字符串负长度返回 null', listModPackEntries(containerWith(negativeDoc).bytes), []);
}

// 二进制长度越过文档结尾
{
  const body = [0x05, 0x61, 0x00, ...int32(999), 0x00, 0x41];
  const doc = [...int32(4 + body.length + 1), ...body, 0];
  eq('二进制长度越界返回 null', listModPackEntries(containerWith(doc).bytes), []);
}

// 键没有结尾 NUL：读到文档结尾还没找到，不能读进下一个元素
{
  const body = [0x10, 0x61, 0x62, 0x63];
  const doc = [...int32(4 + body.length + 1), ...body, 0];
  eq('键没有结尾 NUL 返回 null', listModPackEntries(containerWith(doc).bytes), []);
}

// 固定长度的值压在文档结尾上
{
  const body = [0x10, 0x61, 0x00, 0x01, 0x02]; // int32 只给了 2 字节
  const doc = [...int32(4 + body.length + 1), ...body, 0];
  eq('固定长度值越界返回 null', listModPackEntries(containerWith(doc).bytes), []);
}

// 合法的小文档仍要读得出来：边界检查不能把正常结构拦下
{
  const doc = bsonDocument([
    bsonDoc('fileMeta', [
      bsonDoc('boot.json', [bsonInt32('b', 0), bsonInt32('e', 0), bsonInt32('l', 12)]),
    ]),
  ]);
  eq('合法容器仍能读出条目名', listModPackEntries(containerWith(doc).bytes), ['boot.json']);
  eq('合法文档的长度字段自洽', view(containerWith(doc).bytes, BLOCK + 24), doc.length);
}
