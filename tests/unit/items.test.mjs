// 条目：种类表、认领集合与地址的一致性
import { load, check, eq } from '../support/unit.mjs';

const { ITEM_KINDS, kindOfAddr, categoryOfGroup, claimedAddrs, mergeRetried, measureFallback } = await load('core/item.ts', 'item');
const {
  lsAddr, ssAddr, idbAddr, modAddr, saveAddr, MOD_ORDER_ADDR, MOD_HIDDEN_ADDR, LEGACY_SAVE_ADDR,
} = await load('core/address.ts', 'address');

eq('地址与种类一一对应', [
  lsAddr('a'), ssAddr('a'), 'ck:a', idbAddr('a'), saveAddr(0), LEGACY_SAVE_ADDR, modAddr('a.zip'),
  MOD_ORDER_ADDR, MOD_HIDDEN_ADDR,
].map(kindOfAddr), ['ls', 'ss', 'ck', 'idb', 'save', 'save-legacy', 'mod', 'mod-list', 'mod-list']);

eq('种类表的 id 与 kindOfAddr 的取值一致',
  [...new Set([lsAddr('a'), ssAddr('a'), 'ck:a', idbAddr('a'), saveAddr(0), LEGACY_SAVE_ADDR, modAddr('a'), MOD_ORDER_ADDR].map(kindOfAddr))].sort(),
  ITEM_KINDS.map(kind => kind.id).sort());

// 模组包与存档行不贴来源：它们本身就是那一份东西
const NO_TAG = new Set(['mod', 'save', 'save-legacy']);
check('每种都有来源标签或明确不贴', ITEM_KINDS.every(kind => NO_TAG.has(kind.id) || Boolean(kind.tag)));
eq('存档按槽位判种类', [kindOfAddr(saveAddr(0)), kindOfAddr(saveAddr(9))], ['save', 'save']);

eq('分类取分组首段', [
  categoryOfGroup('saves'), categoryOfGroup('progress/feats'), categoryOfGroup('settings/idb'),
  categoryOfGroup('mods/state'), categoryOfGroup('moddata/maplebirch'), categoryOfGroup('other/127.0.0.1'),
], ['saves', 'progress', 'settings', 'mods', 'moddata', 'other']);

// 认领集合是「other 的补集」：同一个地址被两组认领也只算一次
const scan = {
  claims: {
    saves: ['save:legacy', 'ls:degrees-of-lewdity.saves'],
    mods: ['mod:a.mod.zip', 'ls:modDataLocalStorageZipList'],
    modstate: ['modlist:order'],
  },
};
eq('认领集合去重合并', [...claimedAddrs(scan)].sort(), [
  'ls:degrees-of-lewdity.saves',
  'ls:modDataLocalStorageZipList',
  'mod:a.mod.zip',
  'modlist:order',
  'save:legacy',
]);
eq('没有认领时为空', claimedAddrs({ claims: {} }).size, 0);

// 单组重试：新产出的地址替换 other 中的同名条目，其余 other 条目与其他组不变
const retried = mergeRetried([
  { addr: 'ls:a', kind: 'ls', group: 'other/x', collector: 'other' },
  { addr: 'ls:b', kind: 'ls', group: 'other/x', collector: 'other' },
  { addr: 'ls:c', kind: 'ls', group: 'progress/x', collector: 'progress' },
], [
  { addr: 'ls:a', kind: 'ls', group: 'progress/x', collector: 'progress' },
]);
eq('重试产出替换 other 中的同地址条目', retried.map(item => `${item.collector}:${item.addr}`), [
  'other:ls:b',
  'progress:ls:c',
  'progress:ls:a',
]);
eq('重试产出为空时原样保留', mergeRetried(retried, []).map(item => item.addr), ['ls:b', 'ls:c', 'ls:a']);

// 补量失败的回填：已有估算必须留着，不能把行上的 ≈ 冲成 —
{
  const pending = { addr: 'idb:big', kind: 'idb', group: 'settings/idb', sizeState: 'pending' };
  const estimate = { ...pending, bytes: 42, count: 3, sizeState: 'estimate' };
  eq('失败时保留抽样估算', measureFallback(pending, estimate), estimate);
  eq('失败时退回扫描时的样子', measureFallback(pending, { ...pending, sizeState: 'busy' }), pending);
}
