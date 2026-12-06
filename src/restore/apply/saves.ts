import { slotOfAddr } from '../../core/address';
import { messageError, throwIfAborted } from '../../core/error';
import type { Item } from '../../core/item';
import { progressPause } from '../../core/progress';
import { createDecoder } from '../../pack/decode';
import {
  readLegacy,
  writeLegacy,
  writeSaves,
  type SaveRecord,
} from '../../store/saves';
import { bump, fail, picked, type ApplyState } from './state';

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

export async function applySaves(state: ApplyState): Promise<void> {
  const items = picked(state, 'save');
  if (items.length === 0) return;
  const section = state.plan.sections.saves;
  if (!section) return;

  const writes: SaveRecord[] = [];
  const detailWrites: SaveRecord[] = [];
  const applied: Item[] = [];
  // 手动槽没有数量上限：逐条在分区里查找会变成平方级，先按槽号索引
  const recordBySlot = new Map(section.saves.map(entry => [entry.slot, entry]));
  const detailBySlot = new Map(section.details.map(entry => [entry.slot, entry]));

  let seen = 0;
  const pause = progressPause();
  for (const item of items) {
    state.tick?.(0.75 * seen / items.length, item.label ?? item.addr, { unit: 'items', done: seen, total: items.length });
    seen++;
    const nextFrame = pause();
    if (nextFrame) await nextFrame;
    throwIfAborted(state.signal);
    const slot = slotOfAddr(item.addr);
    if (slot === null) {
      bump(state.report, item, 'skipped');
      continue;
    }
    const record = recordBySlot.get(slot);
    if (!record) {
      bump(state.report, item, 'skipped');
      continue;
    }
    const detail = detailBySlot.get(slot);
    const data = asRecord(createDecoder(state.format, state.resolve).decode(record.data));
    if (!data) {
      fail(state.report, 'saves', item.addr, messageError('saveUndecodable'));
      continue;
    }
    const detailData = detail ? asRecord(createDecoder(state.format, state.resolve).decode(detail.data)) : null;
    if (detail && (!detailData || Object.getPrototypeOf(detailData) !== Object.prototype)) {
      // 有详情但解码结果不是记录：不可当成「缺详情」而删除本机那份。
      fail(state.report, 'saves', item.addr, messageError('saveUndecodable'));
      continue;
    }
    writes.push({ slot, data });
    if (detailData) detailWrites.push({ slot, data: detailData });
    applied.push(item);
  }

  if (writes.length === 0) return;
  state.tick?.(0.75, undefined, { unit: 'items', done: writes.length, total: items.length }, true);
  throwIfAborted(state.signal);
  try {
    const mode = state.plan.mode;
    const written = await writeSaves(writes, detailWrites, mode === 'missing', {
      removeMissingDetails: mode === 'overwrite' || mode === 'clean',
    });
    for (const item of applied) bump(state.report, item, written.has(slotOfAddr(item.addr)!) ? 'applied' : 'skipped');
  } catch (error) {
    fail(state.report, 'saves', messageError('labelSaveDb'), error);
  }
}

export async function applyLegacy(state: ApplyState): Promise<void> {
  const items = picked(state, 'save-legacy');
  if (items.length === 0) return;
  const legacy = state.plan.sections.saves?.legacy;
  if (!legacy?.saves) {
    for (const item of items) bump(state.report, item, 'skipped');
    return;
  }
  // 补缺：只补本机缺的那一边。存档在而 details 缺时也要补，否则标题与索引对不上
  if (state.plan.mode === 'missing') {
    const current = readLegacy();
    const needSaves = legacy.saves !== null && current.saves === null;
    const needDetails = legacy.details !== null && current.details === null;
    if (!needSaves && !needDetails) {
      for (const item of items) bump(state.report, item, 'skipped');
      return;
    }
    try {
      writeLegacy({ saves: needSaves ? legacy.saves : null, details: needDetails ? legacy.details : null });
      for (const item of items) bump(state.report, item, 'applied');
    } catch (error) {
      fail(state.report, 'saves', items[0].addr, error);
    }
    return;
  }
  // 两个键一次写完：`writeLegacy` 内部按需写两个键，在循环里重复调用没有效果
  try {
    writeLegacy(legacy, { removeMissingDetails: true });
    for (const item of items) bump(state.report, item, 'applied');
  } catch (error) {
    fail(state.report, 'saves', items[0].addr, error);
  }
}
