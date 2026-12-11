import assert from 'node:assert/strict';
import test from 'node:test';
import { strToU8, zipSync } from 'fflate';
import { load } from '../support/unit.mjs';

class Node {
  constructor(tag = 'div') { this.tagName = tag; this.children = []; this.dataset = {}; this.listeners = {}; this.parent = null; this.textContent = ''; this.disabled = false; }
  setAttribute() {}
  appendChild(child) { child.parent = this; this.children.push(child); return child; }
  append(...nodes) { for (const node of nodes) this.appendChild(node); }
  replaceChildren(...nodes) { this.children = []; for (const node of nodes) this.appendChild(node); }
  addEventListener(type, fn) { this.listeners[type] = fn; }
  async click() { if (!this.disabled) await this.listeners.click?.(); }
  remove() { if (this.parent) this.parent.children = this.parent.children.filter(item => item !== this); }
  querySelectorAll(selector) { const out = []; const visit = node => { for (const child of node.children) { if (child.dataset.advbkBootAction) out.push(child); visit(child); } }; visit(this); return out; }
}
const strings = {
  restorePackTitle:'restore', restorePackIntro:()=>'', restorePackHint:'hint', restorePackWorking:'working', restorePackDone:'done',
  restorePackReload:'reload', restorePackDropped:'dropped', restorePackDropFailed:'drop failed',
  restorePackAppliedDropFailed:'data applied; shell remains', restorePackRetryDrop:'retry drop',
  restorePackError: message => 'error '+message, restorePackCleanHint:'clean hint',
  restorePackChangesKept:'changes kept', restorePackCancelAndRemove:'cancel and remove',
  cleanTitle:'clean confirm', cancelAction:'cancel', modeMerge:'merge', modeMissing:'missing', modeOverwrite:'overwrite', modeClean:'clean',
  cancelled:'cancelled', restoreCancelled:'cancelled; changes kept', autoSnapshotEmpty:'snapshot empty', autoSnapshotTrimFailed:()=>'',
  phaseText: phase => phase, progressText: (label, percent) => label + ' ' + percent + '%',
};
const { runRestorePack } = await load('ui/boot.ts', 'self-restore-boot', { plugins:[{ name:'boot-stubs', setup(build) {
  build.onResolve({filter:/^\.\.\/app\/selfRestore$/},()=>({path:'selfRestore',namespace:'boot-test'}));
  build.onLoad({filter:/^selfRestore$/,namespace:'boot-test'},()=>({contents:'export async function loadRestorePack() { return globalThis.__boot.pack; } export async function applyRestorePack(pack, mode, actions) { return globalThis.__boot.apply(pack, mode, actions); } export async function dropRestorePack(pack) { return globalThis.__boot.drop(pack); }'}));
  build.onResolve({filter:/^\.\.\/host\/unload$/},()=>({path:'unload',namespace:'boot-test'}));
  build.onLoad({filter:/^unload$/,namespace:'boot-test'},()=>({contents:'export function holdUnload() { return () => {}; }'}));
  build.onResolve({filter:/^\.\/i18n$/},()=>({path:'i18n',namespace:'boot-test'}));
  build.onLoad({filter:/^i18n$/,namespace:'boot-test'},()=>({contents:'export function tBoot() { return globalThis.__boot.strings; } export function t() { return globalThis.__boot.strings; }'}));
  build.onResolve({filter:/^\.\/error-text$/},()=>({path:'error-text',namespace:'boot-test'}));
  build.onLoad({filter:/^error-text$/,namespace:'boot-test'},()=>({contents:'export function describeError(error) { return String(error); } export function failureLines() { return []; }'}));
} }] });
function setup(t, { drop = [true], cancelled = false } = {}) {
  const body = new Node('body');
  globalThis.document = { body, createElement:tag=>new Node(tag), addEventListener(){} };
  globalThis.window = {};
  let drops = 0; let applyCalls = 0;
  const pack = { game:'fixture', modVersion:'1', entries:2, bundle:{ manifest:{ mod:'1', sections:[], mods:{items:[]}, blobs:[], index:{keys:[]}, options:{} } } };
  globalThis.location = { reload(){ globalThis.__boot.reloaded = true; } };
  globalThis.__boot = { pack, strings, reloaded:false, apply:async (_p, mode, onProgress)=>{
    applyCalls++; assert.ok(['merge','overwrite','missing','clean'].includes(mode));
    onProgress({ phase: 'apply', ratio: 0.5 });
    return {failed:0,applied:2,deleted:1,failures:[], snapshotEmpty:false, needsReload:true, ...(cancelled?{cancelled:true}:{})};
  }, drop:async()=>drop[Math.min(drops++,drop.length-1)]};
  t.after(()=>{delete globalThis.document;delete globalThis.window;delete globalThis.location;delete globalThis.__boot;});
  return {body,get drops(){return drops;},get applyCalls(){return applyCalls;}};
}
const actions = body => body.querySelectorAll('[data-advbk-boot-action]');
const find = (body, action) => actions(body).find(node => node.dataset.advbkBootAction === action);
const statusOf = body => body.children[0].children[0].children.find(node => node.dataset.advbkBootStatus === '1');
const settle = async () => { for(let i=0;i<8;i++) await new Promise(resolve=>setImmediate(resolve)); };

