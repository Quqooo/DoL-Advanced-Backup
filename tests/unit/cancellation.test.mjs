// 导出与恢复的取消边界：最后写入、自动快照和部分写入后的缓存失效
import assert from 'node:assert/strict';
import test from 'node:test';
import { load } from '../support/unit.mjs';

function deferred() {
  let resolve;
  const promise = new Promise(done => { resolve = done; });
  return { promise, resolve };
}
const stubPlugin = stubs => ({
  name: 'cancellation-stubs',
  setup(build) {
    const mapped = new Map(stubs.map(([filter, contents], index) => [filter, { contents, path: String(index) }]));
    for (const [filter, value] of mapped) {
      build.onResolve({ filter }, () => ({ path: value.path, namespace: 'cancel' }));
    }
    build.onLoad({ filter: /.*/, namespace: 'cancel' }, args => ({ contents: mapped.get([...mapped.keys()][Number(args.path)]).contents, loader: 'js' }));
  },
});

const { packTo } = await load('pack/assemble.ts', 'cancellation-assemble', {
  plugins: [stubPlugin([
    [/sections$/, `export async function buildSections() {
      return { modNames: ['a.mod.zip', 'b.mod.zip'], refs: new Set(), index: {}, skipped: [] };
    }`],
    [/store\/mods$/, 'export async function openModReader() { return { close() {} }; }'],
    [/pack\/mods$|\.\/mods$/, `
      export async function planMods() { return { items: [], plans: [
        { file: 'mods/a.zip', stored: 'a.mod.zip', bytes: 1 },
        { file: 'mods/b.zip', stored: 'b.mod.zip', bytes: 1 },
      ] }; }
      export async function readMod(reader, stored) { return { bytes: new Uint8Array([stored.startsWith('a') ? 3 : 7]) }; }
      export async function assertModUnchanged() {}
    `],
  ])],
});

test('最后一个模组写入期间取消，不继续写中央目录或返回成功', async () => {
  const controller = new AbortController();
  const chunks = [];
  const sink = {
    async write(chunk) {
      chunks.push(new Uint8Array(chunk));
      await Promise.resolve();
      if (chunk.length === 1 && chunk[0] === 7) controller.abort();
    },
  };
  await assert.rejects(
    packTo(sink, new Set(), { compression: 'none', skipCompressed: false }, { game: 'test', mod: '1' }, { signal: controller.signal }),
    error => error.name === 'AbortError',
  );
  assert.equal(chunks.at(-1).length, 1);
  assert.equal(chunks.at(-1)[0], 7, '取消后不得再写中央目录或 EOCD');
});

test('中央目录写入期间取消，不返回成功或继续写 EOCD', async () => {
  const controller = new AbortController();
  let sawCentral = false;
  let writesAfterCancel = 0;
  const sink = {
    async write(chunk) {
      if (controller.signal.aborted) writesAfterCancel++;
      if (chunk.length >= 4 && new DataView(chunk.buffer, chunk.byteOffset, chunk.byteLength).getUint32(0, true) === 0x02014b50) {
        sawCentral = true;
        await Promise.resolve();
        controller.abort();
      }
    },
  };
  await assert.rejects(
    packTo(sink, new Set(), { compression: 'none', skipCompressed: false }, { game: 'test', mod: '1' }, { signal: controller.signal }),
    error => error.name === 'AbortError',
  );
  assert.equal(sawCentral, true);
  assert.equal(writesAfterCancel, 0, '中央目录取消后不得继续写 EOCD');
});

test('ModPack 最终容器写入期间取消，不返回成功', async () => {
  const controller = new AbortController();
  const sink = {
    async write(chunk) {
      if (chunk.length === 8) {
        await Promise.resolve();
        controller.abort();
      }
    },
  };
  await assert.rejects(
    packTo(sink, new Set(), { compression: 'none', skipCompressed: false, selfScript: new Uint8Array([1]), modpackWrap: true },
      { game: 'test', mod: '1' }, { signal: controller.signal }),
    error => error.name === 'AbortError',
  );
});

