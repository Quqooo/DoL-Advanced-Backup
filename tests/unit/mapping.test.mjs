import { load, check, eq } from '../support/unit.mjs';

const { badgeFor, matchOf, ownerOf, ownersOf, register, list, resetExternal, validateEntry, selfEntry, byMod, mappingForPack, entriesOfMods, prefix, matches, matchesRule } =
  await load('core/mapping/index.ts', 'mapping');
const { modMatches, readBootMeta } = await load('core/bootmeta.ts', 'bootmeta');
const { zipBytes } = await load('pack/zip.ts', 'zip');

resetExternal();

eq('内置：快捷键配置', ownerOf('key', 'dol-hotkeys:config')?.label, 'mapHotkeys');
eq('内置：前缀命中', ownerOf('key', 'maplebirch.npc.pet.1')?.label, 'mapMaplebirch');
eq('内置：前缀不匹配', ownerOf('key', 'maplebirchX'), null);
eq('内置：库名前缀', ownerOf('db', 'maplebirch')?.label, 'mapMaplebirch');
eq('内置：框架自身不带点的键', ownerOf('key', 'maplebirchFrameworkOptions')?.label, 'mapMaplebirch');
eq('内置：ModHub 键', ownerOf('key', 'modhub_market_rel_v2_123')?.label, 'ModHub');
eq('内置：ModHub 备份库', ownerOf('db', 'modhub_game_command_backups')?.label, 'ModHub');
eq('内置：ModHub 角标按用途拆', badgeFor('key', 'modhub_restore_points_v1'), 'badgeRestores');
eq('内置：枫桦云存档角标', badgeFor('key', 'maplebirch.cloudSave.panel'), 'badgeCloudSave');
eq('内置：枫桦通用角标回退', badgeFor('key', 'maplebirch.npc.fluids.decay'), 'badgeModuleData');

