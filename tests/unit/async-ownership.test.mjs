// 异步所有权：相互独立的快照列表与来源代次；公开导入互斥且不改变本机映射。
import assert from 'node:assert/strict';
import test from 'node:test';
import { load } from '../support/unit.mjs';


class Element {
  constructor(tag = 'div') {
    this.tagName = tag;
    this.children = [];
    this.dataset = {};
    this.attributes = {};
    this.listeners = new Map();
    this.style = {};
    this.className = '';
    this.ownText = '';
    this.disabled = false;
    this.hidden = false;
    this.options = [];
    this.value = '';
    this.checked = true;
    this.classList = { toggle() {}, add() {}, remove() {}, contains: () => false };
  }
  get isConnected() { return true; }
  get textContent() { return this.ownText + this.children.map(child => child.textContent).join(''); }
  set textContent(text) { this.replaceChildren(); this.ownText = String(text); }
  append(...children) { children.forEach(child => this.appendChild(child)); }
  appendChild(child) {
    if (this.tagName === 'select' && child.tagName === 'option') this.options.push(child);
    child.parent = this;
    this.children.push(child);
    return child;
  }
  replaceChildren(...children) {
    this.children = [];
    this.options = [];
    this.ownText = '';
    this.append(...children);
  }
  setAttribute(name, value) { this.attributes[name] = value; }
  addEventListener(name, listener) {
    const list = this.listeners.get(name) ?? [];
    list.push(listener);
    this.listeners.set(name, list);
  }
  dispatch(name) { for (const listener of this.listeners.get(name) ?? []) listener(); }
  remove() {}
}
function nodes(el, match) {
  return [...(match(el) ? [el] : []), ...el.children.flatMap(child => nodes(child, match))];
}
function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
async function settle() {
  for (let index = 0; index < 30; index++) await Promise.resolve();
}

globalThis.document = {
  body: new Element('body'),
  createElement: tag => new Element(tag),
  createTextNode: text => { const node = new Element('#text'); node.textContent = text; return node; },
  querySelector: () => null,
};
globalThis.window = { setTimeout, clearTimeout, addEventListener() {}, removeEventListener() {} };
globalThis.__ownership = {};

const stubs = {
  snapshots: `
    export async function snapshotList() { return globalThis.__ownership.listSnapshots?.() ?? []; }
    export async function snapshotSource(id) { return globalThis.__ownership.readSnapshot(id); }
  `,
  appImport: `
    export async function inspectPackage(source) {
      return { mode: 'merge', items: [], available: new Set(), warnings: globalThis.__ownership.warnings ?? [], local: [],
        bundle: { source, manifest: { game: 'test', mods: { items: [] } } } };
    }
    export function deletionsOf() { return {}; }
    export async function importBundle(request) {
      const state = globalThis.__ownership;
      state.imports.push(request);
      if (state.result) return state.result;
      if (!(await request.confirmDeletions({ other: 2 }))) throw new DOMException('cancelled', 'AbortError');
      throw new Error('本用例不会批准写入');
    }
  `,
  dialog: `export function confirmDialog(options) {
    return globalThis.__ownership.confirm(options);
  }`,
  tree: `
    export function createCheckTree() {
      return { el: document.createElement('div'), isEmpty: () => false,
        clear() {}, setItems() {}, addItems() {}, applyPreset() {}, relock() {},
        selection: () => new Set() };
    }
  `,
  prefs: `export function readPrefs() {
    return { restoreMode: 'merge', keepSelf: true, autoSnapshot: true };
  } export function patchPrefs() {}`,
};
const entry = {
  contents: `
    export { createImportPane } from './src/ui/panel/import';
    export { createTaskGate } from './src/ui/panel/gate';
    export { setLangPref, t } from './src/ui/i18n';
  `,
};
const ui = await load(entry, 'async-ownership-ui', {
  plugins: [{
    name: 'ownership-ui',
    setup(build) {
      build.onResolve({ filter: /app\/snapshots$/ }, () => ({ path: 'snapshots', namespace: 'ownership' }));
      build.onResolve({ filter: /app\/import$/ }, () => ({ path: 'appImport', namespace: 'ownership' }));
      build.onResolve({ filter: /\.\/tree$/ }, () => ({ path: 'tree', namespace: 'ownership' }));
      build.onResolve({ filter: /app\/prefs$/ }, () => ({ path: 'prefs', namespace: 'ownership' }));
      build.onResolve({ filter: /host\/dialog$/ }, () => ({ path: 'dialog', namespace: 'ownership' }));
      build.onLoad({ filter: /.*/, namespace: 'ownership' }, args => ({ contents: stubs[args.path] }));
    },
  }],
});

