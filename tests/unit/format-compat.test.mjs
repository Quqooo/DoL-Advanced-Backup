// 格式兼容：v1 包继续可读，v2 包只由 v2 解码器读，格式号边界明确
import { load, check, eq } from '../support/unit.mjs';
import { zipSync } from 'fflate';
import { installDomStubs } from '../support/dom.mjs';

installDomStubs();

const { createManifest, parseManifest, FORMAT_WRITE, FORMAT_MIN_READ } = await load('core/manifest.ts', 'compat-manifest');
const { createDecoder } = await load('pack/decode.ts', 'compat-decode');
const { bytesToBase64 } = await load('core/format.ts', 'compat-format');
const { encodeValue } = await load('pack/encode.ts', 'compat-encode');
const { BlobTable } = await load('pack/blob.ts', 'compat-blob');
const { sameGraph } = await load('tests/support/samegraph.ts', 'compat-same');
const { openBundle } = await load('restore/bundle.ts', 'compat-bundle');
const { planRestore } = await load('restore/plan/index.ts', 'compat-plan');
const { crc32 } = await load('pack/zip.ts', 'compat-zip');
const { hex32 } = await load('core/format.ts', 'compat-hex');

/* ---------- 格式号 ---------- */
eq('写入格式为 3', FORMAT_WRITE, 3);
eq('最低可读格式为 1', FORMAT_MIN_READ, 1);

const base = createManifest({ game: 'g', mod: 'm', options: { compression: 'none', skipCompressed: true } });
eq('新建清单写 3', base.format, 3);

for (const [format, expected] of [[1, 'ok'], [2, 'ok'], [3, 'ok'], [4, 'newer'], [0, 'shape'], [-1, 'shape'], [1.5, 'shape'], [Number.NaN, 'shape']]) {
  const result = parseManifest({ ...base, format });
  const actual = result.ok ? 'ok' : result.error;
  eq(`格式 ${String(format)} → ${expected}`, actual, expected);
}

/* ---------- v1 固定夹具 ---------- */
const bytes = new Uint8Array([1, 2, 3]);
const resolve = file => (file === 'b' ? bytes : file === 'img' ? new Uint8Array([9, 8, 7, 6]) : null);
const v1 = createDecoder(1, resolve);

eq('v1 日期', v1.decode({ '$ab:date': '2026-10-29T00:00:00.000Z' }).toISOString(), '2026-10-29T00:00:00.000Z');
eq('v1 非法日期不抛错', Number.isNaN(v1.decode({ '$ab:date': 'invalid' }).getTime()), true);
eq('v1 特殊数字', [v1.decode({ '$ab:num': 'NaN' }), v1.decode({ '$ab:num': '-0' })].map(value => String(value)), ['NaN', '0']);
check('v1 BigInt', v1.decode({ '$ab:bigint': '42' }) === 42n);
eq('v1 Map', [...v1.decode({ '$ab:map': [['a', 1]] })], [['a', 1]]);
eq('v1 Set', [...v1.decode({ '$ab:set': [1, 2] })], [1, 2]);

const view = v1.decode({ '$ab:bytes': 'Uint8Array', '$ab:blob': 'b' });
check('v1 视图类型', view instanceof Uint8Array && view.length === 3);
eq('v1 视图字节', [...view], [1, 2, 3]);

const buffer = v1.decode({ '$ab:buffer': true, '$ab:blob': 'b' });
check('v1 ArrayBuffer', buffer instanceof ArrayBuffer);
eq('v1 ArrayBuffer 字节', [...new Uint8Array(buffer)], [1, 2, 3]);

const blob = v1.decode({ '$ab:mime': 'x/y', '$ab:blob': 'b' });
check('v1 Blob', blob instanceof Blob && blob.type === 'x/y');

const image = v1.decode({ '$ab:image': { width: 1, height: 1 }, '$ab:blob': 'img' });
check('v1 ImageData', image instanceof ImageData && image.data.length === 4);