// 2026-10-29 按一个真实备份包补的八条
eq('内置：ModI18N 缓存库', ownerOf('db', 'i18n-cache')?.label, 'ModI18N');
eq('内置：Thalia 汉化缓存库仍归 ModI18N', ownerOf('db', 'DoL-Thalia-ModI18N')?.mod, 'ModI18N');
eq('内置：Thalia 汉化缓存角标', badgeFor('db', 'DoL-Thalia-ModI18N'), 'badgeTranslations');
eq('内置：枫桦CE 界面状态', badgeFor('key', 'mbCE_ui_state_v1'), 'badgeUiState');
eq('内置：枫桦CE 显示开关', badgeFor('key', 'mbCE_toggle_lock_v1'), 'badgeDisplay');
eq('内置：SmartPhone', ownerOf('key', 'phoneext')?.label, 'SmartPhone');
eq('内置：作弊拓展标签页配置', badgeFor('key', 'CheatExtended.TabConfig.v1'), 'badgeTabConfig');
eq('内置：原版优化的 opt 设置', badgeFor('key', 'opt'), 'badgeSettings');
eq('内置：原版优化字体键', badgeFor('key', 'DolOptimization_FontName'), 'badgeFonts');
eq('内置：原版优化字体库', ownerOf('db', 'DolOptimizationDB')?.label, 'mapOptimization');
eq('内置：美化修正教程键', badgeFor('key', 'BF_seen_v1'), 'badgeTutorial');
eq('内置：美化修正数据库', ownerOf('db', 'BeautyFixerDB')?.label, 'mapBeautyFixer');
eq('内置：任务助手维基缓存', badgeFor('key', 'dol-quest-assistant:wiki-cache:v1'), 'badgeWikiCache');
eq('内置：任务助手界面设置', badgeFor('key', 'dol-quest-assistant:show-launcher'), 'badgeUiSettings');
eq('内置：没装的模组不认领', ownerOf('key', 'SimpleCryptWrapper_PaperdollFramework_password'), null);
eq('内置：本模组设置', ownerOf('key', 'AdvancedBackup:settings')?.label, 'mapAdvbk');
eq('内置：本模组待删标记', ownerOf('key', 'AdvancedBackup:pendingDrop')?.label, 'mapAdvbk');
eq('内置：自定义 NPC 模型配置', badgeFor('key', 'NPCModel_cfg_v2'), 'badgeSettings');
eq('内置：自定义 NPC 模型图片库', ownerOf('db', 'NPCModelDB')?.label, 'mapNpcModel');
eq('内置：自定义 NPC 模型按别名认领', byMod('customNpcModel')?.label, 'mapNpcModel');
const npcOwners = ownersOf('db', 'NPCModelDB').map(entry => entry.mod);
check('内置：旧版自定义 NPC 模型仍匹配', npcOwners.some(name => modMatches(name, { name: 'v1-自定义npc模型', alias: ['customNpcModel'] })));
check('内置：V2.1 自定义 NPC 模型内层别名匹配', npcOwners.some(name => modMatches(name, { alias: ['npcm'] })));
check('内置：V2.1 自定义 NPC 模型外层名称匹配', npcOwners.some(name => modMatches(name, { name: 'V2.1-自定义npc模型' })));
eq('内置：灯台设置', badgeFor('key', 'MapleLantern.settings.v1'), 'badgeSettings');
eq('内置：灯台身份', ownerOf('key', 'MapleLantern.settings.v1')?.mod, 'MapleLantern');
eq('内置：灯台外观设置', badgeFor('key', 'MapleLanternDossier.settings.v1'), 'badgeAppearanceSettings');
eq('内置：灯台自定义图片库', badgeFor('db', 'MapleLanternDossier.assets.v1'), 'badgeCustomImages');
eq('内置：灯台自定义图片库归属', ownerOf('db', 'MapleLanternDossier.assets.v1')?.mod, 'MapleLantern');
eq('内置：灯台不认领无关缓存', ownerOf('key', 'MapleLantern.cache'), null);
eq('内置：联机扩展账号前缀', badgeFor('key', 'dolonline_server'), 'badgeAccount');
eq('内置：联机扩展密码键', badgeFor('key', 'dolon_pass'), 'badgeAccount');
eq('内置：联机扩展身份', ownerOf('key', 'dolonline_token')?.mod, 'DoL 联机&地下城');
eq('内置：联机扩展界面状态', badgeFor('key', 'dolon_panel_pos'), 'badgeUiState');
eq('内置：联机扩展世界存档', badgeFor('key', 'dolon_mybackup'), 'badgeWorldSave');
eq('内置：联机扩展交易序号', badgeFor('key', 'dolon_tradeseq'), 'badgeTradeSeq');
eq('内置：联机扩展引导标记', badgeFor('key', 'dolon_onboarded'), 'badgeTutorial');
eq('内置：联机扩展兜底角标', badgeFor('key', 'dolon_time_sync'), 'badgeOnlineState');
eq('内置：联机扩展不认领游戏本体主题', ownerOf('key', 'dolTheme'), null);
eq('未命中返回 null', ownerOf('key', 'nothing-here'), null);
eq('按身份取条目', byMod('AdvancedBackup')?.label, 'mapAdvbk');
eq('身份不存在返回 undefined', byMod('没有这条'), undefined);
eq('本模组按 boot.json name 认自己', selfEntry()?.mod, 'AdvancedBackup');
eq('内置：分组身份是模组名', ownerOf('key', 'dol-hotkeys:config')?.mod, 'DoL Hotkeys');
eq('内置：身份可反查显示键', byMod('DoL Hotkeys')?.label, 'mapHotkeys');
eq('内置：没有词条的条目直接写原文', byMod('ModHub')?.label, 'ModHub');
eq('内置：专有名词直接写原文', ownerOf('db', 'i18n-cache')?.label, 'ModI18N');

// 键名拼错时界面会直接显示键本身：这两个检查把内置表的键都过一遍词条
const { tText } = await load('ui/i18n.ts', 'i18n-words');
const builtin = list().filter(entry => entry.source === 'builtin');
eq(
  '内置表的词条键都查得到文案',
  ['mapAdvbk', 'mapHotkeys', 'mapMaplebirch', 'mapMaplebirchCe', 'mapCheatExtended', 'mapOptimization', 'mapBeautyFixer', 'mapQuestAssistant', 'mapMapleLantern']
    .map(key => tText(key)),
  ['高级备份', '通用快捷键', '枫桦框架', '枫桦CE', '作弊拓展', '原版优化', '美化修正', '任务助手', '灯台'],
);
const badges = builtin
  .flatMap(entry => [entry.keys, entry.sessionKeys, entry.dbs])
  .filter(Boolean)
  .flat()
  .map(rule => (typeof rule === 'string' ? '' : rule.badge ?? ''))
  .filter(Boolean);
