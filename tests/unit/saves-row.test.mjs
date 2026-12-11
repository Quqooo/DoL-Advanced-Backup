// 存档行第二行：显示名称而不是 ID；名称缺失（旧包或空名）时退回 ID
import { load, check, eq } from '../support/unit.mjs';

const { saveNameOf, saveIdOf } = await load('core/savemeta.ts', 'saves-meta');
const { formatStamp } = await load('core/format.ts', 'saves-format');
const { subPartsOf } = await load('ui/panel/tree/model.ts', 'saves-model');
const planItems = await load('restore/plan/items.ts', 'saves-items');

const AT = 1761700000000;
const stamp = formatStamp(AT);
/** details.data 的形状：标题、时间、metadata 里的名称与 ID */
const detail = (name, saveId = 31895) => ({ title: '标题', date: AT, metadata: { saveName: name, saveId } });

/* ---------- 元信息提取 ---------- */
eq('取存档名称', saveNameOf(detail('我的进度')), '我的进度');
eq('空名视为没有', saveNameOf(detail('')), undefined);
eq('纯空白视为没有', saveNameOf(detail('   ')), undefined);
eq('非字符串不取', saveNameOf({ metadata: { saveName: 7 } }), undefined);
eq('没有 metadata 不取', saveNameOf({ title: 'x' }), undefined);
eq('名称与 ID 各取各的', [saveNameOf(detail('a')), saveIdOf(detail('a'))], ['a', 31895]);

/* ---------- 行上显示 ---------- */
const row = item => subPartsOf(item).map(part => part.text).join('');
const save = extra => ({ kind: 'save', addr: 'save:idb/2', group: 'saves', mtime: AT, ...extra });

eq('有名称时显示名称', row(save({ saveId: 31895, saveName: '我的进度' })), `${stamp} | 我的进度`);
eq('没有名称时退回 ID（旧包）', row(save({ saveId: 31895 })), `${stamp} | 31895`);
eq('名称是空串时也退回 ID', row(save({ saveId: 31895, saveName: '' })), `${stamp} | 31895`);
eq('既没有名称也没有 ID 时只显示时间', row(save({})), stamp);
eq('什么都没有时不出第二行', subPartsOf({ kind: 'save', addr: 'save:idb/2', group: 'saves' }).length, 0);

/* ---------- 索引与分区都要带上名称 ---------- */
const ctx = { mapping: [] };
const indexOf = saveEntry => planItems.itemsOfIndex({ keys: [], saves: [saveEntry], legacy: false, dbs: [] }, ctx)[0];
const withName = indexOf({ slot: 2, title: '标题', date: AT, id: 31895, name: '我的进度', b: 10 });
eq('索引里的名称变成 saveName', withName.saveName, '我的进度');
eq('索引行显示名称', row(withName), `${stamp} | 我的进度`);
const oldIndex = indexOf({ slot: 2, title: '标题', date: AT, id: 31895, b: 10 });
eq('旧索引没有 saveName', oldIndex.saveName, undefined);
eq('旧索引行仍显示 ID', row(oldIndex), `${stamp} | 31895`);

const section = {
  saves: [{ slot: 3, data: {} }],
  details: [{ slot: 3, data: detail('联机档') }],
};
const fromSections = planItems.itemsOfSaves(section, ctx, 1)[0];
eq('分区里的名称也上条目', fromSections.saveName, '联机档');
eq('分区行显示名称', row(fromSections), `${stamp} | 联机档`);

/* ---------- 空名不写索引 ---------- */
check('空名不进 saveName', fromSections.saveName !== '', String(fromSections.saveName));
