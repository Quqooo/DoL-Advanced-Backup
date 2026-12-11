import { item, load, check, eq } from '../support/unit.mjs';

const { enforceForced, softWarnings } = await load('ui/panel/tree/model.ts', 'deps');
const { compareVersion } = await load('core/version.ts', 'version-for-deps');

const items = [
  item('modlist:order', { group: 'mods/state', kind: 'mod-list' }),
  item('modlist:hidden', { group: 'mods/state', kind: 'mod-list' }),
  item('mod:a.mod.zip', { group: 'mods/external', kind: 'mod' }),
  item('ls:dol-hotkeys:config', { group: 'moddata/DoL Hotkeys', flags: { orphan: true } }),
  item('ls:maplebirch.npc.pet', { group: 'moddata/maplebirch' }),
  item('save:idb/1', { group: 'saves', kind: 'save', flags: { delta: true } }),
  item('ls:junk', { group: 'other/example.test' }),
];

eq('勾隐藏列表会带上顺序', [...enforceForced(new Set(['modlist:hidden']), items)].sort(),
  ['modlist:hidden', 'modlist:order']);
eq('只勾顺序不会反向带隐藏列表', [...enforceForced(new Set(['modlist:order']), items)], ['modlist:order']);
eq('包内没有顺序条目时补不上', [...enforceForced(new Set(['modlist:hidden']), [items[1]])], ['modlist:hidden']);

const warnings = softWarnings(
  new Set(['ls:dol-hotkeys:config', 'save:idb/1', 'ls:junk', 'ls:maplebirch.npc.pet']),
  items,
  { gameVersion: '0.5.0.5' },
);
eq('软依赖提示', warnings.map(entry => `${entry.code}:${entry.addr}`).sort(),
  ['delta-downgrade:save:idb/1', 'moddata-orphan:ls:dol-hotkeys:config']);

// 「其他」分类是正常内容：勾选未识别条目不应出现提示
eq('未识别条目不再提示', softWarnings(new Set(['ls:junk']), items, { gameVersion: '0.5.12.13' }), []);

eq('新版本不再提示 delta', softWarnings(new Set(['save:idb/1']), items, { gameVersion: '0.5.12.13' }).length, 0);
// 读不到版本号时不猜「低于下限」：否则每次都会误报
eq('读不到版本号时不提示 delta', softWarnings(new Set(['save:idb/1']), items, { gameVersion: '' }).length, 0);

const sideload = softWarnings(
  new Set(['mod:b.mod.zip', 'mod:inj.mod.zip']),
  [
    item('mod:b.mod.zip', { group: 'mods/remote', kind: 'mod', flags: { remote: true } }),
    item('mod:inj.mod.zip', { group: 'mods/injected', kind: 'mod', flags: { injected: true } }),
  ],
  { gameVersion: '0.5.12.13' },
);
eq('内置与远程模组提示安装为旁加载', sideload.map(entry => entry.code), ['sideload-mod', 'sideload-mod']);

// delta 下限只靠 compareVersion：同版本不提示、更低才提示
eq('版本比较：同版本', compareVersion('0.5.6.10', '0.5.6.10'), 0);
check('版本比较：更高', compareVersion('0.5.12.13', '0.5.6.10') > 0);
check('版本比较：更低', compareVersion('0.5.6.9', '0.5.6.10') < 0);
check('版本比较：段数不同', compareVersion('0.6', '0.5.6.10') > 0);
