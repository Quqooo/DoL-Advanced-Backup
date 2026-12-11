import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { build } from 'esbuild';
import { zstdWasmPlugin, ZSTD_DEFINE } from '../../scripts/lib/zstd-wasm.mjs';

export const root = path.resolve(import.meta.dirname, '../..');
const { version } = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8'));

export async function bundle({ plugins = [], ...options }) {
  const result = await build({
    absWorkingDir: root,
    bundle: true,
    platform: 'browser',
    format: 'esm',
    ...options,
    write: false,
    define: { __ADVBK_VERSION__: JSON.stringify(version), ...ZSTD_DEFINE, ...options.define },
    plugins: [zstdWasmPlugin, ...plugins],
  });
  return result.outputFiles[0].text;
}