test('取消干净模式确认时保留源壳', async t => {
  const f=setup(t); await runRestorePack({});
  assert.equal(find(f.body,'cancel').textContent,'cancel and remove');
  await find(f.body,'clean').click();
  assert.equal(statusOf(f.body).textContent,'clean hint');
  assert.equal(find(f.body,'cancel').textContent,'cancel');
  await find(f.body,'cancel').click();
  assert.equal(f.drops,0); assert.equal(f.applyCalls,0); assert.ok(f.body.children.length>0);
  assert.equal(find(f.body,'merge').textContent,'merge');
});

test('部分失败时提示已经提交的删除并保留恢复包', async t => {
  const f=setup(t);
  globalThis.__boot.apply = async () => ({ failed:1, applied:0, deleted:1, failures:[] });
  await runRestorePack({});
  await find(f.body,'merge').click();
  await settle();
  assert.equal(statusOf(f.body).textContent,'error 1 changes kept');
  assert.equal(f.drops,0);
  assert.equal(globalThis.__boot.reloaded,false);
});

test('干净模式确认后直接恢复，卸载失败时可单独重试', async t => {
  const f=setup(t,{drop:[false,true]}); await runRestorePack({});
  await find(f.body,'clean').click(); assert.ok(find(f.body,'clean-confirm'));
  await find(f.body,'clean-confirm').click(); await settle();
  assert.equal(f.applyCalls,1); assert.ok(find(f.body,'retry-drop')); assert.equal(find(f.body,'delete-confirm'),undefined);
  assert.equal(statusOf(f.body).textContent,'data applied; shell remains'); assert.equal(globalThis.__boot.reloaded,false);
  await find(f.body,'retry-drop').click(); await settle();
  assert.equal(f.drops,2); assert.equal(globalThis.__boot.reloaded,true);
});

test('取消报告保留源壳，不卸载', async t => {
  const f=setup(t,{cancelled:true}); await runRestorePack({}); await find(f.body,'merge').click(); await settle();
  assert.equal(f.drops,0); assert.equal(globalThis.__boot.reloaded,false);
});

