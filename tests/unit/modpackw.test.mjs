// ModPack 容器写入：xxHash64 向量、BSON 往返、容器结构往返、openBundle 剥壳
import { load, check, eq } from '../support/unit.mjs';

const modpack = await load('core/modpack.ts', 'modpackw');
const { xxh64 } = await load('core/xxhash.ts', 'xxhash');
const { openBundle } = await load('restore/bundle.ts', 'modpackw-bundle');
const { bytesSource, openZip, sliceSource } = await load('core/zipread.ts', 'modpackw-zipread');
const { zipBytes, crc32 } = await load('pack/zip.ts', 'modpackw-zip');
const { encodeEntry } = await load('pack/codec.ts', 'modpackw-codec');
const { serializeBson } = await load('core/bsonw.ts', 'modpackw-bson');

const encoder = new TextEncoder();
const bsonInt = bytes => {
  eq('BSON 整数使用 int32 类型', bytes[4], 0x10);
  return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getInt32(11, true);
};
eq('BSON int32 下边界', bsonInt(serializeBson({ value: -0x80000000 })), -0x80000000);
eq('BSON int32 上边界', bsonInt(serializeBson({ value: 0x7fffffff })), 0x7fffffff);
for (const value of [-0x80000001, 0x80000000]) {
  let rejected = false;
  try { serializeBson({ value }); } catch { rejected = true; }
  check(`超出 BSON int32 边界 ${value} 被拒绝`, rejected);
}

const fractional = serializeBson({ value: 1.5 });
eq('BSON 非整数仍使用 double', fractional[4], 0x01);
eq('BSON double 数值不变', new DataView(fractional.buffer, fractional.byteOffset, fractional.byteLength).getFloat64(11, true), 1.5);

/* ---------- xxHash64：与 xxhash-wasm 1.1.0 的参照输出逐位一致（开发期生成并固化） ---------- */

const CASES = [
  ['', 'ef46db3751d8e999'],
  ['a', 'd24ec4f1a98c6e5b'],
  ['abc', '44bc2cf5ad770999'],
  ['Hello, world!', 'f58336a78b6f9476'],
  ['AdvancedBackup', '9f1609b5faf1b4fe'],
  ['The quick brown fox jumps over the lazy dog', '0b242d361fda71bc'],
];

for (const [text, want] of CASES) {
  const hex = (await xxh64(encoder.encode(text))).toString(16).padStart(16, '0');
  eq(`xxh64(${JSON.stringify(text)})`, hex, want);
}

// 多块与余数：用 0..127 码点构造字节（UTF-8 单字节），覆盖 8/32 字节Stripe的各种余数
const mk = n => Uint8Array.from({ length: n }, (_, i) => i % 128);
const BINARY = [
  [1, 'e934a84adb052768'],
  [31, 'c346d2b59b4d8ee1'],
  [32, 'cbf59c5116ff32b4'],
  [33, '0c535d1acafb8ead'],
  [64, 'f7c67301db6713f0'],
  [65, 'c31eb63b2ae4465b'],
  [100, '6ac1e58032166597'],
  [1000, 'c9cd089c957aae39'],
];
for (const [n, want] of BINARY) {
  const hex = (await xxh64(mk(n))).toString(16).padStart(16, '0');
  eq(`xxh64(bytes 0..127 ×${n})`, hex, want);
}

/* ---------- writeModPack：结构往返（自己的读取器能原样读回） ---------- */

const boot = encoder.encode(JSON.stringify({ name: 'AdvancedBackupRestore', version: '1.0.0' }));
const script = encoder.encode('// advanced-backup.js\n'.repeat(100));
const inner = encoder.encode('PK-inner-zip-bytes');

const container = await modpack.writeModPack(
  [
    { name: 'boot.json', bytes: boot },
    { name: 'advanced-backup.js', bytes: script },
    { name: 'pack.zip', bytes: inner },
  ],
  'AdvancedBackupRestore',
);

check('容器认得出是 ModPack', modpack.isModPack(container));
eq('容器条目表', modpack.listModPackEntries(container).sort(),
  ['advanced-backup.js', 'boot.json', 'pack.zip']);
eq('读回 boot.json', [...modpack.readModPackEntry(container, 'boot.json')], [...boot]);
eq('读回脚本', [...modpack.readModPackEntry(container, 'advanced-backup.js')], [...script]);
eq('读回内层 zip', [...modpack.readModPackEntry(container, 'pack.zip')], [...inner]);
check('没有的条目返回 null', modpack.readModPackEntry(container, 'nope') === null);

