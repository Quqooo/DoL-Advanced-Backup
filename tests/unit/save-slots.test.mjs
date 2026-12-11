// 存档槽号：坏键（小数 / 负数 / 超范围）不能变成无法解析的地址，拖垮整组采集
import { load, eq, check } from '../support/unit.mjs';


const SAVES = [
  { slot: 0, data: { title: 'auto' } },
  { slot: 1, data: { title: 'manual' } },
  { slot: 1.5, data: { title: 'fraction' } },
  { slot: -1, data: { title: 'negative' } },
  { slot: '2', data: { title: 'string key' } },
  { slot: 1e300, data: { title: 'unsafe' } },
  { slot: Number.MAX_SAFE_INTEGER, data: { title: 'max' } },
  { data: { title: 'missing slot' } },
];
const DETAILS = SAVES.map(record => ({ slot: record.slot, data: { title: String(record.title) } }));

const request = result => {
  const req = {};
  queueMicrotask(() => {
    req.result = result;
    req.onsuccess?.();
  });
  return req;
};

const db = {
  close() {},
  objectStoreNames: ['saves', 'details'],
  transaction(store) {
    return {
      objectStore() {
        return {
          getAll: () => request(store === 'saves' ? SAVES : DETAILS),
          getAllKeys: () => request(SAVES.map(record => record.slot)),
        };
      },
    };
  },
};

globalThis.indexedDB = {
  databases: async () => [{ name: 'degrees-of-lewdity', version: 1 }],
  open() { const req = {}; queueMicrotask(() => { req.result = db; req.onsuccess?.(); }); return req; },
};

const { readSaves, readDetails, listSaveSlots } = await load('store/saves.ts', 'save-slots');
const { saveAddr, parseAddr } = await load('core/address.ts', 'save-slots-address');

const saves = await readSaves();
eq('只保留合法的槽号', saves.map(record => record.slot), [0, 1, Number.MAX_SAFE_INTEGER]);
eq('details 用同一条判据', (await readDetails()).map(record => record.slot), [0, 1, Number.MAX_SAFE_INTEGER]);
eq('兜底枚举同样过滤坏键', await listSaveSlots(), [0, 1, Number.MAX_SAFE_INTEGER]);

check('每个保留的槽号都构成合法地址', saves.every(record => parseAddr(saveAddr(record.slot))?.scheme === 'save'));

delete globalThis.indexedDB;
