// 旧式存档：只有本体真有存档才列条目；空壳（只剩 dolSaveDetails）不列、也不许进包
import { load, check, eq } from '../support/unit.mjs';

const { legacyHasSave } = await load('core/legacy.ts', 'legacy-has');

/* ---------- 判据 ---------- */
const EMPTY = JSON.stringify({ id: 'degrees-of-lewdity', autosave: null, slots: Array(9).fill(null) });
const ONE = JSON.stringify({ id: 'degrees-of-lewdity', autosave: null, slots: [null, 'save-string', null] });
const AUTO = JSON.stringify({ id: 'degrees-of-lewdity', autosave: 'save-string', slots: [] });

eq('空白字符串没有旧存档', legacyHasSave('  '), false);
eq('没有这个键', legacyHasSave(null), false);
eq('空容器（游戏补的列表元信息）', legacyHasSave(EMPTY), false);
eq('只有自动存档', legacyHasSave(AUTO), true);
eq('有一个手动槽', legacyHasSave(ONE), true);
eq('解析不了按有处理', legacyHasSave('{oops'), true);
eq('形状不认识按有处理', legacyHasSave('{"foo":1}'), true);

/* ---------- 采集：details 单独存在不产出条目 ---------- */
const collectState = { saves: [], details: [], legacy: { saves: null, details: null } };
globalThis.legacyCollectState = collectState;
const { savesCollector } = await load('collect/saves.ts', 'legacy-collect', {
  plugins: [{
    name: 'legacy-collect-stub',
    setup(build) {
      build.onResolve({ filter: /^\.\.\/store\/saves$/ }, args => ({ path: args.path, namespace: 'legacy-collect' }));
      build.onLoad({ filter: /.*/, namespace: 'legacy-collect' }, () => ({
        contents: `const state = globalThis.legacyCollectState;
          export const readSaveSlots = async () => ({ saves: state.saves, details: state.details });
          export const readLegacy = () => state.legacy;
          export const encodingOf = () => 'unknown';`,
        loader: 'js',
      }));
    },
  }],
});

const collect = () => savesCollector.collect({ claimed: new Set(), group: { mapping: [] } });
const addresses = result => result.items.map(item => item.addr).sort();

collectState.legacy = { saves: null, details: EMPTY };
let result = await collect();
eq('只有空壳时不列旧式存档', addresses(result), []);
eq('两个键与旧式存档地址都算认领', [...result.claims].sort(),
  ['ls:degrees-of-lewdity.saves', 'ls:dolSaveDetails', 'save:legacy']);

collectState.legacy = { saves: EMPTY, details: EMPTY };
result = await collect();
eq('本体是空容器时也不列', addresses(result), []);

collectState.legacy = { saves: ONE, details: EMPTY };
result = await collect();
eq('有存档时列一条', addresses(result), ['save:legacy']);
eq('旧式存档的条目种类', result.items[0].kind, 'save-legacy');

/* ---------- 打包：空壳不许进包，真存档照常写 ---------- */
const packState = {
  saves: [],
  details: [],
  legacy: { saves: null, details: null },
  databases: [],
};
globalThis.legacyPackState = packState;
const { BlobTable } = await load('pack/blob.ts', 'legacy-blob');
const { buildSections } = await load('pack/sections.ts', 'legacy-pack', {
  plugins: [{
    name: 'legacy-pack-stub',
    setup(build) {
      const stubs = {
        '../store/saves': `const state = globalThis.legacyPackState;
          export const readSaveSlots = async slots => ({
            saves: state.saves.filter(row => slots.has(row.slot)), details: state.details.filter(row => slots.has(row.slot)),
          });
          export const readLegacy = () => state.legacy;`,
        '../store/local': 'export const listStorageKeys = () => []; export const readKey = () => null;',
        '../store/mods': 'export const readIdbModLists = async () => ({});',
        '../store/idb': 'export const databases = async () => [];',
        '../store/idb/dump': 'export const openDbReader = async () => { throw new Error("不该开库"); };',
      };
      build.onResolve({ filter: /^\.\.\/store\/(saves|local|mods|idb(?:\/dump)?)$/ }, args => ({ path: args.path, namespace: 'legacy-pack' }));
      build.onLoad({ filter: /.*/, namespace: 'legacy-pack' }, args => ({ contents: stubs[args.path], loader: 'js' }));
    },
  }],
});

async function build(selected) {
  const sections = new Map();
  const built = await buildSections({
    selected: new Set(selected),
    blobs: new BlobTable(),
    onSection: async task => {
      const chunks = [];
      await task.write({ write(chunk) { chunks.push(Buffer.from(chunk)); } });
      sections.set(task.file, JSON.parse(Buffer.concat(chunks).toString('utf8')));
    },
  });
  return { built, sections };
}

packState.legacy = { saves: EMPTY, details: EMPTY };
let failed = null;
try {
  await build(['save:legacy']);
} catch (error) {
  failed = error;
}
check('空壳被勾选时明确报缺', failed?.id === 'packSelectionMissing', String(failed));
eq('报的是旧式存档的地址', failed?.params?.[0], 'save:legacy');

packState.legacy = { saves: ONE, details: EMPTY };
let built = await build(['save:legacy']);
eq('真存档写进 saves.json', built.sections.get('saves.json')?.legacy?.saves, ONE);
eq('索引记下有旧式存档', built.built.index.legacy, true);
eq('分区条目数含旧式存档', built.sections.get('saves.json') !== undefined, true);

packState.legacy = { saves: EMPTY, details: EMPTY };
built = await build([]);
eq('没勾就不写旧式存档', built.built.index.legacy, false);
eq('没勾时没有 saves.json', built.sections.has('saves.json'), false);
