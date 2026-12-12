import type { RestoreMode } from '../core/types';
import { messageError, throwIfAborted } from '../core/error';
import { inProgressRange, type Progress } from '../core/progress';
import { byteLengthOf, bytesToBase64 } from '../core/format';
import { RESTORE_MOD_NAME, SELF_PACK_INNER } from '../core/constants';
import { writeModPackTo } from '../core/modpack';
import type { ByteSink } from '../core/sink';
import { gameVersion, storageEstimate } from '../host/env';
import { openSink, type SaveMethod } from '../host/download';
import { readSelfScript } from '../host/self';
import { selfFiles } from '../pack/selfboot';
import {
  clearAllSnapshots,
  createSnapshot,
  deleteSnapshotById,
  listSnapshotEntries,
  loadSnapshot,
  bytesOfPayload,
  renameSnapshot,
  snapshotFileName,
  type SnapshotMeta,
} from '../snapshot';
import { getSnapshotMeta } from '../store/snapshots';
import { importPackage, type ImportResult } from './import';
import { scan } from './scan';
import { askSkipUnsupported } from './unsupported-choice';

const VERSION = __ADVBK_VERSION__;

/** 扫描占整条创建流程的份额；剩下的主要是打包，写进快照库只是最后一步 */
const SCAN_SHARE = 0.08;

export type { SnapshotMeta } from '../snapshot';

export interface SnapshotUsage {
  count: number;
  bytes: number;
  quota: number;
  usage: number;
}

export function snapshotList(): Promise<SnapshotMeta[]> {
  return listSnapshotEntries();
}

export interface SnapshotCreateHooks {
  onProgress?: (progress: Progress) => void;
  signal?: AbortSignal;
}

/** 手动快照恒为全量：它要能独立退回，少一类数据就退不干净 */
export async function snapshotCreate(label?: string, hooks: SnapshotCreateHooks = {}): Promise<SnapshotMeta> {
  // 扫描也占一截进度：装了几百个模组时它要重读三个存储层，不是瞬时的
  hooks.onProgress?.({ phase: 'scan', ratio: 0 });
  throwIfAborted(hooks.signal);
  const scanned = await scan(true);
  throwIfAborted(hooks.signal);
  const run = (onUnsupported?: 'skip'): Promise<SnapshotMeta> => createSnapshot({
    kind: 'manual',
    scanned,
    ...(label ? { label } : {}),
    game: gameVersion(),
    mod: VERSION,
    ...(onUnsupported ? { onUnsupported } : {}),
    ...(hooks.onProgress
      ? {
          onProgress: info =>
            hooks.onProgress?.({ ...info, ratio: SCAN_SHARE + info.ratio * (1 - SCAN_SHARE) }),
        }
      : {}),
    ...(hooks.signal ? { signal: hooks.signal } : {}),
  });
  try {
    return await run();
  } catch (error) {
    // 手动快照同样先问：跳过会生成一份不完整的回滚点，得由用户决定
    throwIfAborted(hooks.signal);
    const skip = await askSkipUnsupported(error);
    throwIfAborted(hooks.signal);
    if (!skip) throw error;
    return run('skip');
  }
}

/** 快照原始 payload：恢复路径直接交给导入，不展开成字节 */
export async function snapshotSource(id: number): Promise<Uint8Array | Blob | null> {
  const loaded = await loadSnapshot(id);
  return loaded?.payload ?? null;
}

/** e2e 与排查用：快照 payload 直接给 base64，省去落盘 */
export async function snapshotBase64(id: number): Promise<{ name: string; base64: string } | null> {
  const loaded = await loadSnapshot(id);
  if (!loaded) return null;
  return { name: snapshotFileName(loaded.meta), base64: bytesToBase64(await bytesOfPayload(loaded.payload)) };
}

export async function snapshotRestore(
  id: number,
  mode: RestoreMode,
  onProgress?: (progress: Progress) => void,
): Promise<ImportResult> {
  const loaded = await loadSnapshot(id);
  if (!loaded) throw messageError('snapshotMissing');
  // 直接给 payload：快照是全量 STORE，展开成字节会额外占用一份几十 MB 的连续缓冲
  return importPackage({ source: loaded.payload, mode, ...(onProgress ? { onProgress } : {}) });
}

/** 传输 payload 的块大小：够大（省调用开销），又不至于让 Blob 分块太碎 */
const PAYLOAD_CHUNK = 4 * 1024 * 1024;

