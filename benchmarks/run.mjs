import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { spawnSync } from 'node:child_process';
import { datasetHash, datasetVersion, makeDataset, sizes } from './dataset.mjs';
import { summarize } from './measure.mjs';

const cases = ['graph', 'tree', 'export', 'compression', 'pipeline', 'browser'];
const root = path.resolve(import.meta.dirname, '..');
const { values } = parseArgs({ options: {
  case: { type: 'string', multiple: true },
  size: { type: 'string', default: 'small' },
  seed: { type: 'string', default: '314159' },
  rounds: { type: 'string', default: '3' },
  warmup: { type: 'string', default: '1' },
  compression: { type: 'string', default: 'standard' },
  input: { type: 'string' },
  output: { type: 'string' },
  'write-fixture': { type: 'string' },
  help: { type: 'boolean' },
} });

if (values.help) {
  console.log('npm run bench -- [--case all|graph|tree|export|compression|pipeline|browser] [--size small|medium|large]');
  console.log('  [--seed N] [--rounds N] [--warmup N] [--compression none|standard|zstd]');
  console.log('  [--input local.zip] [--output report.json] [--write-fixture synthetic.zip]');
} else {
  await run();
}

async function run() {
  const wanted = values.case ?? (values.input ? ['compression', 'pipeline'] : cases.filter(name => name !== 'browser'));
  const selected = wanted.includes('all') ? cases : [...new Set(wanted)];
  const config = {
    size: values.size, seed: Number(values.seed), rounds: Number(values.rounds), warmup: Number(values.warmup),
    compression: values.compression, input: values.input ? path.resolve(values.input) : undefined,
  };
  if (wanted.some(name => name !== 'all' && !cases.includes(name)) || !Object.hasOwn(sizes, config.size)
    || !['none', 'standard', 'zstd'].includes(config.compression)
    || !/^\d+$/.test(values.seed) || !Number.isSafeInteger(config.seed) || config.seed > 0xffffffff
    || !/^\d+$/.test(values.rounds) || !Number.isSafeInteger(config.rounds) || config.rounds < 1
    || !/^\d+$/.test(values.warmup) || !Number.isSafeInteger(config.warmup)) throw new Error('基准参数无效。用 --help 查看用法。');
  if (config.input && (selected.some(name => !['compression', 'pipeline'].includes(name)) || values['write-fixture'])) {
    throw new Error('--input 只用于 compression 和 pipeline，不能与 --write-fixture 同时使用。');
  }
  if (config.input && values.output && config.input === path.resolve(values.output)) {
    throw new Error('输入包和报告必须使用不同路径。');
  }

  const dataset = config.input ? null : makeDataset(config.size, config.seed);
  const datasetMeta = dataset && { version: datasetVersion, size: config.size, seed: config.seed,
    shape: sizes[config.size], sha256: datasetHash(dataset) };
  const outputDirectory = path.join(root, 'test-output', 'benchmarks');
  await mkdir(outputDirectory, { recursive: true });
  const work = await mkdtemp(path.join(outputDirectory, 'run-'));
  try {
    if (values['write-fixture']) {
      const { syntheticZip } = await import('./cases/export.mjs');
      await writeFile(path.resolve(values['write-fixture']), await syntheticZip(dataset, config.compression), { flag: 'wx' });
    }
    const results = {};
    for (const name of selected) {
      const resultFile = path.join(work, name + '.json');
      const result = spawnSync(process.execPath, [
        '--expose-gc', path.join(import.meta.dirname, 'worker.mjs'), name, JSON.stringify(config), resultFile,
      ], { cwd: process.cwd(), stdio: 'inherit' });
      if (result.error) throw result.error;
      if (result.status !== 0) throw new Error(`基准 ${name} 执行失败（${result.signal ?? result.status}）`);
      results[name] = JSON.parse(await readFile(resultFile, 'utf8'));
      for (const [variant, rows] of Object.entries(results[name].rows)) {
        console.log(`${name}/${variant} · 中位 ${summarize(rows).median.toFixed(2)} ms`);
      }
      await rm(resultFile);
    }

    const git = spawnSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' });
    const dirty = spawnSync('git', ['status', '--porcelain'], { cwd: root, encoding: 'utf8' });
    const report = {
      version: 1, startedFrom: git.status === 0 ? git.stdout.trim() : null,
      dirty: dirty.status === 0 ? Boolean(dirty.stdout.trim()) : null,
      node: process.version, platform: process.platform, arch: process.arch, cpu: os.cpus()[0]?.model,
      dataset: datasetMeta, rounds: config.rounds, warmup: config.warmup, compression: config.compression, results,
    };
    const output = values.output ? path.resolve(values.output) : path.join(work, 'report.json');
    await writeFile(output, JSON.stringify(report, null, 2) + '\n', { flag: 'wx' });
    console.log(`报告 ${output}`);
  } finally {
    if (values.output) await rm(work, { recursive: true, force: true });
  }
}
