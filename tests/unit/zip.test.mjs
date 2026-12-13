// zip 容器：本地头、中央目录、EOCD 与单条目读取
import { crc32 as nativeCrc32 } from 'node:zlib';
import { createHash } from 'node:crypto';
import { unzipSync } from 'fflate';
import { load, check, eq } from '../support/unit.mjs';

const { zipBytes, crc32, createCrc32 } = await load('pack/zip.ts', 'zip');
const { listZipEntries, readZipEntry, openZip, bytesSource, blobSource } = await load('core/zipread.ts', 'zipread');
const { deflateRaw } = await load('pack/codec.ts', 'codec');
const { inflateRaw } = await load('core/deflate.ts', 'codec-deflate');

/** 读端只认「按 method 分派」的解码器；这里覆盖 STORE 与 deflate 两种 */
const decode = async (data, method) => (method === 0 ? data : inflateRaw(data));

const encoder = new TextEncoder();
const decoder = new TextDecoder();

eq('crc32 标准向量', crc32(encoder.encode('123456789')), 0xcbf43926);
eq('crc32 空输入', crc32(new Uint8Array(0)), 0);

// 增量 CRC：分区边序列化边算，必须与一次性算完的值相同
const incremental = createCrc32();
const pieces = [encoder.encode('1234'), encoder.encode('567'), encoder.encode(''), encoder.encode('89')];
for (const piece of pieces) incremental.update(piece);
eq('增量 CRC 与一次性一致', incremental.digest(), crc32(encoder.encode('123456789')));
eq('空输入增量 CRC', createCrc32().digest(), 0);
const splitOdd = createCrc32();
const odd = encoder.encode('中文内容 mixed ascii 12345');
for (let at = 0; at < odd.length; at += 3) splitOdd.update(odd.subarray(at, Math.min(at + 3, odd.length)));
eq('任意切分的增量 CRC 一致', splitOdd.digest(), crc32(odd));

const pattern = Uint8Array.from({ length: 4099 }, (_, i) => (i * 73 + (i >>> 3)) & 255);
for (let split = 0; split < 32; split++) {
  const crc = createCrc32();
  crc.update(pattern.subarray(0, split));
  crc.update(pattern.subarray(split));
  eq(`增量 CRC 与 zlib 一致，切点 ${split}`, crc.digest(), nativeCrc32(pattern));
}

const store = { name: 'manifest.json', data: encoder.encode('{"app":"AdvancedBackup"}'), method: 0 };
const chinese = { name: '模组/高级备份.zip', data: encoder.encode('zip-in-zip'), method: 0 };
const plain = encoder.encode('x'.repeat(2048));
const deflated = { name: 'data/abc.bin', data: await deflateRaw(plain), method: 8, size: plain.length, crc: crc32(plain) };
const zip = zipBytes([store, chinese, deflated]);

const view = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
const find = (signature) => {
  for (let offset = zip.length - 4; offset >= 0; offset--) {
    if (view.getUint32(offset, true) === signature) return offset;
  }
  return -1;
};

const eocd = find(0x06054b50);
check('EOCD 存在且在末尾', eocd === zip.length - 22, `${eocd} / ${zip.length - 22}`);
eq('EOCD 条目数', view.getUint16(eocd + 10, true), 3);
const cdOffset = view.getUint32(eocd + 16, true);
eq('EOCD 指向中央目录', view.getUint32(cdOffset, true), 0x02014b50);
eq('EOCD 中央目录长度', view.getUint32(eocd + 12, true), eocd - cdOffset);

const central = [];
let offset = cdOffset;
for (let index = 0; index < 3; index++) {
  eq(`中央目录条目 ${index} 签名`, view.getUint32(offset, true), 0x02014b50);
  const nameLength = view.getUint16(offset + 28, true);
  central.push({
    name: decoder.decode(zip.subarray(offset + 46, offset + 46 + nameLength)),
    flags: view.getUint16(offset + 8, true),
    method: view.getUint16(offset + 10, true),
    version: view.getUint16(offset + 6, true),
    crc: view.getUint32(offset + 16, true),
    size: view.getUint32(offset + 20, true),
    usize: view.getUint32(offset + 24, true),
    local: view.getUint32(offset + 42, true),
  });
  offset += 46 + nameLength;
}

