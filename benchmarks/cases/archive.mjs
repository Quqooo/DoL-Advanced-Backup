import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { load } from '../../tests/support/unit.mjs';
import { sha256 } from '../dataset.mjs';
import { sample } from '../measure.mjs';
import { syntheticZip } from './export.mjs';

export async function archiveInput(dataset, config) {
  const bytes = config.input ? await readFile(config.input) : await syntheticZip(dataset, config.compression);
  return { bytes, input: { kind: config.input ? 'local' : 'synthetic', bytes: bytes.length, sha256: sha256(bytes) } };
}

export async function pipelineCases(source, config) {
  const { openBundle, loadBlobs } = await load('restore/bundle.ts', 'benchmark-bundle');
  const { planRestore } = await load('restore/plan/index.ts', 'benchmark-plan');
  const { openDbSections } = await load('restore/apply/dbs.ts', 'benchmark-db-sections');
  const { validateEncoded } = await load('pack/validate.ts', 'benchmark-validate');
  const { createDecoder } = await load('pack/decode.ts', 'benchmark-decode');
  const { buildTree } = await load('ui/panel/tree/model.ts', 'benchmark-pipeline-tree');
  const open = () => openBundle(new Blob([source]));
  const plan = bundle => planRestore({ bundle, mode: 'clean', scanned: null });
  const preparePlan = async () => plan(await open());
  const prepareRecords = async () => {
    const prepared = await preparePlan();
    prepared.sections = await prepared.loadSections();
    return prepared;
  };
  const parseRecords = async (prepared, operation) => {
    const sectionOf = await openDbSections(prepared);
    let count = 0;
    for (const { name } of prepared.bundle.manifest.index.dbs) {
      const { stores } = await sectionOf(name);
      for (const store of stores) {
        for (const record of store.records) {
          operation(record.key);
          operation(record.value);
          count++;
        }
      }
    }
    for (const row of [...(prepared.sections.saves?.saves ?? []), ...(prepared.sections.saves?.details ?? [])]) {
      operation(row.data);
      count++;
    }
    return count;
  };
  return {
    open: await sample(open, config, { verify: opened => ({ format: opened.manifest.format, bytes: source.length }) }),
    plan: await sample(plan, config, { prepare: open, verify: planned => ({ items: planned.items.length }) }),
    tree: await sample(planned => buildTree(planned.items, planned.mapping), config, {
      prepare: preparePlan, verify: tree => ({ rootNodes: tree.length }),
    }),
    readSections: await sample(planned => planned.loadSections(), config, {
      prepare: preparePlan, verify: sections => ({ sections: Object.keys(sections).length }),
    }),
    validate: await sample(async planned => {
      const { format } = planned.bundle.manifest;
      const blobs = await loadBlobs(planned.bundle);
      return parseRecords(planned, value => format === 1
        ? createDecoder(1, file => blobs.get(file) ?? null).decode(value)
        : validateEncoded(value, file => blobs.get(file) ?? null, 'benchmark'));
    }, config, { prepare: prepareRecords, verify: records => ({ records }) }),
    decode: await sample(({ planned, blobs }) => parseRecords(planned, value =>
      createDecoder(planned.bundle.manifest.format, file => blobs.get(file) ?? null).decode(value)), config, {
      prepare: async () => {
        const planned = await prepareRecords();
        return { planned, blobs: await loadBlobs(planned.bundle) };
      },
      verify: records => ({ records }),
    }),
  };
}

export async function compressionCases(source, config) {
  const { openBundle } = await load('restore/bundle.ts', 'benchmark-codec-input');
  const { encodeEntry, decodeEntry } = await load('pack/codec.ts', 'benchmark-codecs');
  const bundle = await openBundle(source);
  const inputs = [];
  for (const section of bundle.manifest.sections) inputs.push(await bundle.read(section.file));
  assert.ok(inputs.length > 0, '备份包必须包含至少一个数据分区');
  const result = {};
  for (const compression of ['none', 'standard', 'zstd']) {
    result[compression] = await sample(async () => {
      const encoded = [];
      for (const input of inputs) encoded.push(await encodeEntry(input, { compression, skipCompressed: false }));
      return encoded;
    }, config, { async verify(encoded) {
      let outputBytes = 0;
      let inputBytes = 0;
      for (const [index, { data, method }] of encoded.entries()) {
        const input = inputs[index];
        assert.deepEqual(await decodeEntry(data, method, input.length), input);
        outputBytes += data.length;
        inputBytes += input.length;
      }
      return { inputBytes, outputBytes };
    } });
  }
  return result;
}
