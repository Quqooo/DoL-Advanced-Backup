// 在真实采集和装配入口统计宿主读取；夹具包含大值与多个小值。
import assert from 'node:assert/strict';
import { crc32 } from 'node:zlib';
import { load } from '../support/unit.mjs';
import { listEntries, readEntry } from '../support/zip-info.mjs';
import { zipSync } from 'fflate';

const c = await load('core/constants.ts', 'io-constants');
const { collectAll } = await load('collect/index.ts', 'io-scan');
const { packTo } = await load('pack/assemble.ts', 'io-export');
const { readModNames } = await load('store/mods.ts', 'io-mod-names');
const { mirrorCandidates, mirrorScopeOf } = await load('restore/plan/mirror.ts', 'io-mirror');
const { modAddr } = await load('core/address.ts', 'io-address');
const encode = new TextEncoder();
const mod = (name, size, alias) => zipSync({ 'boot.json': encode.encode(JSON.stringify({ name, alias })), 'large.bin': new Uint8Array(size) }, { level: 0 });
const localPrefix = c.MOD_LOCAL_PREFIX_BASE + ':';
const hugeName = localPrefix + 'large.zip';
const smallName = localPrefix + 'small.zip';
const hugeValue = Buffer.from(mod('Large', 2 ** 20)).toString('base64');
const smallMod = mod('Small', 1);
const local = new Map([
  ['dolFeats', '{}'], ['plain-A', '甲'], ['plain-B', '乙'], [hugeName, hugeValue],
  [smallName, Buffer.from(smallMod).toString('base64')], [c.MOD_LOCAL_LIST_KEY, '[]'],
]);
const session = new Map([['plain-S', '😀']]);
const game = {
  saves: new Map([[0, { slot: 0, data: { history: [] } }], [1, { slot: 1, data: { history: [] } }]]),
  details: new Map([[0, { slot: 0, data: { title: 'slot 0' } }], [1, { slot: 1, data: { title: 'slot 1' } }]]),
};
const logs = [];
const storage = (kind, entries) => ({
  get length() { return entries.size; },
  key(i) { logs.push([kind, 'key']); return [...entries.keys()][i] ?? null; },
  getItem(key) { logs.push([kind, 'get', key]); return entries.get(key) ?? null; },
});
globalThis.window = { localStorage: storage('ls', local), sessionStorage: storage('ss', session) };

function request(read) {
  const req = {};
  queueMicrotask(() => {
    try { req.result = read(); } catch (error) { req.error = error; req.onerror(); return; }
    req.onsuccess();
  });
  return req;
}
let failSaves = false;
let failModList = false;
let failModValue = null;
const stored = new Map([[c.MOD_LIST_KEY, '[]'], [c.MOD_HIDDEN_KEY, '[]']]);
const catalog = new Map([[c.GAME_DB, game], [c.MOD_DB, { [c.MOD_DB]: stored }], ['abOnlyDb', {}]]);
globalThis.indexedDB = {
  databases: async () => [...catalog.keys()].map(name => ({ name, version: 1 })),
  open(name) {
    logs.push(['idb', 'open', name]);
    const stores = catalog.get(name);
    return request(() => ({
      version: 1, objectStoreNames: Object.keys(stores), close() {},
      transaction: () => ({ objectStore: store => ({
        get: key => request(() => {
          logs.push([store, 'get', key]);
          if (key === failModValue) throw new Error('mod value unavailable');
          if (key === c.MOD_LIST_KEY && failModList) {
            failModList = false;
            throw new Error('mod list unavailable');
          }
          return stores[store].get(key);
        }),
        getAll: () => request(() => {
          logs.push([store, 'getAll']);
          if (store === c.SAVE_STORE && failSaves) throw new Error('synthetic failure');
          return [...stores[store].values()];
        }),
        getAllKeys: () => request(() => { logs.push([store, 'getAllKeys']); return [...stores[store].keys()]; }),
        count: key => request(() => stores[store].has(key) ? 1 : 0),
      }) }),
    }));
  },
};

const reads = (area, method) => logs.filter(([a, m]) => a === area && m === method);
const get = area => reads(area, 'get').map(([, , key]) => key);
const clear = () => { logs.length = 0; };
const nativeEncode = TextEncoder.prototype.encode;
let encodedLargeText = 0;
TextEncoder.prototype.encode = function (value) {
  if (value === hugeValue) encodedLargeText++;
  return nativeEncode.call(this, value);
};
const scanned = await collectAll();
TextEncoder.prototype.encode = nativeEncode;
assert.deepEqual(scanned.errors, {});
assert.equal(reads(c.SAVE_STORE, 'getAll').length, 1);
assert.equal(reads(c.DETAIL_STORE, 'getAll').length, 1);
assert.equal(reads(c.SAVE_STORE, 'getAllKeys').length, 0);
assert.equal(reads(c.MOD_DB, 'getAllKeys').length, 1);
assert.deepEqual(get(c.MOD_DB), [c.MOD_LIST_KEY, c.MOD_HIDDEN_KEY]);
assert.equal(reads('ls', 'key').length, local.size);
assert.equal(reads('ss', 'key').length, session.size);
for (const key of ['dolFeats', 'plain-A', 'plain-B', hugeName, smallName]) {
  assert.equal(get('ls').filter(name => name === key).length, 1, key);
}
assert.equal(encodedLargeText, 0, '不为已认领的模组 base64 分配完整 UTF-8 缓冲');
assert.ok(!scanned.items.some(row => row.addr.startsWith('ls:modDataLocalStorageZip')));
clear();
assert.deepEqual((await readModNames()).local, ['large.zip', 'small.zip']);
assert.deepEqual(get('ls'), [], '只列模组名时不读取任何值');