eq('中央目录顺序与写入一致', central.map((item) => item.name), [store.name, chinese.name, deflated.name]);
eq('条目压缩方法', central.map((item) => item.method), [0, 0, 8]);
eq('UTF-8 标志位全部置起', central.map((item) => item.flags), [0x0800, 0x0800, 0x0800]);
eq('版本号按 STORE 写', [central[0].version, central[1].version], [20, 20]);
eq('STORE 条目的两个长度相同', [central[0].size, central[0].usize], [store.data.length, store.data.length]);
check('deflate 条目压缩后更小', central[2].size < central[2].usize, `${central[2].size} / ${central[2].usize}`);
eq('deflate 条目记录原始长度', central[2].usize, plain.length);
// zip 的 CRC 是未压缩数据的校验和，按压缩后的字节算会让所有解压器报「bad CRC」
eq('deflate 条目记录原始 CRC', central[2].crc, crc32(plain));

const local = central[0].local;
eq('本地头签名', view.getUint32(local, true), 0x04034b50);
eq('本地头与中央目录的 crc 一致', view.getUint32(local + 14, true), central[0].crc);
eq('本地头与中央目录的方法一致', view.getUint16(local + 8, true), central[0].method);

const readBack = async (name) => {
  const raw = await readZipEntry(zip, name, decode);
  return raw ? decoder.decode(raw) : null;
};
eq('读回 STORE 条目', await readBack('manifest.json'), decoder.decode(store.data));
eq('读回中文名条目', await readBack(chinese.name), decoder.decode(chinese.data));
eq('读回 deflate 条目', await readBack('data/abc.bin'), 'x'.repeat(2048));
eq('不存在的条目返回 null', await readZipEntry(zip, 'nope.json', decode), null);
// 不给解码器时只靠原生 DecompressionStream：STORE 与 deflate 都要能读
eq('缺省解码器读 deflate 条目', decoder.decode(await readZipEntry(zip, 'data/abc.bin')), 'x'.repeat(2048));
eq('中央目录条目顺序一致', listZipEntries(zip).map(entry => entry.name), [store.name, chinese.name, deflated.name]);
eq('中央目录记下方法', listZipEntries(zip).map(entry => entry.method), [0, 0, 8]);

// 第三方解压器按中央目录的未压缩长度分配缓冲，这一条能挡住「两个长度写反」
const thirdParty = unzipSync(zip);
eq('第三方解压器读出 deflate 条目', decoder.decode(thirdParty['data/abc.bin']), 'x'.repeat(2048));
eq('第三方解压器读出中文名条目', decoder.decode(thirdParty[chinese.name]), decoder.decode(chinese.data));

const empty = zipBytes([]);
eq('空包只有 EOCD', empty.length, 22);
eq('空包读条目返回 null', await readZipEntry(empty, 'manifest.json', decode), null);
eq('空包 EOCD 条目数', new DataView(empty.buffer).getUint16(10, true), 0);

/* ---------- 流式写端：必须与一次性拼装逐字节相同 ---------- */
const { ZipWriter, zipSize, zipPlanSize } = await load('pack/zip.ts', 'zipwriter');
const fixed = new Date(2026, 0, 2, 3, 4, 6);
const timed = [store, chinese, deflated].map(entry => ({ ...entry, time: fixed }));
eq('zipSize 与成品长度一致', zipSize(timed), zipBytes(timed).length);
// 模组字节还没读时也要能算准内层大小：只按名字与压缩后长度算，结果必须一致
eq('zipPlanSize 与 zipSize 一致', zipPlanSize(timed.map(entry => ({ name: entry.name, comp: entry.data.length }))), zipSize(timed));
eq('空包 zipSize', zipSize([]), 22);

const chunks = [];
const writer = new ZipWriter({ write: chunk => { chunks.push(chunk.slice()); } }, fixed);
await writer.addAll(timed);
const joined = new Uint8Array(chunks.reduce((sum, chunk) => sum + chunk.length, 0));
{
  let at = 0;
  for (const chunk of chunks) {
    joined.set(chunk, at);
    at += chunk.length;
  }
}
eq('ZipWriter 与 zipBytes 逐字节一致', [...joined], [...zipBytes(timed)]);
eq('ZipWriter 记下写入字节数', writer.bytes, joined.length);

