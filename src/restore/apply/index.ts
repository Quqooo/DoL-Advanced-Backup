import { isPlainRecord } from '../../core/guards';
import { legacyHasSave } from '../../core/legacy';
import { MOD_ORDER_ADDR, nameOfAddr, slotOfAddr } from '../../core/address';
import { isAbort, messageError, throwIfAborted } from '../../core/error';
import { verifySectionIndex } from '../plan/sections';
import { categoryOfGroup, type Item } from '../../core/item';
import type { Category } from '../../core/types';
import { progressPause, type Progress, type ProgressMeter } from '../../core/progress';
import { collectBlobRefs } from '../../pack/encode';
import { createDecoder } from '../../pack/decode';
import { validateEncoded } from '../../pack/validate';
import { databases } from '../../store/idb';
import { removePendingDrop } from '../../store/pending-drop';
import { loadBlobs, sectionDirectory } from '../bundle';
import { mirrorPlan } from '../clean';
import { freezeMirror, prepareMirror } from '../plan/mirror';
import type { DbSection, RestorePlan, RestoreReport } from '../types';
import { assertSelectedDbTargets } from '../db-targets';
import { applyDbs, openDbSections } from './dbs';
import { applyKeys } from './keys';
import { modAddrOf } from '../plan/items';
import { applyMods, readVerifiedMod, reconcileModOrder } from './mods';
import { applyLegacy, applySaves } from './saves';
import { categoriesOf, fail, warn, type ApplyInput, type ApplyState } from './state';

export type { ApplyInput } from './state';

/** 一步写一类数据；`kinds` 是它会碰的条目种类，用来在整步失败时反推受影响的分类 */
interface Step {
  /** 报告里给这条失败挂的分类 */
  category: Category;
  label: string;
  kinds: readonly Item['kind'][];
  run: () => Promise<void>;
}

