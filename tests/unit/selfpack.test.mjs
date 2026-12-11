// 恢复包（可自恢复包）的两个附带文件：boot.json 形状与脚本原样放入
import { load, check, eq } from '../support/unit.mjs';

const { bootJson, selfFiles } = await load('pack/selfboot.ts', 'selfboot');

const boot = JSON.parse(bootJson('1.2.3'));

eq('模组名与正本区分开', boot.name, 'AdvancedBackupRestore');
eq('版本跟随构建', boot.version, '1.2.3');
eq('恢复脚本走 inject_early', boot.scriptFileList_inject_early, ['advanced-backup.js']);
// 以 readme 开头的文件会被当作模组的说明文件，必须在 additionFile 里登记
eq('说明文件登记在 additionFile', boot.additionFile, ['readme.txt']);
eq('没有普通脚本', boot.scriptFileList, []);
check(
  'ModLoader 要求的四个列表都在',
  ['styleFileList', 'scriptFileList', 'tweeFileList', 'imgFileList'].every(key => Array.isArray(boot[key])),
  JSON.stringify(Object.keys(boot)),
);
check('带依赖声明', Array.isArray(boot.dependenceInfo) && boot.dependenceInfo[0].modName === 'ModLoader');

const files = selfFiles(new Uint8Array([1, 2, 3]), '9.9.9');
eq('附带两个文件', files.map(file => file.name), ['boot.json', 'advanced-backup.js']);
eq('脚本原样放入', [...files[1].bytes], [1, 2, 3]);
eq('boot.json 的版本取参数', JSON.parse(new TextDecoder().decode(files[0].bytes)).version, '9.9.9');
check('boot.json 以换行结尾', new TextDecoder().decode(files[0].bytes).endsWith('\n'));

// 存储回退只接受内容一致的唯一来源，文件名相同不够。
const { zipBytes, crc32 } = await load('pack/zip.ts', 'selfpack-identity-zip');
const { createManifest } = await load('core/manifest.ts', 'selfpack-identity-manifest');
const { dropRestorePack, loadRestorePack } = await load('app/selfRestore.ts', 'selfpack-identity', {
  plugins: [{ name: '隔离恢复包存储', setup(build) {
    build.onResolve({ filter: /^\.\/packStore$/ }, () => ({ path: 'packStore', namespace: 'identity-test' }));
    build.onLoad({ filter: /.*/, namespace: 'identity-test' }, () => ({
      contents: `
        export async function* findStoredPacks() { yield* globalThis.__identityPacks; }
        export async function identifyStoredPack(location, bytes) {
          const hash = await crypto.subtle.digest('SHA-256', bytes);
          return { ...location, sha256: Buffer.from(hash).toString('hex') };
        }
        export async function removeStoredPackCopies(packs) {
          globalThis.__removedPacks = packs;
          return packs.length > 0;
        }
      `,
      loader: 'js',
    }));
  } }],
});
const manifestA = createManifest({ game: 'test', mod: '1', options: { compression: 'none', skipCompressed: false, selfRestore: true } });
const keyData = new TextEncoder().encode('{"items":[]}');
manifestA.sections = [{ id: 'keys', file: 'keys.json', entries: 0, bytes: keyData.length, crc32: (crc32(keyData) >>> 0).toString(16).padStart(8, '0') }];
const dataA = new TextEncoder().encode(JSON.stringify(manifestA));
const dataB = new TextEncoder().encode(JSON.stringify({ ...manifestA, game: 'other' }));
const makeZip = async bytes => zipBytes([{ name: 'manifest.json', data: bytes, method: 0, size: bytes.length, crc: crc32(bytes) }, { name: 'keys.json', data: keyData, method: 0, size: keyData.length, crc: crc32(keyData) }]);
const bytesA = await makeZip(dataA);
const bytesB = await makeZip(dataB);
// 缺少条目元数据触发回退，但条目内容仍可读取并核对哈希。
const self = { name: 'AdvancedBackupRestore', from: 'test', zip: { files: { 'manifest.json': { dir: false, async: async () => dataA }, 'keys.json': { dir: false, async: async () => keyData } } } };
async function rejected(run) { try { await run(); return false; } catch { return true; } }
globalThis.__identityPacks = [{ bytes: bytesB }];
check('同文件名异内容不得作为来源', await rejected(() => loadRestorePack(self)));
globalThis.__identityPacks = [{ bytes: bytesA }];
eq('唯一内容匹配来源可恢复', (await loadRestorePack(self)).game, 'test');
globalThis.__identityPacks = [{ bytes: bytesA }, { bytes: bytesA }];
check('多个相同内容来源也拒绝选首个', await rejected(() => loadRestorePack(self)));
globalThis.__identityPacks = [{ bytes: bytesA }];
const unreadable = { ...self, zip: { files: { 'manifest.json': { dir: false, async: async () => { throw new Error('unreadable'); } } } } };
check('当前句柄无法证明身份时拒绝回退', await rejected(() => loadRestorePack(unreadable)));

// 卸载只删当前内容的严格匹配项；同名跨层异内容也互不干扰。
globalThis.__identityPacks = [
  { name: 'a.zip', bytes: bytesA, layer: 'idb' },
  { name: 'b.zip', bytes: bytesB, layer: 'local' },
];
eq('卸载找到当前包', await dropRestorePack({ mod: self }), true);
eq('其他恢复包不进入卸载名单', globalThis.__removedPacks.map(pack => pack.name), ['a.zip']);
check('卸载名单只保留内容指纹', globalThis.__removedPacks.every(pack => !pack.bytes && pack.sha256.length === 64));

globalThis.__identityPacks = [
  { name: 'same.zip', bytes: bytesA, layer: 'idb' },
  { name: 'same.zip', bytes: bytesB, layer: 'local' },
  { name: 'copy.zip', bytes: bytesA, layer: 'local' },
];
await dropRestorePack({ mod: self });
eq(
  '同内容跨层副本全部移除且保留同名异内容层',
  globalThis.__removedPacks.map(pack => `${pack.layer}:${pack.name}`).sort(),
  ['idb:same.zip', 'local:copy.zip'],
);

globalThis.__identityPacks = [{ name: 'b.zip', bytes: bytesB, layer: 'idb' }];
delete globalThis.__removedPacks;
check('当前句柄读不出身份时不卸载任何包', !(await dropRestorePack({ mod: unreadable })));
check('无法证明身份时不调用卸载路径', globalThis.__removedPacks === undefined);
delete globalThis.__removedPacks;
delete globalThis.__identityPacks;
