// 面板单测共用的最小节点模型，布局和宿主事件由实机测试覆盖。
class ClassList {
  constructor(owner) { this.owner = owner; }
  get values() { return new Set(this.owner.className.split(/\s+/).filter(Boolean)); }
  add(...names) { const values = this.values; names.forEach(name => values.add(name)); this.sync(values); }
  remove(...names) { const values = this.values; names.forEach(name => values.delete(name)); this.sync(values); }
  toggle(name, force = !this.contains(name)) {
    if (force) this.add(name);
    else this.remove(name);
    return force;
  }
  contains(name) { return this.values.has(name); }
  sync(values) { this.owner.className = [...values].join(' '); }
}
export class Element {
  constructor(tag = 'div') {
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
    this.value = '';
    this.tabIndex = 0;
  }
  get textContent() { return this.ownText + this.children.map(child => child.textContent).join(''); }
  set textContent(value) { this.replaceChildren(); this.ownText = String(value); }
  get isConnected() { return this.tagName === 'body' || Boolean(this.parent?.isConnected); }
  get options() { return this.children.filter(node => node.tagName === 'option'); }
  get childElementCount() { return this.children.length; }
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
  addEventListener(name, listener) {
    const list = this.listeners.get(name) ?? [];
    list.push(listener);
    this.listeners.set(name, list);
  }
  dispatch(name, event = {}) {
    for (const listener of this.listeners.get(name) ?? []) listener(event);
  }
  change() { this.dispatch('change'); }
  click() { if (!this.disabled) this.dispatch('click'); }
  focus() { document.activeElement = this; }
  select() {}
  hasAttribute(name) { return Object.hasOwn(this.attributes, name); }
  removeAttribute(name) { delete this.attributes[name]; }
}
export const descendants = node => [node, ...node.children.flatMap(descendants)];
export const nodes = (root, match) => descendants(root).filter(match);
