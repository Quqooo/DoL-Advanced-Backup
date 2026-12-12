// 错误码：字典与源码里的 id 必须互相对得上，渲染要按位置传参、能展开嵌套消息
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { load, check, eq } from '../support/unit.mjs';


// Node 里没有 document，`t()` 判中文；`tBoot()` 只看 navigator，正好用它拿英文
// （Node 22 的 navigator 是只读的全局 getter，得用 defineProperty 盖掉）
Object.defineProperty(globalThis, 'navigator', { value: { language: 'en-US' }, configurable: true });
const { t, tBoot } = await load('ui/i18n.ts', 'i18n');
const { describeError } = await load('ui/error-text.ts', 'error-text');

const zh = t();
const en = tBoot();

/* ---------- 两份字典 ---------- */

const zhKeys = Object.keys(zh.errors).sort();
const enKeys = Object.keys(en.errors).sort();
eq('中英错误词条的键集合一致', zhKeys.join(','), enKeys.join(','));
check('错误词条不是空的', zhKeys.length > 40);

/* ---------- 源码里的 id ---------- */

const srcRoot = fileURLToPath(new URL('../../src/', import.meta.url));
const files = [];
(function walk(dir) {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (name.endsWith('.ts')) files.push(path);
    else if (!name.includes('.')) walk(path);
  }
})(srcRoot);
const sources = files.map(file => readFileSync(file, 'utf8'));

// 两种抛出写法：messageError('id', …) 与 bundle.ts 的 fail('code', 'id', …)
const used = new Set();
for (const text of sources) {
  for (const match of text.matchAll(/messageError\(\s*'([^']+)'/g)) used.add(match[1]);
  for (const match of text.matchAll(/fail\(\s*'[a-z]+'\s*,\s*'([^']+)'/g)) used.add(match[1]);
}

const missing = [...used].filter(id => !zhKeys.includes(id));
eq('源码里用到的 id 都在字典里', missing, []);
eq('源码里用到的 id 也都有英文', [...used].filter(id => !enKeys.includes(id)), []);

// 反向：字典里的每个键都要在源码里出现，拼错的键会变成没人用的孤儿
const unused = zhKeys.filter(id => !sources.some(text => text.includes(`'${id}'`)));
eq('字典里没有没人用的键', unused, []);

/* ---------- 渲染 ---------- */

// 跨 bundle 的实例 `instanceof` 为假，`describeError` 认 `name`，这里就按那个形状造
const message = (id, ...params) => Object.assign(new Error(id), { name: 'MessageError', id, params });

const indexed = describeError(message('bundleKeyIndex', 3, 4));
check('带参数的词条按位置渲染', indexed.includes('3') && indexed.includes('4') && !indexed.includes('bundleKeyIndex'), indexed);

const nested = describeError(message('importSnapshotFailed', message('snapshotEmpty')));
check('嵌套消息展开一层', nested.includes('没有可快照的数据') && nested.includes('自动快照失败'), nested);

eq('普通异常原样显示', describeError(new Error('boom')), 'boom');
eq('认不出的 id 退回键名', describeError(message('noSuchKey')), 'noSuchKey');
eq('非异常按 String()', describeError('plain'), 'plain');

const quota = new DOMException('Quota exceeded', 'QuotaExceededError');
check('自动快照保留配额异常且提示释放空间', describeError(message('importSnapshotFailed', quota), zh).includes('释放空间'));