test('快照读取前旧计划失效，读取拒绝进入错误条且不产生未处理拒绝', async t => {
  const state = globalThis.__ownership;
  state.imports = [];
  ui.setLangPref('zh');
  const gate = ui.createTaskGate();
  const pane = ui.createImportPane({ gate, onImported() {} });
  document.body.appendChild(pane.el);
  pane.useBytes(new Uint8Array([1]), 'old.zip');
  await settle();
  const start = nodes(pane.el, node => node.dataset.advbkStartImport === '1')[0];
  assert.equal(start.disabled, false);

  const read = deferred();
  state.readSnapshot = () => read.promise;
  let unhandled = 0;
  const onUnhandled = () => { unhandled++; };
  process.on('unhandledRejection', onUnhandled);
  t.after(() => process.off('unhandledRejection', onUnhandled));
  pane.useSnapshot(7);
  assert.equal(start.disabled, true);
  start.dispatch('click');
  await settle();
  assert.equal(state.imports.length, 0);

  read.reject(new Error('snapshot read failed'));
  await settle();
  assert.equal(unhandled, 0);
  assert.equal(start.disabled, true);
  assert.ok(pane.el.textContent.includes('snapshot read failed'));
  assert.equal(state.imports.length, 0);

  // 读取期间切换来源：迟到的快照结果不能覆盖新来源
  const stale = deferred();
  state.readSnapshot = () => stale.promise;
  pane.useSnapshot(9);
  await settle();
  assert.equal(start.disabled, true, '读快照期间开始按钮仍锁着');
  pane.useBytes(new Uint8Array([2]), 'new.zip');
  await settle();
  assert.equal(start.disabled, false, '新来源的计划已就绪');
  stale.resolve(new Uint8Array([9]));
  await settle();
  assert.equal(start.disabled, false, '迟到的快照结果不改当前来源');
  const approval = deferred();
  let dialog;
  state.confirm = options => { dialog = options; return approval.promise; };
  start.dispatch('click');
  await settle();
  assert.equal(state.imports.length, 1);
  assert.deepEqual([...state.imports[0].bundle.source], [2], '导入用的是新来源的字节');
  assert.ok(dialog.body.includes(ui.t().deletableCount(2)));
  assert.ok(dialog.body.includes(ui.t().confirmOther(2)), '预告为空也要提示执行扫描发现的其他候选');
  assert.equal(gate.current(), 'restore', '等待批准期间持续持有任务锁');
  window.setTimeout = () => 0;
  approval.resolve(false);
  await settle();
  assert.equal(gate.current(), null);
  assert.equal(start.disabled, false, '取消后可重新执行');
});

test('恢复失败摘要显示真实总数，明细可展开查看', async t => {
  const state = globalThis.__ownership;
  state.result = {
    applied: 0, skipped: 0, failed: 7, deleted: 0,
    failures: Array.from({ length: 7 }, (_, index) => ({
      item: `fixture-${index + 1}`, error: new Error('write failed'),
    })),
  };
  t.after(() => { delete state.result; });
  ui.setLangPref('zh');
  const pane = ui.createImportPane({ gate: ui.createTaskGate(), onImported() {} });
  pane.useBytes(new Uint8Array([1]), 'fixture.zip');
  await settle();
  nodes(pane.el, node => node.dataset.advbkStartImport === '1')[0].dispatch('click');
  await settle();

  const [message] = nodes(pane.el, node => node.attributes.role === 'alert');
  assert.match(message.textContent, /恢复失败 7 项。以下显示前 3 项/);
  assert.match(message.textContent, /fixture-3/);
  assert.doesNotMatch(message.textContent, /fixture-4/);
  const [disclosure] = nodes(pane.el, node => node.tagName === 'details');
  assert.equal(disclosure.children[0].tagName, 'summary');
  assert.equal(disclosure.children[0].textContent, '查看详情');
  assert.equal(disclosure.children[1].textContent.split('\n').length, 7);
  assert.match(disclosure.children[1].textContent, /fixture-7/);
});

test('下拉刷新原子提交，只用最新列表和此刻的来源', async () => {
  const state = globalThis.__ownership;
  const calls = [];
  state.listSnapshots = () => {
    const next = deferred();
    calls.push(next);
    return next.promise;
  };
  state.readSnapshot = async id => new Uint8Array([id]);
  const pane = ui.createImportPane({ gate: ui.createTaskGate(), onImported() {} });
  const select = nodes(pane.el, node => node.dataset.advbkSnapshotSource === '1')[0];
  const row = (id, label) => ({ id, label, kind: 'manual', entries: 1, bytes: 1 });
  const values = () => select.options.map(option => option.value);

  pane.refresh();
  pane.useSnapshot(2);
  calls[1].resolve([row(2, 'current'), row(3, 'other')]);
  await settle();
  assert.equal(select.value, '2');
  assert.deepEqual(values(), ['', '2', '3']);
  calls[0].resolve([row(1, 'stale'), row(2, 'old label')]);
  await settle();
  assert.deepEqual(values(), ['', '2', '3']);
  assert.match(select.options[1].textContent, /current/);

  pane.refresh();
  assert.equal(select.value, '2', 'awaiting refresh does not remove the previous options');
  pane.useBytes(new Uint8Array([4]), 'file.zip');
  calls[2].resolve([row(2, 'renamed'), row(3, 'other')]);
  await settle();
  assert.deepEqual(values(), ['', '2', '3']);
  assert.equal(select.value, '', 'late refresh must not bring back the former snapshot selection');
  assert.match(pane.el.textContent, /file[.]zip/);

  pane.refresh();
  pane.useBytes(new Uint8Array([5]), 'latest.zip');
  calls[3].reject(new Error('stale snapshot list failure'));
  await settle();
  assert.doesNotMatch(pane.el.textContent, /stale snapshot list failure/);
});

