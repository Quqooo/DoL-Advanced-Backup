import { isAbort, messageError, messageOf, throwIfAborted } from '../core/error';
import type { Category, RestoreMode } from '../core/types';
import type { Item } from '../core/item';
import { base64ToBytes } from '../core/format';
import { inProgressRange, type Progress } from '../core/progress';
import { gameVersion } from '../host/env';
import { dbName, dbNameReady, waitForDbName } from '../host/game';
import { summarize } from '../restore/report';
import { restorePackage, type RestoreInput } from '../restore';
import type { RestoreFailure, RestorePlan } from '../restore/types';
import type { MappingTable } from '../core/mapping';
import { openBundle, type Bundle } from '../restore/bundle';
import { planRestore } from '../restore/plan';
import { countDeletions, prepareMirror } from '../restore/plan/mirror';
import { confirmedModDb } from '../store/modkeys';
import { readPrefs } from '../store/prefs';
import { useGameDb } from '../store/saves';
import { autoSnapshot } from '../snapshot/auto';
import { askSkipUnsupported } from './unsupported-choice';
import { incompleteGroups } from '../snapshot';
import { scan } from './scan';
import { resetScan } from './session';

const VERSION = __ADVBK_VERSION__;

const BAND = {
  open: [0, 0.05],
  scan: [0.05, 0.14],
  compare: [0.14, 0.22],
} as const;

export interface ImportRequest {
  /** 字节或 Blob：Blob 走按需切片，恢复大包时不占一整份连续缓冲 */
  source?: Uint8Array | Blob;
  /** 旧名，等价于 `source`；对外 API 已发布，保留以兼容已有调用方 */
  bytes?: Uint8Array;
  /** 不给就用偏好里的默认模式 */
  mode?: RestoreMode;
  /** 不给就恢复包内全部可用地址 */
  selected?: Iterable<string>;
  /** 干净恢复下本模组及其数据是否豁免删除；不给就看偏好（默认豁免） */
  keepSelf?: boolean;
  /** 干净恢复是否允许删除未勾选的「其他」数据。 */
  deleteUnclassified?: boolean;
  /** 由恢复包自己发起：包里那份正本要照装 */
  selfPack?: boolean;
  onProgress?: (progress: Progress) => void;
  signal?: AbortSignal;
}

export interface ImportResult {
  mode: RestoreMode;
  applied: number;
  skipped: number;
  failed: number;
  /** 干净恢复删掉的条目数 */
  deleted: number;
  warnings: number;
  /** 失败项：行名 + 原始异常，文案由界面按语言渲染 */
  failures: readonly RestoreFailure[];
  /** 自动快照时扫描为空（没有可备份的内容），恢复照常进行 */
  snapshotEmpty?: boolean;
  /** 回滚点已写成，但清理旧自动槽失败 */
  snapshotTrimFailed?: unknown;
  needsReload: boolean;
  cancelled?: true;
}

/** 只读包、不动存储：界面用它先算「将删除 N 项」与警告 */
export async function inspectPackage(
  source: Uint8Array | Blob,
  mode?: RestoreMode,
  onItems?: (items: readonly Item[], mapping: MappingTable) => void,
) {
  const bundle = await openBundle(source);
  // 本机扫描与建树并行：建树只读 manifest 里的索引，两者都用不着对方
  const scanned = scan(true);
  // 它要到各段读完才被 await：这段空档里失败不能算成未处理的拒绝
  scanned.catch(() => undefined);
  return planRestore({
    bundle,
    mode: mode ?? readPrefs().restoreMode,
    scanned,
    ...(onItems ? { onItems } : {}),
  });
}

type ImportExecution = Omit<ImportRequest, 'source' | 'bytes'> & {
  /** 面板按执行扫描的差集确认。编程接口直接执行，不弹对话框。 */
  confirmDeletions?: RestoreInput['confirmDeletions'];
  resolveSelfPackNames?: () => Promise<ReadonlySet<string>>;
};

export type ImportBundleRequest = ImportExecution & { bundle: Bundle };

export let importRunning = false;

/** 恢复写入必须互斥；只读预览不占这把锁。 */
async function exclusiveImport<T>(task: () => Promise<T>): Promise<T> {
  if (importRunning) throw messageError('importBusy');
  importRunning = true;
  try {
    return await task();
  } finally {
    importRunning = false;
  }
}

