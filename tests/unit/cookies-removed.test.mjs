// Cookie 退出备份与恢复：新包不产生 ck、旧包里的 ck 只识别不写不删
import { load, check, eq } from '../support/unit.mjs';

const address = await load('core/address.ts', 'cookies-address');
const { schemeOf, parseAddr, nameOfAddr } = address;
const group = await load('core/group.ts', 'cookies-group');
const item = await load('core/item.ts', 'cookies-item');
const planItems = await load('restore/plan/items.ts', 'cookies-plan-items');
const plan = await load('restore/plan/index.ts', 'cookies-plan');
const store = await load('store/address.ts', 'cookies-store');

// 旧包识别：地址解析与方案判定仍认 ck，构造函数已移除
check('不再提供 Cookie 地址构造器', !('cookieAddr' in address));
eq('方案判定仍认旧包 Cookie', schemeOf('ck:session'), 'ck');
eq('解析仍认旧包 Cookie', parseAddr('ck:session'), { scheme: 'ck', name: 'session' });
eq('取名字仍认旧包 Cookie', nameOfAddr('ck:session'), 'session');

// 分组与种类：种类保留用于识别，分组不再给出路径
eq('旧包 Cookie 不参与分组', group.groupOf('ck:session', { mapping: [] }), null);
eq('旧包 Cookie 仍能判种类', item.kindOfAddr('ck:session'), 'ck');

// 条目树：索引与分区里的 ck 都跳过
const ctx = { mapping: [] };
eq('索引跳过旧包 Cookie', planItems.itemsOfIndex({
  keys: [{ a: 'ls:keep', b: 1 }, { a: 'ck:drop', b: 2 }],
  saves: [], legacy: false, dbs: [],
}, ctx).map(entry => entry.addr), ['ls:keep']);
eq('键分区跳过旧包 Cookie', planItems.itemsOfKeys({
  items: [{ a: 'ls:keep', v: '1' }, { a: 'ck:drop', v: '2' }],
}, ctx).map(entry => entry.addr), ['ls:keep']);

// 读包：ck 条目计入警告，未恢复
const manifest = {
  app: 'AdvancedBackup',
  format: 2,
  createdAt: '2026-01-01T00:00:00.000Z',
  game: 'probe',
  mod: '0.0.0',
  options: { compression: 'none', skipCompressed: true },
  sections: [],
  mods: { items: [] },
  blobs: [],
  index: { keys: [{ a: 'ls:keep', b: 1 }, { a: 'ck:drop', b: 2 }], saves: [], legacy: false, dbs: [] },
};
const bundle = {
  manifest,
  names: new Set(['manifest.json']),
  has: path => path === 'manifest.json',
  read: async () => new Uint8Array(),
  readJson: async () => ({}),
};
const built = await plan.planRestore({ bundle, mode: 'merge' });
const cookieWarning = built.warnings.find(entry => entry.code === 'cookie-unsupported');
check('旧包 Cookie 给出警告并带条数', Boolean(cookieWarning) && cookieWarning.detail === '1', JSON.stringify(built.warnings));
check('旧包 Cookie 不上树', !built.items.some(entry => entry.addr === 'ck:drop'), JSON.stringify(built.items.map(entry => entry.addr)));

// 写入与删除：ck 一律不落地
let writeRejected = false;
try {
  await store.writeAddr('ck:session', { form: 'cookie', value: 'x' });
} catch (error) {
  writeRejected = error.id === 'addrInvalid';
}
check('ck 地址拒绝写入', writeRejected);
eq('ck 地址删除按不存在处理', await store.removeAddr('ck:session'), { status: 'absent' });