// Real load/apply/drop; only game readiness, execution scan, and browser storage are synthetic.
const { applyRestorePack, loadRestorePack, dropRestorePack } = await load('app/selfRestore.ts', 'self-restore-app', {
  plugins: [{ name:'self-restore-host', setup(build) {
    build.onResolve({filter:/\/host\/game$/},()=>({path:'game',namespace:'self-host'}));
    build.onLoad({filter:/^game$/,namespace:'self-host'},()=>({contents:'export const dbName = () => "test-game"; export const dbNameReady = () => true; export const waitForDbName = async () => "test-game";'}));
    build.onResolve({filter:/^\.\/scan$/},()=>({path:'scan',namespace:'self-host'}));
    build.onLoad({filter:/^scan$/,namespace:'self-host'},()=>({contents:'export async function scan(force) { return globalThis.__restoreFixture.scan(force); }'}));
  } }],
});
const { lsAddr, modAddr } = await load('core/address.ts', 'self-restore-address');
const { crc32 } = await load('core/crc32.ts', 'self-restore-crc');
const { writeModPack } = await load('core/modpack.ts', 'self-restore-modpack');
const b64 = bytes => Buffer.from(bytes).toString('base64');
const json = value => strToU8(JSON.stringify(value));
const boot = json({name:'AdvancedBackupRestore',version:'1'});
const script = strToU8('/* fixture */');
async function packageFixture(wrapped, value = 'fixture data', key = 'incoming') {
  const addr = lsAddr(key);
  const section = json({items:[{a:addr,v:value}]});
  const manifest = json({app:'AdvancedBackup',format:3,createdAt:'2026-01-01T00:00:00.000Z',game:'fixture',mod:'1',
    options:{compression:'none',skipCompressed:false,selfRestore:true},mods:{items:[]},blobs:[],
    index:{keys:[{a:addr,b:value.length}],saves:[],legacy:false,dbs:[]},
    sections:[{id:'keys',file:'keys.json',entries:1,bytes:section.length,crc32:crc32(section).toString(16).padStart(8,'0')}]});
  const outer = {'boot.json':boot,'advanced-backup.js':script};
  const inner = {...outer,'keys.json':section,'manifest.json':manifest};
  const zip = zipSync(inner,{level:0});
  const files = wrapped ? {...outer,'pack.zip':zip} : inner;
  const stored = wrapped ? await writeModPack(Object.entries(files).map(([name,bytes])=>({name,bytes})), 'AdvancedBackupRestore') : zip;
  const handle = Object.fromEntries(Object.entries(files).map(([name,bytes])=>[name,{
    dir:false,async:async()=>bytes,_data:{uncompressedSize:bytes.length,crc32:crc32(bytes)},
  }]));
  return {stored,mod:{name:'AdvancedBackupRestore',from:'LocalStorage',zip:{files:handle}}};
}

function setupStorage(t, bytes) {
  const prefix = 'fixture-local:';
  const name = 'renamed/shell.zip';
  const local = new Map([[prefix+name,b64(bytes)],['old','old local data']]);
  const calls = [];
  let acceptRemoval = false;
  const localStorage = {
    get length(){return local.size;}, key:index=>[...local.keys()][index]??null,
    getItem:key=>local.get(key)??null,
    setItem:(key,value)=>{calls.push(['write',key]);local.set(key,String(value));},
    removeItem:key=>{calls.push(['remove',key]);local.delete(key);},
  };
  globalThis.window = {localStorage,modUtils:{getModLoader:()=>({
    getIndexDBLoader:()=>({constructor:{dbName:'fixture-loader',storeName:'fixture-store'}}),
    getLocalStorageLoader:()=>({constructor:{modDataLocalStorageZipPrefix:'fixture-local'}}),
  })},modModLoadController:{removeModLocalStorage(stored){calls.push(['drop',stored]);if(acceptRemoval)local.delete(prefix+stored);}}};
  globalThis.indexedDB = { databases:async()=>[] };
  globalThis.__restoreFixture = { scan(force){
    assert.equal(force,true);
    return {items:[...local.keys()].map(key=>key.startsWith(prefix)
      ? {addr:modAddr(key.slice(prefix.length)),group:'mods/external',kind:'mod'}
      : {addr:'ls:'+key,kind:'ls',group:/^SimpleCryptWrapper_.+_password$/.test(key)?'mods/decrypt':'other'}),errors:{}};
  }};
  t.after(()=>{delete globalThis.window;delete globalThis.indexedDB;delete globalThis.__restoreFixture;});
  return {local,calls,sourceKey:prefix+name,name,acceptRemoval(){acceptRemoval=true;}};
}

