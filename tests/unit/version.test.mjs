// 版本比较与恢复页的版本片段
import { load, check, eq } from '../support/unit.mjs';

const { compareVersion, modVersionParts } = await load('core/version.ts', 'version');

const text = parts => parts.map(part => part.text).join('');
const tones = parts => parts.map(part => part.tone ?? '-');

eq('比较：相同', compareVersion('1.0.0', '1.0.0'), 0);
eq('比较：按数字段', compareVersion('1.2.10', '1.2.9'), 1);
eq('比较：缺段补零', compareVersion('1.0', '1.0.0'), 0);
eq('比较：非数字段按零', compareVersion('1.0.0-beta', '1.0.0'), 0);
eq('比较：左旧', compareVersion('0.9.9', '1.0.0'), -1);

// 导出页没有对照，只显示包内版本
eq('导出页：只显示包内版本', text(modVersionParts('1.0.0', undefined)), 'v1.0.0');
eq('导出页：没有版本就不显示', text(modVersionParts(undefined, undefined)), '');

// 恢复页七种情况
eq('1 未安装：包内版本显绿', [text(modVersionParts('1.0.0', null)), tones(modVersionParts('1.0.0', null))], ['v1.0.0', ['up']]);
eq(
  '2 已装更旧：箭头指向包内，包内显绿',
  [text(modVersionParts('1.1.0', { version: '1.0.0' })), tones(modVersionParts('1.1.0', { version: '1.0.0' }))],
  ['v1.0.0 → v1.1.0', ['-', '-', 'up']],
);
eq(
  '3 已装更新：箭头指向包内，包内显红',
  [text(modVersionParts('1.0.0', { version: '1.1.0' })), tones(modVersionParts('1.0.0', { version: '1.1.0' }))],
  ['v1.1.0 → v1.0.0', ['-', '-', 'down']],
);
eq('4 两边都没版本：不显示', modVersionParts(undefined, {}), []);
eq(
  '5 包内没版本：右侧 None 显红',
  [text(modVersionParts(undefined, { version: '1.0.0' })), tones(modVersionParts(undefined, { version: '1.0.0' }))],
  ['v1.0.0 → None', ['-', '-', 'down']],
);
eq(
  '6 已装没版本：包内版本显绿',
  [text(modVersionParts('1.0.0', {})), tones(modVersionParts('1.0.0', {}))],
  ['None → v1.0.0', ['-', '-', 'up']],
);
eq(
  '7 版本相同：只显示一个，不带箭头',
  [text(modVersionParts('1.0.0', { version: '1.0.0' })), tones(modVersionParts('1.0.0', { version: '1.0.0' }))],
  ['v1.0.0', ['-']],
);
eq('写法不同但同版本（1.0 与 1.0.0）也算相同', text(modVersionParts('1.0', { version: '1.0.0' })), 'v1.0');

check('片段里不会出现空文本', modVersionParts('1.0.0', { version: '1.0.0' }).every(part => part.text.length > 0));
