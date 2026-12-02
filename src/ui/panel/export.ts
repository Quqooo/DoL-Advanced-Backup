import { exportPackage } from '../../app/export';
import { measureItem, retryCollector, scan, scanBusy, watchScan } from '../../app/scan';
import { askSkipUnsupported } from '../../app/unsupported-choice';
import { resetScan, SCAN_MAX_AGE_MS, scanExpired, session } from '../../app/session';
import { schemeOf } from '../../core/address';
import { formatBytes, formatTotal } from '../../core/format';
import { measureFallback, type Item, type ScanResult } from '../../core/item';
import type { Prefs } from '../../core/types';
import { patchPrefs, readPrefs } from '../../app/prefs';
import { probeWasm, gameVersion } from '../../host/env';
import { currentLang, t } from '../i18n';
import { describeError, failureLines } from '../error-text';
import { dom } from './dom';
import { createNotices, toast } from './feedback';
import type { TaskGate } from './gate';
import { createHints } from './hints';
import { createProgress } from './progress';
import { createCheckTree } from './tree';
import { softWarnings } from './tree/model';

export interface ExportPaneDeps {
  gate: TaskGate;
}

export interface ExportPane {
  el: HTMLElement;
  reload(force?: boolean): void;
  /** 会话里的扫描结果被作废过（切走、导入完、手动重扫）才真的重扫 */
  refreshIfStale(): void;
}

function optionWithTip(input: HTMLInputElement, text: string, description: string): HTMLDivElement {
  const row = dom('div', 'advbk-option advbk-option-tip');
  const label = dom('label', 'advbk-check');
  label.append(input, dom('span', '', text));
  // 说明位于 label 外，点击说明不会改变勾选状态。
  const tip = dom('span', 'tooltip-anchor linkBlue', '(?)');
  tip.setAttribute('tooltip', description);
  row.append(label, document.createTextNode('\u00A0'), tip);
  return row;
}