eq('内置表的角标都查得到词条', badges.filter(badge => tText(badge) === badge), []);

check('prefix 命中整串', matches(prefix('a.b'), 'a.b.c'));
check('prefix 不命中相似前缀', !matches(prefix('a.b'), 'axb'));
eq('字符串按全等', matches('k', 'k') && !matches('k', 'k2'), true);
eq('带 g 的正则不会漏匹配', [matches(/x/g, 'x'), matches(/x/g, 'x')], [true, true]);

check('合法条目通过校验', validateEntry({ mod: 'X', label: 'X', keys: ['k'] }) === null);
check('双语 label 通过校验', validateEntry({ mod: 'X', label: { zh: '甲', en: 'A' }, keys: ['k'] }) === null);
check('双语 label 缺一边被拒', validateEntry({ mod: 'X', label: { zh: '甲' }, keys: ['k'] }) === 'label');
check('空 label 被拒', validateEntry({ mod: 'X', label: '', keys: ['k'] }) === 'label');

// 显示文案：内置写词条键，外部写原文或 { zh, en }
const { mappingLabel } = await load('ui/label.ts', 'label-text');
eq('内置键解析为文案', mappingLabel('mapAdvbk', 'builtin'), '高级备份');
eq('内置键查不到时显示键本身', mappingLabel('mapUnknown', 'builtin'), 'mapUnknown');
eq('外部单值直接显示', mappingLabel('我的模组', 'external'), '我的模组');
eq(
  '双语按界面语言取一条',
  [mappingLabel({ zh: '甲', en: 'A' }, 'external'), mappingLabel({ zh: '甲', en: 'A' }, 'external', 'en')],
  ['甲', 'A'],
);
check('缺 label 被拒', validateEntry({ mod: 'X', keys: ['k'] }) === 'label');
check('空 keys 被拒', validateEntry({ mod: 'X', label: 'X', keys: [] }) === 'rules');
check('缺 mod 被拒', validateEntry({ label: 'X', keys: ['k'] }) === 'mod');
check('mod 用正则被拒', validateEntry({ mod: /x/i, label: 'X', keys: ['k'] }) === 'mod');
check('没有任何通道被拒', validateEntry({ mod: 'X', label: 'X' }) === 'empty');

check('非法条目注册返回 false', register({ mod: 'X', keys: ['k'] }) === false);
check('合法条目注册返回 true', register({ mod: 'X', label: 'X', keys: ['dol-hotkeys:config'] }) === true);
eq('外部优先于内置', ownerOf('key', 'dol-hotkeys:config')?.label, 'X');

check('同 mod 覆盖内置', register({ mod: 'DoL Hotkeys', label: '通用快捷键', keys: ['dol-hotkeys:config'] }));
const hotkeys = list().filter(entry => entry.mod === 'DoL Hotkeys');
eq('同 mod 只保留一条', hotkeys.length, 1);
eq('同 mod 来源为外部', hotkeys[0]?.source, 'external');

register([{ mod: 'A', label: 'A', keys: ['a'] }, { mod: 'B', label: 'B', dbs: ['b'] }]);
eq('批量注册', [ownerOf('key', 'a')?.label, ownerOf('db', 'b')?.label], ['A', 'B']);

register({ mod: 'X', label: 'X', keys: ['other'] });
eq('同 mod 外部后注册覆盖', list().find(entry => entry.mod === 'X')?.keys, ['other']);

// 角标：只影响显示，不影响归属
eq('内置角标：设置', badgeFor('key', 'AdvancedBackup:settings'), 'badgeSettings');
eq('内置角标：快照库', badgeFor('db', 'AdvancedBackup'), 'badgeSnapshot');
eq('规则没写角标就是空串', badgeFor('key', 'dol-hotkeys:config'), '');
eq('未命中没有角标', badgeFor('key', 'nothing-here'), '');

