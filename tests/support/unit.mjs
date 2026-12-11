import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';
import { bundle, root } from './bundle.mjs';

export { root };

export async function load(entry, name, options = {}) {
  const input = typeof entry === 'string'
    ? { entryPoints: [path.resolve(root, entry.startsWith('tests/') ? entry : path.join('src', entry))] }
    : { stdin: { loader: 'ts', resolveDir: root, ...entry } };
  const compiled = await bundle({ ...input, ...options });
  // 异常堆栈应显示用例名，避免输出整个打包模块的 data URL。
  const source = `${compiled}\n//# sourceURL=advbk-unit/${encodeURIComponent(name)}.mjs\n`;
  return import(`data:text/javascript;base64,${Buffer.from(source).toString('base64')}`);
}

export function item(addr, fields = {}) {
  return { addr, kind: 'ls', ...fields };
}

export function check(name, condition, detail) {
  test(name, () => assert.ok(condition, detail || name));
}

// 在注册用例时记录 JSON，保留同一对象在写入前后的检查。
export function eq(name, actual, expected) {
  const actualJson = JSON.stringify(actual);
  const expectedJson = JSON.stringify(expected);
  test(name, () => assert.strictEqual(actualJson, expectedJson));
}
