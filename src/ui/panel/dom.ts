import { escapeHtml } from '../../core/html';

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
  const jquery = window.jQuery;
  const hasPlugin = typeof jquery?.fn?.tooltip === 'function';
  const tip = document.createElement(hasPlugin ? 'span' : 'mouse');
  tip.className = `advbk-option-help linkBlue ${hasPlugin ? 'tooltip-anchor' : 'tooltip'}`;
  tip.textContent = '(?)';
  const lines = description.split('\n');
  if (hasPlugin) {
    // 旧版插件只为显式注册的元素绑定悬停事件。
    const message = lines.map(escapeHtml).join('<br>');
    tip.setAttribute('tooltip', message);
    jquery(tip).tooltip({ message });
  } else {
    const content = dom('span');
    for (const [index, line] of lines.entries()) {
      if (index > 0) content.appendChild(dom('br'));
      content.appendChild(document.createTextNode(line));
    }
    tip.appendChild(content);
  }
  row.append(label, document.createTextNode('\u00A0'), tip);
  return row;
}