clear();
failSaves = true;
const fallback = await collectAll();
failSaves = false;
assert.ok(fallback.errors.saves);
assert.equal(reads(c.SAVE_STORE, 'getAllKeys').length, 1);
assert.deepEqual(fallback.items.filter(row => row.collector === 'other' && row.kind === 'save').map(row => row.addr), ['save:idb/0', 'save:idb/1']);

async function pack(addrs, hooks = {}) {
  clear();
  const parts = [];
  const result = await packTo({ write(buf) { parts.push(Buffer.from(buf)); } }, new Set(addrs),
    { compression: 'none', skipCompressed: true, selfScript: null }, { game: 'fixture', mod: '1', createdAt: '2026-01-01T00:00:00Z' }, hooks);
  return { ...result, bytes: Buffer.concat(parts) };
}
await pack(['save:idb/1']);
assert.deepEqual(logs, [['idb', 'open', c.GAME_DB], [c.SAVE_STORE, 'get', 1], [c.DETAIL_STORE, 'get', 1]]);
await pack(['idb:abOnlyDb']);
assert.deepEqual(logs, [['idb', 'open', 'abOnlyDb']]);
local.set(c.LEGACY_SAVES_KEY, JSON.stringify({ slots: [{ id: 1 }] }));
await pack(['save:legacy']);
assert.deepEqual(logs, [['ls', 'get', c.LEGACY_SAVES_KEY], ['ls', 'get', c.LEGACY_DETAILS_KEY]]);
const keys = await pack(['ss:plain-S', 'ls:plain-B', 'ls:plain-A']);
assert.deepEqual(get('ls'), ['plain-A', 'plain-B']);
assert.deepEqual(get('ss'), ['plain-S']);
assert.deepEqual(JSON.parse(Buffer.from(readEntry(keys.bytes, listEntries(keys.bytes).find(row => row.name === 'keys.json'))).toString()).items.map(row => row.a), ['ls:plain-A', 'ls:plain-B', 'ss:plain-S']);
await assert.rejects(pack(['ls:missing']), error => error.id === 'packSelectionMissing');
await pack(['modlist:order']);
assert.deepEqual(get(c.MOD_DB), [c.MOD_LIST_KEY]);

const packed = await pack(['mod:small.zip']);
assert.deepEqual(get('ls'), [smallName, smallName]);
const modEntry = listEntries(packed.bytes).find(row => row.name.startsWith('mods/'));
assert.deepEqual(Buffer.from(readEntry(packed.bytes, modEntry)), Buffer.from(smallMod));
assert.equal(modEntry.crc, crc32(smallMod));
assert.equal(packed.manifest.mods.items[0].crc32, crc32(smallMod).toString(16).padStart(8, '0'));
await assert.rejects(pack(['mod:small.zip'], {
  onProgress({ phase }) { if (phase === 'plan') local.set(smallName, Buffer.from(mod('Changed', 1)).toString('base64')); },
}), error => error.id === 'modChangedDuringExport');
const cancel = new AbortController();
await assert.rejects(pack(['mod:small.zip', 'mod:large.zip'], {
  signal: cancel.signal, onProgress({ phase }) { if (phase === 'plan') cancel.abort(); },
}), error => error.name === 'AbortError');
assert.deepEqual(get('ls'), [smallName]);
// 主模组采集失败且恢复未启用快照：覆盖镜像检查每层的当前包，不用文件名推断身份。
const idbPrefix = c.MOD_KEY_PREFIX_BASE + ':';
const ownName = 'renamed-1.2.3.zip';
const misleading = 'AdvancedBackup';
const broken = 'broken.zip';
const unreadable = 'unreadable.zip';
stored.set(idbPrefix + ownName, mod('AnotherMod', 1));
local.set(localPrefix + ownName, Buffer.from(mod('RenamedAdvancedBackup', 1, ['AdvancedBackup'])).toString('base64'));
stored.set(idbPrefix + misleading, mod('Unrelated', 1));
stored.set(idbPrefix + broken, new Uint8Array([0]));
stored.set(idbPrefix + unreadable, mod('CannotRead', 1));
failModList = true;
failModValue = idbPrefix + unreadable;
const degraded = await collectAll();
assert.ok(degraded.errors.mods);
const row = name => degraded.items.find(item => item.addr === modAddr(name) && item.collector === 'other');
assert.equal(row(ownName).flags.self, true);
assert.equal(row(misleading).flags, undefined);
assert.equal(row(broken).flags.modIdentityUnknown, true);
assert.equal(row(unreadable).flags.modIdentityUnknown, true);
const selected = new Set([modAddr('replacement.zip')]);
const scope = mirrorScopeOf('overwrite', [{ addr: modAddr('replacement.zip'), kind: 'mod', group: 'mods/external' }], selected);
const findDrops = keepSelf => new Set(mirrorCandidates(degraded.items, selected, keepSelf, scope).map(item => item.addr));
assert.ok(findDrops(true).has(modAddr(misleading)));
for (const name of [ownName, broken, unreadable]) {
  assert.ok(!findDrops(true).has(modAddr(name)), name);
  assert.ok(findDrops(false).has(modAddr(name)), name);
}
console.log('io-selection: all checks passed');
