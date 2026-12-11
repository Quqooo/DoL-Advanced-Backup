import { createHash } from 'node:crypto';
import { strToU8, zipSync } from 'fflate';

export const datasetVersion = 1;
export const createdAt = '2026-01-01T00:00:00.000Z';
export const sizes = {
  small: { keys: 200, records: 120, history: 120, binary: 128 * 1024 },
  medium: { keys: 1000, records: 900, history: 600, binary: 2 * 1024 * 1024 },
  large: { keys: 10000, records: 6000, history: 1600, binary: 16 * 1024 * 1024 },
};

export function sha256(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

export function binary(length, seed) {
  let state = seed >>> 0;
  const bytes = new Uint8Array(length);
  for (let i = 0; i < length; i++) {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    bytes[i] = state >>> 24;
  }
  return bytes;
}

export function makeDataset(size, seed) {
  const spec = sizes[size];
  const saves = Array.from({ length: 3 }, (_, slot) => ({
    slot,
    data: {
      version: '0.5.12.13',
      timestamp: Date.parse(createdAt) + slot,
      history: Array.from({ length: spec.history }, (_, i) => ({
        title: '合成历史记录',
        variables: { index: i, score: (i * 31 + seed + slot) % 1000, notes: 'Repeated passage data '.repeat(15) },
      })),
    },
  }));
  const image = binary(Math.max(2048, spec.binary / 16), seed);
  image.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  saves[0].data.image = 'data:image/png;base64,' + Buffer.from(image).toString('base64');
  const details = saves.map(({ slot }) => ({ slot, data: { title: 'Synthetic slot ' + slot, date: Date.parse(createdAt) + slot } }));
  const local = new Map(Array.from({ length: spec.keys }, (_, i) => ['bench-' + i, '合成键 ' + i]));
  const session = new Map([['bench-session', 'synthetic']]);
  const databases = new Map(Array.from({ length: 3 }, (_, index) => {
    const name = 'AdvbkBenchDb' + index;
    const records = Array.from({ length: spec.records }, (_, i) => ({
      key: i,
      value: { id: i, label: 'synthetic record ' + i, flags: [i % 8, true, false] },
    }));
    records.push({ key: spec.records, value: binary(spec.binary / (index ? 4 : 1), seed + index) });
    return [name, { name, version: 1, stores: [{ name: 'records', keyPath: null, autoIncrement: false, indexes: [], records }] }];
  }));
  const modZip = zipSync({
    'boot.json': [strToU8(JSON.stringify({ name: 'SyntheticBenchMod', version: '1.0.0' })), { mtime: new Date(1980, 0, 1) }],
    'payload.bin': [binary(spec.binary * 2, seed + 7), { level: 0, mtime: new Date(1980, 0, 1) }],
  });
  return { saves, details, local, session, databases, mods: new Map([['SyntheticBenchMod.mod.zip', modZip]]) };
}

export function datasetHash(dataset) {
  const hash = createHash('sha256');
  const encode = value => JSON.stringify(value, (_, item) => item instanceof Uint8Array ? { sha256: sha256(item) } : item);
  for (const collection of Object.values(dataset)) {
    hash.update(encode(collection instanceof Map ? [...collection] : collection));
    hash.update('\n');
  }
  return hash.digest('hex');
}