/** 恢复面板与内嵌脚本复用已打开的包。 */
export async function importBundle(request: ImportBundleRequest): Promise<ImportResult> {
  return exclusiveImport(async () => {
    try {
      return await runImport(request.bundle, request);
    } finally {
      request.bundle.releaseLegacyIdb?.();
    }
  });
}

export async function importPackage(request: ImportRequest): Promise<ImportResult> {
  const source = request.source ?? request.bytes;
  if (!source) throw messageError('importNoSource');
  return exclusiveImport(async () => {
    request.onProgress?.({ phase: 'open', ratio: BAND.open[0], waiting: true });
    throwIfAborted(request.signal);
    const bundle = await openBundle(source);
    throwIfAborted(request.signal);
    request.onProgress?.({ phase: 'open', ratio: BAND.open[1] });
    return runImport(bundle, request);
  });
}

/** 自动快照遇到不支持的类型时先问用户：跳过会留下不完整的回滚点 */
async function autoSnapshotWithChoice(
  scanned: Awaited<ReturnType<typeof scan>>, signal?: AbortSignal, onProgress?: (info: Progress) => void,
): Promise<Awaited<ReturnType<typeof autoSnapshot>>> {
  const input = {
    scanned, game: gameVersion(), mod: VERSION,
    ...(signal ? { signal } : {}), ...(onProgress ? { onProgress } : {}),
  };
  try {
    return await autoSnapshot(input);
  } catch (error) {
    if (isAbort(error)) throw error;
    throwIfAborted(signal);
    if (!(await askSkipUnsupported(error))) throw error;
    throwIfAborted(signal);
    return autoSnapshot({ ...input, onUnsupported: 'skip' });
  }
}