/* 恢复域：用真实 restorePackage，替换计划与写入两步 */
const { restorePackage } = await load('restore/index.ts', 'cancellation-restore', {
  plugins: [stubPlugin([
    [/\.\/plan$/, `export async function planRestore() { return {
      available: new Set(['ls:a']), sections: {}, loadSections: async () => ({ keys: { items: [] } }),
    }; }`],
    [/\.\/plan\/sections$/, 'export function verifySectionIndex() {}'],
    [/\.\/apply$/, 'export async function applyPlan() { throw new Error("不应进入写入"); }'],
  ])],
});

test('已取消的恢复不会调用自动快照或写入', async () => {
  let beforeWrite = 0;
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(restorePackage({
    bundle: {}, mode: 'merge', signal: controller.signal,
    onBeforeWrite: async () => { beforeWrite++; },
  }), error => error.name === 'AbortError');
  assert.equal(beforeWrite, 0);
});

/* 应用层：保留真实导入编排和会话，替换恢复、扫描与快照 */
const session = { resets: 0 };
const app = await load('app/import.ts', 'cancellation-import', {
  plugins: [stubPlugin([
    [/host\/game$/, 'export function dbName() { return "test"; } export function dbNameReady() { return true; } export async function waitForDbName() { return "test"; }'],
    [/\.\/scan$/, 'export async function scan() { return { at: 0, items: [], errors: {}, claims: {} }; }'],
    [/store\/prefs$/, 'export function readPrefs() { return { restoreMode: "merge", keepSelf: true, autoSnapshot: true }; }'],
    [/\.\.\/restore$/, `export async function restorePackage(input) {
      input.onProgress({ phase: 'apply', ratio: 0, label: 'saves' });
      await globalThis.__cancelImport.wait();
      throw new DOMException('已取消', 'AbortError');
    }`],
    [/snapshot\/auto$/, 'export async function autoSnapshot() { throw new Error("不应创建快照"); }'],
    [/\.\/session$/, 'export function resetScan() { globalThis.__cancelImport.resets++; }'],
  ])],
});

test('部分写入后取消仍作废扫描缓存', async () => {
  const wait = deferred();
  globalThis.__cancelImport = { wait: () => wait.promise, resets: session.resets };
  const flight = app.importBundle({ bundle: { manifest: { format: 3 }, has: () => false }, mode: 'merge' });
  await new Promise(setImmediate);
  wait.resolve();
  await assert.rejects(flight, error => error.name === 'AbortError');
  assert.equal(globalThis.__cancelImport.resets, 1);
  delete globalThis.__cancelImport;
});

/* 导出收尾：打包完成之后的取消仍必须中止文件流 */
const exporter = await load('app/export.ts', 'cancellation-export', {
  plugins: [stubPlugin([
    [/host\/download$/, `export async function openSink() { return { method: 'picker', stream: () => globalThis.__cancelExport.stream }; }`],
    [/host\/env$/, 'export function gameVersion() { return "test"; }'],
    [/host\/self$/, 'export async function readSelfScript() { return null; }'],
    [/store\/prefs$/, 'export function readPrefs() { return { compression: "none", skipCompressed: false, selfRestore: false, modpackWrap: false }; }'],
    [/\.\/scan$/, 'export async function scan() { return { items: [] }; }'],
    [/\.\.\/pack$/, `export function packName() { return 'cancel.zip'; }
      export async function pack() { throw new Error('本用例不走内存打包'); }
      export async function packTo() { globalThis.__cancelExport.controller.abort(); return {
        name: 'cancel.zip', size: 1, manifest: { sections: [], mods: { items: [] }, options: {} },
      }; }`],
  ])],
});

test('打包完成后、关闭文件前取消，走 abort 而不是提交文件', async () => {
  const controller = new AbortController();
  const calls = [];
  globalThis.__cancelExport = {
    controller,
    stream: { async close() { calls.push('close'); }, async abort() { calls.push('abort'); } },
  };
  await assert.rejects(exporter.exportPackage({ signal: controller.signal }), error => error.name === 'AbortError');
  assert.deepEqual(calls, ['abort']);
  delete globalThis.__cancelExport;
});