/* ---------- 流式写容器：内层 zip 边拼边写，长度由 zipSize 事先算出 ---------- */
{
  const { ZipWriter, zipSize } = await load('pack/zip.ts', 'modpackw-zipwriter');
  const fixed = new Date(2026, 0, 2, 3, 4, 6);
  const entries = [
    { name: 'manifest.json', data: encoder.encode('{"app":"AdvancedBackup"}'), method: 0, time: fixed },
    { name: 'idb.json', data: encoder.encode('x'.repeat(4096)), method: 0, time: fixed },
    { name: 'mods/a.zip', data: encoder.encode('PK\u0003\u0004'), method: 0, time: fixed },
  ];
  const expected = zipBytes(entries);
  eq('zipSize 与实际 zip 长度一致', zipSize(entries), expected.length);

  const chunks = [];
  const total = await modpack.writeModPackTo(
    { write: chunk => { chunks.push(chunk.slice()); } },
    [
      { name: 'boot.json', bytes: boot },
      {
        name: 'pack.zip',
        length: zipSize(entries),
        write: async sink => {
          await new ZipWriter(sink, fixed).addAll(entries);
        },
      },
    ],
    'AdvancedBackupRestore',
  );
  const streamed = new Uint8Array(chunks.reduce((sum, chunk) => sum + chunk.length, 0));
  {
    let at = 0;
    for (const chunk of chunks) {
      streamed.set(chunk, at);
      at += chunk.length;
    }
  }
  eq('流式容器长度与写入计数一致', total, streamed.length);
  eq('流式容器与一次性容器逐字节一致', [...streamed], [...(await modpack.writeModPack([
    { name: 'boot.json', bytes: boot },
    { name: 'pack.zip', bytes: expected },
  ], 'AdvancedBackupRestore'))]);
  eq('流式容器里的内层 zip 能原样读回', [...modpack.readModPackEntry(streamed, 'pack.zip')], [...expected]);
  // 内层 zip 自身仍须是合法 zip：容器未覆盖它的头部
  const { listZipEntries } = await load('core/zipread.ts', 'modpackw-zipread');
  eq('内层 zip 的中央目录完好', listZipEntries(expected).map(entry => entry.name), entries.map(entry => entry.name));
}

for (const drift of [-1, 1]) {
  const written = [];
  let failure;
  let wroteNext = false;
  try {
    await modpack.writeModPackTo(
      { write: chunk => { written.push(chunk); } },
      [
        { name: 'boot.json', bytes: boot },
        { name: 'pack.zip', length: 7, async write(sink) {
          await sink.write(new Uint8Array(5));
          await sink.write(new Uint8Array(2 + drift));
        } },
        { name: 'never.txt', length: 0, async write() { wroteNext = true; } },
      ],
      'AdvancedBackupRestore',
    );
  } catch (error) {
    failure = error;
  }
  check(`流式条目 ${drift < 0 ? '少写' : '多写'}一字节时拒绝`,
    failure?.message.includes('pack.zip') && failure.message.includes(`写入 ${7 + drift} 字节`));
  check('长度不符时不补齐、不写下一条或尾哈希', !wroteNext && written.at(-1)?.length === 2 + drift);
}

const meta = modpack.readModPackMeta(container);
eq('元数据名字', meta?.name, 'AdvancedBackupRestore');
check('元数据未加密', meta && meta.encrypted === false);
eq('boot.json 版本从内层读出', meta?.version, '1.0.0');

// 末尾 8 字节必须是整容（除哈希自身外）的 xxHash64，ModLoader 读取端用它校验
const tail = (bytes) => {
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return v.getBigUint64(bytes.length - 8, true).toString(16).padStart(16, '0');
};
const hashOf = async bytes =>
  (await xxh64(bytes.subarray(0, bytes.length - 8))).toString(16).padStart(16, '0');
eq('容器尾部哈希', tail(container), await hashOf(container));

// 破坏任一文件字节 → 尾哈希对不上（校验链真的在工作）
const broken = container.slice();
broken[200] ^= 0xff;
check('改坏内容后哈希不符', tail(broken) !== await hashOf(broken));

/* ---------- openBundle：容器剥壳后按 zip 路径读 manifest ---------- */

async function zipOf(entries) {
  const list = [];
  for (const [name, text] of entries) {
    const bytes = encoder.encode(text);
    const encoded = await encodeEntry(bytes, { compression: 'standard', skipCompressed: false });
    list.push({ name, data: encoded.data, method: encoded.method, size: bytes.length, crc: crc32(bytes) });
  }
  return zipBytes(list);
}

const innerZip = await zipOf([
  ['manifest.json', JSON.stringify({
    app: 'AdvancedBackup', format: 1, createdAt: '2026-10-30T00:00:00.000Z',
    game: '0.5.12.13', mod: '1.0.0',
    options: { compression: 'standard', skipCompressed: true, selfRestore: true },
    sections: [], mods: { items: [] }, blobs: [],
    index: { keys: [], saves: [], legacy: false, dbs: [] },
  })],
  ['README.txt', 'readme'],
]);

