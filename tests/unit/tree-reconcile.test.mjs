// 树的增量对账：跨组移动后，旧节点不能注销同地址的新节点
import assert from 'node:assert/strict';
import test, { after } from 'node:test';
import { load } from '../support/unit.mjs';

class ClassList {
  constructor(owner) { this.owner = owner; this.values = new Set(); }
  add(...names) { for (const name of names) this.values.add(name); this.sync(); }
  remove(...names) { for (const name of names) this.values.delete(name); this.sync(); }
  toggle(name, force) {
    const add = force === undefined ? !this.values.has(name) : force;
    if (add) this.values.add(name); else this.values.delete(name);
    this.sync();
  }
  contains(name) { return this.values.has(name); }
  sync() {
    this.owner.className = [...this.owner.className.split(/\s+/).filter(name => name && !name.startsWith('advbk-row-locked')), ...this.values].join(' ');
  }
}
class Element {
  constructor(tag) {
    this.tagName = tag;
    this.children = [];
    this.dataset = {};
    this.attributes = {};
    this.listeners = new Map();
    this.className = '';
    this.classList = new ClassList(this);
    this.ownText = '';
    this.parent = null;
    this.checked = false;
    this.disabled = false;
    this.hidden = false;
    this.style = {};
  }
  get textContent() { return this.ownText + this.children.map(child => child.textContent).join(''); }
  set textContent(value) { this.replaceChildren(); this.ownText = String(value); }
  get firstChild() { return this.children[0] ?? null; }
  get nextSibling() {
    if (!this.parent) return null;
    return this.parent.children[this.parent.children.indexOf(this) + 1] ?? null;
  }
  append(...children) { for (const child of children) this.appendChild(child); }
  appendChild(child) { child.remove(); child.parent = this; this.children.push(child); return child; }
  insertBefore(child, anchor) {
    child.remove();
    child.parent = this;
    const index = anchor ? this.children.indexOf(anchor) : this.children.length;
    this.children.splice(index < 0 ? this.children.length : index, 0, child);
    return child;
  }
  replaceChildren(...children) {
    for (const child of this.children) child.parent = null;
    this.children = [];
    this.ownText = '';
    this.append(...children);
  }
  replaceWith(other) {
    if (!this.parent) return;
    const parent = this.parent;
    const index = parent.children.indexOf(this);
    this.remove();
    parent.insertBefore(other, parent.children[index] ?? null);
  }
  remove() {
    if (this.parent) this.parent.children = this.parent.children.filter(child => child !== this);
    this.parent = null;
  }
  setAttribute(name, value) { this.attributes[name] = String(value); }
  addEventListener(name, listener) { this.listeners.set(name, listener); }
  change() { this.listeners.get('change')?.(); }
  click() { if (!this.disabled) this.listeners.get('click')?.(); }
  focus() {}
  select() {}
  hasAttribute(name) { return Object.hasOwn(this.attributes, name); }
  removeAttribute(name) { delete this.attributes[name]; }
}
const descendants = node => [node, ...node.children.flatMap(descendants)];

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
  jump.listeners.get('keydown')({ key: 'Enter', preventDefault() {} });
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
