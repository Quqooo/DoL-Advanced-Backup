import test from 'node:test';
import assert from 'node:assert/strict';
import { load } from '../support/unit.mjs';
import { Element, nodes } from '../support/panel-dom.mjs';

globalThis.document = {
  createElement: tag => new Element(tag),
  querySelector: () => ({ textContent: 'English' }),
};
globalThis.window = { addEventListener() {}, removeEventListener() {} };
const ui = await load({ contents: [
  "export * from './src/ui/panel/other';",
  "export * from './src/ui/panel/feedback';",
  "export * from './src/ui/panel/progress';",
  "export * from './src/ui/panel/hints';",
  "export * from './src/ui/panel/gate';",
  "export * from './src/ui/i18n';",
  "export * from './src/ui/notice';",
].join('\n') }, 'review-ui', { plugins: [{
  name: 'panel-boundaries',
  setup(build) {
    const modules = {
      prefs: "export const readPrefs = () => ({ lang: 'en' }); export const patchPrefs = () => true;",
      overlay: "export function rebuildPanel() { throw Error('unnecessary rebuild'); } export function openPanel() { globalThis.opened = true; }",
      dialog: "export async function chooseDialog(options) { globalThis.choice = options; return 'open'; }",
      panel: "export function useImportSource(bytes, name) { globalThis.source = [bytes, name]; }",
    };
    build.onResolve({ filter: /(?:app\/prefs|host\/overlay|host\/dialog|^\.\/panel)$/ }, args =>
      ({ path: args.path.split('/').at(-1), namespace: 'review' }));
    build.onLoad({ filter: /.*/, namespace: 'review' }, args => ({ contents: modules[args.path] }));
  },
}] });

test('自动语言与固定语言相同时仍释放运行时覆盖', () => {
  ui.setLangPref('en');
  const { el } = ui.createOtherPane({ gate: ui.createTaskGate() });
  nodes(el, node => node.dataset.advbkLang === 'auto')[0].click();
  document.querySelector = () => ({ textContent: '游戏正文切换为中文之后应当重新判定' });
  ui.invalidateLang();
  assert.equal(ui.currentLang(), 'zh');
});

test('警告去重、清空和提示收起', () => {
  const notices = ui.createNotices();
  notices.show('error', 'failed');
  notices.show('error', 'failed');
  assert.equal(notices.el.childElementCount, 1);
  notices.clear();
  assert.equal(notices.el.childElementCount, 0);
  const hints = ui.createHints();
  hints.render([{ code: 'moddata-orphan', addr: 'ls:missing' }], []);
  assert.match(hints.el.firstChild.firstChild.title, /ls:missing/);
  hints.render([], []);
  assert.equal(hints.el.hidden, true);
  assert.equal(hints.el.childElementCount, 0);
});

test('进度取消中止当前信号，退订任务锁后不再收到事件', () => {
  const gate = ui.createTaskGate();
  let calls = 0;
  const unsubscribe = gate.subscribe(() => calls++);
  const release = gate.take('snapshot');
  unsubscribe();
  release();
  assert.equal(calls, 1);
  const bar = ui.createProgress();
  const signal = bar.begin();
  nodes(bar.el, node => node.dataset.advbkCancel)[0].click();
  assert.ok(signal.aborted);
  bar.finish();
  assert.ok(bar.el.hidden);
});

test('发现自恢复包后名称以转义文本显示，原始名称和字节交给面板', async () => {
  const bytes = Uint8Array.of(1);
  await ui.notifyStoredPacks({ name: '<demo>', bytes }, true);
  assert.match(globalThis.choice.body, /&lt;demo&gt;/);
  assert.deepEqual(globalThis.source, [bytes, '<demo>']);
  assert.equal(globalThis.opened, true);
});