/** 把快照本体按块交给落点：payload 可能是 Blob，展开成整包字节会多占一份 */
async function copyPayload(payload: Uint8Array | Blob, sink: ByteSink): Promise<void> {
  if (payload instanceof Uint8Array) {
    for (let at = 0; at < payload.length; at += PAYLOAD_CHUNK) {
      await sink.write(payload.subarray(at, Math.min(at + PAYLOAD_CHUNK, payload.length)));
    }
    return;
  }
  const reader = payload.stream().getReader();
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value.length > 0) await sink.write(value);
    }
  } catch (error) {
    await reader.cancel().catch(() => undefined);
    throw error;
  } finally {
    reader.releaseLock();
  }
}

export async function snapshotExport(
  id: number,
  opts: { wrap?: boolean; onProgress?: (info: Progress) => void; signal?: AbortSignal } = {},
): Promise<{ name: string; bytes: number; method: SaveMethod }> {
  opts.onProgress?.({ phase: 'open', ratio: 0, waiting: true });
  // 先读元信息、先定落盘句柄，再去读取字节：快照是全量 STORE，读几十 MB 要好几秒，
  // 等读完再打开选择器，用户手势已经过期，会静默退回下载链接。
  // 「要不要包装」由面板在进这里之前问完（meta.bytes 就够判断，不必先读字节），
  // 确认按钮本身就是新手势，选择器可以放心开。
  const meta = await getSnapshotMeta(id);
  if (!meta) throw messageError('snapshotMissing');
  let name = snapshotFileName(meta);
  if (opts.wrap) name = name.replace(/\.zip$/, '-modpack.zip');
  opts.onProgress?.({ phase: 'pick', ratio: 0, waiting: true });
  let payloadEnd = 0.94;
  const sink = await openSink(name, {
    ...(opts.onProgress ? { onProgress: info => opts.onProgress?.(inProgressRange(info, payloadEnd, 1)) } : {}),
    ...(opts.signal ? { signal: opts.signal } : {}),
  });
  if (sink.method === 'cordova') payloadEnd = 0.75;
  // 逐块写：容器与不包装都按已知长度直接落盘，不再先拼一份整包字节（峰值约 2× → 约 1×）
  const stream = sink.stream();
  try {
    throwIfAborted(opts.signal);
    const payloadStart = 0.08;
    opts.onProgress?.({ phase: 'open', ratio: 0, waiting: true });
    // 读 payload 也可能失败（快照在选中之后被删掉）：句柄已经定了，同样要收掉
    const loaded = await loadSnapshot(id);
    if (!loaded) throw messageError('snapshotMissing');
    const payload = loaded.payload;
    const total = byteLengthOf(payload);
    let copied = 0;
    const copy = (target: ByteSink): Promise<void> => copyPayload(payload, {
      async write(chunk) {
        throwIfAborted(opts.signal);
        await target.write(chunk);
        copied += chunk.byteLength;
        opts.onProgress?.({
          phase: 'assemble',
          ratio: payloadStart + (payloadEnd - payloadStart) * copied / Math.max(1, total),
          detail: { unit: 'bytes', done: copied, total },
        });
      },
    });
    opts.onProgress?.({ phase: 'assemble', ratio: payloadStart, waiting: true });
    let bytes: number;
    if (opts.wrap) {
      // 容器要能当模组加载才有意义：boot.json 与执行脚本从自己 zip 里原样抄，
      // 快照本体进 pack.zip。脚本读不到（注入环境）就给不出合法容器，明确报错。
      const script = await readSelfScript();
      if (!script) throw messageError('snapshotNoScript');
      bytes = await writeModPackTo(
        stream,
        [
          ...selfFiles(script, VERSION),
          { name: 'README.txt', bytes: new TextEncoder().encode('Advanced Backup snapshot · pack.zip\n') },
          { name: SELF_PACK_INNER, length: total, write: copy },
        ],
        RESTORE_MOD_NAME,
      );
    } else {
      bytes = total;
      await copy(stream);
    }
    throwIfAborted(opts.signal);
    opts.onProgress?.({ phase: 'write', ratio: payloadEnd, label: name, waiting: true });
    await stream.close(name);
    opts.onProgress?.({ phase: 'write', ratio: 1 });
    return { name, bytes, method: sink.method };
  } catch (error) {
    await stream.abort().catch(() => undefined);
    throw error;
  }
}

export function snapshotRename(id: number, label: string): Promise<boolean> {
  return renameSnapshot(id, label);
}

export function snapshotRemove(id: number): Promise<void> {
  return deleteSnapshotById(id);
}

export function snapshotClear(kind?: 'auto' | 'manual'): Promise<number> {
  return clearAllSnapshots(kind);
}

export async function snapshotUsage(): Promise<SnapshotUsage> {
  const rows = await listSnapshotEntries();
  const estimate = await storageEstimate();
  return {
    count: rows.length,
    bytes: rows.reduce((sum, row) => sum + (row.bytes || 0), 0),
    quota: estimate?.quota ?? 0,
    usage: estimate?.usage ?? 0,
  };
}
