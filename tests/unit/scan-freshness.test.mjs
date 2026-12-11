import assert from 'node:assert/strict';
import test from 'node:test';
import { load } from '../support/unit.mjs';


// 只补本次面板交互需要的 DOM；扫描、会话、词条、警告条与任务锁使用实际模块。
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
    this.classList = { toggle() {}, add() {}, remove() {} };
  }
  get isConnected() { return this === document.body || Boolean(this.parent?.isConnected); }
  get textContent() { return this.ownText + this.children.map(child => child.textContent).join(''); }
  set textContent(text) { this.replaceChildren(); this.ownText = text; }
  append(...children) { children.forEach(child => this.appendChild(child)); }
  appendChild(child) { child.parent = this; this.children.push(child); return child; }
  replaceChildren(...children) {
    this.children.forEach(child => { child.parent = null; });
    this.children = [];
    this.ownText = '';
    this.append(...children);
  }
  setAttribute(name, value) { this.attributes[name] = value; }
  addEventListener(name, listener) {
    const list = this.listeners.get(name) ?? [];
    list.push(listener);
    this.listeners.set(name, list);
  }
  click() { if (!this.disabled) this.listeners.get('click')?.forEach(listener => listener()); }
  remove() {
    if (this.parent) this.parent.children = this.parent.children.filter(child => child !== this);
    this.parent = null;
  }
}

function nodes(el, match) {
  return [...(match(el) ? [el] : []), ...el.children.flatMap(child => nodes(child, match))];
}
const note = pane => nodes(pane.el, node => node.className === 'advbk-note-text')[0].textContent;
const button = (pane, key) => nodes(pane.el, node => node.dataset[key] === '1')[0];
const warnings = pane => nodes(pane.el, node => node.className === 'advbk-notice advbk-notice-warn');
const settle = async () => { for (let index = 0; index < 20; index++) await Promise.resolve(); };

const items = [
  { addr: 'ls:selected', kind: 'ls', group: 'settings', bytes: 10, collector: 'settings' },
  { addr: 'ls:unchecked', kind: 'ls', group: 'settings', bytes: 10, collector: 'settings' },
];
const probe = {
  collections: 0,
  retries: 0,
  exports: [],
  selected: ['ls:selected'],
  collect: async () => {},
};
const stubs = {
  collect: `
    export async function collectAll(onBatch) {
      const probe = globalThis.__scanFreshness;
      probe.collections++;
      await probe.collect();
      const items = globalThis.__scanItems.map(item => ({ ...item }));
      onBatch?.(items);
      return { at: Date.now(), items, errors: {}, claims: {} };
    }
    export function collectorNamed(name) {
      return { collect: async () => {
        const probe = globalThis.__scanFreshness;
        probe.retries++;
        return (await probe.retry?.(name)) ?? { collector: name, items: [] };
      } };
    }
    export function absorb(result, into) {
      into.items.push(...result.items.map(item => ({ ...item, collector: result.collector })));
      into.claims[result.collector] = [...result.items.map(item => item.addr), ...(result.claims ?? [])];
    }
    export function collectLeftover() { return []; }
    export function contextOf() { return {}; }
  `,
  group: 'export function makeGroupContext() { return {}; }',
  env: 'export function currentOrigin() { return "test"; } export async function probeWasm() { return true; } export function gameVersion() { return "0.5.12.13"; }',
  game: 'export function dbName() { return "test"; } export function dbNameReady() { return true; }',
  dump: 'export function estimateDatabase() {} export function measureDatabase() {}',
  saves: 'export function useGameDb() {}',
  prefs: `
    export function patchPrefs() {}
    export function readPrefs() { return { compression: 'standard', selfRestore: false, modpackWrap: false }; }
  `,
  tree: `
    export function createCheckTree() {
      return { el: document.createElement('div'), setItems() {}, addItems() {},
        refresh() {}, settle() {}, releaseMeasure() {},
        selection: () => new Set(globalThis.__scanFreshness.selected) };
    }
  `,
  progress: `
    export function createProgress() {
      return { el: document.createElement('div'), begin: () => new AbortController().signal,
        update() {}, show() {}, finish() {} };
    }
  `,
  exporter: `
    export function exportPackage(request) {
      globalThis.__scanFreshness.exports.push({ selected: request.selected, at: Date.now() });
      return Promise.resolve({ name: 'test.zip', bytes: 10, selfRestore: false });
    }
  `,
  pane: `
    function pane() { return { el: document.createElement('div'), refresh() {}, reload() {}, useBytes() {} }; }
    export const createImportPane = pane;
    export const createSnapshotPane = pane;
    export const createOtherPane = pane;
  `,
};
const aliases = [
  [/collect$/, 'collect'], [/core\/group$/, 'group'], [/host\/env$/, 'env'],
  [/host\/game$/, 'game'], [/store\/idb\/dump$/, 'dump'], [/store\/saves$/, 'saves'],
  [/app\/prefs$/, 'prefs'], [/\.\/tree$/, 'tree'], [/\.\/progress$/, 'progress'],
  [/app\/export$/, 'exporter'], [/\.\/(import|snapshots|other)$/, 'pane'],
];
const entry = {
  contents: `
    export * from './src/app/session';
    export * from './src/app/scan';
    export { LEGACY_DETAILS_KEY, LEGACY_SAVES_KEY } from './src/core/constants';
    export { LEGACY_SAVE_ADDR, lsAddr, modAddr } from './src/core/address';
    export { localModKeys } from './src/store/modkeys';
    export * from './src/ui/panel/export';
    export * from './src/ui/panel/gate';
    export * from './src/ui/panel/index';
    export * from './src/ui/i18n';
  `,
};
const api = await load(entry, 'scan-freshness', {
  plugins: [{
    name: 'scan-freshness',
    setup(build) {
      aliases.forEach(([filter, target]) => {
        build.onResolve({ filter }, () => ({ path: target, namespace: 'freshness' }));
      });
      build.onLoad({ filter: /.*/, namespace: 'freshness' }, args => ({ contents: stubs[args.path] }));
    },
  }],
});

