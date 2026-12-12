// 树的增量对账：跨组移动后，旧节点不能注销同地址的新节点
import assert from 'node:assert/strict';
import test, { after } from 'node:test';
import { load } from '../support/unit.mjs';

import { Element, descendants } from '../support/panel-dom.mjs';

globalThis.document = {
  createElement: tag => new Element(tag),
  createTextNode: text => { const node = new Element('#text'); node.textContent = text; return node; },
  querySelector: () => null,
};
globalThis.window = { setTimeout, clearTimeout, matchMedia: () => ({ matches: true }) };

const { createCheckTree } = await load('ui/panel/tree/index.ts', 'tree-reconcile');
const { setLangPref } = await load('ui/i18n.ts', 'tree-reconcile-i18n');
setLangPref('zh');

after(() => {
  delete globalThis.document;
  delete globalThis.window;
});

test('条目跨组移动后，新行的勾选、取消与锁定仍与选择集一致', () => {
  let locked = false;
  const tree = createCheckTree({ locked: () => locked ? 'locked' : false });
  const original = { addr: 'ls:shared', kind: 'ls', group: 'other/source', label: 'shared', bytes: 1 };
  const moved = { ...original, group: 'moddata/Target' };
  tree.setItems([original]);
  const before = descendants(tree.el).find(node => node.dataset.advbkLeaf === original.addr);
  before.checked = true;
  before.change();
  assert.deepEqual([...tree.selection()], [original.addr]);

  tree.setItems([moved]);
  const after = descendants(tree.el).find(node => node.dataset.advbkLeaf === original.addr);
  assert.notEqual(after, before);
  assert.equal(after.checked, true, '旧节点注销后新节点仍参与同步');

  after.checked = false;
  after.change();
  assert.equal(tree.selection().size, 0);
  after.checked = true;
  after.change();
  assert.equal(tree.selection().size, 1);

  locked = true;
  tree.relock();
  assert.equal(after.disabled, true);
  assert.equal(after.checked, false);
  assert.equal(tree.selection().size, 0);
});

test('手动槽重扫保留页与展开状态，并按新标题、地址和选择集对账', () => {
  const tree = createCheckTree();
  const save = slot => ({
    addr: `save:idb/${slot}`, kind: 'save', group: 'saves/manual', order: slot, label: `原始标题 ${slot}`,
  });
  const initial = Array.from({ length: 12 }, (_, i) => save(i + 1));
  const locate = predicate => descendants(tree.el).find(predicate);
  const leaf = slot => locate(node => node.dataset.advbkLeaf === save(slot).addr);
  const row = slot => locate(node => node.dataset.addr === save(slot).addr);
  const pager = () => locate(node => node.className === 'advbk-pagination');
  const visible = () => descendants(tree.el).flatMap(node => node.dataset.advbkLeaf ? [node.dataset.advbkLeaf] : []);

  tree.clear();
  tree.addItems(initial.slice(0, 10));
  assert.equal(visible().length, 10, '不能等整轮扫描结束才挂行');
  assert.equal(pager(), undefined);
  tree.addItems(initial.slice(10));
  assert.deepEqual(visible(), initial.slice(0, 10).map(item => item.addr));
  tree.setItems(initial);
  const group = locate(node => node.dataset.advbkDisclosure === 'saves/manual');
  group.click();
  pager().children.at(-1).click();
  assert.deepEqual(visible(), ['save:idb/11', 'save:idb/12']);
  assert.match(row(11).textContent, /原始标题 11/);

  const unchanged = leaf(12);
  unchanged.checked = false;
  unchanged.change();
  assert.equal(tree.preset(), 'custom');
  tree.refresh();
  const renamed = [...initial.slice(0, 10), { ...initial[10], label: '重扫后标题' }, initial[11]];
  tree.setItems(renamed);
  assert.match(row(11).textContent, /重扫后标题/);
  assert.equal(leaf(12), unchanged, '未变化的同页行原地保留');
  assert.equal(group.attributes['aria-expanded'], 'true');

  const nav = pager();
  nav.children[1].click();
  const jump = nav.children[1];
  jump.value = '999';
  jump.dispatch('keydown', { key: 'Enter', preventDefault() {} });
  assert.notEqual(nav, pager(), '输入越界但当前页不变，也要退出编辑');
  assert.equal(pager().children[1].tagName, 'span');

  tree.refresh();
  tree.setItems([...renamed.slice(0, 11), save(13)]);
  assert.deepEqual(visible(), ['save:idb/11', 'save:idb/13']);
  assert.match(row(13).textContent, /原始标题 13/);
  assert.equal(leaf(13).checked, false, '自定义档不自动选中新槽');
  leaf(13).checked = true;
  leaf(13).change();
  assert.equal(tree.selection().has('save:idb/13'), true);
  assert.equal(tree.selection().has('save:idb/12'), false);
  assert.equal(group.attributes['aria-expanded'], 'true');

  tree.setItems(renamed.slice(0, 10));
  assert.equal(pager(), undefined);
  assert.deepEqual(visible(), initial.slice(0, 10).map(item => item.addr));
});

test('同页两棵树使用独立的折叠目标', () => {
  const ids = [];
  for (let i = 0; i < 2; i++) {
    const tree = createCheckTree();
    tree.setItems([{ addr: 'ls:key', kind: 'ls', group: 'settings', bytes: 3 }]);
    const nodes = descendants(tree.el);
    const targets = nodes.map(node => node.attributes['aria-controls']).filter(Boolean);
    assert.ok(targets.length);
    for (const id of targets) assert.ok(nodes.some(node => node.id === id));
    ids.push(...targets);
  }
  assert.equal(new Set(ids).size, ids.length);
});
