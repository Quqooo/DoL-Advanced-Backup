import assert from 'node:assert/strict';
import test from 'node:test';
import { load } from '../support/unit.mjs';

const { LEGACY_SAVE_ADDR, saveAddr } = await load('core/address.ts', 'warnings-address');
const { openBundle } = await load('restore/bundle.ts', 'warnings-bundle');
const { planRestore } = await load('restore/plan/index.ts', 'warnings-plan');
const { collectPackageWarnings } = await load('restore/plan/warnings.ts', 'warnings-collect');
const { restoreWarningLines } = await load('ui/restore-warnings.ts', 'warnings-text');
const { setLangPref, t } = await load('ui/i18n.ts', 'warnings-lang');
const { softWarnings } = await load('ui/panel/tree/model.ts', 'warnings-selection');
const { pack } = await load('pack/index.ts', 'warnings-pack', { plugins: [{
  name: 'warning-fixture-saves',
  setup(build) {
    build.onResolve({ filter: /store[/]saves$/ }, args => args.importer.endsWith('sections.ts')
      ? { path: 'saves', namespace: 'warnings-fixture' } : undefined);
    build.onLoad({ filter: /^saves$/, namespace: 'warnings-fixture' }, () => ({ contents: `
      export const readLegacy = () => ({
        saves: JSON.stringify({ autosave: { state: { loadedVersion: '0.5.13.10' } }, slots: [null] }),
        details: null,
      });
      export const readSaveSlots = async slots => ({
        saves: [
          { slot: 1, data: { bad: Object.assign([1], { extra: 'fixture' }) } },
          { slot: 2, data: { ok: 1 } },
          { slot: 3, data: { loadedVersion: '0.5.13.10', delta: [{ variables: { saveVersions: ['0.5.12.9'] } }] } },
          { slot: 4, data: { index: 1, history: [{}, { variables: { saveVersions: ['0.5.12.10'] } }] } },
        ].filter(record => slots.has(record.slot)),
        details: [],
      });
    ` }));
  },
}] });

function messages(warnings, lang) {
  setLangPref(lang);
  return restoreWarningLines(warnings, t());
}

test('所选存档使用各自的游戏版本，缺少版本时参考备份版本', async () => {
  const selected = new Set([saveAddr(2), saveAddr(3), saveAddr(4), LEGACY_SAVE_ADDR]);
  const { bytes } = await pack(selected, { compression: 'none', skipCompressed: false },
    { game: '0.5.13.8', mod: '1' });
  const bundle = await openBundle(bytes);
  const plan = await planRestore({ bundle, mode: 'merge' });
  const context = { gameVersion: '0.5.13.9', packGameVersion: bundle.manifest.game };
  const warnings = [saveAddr(3), LEGACY_SAVE_ADDR].map(addr => ({ code: 'newer-save', addr }));
  assert.deepEqual(softWarnings(selected, plan.items, context), warnings);
  assert.deepEqual(softWarnings(new Set([saveAddr(2), saveAddr(4)]), plan.items, context), []);
  assert.deepEqual(softWarnings(selected, plan.items, { ...context, gameVersion: '' }), []);
  assert.deepEqual(softWarnings(selected, plan.items, { gameVersion: '0.5.13.9' }), []);
  assert.deepEqual(softWarnings(selected, plan.items, { ...context, packGameVersion: '0.5.14.0' }),
    [{ code: 'newer-save', addr: saveAddr(2) }, ...warnings]);
});

test('导出跳过不支持值生成 partial：计划和启动文本都含受保护的准确地址', async () => {
  const skipped = saveAddr(1);
  const kept = saveAddr(2);
  const callbacks = [];
  const { bytes } = await pack(new Set([skipped, kept]), {
    compression: 'none', skipCompressed: false,
    onUnsupported(error) { callbacks.push(error.id); return 'skip'; },
  }, { game: 'fixture', mod: '1' });
  assert.deepEqual(callbacks, ['unsupportedValue']);
  const bundle = await openBundle(bytes);
  const plan = await planRestore({ bundle, mode: 'clean' });
  assert.deepEqual([...plan.available], [kept]);
  assert.deepEqual([...plan.protected], [skipped]);
  assert.deepEqual(plan.warnings, collectPackageWarnings(bundle));
  assert.equal(plan.warnings.length, 1, '数值 API 继续以警告种类计数，不按明细数量重计');
  assert.deepEqual(plan.warnings[0].entries, [skipped]);
  assert.match(messages(plan.warnings, 'zh')[0], /不完整.*保留本机对应的数据/);
  assert.match(messages(plan.warnings, 'en')[0], /incomplete.*keeps the local data/);
  assert.ok(messages(plan.warnings, 'en')[0].includes(skipped));
});

test('旧包 Cookie、缺失文件、更新版本、未记录跳过地址均有可读明细', async () => {
  const missing = 'mods/<missing>.zip';
  const fixture = {
    manifest: {
      format: 1, mod: '999.0.0', sections: [], mods: { items: [{ file: missing }] }, blobs: [],
      index: { keys: [{ a: 'ck:legacy-cookie', b: 1 }, { a: 'ls:keep', b: 2 }], saves: [], legacy: false, dbs: [] },
      options: { partial: true },
    },
    has: () => false,
  };
  const warnings = collectPackageWarnings(fixture);
  assert.deepEqual(warnings.map(warning => warning.code), ['newer-package', 'missing-entry', 'cookie-unsupported', 'partial-package']);
  assert.equal(warnings[2].detail, '1', '保留旧 Cookie 条数明细');
  const en = messages(warnings, 'en');
  assert.match(en[0], /newer.*999[.]0[.]0/);
  assert.ok(en[1].includes(missing), '格式器返回普通文本，调用方负责用 textContent 输出');
  assert.match(en[2], /Cookies.*ck:legacy-cookie/);
  assert.match(en[3], /does not list the skipped items/);
  const zh = messages(warnings, 'zh');
  assert.match(zh[0], /更新版本.*999[.]0[.]0/);
  assert.match(zh[2], /不会恢复.*ck:legacy-cookie/);
  assert.match(zh[3], /未记录跳过的条目/);
});