export function createExportPane(deps: ExportPaneDeps): ExportPane {
  const { gate } = deps;
  const el = dom('div', 'advbk-pane-inner');
  // 摘要卡本身就是一行：合计在左，重新扫描是卡内右侧的文字入口
  const noteRow = dom('div', 'advbk-note advbk-note-row');
  const note = dom('span', 'advbk-note-text', t().loading);
  const refresh = dom('button', 'advbk-textlink', t().refresh);
  refresh.type = 'button';
  refresh.dataset.advbkRefresh = '1';
  noteRow.append(note, refresh);
  const hints = createHints();
  const tree = createCheckTree({ onMeasure: measureList, onChange: renderHints });
  /** 当前这一轮的扫描结果：补量后要按它重画摘要与那几行 */
  let current: ScanResult | null = null;
  /** 重扫会让上一轮的补量结果作废：回来时对不上就丢掉 */
  let generation = 0;
  const errors = dom('div', 'advbk-errors');

  const optionsSection = dom('section', 'advbk-control-section');
  optionsSection.appendChild(dom('h4', 'advbk-control-title', t().packTitle));
  const options = dom('div', 'advbk-options');
  // 压缩档位是平铺单选：三档一眼看全，不必展开下拉
  const prefs = readPrefs();
  const compressionRow = dom('div', 'advbk-presets advbk-compression-row');
  compressionRow.appendChild(dom('span', 'advbk-presets-label', t().compressionLabel));
  const compressionSegments = dom('div', 'advbk-segments');
  compressionRow.appendChild(compressionSegments);
  const compressionButtons = new Map<Prefs['compression'], HTMLButtonElement>();
  // 顺序按压缩强度排：ZSTD / 标准 / 无压缩
  for (const [value, text] of [
    ['zstd', t().compressionZstd],
    ['standard', t().compressionStandard],
    ['none', t().compressionNone],
  ] as const) {
    const button = dom('button', 'advbk-segment', text);
    button.type = 'button';
    button.dataset.advbkCompression = value;
    button.addEventListener('click', () => setCompression(value));
    compressionSegments.appendChild(button);
    compressionButtons.set(value, button);
  }
  // 与导入页的模式行结构相同：标签在左，分段在右，不与勾选行放在同一行
  optionsSection.appendChild(compressionRow);

  // ZSTD 档要 WebAssembly：CSP 挡掉时这一档根本跑不起来，藏掉并退回标准档
  void probeWasm().then(usable => {
    if (usable) return;
    const button = compressionButtons.get('zstd');
    if (button) button.hidden = true;
    if (prefs.compression === 'zstd') setCompression('standard');
  });

  function syncCompression(): void {
    for (const [value, button] of compressionButtons) {
      const active = value === prefs.compression;
      button.classList.toggle('active', active);
      button.setAttribute('aria-pressed', String(active));
    }
    syncSelfRestore();
  }

  /**
   * ZSTD 档下不能内嵌恢复脚本：ModLoader 用 JSZip 读包，而 JSZip 只认 STORE / DEFLATE，
   * 含 method 93 的包会被它整个丢掉。这里只改界面，不动偏好——切回标准档还按原来的选。
   * ModPack 包装依赖恢复脚本，ZSTD 或关掉自恢复时一样不可用。
   */
  function syncSelfRestore(): void {
    const blocked = prefs.compression === 'zstd';
    selfRestoreBox.disabled = blocked;
    selfRestoreBox.checked = blocked ? false : prefs.selfRestore;
    selfRestore.title = blocked ? t().selfRestoreBlocked : '';
    selfRestore.classList.toggle('advbk-option-disabled', blocked);
    syncModpackWrap();
  }

  function syncModpackWrap(): void {
    // 没有恢复脚本就没有 boot.json，容器装不进 ModLoader：跟自恢复一起禁用
    const blocked = prefs.compression === 'zstd' || !prefs.selfRestore;
    modpackBox.disabled = blocked;
    modpackBox.checked = blocked ? false : prefs.modpackWrap;
    modpackRow.classList.toggle('advbk-option-disabled', blocked);
  }

  function setCompression(value: Prefs['compression']): void {
    prefs.compression = value;
    patchPrefs({ compression: value });
    syncCompression();
  }

  const skip = dom('label', 'advbk-option advbk-check');
  const skipBox = document.createElement('input');
  skipBox.type = 'checkbox';
  skipBox.checked = prefs.skipCompressed;
  skipBox.addEventListener('change', () => {
    patchPrefs({ skipCompressed: skipBox.checked });
  });
  skip.append(skipBox, dom('span', '', t().skipCompressedLabel));

  const selfRestoreBox = document.createElement('input');
  selfRestoreBox.type = 'checkbox';
  selfRestoreBox.dataset.advbkSelfRestore = '1';
  selfRestoreBox.checked = prefs.selfRestore;
  selfRestoreBox.addEventListener('change', () => {
    prefs.selfRestore = selfRestoreBox.checked;
    patchPrefs({ selfRestore: selfRestoreBox.checked });
    // 容器依赖恢复脚本：自恢复一关，包装选项立即跟着禁用
    syncModpackWrap();
  });
  const selfRestore = optionWithTip(selfRestoreBox, t().selfRestoreLabel, t().selfRestoreTip);

  const modpackBox = document.createElement('input');
  modpackBox.type = 'checkbox';
  modpackBox.dataset.advbkModpackWrap = '1';
  modpackBox.addEventListener('change', () => {
    prefs.modpackWrap = modpackBox.checked;
    patchPrefs({ modpackWrap: modpackBox.checked });
  });
  const modpackRow = optionWithTip(modpackBox, t().modpackWrapLabel, t().modpackWrapTip);

  const nativeSaveBox = document.createElement('input');
  nativeSaveBox.type = 'checkbox';
  nativeSaveBox.disabled = true;
  nativeSaveBox.dataset.advbkNativeSaves = '1';
  const nativeSaveRow = optionWithTip(nativeSaveBox, t().nativeSavesLabel, t().nativeSavesTip);
  nativeSaveRow.classList.add('advbk-option-disabled');

  options.append(skip, selfRestore, modpackRow, nativeSaveRow);
  optionsSection.appendChild(options);
  syncCompression();

  const actions = dom('div', 'advbk-actions advbk-actions-primary');

  const exporter = dom('button', 'link-internal macro-button advbk-primary', t().exportAction);
  exporter.type = 'button';
  exporter.dataset.advbkExport = '1';

  const progress = createProgress();
  const notices = createNotices();
  const scanNotice = createNotices();
  let freshnessTimer = 0;

  /** 正在采集：树里是上一轮的结果，这时导出会拿到半新半旧的地址表 */
  let scanning = false;
  /** 任务不分是谁发起的：只要有人在跑（或别的分页还在扫），这一页的按钮就一起锁上 */
  const syncLocked = (): void => {
    const locked = gate.current() !== null || scanning || scanBusy();
    exporter.disabled = locked;
    refresh.disabled = locked;
  };
  gate.subscribe(syncLocked);
  syncLocked();
  // 别的分页读包时也会起一轮扫描：跟着锁上，结束后再放出来
  let unwatchScan: (() => void) | null = null;
  // 等调用方同步挂载后再订阅：构造期的首轮通知不能把「尚未挂载」当成「已经移除」
  queueMicrotask(() => {
    unwatchScan = watchScan(() => {
      if (!el.isConnected) {
        unwatchScan?.();
        unwatchScan = null;
        return;
      }
      syncLocked();
    });
  });

  /** 软依赖提示跟着勾选变：只讲后果，不改勾选、不拦导出 */
  function renderHints(): void {
    const selected = tree.selection();
    const hasSave = [...selected].some(addr => schemeOf(addr) === 'save');
    nativeSaveBox.disabled = !hasSave;
    nativeSaveRow.classList.toggle('advbk-option-disabled', !hasSave);
    if (!hasSave) nativeSaveBox.checked = false;
    if (!current) {
      hints.render([], []);
      return;
    }
    hints.render(softWarnings(selected, current.items, { gameVersion: gameVersion() }), current.items);
  }

  function renderErrors(result: ScanResult): void {
    errors.replaceChildren();
    for (const [name, message] of Object.entries(result.errors)) {
      const row = dom('p', 'advbk-error');
      row.dataset.collector = name;
      row.appendChild(dom('span', 'advbk-error-text', t().failed(describeError(message))));

      const retry = dom('button', 'link-internal macro-button advbk-retry', t().retry);
      retry.type = 'button';
      retry.addEventListener('click', () => {
        const mine = generation;
        retry.disabled = true;
        void retryCollector(name).then(
          next => {
            if (next !== null && mine === generation) apply(next);
          },
          error => {
            if (mine !== generation) return;
            retry.disabled = false;
            notices.fail(error);
          },
        );
      });
      row.appendChild(retry);
      errors.appendChild(row);
    }
  }

  function renderSummary(): void {
    window.clearTimeout(freshnessTimer);
    if (!current || scanning) return;
    const totals = current.items.map(item => item.bytes);
    const estimated = current.items.some(item => item.sizeState === 'estimate');
    const summary = current.items.length > 0
      ? t().summary(current.items.length, formatTotal(totals, estimated))
      : t().empty;
    const time = new Date(current.at).toLocaleString(currentLang() === 'zh' ? 'zh-CN' : 'en-US');
    const expired = scanExpired(current);
    note.textContent = `${summary} · ${t().scanCompleted(time)}${expired ? ` · ${t().scanExpired}` : ''}`;
    if (!expired) {
      freshnessTimer = window.setTimeout(() => {
        if (el.isConnected) renderSummary();
      }, Math.max(1, current.at + SCAN_MAX_AGE_MS + 1 - Date.now()));
    }
  }

  function apply(result: ScanResult): void {
    current = result;
    // 收尾：移除本轮未再出现的条目，更新变化的行；未变化的行保持原样
    tree.setItems(result.items);
    if (!scanExpired(result)) scanNotice.clear();
    renderSummary();
    renderErrors(result);
  }

  /**
   * 补量：展开分组、勾选条目时树才会把没量完的库交过来。
   *
   * 每条走两段：先标 `…`，抽样估算回来换成 `≈`，全量测量回来再换精确值。
   * 几十 MB 的库全量要一秒，先给个数比让用户对着省略号等更合适。
   */
  async function measureList(list: readonly Item[]): Promise<void> {
    const result = current;
    if (!result || list.length === 0) return;
    const mine = generation;
    const busy = new Set(list.map(item => item.addr));
    result.items = result.items.map(item => (busy.has(item.addr) ? { ...item, sizeState: 'busy' as const } : item));
    tree.setItems(result.items);
    for (const item of list) {
      let measured: Item | null = null;
      try {
        measured = await measureItem(item, estimate => {
          if (mine !== generation) return;
          result.items = result.items.map(old => (old.addr === estimate.addr ? estimate : old));
          tree.setItems(result.items);
          renderSummary();
        });
      } catch {
        // 库被 blocked、游标读失败：按量不到处理，行回到可重试的状态
        measured = null;
      }
      if (mine !== generation) return;
      // 量不到时保留已经拿到的抽样估算；连估算都没有才退回扫描时的样子
      result.items = result.items.map(old => (
        old.addr === item.addr ? (measured ?? measureFallback(item, old)) : old
      ));
      if (!measured) tree.releaseMeasure([item.addr]);
      tree.setItems(result.items);
      renderSummary();
    }
  }

  function reload(force = false): void {
    // 上一轮的结果先留着：新条目按批补进来，收尾再校正变化与消失的那些
    generation += 1;
    // force 的旧轮会在后台读完，它的结果不能再往这棵树上写
    const mine = generation;
    tree.refresh();
    // 旧结果不作数：提示先收掉，等新一轮扫描的 `apply` 再按新条目算
    hints.render([], []);
    scanning = true;
    window.clearTimeout(freshnessTimer);
    syncLocked();
    noteRow.dataset.advbkScan = 'loading';
    let found = 0;
    note.textContent = t().scanning(0);
    void scan(force, items => {
      if (mine !== generation) return;
      found += items.length;
      tree.addItems(items);
      note.textContent = t().scanning(found);
    }).then(
      result => {
        if (mine !== generation) return;
        scanning = false;
        apply(result);
        noteRow.dataset.advbkScan = 'ready';
        syncLocked();
      },
      error => {
        if (mine !== generation) return;
        scanning = false;
        // 这一轮没扫出来：上一轮的树留着，不把用户可见的内容一起清除
        tree.settle();
        note.textContent = describeError(error);
        noteRow.dataset.advbkScan = 'error';
        syncLocked();
      },
    );
  }

  refresh.addEventListener('click', () => {
    // 扫描中按钮已是禁用状态；脚本与键盘调用绕过时也不另起一轮
    if (scanBusy()) return;
    resetScan();
    reload(true);
  });

  exporter.addEventListener('click', () => {
    const selected = [...tree.selection()];
    if (selected.length === 0) {
      notices.show('warn', t().nothingSelected);
      return;
    }
    // 按钮在别的任务跑时已是禁用态，这里再拦截一次：键盘与脚本触发不经过鼠标
    const release = gate.take('export');
    if (!release) return;
    notices.clear();
    renderSummary();
    // 同步提示后直接打开保存选择器，保留这次点击的用户手势与原勾选集合。
    if (current && scanExpired(current)) scanNotice.show('warn', t().exportScanExpired);
    const signal = progress.begin();
    progress.update(t().exporting, 0);
    void exportPackage({
      selected,
      signal,
      onProgress: progress.show,
      // 无法无损编码的值先问一次；确认跳过后本次余下同类条目不再逐条询问
      options: {
        nativeSaves: !nativeSaveBox.disabled && nativeSaveBox.checked,
        onUnsupported: async error => ((await askSkipUnsupported(error, 'export')) ? 'skip' : 'abort'),
      },
    })
      .then(
        outcome => {
          toast(t().exported(outcome.name, formatBytes(outcome.bytes), outcome.selfRestore, outcome.method === 'download'));
          if (outcome.nativeSaveFailures) {
            const failures = outcome.nativeSaveFailures.map(({ file, error }) => ({ item: file, error }));
            notices.show('warn', t().nativeSavesSkipped(failures.length), failureLines(failures, failures.length).join('\n'));
          }
        },
        error => {
          notices.fail(error);
        },
      )
      .finally(() => {
        progress.finish();
        release();
      });
  });

  el.append(noteRow, tree.el, errors, optionsSection, hints.el, progress.el, notices.el, scanNotice.el, actions);
  actions.append(exporter);
  // 会话里还留着扫描结果就直接画出来。重建面板（换语言）时缓存不为空，
  // `refreshIfStale` 据此不会重扫，新面板就会一直停在「读取中…」——这里补上。
  const cached = session().scan;
  if (cached) apply(cached);
  // 首次加载交给 select('export') 触发：那里与「切回这一页」走同一条路，不会重复扫
  return {
    el,
    reload,
    refreshIfStale: () => {
      // 切回这一页时重新对一次锁：别的分页的扫描可能已经开始或结束
      syncLocked();
      renderSummary();
      // 任务在跑时不重扫：它正在读同一批库，等它结束后下一次切页再补
      if (gate.current() === null && session().scan === null) reload(true);
    },
  };
}
