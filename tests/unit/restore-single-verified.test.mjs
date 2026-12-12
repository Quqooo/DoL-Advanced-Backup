import assert from 'node:assert/strict';
import test from 'node:test';
import { load } from '../support/unit.mjs';

const { applyPlan } = await load('restore/apply/index.ts','restore-single-verified',{ plugins:[{
  name:'single-restore-stub-write',setup(build){
    build.onResolve({ filter:/^\.\.\/\.\.\/store\/address$/ }, args => args.importer.endsWith('dbs.ts')?{path:'address',namespace:'single-write'}:null);
    build.onLoad({filter:/.*/,namespace:'single-write'},()=>({contents:"export async function writeAddr(addr,payload){globalThis.__singleRestore.writes.push([addr,payload.value]);return {records:1,cleared:true};}"}));
  },
}] });

function fixture(t,{size=32*1024*1024,trusted=true,mode='overwrite',compression='standard',names=['x'],invalid=false}={}) {
  const reads=[],writes=[];
  globalThis.__singleRestore={writes};
  globalThis.indexedDB={databases:async()=>[]};
  t.after(()=>{delete globalThis.__singleRestore;delete globalThis.indexedDB;});
  const rows = names.map(name=>({name,version:1,stores:[{name:'rows',keyPath:null,autoIncrement:false,indexes:[],records:[{key:1,value:invalid?{'$ab:ref':9}:{nested:[4,5]}}]}]}));
  const sections = rows.map(row=>({id:'idb',file:'idb/'+row.name+'.json',db:row.name,entries:1,bytes:size,crc32:'00000000'}));
  const bundle={ ...(trusted?{ownsParsedSections:true}:{}), manifest:{format:3,options:{compression},sections,blobs:[],index:{keys:[],saves:[],legacy:false,dbs:names.map(name=>({name,b:size}))}},
    readJson: async path=>{reads.push(path);return structuredClone(rows[sections.findIndex(sec=>sec.file===path)]);} };
  const plan={bundle,mode,warnings:[],protected:new Set(),local:[],sections:{},loadSections:async ()=>({}),items:names.map(name=>({addr:'idb:'+name,kind:'idb',group:'other'}))};
  const mirror={scope:null,candidates:[],modRemovals:new Map(),failures:[]};
  return {input:{plan,selected:new Set(names.map(name=>'idb:'+name)),mirror},reads,writes};
}

test('大库覆盖只用一次已校验的解析结果，连续两次恢复不串用',async t=>{
  const {input,reads,writes}=fixture(t);
  for(let i=0;i<2;i++)assert.equal((await applyPlan(input)).failures.length,0);
  assert.deepEqual(reads,['idb/x.json','idb/x.json']);
  assert.deepEqual(writes.map(([addr,value])=>[addr,value.stores[0].records[0].value]),[['idb:x',{nested:[4,5]}],['idb:x',{nested:[4,5]}]]);
  assert.notEqual(writes[0][1],writes[1][1]);
});

test('小库、多库、非覆盖和其他来源仍走原有读取策略',async t=>{
  for(const [opt,expected] of [[{size:1024},2],[{names:['x','y']},4],[{mode:'merge'},2],[{compression:'none'},2],[{trusted:false},2]]) {
    const {input,reads,writes}=fixture(t,opt);
    assert.equal((await applyPlan(input)).failures.length,0);
    assert.equal(reads.length,expected);assert.equal(writes.length, opt.names?.length??1);
  }
});

test('有错误的引用仍在写入前拒绝，取消不会消费刚通过预检的库',async t=>{
  const corrupt=fixture(t,{invalid:true});await assert.rejects(applyPlan(corrupt.input));assert.equal(corrupt.writes.length,0);
  const cancelled=fixture(t);const control=new AbortController();
  await assert.rejects(applyPlan({...cancelled.input,signal:control.signal,onProgress({phase,label,waiting}){
    if (phase === 'validate' && !label && !waiting) control.abort();
  }}),{name:'AbortError'});
  assert.deepEqual(cancelled.reads,['idb/x.json']);assert.equal(cancelled.writes.length,0);
});

const { openBundle } = await load('restore/bundle.ts','single-restore-bundle');
const { zipBytes } = await load('pack/zip.ts','single-restore-zip');
const { writeModPack } = await load('core/modpack.ts','single-restore-modpack');
const json = value => new TextEncoder().encode(JSON.stringify(value));

test('只有普通 Blob ZIP 标记独占预检对象',async ()=>{
  const manifest={app:'AdvancedBackup',format:3,createdAt:'2026-12-01T00:00:00Z',game:'fixture',mod:'1.1.2',
    options:{compression:'standard',skipCompressed:false},sections:[],mods:{items:[]},blobs:[],
    index:{saves:[],keys:[],dbs:[],legacy:false}};
  const bytes=zipBytes([{name:'manifest.json',data:json(manifest)}]);
  const wrapped=await writeModPack([{name:'boot.json',bytes:json({name:'fixture',version:'1.0.0'})},{name:'pack.zip',bytes}],'fixture');
  assert.equal((await openBundle(new Blob([bytes]))).ownsParsedSections,true);
  assert.equal((await openBundle(bytes)).ownsParsedSections,undefined);
  assert.equal((await openBundle(new Blob([wrapped]))).ownsParsedSections,undefined);
});

test('损坏载荷不触发自动快照，预检后取消也不写库', async t => {
  let snapshots = 0;
  const before = async () => { snapshots++; };
  const broken = fixture(t, { invalid: true });
  await assert.rejects(applyPlan({ ...broken.input, onBeforeWrite: before }));
  assert.equal(snapshots, 0);
  const good = fixture(t);
  const controller = new AbortController();
  await assert.rejects(applyPlan({ ...good.input, signal: controller.signal, onBeforeWrite: async () => {
    await before();
    controller.abort();
  } }), { name: 'AbortError' });
  assert.equal(snapshots, 1);
  assert.deepEqual(good.writes, []);
});
