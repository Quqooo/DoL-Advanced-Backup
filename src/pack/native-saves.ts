import { messageError, throwIfAborted } from '../core/error';
import { formatCompactStamp } from '../core/format';
import { progressPause } from '../core/progress';
import { exportNativeSave, parseLegacyNativeSaves, type NativeSaveSource } from '../host/native-save';
import type { SaveRecord } from '../store/saves';
import type { NativeSaveFailure } from './types';
import type { ZipEntry } from './zip';

export async function collectNativeSaves(
  picked: readonly SaveRecord[],
  details: ReadonlyMap<number, Record<string, unknown>>,
  legacy: string | null,
  at: Date,
  announce: (file: string) => void,
  signal?: AbortSignal,
): Promise<{ entries: ZipEntry[]; failures: NativeSaveFailure[] }> {
  const entries: ZipEntry[] = [];
  const failures: NativeSaveFailure[] = [];
  const stamp = formatCompactStamp(at);
  const pause = progressPause();
  const collect = async (dir: string, slot: string, source: NativeSaveSource): Promise<void> => {
    throwIfAborted(signal);
    const name = `${slot}-DoL-${stamp}`;
    const file = `${dir}${name}.save`;
    announce(file);
    const native = exportNativeSave(source, name);
    if ('error' in native) failures.push({ file, error: native.error });
    // 游戏已经压缩过，ZIP 按原样保存，方便用普通解压软件提取。
    else entries.push({ name: file, data: new Uint8Array(await native.blob.arrayBuffer()), method: 0 });
    await pause();
    throwIfAborted(signal);
  };

  for (const record of picked) {
    await collect('saves/', record.slot === 0 ? 'Auto' : `#${record.slot}`, {
      data: record.data,
      idx: details.get(record.slot)?.idx,
    });
  }
  if (legacy !== null) {
    const dir = 'saves/legacy/';
    let saves: { autosave?: unknown; slots?: unknown } | null = null;
    try {
      const parsed = parseLegacyNativeSaves(legacy);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw messageError('nativeSaveInvalid');
      saves = parsed;
    } catch (error) {
      failures.push({ file: dir, error });
    }
    if (saves) {
      const collectLegacy = async (slot: string, value: unknown): Promise<void> => {
        if (value == null) return;
        const save = value as { state?: unknown; idx?: unknown; metadata?: unknown };
        await collect(dir, slot, { data: save.state, idx: save.idx || '', metadata: save.metadata, legacy: true });
      };
      await collectLegacy('Auto', saves.autosave);
      if (Array.isArray(saves.slots)) {
        for (const [slot, value] of saves.slots.entries()) await collectLegacy(`#${slot + 1}`, value);
      } else {
        failures.push({ file: dir, error: messageError('nativeSaveInvalid') });
      }
    }
  }
  return { entries, failures };
}