/** 写入前逐库预检，只累计选中载荷引用的块。单库覆盖可移交一个独占对象图。 */
async function validatePayloads(
  plan: RestorePlan,
  selected: ReadonlySet<string>,
  signal?: AbortSignal,
  tick?: (info: ProgressMeter) => void,
): Promise<{ blobs: Map<string, Uint8Array>; reusable?: DbSection }> {
  throwIfAborted(signal);
  verifySectionIndex(plan.bundle, plan.sections);
  const blobs = new Map<string, Uint8Array>();
  const loadRefs = async (refs: Set<string>): Promise<void> => {
    for (const file of refs) if (blobs.has(file)) refs.delete(file);
    if (refs.size === 0) return;
    for (const [file, bytes] of await loadBlobs(plan.bundle, refs)) blobs.set(file, bytes);
    throwIfAborted(signal);
  };
  const resolve = (file: string): Uint8Array | null => blobs.get(file) ?? null;
  // v2 走结构校验，不建对象图；v1 仍是宽松解码，旧包里的写法不能被严格规则拒掉
  const format = plan.bundle.manifest.format === 1 ? 1 : 2;
  const check = (value: unknown, path: string, save = false): void => {
    const plain = format === 2
      ? validateEncoded(value, resolve, path) === 'Object'
      : isPlainRecord(createDecoder(1, resolve).decode(value));
    if (save && !plain) throw messageError('saveUndecodable');
  };
  const byAddr = new Map(plan.items.map(item => [item.addr, item]));
  const payloads: Item[] = [];
  for (const addr of selected) {
    const item = byAddr.get(addr);
    if (!item) throw messageError('bundleAddressMismatch');
    if (item.kind === 'save-legacy' && !legacyHasSave(plan.sections.saves?.legacy?.saves ?? null)) {
      throw messageError('saveUndecodable');
    }
    if (item.kind === 'save' || item.kind === 'idb' || item.kind === 'mod') payloads.push(item);
  }
  const mods = payloads.some(item => item.kind === 'mod')
    ? new Map(plan.bundle.manifest.mods.items.map(entry => [modAddrOf(entry), entry]))
    : undefined;
  const saves = payloads.some(item => item.kind === 'save') ? plan.sections.saves : undefined;
  const saveBySlot = new Map(saves?.saves.map(record => [record.slot, record]));
  const detailBySlot = new Map(saves?.details.map(record => [record.slot, record]));

  // 单库覆盖后立即消费预检对象。多选会让对象图在其他校验或写入期间驻留。
  const only = payloads[0];
  const { bundle } = plan;
  const reusableDb = selected.size === 1 && only?.kind === 'idb' && plan.mode === 'overwrite'
    && bundle.ownsParsedSections === true && bundle.manifest.format === 3
    && bundle.manifest.options.compression === 'standard'
    ? sectionDirectory(bundle.manifest).databases.get(nameOfAddr(only.addr) ?? '')
    : undefined;
  const reuse = reusableDb !== undefined && reusableDb.bytes >= 32 * 1024 * 1024;
  let reusable: DbSection | undefined;
  let sectionOf: Awaited<ReturnType<typeof openDbSections>> | undefined;
  const bytesOf = (item: Item): number => Math.max(1, item.bytes ?? 1);
  const totalWeight = payloads.reduce((sum, item) => sum + bytesOf(item), 0);
  const pause = progressPause();
  let done = 0;
  for (const item of payloads) {
    const addr = item.addr;
    const label = item.kind === 'idb' ? nameOfAddr(addr) ?? '' : item.label ?? addr;
    const weight = bytesOf(item);
    const update = (fraction: number, waiting = false, detail?: ProgressMeter['detail']): void =>
      tick?.({ ratio: (done + weight * fraction) / totalWeight, label, waiting, ...(detail ? { detail } : {}) });
    update(0, true);
    throwIfAborted(signal);
    const refs = new Set<string>();
    if (item.kind === 'mod') {
      // 逐份验证后释放。实际安装重新读包并验哈希，避免长期保留所有模组字节。
      const entry = mods?.get(addr);
      if (!entry) throw messageError('bundleAddressMismatch');
      await readVerifiedMod(bundle, entry, signal);
    } else if (item.kind === 'save') {
      const slot = slotOfAddr(addr);
      if (slot === null) throw messageError('bundleAddressMismatch');
      const record = saveBySlot.get(slot);
      if (!record) throw messageError('bundleAddressMismatch');
      const detail = detailBySlot.get(slot);
      const path = `save/${slot}`;
      collectBlobRefs(record.data, refs, path);
      if (detail) collectBlobRefs(detail.data, refs, `${path}/details`);
      await loadRefs(refs);
      check(record.data, path, true);
      if (detail) check(detail.data, `${path}/details`, true);
    } else {
      sectionOf ??= await openDbSections(plan);
      throwIfAborted(signal);
      const size = item.bytes ?? 0;
      const db = await sectionOf(label, tick && size > 0 ? bytes => update(0.4 * Math.min(1, bytes / size), bytes >= size,
        { unit: 'bytes', done: Math.min(bytes, size), total: size }) : undefined);
      throwIfAborted(signal);
      update(0.4, true);
      collectBlobRefs(db, refs, label);
      await loadRefs(refs);
      // 每条独立校验，不构造整库解码对象图。
      const total = db.stores.reduce((sum, store) => sum + store.records.length, 0);
      let checked = 0;
      for (const store of db.stores) {
        const path = `${label}/${store.name}`;
        // 简单键直接去重；日期、二进制与复合键须按浏览器的键相等规则比较。
        const simple = new Set<string | number>();
        const complex: IDBValidKey[] = [];
        for (const record of store.records) {
          const raw = record.key;
          const key = typeof raw === 'string' || typeof raw === 'number' ? raw : createDecoder(format, resolve).decode(raw);
          if (typeof key === 'string' || typeof key === 'number') {
            if (Number.isNaN(key) || simple.has(key)) throw messageError('dbRecordKeyMismatch', label, store.name);
            simple.add(key);
          } else {
            try {
              indexedDB.cmp(key as IDBValidKey, key as IDBValidKey);
            } catch {
              throw messageError('dbRecordKeyMismatch', label, store.name);
            }
            complex.push(key as IDBValidKey);
          }
          check(record.value, path);
          checked++;
          const nextFrame = pause();
          if (nextFrame) {
            update(0.55 + 0.45 * (checked / total), false, { unit: 'items', done: checked, total });
            await nextFrame;
            throwIfAborted(signal);
          }
        }
        complex.sort((a, b) => indexedDB.cmp(a, b));
        for (let i = 1; i < complex.length; i++) {
          if (indexedDB.cmp(complex[i - 1], complex[i]) === 0) throw messageError('dbRecordKeyMismatch', label, store.name);
        }
      }
      if (reuse) reusable = db;
    }
    update(1);
    done += weight;
    const nextFrame = pause();
    if (nextFrame) await nextFrame;
    throwIfAborted(signal);
  }
  return { blobs, ...(reusable ? { reusable } : {}) };
}

