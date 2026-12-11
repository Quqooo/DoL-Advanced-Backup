// 快照：范围判定与元数据（纯逻辑，不需要游戏）
import { item, load, check, eq } from '../support/unit.mjs';

const { snapshotAddrs, snapshotFileName } = await load('snapshot/index.ts', 'snapshot');
const { byteLengthOf } = await load('core/format.ts', 'snapshot-format');
const { AUTO_KEEP } = await load('core/constants.ts', 'snapshot-constants');

eq('自动快照保留数统一', AUTO_KEEP, 3);
eq('Uint8Array 字节数统一计算', byteLengthOf(new Uint8Array(7)), 7);
eq('Blob 字节数统一计算', byteLengthOf(new Blob([new Uint8Array(9)])), 9);

const ITEMS = [
  item('save:idb/0', { kind: 'save', group: 'saves/auto' }),
  item('ls:dolFeats', { kind: 'ls', group: 'progress/feats' }),
  item('mod:a.mod.zip', { kind: 'mod', group: 'mods/external' }),
  item('mod:self.mod.zip', { kind: 'mod', group: 'mods/external', flags: { self: true } }),
  item('mod:inj.mod.zip', { kind: 'mod', group: 'mods/injected', flags: { injected: true } }),
  item('mod:injself.mod.zip', { kind: 'mod', group: 'mods/injected', flags: { self: true, injected: true } }),
  item('modlist:order', { kind: 'mod-list', group: 'mods/state/order' }),
  item('ls:AdvancedBackup:settings', { kind: 'ls', group: 'moddata/AdvancedBackup', flags: { self: true } }),
  item('idb:AdvancedBackup', { kind: 'idb', group: 'moddata/AdvancedBackup', flags: { self: true } }),
  item('ls:weather', { kind: 'ls', group: 'progress/world' }),
];

const sorted = set => [...set].sort();

eq(
  '快照带走存储层的全部数据',
  sorted(snapshotAddrs(ITEMS)),
  sorted([
    'save:idb/0',
    'ls:dolFeats',
    'mod:a.mod.zip',
    'mod:self.mod.zip',
    'modlist:order',
    'ls:weather',
  ]),
);

const addrs = snapshotAddrs(ITEMS);
check('快照不含注入的模组', !addrs.has('mod:inj.mod.zip'));
// 注入的那份自己不占额外位置：构建带进来，存储层里没有它
check('正本被注入时也不进快照', !addrs.has('mod:injself.mod.zip'));
check('旁加载的正本的包要留着', addrs.has('mod:self.mod.zip'));
check('自身设置与快照库不进快照', !addrs.has('ls:AdvancedBackup:settings') && !addrs.has('idb:AdvancedBackup'));

eq('空扫描给空集合', snapshotAddrs([]).size, 0);

// 导出文件名按快照自己的时间，与当前时间无关
const name = snapshotFileName({ id: 1, kind: 'manual', label: '', createdAt: '2026-10-29T03:04:05.000Z' });
check('文件名带快照时间', /^AdvancedBackup-snapshot-\d{8}-\d{6}\.zip$/.test(name), name);

/* ---------- 读不全的扫描不能当回滚点 ---------- */

const { createSnapshot, incompleteGroups } = await load('snapshot/index.ts', 'snapshot-create');
const { autoSnapshot } = await load('snapshot/auto.ts', 'snapshot-auto');

const scanWith = (errors, items = ITEMS) => ({ at: 0, items, errors, claims: {} });

eq('读全了是 0 组', incompleteGroups(scanWith({})), 0);
eq('失败分组计数', incompleteGroups(scanWith({ saves: new Error('x'), mods: new Error('y') })), 2);

async function rejectionOf(run) {
  try {
    await run();
    return null;
  } catch (error) {
    return error;
  }
}

// 空扫描 + 失败分组：看起来「没东西可备份」，实际是「不知道有没有」
const emptyFailed = await rejectionOf(() => autoSnapshot({
  scanned: scanWith({ saves: new Error('boom') }, []),
  game: '0.5.12.13',
  mod: '1.0.0',
}));
eq('失败分组时自动快照中止', emptyFailed?.id, 'snapshotIncomplete');
eq('报错带上失败组数', emptyFailed?.params, [1]);

// 有条目也不放行：缺的那部分正是随后会被覆盖、却退不回去的东西
const partial = await rejectionOf(() => autoSnapshot({
  scanned: scanWith({ mods: new Error('boom') }),
  game: '0.5.12.13',
  mod: '1.0.0',
}));
eq('有条目但读不全同样中止', partial?.id, 'snapshotIncomplete');

// 手动快照走同一个判据：它会作为恢复来源，干净恢复按它镜像删除
const manual = await rejectionOf(() => createSnapshot({
  kind: 'manual',
  scanned: scanWith({ keys: new Error('boom') }),
  game: '0.5.12.13',
  mod: '1.0.0',
}));
eq('手动快照同样拒绝不完整扫描', manual?.id, 'snapshotIncomplete');

