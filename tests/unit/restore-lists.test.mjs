// 恢复时的模组列表：对账以存储层实际内容为准，禁用列表落盘时同步收紧启用列表
//
// 这两条都只在「写入失败 / 只勾了一半」时显形，跑真游戏要造出这些状态很麻烦，
// 所以把存储层换成内存桩，直接驱动 `applyMods` 与 `reconcileModOrder`。
import { load, check, eq } from '../support/unit.mjs';


/** 内存里的两层存储：两份列表、已装模组名、写入记录 */
const memory = {
  lists: { enabled: [], hidden: [], hiddenPresent: false },
  names: { idb: [], local: [], opened: true },
  writes: [],
};

globalThis.__abMemory = memory;
// `hasApi` 直接读 window：置空对象即「没有控制器」，列表走直写
globalThis.window = {};

const stub = {
  name: 'memory-storage',
  setup(build) {
    build.onResolve({ filter: /store\/mods$/ }, () => ({ path: 'store-mods', namespace: 'stub' }));
    build.onResolve({ filter: /store\/address$/ }, () => ({ path: 'store-address', namespace: 'stub' }));
    build.onLoad({ filter: /^store-mods$/, namespace: 'stub' }, () => ({
      loader: 'js',
      contents: `
        export function modKeys() { return { db: 'ModLoader_IndexDBLoader', store: 'ModLoader_IndexDBLoader', prefix: 'modDataIndexDBZip:', list: 'modDataIndexDBZipList', hidden: 'modDataIndexDBZipListHidden', localList: 'modDataLocalStorageZipList', localPrefix: 'modDataLocalStorageZip:' }; }
        export async function readIdbModLists() {
          const lists = globalThis.__abMemory.lists;
          return { ...lists, enabled: [...lists.enabled], hidden: [...lists.hidden] };
        }
        export async function readModNames() {
          const memory = globalThis.__abMemory;
          if (memory.failNames) throw new Error('unavailable mod names');
          const names = memory.names;
          return { idb: [...names.idb], local: [...names.local], opened: names.opened, readonly: names.readonly };
        }
        export async function modValueFor(bytes) { return bytes; }
        export function assertModInstallName() {}
        export async function readReadonlyMods() { return globalThis.__abMemory.names.readonly ?? []; }
        export async function readChunkedMod() { throw new Error('unexpected chunked read'); }
      `,
    }));
    build.onLoad({ filter: /^store-address$/, namespace: 'stub' }, () => ({
      loader: 'js',
      contents: `
        export async function writeAddr(addr, entry) {
          const memory = globalThis.__abMemory;
          if (addr === 'modlist:hidden' && memory.failHidden) throw new Error('write failed');
          memory.writes.push([addr, [...entry.value]]);
          if (addr === 'modlist:order') {
            memory.lists.enabled = [...entry.value];
            memory.lists.orderPresent = true;
          }
          if (addr === 'modlist:hidden') {
            memory.lists.hidden = [...entry.value];
            memory.lists.hiddenPresent = true;
          }
          return true;
        }
      `,
    }));
  },
};

const { applyMods, reconcileModOrder } = await load('restore/apply/mods.ts', 'restore-lists', { plugins: [stub] });

const ORDER_ITEM = { addr: 'modlist:order', kind: 'mod-list', group: 'mods/state/order' };
const HIDDEN_ITEM = { addr: 'modlist:hidden', kind: 'mod-list', group: 'mods/state/hidden' };

function reset(lists, installed) {
  memory.lists = { orderPresent: true, orderValid: true, hiddenPresent: false, hiddenValid: true, ...lists };
  memory.names = { idb: [...installed], local: [], opened: true };
  memory.writes = [];
}

function makeState({ mode = 'merge', selected, sections, dropped = [] }) {
  return {
    plan: {
      mode,
      bundle: { manifest: { mods: { items: [] } } },
      sections: { mods: sections },
      items: [ORDER_ITEM, HIDDEN_ITEM],
      local: [],
      available: new Set(),
      warnings: [],
    },
    selected: new Set(selected),
    selfPack: false,
    resolve: () => null,
    report: { mode, applied: {}, skipped: {}, failures: [], warnings: [], deleted: {}, skippedMirror: [], needsReload: false },
    dbNames: new Set(),
    droppedMods: new Set(dropped),
    writtenDbs: new Set(),
  };
}

/* ---------- 对账：镜像没删掉的模组必须留在列表里 ---------- */