const many = Array.from({ length: 1500 }, (_, i) => ({ name: String(i), time: fixed, data: new Uint8Array() }));
const writes = [];
await new ZipWriter({ write(chunk) { writes.push(chunk); } }, fixed).addAll(many);
eq('大目录分批写入后仍与一次性打包一致', Buffer.concat(writes).equals(zipBytes(many)), true);
eq('空载荷每项只写本地头，目录分两次写出', writes.length, many.length + 2);

const compatibilityEntries = [
  { name: '目录/a.bin', data: new Uint8Array([1, 2, 3]) },
  { name: 'empty', data: new Uint8Array() },
  { name: 'deflate', data: new Uint8Array([3, 0]), method: 8, size: 0, crc: 0 },
  { name: 'zstd', data: new Uint8Array([0x28, 0xb5, 0x2f, 0xfd]), method: 93, size: 12, crc: 0x12345678 },
].map(entry => ({ ...entry, time: new Date(2026, 0, 2, 3, 4, 7) }));
// 摘要来自整理前的写端，覆盖 UTF-8、空条目、压缩长度和 ZSTD 版本字段。
eq('正常 ZIP 与原版字节兼容', createHash('sha256').update(zipBytes(compatibilityEntries)).digest('hex'),
  '00a4dca23a27c52a00bc539420ee3051069d8952768daf1122c0762814ea93b0');

/* ---------- DOS 日期：本地时间、两秒精度与范围端点 ---------- */

const dateCases = [
  ['非法日期', new Date(NaN), 0x0000, 0x0021],
  ['负无穷日期', new Date(-Infinity), 0x0000, 0x0021],
  ['正无穷日期', new Date(Infinity), 0x0000, 0x0021],
  ['早于下限', new Date(1979, 11, 31, 23, 59, 59), 0x0000, 0x0021],
  ['DOS 下限', new Date(1980, 0, 1), 0x0000, 0x0021],
  ['本地时间奇数秒', new Date(2026, 0, 2, 3, 4, 7), 0x1883, 0x5c22],
  ['闰日', new Date(2024, 1, 29, 12, 34, 57), 0x645c, 0x585d],
  ['DOS 上限', new Date(2107, 11, 31, 23, 59, 59), 0xbf7d, 0xff9f],
  ['晚于上限', new Date(2108, 0, 1), 0xbf7d, 0xff9f],
  ['远期闰日', new Date(2400, 1, 29), 0xbf7d, 0xff9f],
];
for (const [label, time, expectedTime, expectedDate] of dateCases) {
  const entry = { name: 'date.bin', data: new Uint8Array([1]), time };
  const originalTime = time.getTime();
  const bytes = zipBytes([entry]);
  const header = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const central = header.getUint32(bytes.length - 6, true);
  eq(`${label}本地头时间`, [header.getUint16(10, true), header.getUint16(12, true)], [expectedTime, expectedDate]);
  eq(`${label}中央目录时间`, [header.getUint16(central + 12, true), header.getUint16(central + 14, true)], [expectedTime, expectedDate]);
  check(`${label}不修改输入日期`, Object.is(time.getTime(), originalTime));

  const streamed = [];
  const dateWriter = new ZipWriter({ write: chunk => { streamed.push(chunk.slice()); } }, fixed);
  await dateWriter.addAll([entry]);
  eq(`${label}流式与一次性一致`, [...Buffer.concat(streamed)], [...bytes]);

  const fallback = [];
  const fallbackWriter = new ZipWriter({ write: chunk => { fallback.push(chunk.slice()); } }, time);
  await fallbackWriter.addAll([{ name: entry.name, data: entry.data }]);
  eq(`${label}默认时间与显式时间一致`, [...Buffer.concat(fallback)], [...bytes]);
}

// 逐条 add 与 addAll 等价；空条目也要写本地头（只有名字，没有数据）
const oneByOne = [];
const manual = new ZipWriter({ write: chunk => { oneByOne.push(chunk.slice()); } }, fixed);
for (const entry of timed) await manual.add(entry);
await manual.finish();
eq('逐条 add 与 addAll 一致', [...oneByOne].reduce((sum, chunk) => sum + chunk.length, 0), joined.length);

const emptyEntry = { name: 'empty.txt', data: new Uint8Array(0), method: 0, time: fixed };
const withEmpty = zipBytes([emptyEntry]);
eq('空条目也能读回', (await readZipEntry(withEmpty, 'empty.txt', decode)).length, 0);
eq('空条目 zipSize', zipSize([emptyEntry]), withEmpty.length);

