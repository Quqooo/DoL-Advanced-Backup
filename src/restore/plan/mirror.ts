import { parseAddr } from '../../core/address';
import { categoryOfGroup, type Item } from '../../core/item';
import { isSnapshotAddr } from '../../core/presets';
import type { Category, RestoreMode } from '../../core/types';
import { confirmedGameDb } from '../../store/db-identity';
import { wholeDbGuard } from '../../store/whole-db';
import { freezeModRemovals, isLocalModPackageKey, type FrozenModRemoval } from '../mods';
import type { RestoreFailure, RestorePlan } from '../types';

/**
 * 无论什么模式都不参与镜像的条目。
 *
 * 注入的模组只活在页面的 `modDataValueZipList` 里，存储层没有可删的东西。
 * 快照库不在其中：它属于本模组的数据，只有关掉「保留本模组」才会随本模组一起删。
 */
export function keepsAlways(item: Item): boolean {
  return item.flags?.injected === true;
}

/**
 * 覆盖模式下会「删掉没勾的」的分组。
 *
 * 只有这三组：手动存档、模组包、解密口令。自动存档与旧式存档只覆盖不删，
 * 进度、设置、会话、模组顺序、禁用列表、图像包排序、外部模组数据、其他同样只写不删。
 */
export const OVERWRITE_MIRROR_GROUPS: readonly string[] = ['saves/manual', 'mods/external', 'mods/decrypt'];

/**
 * 删除范围。
 *
 * - `'classified'`：干净恢复的默认范围，保留「其他」；
 * - `'all'`：干净恢复明确勾选删除未分类数据时，范围包含「其他」；
 * - 一组分组名：覆盖模式，只在这些分组里删（且该组至少勾了一条）；
 * - `null`：这次不删任何东西（合并、补缺）。
 *
 * 「整组都没勾 = 这组不存在」就在这里落地：勾选集里一条都没落在这三个分组上时返回 `null`，
 * 用户清空手动存档那一组时，本机的存档槽不会被删除。
 */
export type MirrorScope = 'all' | 'classified' | ReadonlySet<string> | null;

export function mirrorScopeOf(
  mode: RestoreMode,
  items: readonly Item[],
  selected: ReadonlySet<string>,
  deleteUnclassified = false,
): MirrorScope {
  if (mode === 'clean') return deleteUnclassified ? 'all' : 'classified';
  if (mode !== 'overwrite') return null;
  const active = new Set<string>();
  for (const item of items) {
    if (!selected.has(item.addr)) continue;
    if (OVERWRITE_MIRROR_GROUPS.includes(item.group)) active.add(item.group);
  }
  return active.size > 0 ? active : null;
}

/**
 * 删除名单：本机有、这次没勾选、又落在删除范围内的条目。
 *
 * 干净恢复可选是否包含未分类数据。覆盖只有手动存档、模组包与解密口令三组。
 * `keepSelf` 为假时连本模组自己的包与数据也会被删（它们仍可被覆盖）。
 */
export function mirrorCandidates(
  local: readonly Item[] | null,
  selected: ReadonlySet<string>,
  keepSelf: boolean,
  scope: MirrorScope,
): Item[] {
  if (!local || scope === null) return [];
  const issue = wholeDbGuard();
  const supportsSlots = confirmedGameDb() !== null;
  return local.filter(item => {
    const target = parseAddr(item.addr);
    if (!target || (target.scheme === 'idb' && issue(target.name))) return false;
    if (target.scheme === 'save' && target.engine === 'idb' && !supportsSlots) return false;
    if (target.scheme === 'ls' && isLocalModPackageKey(target.name)) return false;
    if (selected.has(item.addr)) return false;
    if (keepsAlways(item)) return false;
    // 快照库是本模组的数据：勾着「保留本模组」时一直留着，关掉才进删除名单。
    // 单列一条而不是只靠 `flags.self`：那个标记由采集器给，删库的判据不该依赖它会一直被设上。
    if (keepSelf && isSnapshotAddr(item.addr)) return false;
    if (keepSelf && (item.flags?.self || (item.kind === 'mod' && item.flags?.modIdentityUnknown))) return false;
    if (scope === 'classified' && categoryOfGroup(item.group) === 'other') return false;
    if (typeof scope !== 'string' && !scope.has(item.group)) return false;
    return true;
  });
}

export interface RestoreMirror {
  scope: MirrorScope;
  candidates: readonly Item[];
}

/** 删除候选与勾选范围在执行前确定，确认后不再从本机状态重算。 */
export function prepareMirror(
  plan: RestorePlan, selected: ReadonlySet<string>, keepSelf: boolean, deleteUnclassified = false,
): RestoreMirror {
  const scope = mirrorScopeOf(plan.mode, plan.items, selected, deleteUnclassified);
  if (scope === null) return { scope, candidates: [] };
  // 跳过条目不在包里，但和勾选地址一样受保护。
  const guarded = new Set([...selected, ...plan.protected]);
  return { scope, candidates: mirrorCandidates(plan.local, guarded, keepSelf, scope) };
}

export interface FrozenRestoreMirror extends RestoreMirror {
  readonly modRemovals: ReadonlyMap<string, FrozenModRemoval>;
  readonly failures: readonly RestoreFailure[];
}

/** 执行确认之前冻结。只校验现有候选，不能把新出现的地址加入差集。 */
export async function freezeMirror(
  mirror: RestoreMirror, keepSelf: boolean, signal?: AbortSignal,
): Promise<FrozenRestoreMirror> {
  const candidates = mirror.candidates.map(item => Object.freeze({ ...item }));
  const mods = candidates.filter(item => parseAddr(item.addr)?.scheme === 'mod');
  const { removals, failures } = await freezeModRemovals(mods.map(item => item.addr), keepSelf, signal);
  return {
    scope: mirror.scope,
    candidates: Object.freeze(candidates.filter(item => parseAddr(item.addr)?.scheme !== 'mod' || removals.has(item.addr))),
    modRemovals: removals,
    failures: mods.flatMap(item => failures.has(item.addr)
      ? [{ category: categoryOfGroup(item.group), item: item.addr, error: failures.get(item.addr) }]
      : []),
  };
}

/** 删除预告：与镜像共用范围判定；执行确认前另行复核实际模组身份。 */
export function forecastDeletions(
  local: readonly Item[] | null,
  selected: ReadonlySet<string>,
  keepSelf: boolean,
  scope: MirrorScope,
): Partial<Record<Category, number>> {
  return countDeletions(mirrorCandidates(local, selected, keepSelf, scope));
}

export function countDeletions(candidates: readonly Item[]): Partial<Record<Category, number>> {
  const counts: Partial<Record<Category, number>> = {};
  for (const item of candidates) {
    const category = categoryOfGroup(item.group);
    counts[category] = (counts[category] ?? 0) + 1;
  }
  return counts;
}
