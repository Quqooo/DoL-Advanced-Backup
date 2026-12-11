// 分层约束：core 只依赖 core，store 只依赖 core/store，host 只允许 core/host 与 ui/i18n
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { check, eq, root } from '../support/unit.mjs';

const SRC = path.join(root, 'src');

async function walk(dir) {
  const out = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...(await walk(full)));
    else if (entry.name.endsWith('.ts')) out.push(full);
  }
  return out;
}

/** 源码里的相对导入，落到 `src/` 下的层路径（不带扩展名） */
function resolve(from, spec) {
  if (!spec.startsWith('.')) return null;
  const dir = path.posix.dirname(from);
  return path.posix.normalize(path.posix.join(dir, spec)).replace(/\.ts$/, '');
}

const files = await walk(SRC);
const violations = { core: [], store: [], host: [] };

for (const file of files) {
  const name = path.relative(SRC, file).split(path.sep).join('/');
  const layer = name.split('/')[0];
  if (!(layer in violations)) continue;
  const text = await readFile(file, 'utf8');
  for (const match of text.matchAll(/from\s+'([^']+)'/g)) {
    const target = resolve(name, match[1]);
    if (target === null) continue;
    if (layer === 'core' && !target.startsWith('core/')) {
      violations.core.push(`${name} → ${target}`);
    }
    if (layer === 'store' && !target.startsWith('core/') && !target.startsWith('store/')) {
      violations.store.push(`${name} → ${target}`);
    }
    // host 只允许 core / host / ui/i18n：文案要按语言渲染，这是唯一的跨层例外
    if (layer === 'host'
      && !target.startsWith('core/')
      && !target.startsWith('host/')
      && target !== 'ui/i18n') {
      violations.host.push(`${name} → ${target}`);
    }
  }
}

check('core 只依赖 core', violations.core.length === 0, violations.core.join('\n'));
check('store 只依赖 core/store', violations.store.length === 0, violations.store.join('\n'));
check('host 只依赖 core/host 与 ui/i18n', violations.host.length === 0, violations.host.join('\n'));
eq('确实扫到了源码', files.length > 100, true);
