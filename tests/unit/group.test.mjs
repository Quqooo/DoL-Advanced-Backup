// 分组：地址 → 分组路径。扫描与读包共用这一份，包内不写分组
import { load, check, eq } from '../support/unit.mjs';

const { groupOf, groupOfKnown } = await load('core/group.ts', 'group');
const { list } = await load('core/mapping/index.ts', 'mapping');
const {
  lsAddr, ssAddr, idbAddr, modAddr, saveAddr, MOD_ORDER_ADDR, MOD_HIDDEN_ADDR, LEGACY_SAVE_ADDR,
} = await load('core/address.ts', 'address');

const ctx = { mapping: list(), origin: 'example.test' };
const group = (addr, flags) => groupOf(addr, ctx, flags);

eq('成就', group(lsAddr('dolFeats')), 'progress/feats');
eq('剧情标记', [group(lsAddr('hopelessCycle')), group(lsAddr('gwylanTalk'))], ['progress/story', 'progress/story']);
eq('世界快照', group(lsAddr('worldCorruption')), 'progress/world');
eq('主题', group(lsAddr('dolTheme')), 'settings/theme');
eq('默认设置', [group(lsAddr('dolDefaultThemeSettings')), group(lsAddr('dolDefaultGeneralSettings'))],
  ['settings/defaults', 'settings/defaults']);
eq('引擎设置对象', group(lsAddr('degrees-of-lewdity.settings')), 'settings/engine');
eq('年龄验证', group(lsAddr('verifiedAge')), 'settings/age');
eq('存档引擎开关', group(lsAddr('idb-settings')), 'settings/idb');
eq('安全模式三键单独成组', [
  group(lsAddr('ModLoadSwitch_startBeginCount')),
  group(lsAddr('ModLoadSwitch_safeModeForceOn')),
  group(lsAddr('ModLoadSwitch_safeModeAutoOn')),
], ['mods/state/safe', 'mods/state/safe', 'mods/state/safe']);

eq('映射命中的键归模组分组', [
  group(lsAddr('AdvancedBackup:settings')),
  group(lsAddr('dol-hotkeys:config')),
  group(lsAddr('maplebirch.npc.pet')),
  group(lsAddr('maplebirchFrameworkNotice')),
], ['moddata/AdvancedBackup', 'moddata/DoL Hotkeys', 'moddata/maplebirch', 'moddata/maplebirch']);
eq('映射命中的库归模组分组', [group(idbAddr('maplebirch')), group(idbAddr('AdvancedBackup'))],
  ['moddata/maplebirch', 'moddata/AdvancedBackup']);

eq('自动存档与旧式存档直接挂在存档下', [group(saveAddr(0)), group(LEGACY_SAVE_ADDR)], ['saves', 'saves']);
eq('手动槽单独成组', [group(saveAddr(1)), group(saveAddr(7))], ['saves/manual', 'saves/manual']);
eq('模组按来源层分组', [
  group(modAddr('a.mod.zip')),
  group(modAddr('b.mod.zip'), { injected: true }),
  group(modAddr('c.mod.zip'), { remote: true }),
], ['mods/external', 'mods/injected', 'mods/remote']);
eq('两份列表各自成组', [group(MOD_ORDER_ADDR), group(MOD_HIDDEN_ADDR)], ['mods/state/order', 'mods/state/hidden']);

eq('会话存储四键各归其组', [
  group(ssAddr('noidb')),
  group(ssAddr('degrees-of-lewdity.debugState')),
  group(ssAddr('degrees-of-lewdity.state')),
  group(ssAddr('degrees-of-lewdity.rcWarn')),
], ['session/noidb', 'session/debugState', 'session/state', 'session/rcWarn']);

eq('图像包三库各归其组', [
  group(idbAddr('BeautySelectorAddon')),
  group(idbAddr('BeautySelectorAddon_dbNameCacheFileList')),
  group(idbAddr('BeautySelectorAddon_dbNameImageStore')),
], ['mods/image-order', 'mods/image-cache', 'mods/image-cache']);

eq('解密口令按形态单独成组', [
  group(lsAddr('SimpleCryptWrapper_【AUsDoL】facial expansion_password')),
  group(lsAddr('SimpleCryptWrapper_PaperdollFramework_password')),
], ['mods/decrypt', 'mods/decrypt']);
eq('不像口令的键不误判', [
  group(lsAddr('SimpleCryptWrapper_notice')),
  group(lsAddr('my_password')),
  group(lsAddr('SimpleCryptWrapper__password_extra')),
], ['other/example.test', 'other/example.test', 'other/example.test']);

eq('未识别的键按域名归其他', [group(lsAddr('advbkProbeKey')), group(ssAddr('tmp'))],
  ['other/example.test', 'other/example.test']);
eq('未识别的库归其他', group(idbAddr('some-other-db')), 'other/example.test');
eq('旧包 Cookie 条目不参与分组', group('ck:session'), null);
eq('没有域名时只有一层', groupOf(lsAddr('advbkProbeKey'), { mapping: list() }), 'other');
eq('坏地址返回 null', group('xx:nope'), null);

check('采集器构造的地址都能归组', [
  lsAddr('dolFeats'), idbAddr('x'), saveAddr(1), modAddr('m.zip'), MOD_ORDER_ADDR, LEGACY_SAVE_ADDR,
].every(addr => groupOfKnown(addr, ctx).length > 0));
check('内置表每条都能给出分组', list().every(entry => {
  const probe = entry.keys?.[0];
  if (typeof probe !== 'string') return true;
  return Boolean(group(lsAddr(probe)));
}));