// STORE 条目必须是独立副本：视图指向整个包，写进 IDB 时结构化克隆会按底层 ArrayBuffer 复制，
// 一条几 KB 的记录会把整包搬一遍（真实全量包里实测 1 639 条要 69 s）
const storePkg = zipBytes([{ name: 'raw.bin', data: new Uint8Array([1, 2, 3, 4]), method: 0 }]);
const stored = await readZipEntry(storePkg, 'raw.bin');
eq('STORE 条目内容正确', [...stored], [1, 2, 3, 4]);
check('STORE 条目不复用源缓冲区', stored.buffer !== storePkg.buffer && stored.byteLength === 4);
const storedDecoded = await readZipEntry(storePkg, 'raw.bin', decode);
check('走解码器时也不复用源缓冲区', storedDecoded.buffer !== storePkg.buffer);

/* ---------- 按需切片：Blob 来源与字节来源必须等价 ---------- */

const packedRaw = encoder.encode('{"dbs":[]}'.repeat(500));
const packedEntry = {
  name: 'idb.json',
  data: await deflateRaw(packedRaw),
  method: 8,
  size: packedRaw.length,
  crc: crc32(packedRaw),
};
const mixPkg = zipBytes([store, packedEntry, { name: 'raw.bin', data: new Uint8Array([9, 8, 7]), method: 0 }]);

const fromBytes = await openZip(bytesSource(mixPkg));
const fromBlob = await openZip(blobSource(new Blob([mixPkg])));
eq('Blob 来源的条目表与字节来源一致', fromBlob.entries, fromBytes.entries);
eq('条目表与 listZipEntries 一致', fromBytes.entries, listZipEntries(mixPkg));
eq('Blob 来源读 deflate 条目', [...(await fromBlob.read('idb.json', decode))], [...packedRaw]);
eq('Blob 来源读 STORE 条目', [...(await fromBlob.read('raw.bin'))], [9, 8, 7]);
eq('没有的条目返回 null', await fromBlob.read('nope'), null);

// STORE 条目在字节来源下必须仍是独立副本（见上面那条 69 s 的用例）
const blobStored = await fromBlob.read('raw.bin');
check('Blob 来源的 STORE 条目是新缓冲', blobStored.buffer !== mixPkg.buffer);
blobStored.fill(0);
eq('修改返回内容不影响尾部缓存', [...await fromBlob.read('raw.bin')], [9, 8, 7]);
const byteStored = await fromBytes.read('raw.bin');
check('字节来源的 STORE 条目也复制', byteStored.buffer !== mixPkg.buffer);

// 真的没整份读：包要够大，否则尾部回溯（最多 65,557 字节）本身就占掉一大半
const bigRaw = new Uint8Array(1024 * 1024);
for (let index = 0, seed = 1; index < bigRaw.length; index++) {
  seed = (seed * 1103515245 + 12345) & 0x7fffffff;
  bigRaw[index] = seed & 0xff;
}
const bigPkg = zipBytes([
  { name: 'blob.bin', data: bigRaw, method: 0 },
  { name: 'small.json', data: encoder.encode('{"ok":true}'), method: 0 },
]);
const spans = [];
const spy = {
  size: bigPkg.byteLength,
  owns: false,
  read: async (start, end) => {
    spans.push(end - start);
    return bigPkg.subarray(start, end);
  },
};
const spied = await openZip(spy);
// 只读那个小条目：最大的单次读取只能是尾部回溯，不该碰到 1 MB 的 blob.bin
eq('小条目按需切片读回内容正确', decoder.decode(await spied.read('small.json')), '{"ok":true}');
const largest = Math.max(...spans);
const total = spans.reduce((sum, n) => sum + n, 0);
check(
  '按需切片不读整包',
  largest <= 65557 + 20 && total < bigPkg.byteLength / 2,
  `最大 ${largest} / 共 ${total} / 包 ${bigPkg.byteLength}`,
);
eq('大条目按需切片读回内容正确', (await spied.read('blob.bin')).length, bigRaw.length);

eq('不是 zip 时条目表为空', (await openZip(bytesSource(new Uint8Array(64)))).entries, []);
eq('太短时条目表为空', (await openZip(bytesSource(new Uint8Array(4)))).entries, []);
eq('空包仍能打开', (await openZip(blobSource(new Blob([zipBytes([])])))).entries, []);

