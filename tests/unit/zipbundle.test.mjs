// ZIP 句柄路径（自恢复包）：清单错误码不再折成 bundleApp，元数据不足时交给字节路径
import { load, check, eq } from '../support/unit.mjs';

const { bundleOfZip, isZipBundleUnreadable } = await load('restore/zipbundle.ts', 'zipbundle');
const { crc32 } = await load('pack/zip.ts', 'zipbundle-zip');
const { hex32 } = await load('core/format.ts', 'zipbundle-format');

const encoder = new TextEncoder();
const json = value => encoder.encode(JSON.stringify(value));

const keys = { items: [{ a: 'ls:probe', v: 'x' }] };
const files = { 'keys.json': json(keys) };

function manifestOf(overrides = {}) {
  return {
    app: 'AdvancedBackup',
    format: 1,
    createdAt: '2026-01-01T00:00:00.000Z',
    game: '0.5.12.13',
    mod: '1.0.0',
    options: { compression: 'none', skipCompressed: false },
    sections: [{
      id: 'keys',
      file: 'keys.json',
      entries: keys.items.length,
      bytes: files['keys.json'].length,
      crc32: hex32(crc32(files['keys.json'])),
    }],
    mods: { items: [] },
    blobs: [],
    index: { keys: [{ a: 'ls:probe', b: 3 }], saves: [], legacy: false, dbs: [] },
    ...overrides,
  };
}

/** 造一个 JSZip 形状的句柄；`meta = false` 模拟拿不到 `_data` 的实现 */
function zipOf(manifest, meta = true) {
  const all = { ...files, 'manifest.json': json(manifest) };
  const out = {};
  for (const [name, data] of Object.entries(all)) {
    out[name] = {
      dir: false,
      async: async () => data,
      ...(meta ? { _data: { uncompressedSize: data.length, crc32: crc32(data) } } : {}),
    };
  }
  return { files: out };
}

async function idOf(promise) {
  try {
    await promise;
    return 'no-error';
  } catch (error) {
    if (typeof error.code === 'string') return `${error.code}:${error.id ?? ''}`;
    return error.id ?? error.message ?? String(error);
  }
}

const ok = await bundleOfZip(zipOf(manifestOf()));
eq('句柄路径能读出清单', ok.manifest.game, '0.5.12.13');
eq('句柄路径能读分区', (await ok.readJson('keys.json')).items[0].a, 'ls:probe');
eq('条目名集合完整', ok.has('manifest.json'), true);

// JSZip 的 `_data.crc32` 是按有符号 32 位读出来的：高位为 1 时是负数。
// 校验必须先归一到无符号，否则一半的条目会被误判成「CRC 不符」。
const signedZip = zipOf(manifestOf());
for (const file of Object.values(signedZip.files)) {
  file._data.crc32 = file._data.crc32 | 0;
}
const signed = await bundleOfZip(signedZip);
eq('有符号 CRC 的句柄仍能读分区', (await signed.readJson('keys.json')).items[0].a, 'ls:probe');

const changed = files['keys.json'].slice();
changed[1] ^= 1;
signedZip.files['keys.json'].async = async () => changed;
eq('重读句柄时拦截内容变化', await idOf(signed.read('keys.json')), 'verify:bundleCrcMismatch');
signedZip.files['keys.json']._data.crc32 = crc32(changed);
eq('重读句柄时拦截连同元数据一起替换的条目', await idOf(signed.read('keys.json')), 'verify:bundleCrcMismatch');

// 清单错误码：app / format / newer / shape 各报各的，不再一律「不是本模组生成的包」
eq('app 不符报 bundleApp', await idOf(bundleOfZip(zipOf(manifestOf({ app: 'Other' })))), 'manifest:bundleApp');
eq('更高格式报 bundleNewer', await idOf(bundleOfZip(zipOf(manifestOf({ format: 4 })))), 'manifest:bundleNewer');
eq('格式号为 0 报 bundleShape', await idOf(bundleOfZip(zipOf(manifestOf({ format: 0 })))), 'manifest:bundleShape');

// manifest 坏 JSON：不能把原生 SyntaxError 送进对话框
// 桩要自洽：元数据换成坏字节自己的大小与 CRC，否则会先被载荷校验拦成「CRC 不符」
const brokenBytes = encoder.encode('{oops');
const brokenZip = zipOf(manifestOf());
brokenZip.files['manifest.json'].async = async () => brokenBytes;
brokenZip.files['manifest.json']._data = { uncompressedSize: brokenBytes.length, crc32: crc32(brokenBytes) };
eq('manifest 坏 JSON 报 bundleManifestJson', await idOf(bundleOfZip(brokenZip)), 'json:bundleManifestJson');

// 没有清单也没有内层 zip：这不是恢复包
eq(
  '没有清单报 bundleNoManifest',
  await idOf(bundleOfZip({ files: { 'a.txt': { dir: false, async: async () => encoder.encode('x') } } })),
  'manifest:bundleNoManifest',
);

// 元数据不足：标记为不可验，由 loadRestorePack 回退存储层的字节路径
let unreadable = false;
try {
  await bundleOfZip(zipOf(manifestOf(), false));
} catch (error) {
  unreadable = isZipBundleUnreadable(error);
}
check('拿不到元数据时报不可验', unreadable);

// 元数据齐但 CRC 不符：真损坏，必须拦（不能悄悄换成存储里的另一份）
const tampered = files['keys.json'].slice();
tampered[0] ^= 1;
const badZip = zipOf(manifestOf());
badZip.files['keys.json'] = {
  dir: false,
  async: async () => tampered,
  _data: { uncompressedSize: tampered.length, crc32: crc32(tampered) },
};
eq('条目 CRC 不符报 verify', await idOf(bundleOfZip(badZip)), 'verify:bundleCrcMismatch');

// 先安全读取清单，之后索引计数不依赖分区元数据。
const badIndex = zipOf(manifestOf({ index: { keys: [], saves: [], legacy: false, dbs: [] } }));
delete badIndex.files['keys.json']._data;
eq('索引条数不符报 verify', await idOf(bundleOfZip(badIndex)), 'verify:bundleKeyIndex');

const unknownManifest = zipOf(manifestOf(), false);
let opaqueReads = 0;
unknownManifest.files['manifest.json'].async = async () => { opaqueReads++; return json(manifestOf()); };
await bundleOfZip(unknownManifest).catch(() => undefined);
eq('缺清单元数据先回退，不调用未知大小的 async()', opaqueReads, 0);
