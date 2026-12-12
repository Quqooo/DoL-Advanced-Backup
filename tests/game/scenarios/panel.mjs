import path from 'node:path';
import { mkdir, writeFile } from 'node:fs/promises';
import { MOD_LAYOUT } from '../regression-fixtures.mjs';
import { rescan, afterLayout, waitUntil } from '../regression-helpers.mjs';

export function createPanelScenarios({ check, SHOT }) {
  async function tooltipChecks(cdp) {
    const checkbox = 'document.querySelector(\'[data-advbk-pane="export"] [data-advbk-self-restore]\')';
    const anchor = `${checkbox}?.closest('.advbk-option-tip')?.querySelector('.advbk-option-help')`;
    const point = await cdp.evaluate(`(() => {
    const tip = ${anchor};
    if (!tip) return null;
    tip.scrollIntoView({ block: 'center' });
    const rect = tip.getBoundingClientRect();
    return { x: (rect.left + rect.right) / 2, y: (rect.top + rect.bottom) / 2,
      tag: tip.localName, checked: ${checkbox}.checked };
  })()`);
    check('可自恢复选项有可悬停的说明', Boolean(point), point?.tag);
    if (!point) return;

    const { x, y, tag, checked } = point;
    const visible = `(() => {
    const node = ${tag === 'mouse' ? `${anchor}?.querySelector('span')` : 'document.querySelector(".tooltip-popup")'};
    if (!node?.textContent.includes('作为模组加载')) return false;
    const rect = node.getBoundingClientRect();
    if (!rect.width || !rect.height) return false;
    return node.contains(document.elementFromPoint((rect.left + rect.right) / 2, (rect.top + rect.bottom) / 2));
  })()`;
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
    check('鼠标悬停后说明可见', await cdp.waitFor(visible, 2500), tag);
    await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 });
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 });
    check('点击说明不切换勾选状态', await cdp.evaluate(`${checkbox}.checked`) === checked);
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 1, y: 1 });
    check('鼠标移开后隐藏说明', await cdp.waitFor(`!(${visible})`, 2500), tag);
    await cdp.evaluate('document.querySelector("#customOverlayContent")?.scrollTo(0, 0); true');
  }

  async function panelChecks(cdp) {
    // 存放档弹窗前不应该有分页按钮，也不应该有面板
    const beforeOpen = await cdp.evaluate(`({
    tabs: document.querySelectorAll('#overlayTabs span[data-advbk-tab]').length,
    panels: document.querySelectorAll('.advbk').length,
    scans: window.AdvancedBackup.debug.scanCount(),
  })`);
    check('打开弹窗前无分页、无面板', beforeOpen.tabs === 0 && beforeOpen.panels === 0, JSON.stringify(beforeOpen));
    check('打开弹窗前不采集', beforeOpen.scans === 0, `${beforeOpen.scans} 次`);

    await cdp.evaluate('window.AdvancedBackup.open(); true');
    const tabReady = await cdp.waitFor('document.querySelector("#overlayTabs span[data-advbk-tab]")', 15000);
    check('存档弹窗出现模组分页', tabReady);
    // 存档列表是异步渲染的，等它落定再切页
    await waitUntil(cdp, `document.querySelector('#customOverlayContent')?.innerText.trim().length > 0`);

    const tabInfo = await cdp.evaluate(`(() => {
    const bar = document.getElementById('overlayTabs');
    const buttons = [...bar.querySelectorAll('button')];
    return {
      labels: buttons.map(b => b.textContent.trim()),
      index: buttons.findIndex(b => b.querySelector('span[data-advbk-tab]')),
    };
  })()`);
    check('分页排在原版之后', tabInfo.index === tabInfo.labels.length - 1, JSON.stringify(tabInfo.labels));
    check('分页有文案', Boolean(tabInfo.labels[tabInfo.index]), tabInfo.labels[tabInfo.index] ?? '');

    await cdp.evaluate(`document.querySelector('#overlayTabs span[data-advbk-tab]').click(); true`);
    const panelReady = await cdp.waitFor('document.querySelector(".advbk[data-advbk-panel]")', 20000);
    check('面板渲染', panelReady);

    // 扫描是分批上树的：等到扫描收尾再看树，别在半路上断言
    const treeReady = await cdp.waitFor('document.querySelector(\'[data-advbk-pane="export"] [data-advbk-scan="ready"]\')', 30000);
    check('树渲染出分组', treeReady);
    await tooltipChecks(cdp);

    // 分组名是模组名（身份），标题走映射条目的 label；内置表写词条键，界面显示中文
    const groupTitles = await cdp.evaluate(`(() => {
    const pane = document.querySelector('[data-advbk-pane="export"]');
    const out = {};
    for (const node of pane.querySelectorAll('[data-advbk-group-section^="moddata/"]')) {
      const head = node.querySelector('.advbk-group-title');
      if (head) out[node.dataset.advbkGroupSection] = head.textContent;
    }
    return out;
  })()`);
    check(
      '模组分组的标题按 label 显示',
      (groupTitles['moddata/AdvancedBackup'] ?? '').startsWith('高级备份'),
      JSON.stringify(groupTitles),
    );

    // 体积列是下界宽度而不是定宽：`≥ 179.5 MB` 比一列还长，写死会把末字裁掉
    // 先全部展开：折叠分组里的行 rect 是 0，量了等于没量
    await cdp.evaluate(`document.querySelector('[data-advbk-view="expand"]').click(); true`);
    await afterLayout(cdp);
    const sizeColumn = await cdp.evaluate(`(() => {
    const pane = document.querySelector('[data-advbk-pane="export"]');
    // 只量真的排过版的节点：折叠分组里的行 rect 是 0，量了等于没量
    const laid = selector => [...pane.querySelectorAll(selector)].find(node => node.getClientRects().length > 0);
    // 换成一段真的长文案再量：盒子要撑到装得下，且左邻（行名 / 组名）要退让、不许压上来
    const measure = (node, text, neighbor) => {
      const old = node.textContent;
      node.textContent = text;
      const box = node.getBoundingClientRect();
      const near = neighbor?.getBoundingClientRect() ?? null;
      const out = {
        fit: node.scrollWidth <= node.clientWidth + 1,
        width: Math.round(box.width),
        gap: near ? Math.round(box.left - near.right) : null,
      };
      node.textContent = old;
      return out;
    };
    const meta = laid('.advbk-group-meta');
    const size = laid('.advbk-row-size');
    // 组名也换成超长的：挤满一行时，让位的是组名（省略号），不是把合计挤出面板
    const name = meta.parentElement.querySelector('.advbk-group-name');
    const oldName = name.textContent;
    name.textContent = '很长很长的分组名字'.repeat(8);
    const metaBox = measure(meta, '9999 项 · ≥ 999.9 MB', name);
    const squeezed = { gap: metaBox.gap, nameClipped: name.scrollWidth > name.clientWidth + 1 };
    name.textContent = oldName;
    return { meta: { ...metaBox, ...squeezed }, size: measure(size, '≥ 999.9 MB', null) };
  })()`);
    check(
      '体积列随内容拓宽，长数字不裁切且行名让位',
      Boolean(
        sizeColumn.meta?.fit && sizeColumn.meta.width > 92
        && sizeColumn.meta.gap >= 0 && sizeColumn.meta.nameClipped
        && sizeColumn.size?.fit && sizeColumn.size.width >= 92,
      ),
      JSON.stringify(sizeColumn),
    );

    // 重扫不清空：点下去的那一刻上一轮的树还在，只是标记成加载中。
    // 扫光有 400 ms 的延迟阈值，测试里把它钉到 0，让两条分支都能稳定验到
    await cdp.evaluate(`window.__advbksweepDelay = 0; true`);
    const scanView = await cdp.evaluate(`(async () => {
    const pane = document.querySelector('[data-advbk-pane="export"]');
    const before = pane.querySelectorAll('.advbk-row').length;
    pane.querySelector('[data-advbk-refresh]').click();
    const state = pane.querySelector('[data-advbk-scan]')?.dataset.advbkScan ?? '';
    const loading = pane.querySelector('.advbk-tree-body')?.hasAttribute('data-advbk-loading') ?? null;
    const rows0 = pane.querySelectorAll('.advbk-row').length;
    const seen = [];
    for (let i = 0; i < 600; i++) {
      seen.push(pane.querySelectorAll('.advbk-row').length);
      if (pane.querySelector('[data-advbk-scan="ready"]')) break;
      await new Promise(done => setTimeout(done, 8));
    }
    const afterReady = pane.querySelector('.advbk-tree-body')?.hasAttribute('data-advbk-loading') ?? null;
    return { state, loading, afterReady, before, rows0, seen: [...new Set(seen)], last: seen[seen.length - 1] };
  })()`);
    check(
      '重扫保留上一轮的树',
      scanView.state === 'loading' && scanView.before > 0 && scanView.rows0 === scanView.before,
      JSON.stringify(scanView),
    );
    check('重扫不会把树清成半截', scanView.seen.every(count => count > 0), JSON.stringify(scanView.seen));
    check('扫描期间分组树挂加载光效', scanView.loading === true, JSON.stringify({ loading: scanView.loading }));
    check('收尾时本轮扫光仍在运行，不中途终止', scanView.afterReady === true, JSON.stringify({ afterReady: scanView.afterReady }));
    const swept = await cdp.waitFor(
      `!document.querySelector('[data-advbk-pane="export"] .advbk-tree-body')?.hasAttribute('data-advbk-loading')`,
      6000,
    );
    check('一轮走完再移除扫光', swept);

    // 阈值：加载快于阈值时完全不显示，以避免短暂闪烁
    await cdp.evaluate(`window.__advbksweepDelay = 4000; true`);
    const fastScan = await cdp.evaluate(`(async () => {
    const pane = document.querySelector('[data-advbk-pane="export"]');
    pane.querySelector('[data-advbk-refresh]').click();
    for (let i = 0; i < 600; i++) {
      if (pane.querySelector('[data-advbk-scan="ready"]')) break;
      await new Promise(done => setTimeout(done, 8));
    }
    return { shown: pane.querySelector('.advbk-tree-body')?.hasAttribute('data-advbk-loading') ?? null };
  })()`);
    check('加载快于阈值时不显示扫光', fastScan.shown === false, JSON.stringify(fastScan));
    await cdp.evaluate(`delete window.__advbksweepDelay; true`);

    if (SHOT) {
      // 截图前全部展开：折叠状态看不出分组层级与第二行
      await cdp.evaluate(`document.querySelector('[data-advbk-view="expand"]').click(); true`);
      await afterLayout(cdp);
      const shot = await cdp.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true });
      await mkdir(path.dirname(SHOT), { recursive: true });
      await writeFile(SHOT, Buffer.from(shot.data, 'base64'));
    }

    const structure = await cdp.evaluate(`(() => {
    const game = document.querySelector('[data-advbk-group-section="game"]');
    const saves = game?.querySelector(':scope > .advbk-group-content > [data-advbk-group-section="saves"]');
    const folds = [...document.querySelectorAll('[data-advbk-group-section]')].map(group => {
      // 分组的标题是 .advbk-group-title，带键单元的标题是叶子行 .advbk-unit-head
      const head = group.querySelector(':scope > .advbk-group-title, :scope > .advbk-unit-head');
      const button = head?.querySelector('[data-advbk-disclosure]');
      const body = group.querySelector(':scope > .advbk-group-content');
      if (!button || !body) return false;
      const initial = body.hidden;
      button.click();
      const toggled = body.hidden !== initial && button.getAttribute('aria-expanded') === String(!body.hidden);
      button.click();
      return toggled && body.hidden === initial;
    });
    return {
      game: !!game,
      saves: !!saves,
      nested: saves?.dataset.level === '1',
      collapsible: folds.length > 0 && folds.every(Boolean),
      tabs: [...document.querySelectorAll('.advbk-subtab')].map(tab => ({ role: tab.getAttribute('role'), selected: tab.getAttribute('aria-selected') })),
      title: !!document.querySelector('.advbk .advbk-title'),
    };
  })()`);
    check('游戏数据与存档按层级嵌套', structure.game && structure.saves && structure.nested, JSON.stringify(structure));
    check('每个分组可展开收起', structure.collapsible);
    check('子分页使用页签语义', structure.tabs.length === 4 && structure.tabs.every(tab => tab.role === 'tab') && structure.tabs.filter(tab => tab.selected === 'true').length === 1);
    check('面板内不重复显示模组标题', !structure.title);

    const tree = await cdp.evaluate(`(() => {
    const rows = [...document.querySelectorAll('.advbk-row')];
    return {
      rows: rows.length,
      kinds: [...new Set(rows.map(row => row.dataset.kind))],
      note: document.querySelector('.advbk-note')?.textContent ?? '',
      groups: [...document.querySelectorAll('.advbk-group')].map(node => node.dataset.category),
      hasSlot0: !!document.querySelector('.advbk-row[data-kind="save"][data-addr="save:idb/0"]'),
      hasMod: !!document.querySelector('.advbk-row[data-kind="mod"]'),
      otherDbs: document.querySelector('.advbk-row[data-kind="idb"]')?.title ?? '',
    };
  })()`);
    check('树有真实条目', tree.rows >= 3, `${tree.rows} 行 / ${tree.kinds.join(',')}`);
    check('存在存档槽 0', tree.hasSlot0, JSON.stringify(tree.groups));
    check('存在夹具模组条目', tree.hasMod, JSON.stringify(tree.kinds));
    check('汇总显示条目数与体积', /(项|items)/.test(tree.note) && /(B|KB|MB|GB)/.test(tree.note), tree.note);

    const defaultCompression = await cdp.evaluate(
      `document.querySelector('[data-advbk-pane="export"] [data-advbk-compression].active')?.dataset.advbkCompression ?? ''`,
    );
    check('默认压缩档是标准', defaultCompression === 'standard', defaultCompression);

    // 角标由映射表的规则给，不再按地址硬编码（快照库要等快照存在，放到快照页那组里断言）
    const badges = await cdp.evaluate(`[...document.querySelectorAll('.advbk-badge')].map(node => node.textContent)`);
    check('设置键带用途角标', badges.includes('设置'), JSON.stringify(badges));
    if (tree.otherDbs) console.log(`  未识别库：${tree.otherDbs.replace(/\n/g, ', ')}`);

    const panel = await cdp.evaluate(`(() => {
    const root = document.querySelector('.advbk');
    const host = root?.closest('.advbk-host');
    const content = document.getElementById('customOverlayContent');
    const others = [...content.children].filter(node => node !== host);
    return {
      note: root?.querySelector('.advbk-note')?.textContent ?? '',
      count: document.querySelectorAll('.advbk').length,
      originalHidden: others.length > 0 && others.every(node => node.hidden),
    };
  })()`);
    check('扫描说明非空', Boolean(panel.note), panel.note);
    check('原版内容被隐藏而非删除', panel.originalHidden);
    check('面板只有一个实例', panel.count === 1);

    // 切回原版分页，再切回来，DOM 应复用同一节点
    await cdp.evaluate(`window.__advbkPanel = document.querySelector('.advbk'); true`);
    await cdp.evaluate(`(() => { const b = [...document.querySelectorAll('#overlayTabs button')].find(x => !x.querySelector('span[data-advbk-tab]')); b.click(); return true; })()`);
    await waitUntil(cdp, `!document.querySelector('.advbk-host') || document.querySelector('.advbk-host').hidden`);
    const away = await cdp.evaluate(`(() => {
    const host = document.querySelector('.advbk-host');
    return { hostHidden: !host || host.hidden, same: window.__advbkPanel === document.querySelector('.advbk') };
  })()`);
    check('切走后面板隐藏', away.hostHidden, JSON.stringify(away));
    const scansBefore = await cdp.evaluate('window.AdvancedBackup.debug.scanCount()');

    await cdp.evaluate(`document.querySelector('#overlayTabs span[data-advbk-tab]').click(); true`);
    await waitUntil(cdp, `document.querySelector('.advbk-host')?.hidden === false`);
    const back = await cdp.evaluate(`({
    visible: !!document.querySelector('.advbk-host') && !document.querySelector('.advbk-host').hidden,
    same: window.__advbkPanel === document.querySelector('.advbk'),
  })`);
    check('切回后面板复用同一节点', back.visible && back.same, JSON.stringify(back));

    // 走开这段时间数据可能变了：切回来要自动重扫，且只扫一次
    await cdp.waitFor(`window.AdvancedBackup.debug.scanCount() > ${scansBefore}`, 60000);
    const scansBack = await cdp.evaluate('window.AdvancedBackup.debug.scanCount()');
    check('切回来会重新扫描一次', scansBack === scansBefore + 1, `${scansBefore} → ${scansBack}`);

    // 原版内容是异步渲染的，切页时也可能被重新露出来；两条路径都要立刻藏回去
    await cdp.evaluate(`(() => {
    const buttons = [...document.querySelectorAll('#overlayTabs button')];
    const other = buttons.find(node => !node.querySelector('span[data-advbk-tab]') && /Export|Import/i.test(node.textContent))
      ?? buttons.find(node => !node.querySelector('span[data-advbk-tab]'));
    if (other) other.click();
    return true;
  })()`);
    await waitUntil(cdp, `!document.querySelector('.advbk-host') || document.querySelector('.advbk-host').hidden`);
    await cdp.evaluate(`document.querySelector('#overlayTabs span[data-advbk-tab]').click(); true`);
    await waitUntil(cdp, `document.querySelector('.advbk-host')?.hidden === false`);

    const watch = await cdp.evaluate(`(async () => {
    const content = document.getElementById('customOverlayContent');
    const probe = document.createElement('div');
    probe.textContent = 'leak-probe';
    content.appendChild(probe);
    await new Promise(done => setTimeout(done, 80));
    const elementHidden = !probe.checkVisibility();
    // 原版分页会把文字直接写进容器：裸文本节点也得收走
    const text = document.createTextNode('leak-text');
    content.appendChild(text);
    await new Promise(done => setTimeout(done, 80));
    const textMoved = text.parentElement !== content;
    probe.remove();
    text.remove();
    const host = document.querySelector('.advbk-host');
    const visible = [...content.children].filter(node => node !== host && node.checkVisibility()).length;
    return { elementHidden, textMoved, visible };
  })()`);
    check('后到的原版元素会被收起来', watch.elementHidden === true, JSON.stringify(watch));
    check('后到的原版文字也会被收起来', watch.textMoved === true, JSON.stringify(watch));
    check('切页后容器里只剩本模组面板', watch.visible === 0, `${watch.visible} 个可见节点`);
    await cdp.waitFor(`window.AdvancedBackup.debug.scanCount() > ${scansBack}`, 60000);
    const scansAfter = await cdp.evaluate('window.AdvancedBackup.debug.scanCount()');
    check('每次切回来都只多扫一次', scansAfter === scansBack + 1, `${scansBack} → ${scansAfter}`);

    // 停在模组分页关闭覆盖层，再重新打开：原版分页不能是空白
    await cdp.evaluate(`closeOverlay(); true`);
    await waitUntil(cdp, `!document.querySelector('#customOverlay') || document.querySelector('#customOverlay').classList.contains('hidden')`);
    // 与 AdvancedBackup.open() 同一路径：只重开存档页，停在默认的 Saves 分页
    await cdp.evaluate(`(() => {
    const descriptor = Object.getOwnPropertyDescriptor(window, 'event');
    Object.defineProperty(window, 'event', { value: { currentTarget: undefined }, configurable: true, writable: true });
    try {
      if (typeof window.wikifier === 'function') window.wikifier('overlayReplace', '"saves"');
      else window.Wikifier.wikifyEval('<<overlayReplace "saves">>');
    } finally {
      if (descriptor) Object.defineProperty(window, 'event', descriptor);
      else Reflect.deleteProperty(window, 'event');
    }
    return true;
  })()`);
    await waitUntil(cdp, `document.querySelector('#customOverlayContent')?.innerText.trim().length > 0 && !document.querySelector('#customOverlay').classList.contains('hidden')`);
    const reopened = await cdp.evaluate(`(() => {
    const content = document.getElementById('customOverlayContent');
    const overlay = document.getElementById('customOverlay');
    return {
      shim: !!content.querySelector('.advbk-original'),
      panel: !!content.querySelector('.advbk'),
      visible: (content.innerText || '').trim().length,
      overlayHidden: overlay.classList.contains('hidden'),
    };
  })()`);
    check('停在模组分页关闭后重开，原版内容可见', !reopened.shim && !reopened.panel && reopened.visible > 0 && !reopened.overlayHidden, JSON.stringify(reopened));
    // 恢复成「覆盖层开着、停在模组分页」，后面的检查依赖这个状态
    await cdp.evaluate(`document.querySelector('#overlayTabs span[data-advbk-tab]').click(); true`);
    await waitUntil(cdp, `document.querySelector('.advbk-host')?.hidden === false`);
  }

  async function sessionChecks(cdp) {
    await cdp.evaluate(`(() => {
    sessionStorage.setItem('degrees-of-lewdity.state', '{"index":0,"history":[]}');
    sessionStorage.setItem('noidb', 'true');
    return true;
  })()`);
    await rescan(cdp);

    const rows = await cdp.evaluate(`(() => {
    const pane = document.querySelector('[data-advbk-pane="export"]');
    const read = addr => {
      const row = pane.querySelector('.advbk-row[data-addr="' + addr + '"]');
      return row ? { group: row.dataset.group, checked: row.querySelector('input').checked } : null;
    };
    return {
      snapshot: read('ss:degrees-of-lewdity.state'),
      noidb: read('ss:noidb'),
      groups: [...pane.querySelectorAll('.advbk-group')]
        .map(node => node.dataset.advbkGroupSection)
        .filter(id => id && id.indexOf('session/') === 0),
    };
  })()`);
    check('会话快照单独成组', rows.snapshot?.group === 'session/state', JSON.stringify(rows.snapshot));
    check('禁用IDB标记单独成组', rows.noidb?.group === 'session/noidb', JSON.stringify(rows.noidb));
    check('会话存储挂在游戏数据下', rows.groups.length === 2, rows.groups.join(','));
    check('标准档默认勾会话快照', rows.snapshot?.checked === true, JSON.stringify(rows.snapshot));
    check('标准档不勾禁用IDB标记', rows.noidb?.checked === false, JSON.stringify(rows.noidb));

    if (SHOT) {
      await cdp.evaluate(`document.querySelector('[data-advbk-view="expand"]').click(); true`);
      await afterLayout(cdp);
      await cdp.evaluate(`document.querySelector('[data-advbk-group-section="session/state"]')?.scrollIntoView({ block: 'center' }); true`);
      await afterLayout(cdp);
      const shot = await cdp.send('Page.captureScreenshot', { format: 'png' });
      await writeFile(SHOT.replace(/\.png$/i, '-session.png'), Buffer.from(shot.data, 'base64'));
    }

    // 收尾：清掉两个键再重扫，后面的包内容不受影响
    await cdp.evaluate(`(() => {
    sessionStorage.removeItem('degrees-of-lewdity.state');
    sessionStorage.removeItem('noidb');
    return true;
  })()`);
    await rescan(cdp);
  }

  /** 取消操作在导出首次等待之前执行，保证测试覆盖用户早期取消路径。 */
  async function presetChecks(cdp) {
    // 安全模式状态只该进全量档、解密口令该进标准与模组档：先种两个键，树上才看得到这两组
    await cdp.evaluate(`(() => {
    localStorage.setItem('ModLoadSwitch_startBeginCount', '1');
    localStorage.setItem('SimpleCryptWrapper_测试模组_password', 'probe');
    return true;
  })()`);
    // 同时把一个模组放入禁用列表：树上应当为它显示「已禁用」角标。
    // 直写列表键——2.1.0 的控制器没有 overwriteModIndexDBHiddenModList
    await cdp.evaluate(`(async () => {
    ${MOD_LAYOUT}
    const db = await new Promise((res, rej) => { const r = indexedDB.open(layout.db, 1); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
    await new Promise((res, rej) => {
      const t = db.transaction(layout.store, 'readwrite');
      const r = t.objectStore(layout.store).put(JSON.stringify(['probe.mod.zip']), layout.hidden);
      r.onsuccess = () => res();
      r.onerror = () => rej(r.error);
    });
    db.close();
    return true;
  })()`);
    // 给存档补一个 saveId：第二行应当显示「时间 | ID」
    await cdp.evaluate(`(async () => {
    const db = await new Promise((res, rej) => { const r = indexedDB.open('degrees-of-lewdity', 1); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
    const read = (store, key) => new Promise((res, rej) => { const t = db.transaction(store, 'readonly'); const r = t.objectStore(store).get(key); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
    const write = (store, record) => new Promise((res, rej) => { const t = db.transaction(store, 'readwrite'); const r = t.objectStore(store).put(record); r.onsuccess = () => res(); r.onerror = () => rej(r.error); });
    const detail = await read('details', 0);
    if (detail) {
      detail.data.metadata = { ...(detail.data.metadata ?? {}), saveId: 54008 };
      await write('details', detail);
    }
    db.close();
    return Boolean(detail);
  })()`);
    await rescan(cdp);
    const saveSub = await cdp.evaluate(`document.querySelector('.advbk-row[data-addr="save:idb/0"] .advbk-leaf-sub')?.textContent ?? ''`);
    check('存档行第二行是 时间 | ID', /\|\s*54008$/.test(saveSub), saveSub);

    // 模组列表行的名称要用加载器认的那套键名（AB_RENAME_KEYS 下也成立），不是写死的默认名
    const listLabel = await cdp.evaluate(`(() => {
    ${MOD_LAYOUT}
    const row = document.querySelector('[data-advbk-pane="export"] .advbk-row[data-addr="modlist:hidden"]');
    return { text: row?.querySelector('.advbk-row-label')?.textContent ?? '', want: layout.db + '/' + layout.hidden };
  })()`);
    check('模组列表行写实际键名', listLabel.text === listLabel.want, JSON.stringify(listLabel));

    const snapshot = () => cdp.evaluate(`(() => {
    const pane = document.querySelector('[data-advbk-pane="export"]');
    const rows = [...pane.querySelectorAll('.advbk-row[data-addr]')];
    const boxOf = row => row.querySelector('input[data-advbk-leaf]');
    const checked = rows.filter(row => boxOf(row)?.checked);
    return {
      note: pane.querySelector('[data-advbk-selection]')?.textContent ?? '',
      active: [...pane.querySelectorAll('[data-advbk-preset]')].filter(b => b.classList.contains('active')).map(b => b.dataset.advbkPreset),
      custom: !(pane.querySelector('[data-advbk-custom]')?.hidden ?? true),
      hints: [...pane.querySelectorAll('.advbk-hint-text')].map(node => node.textContent ?? ''),
      leaves: checked.map(row => row.dataset.addr),
      groups: checked.map(row => row.dataset.group),
      total: rows.length,
      enabled: rows.filter(row => !boxOf(row)?.disabled).length,
    };
  })()`);

    const initial = await snapshot();
    check('默认落在标准档', initial.active.length === 1 && initial.active[0] === 'standard', initial.active.join(','));
    const safeMode = addr => addr.startsWith('ls:ModLoadSwitch_');
    const disabledRows = await cdp.evaluate(`[...document.querySelectorAll('.advbk-row[data-kind="mod"]')]
    .filter(row => /(已禁用|Disabled)/.test(row.textContent))
    .map(row => row.dataset.addr)`);
    check('禁用列表里的模组带「已禁用」角标', disabledRows.includes('mod:probe.mod.zip'), JSON.stringify(disabledRows));
    const DECRYPT_KEY = 'ls:SimpleCryptWrapper_测试模组_password';
    check(
      '标准档不含模组数据、未识别数据与快照库',
      !initial.groups.some(group => group.startsWith('moddata/') || group.startsWith('other'))
        && !initial.leaves.includes('idb:AdvancedBackup')
        && !initial.leaves.some(safeMode),
      initial.leaves.join(','),
    );

    await cdp.evaluate(`document.querySelector('[data-advbk-preset="mods"]').click(); true`);
    const mods = await snapshot();
    check('模组档只勾模组', mods.leaves.length > 0 && mods.groups.every(group => group.startsWith('mods')), mods.leaves.join(','));
    check('模组档不勾安全模式状态', !mods.leaves.some(safeMode), mods.leaves.filter(safeMode).join(','));
    check(
      '解密口令归模组加载器且在标准与模组档都勾',
      initial.leaves.includes(DECRYPT_KEY) && mods.leaves.includes(DECRYPT_KEY)
        && initial.groups.includes('mods/decrypt') && mods.groups.includes('mods/decrypt'),
      JSON.stringify({ standard: initial.leaves.includes(DECRYPT_KEY), mods: mods.leaves.includes(DECRYPT_KEY) }),
    );
    check('换档后体积合计跟着变', mods.note !== initial.note, `${initial.note} → ${mods.note}`);

    await cdp.evaluate(`document.querySelector('[data-advbk-preset="full"]').click(); true`);
    const full = await snapshot();
    check(
      '全量档包含标准档，并带上模组数据与未识别数据',
      initial.leaves.every(addr => full.leaves.includes(addr))
        && full.groups.some(group => group.startsWith('moddata/'))
        && full.groups.some(group => group.startsWith('other')),
      `${initial.leaves.length} → ${full.leaves.length} 项`,
    );
    check(
      '全量档不勾内置注入模组',
      !full.groups.includes('mods/injected'),
      `${full.groups.filter(group => group === 'mods/injected').length} 项`,
    );
    check('全量档才带安全模式状态', full.leaves.some(safeMode), full.leaves.filter(safeMode).join(','));
    check(
      '全量档不提示未识别数据',
      !full.hints.some(text => /未识别|Unidentified/.test(text)),
      full.hints.join(' | '),
    );

    // 展开主要：只展开到分组，不展开到键（要连键一起看是「展开全部」）
    const viewState = await cdp.evaluate(`(() => {
    const pane = document.querySelector('[data-advbk-pane="export"]');
    const report = () => {
      const content = node => node.querySelector(':scope > .advbk-group-content');
      const sections = [...pane.querySelectorAll('.advbk-group')];
      const open = sections.filter(node => content(node)?.hidden === false);
      return {
        total: sections.length,
        open: open.length,
        leafOnlyOpen: open.filter(node => !content(node).querySelector('.advbk-group')).map(node => node.dataset.advbkGroupSection),
        leafOnlyClosed: sections.filter(node => content(node)?.hidden === true && !content(node).querySelector('.advbk-group')).length,
      };
    };
    pane.querySelector('[data-advbk-view="main"]').click();
    const main = report();
    pane.querySelector('[data-advbk-view="expand"]').click();
    const all = report();
    pane.querySelector('[data-advbk-view="collapse"]').click();
    return { main, all };
  })()`);
    check(
      '展开主要只到分组层',
      viewState.main.open > 0 && viewState.main.leafOnlyOpen.length === 0 && viewState.main.leafOnlyClosed > 0,
      JSON.stringify(viewState.main),
    );
    check(
      '展开全部连键层一起展开',
      viewState.all.open === viewState.all.total && viewState.all.leafOnlyOpen.length > 0,
      JSON.stringify(viewState.all),
    );

    // 手改一项 → 自定义；改回去 → 自动归位到标准
    await cdp.evaluate(`document.querySelector('[data-advbk-preset="standard"]').click(); true`);
    const pick = await cdp.evaluate(`(() => {
    const pane = document.querySelector('[data-advbk-pane="export"]');
    const box = [...pane.querySelectorAll('[data-advbk-leaf]')].find(node => !node.checked && !node.disabled);
    if (!box) return '';
    box.click();
    return box.dataset.advbkLeaf ?? '';
  })()`);
    const custom = await snapshot();
    check('手改后落回自定义', Boolean(pick) && custom.custom && custom.active.length === 0, JSON.stringify({ pick, custom: custom.custom, active: custom.active }));
    check('自定义时勾选生效', custom.leaves.includes(pick), pick);

    await cdp.evaluate(`document.querySelector('[data-advbk-leaf="${pick}"]').click(); true`);
    const back = await snapshot();
    check('改回原样自动归位', !back.custom && back.active[0] === 'standard', back.active.join(','));

    // 取消：导出按钮走完整流程前先中止，屏幕下方的提示给「已取消」，不落文件
    await cdp.evaluate(`document.querySelector('[data-advbk-preset="full"]').click(); true`);
    await cdp.evaluate(`(() => {
    document.querySelector('button[data-advbk-export]').click();
    document.querySelector('[data-advbk-cancel]').click();
    return true;
  })()`);
    const cancelled = await cdp.waitFor(
      `/(已取消|Cancelled)/.test(document.querySelector('.advbk-toast')?.textContent ?? '')`,
      30000,
    );
    const after = await cdp.evaluate(`(() => {
    const pane = document.querySelector('[data-advbk-pane="export"]');
    return {
      status: document.querySelector('.advbk-toast')?.textContent ?? '',
      progressHidden: pane.querySelector('.advbk-progress')?.hidden ?? false,
      exportEnabled: !pane.querySelector('button[data-advbk-export]')?.disabled,
    };
  })()`);
    check('导出可取消且不留半成品', cancelled && after.progressHidden && after.exportEnabled, JSON.stringify(after));

    // 收尾：种下的两个键与禁用列表清掉，后面的包不受它们影响
    await cdp.evaluate(`(async () => {
    localStorage.removeItem('ModLoadSwitch_startBeginCount');
    localStorage.removeItem('SimpleCryptWrapper_测试模组_password');
    ${MOD_LAYOUT}
    const db = await new Promise((res, rej) => { const r = indexedDB.open(layout.db, 1); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
    await new Promise((res, rej) => {
      const t = db.transaction(layout.store, 'readwrite');
      const r = t.objectStore(layout.store).put('[]', layout.hidden);
      r.onsuccess = () => res();
      r.onerror = () => rej(r.error);
    });
    db.close();
    return true;
  })()`);
    await rescan(cdp);

    await cdp.evaluate(`document.querySelector('[data-advbk-preset="standard"]').click(); true`);
  }

  /** 单组失败隔离：把存档库的 getAll 打成抛错，只有存档组该报错。
   * 桩装在原型上，必须还原，否则后面的读档全部失败。
   */
  async function failureChecks(cdp) {
    await cdp.evaluate(`(() => {
    window.__advbkGetAll = IDBObjectStore.prototype.getAll;
    IDBObjectStore.prototype.getAll = function (...args) {
      if (this.name === 'saves') throw new Error('probe failure');
      return window.__advbkGetAll.apply(this, args);
    };
    return true;
  })()`);
    await rescan(cdp);
    const failed = await cdp.waitFor('document.querySelector(".advbk-error")', 20000);
    check('采集失败在树上可见', failed);

    const isolated = await cdp.evaluate(`(() => {
    const errors = [...document.querySelectorAll('.advbk-error')];
    return {
      collectors: errors.map(node => node.dataset.collector),
      retry: errors.every(node => !!node.querySelector('.advbk-retry')),
      mods: document.querySelectorAll('.advbk-row[data-kind="mod"]').length,
      slots: [...document.querySelectorAll('.advbk-row[data-kind="save"]')].map(row => row.dataset.addr),
      text: errors[0]?.textContent ?? '',
    };
  })()`);
    check('只有该组报错', isolated.collectors.length === 1 && isolated.collectors[0] === 'saves', JSON.stringify(isolated.collectors));
    check('失败行带重试按钮', isolated.retry);
    check('存档采集失败时仍列出槽位，不影响其他组', isolated.mods >= 1 && isolated.slots.includes('save:idb/0'), JSON.stringify(isolated));
    check('失败行有文案', isolated.text.length > 0, isolated.text);

    await cdp.evaluate(`(() => { IDBObjectStore.prototype.getAll = window.__advbkGetAll; delete window.__advbkGetAll; return true; })()`);
    await cdp.evaluate(`document.querySelector('.advbk-retry').click(); true`);
    const recovered = await cdp.waitFor(
      `!document.querySelector(".advbk-error") && document.querySelector('.advbk-row[data-kind="save"][data-addr="save:idb/0"]')`,
      20000,
    );
    check('单组重试后恢复', recovered);

    const kept = await cdp.evaluate(`({
    mods: document.querySelectorAll('.advbk-row[data-kind="mod"]').length,
    errors: document.querySelectorAll('.advbk-error').length,
  })`);
    check('重试不丢其他组条目', kept.mods >= 1 && kept.errors === 0, JSON.stringify(kept));
  }

  return { panelChecks, sessionChecks, presetChecks, failureChecks };
}
