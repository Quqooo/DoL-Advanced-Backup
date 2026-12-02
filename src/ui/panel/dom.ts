export { escapeHtml } from '../../core/html';

export function dom<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className = '',
  text = '',
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text) node.textContent = text;
  return node;
}

export function optionWithTip(input: HTMLInputElement, text: string, description: string): HTMLDivElement {
  const row = dom('div', 'advbk-option advbk-option-tip');
  const label = dom('label', 'advbk-check');
  label.append(input, dom('span', '', text));
  // 说明位于 label 外，点击说明不会改变勾选状态。
  const tip = dom('span', 'tooltip-anchor linkBlue', '(?)');
  tip.setAttribute('tooltip', description);
  row.append(label, document.createTextNode('\u00A0'), tip);
  return row;
}
