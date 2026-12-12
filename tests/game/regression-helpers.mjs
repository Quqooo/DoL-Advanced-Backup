import { crc32 } from 'node:zlib';
/** 连续两帧让布局观察器及其下一帧回调完成。 */
export async function afterLayout(cdp) {
  await cdp.evaluate('new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => done(true))))');
}

export async function waitUntil(cdp, condition) {
  if (!await cdp.waitFor(condition, 30000)) throw new Error('等待页面状态超时 ' + condition);
}

const hex32 = value => (value >>> 0).toString(16).padStart(8, '0');

function repack(files, patch, tune) {
  const manifest = JSON.parse(new TextDecoder().decode(files['manifest.json']));
  for (const [file, data] of Object.entries(patch)) {
    files[file] = data;
    const crc = hex32(crc32(data));
    for (const list of [manifest.sections, manifest.mods.items, manifest.blobs]) {
      const entry = list.find(item => item.file === file);
      if (!entry) continue;
      entry.bytes = data.length;
      entry.crc32 = crc;
    }
  }
  tune?.(manifest);
  files['manifest.json'] = new TextEncoder().encode(JSON.stringify(manifest));
  return files;
}

function loaderAtLeast(version, major, minor) {
  const match = /^v?(\d+)\.(\d+)/.exec(version);
  if (!match) return null;
  return Number(match[1]) > major || (Number(match[1]) === major && Number(match[2]) >= minor);
}

function diffLines(before, after, unit) {
  const lines = [];
  const slots = new Set([...before, ...after].map(item => item.slot));
  for (const slot of [...slots].sort((left, right) => left - right)) {
    const first = before.find(item => item.slot === slot);
    const second = after.find(item => item.slot === slot);
    if (first?.hash === second?.hash) continue;
    lines.push(`${unit} ${slot}：前 ${first?.text ?? '缺失'} → 后 ${second?.text ?? '缺失'}`);
  }
  return lines.join('\n');
}

async function fullSelection(cdp) {
  await cdp.evaluate(`document.querySelector('[data-advbk-pane="export"] [data-advbk-preset="full"]').click(); true`);
  return cdp.evaluate(`[...document.querySelectorAll('[data-advbk-pane="export"] .advbk-row[data-addr]')]
    .filter(row => row.querySelector('input[data-advbk-leaf]')?.checked)
    .map(row => row.dataset.addr)`);
}

/**
 * 采集结果变了（例如新写了一个键）要重扫，缓存里没有新键。
 *
 * 扫描期间「重新扫描」是禁用的：直接点会落空，而 `ready` 还是上一轮的值，
 * 于是拿到的是一棵不含刚写入数据的旧树。等按钮可用再点，这一下才算数。
 */
async function rescan(cdp) {
  const ready = await cdp.waitFor(
    `!document.querySelector('[data-advbk-pane="export"] [data-advbk-refresh]')?.disabled`,
    60000,
  );
  if (!ready) throw new Error('重新扫描按钮持续不可用');
  const before = await cdp.evaluate('window.AdvancedBackup.debug.scanCount()');
  await cdp.evaluate(`document.querySelector('[data-advbk-pane="export"] [data-advbk-refresh]').click(); true`);
  // `ready` 可能仍属于上一轮：要等新一轮真正提交，不能把旧树当成刚写入的数据
  if (!await cdp.waitFor(`window.AdvancedBackup.debug.scanCount() > ${before}`, 30000)) {
    throw new Error('重新扫描没有提交新结果');
  }
  if (!await cdp.waitFor(`document.querySelector('[data-advbk-pane="export"] [data-advbk-scan="ready"]')`, 30000)) {
    throw new Error('重新扫描后界面未进入就绪状态');
  }
  await afterLayout(cdp);
}

/**
 * 重载并确认新页面接手。
 *
 * 导航还没落地时旧页面的脚本仍然能跑，`waitFor('SugarCube …')` 会立刻命中旧页面，
 * 因此后续注入的助手函数落在即将销毁的文档里。以「标记消失」判定才准确。
 */
async function reloadPage(cdp) {
  await cdp.evaluate(`window.__abReloadMark = 1; true`);
  await cdp.send('Page.reload');
  return cdp.waitFor(`window.__abReloadMark === undefined`, 120000);
}

/** 恢复可能跑几分钟：后台跑 + 轮询，卡住时还能读出走到哪一步 */
async function runImport(cdp, name, mode, extra) {
  await cdp.evaluate(`window.__ab.startImport('${name}', '${mode}', ${JSON.stringify(extra ?? null)})`);
  const done = await cdp.waitFor('window.__abJob?.done', 300000);
  if (!done) {
    throw new Error(`恢复卡住：${await cdp.evaluate('JSON.stringify(window.__abJob?.steps ?? [])')}`);
  }
  return cdp.evaluate('window.__abJob.result ?? { failed: -1, failures: [String(window.__abJob.error)] }');
}

export { diffLines, fullSelection, hex32, loaderAtLeast, reloadPage, repack, rescan, runImport };