const wrapped = await modpack.writeModPack(
  [
    { name: 'boot.json', bytes: boot },
    { name: 'advanced-backup.js', bytes: script },
    { name: 'pack.zip', bytes: innerZip },
  ],
  'AdvancedBackupRestore',
);

const bundle = await openBundle(wrapped);
eq('剥壳后读到 manifest', bundle.manifest.app, 'AdvancedBackup');
check('条目名集含 README', bundle.has('README.txt'));
eq('剥壳后读条目', new TextDecoder().decode(await bundle.read('README.txt')), 'readme');

// 按需读：只碰 88 字节头与元数据段，块表切出的内层与原始 zip 逐字节一致
const layout = await modpack.readModPackLayoutFrom(bytesSource(wrapped));
const range = modpack.modPackEntryRange(layout, 'pack.zip', wrapped.length);
const sliced = wrapped.slice(range.start, range.start + range.length);
check('按块表切出的内层字节与原始 zip 一致', Buffer.from(sliced).equals(Buffer.from(innerZip)));
check('块表缺条目时返回 null', modpack.modPackEntryRange(layout, 'nope.zip', wrapped.length) === null);
check('普通 zip 读不出容器布局', (await modpack.readModPackLayoutFrom(bytesSource(innerZip))) === null);

// 打开容器包只应读头、元数据与内层中央目录：内层写入 4 MB，读取量必须远小于包体
const innerManifest = encoder.encode(JSON.stringify({
  app: 'AdvancedBackup', format: 1, createdAt: '2026-10-30T00:00:00.000Z',
  game: '0.5.12.13', mod: '1.0.0',
  options: { compression: 'none', skipCompressed: false },
  sections: [], mods: { items: [] }, blobs: [],
  index: { keys: [], saves: [], legacy: false, dbs: [] },
}));
const filler = Uint8Array.from({ length: 4 * 1024 * 1024 }, (_, index) => (index * 31) & 0xff);
const bigInner = zipBytes([
  { name: 'manifest.json', data: innerManifest, method: 0 },
  { name: 'filler.bin', data: filler, method: 0 },
]);
const bigWrapped = await modpack.writeModPack(
  [
    { name: 'boot.json', bytes: boot },
    { name: 'advanced-backup.js', bytes: script },
    { name: 'pack.zip', bytes: bigInner },
  ],
  'AdvancedBackupRestore',
);
let readBytes = 0;
const counting = {
  size: bigWrapped.length,
  owns: false,
  async read(start, end) {
    readBytes += end - start;
    return bigWrapped.subarray(start, Math.min(end, bigWrapped.length));
  },
};
const bigLayout = await modpack.readModPackLayoutFrom(counting);
const bigRange = modpack.modPackEntryRange(bigLayout, 'pack.zip', counting.size);
const bigZip = await openZip(sliceSource(counting, bigRange.start, bigRange.length));
check(
  '打开容器包只按需读',
  bigZip.entries.length >= 2 && readBytes < bigWrapped.length * 0.05,
  `${readBytes}/${bigWrapped.length}`,
);

// 直接传入内层 zip：行为不变（回归）
const plain = await openBundle(innerZip);
eq('普通 zip 路径不变', plain.manifest.app, 'AdvancedBackup');

/* ---------- 存储层判据：容器包能被认出来（卸载自己靠它） ---------- */

const { isRestorePack } = await load('app/packStore.ts', 'modpackw-store');
const plainZipOf = entries => zipOf(entries);

// 容器 + 内层有 manifest.json：恢复包
check('容器形态判为恢复包', isRestorePack(wrapped));
// 容器但内层没有 manifest.json：普通模组套壳，不是恢复包（回归：曾把三条针头全按顶层找）
const noManifestInner = await plainZipOf([['boot.json', boot]]);
const wrappedPlainMod = await modpack.writeModPack(
  [
    { name: 'boot.json', bytes: boot },
    { name: 'advanced-backup.js', bytes: script },
    { name: 'pack.zip', bytes: noManifestInner },
  ],
  'AdvancedBackupRestore',
);
check('内层无 manifest 的容器不算恢复包', isRestorePack(wrappedPlainMod) === false);
// 普通 zip：三条齐 / 缺 manifest
const zipWithAll = await plainZipOf([
  ['manifest.json', '{}'], ['boot.json', boot], ['advanced-backup.js', script],
]);
check('普通 zip 三条齐判为恢复包', isRestorePack(zipWithAll));
const zipModOnly = await plainZipOf([['boot.json', boot], ['advanced-backup.js', script]]);
check('普通模组不算恢复包', isRestorePack(zipModOnly) === false);
