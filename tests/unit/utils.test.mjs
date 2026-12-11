import { load, eq } from '../support/unit.mjs';

const { formatBytes, formatDateTime, formatTotal } = await load('core/format.ts', 'format');
const { DEFAULT_PREFS, PREFS_KEY, normalizePrefs } = await load('core/prefs.ts', 'prefs');
const { parseLooseJson } = await load('core/json.ts', 'json-loose');

eq('字节：0', formatBytes(0), '0 B');
eq('字节：1023', formatBytes(1023), '1023 B');
eq('字节：1536', formatBytes(1536), '1.5 KB');
eq('字节：兆', formatBytes(5 * 1024 * 1024), '5.0 MB');
eq('字节：缺失', formatBytes(undefined), '—');
eq('字节：负数', formatBytes(-1), '—');

const stamp = new Date(2026, 9, 27, 15, 4, 5).getTime();
eq('时间：本地格式到秒', formatDateTime(stamp), '2026-10-27 15:04:05');
eq('时间：缺失', formatDateTime(undefined), '');

eq('合计：全部已知', formatTotal([1024, 1024]), '2.0 KB');
eq('合计：有未知项写成下界', formatTotal([1024, undefined]), '≥ 1.0 KB');
eq('合计：全都未知', formatTotal([undefined, undefined]), '—');
eq('合计：空集合', formatTotal([]), '0 B');
eq('合计：零与未知要分开', formatTotal([0, undefined]), '≥ 0 B');
eq('合计：有估算值写成约等于', formatTotal([1024, 1024], true), '≈ 2.0 KB');
eq('合计：未知优先于估算', formatTotal([1024, undefined], true), '≥ 1.0 KB');

eq('偏好键名', PREFS_KEY, 'AdvancedBackup:settings');
eq('默认偏好', DEFAULT_PREFS, {
  compression: 'standard',
  skipCompressed: true,
  selfRestore: true,
  modpackWrap: false,
  restoreMode: 'merge',
  autoSnapshot: true,
  keepSelf: true,
  lang: 'auto',
});

eq('空值回落默认', normalizePrefs(null), DEFAULT_PREFS);
eq('逐字段回落', normalizePrefs({ compression: 'turbo', skipCompressed: false, restoreMode: 'clean' }), {
  ...DEFAULT_PREFS,
  skipCompressed: false,
  restoreMode: 'clean',
});
eq('合法值保留', normalizePrefs({
  compression: 'zstd',
  skipCompressed: false,
  selfRestore: false,
  modpackWrap: true,
  restoreMode: 'missing',
  autoSnapshot: false,
  keepSelf: false,
  lang: 'en',
}), {
  compression: 'zstd',
  skipCompressed: false,
  selfRestore: false,
  modpackWrap: true,
  restoreMode: 'missing',
  autoSnapshot: false,
  keepSelf: false,
  lang: 'en',
});
eq('四种恢复模式都认得', ['merge', 'missing', 'overwrite', 'clean'].map(mode => normalizePrefs({ restoreMode: mode }).restoreMode), [
  'merge',
  'missing',
  'overwrite',
  'clean',
]);

// 语言偏好：强制的那一种直接盖过页面文本判定，`auto` 交回给判定
const { setLangPref, currentLang, t } = await load('ui/i18n.ts', 'i18n-lang');
eq('没有偏好时跟随页面文本', currentLang(), 'zh');
setLangPref('en');
eq('偏好强制英文', t().tabExport, 'Backup');
setLangPref('auto');
eq('切回自动后跟随页面文本', currentLang(), 'zh');

// boot.json 的宽松解析：ModLoader 用 JSON5，社区包常见尾逗号与注释
eq('严格 JSON 照常', parseLooseJson('{"name":"A","n":1}'), { name: 'A', n: 1 });
eq('数组尾逗号', parseLooseJson('{"a":["x",]}'), { a: ['x'] });
eq('对象尾逗号', parseLooseJson('{"a":1,}'), { a: 1 });
eq('行注释与块注释', parseLooseJson('{// 说明' + '\n' + '"a":1 /* 尾注 */ }'), { a: 1 });
// 字符串里的逗号与括号不动
eq('字符串里的逗号与括号不动', parseLooseJson('{"a":",]}","b":"/*x*/"}'), { a: ',]}', b: '/*x*/' });
// 上面那条是合法 JSON，走严格分支；带尾逗号才会进宽松分支，此时字符串里的 ,] 同样不能动
eq('宽松分支：字符串里的 ,] 不动', parseLooseJson('{"a":",]",}'), { a: ',]' });
eq('宽松分支：字符串里的 ,} 不动', parseLooseJson('{"a":"x,}","b":2,}'), { a: 'x,}', b: 2 });
eq('宽松分支：注释后面的字符串照旧', parseLooseJson('// 说明\n{"a":",}","b":1}'), { a: ',}', b: 1 });
eq('宽松分支：嵌套数组尾逗号', parseLooseJson('{"a":[1,2,],}'), { a: [1, 2] });
// 转义引号里不能当成字符串结束，收尾的尾逗号照删
eq('字符串里的转义引号', parseLooseJson('{"a":"say \\"hi\\"",}'), { a: 'say "hi"' });
eq('不是 JSON 就返回 null', parseLooseJson('{oops'), null);
eq('单引号与无引号键不处理', parseLooseJson("{'a':1}"), null);