async function runImport(bundle: Bundle, request: ImportExecution): Promise<ImportResult> {
  const emit = (info: Progress): void => request.onProgress?.(info);
  // 恢复包在 inject_early 阶段就跑到这里，`idb.init(Story.domId)` 可能还没执行：
  // 先等库名定下来，否则扫描的跳过名单与写入目标都会落在占位库上
  emit({ phase: 'scan', ratio: BAND.scan[0], waiting: true });
  throwIfAborted(request.signal);
  await waitForDbName();
  throwIfAborted(request.signal);
  useGameDb(dbName(), dbNameReady());
  const prefs = readPrefs();
  const mode = request.mode ?? prefs.restoreMode;
  // 库名没定下来时干净恢复的删除边界不可信：拒绝执行，让用户重载后再试
  if (mode === 'clean') {
    if (!dbNameReady()) throw messageError('dbNameUnknown');
    if (confirmedModDb() === null) throw messageError('hostDbUnknown', 'ModLoader');
  }
  // 干净恢复的「保留本模组」：调用方没指定就跟随偏好（默认开）
  const keepSelf = request.keepSelf ?? prefs.keepSelf;
  const snapshotEnabled = !request.selfPack && prefs.autoSnapshot;
  const unpackEnd = bundle.manifest.format >= 3 ? 0.28 : 0.4;
  const snapshotShare = snapshotEnabled ? 0.2 : 0;
  let snapshotStart = unpackEnd;
  const afterUnpack = (ratio: number): number => unpackEnd + ratio * (1 - unpackEnd - snapshotShare);

  // 归属与镜像都按地址算，拿旧扫描会漏掉刚出现的键
  throwIfAborted(request.signal);
  const scanned = await scan(true, undefined, request.onProgress ? (done, total) => {
    emit(inProgressRange({ phase: 'scan', ratio: done / total, waiting: done < total,
      detail: { unit: 'items', done, total } }, ...BAND.scan));
  } : undefined);
  throwIfAborted(request.signal);
  /**
   * 干净恢复按勾选集镜像：扫描不完整时无法确定本机数据与删除范围。
   * 其余模式要么不删，要么只删包内那三组——缺失只会少删，不会多删。
   */
  const incomplete = incompleteGroups(scanned);
  if (mode === 'clean' && incomplete > 0) throw messageError('scanIncomplete', incomplete);
  let snapshotEmpty = false;
  let snapshotTrimFailed: unknown;

  let writing = false;
  let report: Awaited<ReturnType<typeof restorePackage>>['report'];
  try {
    ({ report } = await restorePackage({
      bundle,
      mode,
      ...(request.selfPack ? { selfPack: true } : {}),
      ...(request.resolveSelfPackNames ? { resolveSelfPackNames: request.resolveSelfPackNames } : {}),
      ...(request.selected ? { selected: new Set(request.selected) } : {}),
      ...(keepSelf ? {} : { keepSelf: false }),
      ...(request.deleteUnclassified === true ? { deleteUnclassified: true } : {}),
      scanned,
      ...(request.confirmDeletions ? { confirmDeletions: request.confirmDeletions } : {}),
      onBeforeWrite: async () => {
        throwIfAborted(request.signal);
        // 恢复包自己跑恢复时不建回滚点：它是一次性的壳，恢复完就卸载自己，没有界面能用上这份快照；
        // 包里若带着快照库，随后的写入还会把它冲掉（`skipsDb` 的 selfPack 例外）。
        if (!snapshotEnabled) return;
        const snapshotEnd = snapshotStart + snapshotShare;
        emit({ phase: 'snapshot', ratio: snapshotStart, waiting: true });
        let snapshotRatio = snapshotStart;
        try {
          const snap = await autoSnapshotWithChoice(scanned, request.signal, request.onProgress ? info => {
            const event = inProgressRange(info, snapshotStart, snapshotEnd);
            // 用户确认跳过后可从头重做快照，整体进度仍保持单调。
            snapshotRatio = Math.max(snapshotRatio, event.ratio);
            emit({ ...event, ratio: snapshotRatio, context: 'snapshot' });
          } : undefined);
          // 扫描为空只是没有可备份的内容；恢复照常，界面提示一次
          if (snap.meta === null) snapshotEmpty = true;
          if (snap.trimError) snapshotTrimFailed = snap.trimError;
        } catch (error) {
          if (isAbort(error)) throw error;
          // 留不下回滚点就不动手：四种模式一致。干净恢复会删数据，其它模式也会覆盖本机内容
          throw messageError('importSnapshotFailed', error instanceof Error ? error : messageOf(error));
        }
        emit({ phase: 'snapshot', ratio: snapshotEnd });
      },
      onProgress: progress => {
        // applySaves 先写完所有选中槽位，其后任何取消点都可能已经留下部分写入
        if (progress.phase === 'apply' || progress.phase === 'remove' || progress.phase === 'reconcile') writing = true;
        if (progress.phase === 'compare' || progress.phase === 'confirm') emit(inProgressRange(progress, ...BAND.compare));
        else if (progress.phase === 'unpack') emit(inProgressRange(progress, BAND.compare[1], unpackEnd));
        else if (progress.phase === 'validate') {
          snapshotStart = afterUnpack(progress.ratio);
          emit({ ...progress, ratio: snapshotStart });
        } else emit({ ...progress, ratio: afterUnpack(progress.ratio) + snapshotShare });
      },
      ...(request.signal ? { signal: request.signal } : {}),
    }));
  } finally {
    // 已进入写入阶段就不能保留旧扫描：失败或取消可能发生在部分写入之后
    if (writing) resetScan();
  }

  const summary = summarize(report);
  const deleted = Object.values(report.deleted).reduce<number>((sum, value) => sum + (value ?? 0), 0);
  return {
    mode,
    applied: summary.applied,
    skipped: summary.skipped,
    failed: summary.failed,
    deleted,
    warnings: summary.warnings,
    failures: report.failures,
    ...(snapshotEmpty ? { snapshotEmpty } : {}),
    ...(snapshotTrimFailed ? { snapshotTrimFailed } : {}),
    needsReload: report.needsReload,
    ...(report.cancelled ? { cancelled: true } : {}),
  };
}

/** e2e 与排查用：base64 直传，省去文件选择器 */
export async function importBase64(base64: string, mode?: RestoreMode): Promise<ImportResult> {
  return importPackage({ source: base64ToBytes(base64), ...(mode ? { mode } : {}) });
}

/**
 * 干净恢复的删除预告
 *
 * 放在 app 层是因为判据在 `restore/plan/mirror.ts`，而界面不直接碰 restore——
 * 两边用同一个函数，摘要上的数字才不会和实际删的对不上。
 */
export function deletionsOf(
  plan: RestorePlan,
  selected: Iterable<string>,
  keepSelf: boolean,
  deleteUnclassified = false,
): Partial<Record<Category, number>> {
  return countDeletions(prepareMirror(plan, new Set(selected), keepSelf, deleteUnclassified).candidates);
}