// 完整扫描的快照范围为空时不打开存储；手动快照仍反馈没有内容。
const excluded = ITEMS.filter(row => row.flags?.injected || (row.flags?.self && row.kind !== 'mod'));
for (const rows of [[], excluded]) {
  const input = { scanned: scanWith({}, rows), game: '0.5.12.13', mod: '1.0.0' };
  eq('没有可备份的内容时返回空快照', await autoSnapshot(input), { meta: null });
  const emptyManual = await rejectionOf(() => createSnapshot({ ...input, kind: 'manual' }));
  eq('手动快照报告没有可备份的内容', emptyManual?.id, 'snapshotEmpty');
}
const failedExcluded = await rejectionOf(() => autoSnapshot({
  scanned: scanWith({ other: new Error('boom') }, excluded),
  game: '0.5.12.13',
  mod: '1.0.0',
}));
eq('仅有排除项时也要先确认扫描完整', failedExcluded?.id, 'snapshotIncomplete');

/* ---------- UI 槽位与自动保留数共用常量 ---------- */
const { createSnapshotPane } = await load('ui/panel/snapshots.ts', 'snapshot-pane', {
  plugins: [{
    name: 'snapshot-pane-stubs',
    setup(build) {
      const stubs = {
        '../../app/snapshots': `
          export const snapshotList = async () => globalThis.snapshotRows;
          export const snapshotUsage = async () => ({ quota: 0, usage: 0, count: 0, bytes: 0 });
          export const snapshotCreate = async () => null;
          export const snapshotExport = async () => ({});
          export const snapshotRemove = async () => {};
          export const snapshotRename = async () => {};
        `,
        '../../host/dialog': `
          export const confirmDialog = async options => { globalThis.snapshotDialog = options; return false; };
          export const promptDialog = async () => null;
        `,
        './feedback': 'export const createNotices = () => ({ el: document.createElement("div"), fail() {}, clear() {} }); export const toast = () => {};',
        './progress': 'export const createProgress = () => ({ el: document.createElement("div") });',
      };
      build.onResolve({ filter: /^(\.\.\/\.\.\/(app\/snapshots|host\/dialog)|\.\/(feedback|progress))$/ }, args => ({ path: args.path, namespace: 'pane-stub' }));
      build.onLoad({ filter: /.*/, namespace: 'pane-stub' }, args => ({ contents: stubs[args.path], loader: 'js' }));
    },
  }],
});
class PaneElement {
  children = [];
  dataset = {};
  handlers = {};
  classList = { add() {} };
  append(...nodes) { for (const node of nodes) this.appendChild(node); }
  appendChild(node) { this.children.push(node); node.parent = this; return node; }
  get nextSibling() { return this.parent?.children[this.parent.children.indexOf(this) + 1]; }
  remove() { this.parent.children.splice(this.parent.children.indexOf(this), 1); }
  querySelectorAll() { return []; }
  addEventListener(name, fn) { this.handlers[name] = fn; }
}
globalThis.document = { querySelector: () => null, createElement: () => new PaneElement() };
globalThis.snapshotRows = [];
const pane = createSnapshotPane({ gate: { current: () => null, subscribe() {}, take: () => () => {} }, restore() {}, changed() {} });
const descendants = node => [node, ...node.children.flatMap(descendants)];
const autoSection = descendants(pane.el).find(node => node.dataset.category === 'auto');
eq('初始自动槽位数遵循 core 常量', autoSection.children.length - 1, AUTO_KEEP);
pane.reload();
await new Promise(setImmediate);
eq('刷新后的空槽位数遵循 core 常量', autoSection.children.length - 1, AUTO_KEEP);
globalThis.snapshotRows = Array.from({ length: AUTO_KEEP + 2 }, (_, index) => ({ id: index, kind: 'auto', label: '', createdAt: '2026-01-01', entries: 0, bytes: 0, scope: [] }));
pane.reload();
await new Promise(setImmediate);
eq('刷新后的已用槽位数遵循 core 常量', autoSection.children.length - 1, AUTO_KEEP);
const hostileLabel = '<img src=x onerror="probe()">';
globalThis.snapshotRows = [{ ...snapshotRows[0], id: 99, kind: 'manual', label: hostileLabel }];
pane.reload();
await new Promise(setImmediate);
const deleteButton = descendants(pane.el).find(node => node.dataset.advbkSnapshotAction === 'delete');
deleteButton.handlers.click();
await new Promise(setImmediate);
check('删除快照正文独立转义用户名称', snapshotDialog.body.includes('&lt;img') && !snapshotDialog.body.includes(hostileLabel));
delete globalThis.snapshotRows;
delete globalThis.snapshotDialog;
delete globalThis.document;