for (const wrapped of [false,true]) {
  test((wrapped?'ModPack':'ZIP')+' 源壳不会进入实际删除差集，且只在成功后按强身份卸载', async t=> {
    const {stored,mod}=await packageFixture(wrapped);
    const f=setupStorage(t,stored);
    const classified = 'SimpleCryptWrapper_old_password';
    f.local.set(classified,'classified data');
    const pack=await loadRestorePack(mod);
    assert.ok(pack);
    const result=await applyRestorePack(pack,'clean');
    assert.equal(result.failed,0); assert.equal(result.deleted,1); assert.equal(f.local.get('incoming'),'fixture data');
    assert.equal(f.local.has(classified),false);
    assert.equal(f.local.get('old'),'old local data');
    assert.equal(f.local.get(f.sourceKey),b64(stored));
    assert.equal(await dropRestorePack(pack),false,'controller no-op does not count as actual removal');
    assert.equal(f.local.get(f.sourceKey),b64(stored));
    f.acceptRemoval();
    const changed=await packageFixture(wrapped,'changed data');
    assert.equal(changed.stored.length,stored.length,'replacement fixture has the same size');
    f.local.set(f.sourceKey,b64(changed.stored));
    const before=f.calls.length;
    await assert.rejects(applyRestorePack(pack,'clean'),{id:'selfPackIdentity'});
    assert.equal(f.calls.length,before,'unverified source aborts before any writes');
    assert.equal(await dropRestorePack(pack),false,'same key and size cannot substitute for identity');
    assert.equal(f.calls.length,before);
    assert.equal(f.local.get(f.sourceKey),b64(changed.stored));
    f.local.set(f.sourceKey,b64(stored));
    assert.equal(await dropRestorePack(pack),true);
    assert.equal(f.local.has(f.sourceKey),false);
  });
}

test('自恢复覆盖模式直接执行删除差集，保留源壳', async t => {
  const incoming = 'SimpleCryptWrapper_incoming_password';
  const old = 'SimpleCryptWrapper_old_password';
  const {stored,mod} = await packageFixture(false,'fixture data',incoming);
  const f = setupStorage(t,stored);
  f.local.set(old,'old value');
  const pack = await loadRestorePack(mod);
  const result = await applyRestorePack(pack,'overwrite');
  assert.equal(result.deleted,1);
  assert.equal(f.local.has(old),false);
  assert.equal(f.local.get(incoming),'fixture data');
  assert.equal(f.local.get(f.sourceKey),b64(stored));
});

test('拒绝用包内普通 LS 键覆盖源壳的真实存储键', async t => {
  const key = 'fixture-local:renamed/shell.zip';
  const {stored,mod} = await packageFixture(false,'fixture data',key);
  const f = setupStorage(t,stored);
  const pack = await loadRestorePack(mod);
  await assert.rejects(applyRestorePack(pack,'merge'),{id:'selfPackTarget'});
  assert.deepEqual(f.calls,[]);
  assert.equal(f.local.get(key),b64(stored));
});

test('强身份读取先应用小条目声明预算，不读取超限旧句柄', async t => {
  const {stored,mod} = await packageFixture(false);
  const f = setupStorage(t,stored);
  let reads = 0;
  mod.zip.files['mods.json'] = {
    dir:false,_data:{uncompressedSize:3*1024*1024,crc32:0},
    async:async()=>{ reads++; return Uint8Array.of(1); },
  };
  assert.equal(await dropRestorePack({mod}),false);
  assert.equal(reads,0);
  assert.deepEqual(f.calls,[]);
  assert.equal(f.local.get(f.sourceKey),b64(stored));
});