/* ---------- 没有 zip64：超了要当场报错，不能静默溢出 ---------- */

function throws(fn) {
  try {
    fn();
    return false;
  } catch (error) {
    return /zip64/.test(error.message);
  }
}

check(
  '单条目超 4 GiB 直接报错',
  throws(() => zipPlanSize([{ name: 'big.bin', comp: 0x100000000 }])),
);
check(
  '整包超 4 GiB 直接报错',
  throws(() => zipPlanSize(Array.from({ length: 5 }, (_, i) => ({ name: `p${i}.bin`, comp: 0x40000000 })))),
);
check(
  '条目数超 uint16 直接报错',
  throws(() => zipPlanSize(Array.from({ length: 0x10000 }, (_, i) => ({ name: `${i}`, comp: 0 })))),
);
// 偏移也是 uint32：写的时候就要拦住，不能等中央目录指到错位置
const guarded = new ZipWriter({ write: () => undefined }, fixed);
check('写入时原始长度超限也报错', await (async () => {
  try {
    await guarded.add({ name: 'lie.bin', data: new Uint8Array(1), method: 0, size: 0x100000000 });
    return false;
  } catch (error) {
    return /zip64/.test(error.message);
  }
})());
// 正常大小不受影响
check('正常大小不误报', !throws(() => zipPlanSize([{ name: 'ok.bin', comp: 1024 }])));

/* ---------- 实际载荷校验：元数据一致但内容被换掉 ---------- */

// 中央目录里的 size / CRC 可以原样留着，只有解压后重算才发现内容变了
const payload = encoder.encode('{"v":"A"}');
const intact = zipBytes([{ name: 'keys.json', data: payload, method: 0 }]);
const centralStart = new DataView(intact.buffer, intact.byteOffset, intact.byteLength).getUint32(intact.byteLength - 22 + 16, true);
const tampered = intact.slice();
tampered[centralStart - 1] ^= 0x01;

eq('改坏载荷后条目表仍完整', listZipEntries(tampered).map(entry => entry.name), ['keys.json']);
eq('改坏载荷后单条读取被拒', await readZipEntry(tampered, 'keys.json'), null);
const tamperedZip = await openZip(bytesSource(tampered));
// 按需切片这条路径要区分「坏条目」与「没有这个条目」：上层据此报 CRC 不符而不是缺文件
let corrupt = null;
try {
  await tamperedZip.read('keys.json', decode);
} catch (error) {
  corrupt = error;
}
eq('改坏载荷后按需切片读取报坏条目', corrupt?.name, 'ZipEntryCorrupt');
eq('坏条目带上条目名', corrupt?.entryName, 'keys.json');

// 重读同一条目时仍须确认内容没有变化。
const intactZip = await openZip(bytesSource(intact));
const firstRead = await intactZip.read('keys.json', decode);
const secondRead = await intactZip.read('keys.json', decode);
eq('完好载荷读得出内容', decoder.decode(firstRead), '{"v":"A"}');
eq('第二次读取结果相同', decoder.decode(secondRead), '{"v":"A"}');

intact[centralStart - 1] ^= 1;
eq('首次读取后来源改变，二次读取拒绝', await intactZip.read('keys.json', decode).catch(error => error.name), 'ZipEntryCorrupt');
const buffered = Buffer.from(tampered);
buffered[centralStart - 1] ^= 1;
const detached = await readZipEntry(buffered, 'keys.json');
detached[0] ^= 1;
eq('Buffer 上的 STORE 返回值不共享整包字节', decoder.decode(await readZipEntry(buffered, 'keys.json')), '{"v":"A"}');

// 长度不符同样拒绝：CRC 只覆盖内容，截断的空载荷 CRC 恰好也是 0
const shortEntry = zipBytes([{ name: 'empty.bin', data: new Uint8Array(0), method: 0 }]);
const patched = shortEntry.slice();
// 中央目录在 EOCD 之前，唯一一条记录的未压缩长度在它内部偏移 24
const centralAt = new DataView(shortEntry.buffer, shortEntry.byteOffset, shortEntry.byteLength).getUint32(shortEntry.byteLength - 22 + 16, true);
new DataView(patched.buffer).setUint32(centralAt + 24, 1, true);
eq('长度与中央目录不符时被拒', await readZipEntry(patched, 'empty.bin'), null);
