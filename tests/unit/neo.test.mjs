import { load, check, eq } from '../support/unit.mjs';

/**
 * Neo 采集器的单测：三个存储桶都换成内存桩。
 *
 * 键表与分组走真实模块，桩只替换「读哪」（`store/local`）与「有哪些库、多大」
 * （`store/idb` 与 `dump`），否则测不到分组路径。
 */
const stubs = {
  '../store/local': `
    export function readKey(key) {
      const value = globalThis.__neo.keys[key];
      return value === undefined ? null : value;
    }
  `,
  '../store/idb': `
    export async function databases() {
      return globalThis.__neo.dbs.map(name => ({ name, version: 1 }));
    }
  `,
  '../store/idb/dump': `
    export const COARSE_MEASURE_BUDGET = { maxRecords: 200, maxBytes: 1048576 };
    export async function measureDatabase() {
      return globalThis.__neo.measure;
    }
  `,
};

const stubPlugin = {
  name: 'neo-stub',
  setup(build) {
    for (const target of Object.keys(stubs)) {
      const filter = new RegExp(`^${target.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`);
      build.onResolve({ filter }, () => ({ path: target, namespace: 'neo' }));
    }
    build.onLoad({ filter: /.*/, namespace: 'neo' }, args => ({ contents: stubs[args.path], loader: 'js' }));
  },
};

const { neoCollector } = await load('collect/neo.ts', 'neo', { plugins: [stubPlugin] });

const ctx = { claimed: new Set(), group: { mapping: [], origin: 'example.test' } };

const KEYS = {
  'modloader-neo-ui-settings': '{"scale":"auto","uiMode":"neo"}',
  'modloader-neo-ui-tab': '2',
  'modloader-neo-ui-spell-history': '[{"code":"<<set $x to 1>>","time":1}]',
  'modloader-neo-ui-hot-reload': '{"save":null,"passage":"Start","time":1}',
};

// 五项齐全：四条键 + 一个库
globalThis.__neo = {
  keys: { ...KEYS },
  dbs: ['degrees-of-lewdity', 'ModLoaderNeoCache'],
  measure: { complete: true, bytes: 4096, count: 24, stores: [{ name: 'parsedModInfo' }] },
};
const full = await neoCollector.collect(ctx);

eq('采集器名', full.collector, 'neo');
eq('条目数', full.items.length, 5);
eq(
  '四下标的地址',
  full.items.map(item => item.addr).sort(),
  [
    'idb:ModLoaderNeoCache',
    'ls:modloader-neo-ui-settings',
    'ls:modloader-neo-ui-spell-history',
    'ls:modloader-neo-ui-tab',
    'ss:modloader-neo-ui-hot-reload',
  ],
);
eq(
  '分组路径',
  full.items.map(item => [item.addr, item.group]).sort(),
  [
    ['idb:ModLoaderNeoCache', 'mods/neo/cache'],
    ['ls:modloader-neo-ui-settings', 'mods/neo/settings'],
    ['ls:modloader-neo-ui-spell-history', 'mods/neo/history'],
    ['ls:modloader-neo-ui-tab', 'mods/neo/tab'],
    ['ss:modloader-neo-ui-hot-reload', 'mods/neo/hot-reload'],
  ],
);
eq(
  '组内次序',
  full.items.map(item => [item.group, item.order]),
  [
    ['mods/neo/settings', 0],
    ['mods/neo/tab', 1],
    ['mods/neo/history', 2],
    ['mods/neo/hot-reload', 4],
    ['mods/neo/cache', 3],
  ],
);
check(
  '键条目按「键名 + 值」计字节',
  full.items.filter(item => item.kind !== 'idb').every(item => typeof item.bytes === 'number' && item.bytes > 0),
);
eq(
  '缓存条目带体积与仓名',
  full.items.find(item => item.kind === 'idb').bytes,
  4096,
);
eq(
  '缓存条目的仓名进 detail',
  full.items.find(item => item.kind === 'idb').detail,
  ['parsedModInfo'],
);

// 量不完的库：记成待补量，不给假数
globalThis.__neo = {
  keys: {},
  dbs: ['ModLoaderNeoCache'],
  measure: { complete: false, bytes: 1, count: 1, stores: [{ name: 'parsedModInfo' }] },
};
const partial = await neoCollector.collect(ctx);
eq('只余缓存库时一条', partial.items.length, 1);
eq('量不完记 pending', partial.items[0].sizeState, 'pending');
eq('量不完不给字节', partial.items[0].bytes, undefined);

// Neo 未安装：四个键与库都不存在，采集器返回空而不是抛错
globalThis.__neo = { keys: {}, dbs: ['degrees-of-lewdity'], measure: null };
const empty = await neoCollector.collect(ctx);
eq('无 Neo 数据时为空', empty.items.length, 0);
