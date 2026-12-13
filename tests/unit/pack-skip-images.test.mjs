// 跳过条目时打包图片跟着回收：images.bin 只留存活引用，全跳过时整条文件都不出现
import { load, check, eq } from '../support/unit.mjs';

const { bytesToBase64 } = await load('core/format.ts', 'skip-images-format');

const state = { keys: new Map(), saves: [], details: [], legacy: { saves: null, details: null } };
globalThis.__skipImages = state;

const { BlobTable } = await load('pack/blob.ts', 'skip-images-blob');
const storage = {
  name: 'skip-images-store',
  setup(build) {
    const stubs = {
      '../store/saves': `const state = globalThis.__skipImages;
        export const readSaveSlots = async slots => ({
          saves: state.saves.filter(row => slots.has(row.slot)), details: state.details.filter(row => slots.has(row.slot)),
        });
        export const readLegacy = () => state.legacy;`,
      '../store/local': `const { keys } = globalThis.__skipImages;
        export const listStorageKeys = kind => kind === 'local' ? [...keys.keys()] : [];
        export const readKey = (key, kind) => kind === 'local' ? keys.get(key) ?? null : null;`,
      '../store/mods': 'export const readIdbModLists = async () => ({}); export const openModReader = async () => { throw new Error("不该开模组 reader"); };',
      '../store/idb': `export const databases = async () => {
        const db = globalThis.__skipImages.database;
        return db ? [{ name: db.name }] : [];
      };`,
      '../store/idb/dump': `export const openDbReader = async name => {
        const db = globalThis.__skipImages.database;
        if (!db || db.name !== name) throw new Error("不该开库");
        return db;
      };`,
    };
    build.onResolve({ filter: /^\.\.\/store\/(saves|local|mods|idb(?:\/dump)?)$/ }, args => ({ path: args.path, namespace: 'skip-images-store' }));
    build.onLoad({ filter: /.*/, namespace: 'skip-images-store' }, args => ({ contents: stubs[args.path], loader: 'js' }));
  },
};
const { buildSections } = await load('pack/sections.ts', 'skip-images-sections', { plugins: [storage] });
const { packTo } = await load('pack/assemble.ts', 'skip-images-assemble', { plugins: [storage] });
const { createDecoder } = await load('pack/decode.ts', 'skip-images-decode');
const { openBundle } = await load('restore/bundle.ts', 'skip-images-bundle');

// 超过 1024 字符才会被当成图片提出来：更短的引用比原文还长
const image = fill => `data:image/png;base64,${bytesToBase64(new Uint8Array(4096).fill(fill))}`;
const payload = value => new Uint8Array(Buffer.from(value.slice(value.indexOf(',') + 1), 'base64'));

/** 打包块按块交出，测试里拼回一条比对 */
const flatten = parts => {
  const total = parts.reduce((sum, part) => sum + part.length, 0);
  const out = new Uint8Array(total);
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
};

const FIRST = image(1);
const SECOND = image(2);

async function build(selected) {
  const blobs = new BlobTable();
  const sections = new Map();
  const built = await buildSections({
    selected: new Set(selected),
    blobs,
    onUnsupported: 'skip',
    onSection: async task => {
      const chunks = [];
      await task.write({ write(chunk) { chunks.push(Buffer.from(chunk)); } });
      sections.set(task.file, JSON.parse(Buffer.concat(chunks).toString('utf8')));
    },
  });
  return { built, sections, packed: await blobs.packed() };
}

state.saves = [{ slot: 1, data: new Date() }, { slot: 2, data: { image: FIRST } }];
state.details = [{ slot: 2, data: [] }];
const malformed = await build(['save:idb/1', 'save:idb/2']);
eq('存档或详情根值异常时整槽跳过并保护原地址', malformed.built.skipped, ['save:idb/1', 'save:idb/2']);
eq('异常槽位不留下图片块', malformed.packed, null);

/* ---------- 没有跳过：两张图按出现顺序拼进 images.bin ---------- */
state.saves = [
  { slot: 1, data: { image: FIRST } },
  { slot: 2, data: { image: SECOND } },
];
state.details = [{ slot: 1, data: { title: 'one' } }, { slot: 2, data: { title: 'two' } }];

let run = await build(['save:idb/1', 'save:idb/2']);
eq('两槽都写进 saves.json', run.sections.get('saves.json')?.saves.map(row => row.slot), [1, 2]);
eq('图片段条目数', run.packed?.count, 2);
eq('图片段内容按出现顺序', [...flatten(run.packed.parts)], [...payload(FIRST), ...payload(SECOND)]);
check('引用闭合认得图片段', run.built.refs.has('data/images.bin'));

/* ---------- 跳过部分条目：被放弃槽的图片不留在 images.bin ---------- */
state.saves = [
  { slot: 1, data: { image: FIRST } },
  { slot: 2, data: { image: SECOND, bad: () => {} } },
];

