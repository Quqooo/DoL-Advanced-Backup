import assert from 'node:assert/strict';
import { bundle, root } from '../../tests/support/bundle.mjs';
import { startGame } from '../../tests/game/host.mjs';
import { gameCdp } from '../../tests/game/cdp.mjs';
import { binary, sha256, sizes } from '../dataset.mjs';
import * as page from './browser-work.mjs';

export async function browserCases(config, work) {
  const cleanup = [];
  try {
    const host = await startGame({ after: callback => cleanup.push(callback) }, work, {
      regression: true, launchArgs: ['--enable-precise-memory-info', '--js-flags=--expose-gc'],
    });
    const cdp = await gameCdp(host.page, host.page.context());
    const js = await bundle({
      stdin: {
        contents: [
          "export { importBundle } from './src/app/import';",
          "export { bundleOfZip } from './src/restore/zipbundle';",
          "export { measureDatabase, estimateDatabase } from './src/store/idb/dump';",
        ].join('\n'),
        loader: 'ts', resolveDir: root,
      },
      format: 'iife', globalName: 'AdvbkBench',
    });
    await cdp.evaluate(js + '\nwindow.AdvancedBackup.open(); true');
    await host.page.locator('#overlayTabs span[data-advbk-tab]').click();
    await host.page.locator('[data-advbk-scan="ready"]').waitFor({ timeout: 60_000 });

    const spec = sizes[config.size];
    await cdp.evaluate('window.benchmarkRecords = ' + page.benchmarkRecords + '; true');
    const rows = {};
    const run = async (name, fn, ...args) => {
      rows[name] = await cdp.evaluate('(' + page.measure + ')(' + fn + ',' + JSON.stringify(args) + ','
        + JSON.stringify({ rounds: config.rounds, warmup: config.warmup }) + ')');
    };
    const invoke = (fn, ...args) => cdp.evaluate('(' + fn + ')(...' + JSON.stringify(args) + ')');
    await invoke(page.seedStorage, spec.keys);
    await run('scan', page.scan);
    assert.ok(rows.scan.every(row => row.rows >= spec.keys));
    await invoke(page.seedStorage, 0);
    await cdp.evaluate('window.binary = ' + binary + '; true');
    await invoke(page.seedDatabases, spec, config.seed);

    await run('idb.coarse', async () => window.AdvbkBench.measureDatabase('P2BenchSolo', { maxRecords: 50 }));
    await run('idb.estimate', async () => window.AdvbkBench.estimateDatabase('P2BenchSolo', 100));
    await run('idb.full', async () => window.AdvbkBench.measureDatabase('P2BenchSolo', {
      maxRecords: Number.MAX_SAFE_INTEGER, maxBytes: Number.MAX_SAFE_INTEGER,
    }));
    assert.ok(rows['idb.full'].every(row => row.complete && row.count === spec.records + 2));
    assert.ok(rows['idb.coarse'].every(row => !row.complete && row.count === 50));
    assert.ok(rows['idb.estimate'].every(row => row.count === spec.records + 2 && row.bytes > 0));

    const compression = config.compression;
    for (const [mode, codec] of [['file', compression], ['blob', compression], ['blob', 'none']]) {
      if (rows['export.' + mode + '.' + codec]) continue;
      await invoke(page.prepareExport, mode);
      await run('export.' + mode + '.' + codec, page.exportPackage, codec);
      const artifact = await cdp.evaluate(mode === 'file' ? `(async () => {
        const directory = await navigator.storage.getDirectory();
        const file = await (await directory.getFileHandle('ab-bench.zip')).getFile();
        return [...new Uint8Array(await file.slice(0, 4).arrayBuffer()), file.size];
      })()` : `(async () => {
        const file = window.__p2Payload;
        return [...new Uint8Array(await file.slice(0, 4).arrayBuffer()), file.size];
      })()`);
      assert.deepEqual(artifact.slice(0, 4), [80, 75, 3, 4]);
      assert.equal(artifact[4], rows['export.' + mode + '.' + codec].at(-1).written);
    }

    const multiple = ['idb:P2BenchA', 'idb:P2BenchB', 'idb:P2BenchC'];
    for (const auto of [false, true]) {
      await cdp.evaluate(`localStorage.setItem('AdvancedBackup:settings', JSON.stringify({ autoSnapshot: ${auto} })); true`);
      for (const [shape, selected] of [['solo', ['idb:P2BenchSolo']], ['multiple', multiple]]) {
        const name = 'restore.blob.' + shape + '.snapshot-' + auto;
        await run(name, page.restoreBlob, selected);
        assert.ok(rows[name].every(row => Object.hasOwn(row.heapByPhase, 'snapshot') === auto));
      }
    }
    await invoke(page.prepareZip);
    await run('restore.zip-handle', page.restoreHandle, multiple);
    await cdp.evaluate('(' + page.exportPackage + ')(() => {}, "none", true)');
    await invoke(page.prepareZip);
    await run('restore.modpack-handle', page.restoreHandle, multiple);
    assert.deepEqual(host.errors, []);
    const gameVersion = await cdp.evaluate("String(window.StartConfig?.version ?? window.SugarCube?.StartConfig?.version ?? '')");
    return {
      rows,
      browser: host.page.context().browser().version(),
      gameVersion,
      modSha256: sha256(host.zip),
      fixture: { shape: spec, seed: config.seed,
        recipeSha256: sha256([binary, page.seedStorage, page.seedDatabases].join('\n')) },
    };
  } finally {
    for (const close of cleanup.reverse()) await close();
  }
}
