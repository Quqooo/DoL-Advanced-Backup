import { parseAddr } from '../core/address';
import { abortError, messageError, throwIfAborted } from '../core/error';
import type { Item } from '../core/item';
import { verifySectionIndex } from './plan/sections';
import type { Category, RestoreMode } from '../core/types';
import type { Progress } from '../core/progress';
import { modKeys } from '../store/modkeys';
import { countDeletions, freezeMirror, prepareMirror } from './plan/mirror';
import { applyPlan } from './apply';
import { assertSelectedDbTargets } from './db-targets';
import { openBundle, type Bundle } from './bundle';
import { planRestore } from './plan';
import type { RestorePlan, RestoreReport } from './types';

/**
 * 恢复域只有一个入口：`restorePackage`。
 * 解包、计划、写入分属三个子模块，调用方按需直接引它们，不在这里转手。
 */

export interface RestoreInput {
  /** 二选一：给来源（字节或 Blob）就现开，给已打开的包就直接用（内嵌恢复脚本走后者） */
  source?: Uint8Array | Blob;
  bundle?: Bundle;
  mode: RestoreMode;
  /** 不给就恢复包内全部可用地址 */
  selected?: ReadonlySet<string>;
  /** 干净恢复下本模组及其数据是否豁免删除；缺省豁免 */
  keepSelf?: boolean;
  /** 干净恢复是否允许删除未分类数据，恢复包固定保留。 */
  deleteUnclassified?: boolean;
  /** 这次恢复由恢复包自己发起：包里那份正本要照装，不按「不覆盖自己」跳过 */
  selfPack?: boolean;
  /** 一次性恢复壳的强身份；进入写入阶段前排除存储中的同一份壳。 */
  resolveSelfPackNames?: () => Promise<ReadonlySet<string>>;
  /** 本机现状：删除预告与镜像都靠它做差集 */
  scanned?: { items: Item[] } | null;
  /** 用本次执行的候选确认删除范围，取消时不再读取分区载荷。 */
  confirmDeletions?: (deletions: Readonly<Partial<Record<Category, number>>>) => Promise<boolean>;
  /** 解包及结构检查完成后，创建自动快照。 */
  onBeforeWrite?: (plan: RestorePlan, deletions: Readonly<Partial<Record<Category, number>>>) => Promise<void>;
  /** 比对、解包各自按 0..1 计，预检与写入等阶段共用一个 0..1 区间。 */
  onProgress?: (progress: Progress) => void;
  signal?: AbortSignal;
}

export interface RestoreOutcome {
  plan: RestorePlan;
  report: RestoreReport;
}

export async function restorePackage(input: RestoreInput): Promise<RestoreOutcome> {
  throwIfAborted(input.signal);
  const bundle: Bundle = input.bundle ?? (await openBundle(input.source!));
  const progress = input.onProgress;
  const plan = await planRestore({
    bundle,
    mode: input.mode,
    scanned: input.scanned,
    ...(progress ? { onProgress: (ratio: number) => progress({ phase: 'compare', ratio: ratio * 0.45 }) } : {}),
  });
  throwIfAborted(input.signal);
  const selected = input.selected ?? plan.available;
  assertSelectedDbTargets(plan.items, selected);
  const keepSelf = input.keepSelf !== false;
  const draft = prepareMirror(plan, selected, keepSelf, !input.selfPack && input.deleteUnclassified === true);
  progress?.({ phase: 'compare', ratio: 0.45, waiting: true });
  let mirror = await freezeMirror(draft, keepSelf, input.signal);
  if (input.resolveSelfPackNames) {
    const { localList, localPrefix } = modKeys();
    const storedName = (addr: string): string | undefined => {
      const target = parseAddr(addr);
      if (target?.scheme === 'mod') return target.name;
      if (target?.scheme === 'ls' && target.name !== localList && target.name.startsWith(localPrefix)) {
        return target.name.slice(localPrefix.length);
      }
      return undefined;
    };
    const writes = [...selected].map(storedName).filter(name => name !== undefined);
    if (writes.length > 0 || draft.candidates.some(item => storedName(item.addr) !== undefined)) {
      // 在冻结之后认壳：其后若同名异内容替换，镜像仍须通过冻结时的层/内容复核。
      const names = await input.resolveSelfPackNames();
      const conflict = writes.find(name => names.has(name));
      if (conflict !== undefined) throw messageError('selfPackTarget', conflict);
      const keeps = (addr: string): boolean => {
        const name = storedName(addr);
        return name !== undefined && names.has(name);
      };
      mirror = {
        ...mirror,
        candidates: mirror.candidates.filter(item => !keeps(item.addr)),
        modRemovals: new Map([...mirror.modRemovals].filter(([addr]) => !keeps(addr))),
        failures: mirror.failures.filter(failure => typeof failure.item !== 'string' || !keeps(failure.item)),
      };
    }
  }
  throwIfAborted(input.signal);
  const deletions = countDeletions(mirror.candidates);
  if (input.confirmDeletions && mirror.candidates.length > 0) {
    progress?.({ phase: 'confirm', ratio: 1, waiting: true });
    if (!await input.confirmDeletions(deletions)) throw abortError();
  } else {
    progress?.({ phase: 'compare', ratio: 1 });
  }
  throwIfAborted(input.signal);
  progress?.({ phase: 'unpack', ratio: 0, waiting: true });
  plan.sections = await plan.loadSections(
    progress ? info => progress({ ...info, phase: 'unpack' }) : undefined,
  );
  verifySectionIndex(bundle, plan.sections);
  throwIfAborted(input.signal);
  const report = await applyPlan({
    plan,
    selected,
    mirror,
    onBeforeWrite: async () => { await input.onBeforeWrite?.(plan, deletions); },
    ...(input.selfPack ? { selfPack: true } : {}),
    ...(input.keepSelf === false ? { keepSelf: false } : {}),
    ...(progress ? { onProgress: progress } : {}),
    ...(input.signal ? { signal: input.signal } : {}),
  });
  return { plan, report };
}
