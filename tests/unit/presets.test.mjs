import { item, load, check, eq } from '../support/unit.mjs';

const { selectionOf, matchedPreset, isSnapshotAddr } = await load('core/presets.ts', 'presets');

const ITEMS = [
  item('save:idb/0', { group: 'saves' }),
  item('save:idb/1', { group: 'saves', flags: { delta: true } }),
  item('save:legacy', { group: 'saves' }),
  item('mod:a.mod.zip', { group: 'mods/external' }),
  item('mod:b.mod.zip', { group: 'mods/remote', flags: { remote: true } }),
  item('mod:self.mod.zip', { group: 'mods/external', flags: { self: true } }),
  item('mod:inj.mod.zip', { group: 'mods/injected', flags: { injected: true } }),
  item('modlist:order', { group: 'mods/state/order' }),
  item('modlist:hidden', { group: 'mods/state/hidden' }),
  item('ss:degrees-of-lewdity.state', { group: 'session/state' }),
  item('ss:noidb', { group: 'session/noidb' }),
  item('idb:BeautySelectorAddon', { group: 'mods/image-order' }),
  item('idb:BeautySelectorAddon_dbNameImageStore', { group: 'mods/image-cache' }),
  item('ls:ModLoadSwitch_safeModeForceOn', { group: 'mods/state/safe' }),
  item('ls:SimpleCryptWrapper_某个模组_password', { group: 'mods/decrypt' }),
  item('ls:dolFeats', { group: 'progress/feats' }),
  item('ls:hopelessCycle', { group: 'progress/story' }),
  item('ls:weather', { group: 'progress/world' }),
  item('ls:dolTheme', { group: 'settings/theme' }),
  item('ls:idb-settings', { group: 'settings/idb' }),
  item('ls:verifiedAge', { group: 'settings/age' }),
  item('ls:dol-hotkeys:config', { group: 'moddata/DoL Hotkeys' }),
  item('idb:maplebirch', { group: 'moddata/maplebirch' }),
  item('idb:AdvancedBackup', { group: 'moddata/AdvancedBackup', flags: { self: true } }),
  item('ls:junk', { group: 'other/example.test' }),
  item('ss:tmp', { group: 'other/example.test' }),
  item('ls:modloader-neo-ui-settings', { group: 'mods/neo/settings' }),
  item('ls:modloader-neo-ui-tab', { group: 'mods/neo/tab' }),
  item('ls:modloader-neo-ui-spell-history', { group: 'mods/neo/history' }),
  item('ss:modloader-neo-ui-hot-reload', { group: 'mods/neo/hot-reload' }),
  item('idb:ModLoaderNeoCache', { group: 'mods/neo/cache' }),
];

const sorted = set => [...set].sort();

// 标准档：换机必需的玩家资产。旧式存档恒勾，世界快照 / 模组数据 / 未识别不勾
eq(
  '标准档',
  sorted(selectionOf('standard', ITEMS)),
  sorted([
    'save:idb/0',
    'save:idb/1',
    'save:legacy',
    'mod:a.mod.zip',
    'mod:b.mod.zip',
    'mod:self.mod.zip',
    'modlist:order',
    'modlist:hidden',
    'idb:BeautySelectorAddon',
    'ss:degrees-of-lewdity.state',
    'ls:SimpleCryptWrapper_某个模组_password',
    'ls:dolFeats',
    'ls:hopelessCycle',
    'ls:dolTheme',
    'ls:idb-settings',
    'ls:verifiedAge',
    'ls:modloader-neo-ui-settings',
    'ls:modloader-neo-ui-spell-history',
  ]),
);

// 模组档：只搬模组本身，不含注入
eq(
  '模组档',
  sorted(selectionOf('mods', ITEMS)),
  sorted([
    'mod:a.mod.zip',
    'mod:b.mod.zip',
    'mod:self.mod.zip',
    'modlist:order',
    'modlist:hidden',
    'idb:BeautySelectorAddon',
    'ls:SimpleCryptWrapper_某个模组_password',
  ]),
);

