// 对话框正文的转义：用户可控的快照名与模组名不能变成标签
import { load, check, eq } from '../support/unit.mjs';

const { escapeHtml: panelEscape } = await load('ui/panel/dom.ts', 'html-escape-panel');
const { escapeHtml: coreEscape } = await load('core/html.ts', 'html-escape-core');
const escapeHtml = panelEscape;

eq('转义标签尖括号', escapeHtml('<img onerror=alert(1)>'), '&lt;img onerror=alert(1)&gt;');
eq('转义双引号与单引号', escapeHtml('a"b\'c'), 'a&quot;b&#39;c');
eq('转义和号', escapeHtml('a & b'), 'a &amp; b');
eq('普通文本原样保留', escapeHtml('探针 1.0'), '探针 1.0');
eq('core 与 panel 共用转义实现', coreEscape('<x>'), panelEscape('<x>'));
check('转义后不含未闭合标签', !escapeHtml('<b>x</b>').includes('<'));
check('已转义的实体只转一次', escapeHtml('&lt;') === '&amp;lt;');

const { chooseDialog, confirmDialog, promptDialog } = await load('host/dialog.ts', 'html-dialog');
const { askSkipUnsupported } = await load('app/unsupported-choice.ts', 'html-unsupported-choice');
const handlers = new Map();
let markup = '';
class ElementStub {
  constructor(answer) { this.dataset = { advbkAnswer: answer, advbkDialog: markup.match(/data-advbk-dialog="(\d+)"/)?.[1] }; }
  closest() { return this; }
}
globalThis.HTMLElement = ElementStub;
globalThis.document = {
  addEventListener: (name, fn) => handlers.set(name, fn),
  removeEventListener: name => handlers.delete(name),
  querySelector: () => null,
};
globalThis.window = { Dialog: {
  setup() { return null; },
  body(html) { markup = html; },
  open() {},
  close() {},
} };
const answer = value => handlers.get('click')({ target: new ElementStub(value) });
const hostile = '<img src=x onerror="probe()">&\'';
const escaped = coreEscape(hostile);
let pending = chooseDialog({ body: '<p>正文</p>', choices: [{ value: hostile, label: hostile }], cancelLabel: hostile });
check('choice label 与取消 label 转义', markup.includes(`>${escaped}</button>`) && !markup.includes(hostile));
check('choice value 属性转义', markup.includes(`data-advbk-answer="${escaped}"`));
check('调用方提供的正文 HTML 保留', markup.startsWith('<p>正文</p>'));
answer(hostile);
eq('选择结果保持原文本', await pending, hostile);
pending = confirmDialog({ body: '', okLabel: hostile, cancelLabel: hostile });
check('confirm 两个按钮 label 转义', !markup.includes(hostile) && markup.includes(escaped));
answer('ok');
eq('confirm 确认逻辑不变', await pending, true);
pending = promptDialog({ body: '', value: hostile, placeholder: hostile, okLabel: hostile, cancelLabel: hostile });
check('prompt label 与输入属性转义', !markup.includes(hostile) && markup.includes(`value="${escaped}"`) && markup.includes(`placeholder="${escaped}"`));
answer('');
eq('prompt 取消逻辑不变', await pending, null);
pending = askSkipUnsupported({ id: 'unsupportedValue', params: [hostile, `/data/${hostile}`] });
check('快照正文动态类型独立转义', markup.includes(escaped) && !markup.includes(hostile));
check('快照正文动态路径独立转义', markup.includes(`/data/${escaped}`));
answer('skip');
eq('快照跳过选择仍生效', await pending, true);

pending = askSkipUnsupported({ id: 'unsupportedValue', params: [hostile, `/data/${hostile}`] }, 'export');
check('导出正文动态类型独立转义', markup.includes(escaped) && !markup.includes(hostile));
check('导出正文使用导出文案', markup.includes('Abort Export') || markup.includes('中止本次导出'));
answer('skip');
eq('导出跳过选择仍生效', await pending, true);
eq('不相关错误不打开询问', await askSkipUnsupported(new Error('普通错误')), false);
eq('对话框结束后清理监听', handlers.size, 0);
document.querySelector = () => ({ value: '  ', focus() {} });
const earlier = confirmDialog({ body: hostile, okLabel: 'ok', cancelLabel: 'cancel' });
check('调用方标签不能注入按钮或图片', !markup.includes('<img'));
const stale = new ElementStub('ok');
pending = promptDialog({ body: '', okLabel: 'ok', cancelLabel: 'cancel' });
eq('新弹窗取消上一份确认', await earlier, false);
handlers.get('click')({ target: stale });
check('旧弹窗点击不结算新弹窗', handlers.has('click'));
answer('ok');
eq('清空名称与取消不同', await pending, '');
window.Dialog.open = () => { throw new Error('setup failed'); };
await confirmDialog({ body: '', okLabel: 'ok', cancelLabel: 'cancel' }).catch(() => {});
eq('打开失败也移除监听', handlers.size, 0);
delete globalThis.window;
delete globalThis.document;
delete globalThis.HTMLElement;
