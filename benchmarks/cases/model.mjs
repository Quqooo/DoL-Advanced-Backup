import assert from 'node:assert/strict';
import { load } from '../../tests/support/unit.mjs';
import { sizes, binary } from '../dataset.mjs';
import { sample } from '../measure.mjs';

export async function graphCases(dataset, config) {
  const [{ encodeValue }, { createDecoder }, { BlobTable }, { FORMAT_WRITE }, { sameGraph }] = await Promise.all([
    load('pack/encode.ts', 'benchmark-encode'), load('pack/decode.ts', 'benchmark-decode'),
    load('pack/blob.ts', 'benchmark-blobs'), load('core/manifest.ts', 'benchmark-format'),
    load('tests/support/samegraph.ts', 'benchmark-samegraph'),
  ]);
  const spec = sizes[config.size];
  const shared = { text: 'shared record'.repeat(10) };
  const buffer = binary(spec.binary, config.seed).buffer;
  const cases = {
    saves: dataset.saves,
    sharedGraph: { items: Array(spec.keys).fill(shared) },
    largeRecord: { bytes: new Uint8Array(buffer) },
    sharedViews: { buffer, views: Array.from({ length: 100 }, (_, i) => new Uint8Array(buffer, i * 64, 64)) },
  };
  const result = {};
  for (const [name, value] of Object.entries(cases)) {
    result[name + '.encode'] = await sample(async () => {
      const blobs = new BlobTable();
      const text = JSON.stringify(await encodeValue(value, blobs, name));
      return { blobs, text };
    }, config, { verify: ({ text }) => ({ jsonBytes: Buffer.byteLength(text) }) });
    const blobs = new BlobTable();
    const text = JSON.stringify(await encodeValue(value, blobs, name));
    const table = new Map(blobs.list().map(item => [item.blob.file, item.bytes]));
    const packed = await blobs.packed();
    if (packed) table.set(packed.file, Buffer.concat(packed.parts));
    const decode = () => createDecoder(FORMAT_WRITE, file => table.get(file) ?? null).decode(JSON.parse(text));
    result[name + '.decode'] = await sample(decode, config, { async verify(decoded) {
      assert.ok(await sameGraph(value, decoded), name);
      return { jsonBytes: Buffer.byteLength(text) };
    } });
  }
  return result;
}

export async function treeCases(dataset, config) {
  const { buildTree } = await load('ui/panel/tree/model.ts', 'benchmark-tree');
  const items = [...dataset.local.keys()].map((key, i) => ({
    addr: 'ls:' + key, kind: 'ls', group: 'other/site' + i % 20, label: key, bytes: i,
  }));
  for (const name of dataset.databases.keys()) {
    items.push({ addr: 'idb:' + name, kind: 'idb', group: 'other/db', label: name, sizeState: 'pending' });
  }
  const updates = Array.from({ length: 20 }, (_, index) => [
    ...items.slice(0, -1), { ...items.at(-1), bytes: index * 100, sizeState: 'estimate' },
  ]);
  const count = nodes => nodes.reduce((sum, node) => sum + (node.kind === 'group' ? count(node.children) : 1), 0);
  return {
    build: await sample(() => buildTree(items), config, { verify: rows => {
      assert.equal(count(rows), items.length);
      return { items: items.length };
    } }),
    updates: await sample(() => updates.map(input => buildTree(input)), config, { verify: trees => {
      assert.ok(trees.every(tree => count(tree) === items.length));
      return { items: items.length, updates: trees.length };
    } }),
  };
}