test('P2-2 导出会话扫描时效', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: new Date('2026-11-05T08:00:00Z').getTime() });
  globalThis.__scanFreshness = probe;
  globalThis.__scanItems = items;
  globalThis.document = {
    body: new Element('body'),
    createElement: tag => new Element(tag),
    createTextNode: text => { const node = new Element('#text'); node.textContent = text; return node; },
  };
  globalThis.window = { setTimeout: (...args) => setTimeout(...args), clearTimeout: id => clearTimeout(id) };
  t.after(() => {
    delete globalThis.__scanFreshness;
    delete globalThis.__scanItems;
    delete globalThis.document;
    delete globalThis.window;
  });
  api.setLangPref('zh');

  await t.test('整轮完成后计时，缓存跨过阈值仍保留原时间且不重扫', async () => {
    let complete;
    probe.collect = () => new Promise(resolve => { complete = resolve; });
    const startedAt = Date.now();
    const flight = api.scan();
    t.mock.timers.tick(2000);
    complete();
    const result = await flight;
    assert.equal(result.at, startedAt + 2000);
    assert.equal(probe.collections, 1);
    t.mock.timers.tick(api.SCAN_MAX_AGE_MS);
    assert.equal(api.scanExpired(result), false);
    t.mock.timers.tick(1);
    assert.equal(api.scanExpired(result), true);
    assert.equal(await api.scan(), result);
    assert.equal(result.at, startedAt + 2000);
    assert.equal(probe.collections, 1);
    probe.collect = async () => {};
  });

  let pane;
  await t.test('缓存构建与切回分页立即显示原扫描时间和清晰过期提示，中英文同步', async () => {
    for (const lang of ['zh', 'en']) {
      api.setLangPref(lang);
      pane = api.createExportPane({ gate: api.createTaskGate() });
      document.body.appendChild(pane.el);
      pane.refreshIfStale();
      const time = new Date(api.session().scan.at).toLocaleString(lang === 'zh' ? 'zh-CN' : 'en-US');
      assert.ok(note(pane).includes(api.t().scanCompleted(time)));
      assert.ok(note(pane).includes(api.t().scanExpired));
      assert.equal(probe.collections, 1);
      pane.el.remove();
    }
    api.setLangPref('zh');
  });

  await t.test('过期导出同步告警并继续原勾选集合，正常未勾选不报 partial', async () => {
    pane = api.createExportPane({ gate: api.createTaskGate() });
    document.body.appendChild(pane.el);
    const oldAt = api.session().scan.at;
    button(pane, 'advbkExport').click();
    // 不等待微任务：保存入口必须仍在点击的同一调用栈内执行。
    assert.equal(probe.exports.length, 1);
    assert.deepEqual(probe.exports[0].selected, ['ls:selected']);
    assert.equal(warnings(pane).length, 1);
    assert.ok(warnings(pane)[0].textContent.includes(api.t().exportScanExpired));
    assert.equal(api.session().scan.at, oldAt);
    assert.equal(probe.collections, 1);
    assert.doesNotMatch(pane.el.textContent, /partial|不完整|未完整/i);
    await settle();
    assert.equal(warnings(pane).length, 1);
  });

  await t.test('单组重试不能刷新其他组的整轮扫描时间', async () => {
    const at = api.session().scan.at;
    t.mock.timers.tick(1000);
    const retried = await api.retryCollector('settings');
    assert.equal(retried.at, at);
    assert.equal(api.scanExpired(retried), true);
  });

  await t.test('单组重试被重扫或作废后不再提交旧结果', async () => {
    const before = api.session().scan;
    let finishRetry;
    probe.retry = () => new Promise(resolve => { finishRetry = resolve; });
    const flight = api.retryCollector('settings');
    await settle();
    await api.scan(true);
    finishRetry();
    assert.equal(await flight, null);
    assert.notEqual(api.session().scan, before);
    const current = api.session().scan;

    finishRetry = null;
    const resetFlight = api.retryCollector('settings');
    await settle();
    api.resetScan();
    finishRetry();
    assert.equal(await resetFlight, null);
    assert.equal(api.session().scan, null);
    probe.retry = null;
    await api.scan(true);
    assert.ok(api.session().scan.at >= current.at);
  });

  await t.test('手动重扫更新时间并清除旧警告，之后空闲跨阈值自动显示提示', async () => {
    t.mock.timers.tick(1000);
    const oldAt = api.session().scan.at;
    button(pane, 'advbkRefresh').click();
    await settle();
    assert.equal(probe.collections, 4);
    assert.ok(api.session().scan.at > oldAt);
    assert.equal(api.session().scan.at, Date.now());
    assert.ok(note(pane).includes(api.t().scanCompleted(new Date(Date.now()).toLocaleString('zh-CN'))));
    assert.ok(!note(pane).includes(api.t().scanExpired));
    assert.equal(warnings(pane).length, 0);
    t.mock.timers.tick(api.SCAN_MAX_AGE_MS);
    assert.ok(!note(pane).includes(api.t().scanExpired));
    t.mock.timers.tick(1);
    assert.ok(note(pane).includes(api.t().scanExpired));
    assert.equal(probe.collections, 4);
  });

  await t.test('点击时重新判断时效，即使计时回调未运行也有警告', async () => {
    pane.reload(true);
    await settle();
    const collections = probe.collections;
    t.mock.timers.setTime(Date.now() + api.SCAN_MAX_AGE_MS + 1);
    assert.ok(!note(pane).includes(api.t().scanExpired));
    button(pane, 'advbkExport').click();
    assert.ok(note(pane).includes(api.t().scanExpired));
    assert.equal(warnings(pane).length, 1);
    assert.equal(probe.collections, collections);
    await settle();
  });

  await t.test('清除缓存后切回重扫；外层面板现有重新进入逻辑仍更新扫描时间', async () => {
    const before = probe.collections;
    const panel = api.renderPanel();
    document.body.appendChild(panel);
    api.resetScan();
    const backupTab = nodes(panel, node => node.dataset.advbkSubtab === 'export')[0];
    backupTab.click();
    await settle();
    assert.equal(probe.collections, before + 1);
    const oldAt = api.session().scan.at;
    t.mock.timers.tick(2000);
    api.refreshOnEnter();
    await settle();
    assert.equal(probe.collections, before + 2);
    assert.equal(api.session().scan.at, oldAt + 2000);
    assert.ok(panel.textContent.includes(api.t().scanCompleted(new Date(Date.now()).toLocaleString('zh-CN'))));
    backupTab.click();
    await settle();
    assert.equal(probe.collections, before + 2);
  });

  await t.test('新鲜扫描下仅导出部分勾选项不会产生警告，空选也不会导出', async () => {
    pane.reload();
    await settle();
    const count = probe.exports.length;
    button(pane, 'advbkExport').click();
    assert.equal(probe.exports.length, count + 1);
    assert.deepEqual(probe.exports.at(-1).selected, ['ls:selected']);
    assert.equal(warnings(pane).length, 0);
    await settle();
    probe.selected = [];
    button(pane, 'advbkExport').click();
    assert.equal(probe.exports.length, count + 1);
    assert.ok(pane.el.textContent.includes(api.t().nothingSelected));
  });

  await t.test('重试清除旧存档两键与本地模组值、列表，即使没有对应的产出行', async () => {
    const legacyKeys = [api.LEGACY_SAVES_KEY, api.LEGACY_DETAILS_KEY].map(api.lsAddr);
    const modName = 'fixture.mod.zip';
    const mod = api.modAddr(modName);
    const localKeys = api.localModKeys();
    const modKeys = [localKeys.list, localKeys.prefix + modName].map(api.lsAddr);
    const unrelated = { addr: api.lsAddr('unrelated'), kind: 'ls', group: 'other/test', collector: 'other' };
    const previous = api.session().scan;
    api.session().scan = {
      at: previous.at,
      items: [...legacyKeys, ...modKeys, mod].map(addr => ({
        addr, kind: addr === mod ? 'mod' : 'ls', group: 'other/test', collector: 'other',
      })).concat(unrelated),
      errors: { saves: new Error('legacy'), mods: new Error('mods') },
      claims: {},
    };
    probe.retry = name => name === 'saves'
      ? { collector: name, items: [], claims: [...legacyKeys, api.LEGACY_SAVE_ADDR] }
      : { collector: name, items: [{ addr: mod, kind: 'mod', group: 'mods/external' }], claims: modKeys };

    const afterSaves = await api.retryCollector('saves');
    assert.deepEqual(afterSaves.items.map(item => item.addr), [...modKeys, mod, unrelated.addr]);
    assert.deepEqual(afterSaves.claims.saves, [...legacyKeys, api.LEGACY_SAVE_ADDR]);
    const afterMods = await api.retryCollector('mods');
    assert.deepEqual(afterMods.items, [unrelated, { addr: mod, kind: 'mod', group: 'mods/external', collector: 'mods' }]);
    assert.deepEqual(afterMods.claims.mods, [mod, ...modKeys]);
    assert.deepEqual(afterMods.errors, {});
    probe.retry = null;
  });
});
