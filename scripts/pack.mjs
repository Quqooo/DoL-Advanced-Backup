import { readFile, readdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { zipSync } from 'fflate';

const root = path.resolve(import.meta.dirname, '..');
const dist = path.join(root, 'dist');
const pkg = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8'));

const entries = Object.create(null);
const names = (await readdir(dist, { withFileTypes: true }))
  .filter(entry => entry.isFile() && !entry.name.endsWith('.zip'))
  .map(entry => entry.name)
  .sort();
// fflate 用本地日期字段写 ZIP 时间戳，固定为本地 1980 年元旦零点。
const mtime = new Date(1980, 0, 1);
for (const name of names) {
  entries[name] = [new Uint8Array(await readFile(path.join(dist, name))), { mtime }];
}

const archive = zipSync(entries, { level: 9 });
const target = path.join(dist, `AdvancedBackup-v${pkg.version}.mod.zip`);
await writeFile(target, archive);

const size = (archive.length / 1024).toFixed(1);
console.log(`packed ${path.relative(root, target)} (${size} KiB, ${Object.keys(entries).length} files)`);