/**
 * 一步的代价按它要写入的字节数估算。没有字节数的条目按 1 计，
 * 避免一条整库被算成 0 份额，导致进度条在该步骤上不变化。
 */
function stepWeight(
  plan: RestorePlan,
  selected: ReadonlySet<string>,
  kinds: readonly Item['kind'][],
): number {
  const wanted = new Set<string>(kinds);
  let sum = 0;
  for (const item of plan.items) {
    if (!wanted.has(item.kind) || !selected.has(item.addr)) continue;
    sum += item.bytes ?? 1;
  }
  return sum;
}

export async function applyPlan(input: ApplyInput): Promise<RestoreReport> {
  throwIfAborted(input.signal);
  assertSelectedDbTargets(input.plan.items, input.selected);
  // 计划阶段只建树，分区是写入前才读的；直接调这里的路径（不经 restorePackage）也要补齐
  if (Object.keys(input.plan.sections).length === 0) {
    input.plan.sections = await input.plan.loadSections();
  }
  const report: RestoreReport = {
    mode: input.plan.mode,
    applied: {},
    skipped: {},
    failures: [],
    warnings: [...input.plan.warnings],
    deleted: {},
    skippedMirror: [],
    needsReload: false,
  };
  const LOAD_END = 0.28;
  const emit = (phase: Progress['phase'], ratio: number, label?: string, detail?: ProgressMeter['detail'], waiting = false): void => {
    input.onProgress?.({ phase, ratio: Math.min(1, ratio), ...(label ? { label } : {}), ...(detail ? { detail } : {}), waiting });
  };
  emit('validate', 0, undefined, undefined, true);
  const checked = await validatePayloads(input.plan, input.selected, input.signal,
    input.onProgress ? info => input.onProgress?.({ ...info, phase: 'validate', ratio: info.ratio * LOAD_END }) : undefined);
  emit('validate', LOAD_END);
  throwIfAborted(input.signal);

  const keepSelf = input.keepSelf !== false;
  const frozen = input.mirror ?? await freezeMirror(
    prepareMirror(input.plan, input.selected, keepSelf, !input.selfPack && input.deleteUnclassified === true),
    keepSelf, input.signal,
  );
  throwIfAborted(input.signal);
  await input.onBeforeWrite?.();
  throwIfAborted(input.signal);
  const { scope, candidates, modRemovals } = frozen;
  // 冻结失败的模组也要保留原启用/禁用意图。
  const droppedMods = new Set(
    [...candidates.filter(item => item.kind === 'mod').map(item => item.addr),
      ...frozen.failures.flatMap(item => typeof item.item === 'string' && item.item.startsWith('mod:') ? [item.item] : [])]
      .map(addr => nameOfAddr(addr))
      .filter((name): name is string => name !== null),
  );


  // Failure categories must agree with the local mirror candidates, regardless of package display grouping.
  const groups = input.plan.localGroups;
  const executionPlan = groups ? {
    ...input.plan,
    items: input.plan.items.map(item => {
      const group = groups.get(item.addr);
      return group && group !== item.group ? { ...item, group } : item;
    }),
  } : input.plan;
  const state: ApplyState = {
    plan: executionPlan,
    selected: input.selected,
    selfPack: input.selfPack === true,
    format: input.plan.bundle.manifest.format === 1 ? 1 : 2,
    resolve: file => checked.blobs.get(file) ?? null,
    ...(checked.reusable ? {
      takeValidatedDb(name: string) {
        if (checked.reusable?.name !== name) return undefined;
        const db = checked.reusable;
        delete checked.reusable;
        return db;
      },
    } : {}),
    report,
    ...(input.signal ? { signal: input.signal } : {}),
    dbNames: new Set((await databases()).map(item => item.name)),
    droppedMods,
    writtenDbs: new Set(),
  };

  throwIfAborted(input.signal);
  const steps: Step[] = [
    { category: 'saves', label: 'saves', kinds: ['save'], run: () => applySaves(state) },
    { category: 'saves', label: 'legacy', kinds: ['save-legacy'], run: () => applyLegacy(state) },
    { category: 'settings', label: 'keys', kinds: ['ls', 'ss'], run: () => applyKeys(state) },
    { category: 'other', label: 'idb', kinds: ['idb'], run: () => applyDbs(state) },
    { category: 'mods', label: 'mods', kinds: ['mod', 'mod-list'], run: () => applyMods(state) },
  ];
  /** 整步抛错时它可能碰过的全部分类：镜像据此跳过，不能只看 `failures` 里那一条 */
  const stepFailures: Category[] = [];

  // 每一步按它要写的字节数分份额：整库 150 MB，键只有几百 KB，平分会让进度条在整库上停住
  const weights = steps.map(step => stepWeight(input.plan, input.selected, step.kinds));
  const mirrorWeight = scope !== null && candidates.length > 0 ? Math.max(...weights, 1) * 0.35 : 0;
  const reconcile = droppedMods.size > 0 || categoriesOf(state, ['mod', 'mod-list']).length > 0;
  const listWeight = reconcile ? Math.max(...weights, 1) * 0.08 : 0;
  const totalWeight = weights.reduce((sum, value) => sum + value, 0) + mirrorWeight + listWeight || 1;
  const spanOf = (weight: number): number => (1 - LOAD_END) * (weight / totalWeight);
  let base = LOAD_END;

  let started = false;
  try {
    for (const [index, step] of steps.entries()) {
      if (input.signal?.aborted) break;
      const span = spanOf(weights[index]);
      if (categoriesOf(state, step.kinds).length > 0) {
        state.tick = (fraction, label, detail, waiting) =>
          emit('apply', base + span * Math.min(1, Math.max(0, fraction)), label ?? step.label, detail, waiting);
        emit('apply', base, step.label, undefined, true);
        if (input.signal?.aborted) break;
        started = true;
        try {
          await step.run();
        } catch (error) {
          if (!(input.signal?.aborted && isAbort(error))) {
            fail(report, step.category, step.label, error);
            stepFailures.push(...categoriesOf(state, step.kinds));
          }
        }
      }
      if (input.signal?.aborted) break;
      base += span;
      if (span > 0) emit('apply', base, step.label);
    }

    if (scope !== null && !input.signal?.aborted) {
      if (mirrorWeight > 0) emit('remove', base, undefined, undefined, true);
      if (!input.signal?.aborted) {
        // 逐条失败与整步失败都要算：前者记在条目的分类上，后者由步骤自己声明
        const failed = new Set<Category>([...report.failures.map(item => item.category), ...stepFailures]);
        started ||= candidates.some(item => !failed.has(categoryOfGroup(item.group)));
        const mirror = await mirrorPlan({
          candidates,
          modRemovals,
          failed,
          selfPack: state.selfPack,
          ...(input.onProgress ? { onProgress: (done: number, total: number, addr: string) =>
            emit('remove', base + spanOf(mirrorWeight) * (done / total), addr, { unit: 'items', done, total }, done < total) } : {}),
          ...(input.signal ? { signal: input.signal } : {}),
        });
        Object.assign(report.deleted, mirror.deleted);
        report.failures.push(...mirror.failures);
        if (mirror.cancelled) report.cancelled = true;
        report.skippedMirror = mirror.skipped;
        if (mirror.skipped.length > 0) {
          warn(report, { code: 'mirror-skipped', detail: mirror.skipped.join(', ') });
        }
        if (Object.values(mirror.deleted).some(value => (value ?? 0) > 0)) report.needsReload = true;
        base += spanOf(mirrorWeight);
      }
    }

    report.failures.push(...frozen.failures);

    // 取消后不能开新的写事务；镜像前没有从列表中预删候选，不需要在取消时补写。
    if (!input.signal?.aborted && reconcile) emit('reconcile', base, undefined, undefined, true);
    if (!input.signal?.aborted && reconcile) {
      started = true;
      const preserveMissingOrder = candidates.some(item => item.addr === MOD_ORDER_ADDR);
      await reconcileModOrder(state, preserveMissingOrder).catch(error => {
        if (!(input.signal?.aborted && isAbort(error))) fail(report, 'mods', 'mods', error);
      });
    }
  } finally {
    // 即使后续取消，已经写回的库不能仍排队等重载删除。
    if (state.writtenDbs.size > 0) removePendingDrop(state.writtenDbs);
  }

  if (input.signal?.aborted) {
    if (!started) throwIfAborted(input.signal);
    report.cancelled = true;
  } else {
    emit(reconcile ? 'reconcile' : scope !== null && mirrorWeight > 0 ? 'remove' : 'apply', 1);
  }
  return report;
}