register({
  mod: 'T',
  label: 'T',
  keys: ['t.a', { match: 't.b', badge: 'A' }, { match: /^t\./, badge: 'B' }],
});
eq('裸 pattern 与带角标规则都能归属', [ownerOf('key', 't.a')?.label, ownerOf('key', 't.b')?.label], ['T', 'T']);
eq('首条命中取角标', badgeFor('key', 't.b'), 'A');
eq('前缀规则也给角标', badgeFor('key', 't.c'), 'B');
eq('同一数组里前一条没写角标就不打', badgeFor('key', 't.a'), '');
eq('matchOf 同时给条目与规则', matchOf('key', 't.b')?.rule, { match: 't.b', badge: 'A' });

check('角标超长被拒', validateEntry({ mod: 'X', label: 'X', keys: [{ match: 'k', badge: 'x'.repeat(25) }] }) === 'rules');
check('角标非字符串被拒', validateEntry({ mod: 'X', label: 'X', keys: [{ match: 'k', badge: 1 }] }) === 'rules');
check('规则缺 match 被拒', validateEntry({ mod: 'X', label: 'X', keys: [{ badge: 'A' }] }) === 'rules');
check('角标可省略', validateEntry({ mod: 'X', label: 'X', keys: [{ match: 'k' }] }) === null);
check('词条键长度的角标通过校验', validateEntry({ mod: 'X', label: 'X', keys: [{ match: 'k', badge: 'badgeTranslations' }] }) === null);
check(
  '同数组里重复的字符串规则被拒',
  validateEntry({ mod: 'X', label: 'X', keys: ['k', { match: 'k', badge: 'A' }] }) === 'rules',
);
check('同一个值写两种 pattern 不算重复', validateEntry({ mod: 'X', label: 'X', keys: ['k', prefix('k')] }) === null);

// 包内映射：三层优先级 包 > 第三方 > 内置，同 mod 整条覆盖
resetExternal();
const packed = [{ mod: 'DoL Hotkeys', label: '包内名', keys: ['packed-hotkeys'] }];
const builtinView = mappingForPack(packed);
eq('包内同 mod 整条覆盖内置规则', matchOf('key', 'dol-hotkeys:config', builtinView), null);
eq('本机仍使用内置规则', ownerOf('key', 'dol-hotkeys:config')?.label, 'mapHotkeys');
register({ mod: 'DoL Hotkeys', label: '外部名', keys: ['packed-hotkeys'] });
const externalView = mappingForPack(packed);
eq('包内映射优先于第三方', matchOf('key', 'packed-hotkeys', externalView)?.entry.label, '包内名');
eq('本机仍使用外部规则', ownerOf('key', 'packed-hotkeys')?.label, '外部名');
eq('外部注册不改既有包上下文', byMod('DoL Hotkeys', builtinView)?.source, 'pack');
resetExternal();
eq('重置后回到内置', ownerOf('key', 'dol-hotkeys:config')?.label, 'mapHotkeys');

// 包内映射的读写：规则里的 RegExp 要能往返
const { packMappingOf, readPackMapping } = await load('core/mapping/pack.ts', 'mapping-pack');
const builtinEntries = list().filter(entry => entry.source === 'builtin');
const roundTrip = readPackMapping(packMappingOf(builtinEntries));
eq('包内映射能往返', roundTrip.map(entry => entry.mod).sort(), builtinEntries.map(entry => entry.mod).sort());
const mapleEntry = roundTrip.find(entry => entry.mod === 'maplebirch');
check('前缀规则往返成正则', mapleEntry?.keys?.[0]?.match instanceof RegExp);
check('还原后的规则仍能命中', Boolean(mapleEntry?.keys?.some(rule => matchesRule(rule, 'maplebirch.npc.pet'))));
const hotkeysEntry = roundTrip.find(entry => entry.mod === 'DoL Hotkeys');
eq('字符串规则原样保留', hotkeysEntry?.keys, ['dol-hotkeys:config']);
eq(
  '坏条目被丢弃',
  readPackMapping({ format: 1, entries: [{ mod: 'X' }, { mod: 'Y', label: 'y', keys: [{ match: { re: '(' } }] }] }),
  [],
);
eq('按身份批量取条目', entriesOfMods(['maplebirch', '没有这条']).map(entry => entry.mod), ['maplebirch']);
eq('重置后外部条目消失', list().length, builtinEntries.length);