const androidExport = await load('app/export.ts', 'progress-android-export', {
  plugins: [stubPlugin([
    [/\/dialog$/, 'export async function chooseDialog() { return globalThis.__exportProgress.choice.promise; }'],
    [/host\/env$/, 'export function gameVersion() { return "test"; }'],
    [/host\/self$/, 'export async function readSelfScript() { return null; }'],
    [/store\/prefs$/, 'export function readPrefs() { return { compression: "none", skipCompressed: false, selfRestore: false, modpackWrap: false }; }'],
    [/\.\/scan$/, 'export async function scan() { return { items: [] }; }'],
    [/\.\.\/pack$/, `export function packName() { return 'parts.zip'; }
      export async function pack() { throw new Error('不应合并为整包字节'); }
      export async function packTo(sink, selected, options, meta, hooks) {
        const bytes = new Uint8Array(32 * 1024 * 1024 + 1024);
        await sink.write(bytes);
        hooks.onProgress({ phase: 'assemble', ratio: 1 });
        return { name: 'parts.zip', size: bytes.length, manifest: { sections: [], mods: { items: [] }, options: {} } };
      }`],
  ])],
});

function androidFixture(t) {
  const options = deferred();
  const part = [deferred(), deferred()];
  const received = [deferred(), deferred()];
  const calls = [];
  globalThis.window = { cordova: { plugins: { saveDialog: {
    saveFile(_blob, filename) {
      const index = calls.push(filename) - 1;
      received[index].resolve();
      return part[index].promise;
    },
  } } } };
  globalThis.__exportProgress = { choice: options };
  t.after(() => {
    delete globalThis.window;
    delete globalThis.__exportProgress;
  });
  return { options, part, received, calls };
}

test('安卓分卷从选择、校验到最后一卷完成都在同一次导出进度内', async t => {
  const { options, part, received, calls } = androidFixture(t);
  const events = [];
  const flight = androidExport.exportPackage({ selected: [], onProgress: info => events.push(info) });
  await new Promise(setImmediate);
  assert.equal(events.at(-1).phase, 'save-choice');
  options.resolve('split');
  await received[0].promise;
  assert.ok(events.some(info => info.phase === 'split-checksum' && info.detail.done > 0));
  assert.equal(events.at(-1).phase, 'save-part');
  assert.deepEqual(events.at(-1).detail, { unit: 'parts', done: 1, total: 2 });
  assert.deepEqual(calls, ['parts-split.z01']);
  const firstRatio = events.at(-1).ratio;
  part[0].resolve('content://part/1');
  await received[1].promise;
  assert.deepEqual(events.at(-1).detail, { unit: 'parts', done: 2, total: 2 });
  assert.ok(firstRatio < events.at(-1).ratio && events.at(-1).ratio < 1);
  part[1].resolve('content://part/2');
  assert.equal((await flight).method, 'cordova');
  assert.equal(events.at(-1).ratio, 1);
  assert.ok(events.every((info, index) => index === 0 || info.ratio >= events[index - 1].ratio));
});

test('安卓取消时等待当前分卷保存回调，不再打开下一卷', async t => {
  const { options, part, received, calls } = androidFixture(t);
  const controller = new AbortController();
  const events = [];
  const flight = androidExport.exportPackage({ selected: [], signal: controller.signal, onProgress: info => events.push(info) });
  const cancelled = assert.rejects(flight, { name: 'AbortError' });
  options.resolve('split');
  await received[0].promise;
  controller.abort();
  part[0].resolve('content://part/1');
  await cancelled;
  assert.deepEqual(calls, ['parts-split.z01']);
  assert.ok(events.every(info => info.ratio < 1));
});