// 全量档：除注入与快照库外全勾，含本模组自身的包
const full = selectionOf('full', ITEMS);
check('全量档含本模组自身的包', full.has('mod:self.mod.zip'));
// 旁加载的正本是「换机器后要拿到的那个自己」，三档都勾；注入的那份由构建带进来，任何档都不勾
check(
  '旁加载的正本在标准与模组档都勾',
  selectionOf('standard', ITEMS).has('mod:self.mod.zip') && selectionOf('mods', ITEMS).has('mod:self.mod.zip'),
);
check(
  '注入的那份任何档都不勾',
  !full.has('mod:inj.mod.zip')
    && !selectionOf('standard', ITEMS).has('mod:inj.mod.zip')
    && !selectionOf('mods', ITEMS).has('mod:inj.mod.zip'),
);
check('全量档含世界快照与模组数据', full.has('ls:weather') && full.has('idb:maplebirch'));
check('全量档不含注入模组', !full.has('mod:inj.mod.zip'));
check('任何档都不含快照库', !full.has('idb:AdvancedBackup') && !selectionOf('standard', ITEMS).has('idb:AdvancedBackup'));
// 恢复侧用同一个判据跳过快照库，两处必须指同一个地址
check('快照库地址认得出', isSnapshotAddr('idb:AdvancedBackup') && !isSnapshotAddr('idb:maplebirch'));
check('任何档都不含图像包缓存', !full.has('idb:BeautySelectorAddon_dbNameImageStore'));
check('标准档带会话快照、不带会话开关',
  selectionOf('standard', ITEMS).has('ss:degrees-of-lewdity.state')
  && !selectionOf('standard', ITEMS).has('ss:noidb'));
check('全量档带全部会话键', full.has('ss:degrees-of-lewdity.state') && full.has('ss:noidb'));
check('解密口令在标准档与模组档都勾',
  selectionOf('standard', ITEMS).has('ls:SimpleCryptWrapper_某个模组_password')
  && selectionOf('mods', ITEMS).has('ls:SimpleCryptWrapper_某个模组_password'));
check('安全模式状态只留在全量档',
  full.has('ls:ModLoadSwitch_safeModeForceOn')
  && !selectionOf('standard', ITEMS).has('ls:ModLoadSwitch_safeModeForceOn')
  && !selectionOf('mods', ITEMS).has('ls:ModLoadSwitch_safeModeForceOn'));
check('标准档带 Neo 界面设置与言灵历史，不带分页、缓存与热重载标记',
  selectionOf('standard', ITEMS).has('ls:modloader-neo-ui-settings')
  && selectionOf('standard', ITEMS).has('ls:modloader-neo-ui-spell-history')
  && !selectionOf('standard', ITEMS).has('ls:modloader-neo-ui-tab')
  && !selectionOf('standard', ITEMS).has('idb:ModLoaderNeoCache')
  && !selectionOf('standard', ITEMS).has('ss:modloader-neo-ui-hot-reload'));
check('全量档带 Neo 分页，仍不带解析缓存与热重载标记',
  full.has('ls:modloader-neo-ui-settings')
  && full.has('ls:modloader-neo-ui-tab')
  && full.has('ls:modloader-neo-ui-spell-history')
  && !full.has('idb:ModLoaderNeoCache')
  && !full.has('ss:modloader-neo-ui-hot-reload'));

// 自定义判定：集合改了是自定义，改回去自动归位
eq('标准档识别', matchedPreset(selectionOf('standard', ITEMS), ITEMS), 'standard');
const tweaked = selectionOf('standard', ITEMS);
tweaked.add('ls:weather');
eq('手改后为自定义', matchedPreset(tweaked, ITEMS), 'custom');
tweaked.delete('ls:weather');
eq('改回后自动归位', matchedPreset(tweaked, ITEMS), 'standard');

const modsSel = selectionOf('mods', ITEMS);
modsSel.delete('mod:a.mod.zip');
eq('模组档少一项即自定义', matchedPreset(modsSel, ITEMS), 'custom');
