// 条目地址：转义、构造、解析与分组路径
import { load, check, eq } from '../support/unit.mjs';

const address = await load('core/address.ts', 'address');
const { escapePart, unescapePart, parseAddr, schemeOf, nameOfAddr } = address;
const {
  lsAddr, ssAddr, idbAddr, modAddr, saveAddr,
  LEGACY_SAVE_ADDR, MOD_ORDER_ADDR, MOD_HIDDEN_ADDR,
} = address;
const { ITEM_KINDS, ITEM_KIND_BY_ID, kindOfAddr, categoryOfGroup } = await load('core/item.ts', 'item');

eq('本地键地址', lsAddr('AdvancedBackup:settings'), 'ls:AdvancedBackup%3Asettings');
eq('会话键地址', ssAddr('advbkProbeKey'), 'ss:advbkProbeKey');
eq('整库地址', idbAddr('maplebirch'), 'idb:maplebirch');
eq('模组包地址', modAddr('DoL Hotkeys.mod.zip'), 'mod:DoL Hotkeys.mod.zip');
eq('存档槽地址', saveAddr(0), 'save:idb/0');
eq('旧式存档地址', LEGACY_SAVE_ADDR, 'save:legacy');
eq('模组列表地址', [MOD_ORDER_ADDR, MOD_HIDDEN_ADDR], ['modlist:order', 'modlist:hidden']);

const roundTrip = (addr, want) => eq(`解析 ${addr}`, parseAddr(addr), want);
roundTrip('ls:AdvancedBackup%3Asettings', { scheme: 'ls', name: 'AdvancedBackup:settings' });
roundTrip('idb:maplebirch', { scheme: 'idb', name: 'maplebirch' });
roundTrip('save:idb/12', { scheme: 'save', engine: 'idb', slot: 12 });
roundTrip('save:legacy', { scheme: 'save', engine: 'legacy' });
roundTrip('modlist:hidden', { scheme: 'modlist', list: 'hidden' });
roundTrip('ls:', { scheme: 'ls', name: '' });

// 中文与普通符号原样保留，只有分隔符被转义：地址仍然可读
eq('中文键不做转义', lsAddr('天气'), 'ls:天气');
eq('中文地址可解析', parseAddr(lsAddr('天气')), { scheme: 'ls', name: '天气' });
eq('斜杠被转义', lsAddr('a/b'), 'ls:a%2Fb');
eq('at 与井号被转义', lsAddr('a@b#c'), 'ls:a%40b%23c');
eq('反斜杠被转义', lsAddr('a\\b'), 'ls:a%5Cb');
eq('百分号被转义', lsAddr('100%'), 'ls:100%25');
eq('换行被转义', lsAddr('a\nb'), 'ls:a%0Ab');
eq('代理对原样保留', parseAddr(lsAddr('a😀b')), { scheme: 'ls', name: 'a😀b' });
eq('转义可逆', [unescapePart(escapePart('a:b/c@d#e%f\\g')), unescapePart(escapePart('天气/温度'))],
  ['a:b/c@d#e%f\\g', '天气/温度']);

eq('空串地址不可解析', parseAddr(''), null);
eq('缺冒号不可解析', parseAddr('lsAdvancedBackup'), null);
eq('未知方案不可解析', parseAddr('xx:y'), null);
eq('槽号必须是数字', parseAddr('save:idb/x'), null);
eq('接受最大安全槽号', parseAddr('save:idb/9007199254740991')?.slot, Number.MAX_SAFE_INTEGER);
eq('拒绝精度冲突的槽地址', ['9007199254740992', '9007199254740993'].map(slot => parseAddr('save:idb/' + slot)),
  [null, null]);
eq('存档引擎只认 idb', parseAddr('save:ls/1'), null);
eq('槽地址缺槽号', parseAddr('save:idb'), null);
eq('未知列表名不可解析', parseAddr('modlist:nope'), null);
eq('残缺转义不可解析', parseAddr('ls:a%2'), null);

eq('方案判断', ['ls:a', 'ss:a', 'ck:a', 'idb:a', 'save:idb/1', 'mod:a', 'modlist:order'].map(schemeOf),
  ['ls', 'ss', 'ck', 'idb', 'save', 'mod', 'modlist']);
eq('坏地址没有方案', [schemeOf(''), schemeOf('xx:a')], [null, null]);
eq('取名字', [nameOfAddr('ls:天气'), nameOfAddr('save:idb/1')], ['天气', null]);

eq('种类：本地键', kindOfAddr('ls:a'), 'ls');
eq('种类：整库', kindOfAddr('idb:a'), 'idb');
eq('种类：存档槽', kindOfAddr('save:idb/1'), 'save');
eq('种类：旧式存档', kindOfAddr(LEGACY_SAVE_ADDR), 'save-legacy');
eq('种类：模组列表', kindOfAddr(MOD_ORDER_ADDR), 'mod-list');
eq('种类：坏地址', kindOfAddr('xx:a'), null);

eq('分组取一级', [
  categoryOfGroup('saves/manual'),
  categoryOfGroup('moddata/AdvancedBackup'),
  categoryOfGroup('other/127.0.0.1'),
  categoryOfGroup('settings'),
  categoryOfGroup('session/noidb'),
], ['saves', 'moddata', 'other', 'settings', 'session']);
eq('不认识的分组算其他', [categoryOfGroup('weird'), categoryOfGroup('')], ['other', 'other']);

eq('种类表覆盖全部 id', ITEM_KINDS.map(kind => kind.id).sort(),
  ['ck', 'idb', 'ls', 'mod', 'mod-list', 'save', 'save-legacy', 'ss']);
check('种类表 id 唯一', new Set(ITEM_KINDS.map(kind => kind.id)).size === ITEM_KINDS.length);
eq('贴来源标签的只有键、库与模组列表',
  ITEM_KINDS.filter(kind => kind.tag).map(kind => `${kind.id}:${kind.tag}`),
  ['ls:LS', 'ss:SS', 'ck:CK', 'idb:IDB', 'mod-list:IDB']);
eq('按 id 取种类', ITEM_KIND_BY_ID['mod-list'].tag, 'IDB');
