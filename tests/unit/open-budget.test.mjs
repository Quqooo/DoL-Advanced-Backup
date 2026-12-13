// Legal synthetic ZIPs and low limits; no storage or user data.
import JSZip from 'jszip';
import { load, eq, check } from '../support/unit.mjs';

const { openBundle } = await load('restore/bundle.ts', 'open-budget-bundle');
const { bundleOfZip } = await load('restore/zipbundle.ts', 'open-budget-handle');
const { zipBytes, zipPlanSize, crc32 } = await load('pack/zip.ts', 'open-budget-writer');
const { openZip, bytesSource } = await load('core/zipread.ts', 'open-budget-reader');
const { deflateRaw } = await load('pack/codec.ts', 'open-budget-codec');
const { tryInflateRaw, tryInflateRawBounded } = await load('core/deflate.ts', 'open-budget-deflate');
const { zstdCompress, zstdDecompress } = await load('pack/zstd.ts', 'open-budget-zstd');
const { writeModPack } = await load('core/modpack.ts', 'open-budget-modpack');
const { SELF_PACK_INNER } = await load('core/constants.ts', 'open-budget-constants');
const encoder = new TextEncoder();
const json = value => encoder.encode(JSON.stringify(value));
const hex = bytes => crc32(bytes).toString(16).padStart(8, '0');
const classify = promise => promise.then(() => 'ok', error => error.kind ?? error.id ?? error.name);

const mappingBytes = json({ entries: [] });
const dbBytes = json({ dbs: [] });
const modsBytes = json({ order: [], disabled: [] });
const base = {
  app: 'AdvancedBackup', createdAt: '2026-01-01T00:00:00.000Z', game: 'synthetic', mod: 'test',
  options: { compression: 'standard', skipCompressed: false },
  mods: { items: [] }, blobs: [], index: { keys: [], saves: [], legacy: false, dbs: [] },
};
async function entry(name, bytes, method) {
  return { name, plain: bytes, size: bytes.length, crc: crc32(bytes), method,
    data: method === 0 ? bytes : method === 8 ? await deflateRaw(bytes) : await zstdCompress(bytes) };
}

const magic = { 0: '\x00\x00', 8: '\x08\x00', 93: '\x5d\x00' };
function handle(entries, opaque = false) {
  let calls = 0;
  const files = Object.fromEntries(entries.map(item => [item.name, {
    dir: false,
    _data: { uncompressedSize: item.size, crc32: item.crc | 0,
      ...(opaque ? {} : { compressedContent: item.data, compression: { magic: magic[item.method] } }),
    },
    async: async () => { calls++; return item.plain; },
  }]));
  return { files, readCount: () => calls };
}

function writerBudget(kind, limits) {
  try {
    zipPlanSize([{ name: 'fixture.json', comp: 1 }], limits);
    return false;
  } catch (error) {
    return error.id === 'bundleOpenBudget' && error.params[1] === kind;
  }
}
check('writer rejects excess directory byte count during planning', writerBudget('centralBytes', { centralBytes: 12, centralEntries: 1 }));
check('writer rejects excess directory record count during planning', writerBudget('centralEntries', { centralBytes: 1024, centralEntries: 0 }));

let representative;
for (const [format, method] of [[1, 0], [2, 8], [3, 93]]) {
  const dbPath = format >= 3 ? 'idb/fixture.json' : 'idb.json';
  const dbIndex = { name: 'fixture', b: dbBytes.length };
  const manifest = { ...base, format, index: { ...base.index, dbs: [dbIndex] }, sections: [
    { id: 'idb', file: dbPath, entries: 1, bytes: dbBytes.length, crc32: hex(dbBytes), ...(format >= 3 ? { db: dbIndex.name } : { dbs: 1 }) },
    { id: 'mods', file: 'mods.json', entries: 0, bytes: modsBytes.length, crc32: hex(modsBytes) },
  ] };
  const entries = await Promise.all([
    entry('manifest.json', json(manifest), method), entry('mapping.json', mappingBytes, method),
    entry(dbPath, dbBytes, method), entry('mods.json', modsBytes, method),
  ]);
  const packed = zipBytes(entries);
  representative = { packed, entries };
  for (const source of [packed, new Blob([packed])]) {
    const loaded = await openBundle(source, { manifestBytes: entries[0].size, mappingBytes: mappingBytes.length });
    eq('v' + format + ' byte/Blob entry roundtrip', [loaded.manifest.format, ...await loaded.read(dbPath)], [format, ...dbBytes]);
    eq('v' + format + ' exact mapping roundtrip', [...await loaded.read('mapping.json')], [...mappingBytes]);
  }
  const zipped = handle(entries);
  const loaded = await bundleOfZip(zipped);
  eq('method ' + method + ' decoded through compressed handle', [...await loaded.read('mapping.json')], [...mappingBytes]);
  eq('method ' + method + ' handle opening avoids async()', zipped.readCount(), 0);
  eq('method ' + method + ' declared limit', await classify(openBundle(packed, { manifestBytes: entries[0].size - 1 })), 'declared');
  eq('method ' + method + ' independent mapping limit', await classify(openBundle(packed, { mappingBytes: mappingBytes.length - 1 })), 'declared');
  const limited = handle(entries, true);
  eq('method ' + method + ' opaque handle checks declaration first', await classify(bundleOfZip(limited, { manifestBytes: 1 })), 'declared');
  eq('method ' + method + ' opaque read was not started', limited.readCount(), 0);
  // Transport metadata mismatch is simulated only in an in-memory handle stub.
  const shorter = handle(entries);
  shorter.files['manifest.json']._data.uncompressedSize--;
  eq('method ' + method + ' actual bound', await classify(bundleOfZip(shorter)), 'actual');
  const crc = handle(entries);
  crc.files['manifest.json']._data.crc32 ^= 1;
  eq('method ' + method + ' independent CRC mismatch', await classify(bundleOfZip(crc)), 'bundleCrcMismatch');
  const longer = handle(entries);
  longer.files['manifest.json']._data.uncompressedSize++;
  eq('method ' + method + ' exact length mismatch', await classify(bundleOfZip(longer)), 'bundleCrcMismatch');
}