reset({ enabled: ['a.mod.zip', 'b.mod.zip'], hidden: [] }, ['a.mod.zip', 'b.mod.zip']);
const kept = makeState({ selected: [], sections: null, dropped: ['b.mod.zip'] });
await reconcileModOrder(kept);
// 写入前预计删除 b：镜像跳过或卸载失败时 b 还在存储里，名字不能丢
eq('镜像未删掉时对账保留已装模组', memory.lists.enabled, ['a.mod.zip', 'b.mod.zip']);

// 真的删掉了：存储层读不到，名字自然清掉
reset({ enabled: ['a.mod.zip', 'b.mod.zip'], hidden: [] }, ['a.mod.zip']);
await reconcileModOrder(makeState({ selected: [], sections: null }));
eq('镜像真的删掉后名字被清除', memory.lists.enabled, ['a.mod.zip']);

/* ---------- 只恢复禁用列表：启用列表必须同步收紧 ---------- */

reset({ enabled: ['a.mod.zip', 'b.mod.zip'], hidden: [] }, ['a.mod.zip', 'b.mod.zip']);
const hiddenOnly = makeState({
  selected: ['modlist:hidden'],
  sections: { order: null, hidden: ['a.mod.zip'] },
});
await applyMods(hiddenOnly);
eq('只恢复禁用列表时写入禁用列表', memory.lists.hidden, ['a.mod.zip']);
eq('新增禁用名同时离开启用列表', memory.lists.enabled, ['b.mod.zip']);

// 对账不能把刚写下的禁用状态撤掉（交集按「启用」处理，先制造交集再对账就是丢禁用）
await reconcileModOrder(hiddenOnly);
eq('对账后禁用状态保留', memory.lists.hidden, ['a.mod.zip']);
eq('对账后启用列表不含被禁用项', memory.lists.enabled, ['b.mod.zip']);

// 包内只有禁用列表、没有顺序列表（公开 API 可以只导出那一项）：
// 收紧仍要做，否则本机正在启用的那个名字不会被停用
reset({ enabled: ['a.mod.zip', 'b.mod.zip'], hidden: [] }, ['a.mod.zip', 'b.mod.zip']);
const hiddenWithoutOrder = makeState({
  selected: ['modlist:hidden'],
  sections: { order: null, hidden: ['a.mod.zip'] },
});
hiddenWithoutOrder.plan.items = [HIDDEN_ITEM];
await applyMods(hiddenWithoutOrder);
eq('包内没有顺序列表时也收紧启用列表', memory.lists.enabled, ['b.mod.zip']);
eq('没有顺序条目时不虚增已恢复项', hiddenWithoutOrder.report.applied.mods, 1);

/* ---------- 勾了顺序列表时按包内那份替换 ---------- */

reset({ enabled: ['a.mod.zip', 'b.mod.zip'], hidden: [] }, ['a.mod.zip', 'b.mod.zip']);
await applyMods(makeState({
  mode: 'overwrite',
  selected: ['modlist:order'],
  sections: { order: ['b.mod.zip', 'b.mod.zip'], hidden: null },
}));
eq('覆盖模式按包内顺序替换', memory.lists.enabled, ['b.mod.zip']);

reset({ enabled: ['a.zip'], hidden: ['b.zip'], hiddenPresent: true }, ['a.zip', 'b.zip', 'unlisted.zip']);
const failedUpdate = makeState({
  mode: 'overwrite',
  selected: ['mod:a.zip', 'mod:b.zip', 'mod:unlisted.zip', 'modlist:order', 'modlist:hidden'],
  sections: { order: ['b.zip', 'unlisted.zip'], hidden: ['a.zip'] },
});
for (const stored of memory.names.idb) {
  failedUpdate.plan.bundle.manifest.mods.items.push({ stored, name: stored, file: stored, bytes: 1, sha256: '0'.repeat(64) });
  failedUpdate.plan.items.push({ addr: 'mod:' + stored, kind: 'mod', group: 'mods/external' });
}
failedUpdate.plan.bundle.read = async () => new Uint8Array([1]);
await applyMods(failedUpdate);
await reconcileModOrder(failedUpdate);
eq('坏模组按项报告，不阻断其余列表写入', failedUpdate.report.failures.map(row => row.error.id), Array(3).fill('modVerifyFailed'));
eq('更新失败保留原有启用、禁用及未列出状态', [memory.lists.enabled, memory.lists.hidden], [['a.zip'], ['b.zip']]);

/* ---------- 禁用列表写失败时不能顺手停用 ---------- */

reset({ enabled: ['a.mod.zip', 'b.mod.zip'], hidden: [] }, ['a.mod.zip', 'b.mod.zip']);
memory.failHidden = true;
const broken = makeState({
  selected: ['modlist:hidden'],
  sections: { order: null, hidden: ['a.mod.zip'] },
});
await applyMods(broken);
eq('禁用列表写失败时启用列表不动', memory.lists.enabled, ['a.mod.zip', 'b.mod.zip']);
eq('禁用列表写失败记进报告', broken.report.failures.length, 1);
eq('写失败的启用列表没有被单独落盘', memory.writes.map(([addr]) => addr), []);
delete memory.failHidden;