const b64 = v1.decode({ '$ab:b64': 'data:image/png;base64,', '$ab:blob': 'b' });
eq('v1 旧 base64 前缀', b64, `data:image/png;base64,${bytesToBase64(bytes)}`);

const escaped = v1.decode({ '$ab:obj': { '$ab:date': 'literal', a: 1 } });
eq('v1 转义层', JSON.stringify(escaped), '{"$ab:date":"literal","a":1}');
check('v1 普通对象保留原型', Object.getPrototypeOf(v1.decode({ a: 1 })) === Object.prototype);

/* ---------- v2 不接管 v1 的旧标记 ---------- */
let rejected = false;
try {
  createDecoder(2, resolve).decode({ '$ab:bytes': 'Uint8Array', '$ab:blob': 'b' });
} catch (error) {
  rejected = error.id === 'valueTagUnknown';
}
check('v2 拒绝旧标记', rejected);

/* ---------- 同一份值在两种格式下的可读性 ---------- */
const blobs = new BlobTable();
const encoded = await encodeValue({ a: 1, b: [1, , 3], c: new Date('2026-01-01T00:00:00.000Z') }, blobs, 'p');
const parsed = JSON.parse(JSON.stringify(encoded));
const table = new Map(blobs.list().map(item => [item.blob.file, item.bytes]));
const v2Value = createDecoder(2, file => table.get(file) ?? null).decode(parsed);
check('v2 编码只能由 v2 解码器还原', await sameGraph({ a: 1, b: [1, , 3], c: new Date('2026-01-01T00:00:00.000Z') }, v2Value));

/* ---------- 一个真正由 v1 写入的包：清单、索引与值都能读 ---------- */
{
  const encoder = new TextEncoder();
  const savesSection = {
    engine: 'idb',
    saves: [{
      slot: 0,
      data: {
        at: { '$ab:date': '2026-01-01T00:00:00.000Z' },
        zero: { '$ab:num': '-0' },
        bytes: { '$ab:bytes': 'Uint8Array', '$ab:blob': 'data/old.bin' },
      },
    }],
    details: [{ slot: 0, data: { title: 'v1 pack' } }],
    legacy: null,
  };
  const savesBytes = encoder.encode(JSON.stringify(savesSection));
  const manifest = {
    app: 'AdvancedBackup',
    format: 1,
    createdAt: '2026-01-01T00:00:00.000Z',
    game: 'g',
    mod: '1.0.0',
    options: { compression: 'none', skipCompressed: true },
    sections: [{
      id: 'saves',
      file: 'saves.json',
      entries: 2,
      bytes: savesBytes.length,
      crc32: hex32(crc32(savesBytes)),
    }],
    mods: { items: [] },
    blobs: [{ sha256: 'aa', file: 'data/old.bin', bytes: 3 }],
    index: { keys: [], saves: [{ slot: 0, title: 'v1 pack', b: 100 }], legacy: false, dbs: [] },
  };
  const zip = zipSync({
    'manifest.json': encoder.encode(JSON.stringify(manifest)),
    'saves.json': savesBytes,
    'data/old.bin': bytes,
  }, { level: 0 });

  const bundle = await openBundle(zip);
  eq('v1 包能打开', bundle.manifest.format, 1);
  const plan = await planRestore({ bundle, mode: 'merge' });
  eq('v1 包的条目从索引建出来', plan.items.map(item => item.label ?? item.addr), ['v1 pack']);
  const section = await bundle.readJson('saves.json');
  const data = createDecoder(1, file => (file === 'data/old.bin' ? bytes : null)).decode(section.saves[0].data);
  eq('v1 包里的日期', data.at.toISOString(), '2026-01-01T00:00:00.000Z');
  check('v1 包里的 -0', Object.is(data.zero, -0));
  check('v1 包里的视图', data.bytes instanceof Uint8Array && data.bytes.length === 3);
}
