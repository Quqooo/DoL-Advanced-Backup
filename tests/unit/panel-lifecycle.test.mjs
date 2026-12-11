// 面板生命周期与 tabs 键盘导航：缓存实例退订、方向键/Home/End 切换
import assert from 'node:assert/strict';
import test from 'node:test';
import { load } from '../support/unit.mjs';

class Element {
  constructor(tag) {
    this.tagName = tag;
    this.children = [];
    this.dataset = {};
    this.attributes = {};
    this.listeners = new Map();
    this.className = '';
    this.classList = { toggle() {}, add() {}, remove() {} };
    this.parent = null;
    this.ownText = '';
    this.disabled = false;
    this.hidden = false;
    this.tabIndex = 0;
  }
  get isConnected() { return this.tagName === 'body' || Boolean(this.parent?.isConnected); }
  get textContent() { return this.ownText + this.children.map(child => child.textContent).join(''); }
  set textContent(value) { this.replaceChildren(); this.ownText = String(value); }
  append(...children) { for (const child of children) this.appendChild(child); }
  appendChild(child) { child.parent = this; this.children.push(child); return child; }
  replaceChildren(...children) { this.children = []; this.ownText = ''; this.append(...children); }
  setAttribute(name, value) { this.attributes[name] = String(value); }
  addEventListener(name, listener) {
    const list = this.listeners.get(name) ?? [];
    list.push(listener);
    this.listeners.set(name, list);
  }
  dispatch(name, event = {}) { for (const listener of this.listeners.get(name) ?? []) listener(event); }
  remove() { if (this.parent) this.parent.children = this.parent.children.filter(child => child !== this); this.parent = null; }
  focus() { document.activeElement = this; }
}
const descendants = node => [node, ...node.children.flatMap(descendants)];

globalThis.document = {
  body: new Element('body'),
  createElement: tag => new Element(tag),
  createTextNode: text => { const node = new Element('#text'); node.textContent = text; return node; },
  querySelector: () => null,
};
globalThis.window = { setTimeout, clearTimeout };

const { createExportPane } = await load('ui/panel/export.ts', 'panel-subscription', {
  plugins: [{
    name: 'panel-subscription-stubs',
    setup(build) {
      build.onResolve({ filter: /app\/scan$/ }, () => ({ path: 'scan', namespace: 'panel' }));
      build.onLoad({ filter: /.*/, namespace: 'panel' }, () => ({
        contents: `
          const watchers = new Set();
          export function watchScan(listener) { watchers.add(listener); globalThis.__panelWatchers = watchers; return () => watchers.delete(listener); }
          export function scanBusy() { return false; }
          export async function scan() { throw new Error('不应扫描'); }
          export async function retryCollector() { return null; }
          export async function measureItem() { return null; }
        `,
      }));
    },
  }],
});

test('缓存面板挂载后立即移除，没有中途通知也能在下一次通知退订', async () => {
  const gate = { current: () => null, subscribe() {}, take: () => () => {} };
  const pane = createExportPane({ gate });
  document.body.appendChild(pane.el);
  await Promise.resolve();
  assert.equal(globalThis.__panelWatchers.size, 1);
  pane.el.remove();
  assert.equal(globalThis.__panelWatchers.size, 1, '构造到移除之间没有通知');
  for (const listener of [...globalThis.__panelWatchers]) listener();
  assert.equal(globalThis.__panelWatchers.size, 0);
});

test('缓存面板反复重建后订阅不累积，每一轮移除都能退订', async () => {
  const gate = { current: () => null, subscribe() {}, take: () => () => {} };
  for (let round = 1; round <= 5; round++) {
    const pane = createExportPane({ gate });
    document.body.appendChild(pane.el);
    await Promise.resolve();
    assert.equal(globalThis.__panelWatchers.size, 1, `第 ${round} 次挂载后应只有一个订阅`);
    pane.el.remove();
    for (const listener of [...globalThis.__panelWatchers]) listener();
    assert.equal(globalThis.__panelWatchers.size, 0, `第 ${round} 次移除后应退订干净`);
  }
});

/* 分页外壳保留真实 select 与键盘逻辑，子分页只提供节点 */const { renderPanel } = await load('ui/panel/index.ts', 'panel-tabs', {
  plugins: [{
    name: 'panel-tab-stubs',
    setup(build) {
      build.onResolve({ filter: /\.\/(export|import|snapshots|other)$/ }, args => ({ path: args.path, namespace: 'tabs' }));
      build.onLoad({ filter: /.*/, namespace: 'tabs' }, () => ({
        contents: `export function createExportPane() { return { el: document.createElement('div'), reload() {}, refreshIfStale() {} }; }
          export function createImportPane() { return { el: document.createElement('div'), refresh() {}, useSnapshot() {}, useBytes() {} }; }
          export function createSnapshotPane() { return { el: document.createElement('div'), reload() {} }; }
          export function createOtherPane() { return { el: document.createElement('div') }; }`,
      }));
    },
  }],
});

test('分页支持左右方向键循环、Home 与 End，并同步焦点和选中状态', t => {
  t.after(() => {
    delete globalThis.document;
    delete globalThis.window;
    delete globalThis.__panelWatchers;
  });
  const panel = renderPanel();
  document.body.appendChild(panel);
  const tabs = descendants(panel).filter(node => node.attributes.role === 'tab');
  const selected = () => tabs.find(tab => tab.attributes['aria-selected'] === 'true');
  const key = (tab, value) => {
    let prevented = false;
    tab.dispatch('keydown', { key: value, preventDefault() { prevented = true; } });
    assert.equal(prevented, true);
  };
  assert.equal(selected().dataset.advbkSubtab, 'export');
  key(tabs[0], 'ArrowLeft');
  assert.equal(selected().dataset.advbkSubtab, 'other');
  assert.equal(document.activeElement, tabs[3]);
  key(tabs[3], 'ArrowRight');
  assert.equal(selected().dataset.advbkSubtab, 'export');
  key(tabs[0], 'End');
  assert.equal(selected().dataset.advbkSubtab, 'other');
  key(tabs[3], 'Home');
  assert.equal(selected().dataset.advbkSubtab, 'export');
  assert.deepEqual(tabs.map(tab => tab.tabIndex), [0, -1, -1, -1]);
});
