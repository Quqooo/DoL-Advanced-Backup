import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { unzipSync } from 'fflate';
import { check, eq, root } from '../support/unit.mjs';

const dist = path.join(root, 'dist');
const pkg = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8'));
const boot = JSON.parse(await readFile(path.join(dist, 'boot.json'), 'utf8'));
eq('name 为模组标识', boot.name, 'AdvancedBackup');
eq('nickName', boot.nickName, { cn: '高级备份', en: 'Advanced Backup' });
eq('version 与 package.json 一致', boot.version, pkg.version);
eq('scriptFileList', boot.scriptFileList, ['advanced-backup.js']);
eq('styleFileList', boot.styleFileList, ['advanced-backup.css']);
eq('依赖声明', boot.dependenceInfo, [
  { modName: 'ModLoader', version: '>=2.1.0' },
  { modName: 'GameVersion', version: '>=0.4.2.7' },
]);
check('没有 inject_early 脚本', boot.scriptFileList_inject_early === undefined);

const js = await readFile(path.join(dist, 'advanced-backup.js'), 'utf8');
check('版本已注入', js.includes(`AdvancedBackup ${pkg.version}`));
check('构建常量已展开', !js.includes('__ADVBK_VERSION__'));
check('全局对象已导出', js.includes('AdvancedBackup'));

const css = await readFile(path.join(dist, 'advanced-backup.css'), 'utf8');
check('CSS 根类为 .advbk', css.includes('.advbk'));

test('发布 ZIP 包含清单及其声明的脚本和样式', async () => {
  const zip = unzipSync(await readFile(path.join(dist, `AdvancedBackup-v${pkg.version}.mod.zip`)));
  const names = ['boot.json', 'advanced-backup.js', 'advanced-backup-preload.js', 'advanced-backup.css'];
  assert.deepEqual(Object.keys(zip).sort(), names.sort());
  assert.deepEqual(boot.scriptFileList_preload, ['advanced-backup-preload.js']);
  for (const name of names) {
    assert.deepEqual(Buffer.from(zip[name]), await readFile(path.join(dist, name)), name);
  }
});
