import type { Progress } from '../../core/progress';
import { formatBytes } from '../../core/format';
import { holdUnload } from '../../host/unload';
import { t, type Strings } from '../i18n';
import { dom } from './dom';

export interface ProgressBar {
  el: HTMLElement;
  /** 开一次任务：返回的 signal 交给管线，取消时中止 */
  begin(): AbortSignal;
  update(text: string, ratio?: number): void;
  /** 管线事件直接送入这里：阶段名与百分比都由这一处转换为文字 */
  show(info: Progress): void;
  finish(): void;
}

function progressDescription(info: Progress, strings: Strings): string {
  const { detail, context } = info;
  let amount = '';
  if (detail?.unit === 'bytes') {
    amount = detail.total === undefined
      ? formatBytes(detail.done)
      : `${formatBytes(detail.done)} / ${formatBytes(detail.total)}`;
  } else if (detail?.unit === 'parts' && detail.total !== undefined) {
    amount = strings.progressParts(detail.done, detail.total);
  } else if (detail?.unit === 'items') {
    amount = strings.progressItems(detail.done, detail.total);
  }
  return [context && context !== info.phase && strings.phaseText(context), strings.phaseText(info.phase), amount]
    .filter(Boolean).join(' · ');
}

export function progressLabel(info: Progress, strings: Strings = t()): string {
  const description = progressDescription(info, strings);
  return strings.progressText(info.label ? `${description} · ${info.label}` : description, Math.floor(info.ratio * 100));
}

/** 阶段进度 + 取消：进度只是提示，真正的取消点在管线里的检查 */
export function createProgress(): ProgressBar {
  const el = dom('div', 'advbk-progress');
  el.hidden = true;
  const text = dom('div', 'advbk-progress-text');
  const description = dom('span', 'advbk-progress-label');
  const value = dom('span', 'advbk-progress-value');
  const item = dom('span', 'advbk-progress-item');
  item.hidden = true;
  text.append(description, value, item);
  const track = dom('div', 'advbk-progress-track');
  track.setAttribute('role', 'progressbar');
  const fill = dom('div', 'advbk-progress-fill');
  track.appendChild(fill);
  const cancel = dom('button', 'link-internal macro-button', t().cancelAction);
  cancel.type = 'button';
  cancel.dataset.advbkCancel = '1';
  el.append(text, track, cancel);

  let controller: AbortController | null = null;
  let releaseUnload: (() => void) | null = null;
  let pending: Progress | null = null;
  let frame = 0;
  let completed = 0;

  const clearFrame = (): void => {
    if (frame) cancelAnimationFrame(frame);
    frame = 0;
    pending = null;
  };

  cancel.addEventListener('click', () => {
    if (!controller || controller.signal.aborted) return;
    controller.abort();
    cancel.disabled = true;
    clearFrame();
    track.classList.remove('advbk-progress-waiting');
    update(t().cancelling);
  });

  const update = (label: string, ratio?: number, current = ''): void => {
    if (description.textContent !== label || item.textContent !== current) {
      description.textContent = label;
      item.textContent = current;
      item.hidden = !current;
      text.title = current ? `${label} · ${current}` : label;
      track.setAttribute('aria-label', text.title);
    }
    if (ratio !== undefined && Number.isFinite(ratio)) {
      const bounded = Math.min(1, Math.max(0, ratio));
      fill.style.transform = `scaleX(${bounded})`;
      const percent = String(Math.floor(bounded * 100));
      value.textContent = label ? `${percent}%` : '';
      track.setAttribute('aria-valuenow', percent);
    }
  };

  return {
    el,
    begin() {
      controller = new AbortController();
      // 任务正在写存储：这期间刷新会留下半写状态，交给浏览器弹确认
      releaseUnload?.();
      releaseUnload = holdUnload();
      el.hidden = false;
      cancel.disabled = false;
      clearFrame();
      track.classList.remove('advbk-progress-waiting');
      completed = 0;
      update('', 0);
      return controller.signal;
    },
    update,
    show(info) {
      if (!controller || controller.signal.aborted) return;
      if (Number.isFinite(info.ratio)) completed = Math.max(completed, Math.min(1, info.ratio));
      pending = { ...info, ratio: completed };
      if (frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        if (!pending) return;
        track.classList.toggle('advbk-progress-waiting', pending.waiting === true);
        update(progressDescription(pending, t()), pending.ratio, pending.label);
        pending = null;
      });
    },
    finish() {
      controller = null;
      // 任务结束（含被取消）就撤掉守卫：之后的重载是用户主动发起的
      releaseUnload?.();
      releaseUnload = null;
      el.hidden = true;
      clearFrame();
      track.classList.remove('advbk-progress-waiting');
      update('', 0);
      cancel.disabled = false;
    },
  };
}