/* ---------- 待卸载模组的原状态、实际加载层、未知层 ---------- */

reset({ enabled: ['a.mod.zip'], hidden: ['b.mod.zip'], hiddenPresent: true }, ['a.mod.zip', 'b.mod.zip', 'unlisted.mod.zip']);
const protectedIntent = makeState({
  mode: 'clean',
  selected: ['modlist:order', 'modlist:hidden'],
  sections: { order: ['a.mod.zip', 'b.mod.zip', 'unlisted.mod.zip'], hidden: [] },
  dropped: ['b.mod.zip', 'unlisted.mod.zip'],
});
await applyMods(protectedIntent);
eq('镜像前不清除潜在卸载候选的禁用意图', memory.lists.hidden, ['b.mod.zip']);
await reconcileModOrder(protectedIntent); // 模拟未删除：实际 IDB 中两项都还在
eq('卸载失败的两项不会被加入启用列表', memory.lists.enabled, ['a.mod.zip']);
eq('已禁用的卸载失败项仍禁用', memory.lists.hidden, ['b.mod.zip']);
memory.names.idb = ['a.mod.zip'];
await reconcileModOrder(protectedIntent);
eq('实际已卸载的禁用候选才从列表中清除', memory.lists.hidden, []);

reset({ enabled: [], hidden: [] }, []);
memory.names.local = ['local-only.mod.zip'];
const layer = makeState({ mode: 'overwrite', selected: ['modlist:order'], sections: { order: ['local-only.mod.zip', 'missing.mod.zip'], hidden: null } });
await applyMods(layer);
eq('已知 IDB 层为空时本地层和缺失模组不进入启用列表', memory.lists.enabled, []);
eq('有效空表不是失败', layer.report.failures.length, 0);

reset({ enabled: ['a.mod.zip'], hidden: [] }, ['a.mod.zip']);
memory.names.opened = false;
const unreadable = makeState({ mode: 'overwrite', selected: ['modlist:order'], sections: { order: [], hidden: null } });
await applyMods(unreadable);
await reconcileModOrder(unreadable);
eq('未知加载层不会被当成空表', memory.writes, []);
eq('显式列表恢复遇到未知加载层报告失败', unreadable.report.failures.length, 1);

reset({ enabled: ['a.mod.zip'], hidden: [], hiddenPresent: true, hiddenValid: false }, ['a.mod.zip']);
const corrupt = makeState({ mode: 'overwrite', selected: ['modlist:order'], sections: { order: [], hidden: null } });
await applyMods(corrupt);
await reconcileModOrder(corrupt);
eq('损坏禁用列表不当成空表且不覆盖另一份', memory.writes, []);
eq('损坏状态只计一次失败', corrupt.report.failures.length, 1);

reset({ enabled: [], hidden: [], orderPresent: false }, ['protected.mod.zip']);
const deletedOrder = makeState({ mode: 'clean', selected: [], sections: null });
await reconcileModOrder(deletedOrder, true);
eq('镜像删除的顺序列表不会被对账重建', memory.writes, []);

reset({ enabled: ['a.mod.zip', 'builtin-on.zip'], hidden: ['builtin-off.zip'], hiddenPresent: true },
  ['a.mod.zip', 'builtin-on.zip', 'builtin-off.zip']);
memory.names.readonly = ['builtin-on.zip', 'builtin-off.zip'];
const bundled = makeState({
  mode: 'clean',
  selected: ['modlist:order', 'modlist:hidden'],
  sections: { order: ['a.mod.zip', 'builtin-off.zip'], hidden: ['builtin-on.zip'] },
});
await applyMods(bundled);
await reconcileModOrder(bundled);
eq('内置模组保留本机启用状态和顺序', memory.lists.enabled, ['a.mod.zip', 'builtin-on.zip']);
eq('内置模组保留本机禁用状态', memory.lists.hidden, ['builtin-off.zip']);

reset({ enabled: ['builtin-on.zip'], hidden: [] }, ['a.mod.zip', 'builtin-on.zip']);
memory.names.readonly = ['builtin-on.zip'];
await reconcileModOrder(deletedOrder, true);
eq('镜像保留内置顺序成员时不补回普通成员', memory.writes, []);

/* 逐名卸载的身份保护由 mod-layer-protection 集成桩覆盖。 */

delete globalThis.__abMemory;
delete globalThis.window;
