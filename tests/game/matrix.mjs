import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, open, readFile } from 'node:fs/promises';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { defaultHosts, gameHosts, gamesRoot } from './hosts.mjs';

const root = path.resolve(import.meta.dirname, '../..');
const { values } = parseArgs({ options: {
  root: { type: 'string', default: process.env.AB_GAME_ROOT || gamesRoot },
  host: { type: 'string', multiple: true },
  rename: { type: 'boolean' },
  'rename-only': { type: 'boolean' },
} });
const available = await gameHosts(path.resolve(values.root));
const hosts = defaultHosts(available);
const chosen = values.host ? [...new Set(values.host)].map(key => {
  const host = hosts.get(key) ?? available.find(host => host.id === key);
  if (!host) throw new Error(`未知宿主 ${key}。可用宿主 ${available.map(host => host.id).join('、')}`);
  return host;
}) : [...hosts.values()].reverse();
if (!chosen.length) throw new Error('清单中没有可运行的宿主');
const modes = values['rename-only'] ? [true] : values.rename ? [false, true] : [false];
const output = path.join(root, 'test-output', 'game-matrix');
await mkdir(output, { recursive: true });
const runDir = await mkdtemp(path.join(output, 'run-'));
let failures = 0;

for (const rename of modes) {
  for (const host of chosen) {
    const label = `${host.id}${rename ? '-rename' : ''}`;
    const log = path.join(runDir, `${label}.log`);
    const env = { ...process.env, AB_GAME_HTML: host.html };
    delete env.AB_GAME_IMAGES;
    delete env.AB_GAME_IMAGE_PACK;
    if (host.images) env.AB_GAME_IMAGES = host.images;
    if (host.imagePack) env.AB_GAME_IMAGE_PACK = host.imagePack;
    env.AB_GAME_EXPECTED_VERSION = host.version;
    delete env.AB_RENAME_KEYS;
    if (rename) env.AB_RENAME_KEYS = '1';
    console.log(`开始 ${label} · ${log}`);
    const out = await open(log, 'w');
    let result;
    try {
      result = await new Promise((resolve, reject) => {
        const child = spawn(process.execPath, ['--test', 'tests/game/regression.test.mjs'], {
          cwd: root, env, stdio: ['ignore', out.fd, out.fd],
        });
        child.once('error', reject);
        child.once('close', (code, signal) => resolve({ code, signal }));
      });
    } finally {
      await out.close();
    }
    const content = await readFile(log, 'utf8');
    const summary = content.match(/^# 回归完成：(.+)$/m);
    const ok = result.code === 0 && Boolean(summary);
    if (!ok) failures++;
    console.log(`${ok ? 'PASS' : 'FAIL'} ${label}${summary ? ` · ${summary[1]}` : ` · ${result.signal ?? result.code}`}`);
    for (const line of content.split(/\r?\n/).filter(line => /^# \[(?:SKIP|FAIL)\]/.test(line))) {
      console.log(`  ${line.slice(2)}`);
    }
  }
}

console.log(`宿主矩阵 ${chosen.length * modes.length - failures}/${chosen.length * modes.length} 通过`);
process.exitCode = failures ? 1 : 0;