/* 真实 applyPlan 和 mirrorPlan：只替换存储 I/O，模拟已开始的删除事务在取消后提交。 */
const { applyPlan } = await load('restore/apply/index.ts', 'cancellation-mirror', {
  plugins: [stubPlugin([
    [/plan\/sections$/, 'export function verifySectionIndex() {}'],
    [/plan\/items$/, 'export function modAddrOf() { throw new Error("unexpected mod"); }'],
    [/plan\/mirror$/, 'export function freezeMirror() { throw new Error("already frozen"); } export function prepareMirror() {}'],
    [/db-targets$/, 'export function assertSelectedDbTargets() {}'],
    [/store\/idb$/, 'export async function databases() { return []; }'],
    [/store\/pending-drop$/, 'export function addPendingDrop(names) { globalThis.__mirrorCancel.pending.push(...names); } export function removePendingDrop() {} export function isProtectedDb() { return false; }'],
    [/store\/address$/, 'export function removeAddr(addr) { return globalThis.__mirrorCancel.remove(addr); }'],
    [/^\.\/dbs$/, 'export async function applyDbs() {} export async function openDbSections() {}'],
    [/^\.\/saves$/, 'export async function applySaves() {} export async function applyLegacy() {}'],
    [/^\.\/keys$/, 'export async function applyKeys(state) { state.report.applied.settings = 1; }'],
    [/^\.\/mods$/, 'export async function readVerifiedMod() { throw new Error("unexpected mod"); } export async function applyMods() {} export async function reconcileModOrder() { globalThis.__mirrorCancel.reconciled++; } export function isLocalModPackageKey() { return false; } export async function uninstallMod() { throw new Error("unexpected mod removal"); }'],
  ])],
});

function mirrorInput(signal, onProgress) {
  return {
    signal,
    onProgress,
    plan: {
      mode: 'clean', bundle: { manifest: { format: 2 } },
      sections: { keys: { items: [] } }, warnings: [],
      items: [{ addr: 'ls:kept', kind: 'ls', group: 'settings' }],
    },
    selected: new Set(['ls:kept']),
    mirror: {
      scope: new Set(['settings']),
      modRemovals: new Map(), failures: [],
      candidates: [
        { addr: 'idb:a', kind: 'idb', group: 'settings' },
        { addr: 'ls:b', kind: 'ls', group: 'settings' },
        { addr: 'ls:c', kind: 'ls', group: 'other' },
        { addr: 'mod:kept', kind: 'mod', group: 'mods' },
      ],
    },
  };
}

test('镜像期间取消等待当前项结算，保留写入与删除结果，不再开事务', async () => {
  const controller = new AbortController();
  const entered = deferred();
  const commit = deferred();
  const calls = [];
  const progress = [];
  const memory = {
    pending: [], reconciled: 0,
    remove(addr) { calls.push(addr); entered.resolve(); return commit.promise; },
  };
  globalThis.__mirrorCancel = memory;
  const flight = applyPlan(mirrorInput(controller.signal, p => progress.push(p)));
  let finished = false;
  void flight.then(() => { finished = true; });
  await entered.promise;
  controller.abort();
  await new Promise(setImmediate);
  assert.equal(finished, false, '须等待事务结算');
  commit.resolve({ status: 'deleted' });
  const report = await flight;
  assert.equal(report.cancelled, true);
  assert.deepEqual(report.applied, { settings: 1 });
  assert.deepEqual(report.deleted, { settings: 1 });
  assert.deepEqual(report.failures, []);
  assert.deepEqual(calls, ['idb:a']);
  assert.deepEqual(memory.pending, ['a']);
  assert.equal(memory.reconciled, 0);
  assert.notEqual(progress.at(-1).ratio, 1);
  delete globalThis.__mirrorCancel;
});

test('取消时正在结算的删除失败如实保留，不标记待删或开始下一项', async () => {
  const controller = new AbortController();
  const failure = new Error('synthetic transaction abort');
  const calls = [];
  const memory = {
    pending: [], reconciled: 0,
    async remove(addr) { calls.push(addr); controller.abort(); return { status: 'failed', error: failure }; },
  };
  globalThis.__mirrorCancel = memory;
  const report = await applyPlan(mirrorInput(controller.signal));
  assert.equal(report.cancelled, true);
  assert.deepEqual(report.deleted, {});
  assert.deepEqual(report.failures, [{ category: 'settings', item: 'idb:a', error: failure }]);
  assert.deepEqual(calls, ['idb:a']);
  assert.deepEqual(memory.pending, []);
  delete globalThis.__mirrorCancel;
});

test('开始首项写入前在进度回调中取消，仍报告 AbortError', async () => {
  const controller = new AbortController();
  await assert.rejects(applyPlan(mirrorInput(controller.signal, p => {
    if (p.label === 'keys') controller.abort();
  })), error => error.name === 'AbortError');
});
