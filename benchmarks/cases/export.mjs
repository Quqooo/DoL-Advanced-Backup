import assert from 'node:assert/strict';
import { mkdtemp, open, readFile, rm } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { load } from '../../tests/support/unit.mjs';
import { createdAt, sha256 } from '../dataset.mjs';
import { sample } from '../measure.mjs';

const stub = fileURLToPath(new URL('../storage-stub.mjs', import.meta.url));
const plugin = {
  name: 'benchmark-storage',
  setup(build) {
    build.onResolve({ filter: /^\.\.\/(store\/(idb|idb\/dump|saves|local|mods)|host\/modloader)$/ }, () => ({ path: stub }));
  },
};
const meta = { game: '0.5.12.13', mod: '1.2.0', createdAt };
const options = compression => ({ compression, skipCompressed: true, selfScript: null });

export async function setupExport(dataset) {
  globalThis.__advbkBenchmarkDataset = dataset;
  const [source, address] = await Promise.all([
    load('pack/assemble.ts', 'benchmark-pack', { plugins: [plugin] }),
    load('core/address.ts', 'benchmark-addresses'),
  ]);
  const selected = new Set([
    ...[...dataset.local.keys()].map(address.lsAddr),
    ...[...dataset.session.keys()].map(address.ssAddr),
    ...[...dataset.databases.keys()].map(address.idbAddr),
    ...[...dataset.mods.keys()].map(address.modAddr),
    ...dataset.saves.map(({ slot }) => address.saveAddr(slot)),
    address.MOD_ORDER_ADDR, address.MOD_HIDDEN_ADDR,
  ]);
  return { packTo: source.packTo, selected };
}

export async function syntheticZip(dataset, compression) {
  const { packTo, selected } = await setupExport(dataset);
  const chunks = [];
  await packTo({ write: chunk => { chunks.push(chunk); } }, selected, options(compression), meta);
  return Buffer.concat(chunks);
}

export async function exportCases(dataset, config, work) {
  const { packTo, selected } = await setupExport(dataset);
  const { openBundle } = await load('restore/bundle.ts', 'benchmark-export-verify');
  const reference = await syntheticZip(dataset, config.compression);
  const referenceHash = sha256(reference);
  const referenceBundle = await openBundle(reference);
  assert.equal(referenceBundle.manifest.index.saves.length, dataset.saves.length);
  assert.equal(referenceBundle.manifest.index.dbs.length, dataset.databases.size);
  assert.equal(referenceBundle.manifest.mods.items.length, dataset.mods.size);
  for (const section of referenceBundle.manifest.sections) await referenceBundle.read(section.file);
  const result = {};
  for (const sink of ['count', 'blob', 'file']) {
    result[sink] = await sample(async (_, onProgress) => {
      const chunks = sink === 'blob' ? [] : null;
      const directory = sink === 'file' ? await mkdtemp(path.join(work, 'export-')) : null;
      let file;
      let bytes = 0;
      try {
        if (directory) file = await open(path.join(directory, 'output.zip'), 'wx');
        const packed = await packTo({ async write(chunk) {
          bytes += chunk.length;
          chunks?.push(chunk);
          if (file) {
            let offset = 0;
            while (offset < chunk.length) {
              const { bytesWritten } = await file.write(chunk, offset, chunk.length - offset);
              assert.ok(bytesWritten > 0);
              offset += bytesWritten;
            }
          }
        } }, selected, options(config.compression), meta, { onProgress });
        const blob = chunks ? new Blob(chunks) : null;
        await file?.close();
        file = null;
        return { bytes, packed, blob, directory };
      } catch (error) {
        await file?.close();
        if (directory) await rm(directory, { recursive: true, force: true });
        throw error;
      }
    }, config, { async verify({ bytes, packed, blob, directory }) {
      try {
        assert.equal(bytes, packed.size);
        assert.equal(bytes, reference.length);
        const output = blob ? Buffer.from(await blob.arrayBuffer())
          : directory ? await readFile(path.join(directory, 'output.zip')) : null;
        if (output) assert.equal(sha256(output), referenceHash);
        return { outputBytes: bytes, ...(output ? { outputSha256: referenceHash } : {}) };
      } finally {
        if (directory) await rm(directory, { recursive: true, force: true });
      }
    } });
  }
  return result;
}
