// 模组依赖预览：按勾选、模式与保留本模组计算预计缺失 / 禁用 / 版本不符
import { load, eq } from '../support/unit.mjs';

const { dependencyWarnings } = await load('restore/plan/dependencies.ts', 'mod-deps');
const { modAddr } = await load('core/address.ts', 'mod-deps-address');

const ENV = { game: '0.5.12.13', loader: '2.101.1', selfVersion: '1.2.0' };
const BASE_RANGE = '>=2.0.0';

const packEntry = (name, version, deps, stored = `${name}.mod.zip`) => ({
  name,
  ...(version ? { version } : {}),
  ...(deps ? { dependenceInfo: deps } : {}),
  file: `mods/${name}.zip`,
  stored,
  sha256: '0'.repeat(64),
  bytes: 1,
  crc32: '00000000',
});

const needy = packageName => packEntry(packageName, '1.0.0', [{ modName: 'Base', version: BASE_RANGE }]);

const localMod = (name, version, { stored = `${name}.mod.zip`, flags, modInIdb = true, alias } = {}) => ({
  addr: modAddr(stored),
  kind: 'mod',
  group: 'mods/external',
  label: name,
  ...(version ? { version } : {}),
  ...(alias ? { modAlias: alias } : {}),
  ...(flags ? { flags } : {}),
  modInIdb,
});

function run({ mode = 'merge', local = [], pack = [needy('Needy')], selected, keepSelf = true, remote }) {
  const plan = {
    mode,
    items: [],
    local,
    available: new Set(pack.map(entry => modAddr(entry.stored))),
    protected: new Set(),
    bundle: { manifest: { mods: { items: pack } } },
  };
  return dependencyWarnings(plan, new Set(selected ?? pack.map(entry => modAddr(entry.stored))), keepSelf, {
    ...ENV,
    ...(remote ? { remote } : {}),
  });
}

const describe = warnings => warnings.map(warning => `${warning.reason}:${warning.mod}:${warning.modName}`);

eq('依赖满足时不提示', describe(run({ local: [localMod('Base', '2.1.0')] })), []);
eq('版本不符', describe(run({ local: [localMod('Base', '1.0.0')] })), ['version:Needy:Base']);
eq('版本不符时列出本机版本', run({ local: [localMod('Base', '1.0.0')] })[0].versions, ['1.0.0']);
eq('本机没有这个模组', describe(run({})), ['missing:Needy:Base']);
eq('本机有但被禁用', describe(run({ local: [localMod('Base', '2.1.0', { flags: { disabled: true } })] })), ['disabled:Needy:Base']);
eq('读不到版本时不确定', describe(run({ local: [localMod('Base')] })), ['unknown:Needy:Base']);
eq('名字不匹配不算提供者', describe(run({ local: [localMod('Base Renamed', '2.1.0')] })), ['missing:Needy:Base']);
eq('本机条目的别名算命中', describe(run({ local: [localMod('Base Renamed', '2.1.0', { alias: ['Base'] })] })), []);
eq('依赖写旧名时命中本机别名', describe(run({
  local: [localMod('Base', '2.1.0', { alias: ['BaseOld'] })],
  pack: [packEntry('Needy', '1.0.0', [{ modName: 'BaseOld', version: BASE_RANGE }])],
})), []);
eq('依赖写当前名时命中', describe(run({
  local: [localMod('Base', '2.1.0')],
  pack: [packEntry('Needy', '1.0.0', [{ modName: 'Base', version: BASE_RANGE }])],
})), []);

// 同一名字有多份时，只要有一份满足就不提示；都没有满足才报版本
const twoCopies = (a, b) => ({
  local: [localMod('Base', a), localMod('Base', b, { stored: 'Base-copy.mod.zip' })],
});
eq('同一名字有多份，其中一份满足', describe(run(twoCopies('1.0.0', '2.1.0'))), []);
eq('两份都不满足', describe(run(twoCopies('1.0.0', '1.1.0'))), ['version:Needy:Base']);
eq('两份版本都列出', run(twoCopies('1.0.0', '1.1.0'))[0].versions, ['1.0.0', '1.1.0']);
eq('一份不符、一份无法确认时只说不确定', describe(run(twoCopies('1.0.0', undefined))), ['unknown:Needy:Base']);

// 远程模组由宿主加载，也是有效提供者
eq('远程模组满足依赖', describe(run({ remote: [{ name: 'Base', version: '2.2.0' }] })), []);

// 伪依赖：游戏与加载器版本
eq('游戏版本满足', describe(run({ pack: [packEntry('Needy', '1.0.0', [{ modName: 'GameVersion', version: '>=0.5.0' }])] })), []);
eq('游戏版本不符', describe(run({ pack: [packEntry('Needy', '1.0.0', [{ modName: 'GameVersion', version: '>=0.6.0' }])] })), ['version:Needy:GameVersion']);
eq('加载器版本满足', describe(run({ pack: [packEntry('Needy', '1.0.0', [{ modName: 'ModLoader', version: '>=2.100.0' }])] })), []);

// 补缺模式下本机已装的模组不会重装，也就不检查它的依赖
eq('补缺模式跳过已装模组', describe(run({
  mode: 'missing',
  local: [localMod('Needy', '1.0.0')],
})), []);

// 干净恢复会删掉未勾选的本机模组：依赖随之变成缺失，而不是「本机有」
eq('干净恢复删掉未勾选的提供者', describe(run({
  mode: 'clean',
  local: [localMod('Base', '2.1.0')],
  selected: [modAddr('Needy.mod.zip')],
})), ['missing:Needy:Base']);

eq('干净恢复依赖预览使用本机内置模组版本', describe(run({
  mode: 'clean',
  local: [localMod('Base', '1.0.0', { flags: { injected: true } })],
  pack: [needy('Needy'), packEntry('Base', '2.1.0')],
})), ['version:Needy:Base']);
eq('干净恢复依赖预览保留本机内置模组的禁用状态', describe(run({
  mode: 'clean',
  local: [localMod('Base', '2.1.0', { flags: { injected: true, disabled: true } })],
  pack: [needy('Needy'), packEntry('Base', '2.1.0')],
})), ['disabled:Needy:Base']);