// 别名是改名后的兼容措施：name 与 alias 都参与匹配
const aliasMeta = { name: 'New Name', alias: ['Old Name'] };
check('名字命中', modMatches('New Name', aliasMeta));
check('别名命中也算同一个模组', modMatches('Old Name', aliasMeta));
check('名字与别名都不中时不匹配', !modMatches('Other', aliasMeta));
check('没有元信息不匹配', !modMatches('x', null));

const encoder = new TextEncoder();
const bootZip = zipBytes([
  {
    name: 'boot.json',
    data: encoder.encode(JSON.stringify({ name: 'New Name', version: '2.0.0', alias: ['Old Name'], nickName: { cn: '新名' } })),
    method: 0,
  },
]);
const meta = await readBootMeta(bootZip);
eq('boot.json 读出 name 与 alias', [meta?.name, meta?.alias], ['New Name', ['Old Name']]);
check('读出的 alias 参与匹配', modMatches('Old Name', meta));

const { zipSync } = await import('fflate');
const compressedBoot = zipSync({ 'boot.json': encoder.encode('{"name":"Fallback","version":"1.2.3"}') }, { level: 6 });
const nativeDecompression = globalThis.DecompressionStream;
globalThis.DecompressionStream = undefined;
try {
  eq('无原生解压也能读出压缩 boot.json', await readBootMeta(compressedBoot), { name: 'Fallback', version: '1.2.3' });
} finally {
  globalThis.DecompressionStream = nativeDecompression;
}

// 社区包常见尾逗号：ModLoader 用 JSON5 能读，我们也要读得出 name/version
const looseZip = zipBytes([
  { name: 'boot.json', data: encoder.encode('{"name":"Loose","version":"2.1.0","scriptFileList":["a.js",],}'), method: 0 },
]);
const looseMeta = await readBootMeta(looseZip);
eq('尾逗号的 boot.json 也读得出', [looseMeta?.name, looseMeta?.version], ['Loose', '2.1.0']);

const badAlias = zipBytes([{ name: 'boot.json', data: encoder.encode('{"name":"N","alias":"Old"}'), method: 0 }]);
eq('alias 不是数组时忽略', (await readBootMeta(badAlias))?.alias, undefined);

/* ---------- 一库多模组：判「还有没有别人在用」不能只看第一条 ---------- */

resetExternal();
eq('未命中时没有任何归属', ownersOf('db', 'shared-db'), []);
eq('未命中的库 ownerOf 也是空', ownerOf('db', 'shared-db'), null);

// 前缀规则与全等规则同时命中同一个库名：两条都要交出来，否则会误判成「无主」
register([
  { mod: 'PrefixMod', label: 'PrefixMod', dbs: [/^shared-/] },
  { mod: 'ExactMod', label: 'ExactMod', dbs: ['shared-db'] },
]);
eq('一库两模组全部命中', ownersOf('db', 'shared-db').map(entry => entry.mod), ['PrefixMod', 'ExactMod']);
eq('ownerOf 仍只给第一条', ownerOf('db', 'shared-db')?.mod, 'PrefixMod');
eq('通道分开算：键通道没有这条规则', ownersOf('key', 'shared-db'), []);

// 跨层同 mod 只出一条：外部条目整条覆盖内置，内置那条不再参与求值
register({ mod: 'DoL Hotkeys', label: '外部快捷键', dbs: ['shared-db'] });
eq(
  '跨层同 mod 只出一条',
  ownersOf('db', 'shared-db').filter(entry => entry.mod === 'DoL Hotkeys').length,
  1,
);
eq(
  '同 mod 取外部那一层',
  ownersOf('db', 'shared-db').find(entry => entry.mod === 'DoL Hotkeys')?.source,
  'external',
);
resetExternal();
eq('重置后回到内置表', ownersOf('db', 'shared-db'), []);
