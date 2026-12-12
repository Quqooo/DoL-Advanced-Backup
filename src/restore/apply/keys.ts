import { nameOfAddr } from '../../core/address';
import { throwIfAborted } from '../../core/error';
import { categoryOfGroup } from '../../core/item';
import { parseJson } from '../../core/json';
import { progressPause } from '../../core/progress';
import { PROGRESS_FEATS } from '../../core/keys';
import { writeAddr } from '../../store/address';
import { readKey } from '../../store/local';
import { mergeFeats } from '../merge';
import { bump, fail, picked, type ApplyState } from './state';

/**
 * 只有成就表（`dolFeats`）按语义合并：日期取更早、数组并集、数值取较大。
 *
 * 剧情标记与世界快照都是「某一刻的单键」——把它们并起来没有语义，按「其他」规则整键覆盖即可。
 */
function mergeFeatsValue(local: string, incoming: string): string {
  try {
    // 结果要写回游戏存储：序列化用游戏自己的 JSON.stringify，2.37 起它负责写标记
    return JSON.stringify(
      mergeFeats(
        // 本机值由游戏写入：2.37 起带 revive 标记，要用游戏自己的 JSON.parse 还原类型
        JSON.parse(local) as Record<string, unknown>,
        // 包内值由本模组用原始实现写入，不含标记：必须用原始解析
        parseJson(incoming) as Record<string, unknown>,
      ),
    );
  } catch {
    return incoming;
  }
}

export async function applyKeys(state: ApplyState): Promise<void> {
  const items = picked(state, 'ls').concat(picked(state, 'ss'));
  if (items.length === 0) return;
  const entries = new Map((state.plan.sections.keys?.items ?? []).map(entry => [entry.a, entry.v]));

  let seen = 0;
  const pause = progressPause();
  for (const item of items) {
    throwIfAborted(state.signal);
    state.tick?.(seen / items.length, nameOfAddr(item.addr) ?? item.addr, { unit: 'items', done: seen, total: items.length });
    seen++;
    const nextFrame = pause();
    if (nextFrame) await nextFrame;
    throwIfAborted(state.signal);
    const incoming = entries.get(item.addr);
    if (incoming === undefined) {
      bump(state.report, item, 'skipped');
      continue;
    }
    const category = categoryOfGroup(item.group);
    const key = nameOfAddr(item.addr) ?? '';
    const text = item.kind === 'ls' ? readKey(key) : readKey(key, 'session');
    const exists = text !== null;

    // 成就表在合并与补缺下都按语义合并；其余键（含剧情标记、世界快照）走「其他」规则：
    // 合并与覆盖都是整键覆盖，补缺时本机已有就跳过。
    const mergeable = key === PROGRESS_FEATS && text !== null;
    if (state.plan.mode === 'missing' && exists && !mergeable) {
      bump(state.report, item, 'skipped');
      continue;
    }

    // 覆盖与干净恢复要的是「包内那一刻的样子」，不做语义合并
    const value = mergeable && (state.plan.mode === 'merge' || state.plan.mode === 'missing')
      ? mergeFeatsValue(text, incoming)
      : incoming;
    try {
      await writeAddr(item.addr, { form: 'text', value });
      bump(state.report, item, 'applied');
    } catch (error) {
      fail(state.report, category, item.addr, error);
    }
  }
}
