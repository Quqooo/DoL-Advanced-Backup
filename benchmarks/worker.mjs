import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { makeDataset } from './dataset.mjs';
import { graphCases, treeCases } from './cases/model.mjs';
import { exportCases } from './cases/export.mjs';
import { archiveInput, compressionCases, pipelineCases } from './cases/archive.mjs';

const [name, options, output] = process.argv.slice(2);
const config = JSON.parse(options);
let result;
if (name === 'browser') {
  const { browserCases } = await import('./cases/browser.mjs');
  result = await browserCases(config, path.dirname(output));
} else {
  const dataset = config.input ? null : makeDataset(config.size, config.seed);
  if (name === 'graph') result = { rows: await graphCases(dataset, config) };
  if (name === 'tree') result = { rows: await treeCases(dataset, config) };
  if (name === 'export') result = { rows: await exportCases(dataset, config, path.dirname(output)) };
  if (name === 'compression' || name === 'pipeline') {
    const { bytes, input } = await archiveInput(dataset, config);
    const run = name === 'compression' ? compressionCases : pipelineCases;
    result = { input, rows: await run(bytes, config) };
  }
}
if (!result) throw new Error('未知基准 ' + name);
await writeFile(output, JSON.stringify(result));