test('恢复按钮可用前已展示可见的具体包警告，切源清除旧警告', async () => {
  const state = globalThis.__ownership;
  const pane = ui.createImportPane({ gate: ui.createTaskGate(), onImported() {} });
  const start = nodes(pane.el, node => node.dataset.advbkStartImport === '1')[0];
  const warning = nodes(pane.el, node => node.dataset.advbkRestoreWarnings === '1')[0];
  state.warnings = [
    { code: 'partial-package', entries: ['ls:fixture-skipped'] },
    { code: 'cookie-unsupported', entries: ['ck:legacy'] },
    { code: 'missing-entry', entries: ['mods/<fixture>.zip'] },
  ];
  pane.useBytes(new Uint8Array([6]), 'partial.zip');
  assert.equal(start.disabled, true);
  await settle();
  assert.equal(start.disabled, false);
  assert.equal(warning.hidden, false);
  assert.match(warning.textContent, /ls:fixture-skipped/);
  assert.match(warning.textContent, /ck:legacy/);
  assert.match(warning.textContent, /mods[/]<fixture>[.]zip/);
  state.warnings = [];
  pane.useBytes(new Uint8Array([7]), 'clean.zip');
  assert.equal(warning.hidden, true);
  assert.equal(warning.textContent, '');
  await settle();
  assert.equal(warning.hidden, true);
});

/* 应用层用桩保留真实写入互斥，不驱动真实存储。 */
const appEntry = {
  contents: `
    export { importBundle } from './src/app/import';
    export { list as mappingList } from './src/core/mapping';
  `,
};
const app = await load(appEntry, 'async-ownership-app', {
  plugins: [{
    name: 'ownership-import',
    setup(build) {
      build.onResolve({ filter: /^\.\.\/restore$/ }, () => ({ path: 'restore', namespace: 'app' }));
      build.onLoad({ filter: /^restore$/, namespace: 'app' }, () => ({
        contents: `export async function restorePackage(input) {
          await globalThis.__importOwnership.wait();
          return { report: { mode: input.mode, applied: {}, skipped: {}, failures: [], warnings: [],
            deleted: {}, skippedMirror: [], needsReload: false } };
        }`,
      }));
      build.onResolve({ filter: /host\/game$/ }, () => ({ path: 'game', namespace: 'app' }));
      build.onLoad({ filter: /^game$/, namespace: 'app' }, () => ({
        contents: 'export function dbName(){return "test";} export function dbNameReady(){return true;} export async function waitForDbName(){return dbName();}',
      }));
      build.onResolve({ filter: /\.\/scan$/ }, () => ({ path: 'scan', namespace: 'app' }));
      build.onLoad({ filter: /^scan$/, namespace: 'app' }, () => ({
        contents: 'export async function scan(){return {at:0,items:[],errors:{},claims:{}};}',
      }));
      build.onResolve({ filter: /store\/prefs$/ }, () => ({ path: 'prefs', namespace: 'app' }));
      build.onLoad({ filter: /^prefs$/, namespace: 'app' }, () => ({
        contents: 'export function readPrefs(){return {restoreMode:"merge",keepSelf:true,autoSnapshot:false};}',
      }));
    },
  }],
});

function bundleWithMapping(mod) {
  const mapping = { format: 1, entries: [{ mod, label: mod, keys: [`${mod}.key`] }] };
  const text = JSON.stringify(mapping);
  return {
    manifest: { game: 'test', mod: '1', format: 2, options: {}, sections: [], mods: { items: [] }, blobs: [], index: {} },
    has: file => file === 'mapping.json',
    readJson: async () => JSON.parse(text),
  };
}

test('第二个导入立即拒绝，两者都不改变本机映射', async () => {
  const first = deferred();
  const localMapping = app.mappingList();
  globalThis.__importOwnership = { wait: () => first.promise };
  const flight = app.importBundle({ bundle: bundleWithMapping('PackA'), mode: 'merge' });
  await settle();
  assert.strictEqual(app.mappingList(), localMapping);

  await assert.rejects(
    app.importBundle({ bundle: bundleWithMapping('PackB'), mode: 'merge' }),
    error => error.id === 'importBusy',
  );
  assert.strictEqual(app.mappingList(), localMapping);
  first.resolve();
  await flight;
  assert.strictEqual(app.mappingList(), localMapping);
  delete globalThis.__importOwnership;
});