const { packed, entries } = representative;
eq('ZIP directory record-count budget', await classify(openBundle(packed, { centralEntries: 3 })), 'centralEntries');
eq('ZIP directory byte budget', await classify(openBundle(packed, { centralBytes: 30 })), 'centralBytes');
eq('handle directory byte budget', await classify(bundleOfZip(handle(entries), { centralBytes: 30 })), 'centralBytes');
eq('handle directory record-count budget', await classify(bundleOfZip(handle(entries), { centralEntries: 3 })), 'centralEntries');
eq('index row budget', await classify(openBundle(packed, { indexEntries: 1 })), 'indexEntries');
eq('handle index row budget', await classify(bundleOfZip(handle(entries), { indexEntries: 1 })), 'indexEntries');
const source = bytesSource(packed);
let sourceReads = 0;
const spy = { ...source, read(start, end) { sourceReads++; return source.read(start, end); } };
const index = await openZip(spy, { centralBytes: 1024, centralEntries: 4 });
eq('directory in tail is reused', sourceReads, 1);
eq('budget before local header/payload read', await classify(index.read('manifest.json', undefined, { input: 1, output: 4096 })), 'compressed');
eq('payload has not been read', sourceReads, 1);
const wrapped = await writeModPack([{ name: 'boot.json', bytes: json({ name: 'fixture' }) }, { name: SELF_PACK_INNER, bytes: packed }], 'fixture');
eq('ModPack inner ZIP opens with original budgets', (await openBundle(new Blob([wrapped]))).manifest.format, 3);
eq('ModPack metadata budget before reading BSON', await classify(openBundle(new Blob([wrapped]), { containerMetadataBytes: 16 })), 'containerMetadataBytes');

for (const method of [0, 8]) {
  const container = handle([await entry(SELF_PACK_INNER, packed, method)]);
  eq('inner ZIP from raw handle ' + method, (await bundleOfZip(container)).manifest.format, 3);
  eq('inner ZIP avoids opaque extraction ' + method, container.readCount(), 0);
  container.files[SELF_PACK_INNER]._data.uncompressedSize--;
  eq('inner ZIP checks size ' + method, await classify(bundleOfZip(container)), method === 0 ? 'bundleCrcMismatch' : 'actual');
  const compatible = await Promise.all(entries.map(item => entry(item.name, item.plain, method)));
  const zip = await JSZip.loadAsync(zipBytes(compatible));
  for (const name of ['manifest.json', 'mapping.json']) zip.files[name].async = async () => { throw new Error('opaque read'); };
  eq('real JSZip ' + JSZip.version + ' method ' + method, (await bundleOfZip(zip)).manifest.format, 3);
}

// Direct codec checks use a normal compressed stream and a deliberately small test limit.
const compressed = await deflateRaw(mappingBytes);
eq('native deflate rejects actual output above test cap', await classify(tryInflateRawBounded(compressed, mappingBytes.length - 1)), 'DecodeOutputLimit');
const native = globalThis.DecompressionStream;
try {
  globalThis.DecompressionStream = undefined;
  eq('fflate fallback output unchanged', [...await tryInflateRawBounded(compressed, mappingBytes.length)], [...mappingBytes]);
  eq('fflate fallback rejects actual output above test cap', await classify(tryInflateRawBounded(compressed, mappingBytes.length - 1)), 'DecodeOutputLimit');
} finally { globalThis.DecompressionStream = native; }

const partition = json({ stores: [{ name: 'fixture', records: Array.from({ length: 3000 }, (_, key) => ({
  key, value: { label: 'row ' + key, valid: true },
})) }] });
const deflated = await deflateRaw(partition);
const zstd = await zstdCompress(partition);
for (const [name, bytes] of [
  ['DEFLATE', await tryInflateRaw(deflated)],
  ['bounded DEFLATE', await tryInflateRawBounded(deflated, partition.length)],
  ['ZSTD', await zstdDecompress(zstd)],
  ['bounded ZSTD', await zstdDecompress(zstd, partition.length)],
]) {
  check(name + ' synthetic partition intact', bytes.byteLength === partition.length && crc32(bytes) === crc32(partition));
}