const keyImage = image(3);
state.keys.set('cover', keyImage);
const expectedKeys = { items: [{ a: 'ls:cover', v: keyImage }] };
run = await build(['ls:cover', 'save:idb/1', 'save:idb/2']);
eq('跳过部分槽后键分区仍保存原始图片字符串', run.sections.get('keys.json'), expectedKeys);
eq('跳过的地址记进清单', run.built.skipped, ['save:idb/2']);
eq('只剩存活槽', run.sections.get('saves.json')?.saves.map(row => row.slot), [1]);
eq('图片段条目数按存活引用', run.packed?.count, 1);
eq('图片段内容只剩存活图片', [...flatten(run.packed.parts)], [...payload(FIRST)]);

/* ---------- 跳过唯一条目：images.bin 整条不出现 ---------- */
state.saves = [
  { slot: 1, data: { image: FIRST } },
  { slot: 2, data: { image: SECOND, bad: () => {} } },
];

run = await build(['ls:cover', 'save:idb/2']);
eq('跳过唯一槽后仍可读取键分区的图片字符串', run.sections.get('keys.json'), expectedKeys);
eq('唯一选中槽也被跳过', run.built.skipped, ['save:idb/2']);
eq('没有可写的存档分区', run.sections.has('saves.json'), false);
eq('图片段整条消失', run.packed, null);
check('引用闭合里没有图片段', !run.built.refs.has('data/images.bin'));
state.keys.clear();

/* ---------- details 可能是对象图；体积和往返都要用编码后的内容 ---------- */
const cyclic = { title: '环详情' };
cyclic.self = cyclic;
const binary = Uint8Array.of(3, 5, 7, 9);
const big = 900719925474099312345n;
state.saves = [{ slot: 1, data: { position: 3 } }, { slot: 2, data: { position: 4 } }];
state.details = [
  { slot: 1, data: { title: '大数详情', counter: big, image: FIRST, binary: binary.buffer, metadata: { saveId: 42 } } },
  { slot: 2, data: cyclic },
];
const jsonBytes = value => Buffer.byteLength(JSON.stringify(value));
for (const compression of ['none', 'standard']) {
  const chunks = [];
  const outcome = await packTo({ write(chunk) { chunks.push(chunk); } }, new Set(['save:idb/1', 'save:idb/2']),
    { compression, skipCompressed: false }, { game: 'test', mod: '1', createdAt: '2026-01-01T00:00:00Z' });
  const zip = Buffer.concat(chunks);
  eq(compression + ' 写入字节数', outcome.size, zip.length);
  const bundle = await openBundle(zip);
  const stored = await bundle.readJson('saves.json');
  const index = bundle.manifest.index.saves;
  const blocks = new Map();
  for (const { file } of bundle.manifest.blobs) blocks.set(file, await bundle.read(file));
  const detail1 = stored.details[0].data;
  const detail2 = stored.details[1].data;
  const imageRef = detail1.image;
  eq(compression + ' 详情图片使用打包范围', imageRef['$ab:range'], [0, payload(FIRST).length]);
  check(compression + ' 打包范围与普通块均能回读',
    Buffer.from(blocks.get(imageRef['$ab:blob'])).equals(Buffer.from(payload(FIRST)))
    && Buffer.from(blocks.get(detail1.binary['$ab:blob'])).equals(Buffer.from(binary)));
  eq(compression + ' 槽索引从同一份 details 取展示元信息',
    index.map(({ slot, title, id }) => ({ slot, title, id })),
    [{ slot: 1, title: '大数详情', id: 42 }, { slot: 2, title: '环详情' }]);
  eq(compression + ' 大数详情大小使用编码数据和引用字节', index[0].b,
    jsonBytes(stored.saves[0].data) + jsonBytes(detail1)
    - jsonBytes(imageRef) + payload(FIRST).length - jsonBytes(detail1.binary) + binary.length);
  eq(compression + ' 环详情大小使用编码数据', index[1].b,
    jsonBytes(stored.saves[1].data) + jsonBytes(detail2));
  const decoder = createDecoder(2, file => blocks.get(file) ?? null);
  const decoded1 = decoder.decode(detail1);
  const decoded2 = decoder.decode(detail2);
  check(compression + ' BigInt、图像与独立块逐字节往返', decoded1.counter === big && decoded1.image === FIRST
    && Buffer.from(decoded1.binary).equals(Buffer.from(binary)));
  check(compression + ' 环结构往返', decoded2.self === decoded2);
}

/* ---------- DB 元数据不走宿主替换的 stringify ---------- */
{
  const name = 'db"中文';
  const stores = [{
    name: 'store\n😀', keyPath: ['a', 'b'], autoIncrement: false,
    indexes: [{ name: 'by key', keyPath: 'k', unique: false, multiEntry: false }],
  }];
  const version = 3;
  let closed = false;
  state.database = { name, version, stores, async page() { return []; }, close() { closed = true; } };
  const stringify = JSON.stringify;
  let run;
  try {
    JSON.stringify = () => { throw new Error('被宿主替换的 stringify 不可用于包内数据'); };
    run = await build(['idb:' + name]);
  } finally {
    JSON.stringify = stringify;
    delete state.database;
  }
  eq('数据库名、仓名、键路径和索引原样写入', run.sections.values().next().value,
    { name, version, stores: [{ ...stores[0], records: [] }] });
  check('分区完成后关闭整库 reader', closed);
}

delete globalThis.__skipImages;
