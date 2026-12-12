import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { crc32, zstdCompressSync, zstdDecompressSync } from 'node:zlib';
import { unzipSync } from 'fflate';
import { listEntries, readEntry } from '../../support/zip-info.mjs';
import { MOD_LAYOUT, RESTORE_HELPERS } from '../regression-fixtures.mjs';
import { diffLines, fullSelection, loaderAtLeast, reloadPage, rescan, runImport, afterLayout } from '../regression-helpers.mjs';

export function createArchivesScenarios({ check, skip, UPLOAD_DIR, SHOT, makeTemp, VERSION, SELF_STORE_KEY, modScript }) {
  const bsdtar = process.env.AB_BSDTAR
    ?? (process.platform === 'win32' ? path.join(process.env.SystemRoot ?? 'C:/Windows', 'System32', 'tar.exe') : '');

  async function probe93Checks(cdp) {
    const { load } = await import('../../support/unit.mjs');
    const { zipBytes, crc32 } = await load('pack/zip.ts', 'probe-zip');
    const encoder = new TextEncoder();
    const raw = new Uint8Array(4096).fill(7);
    const packed = zstdCompressSync(raw);
    const bootOf = (name, extra) => JSON.stringify({
      name,
      version: '1.0.0',
      nickName: { en: name },
      styleFileList: [],
      scriptFileList: [],
      tweeFileList: [],
      imgFileList: [],
      additionFile: [],
      scriptFileList_inject_early: ['probe.js'],
      ...extra,
    });
    // D 用「STORE 条目里放 zstd 流」，其余三个用 zip 的 method 93
    const zipOf = (name, extra, shell = false) => zipBytes([
      { name: 'boot.json', data: encoder.encode(bootOf(name, extra)), method: 0 },
      { name: 'probe.js', data: encoder.encode(`window.__abProbe${name.slice(-1)} = 1;`), method: 0 },
      shell
        ? { name: 'payload.bin', data: packed, method: 0 }
        : { name: 'payload.bin', data: packed, method: 93, size: raw.length, crc: crc32(raw) },
    ]);

    const variants = [
      ['AbProbeA', {}, false],
      ['AbProbeB', { additionBinaryFile: ['payload.bin'] }, false],
      ['AbProbeC', { scriptFileList_earlyload: ['payload.bin'] }, false],
      ['AbProbeD', {}, true],
    ];
    for (const [name, extra, shell] of variants) {
      const base64 = Buffer.from(zipOf(name, extra, shell)).toString('base64');
      await writeFile(path.join(UPLOAD_DIR, `${name}.b64`), base64);
      await cdp.evaluate(`(async () => {
      const raw = await window.__ab.download('${name}.b64');
      await window.modModLoadController.addModIndexDB('${name}.mod.zip', raw);
      return true;
    })()`);
    }

    const installed = await cdp.evaluate(`window.modModLoadController.listModIndexDB()`);
    console.log(`  装进去的包：${JSON.stringify(installed.slice(-4))}`);
    cdp.errors.length = 0;
    cdp.logs.length = 0;
    await reloadPage(cdp);
    await cdp.waitFor(`window.SugarCube && document.getElementById('passages')`, 180000);
    await cdp.evaluate(RESTORE_HELPERS);
    const diag = await cdp.evaluate(`(async () => {
    const keys = {};
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (key && key.startsWith('ModLoadSwitch_')) keys[key] = localStorage.getItem(key);
    }
    const all = window.modUtils?.getModListNameNoAlias?.() ?? [];
    const raw = await window.__ab.download('AbProbeA.b64');
    let check = 'n/a';
    try {
      const out = await window.modModLoadController.checkModZipFileIndexDB(raw);
      check = typeof out === 'string' ? out : 'ok:' + String(out?.name);
    } catch (error) {
      check = 'throw:' + String(error).slice(0, 120);
    }
    return { safe: keys, total: all.length, tail: all.slice(-3), check };
  })()`);
    console.log(`  诊断：${JSON.stringify(diag)}`);
    console.log(`  错误日志：${cdp.logs.filter(line => line.startsWith('error')).slice(0, 3).join(' || ').slice(0, 400) || '（无）'}`);
    const seen = await cdp.evaluate(`({
    names: (window.modUtils?.getModListNameNoAlias?.() ?? []).filter(name => /AbProbe/.test(name)),
    flags: ['A', 'B', 'C', 'D'].map(key => window['__abProbe' + key] === 1),
  })`);
    // 判据用「脚本有没有跑」：它证明包真的被加载并执行了 inject_early。
    // `getModListNameNoAlias` 只有新版 ModLoader 有，0.4.2.7 / 0.5.0.5 上恒为空数组，不能当判据。
    check('只要有一条 method 93，包就加载不了', seen.flags[0] === false, JSON.stringify(seen));
    check('登记进 additionBinaryFile 也救不回来', seen.flags[1] === false, JSON.stringify(seen));
    check('登记进 scriptFileList_earlyload 同样失败', seen.flags[2] === false, JSON.stringify(seen));
    check('zstd 流写入 STORE 条目时照常加载', seen.flags[3] === true, JSON.stringify(seen));
    const thrown = cdp.errors.concat(cdp.logs).filter(line => /Corrupted zip|compression/i.test(line));
    console.log(`  抛错：${thrown.slice(0, 2).join(' | ').slice(0, 240) || '（无）'}`);

    // 探针包不手工删：每轮 e2e 都用新的 profile，结束时整个目录一起删。
    // 0.5.x 的加载器删掉被 JSZip 拒过的包时会反复重读并重载页面，evaluate 的响应
    // 落在新文档里，等待它会把整轮测试挂在最后一步。
  }

  /**
   * 包内映射表：导出时只带包内出现的模组，恢复页据此认分组与显示名。
   *
   * 这里先注册一条第三方映射并造一条属于它的键，导出后重载页面（内存里的注册随之消失），
   * 再从包里把映射读回来——目标机器没有这条注册时，分组仍应认得出来。
   */
  async function packMappingChecks(cdp) {
    await cdp.evaluate(`(async () => {
    window.AdvancedBackup.mapping.register({
      mod: 'ProbeMappingMod',
      label: { zh: '探针映射模组', en: 'Probe Mapping Mod' },
      keys: ['abProbeMappingKey'],
    });
    localStorage.setItem('abProbeMappingKey', 'v');
    return true;
  })()`);
    await cdp.evaluate(`document.querySelector('[data-advbk-subtab="export"]').click(); true`);
    await cdp.evaluate(`document.querySelector('[data-advbk-refresh]').click(); true`);
    const ready = await cdp.waitFor(`document.querySelector('[data-advbk-pane="export"] [data-advbk-scan="ready"]')`, 30000);
    check('导出前扫描完成', ready);
    await cdp.evaluate(`window.__ab.packTo('mapping.b64', ['ls:abProbeMappingKey'])`);
    const base64 = await cdp.evaluate(`window.__ab.download('mapping.b64')`);
    const source = path.join(UPLOAD_DIR, 'mapping-pack.zip');
    await writeFile(source, Buffer.from(base64, 'base64'));

    await reloadPage(cdp);
    // 重载后模组脚本是异步加载的：等公开 API 出现，再打开面板切到恢复页
    const loaded = await cdp.waitFor(`typeof window.AdvancedBackup?.open === 'function'`, 60000);
    check('重载后模组已加载', loaded);
    await cdp.evaluate(`window.AdvancedBackup.open(); true`);
    const panelReady = await cdp.waitFor(`document.querySelector('[data-advbk-subtab="import"]')`, 30000);
    check('重载后能打开面板', panelReady);
    await cdp.evaluate(`document.querySelector('[data-advbk-subtab="import"]').click(); true`);
    await cdp.send('DOM.enable');
    const { result: picker } = await cdp.send('Runtime.evaluate', {
      expression: `document.querySelector('input[data-advbk-file]')`,
    });
    await cdp.send('DOM.setFileInputFiles', { objectId: picker.objectId, files: [source] });
    const shown = await cdp.waitFor(
      `document.querySelector('[data-advbk-pane="import"] [data-advbk-summary]')?.hidden === false`,
      60000,
    );
    check('重载后仍能读包', shown);
    const group = await cdp.evaluate(`(() => {
    const node = document.querySelector('[data-advbk-pane="import"] [data-advbk-group-section="moddata/ProbeMappingMod"]');
    return node ? { title: node.querySelector('.advbk-group-title')?.textContent ?? '' } : null;
  })()`);
    check('包内映射让分组认得出模组', Boolean(group), JSON.stringify(group));
    check(
      '分组名带显示名与模组名',
      Boolean(group) && group.title.startsWith('探针映射模组') && group.title.includes('ProbeMappingMod'),
      JSON.stringify(group),
    );
    await cdp.evaluate(`localStorage.removeItem('abProbeMappingKey'); true`);
  }

  /**
   * 可自恢复包的两条入口。
   *
   * 正本运行时：装入的包会被立即移除，并提示改用「恢复」分页。不必等重载，也不会在下次重载
   * 抢在游戏起来之前弹窗。正本没装时：包自己在 inject_early 里弹对话框，这是它唯一存在的意义。
   *
   * 第二条要真的换掉页面（去掉注入的正本）再重载，所以整组放在最后跑。
   */
  async function selfRestoreChecks(cdp, env) {
    await cdp.evaluate(RESTORE_HELPERS);
    const { load: loadModule } = await import('../../support/unit.mjs');
    const { zipBytes: buildZip } = await loadModule('pack/zip.ts', 'e2e-zip');
    const encoder = new TextEncoder();

    // 注入那份不进任何预设，所以先把正本当普通模组装进 IDB——只有这样才能被打进包里。
    // 再装一个带版本号的假模组：版本对照（已装 → 包内）要有「不是正本」的对象才看得到箭头
    const versionProbe = buildZip([{
      name: 'boot.json',
      data: encoder.encode(JSON.stringify({
        name: 'Version Probe',
        version: '2.0.0',
        styleFileList: [],
        scriptFileList: [],
        tweeFileList: [],
        imgFileList: [],
        additionFile: [],
      })),
      method: 0,
    }]);
    await writeFile(path.join(UPLOAD_DIR, 'version-probe.b64'), Buffer.from(versionProbe).toString('base64'));
    await cdp.evaluate(`(async () => {
    const raw = window.modDataValueZipList?.[0];
    // 存储键与注入名（AdvancedBackup.mod.zip）区分开，否则注入那条会被同名跳过
    if (raw) await window.modModLoadController.addModIndexDB(${JSON.stringify(SELF_STORE_KEY)}, raw);
    const probe = await window.__ab.download('version-probe.b64');
    await window.modModLoadController.addModIndexDB('version-probe.mod.zip', probe);
    return true;
  })()`);
    await rescan(cdp);
    // 旁加载的正本在标准档就该勾上：换机器时包里必须带上它，否则恢复完只剩别人的模组
    const selfRow = await cdp.evaluate(`(() => {
    const pane = document.querySelector('[data-advbk-pane="export"]');
    pane.querySelector('[data-advbk-preset="standard"]').click();
    const box = pane.querySelector('.advbk-row[data-addr="mod:${SELF_STORE_KEY}"] input[data-advbk-leaf]');
    return {
      exists: Boolean(box),
      checked: box?.checked ?? null,
      preset: [...pane.querySelectorAll('[data-advbk-preset].active')].map(node => node.dataset.advbkPreset),
    };
  })()`);
    check(
      '旁加载的正本在标准档就勾上',
      selfRow.exists && selfRow.checked === true && selfRow.preset.join(',') === 'standard',
      JSON.stringify(selfRow),
    );

    // 打包仍用全量档：顺便把模组数据与未识别数据也覆盖进包里
    const selected = await cdp.evaluate(`(() => {
    document.querySelector('[data-advbk-pane="export"] [data-advbk-preset="full"]').click();
    return [...document.querySelectorAll('[data-advbk-pane="export"] .advbk-row[data-addr]')]
      .filter(row => row.querySelector('input[data-advbk-leaf]')?.checked)
      .map(row => row.dataset.addr);
  })()`);
    if (SHOT) {
      await cdp.evaluate(`document.querySelector('[data-advbk-subtab="export"]').click(); true`);
      await afterLayout(cdp);
      await cdp.evaluate(`document.querySelector('[data-advbk-view="collapse"]')?.click(); true`);
      await afterLayout(cdp);
      const shot = await cdp.send('Page.captureScreenshot', { format: 'png' });
      await writeFile(path.join(UPLOAD_DIR, 'export-options.png'), Buffer.from(shot.data, 'base64'));
    }
    const toggle = await cdp.evaluate(`(() => {
    const box = document.querySelector('[data-advbk-pane="export"] [data-advbk-self-restore]');
    const tip = box?.closest('.advbk-option-tip')?.querySelector('.advbk-option-help');
    return box ? { checked: box.checked, label: box.closest('label')?.textContent,
      tip: tip?.getAttribute('tooltip') ?? tip?.querySelector('span')?.textContent ?? '', separate: Boolean(tip && !tip.closest('label')) } : null;
  })()`);
    check('导出面板有可自恢复开关且默认开', toggle?.checked === true, JSON.stringify(toggle));
    check('可自恢复用独立的说明气泡', toggle?.label === '可自恢复' && toggle.separate && /作为模组加载/.test(toggle.tip), JSON.stringify(toggle));

    // ZSTD 档下禁用这个开关：ModLoader 用 JSZip 读包，认不出 method 93
    await cdp.evaluate(`document.querySelector('[data-advbk-compression="zstd"]').click(); true`);
    const zblocked = await cdp.evaluate(`(() => {
    const box = document.querySelector('[data-advbk-pane="export"] [data-advbk-self-restore]');
    return { disabled: box.disabled, checked: box.checked, title: box.closest('.advbk-option-tip')?.title ?? '' };
  })()`);
    check(
      'ZSTD 档下禁用可自恢复',
      zblocked.disabled === true && zblocked.checked === false && /ZSTD/.test(zblocked.title),
      JSON.stringify(zblocked),
    );
    await cdp.evaluate(`document.querySelector('[data-advbk-compression="standard"]').click(); true`);
    const zrestored = await cdp.evaluate(`(() => {
    const box = document.querySelector('[data-advbk-pane="export"] [data-advbk-self-restore]');
    return { disabled: box.disabled, checked: box.checked };
  })()`);
    check('切回标准档恢复勾选', zrestored.disabled === false && zrestored.checked === true, JSON.stringify(zrestored));

    // 包装选项跟着可自恢复走：没有恢复脚本就没有 boot.json，容器装不进 ModLoader
    const wrapGate = await cdp.evaluate(`(() => {
    const pane = document.querySelector('[data-advbk-pane="export"]');
    const self = pane.querySelector('[data-advbk-self-restore]');
    const wrap = pane.querySelector('[data-advbk-modpack-wrap]');
    self.click();
    const off = { disabled: wrap.disabled, checked: wrap.checked };
    self.click();
    return { off, on: { disabled: wrap.disabled, checked: wrap.checked } };
  })()`);
    check(
      '关掉自恢复时包装选项不可用',
      wrapGate.off.disabled === true && wrapGate.off.checked === false,
      JSON.stringify(wrapGate),
    );
    check('启用自恢复后包装选项恢复可用', wrapGate.on.disabled === false, JSON.stringify(wrapGate));

    // 勾选项存的是偏好，打包时由 app/export 读回（不经 options 覆盖，容易漏）：整条链路钉一次
    const uiWrappedName = await cdp.evaluate(`(async () => {
    const box = document.querySelector('[data-advbk-pane="export"] [data-advbk-modpack-wrap]');
    box.click();
    try {
      const packed = await window.AdvancedBackup.debug.packBase64(${JSON.stringify({ selected })});
      await window.__ab.upload('ui-wrapped.b64', packed.base64);
      return packed.name;
    } finally {
      box.click();
    }
  })()`);
    check('勾选包装后导出名带 -modpack', uiWrappedName?.endsWith('-modpack.zip'), String(uiWrappedName));
    const uiWrapped = new Uint8Array(
      Buffer.from(await readFile(path.join(UPLOAD_DIR, 'ui-wrapped.b64'), 'utf8'), 'base64'),
    );
    check(
      '勾选包装后导出的是 ModPack 容器',
      Buffer.from(uiWrapped.subarray(0, 16)).toString('latin1') === 'JeremieModLoader',
      Buffer.from(uiWrapped.subarray(0, 16)).toString('latin1'),
    );

    // 关掉开关就不该写恢复脚本：包里没有 boot.json 的包装不进 ModLoader
    await cdp.evaluate(`document.querySelector('[data-advbk-self-restore]').click(); true`);
    await cdp.evaluate(`window.__ab.packTo('plain.b64', ${JSON.stringify(selected)})`);
    const plain = unzipSync(new Uint8Array(Buffer.from(await readFile(path.join(UPLOAD_DIR, 'plain.b64'), 'utf8'), 'base64')));
    const plainManifest = JSON.parse(new TextDecoder().decode(plain['manifest.json']));
    check('关掉开关不写恢复脚本', !plain['boot.json'] && !plain['advanced-backup.js'], Object.keys(plain).join(', '));
    // 包内有模组数据时带一份最小映射表：恢复页靠它认分组与显示名
    const plainMapping = plain['mapping.json']
      ? JSON.parse(new TextDecoder().decode(plain['mapping.json']))
      : null;
    const mappingMods = plainMapping?.entries?.map(entry => entry.mod) ?? [];
    check('包内带最小映射表', mappingMods.includes('AdvancedBackup'), JSON.stringify(mappingMods));
    const selfMapping = plainMapping?.entries?.find(entry => entry.mod === 'AdvancedBackup');
    check(
      '包内映射写入导出语言的分组名与角标',
      selfMapping?.label === '高级备份'
        && selfMapping.keys?.some(rule => rule.match === 'AdvancedBackup:settings' && rule.badge === '设置'),
      JSON.stringify(selfMapping),
    );
    check('关掉开关后清单也标 false', plainManifest.options.selfRestore === false, String(plainManifest.options.selfRestore));

    await cdp.evaluate(`document.querySelector('[data-advbk-self-restore]').click(); true`);
    const plainWanted = await cdp.evaluate(`(async () => ({
    saves: await window.__ab.saves(), key: localStorage.getItem('advbkFixtureKey'),
    sha: (await window.__ab.mods()).hashes['version-probe.mod.zip']?.sha ?? ''
  }))()`);
    await cdp.evaluate(`window.__ab.packTo('self.b64', ${JSON.stringify(selected)})`);

    const base64 = await readFile(path.join(UPLOAD_DIR, 'self.b64'), 'utf8');
    const bytes = Buffer.from(base64, 'base64');
    const files = unzipSync(new Uint8Array(bytes));
    const text = name => (files[name] ? new TextDecoder().decode(files[name]) : '');

    check('包里的模组带着正本', Object.keys(files).some(name => name.startsWith('mods/AdvancedBackup')), Object.keys(files).join(', '));
    check('可自恢复包带 boot.json', Boolean(files['boot.json']), Object.keys(files).join(', '));
    check('可自恢复包带执行脚本', Boolean(files['advanced-backup.js']));
    if (!files['boot.json'] || !files['advanced-backup.js']) return;

    check(
      '包内脚本与注入的模组 ZIP 逐字节相同',
      Buffer.compare(Buffer.from(files['advanced-backup.js']), modScript) === 0,
      `${files['advanced-backup.js'].length} / ${modScript.length}`,
    );

    const boot = JSON.parse(text('boot.json'));
    check('恢复包用独立模组名', boot.name === 'AdvancedBackupRestore', String(boot.name));
    check(
      '恢复包走 inject_early',
      Array.isArray(boot.scriptFileList_inject_early) && boot.scriptFileList_inject_early[0] === 'advanced-backup.js',
      JSON.stringify(boot.scriptFileList_inject_early),
    );
    check('manifest 记下自恢复', JSON.parse(text('manifest.json')).options.selfRestore === true);
    // README 是逐行双语：两种语言都要讲到，缺一半等于没写给那部分读者
    const readme = text('README.txt');
    check(
      'README 说明可当模组加载（中英都有）',
      /当作模组加载/.test(readme) && /Load as a mod/.test(readme),
      readme.slice(0, 120),
    );

    // ---- 入口一：正本运行中，包被当作模组装入 ----
    await cdp.evaluate(`(async () => {
    const raw = await window.__ab.download('self.b64');
    await window.modModLoadController.addModIndexDB('notice-pack.mod.zip', raw);
    return true;
  })()`);
    const installed = await cdp.evaluate(`window.modModLoadController.listModIndexDB()`);
    check('恢复包已装进 ModLoader', installed.includes('notice-pack.mod.zip'), JSON.stringify(installed));

    const noticed = await cdp.waitFor(`document.querySelector('[data-advbk-answer="open"]')`, 30000);
    const notice = await cdp.evaluate(`(() => ({
    found: (document.body.textContent ?? '').includes('检测到自恢复包'),
    mods: null,
  }))()`);
    check('正本发现被装进来的恢复包', noticed && notice.found, JSON.stringify(notice));
    if (!noticed) return;
    const dropped = await cdp.evaluate(`window.modModLoadController.listModIndexDB()`);
    check('恢复包被从模组列表移除', !dropped.includes('notice-pack.mod.zip'), JSON.stringify(dropped));

    // 装一个「更旧」的假副本，让版本对照在恢复页上真的出现箭头（包内那份更新 → 绿色）。
    // 目标认那个自造的样本，不按名字猜：正本自己也有版本号，拿它当靶子会让「相同不显示箭头」失去意义。
    let downgrade = null;
    {
      // 包是几 MB，不能走 CDP 传值：直接读 harness 落盘的那份
      const packBase64 = await readFile(path.join(UPLOAD_DIR, 'self.b64'), 'utf8');
      const packFiles = unzipSync(new Uint8Array(Buffer.from(packBase64, 'base64')));
      const packManifest = JSON.parse(new TextDecoder().decode(packFiles['manifest.json']));
      const target = packManifest.mods.items.find(item => item.stored === 'version-probe.mod.zip' && item.version);
      if (target) {
        downgrade = { stored: target.stored, name: target.name, version: '0.0.1', packed: target.version };
        const fake = buildZip([{
          name: 'boot.json',
          data: encoder.encode(JSON.stringify({
            name: target.name,
            version: downgrade.version,
            styleFileList: [],
            scriptFileList: [],
            tweeFileList: [],
            imgFileList: [],
            additionFile: [],
          })),
          method: 0,
        }]);
        await writeFile(path.join(UPLOAD_DIR, 'older-mod.b64'), Buffer.from(fake).toString('base64'));
        await cdp.evaluate(`(async () => {
        const raw = await window.__ab.download('older-mod.b64');
        await window.modModLoadController.addModIndexDB(${JSON.stringify(target.stored)}, raw);
        return true;
      })()`);
      }
    }
    await cdp.evaluate(`document.querySelector('[data-advbk-answer="open"]').click(); true`);
    // 摘要要等 inspectPackage（含一次全量扫描）跑完才露出来。这里必须认来源名——
    // 恢复页可能已经装着上一个来源，光看摘要可见会在换来源之前就命中
    const loaded = await cdp.waitFor(
      `document.querySelector('[data-advbk-pane="import"] [data-advbk-summary]')?.hidden === false
      && /notice-pack\.mod\.zip/.test(document.querySelector('[data-advbk-pane="import"] .advbk-source-section .advbk-note')?.textContent ?? '')`,
      60000,
    );
    const source = await cdp.evaluate(`({
    pane: document.querySelector('[data-advbk-pane="import"]')?.hidden === false,
    note: document.querySelector('[data-advbk-pane="import"] .advbk-source-section .advbk-note')?.textContent ?? '',
  })`);
    check('提示能直接打开恢复页并装好来源', loaded && source.pane && /notice-pack\.mod\.zip/.test(source.note), JSON.stringify(source));

    // 包内容本身就是恢复范围的意图：选中来源后默认全选
    const importSel = await cdp.evaluate(`(() => {
    const pane = document.querySelector('[data-advbk-pane="import"]');
    const count = () => [...pane.querySelectorAll('input[data-advbk-leaf]')].filter(box => box.checked).length;
    const full = pane.querySelector('[data-advbk-preset="full"]');
    const before = count();
    full.click();
    return { before, after: count(), active: full.classList.contains('active') };
  })()`);
    check(
      '恢复页选中来源后默认全选',
      importSel.before > 0 && importSel.active && importSel.before === importSel.after,
      JSON.stringify(importSel),
    );

    // 强制绑定：勾了禁用列表就要带上排序列表，后者不可单独取消
    const forced = await cdp.evaluate(`(() => {
    const pane = document.querySelector('[data-advbk-pane="import"]');
    const state = addr => {
      const input = pane.querySelector('.advbk-row[data-addr="' + addr + '"] input[data-advbk-leaf]');
      return input ? { checked: input.checked, disabled: input.disabled } : null;
    };
    const boxes = [...pane.querySelectorAll('input[data-advbk-leaf]')];
    return {
      total: boxes.length,
      checked: boxes.filter(input => input.checked).length,
      order: state('modlist:order'),
      hidden: state('modlist:hidden'),
    };
  })()`);
    check('全选时每个条目都被勾上', forced.checked === forced.total && forced.total > 0, JSON.stringify({ total: forced.total, checked: forced.checked }));

    // 「其他」分类是正常内容：恢复页全选也不提示未识别数据
    const importHints = await cdp.evaluate(
      `[...document.querySelectorAll('[data-advbk-pane="import"] .advbk-hint-text')].map(node => node.textContent ?? '')`,
    );
    check(
      '恢复页不提示未识别数据',
      !importHints.some(text => /未识别|Unidentified/.test(text)),
      JSON.stringify(importHints),
    );
    check(
      '勾上禁用列表会带上排序列表且后者不可单独取消',
      forced.order?.checked === true && forced.hidden?.checked === true && forced.order.disabled === true,
      JSON.stringify(forced),
    );

    // 恢复页的行要与导出页同构：存档带「标题 + 时间 | ID」，模组带昵称
    const rowStyle = await cdp.evaluate(`(() => {
    const pane = document.querySelector('[data-advbk-pane="import"]');
    const pick = (addr, selector) => pane.querySelector('.advbk-row[data-addr="' + addr + '"] ' + selector)?.textContent ?? '';
    return {
      saveLabel: pick('save:idb/0', '.advbk-row-label'),
      saveSub: pick('save:idb/0', '.advbk-leaf-sub'),
      modSub: pick('mod:${SELF_STORE_KEY}', '.advbk-leaf-sub'),
    };
  })()`);
    check('恢复页的存档行带时间', /^\d{4}\/\d{2}\/\d{2} \d{2}:\d{2}:\d{2}/.test(rowStyle.saveSub), JSON.stringify(rowStyle));
    check('恢复页的存档行与导出页同名', /^自动存档/.test(rowStyle.saveLabel), JSON.stringify(rowStyle));
    check('恢复页的模组行带昵称', /高级备份|Advanced Backup/.test(rowStyle.modSub), JSON.stringify(rowStyle));

    // 版本片段按「已装 → 包内」对照：相同不显示箭头，未装的显绿
    const versionStyle = await cdp.evaluate(`(() => {
    const pane = document.querySelector('[data-advbk-pane="import"]');
    const row = addr => pane.querySelector('.advbk-row[data-addr="' + addr + '"]');
    const up = ${downgrade ? `row(${JSON.stringify(`mod:${downgrade.stored}`)})?.querySelector('.advbk-ver-up')` : 'null'};
    return {
      self: row('mod:${SELF_STORE_KEY}')?.querySelector('.advbk-leaf-sub')?.textContent ?? '',
      older: ${downgrade ? `row(${JSON.stringify(`mod:${downgrade.stored}`)})?.querySelector('.advbk-leaf-sub')?.textContent ?? ''` : "''"},
      upColor: up ? getComputedStyle(up).color : '',
      upCount: pane.querySelectorAll('.advbk-ver-up').length,
    };
  })()`);
    check(
      '版本相同不显示箭头',
      versionStyle.self.includes(`v${VERSION}`) && !versionStyle.self.includes('→'),
      JSON.stringify(versionStyle),
    );
    check(
      '已装更旧时显示箭头且包内版本显绿',
      Boolean(downgrade)
        && versionStyle.upCount > 0
        && versionStyle.older === `v${downgrade?.version} → v${downgrade?.packed}`
        && versionStyle.upColor === 'rgb(134, 185, 138)',
      JSON.stringify({ versionStyle, downgrade }),
    );
    if (SHOT) {
      // 干净恢复会藏起勾选树，截图前切回合并
      await cdp.evaluate(`(() => {
      const pane = document.querySelector('[data-advbk-pane="import"]');
      pane.querySelector('[data-advbk-mode="merge"]')?.click();
      pane.querySelector('[data-advbk-view="expand"]')?.click();
      const target = ${downgrade ? JSON.stringify(`mod:${downgrade.stored}`) : "'mod:AdvancedBackup.mod.zip'"};
      pane.querySelector('.advbk-row[data-addr="' + target + '"]')?.scrollIntoView({ block: 'center' });
      return true;
    })()`);
      await afterLayout(cdp);
      const mods = await cdp.send('Page.captureScreenshot', { format: 'png' });
      await writeFile(path.join(UPLOAD_DIR, 'restore-rows.png'), Buffer.from(mods.data, 'base64'));
      await cdp.evaluate(`(() => {
      const pane = document.querySelector('[data-advbk-pane="import"]');
      pane.querySelector('.advbk-row[data-addr="save:idb/0"]')?.scrollIntoView({ block: 'center' });
      return true;
    })()`);
      await afterLayout(cdp);
      const saves = await cdp.send('Page.captureScreenshot', { format: 'png' });
      await writeFile(path.join(UPLOAD_DIR, 'restore-saves.png'), Buffer.from(saves.data, 'base64'));
    }

    // 先选一个快照，再挑外部 zip：下拉要退回占位项，别继续显示那个快照
    const beforePick = await cdp.evaluate(`(async () => {
    const pane = document.querySelector('[data-advbk-pane="import"]');
    const select = pane.querySelector('[data-advbk-snapshot-source]');
    const option = [...select.options].find(item => item.value);
    select.value = option?.value ?? '';
    // 先记下来：下面的 change 处理会把下拉清空，事后再读就永远是空串
    const before = select.value;
    const raw = await window.__ab.download('self.b64');
    const bytes = Uint8Array.from(atob(raw), char => char.charCodeAt(0));
    const transfer = new DataTransfer();
    transfer.items.add(new File([bytes], 'picked.zip', { type: 'application/zip' }));
    const picker = pane.querySelector('input[data-advbk-file]');
    picker.files = transfer.files;
    picker.dispatchEvent(new Event('change'));
    return before;
  })()`);
    // 选项开头得是快照自己的名字，只有「N 项 · 体积」会分不清是哪一份
    const snapshotOption = await cdp.evaluate(`(() => {
    const select = document.querySelector('[data-advbk-pane="import"] [data-advbk-snapshot-source]');
    return [...select.options].find(option => option.value)?.textContent ?? '';
  })()`);
    check(
      '快照下拉选项以快照名开头',
      snapshotOption.split(' · ').length === 3 && !/^\d+ (项|items)/.test(snapshotOption),
      snapshotOption,
    );
    const picked = await cdp.waitFor(
      `/picked\.zip/.test(document.querySelector('[data-advbk-pane="import"] .advbk-source-section .advbk-note')?.textContent ?? '')`,
      60000,
    );
    const afterPick = await cdp.evaluate(`document.querySelector('[data-advbk-pane="import"] [data-advbk-snapshot-source]')?.value ?? ''`);
    check(
      '挑了外部 zip 后快照下拉退回占位项',
      beforePick !== '' && picked && afterPick === '',
      JSON.stringify({ beforePick, picked, afterPick }),
    );

    // ---- 入口二：这台机器没装正本，包自己在 inject_early 里弹窗 ----
    await cdp.evaluate(`(async () => {
    await window.modModLoadController.removeModIndexDB(${JSON.stringify(SELF_STORE_KEY)});
    return true;
  })()`);
    env.setHtml(env.withAge);
    await reloadPage(cdp);
    await cdp.waitFor(`window.SugarCube && document.getElementById('passages')`, 180000);
    await cdp.evaluate(RESTORE_HELPERS);
    const bare = await cdp.evaluate(`typeof window.AdvancedBackup`);
    check('换到没装正本的页面', bare === 'undefined', bare);

    // 恢复包自己跑恢复不该留回滚点：正本没装时没人看得到那几份快照，装上正本后还白占自动槽。
    // 正本还没装，直接用 IDB 数一遍快照记录，恢复完再跟列表对。
    const snapsBefore = await cdp.evaluate(`(async () => {
    const found = (await indexedDB.databases()).some(item => item.name === 'AdvancedBackup');
    if (!found) return 0;
    return await new Promise(resolve => {
      const open = indexedDB.open('AdvancedBackup', 1);
      open.onerror = () => resolve(-1);
      open.onsuccess = () => {
        const db = open.result;
        const count = db.transaction('meta', 'readonly').objectStore('meta').count();
        count.onsuccess = () => { resolve(count.result); db.close(); };
        count.onerror = () => { resolve(-1); db.close(); };
      };
    });
  })()`);

    await cdp.evaluate(`(async () => {
    const raw = await window.__ab.download('self.b64');
    localStorage.removeItem('advbkFixtureKey');
    await window.__ab.touch(0, { date: 1, data: { __abProbe: 'before-self-restore' } });
    await window.modModLoadController.removeModIndexDB('version-probe.mod.zip');
    await window.modModLoadController.addModIndexDB('restore-pack.mod.zip', raw);
    return true;
  })()`);
    await reloadPage(cdp);
    const shown = await cdp.waitFor(`document.querySelector('[data-advbk-boot]')`, 180000);
    const dialog = await cdp.evaluate(`(() => {
    const node = document.querySelector('[data-advbk-boot]');
    return node ? {
      text: node.textContent ?? '',
      actions: [...node.querySelectorAll('[data-advbk-boot-action]')].map(item => item.dataset.advbkBootAction),
    } : null;
  })()`);
    check('重载后弹出恢复选择', shown && dialog !== null, JSON.stringify(dialog?.actions ?? null));
    if (!dialog) return;
    check(
      '五个选项齐全',
      JSON.stringify(dialog.actions) === JSON.stringify(['merge', 'overwrite', 'missing', 'clean', 'cancel']),
      JSON.stringify(dialog.actions),
    );
    // 推荐位：主色边框只有一个，且在「干净」上
    const primaries = await cdp.evaluate(`[...document.querySelectorAll('[data-advbk-boot] [data-advbk-boot-action]')]
    .map(node => ({ name: node.dataset.advbkBootAction, primary: getComputedStyle(node).borderColor === 'rgb(216, 180, 106)' }))`);
    check(
      '推荐位只在「干净」上',
      JSON.stringify(primaries.filter(row => row.primary).map(row => row.name)) === '["clean"]',
      JSON.stringify(primaries),
    );
    check('对话框说明会卸载自己', /卸载这个恢复包/.test(dialog.text), dialog.text.slice(0, 120));
    check('恢复包模式不挂面板', await cdp.evaluate(`typeof window.AdvancedBackup === 'undefined' && !document.querySelector('.advbk')`));

    // 干净恢复的二次确认：点「取消」只是退回模式列表，不该把恢复包卸掉
    await cdp.evaluate(`document.querySelector('[data-advbk-boot] [data-advbk-boot-action="clean"]').click(); true`);
    const confirmActions = await cdp.evaluate(`[...document.querySelectorAll('[data-advbk-boot] [data-advbk-boot-action]')].map(node => node.dataset.advbkBootAction)`);
    await cdp.evaluate(`document.querySelector('[data-advbk-boot] [data-advbk-boot-action="cancel"]').click(); true`);
    const backActions = await cdp.evaluate(`[...document.querySelectorAll('[data-advbk-boot] [data-advbk-boot-action]')].map(node => node.dataset.advbkBootAction)`);
    const packStays = await cdp.evaluate(`(async () => (await window.modModLoadController.listModIndexDB()).includes('restore-pack.mod.zip'))()`);
    check(
      '干净恢复先问一次',
      JSON.stringify(confirmActions) === JSON.stringify(['clean-confirm', 'cancel']),
      JSON.stringify(confirmActions),
    );
    check(
      '二次确认点取消退回模式列表且不卸载恢复包',
      JSON.stringify(backActions) === JSON.stringify(['merge', 'overwrite', 'missing', 'clean', 'cancel']) && packStays,
      `${JSON.stringify(backActions)} · 包里还在=${packStays}`,
    );

    await cdp.evaluate(`document.querySelector('[data-advbk-boot] [data-advbk-boot-action="merge"]').click(); true`);
    const closed = await cdp.waitFor(`!document.querySelector('[data-advbk-boot]')`, 180000);
    const stuck = closed ? '' : await cdp.evaluate(`document.querySelector('[data-advbk-boot-status]')?.textContent ?? ''`);
    check('恢复完成后对话框自行关闭', closed, stuck.slice(0, 300));
    const booted = await cdp.waitFor(`window.SugarCube && document.getElementById('passages')`, 180000);
    check('恢复后自动重载到可玩状态', booted);
    await cdp.evaluate(RESTORE_HELPERS);
    const after = await cdp.evaluate(`(async () => {
    const mods = await window.modModLoadController.listModIndexDB();
    const saves = await window.__ab.saves();
    const snaps = (await window.AdvancedBackup.snapshots.list()).length;
    const playable = (document.getElementById('passages')?.textContent ?? '').length > 0;
    const dbs = (await indexedDB.databases()).map(item => item.name);
    const sha = (await window.__ab.mods()).hashes['version-probe.mod.zip']?.sha ?? '';
    return { mods, slots: saves.saves.map(item => item.slot), playable, api: typeof window.AdvancedBackup, snaps, dbs,
      saves, key: localStorage.getItem('advbkFixtureKey'), sha };
  })()`);
    check('恢复后自动卸载恢复包', !after.mods.includes('restore-pack.mod.zip'), JSON.stringify(after.mods));
    check('ZIP 恢复后存档与详情逐项一致', plainWanted.saves.saves.length > 0 && JSON.stringify(after.saves) === JSON.stringify(plainWanted.saves));
    check('ZIP 恢复后键值与模组内容一致', plainWanted.key !== null && after.key === plainWanted.key && plainWanted.sha !== '' && after.sha === plainWanted.sha);
    check('恢复后页面可正常游玩', after.playable === true, JSON.stringify(after));
    // inject_early 阶段 idb.init 可能还没跑：库名若是占位值，存档会写进另建的 `idb` 库
    check('恢复包没有把存档写进占位库', !after.dbs.includes('idb'), JSON.stringify(after.dbs));
    check(
      '恢复包自己跑恢复不建自动快照',
      snapsBefore >= 0 && after.snaps === snapsBefore,
      `${snapsBefore} → ${after.snaps}`,
    );
    // 包里带着正本：恢复包在跑时不能按「别覆盖自己」跳过它，还要把它追加进启用列表
    check('正本随包一起装上并接管面板', after.api === 'object', after.api);

    // 独立启动需要先移除正本，否则正本的安装钩子可以按设计清除恢复包。
    await cdp.evaluate(`(async () => {
    const controller = window.modModLoadController;
    await controller.removeModIndexDB(${JSON.stringify(SELF_STORE_KEY)});
    return true;
  })()`);
    await reloadPage(cdp);
    await cdp.waitFor(`window.SugarCube && document.getElementById('passages')`, 180000);
    await cdp.evaluate(RESTORE_HELPERS);
    check('独立启动测试未加载正本', await cdp.evaluate(`typeof window.AdvancedBackup === 'undefined'`));
    await cdp.evaluate(`(async () => {
    const raw = await window.__ab.download('restore-source.b64');
    return window.modModLoadController.addModIndexDB('other-restore.mod.zip', raw);
  })()`);
    await reloadPage(cdp);
    const otherShown = await cdp.waitFor(`document.querySelector('[data-advbk-boot]')`, 180000);
    const otherDiag = await cdp.evaluate(`(async () => {
    ${MOD_LAYOUT}
    return { stored: await window.modModLoadController.listModIndexDB(), loaded: window.modUtils?.getModListName?.() ?? [],
      startup: window.__abBoot?.steps ?? [], layout, version: String(window.modUtils?.version ?? '') };
  })()`);
    check('另一份恢复包可以独立启动', otherShown, JSON.stringify(otherDiag));
    if (otherShown) {
      await cdp.evaluate(`document.querySelector('[data-advbk-boot] [data-advbk-boot-action="cancel"]').click(); true`);
      const droppedOther = await cdp.waitFor(`!document.querySelector('[data-advbk-boot]')`, 60000);
      check('另一份恢复包取消后正常卸载', droppedOther
        && await cdp.evaluate(`(async () => !(await window.modModLoadController.listModIndexDB()).includes('other-restore.mod.zip'))()`));
    } else {
      // 已记录启动失败；清掉本轮夹具，后续独立断言仍可执行。
      await cdp.evaluate(`window.modModLoadController.removeModIndexDB('other-restore.mod.zip')`);
    }
    await writeFile(path.join(UPLOAD_DIR, 'original-mod.b64'), env.zip.toString('base64'));
    await cdp.evaluate(`(async () => {
    const response = await fetch('/download/original-mod.b64');
    if (!response.ok) throw new Error('无法重新安装测试用的正本');
    const raw = await response.text();
    return window.modModLoadController.addModIndexDB(${JSON.stringify(SELF_STORE_KEY)}, raw);
  })()`);
    await reloadPage(cdp);
    await cdp.waitFor(`window.SugarCube && document.getElementById('passages')`, 180000);
    await cdp.evaluate(RESTORE_HELPERS);
    check('另一份恢复包取消后不再弹出', await cdp.evaluate(`!document.querySelector('[data-advbk-boot]')`));

    // ---- 入口三：ModPack 包装的自恢复包（导出页勾选项）----
    // 真实触发场景是上百 MB 的大包（ModLoader ≥2.60 对大 Uint8Array 模组计算哈希时抛错），
    // e2e 直接传 modpackWrap 选项，让同一个小包走完容器的全部链路。
    const wrappedWanted = await cdp.evaluate(`(async () => ({
    saves: await window.__ab.saves(), key: localStorage.getItem('advbkFixtureKey'),
    sha: (await window.__ab.mods()).hashes['version-probe.mod.zip']?.sha ?? ''
  }))()`);
    const wrappedName = await cdp.evaluate(
      `(async () => await window.__ab.packTo('wrapped.b64', ${JSON.stringify(selected)}, { modpackWrap: true }))()`,
    );
    check('包装后包名带 -modpack 后缀且仍是 .zip', wrappedName?.endsWith('-modpack.zip'), String(wrappedName));

    const wrappedB64 = await readFile(path.join(UPLOAD_DIR, 'wrapped.b64'), 'utf8');
    const containerBytes = new Uint8Array(Buffer.from(wrappedB64, 'base64'));
    check(
      '导出的是 ModPack 容器',
      Buffer.from(containerBytes.subarray(0, 16)).toString('latin1') === 'JeremieModLoader',
      Buffer.from(containerBytes.subarray(0, 16)).toString('latin1'),
    );
    const { listModPackEntries: wList, readModPackEntry: wRead } = await loadModule('core/modpack.ts', 'e2e-modpackw');
    const wEntries = wList(containerBytes);
    check(
      '容器条目齐全',
      ['boot.json', 'advanced-backup.js', 'pack.zip'].every(name => wEntries.includes(name)),
      JSON.stringify(wEntries),
    );
    const wInner = unzipSync(wRead(containerBytes, 'pack.zip'));
    check(
      '内层是完整自恢复 zip',
      Boolean(wInner['manifest.json'] && wInner['boot.json'] && wInner['advanced-backup.js']),
      Object.keys(wInner).join(', '),
    );

    const loaderVersion = await cdp.evaluate(`String(window.modUtils?.version ?? '')`);
    const supportsModPack = loaderAtLeast(loaderVersion, 2, 60);
    if (supportsModPack === false) {
      skip('ModPack 启动、恢复和自动卸载', `ModLoader ${loaderVersion} 低于 2.60；普通 ZIP 仍执行`);
      return;
    }
    if (supportsModPack === null) {
      check('可判定加载器是否支持 ModPack', false, loaderVersion);
      return;
    }
    await cdp.evaluate(`(async () => {
    const raw = await window.__ab.download('wrapped.b64');
    localStorage.removeItem('advbkFixtureKey');
    await window.__ab.touch(0, { date: 2, data: { __abProbe: 'before-wrapped-restore' } });
    await window.modModLoadController.removeModIndexDB('version-probe.mod.zip');
    await window.modModLoadController.addModIndexDB('wrapped-pack.modpack', raw);
    return true;
  })()`);
    await reloadPage(cdp);
    const wShown = await cdp.waitFor(`document.querySelector('[data-advbk-boot]')`, 180000);
    const wDiag = await cdp.evaluate(`(() => {
    const node = document.querySelector('[data-advbk-boot]');
    return node
      ? [...node.querySelectorAll('[data-advbk-boot-action]')].map(item => item.dataset.advbkBootAction)
      : null;
  })()`);
    check(
      '容器恢复包重载后弹出恢复选择',
      wShown && Array.isArray(wDiag) && wDiag.length === 5,
      JSON.stringify(wDiag),
    );
    if (!wShown || !Array.isArray(wDiag) || !wDiag.includes('merge')) return;
    // 走完整恢复：通过真实宿主核对容器卸载。
    await cdp.evaluate(`document.querySelector('[data-advbk-boot] [data-advbk-boot-action="merge"]').click(); true`);
    const wClosed = await cdp.waitFor(`!document.querySelector('[data-advbk-boot]')`, 180000);
    const wStuck = wClosed ? '' : await cdp.evaluate(`document.querySelector('[data-advbk-boot-status]')?.textContent ?? ''`);
    check('容器恢复包恢复完成对话框关闭', wClosed, wStuck.slice(0, 300));
    const wBooted = await cdp.waitFor(`window.SugarCube && document.getElementById('passages')`, 180000);
    check('容器恢复后自动重载到可玩状态', wBooted);
    await cdp.evaluate(RESTORE_HELPERS);
    const wAfter = await cdp.evaluate(`(async () => {
    const mods = await window.modModLoadController.listModIndexDB();
    const playable = (document.getElementById('passages')?.textContent ?? '').length > 0;
    return { mods, playable, api: typeof window.AdvancedBackup, saves: await window.__ab.saves(),
      key: localStorage.getItem('advbkFixtureKey'), sha: (await window.__ab.mods()).hashes['version-probe.mod.zip']?.sha ?? '' };
  })()`);
    check('容器恢复包恢复后自动卸载', !wAfter.mods.includes('wrapped-pack.modpack'), JSON.stringify(wAfter));
    check('容器恢复后页面可正常游玩', wAfter.playable === true && wAfter.api === 'object');
    check('容器恢复后存档与详情逐项一致', wrappedWanted.saves.saves.length > 0 && JSON.stringify(wAfter.saves) === JSON.stringify(wrappedWanted.saves));
    check('容器恢复后键值与模组内容一致', wrappedWanted.key !== null && wAfter.key === wrappedWanted.key && wrappedWanted.sha !== '' && wAfter.sha === wrappedWanted.sha);
    // 保底处理：万一未卸载，这里补充删除，避免下一条检查重载时再次弹出恢复选择
    await cdp.evaluate(`(async () => {
    if ((await window.modModLoadController.listModIndexDB()).includes('wrapped-pack.modpack')) {
      await window.modModLoadController.removeModIndexDB('wrapped-pack.modpack');
    }
    return true;
  })()`);
    await reloadPage(cdp);
    await cdp.waitFor(`window.SugarCube && document.getElementById('passages')`, 180000);
    // 后面 probe93Checks 还要接着用这些 helpers：重载会清掉，必须补
    await cdp.evaluate(RESTORE_HELPERS);
    check('收尾重载后不再弹恢复选择', await cdp.evaluate(`!document.querySelector('[data-advbk-boot]')`));
  }

  async function packChecks(cdp, fixture) {
    // 包有几 MB，交给页面自己 POST 上来；CDP 只传包名
    await cdp.evaluate(RESTORE_HELPERS);
    const selected = await fullSelection(cdp);
    const started = Date.now();
    const name = await cdp.evaluate(`window.__ab.packTo('export.b64', ${JSON.stringify(selected)})`);
    const base64 = await readFile(path.join(UPLOAD_DIR, 'export.b64'), 'utf8');
    const bytes = Buffer.from(base64, 'base64');
    console.log(`  打包 ${((Date.now() - started) / 1000).toFixed(1)}s · ${(bytes.length / 1048576).toFixed(1)} MB`);

    const work = await makeTemp('advbk-pack-');
    const file = path.join(work, name);
    await writeFile(file, bytes);
    await mkdir(UPLOAD_DIR, { recursive: true });
    await writeFile(path.join(UPLOAD_DIR, 'export.zip'), bytes);
    const entries = listEntries(bytes);  const names = entries.map(entry => entry.name);
    check('导出包非空', bytes.length > 500, `${(bytes.length / 1024).toFixed(1)} KiB · ${name}`);
    check('包名带时间戳', /^AdvancedBackup-\d{8}-\d{6}\.zip$/.test(name), name);
    check('包内含 manifest 与 README', ['manifest.json', 'README.txt'].every(name => names.includes(name)), names.join(', '));
    check('包内有存档分区', names.includes('saves.json'), names.join(', '));
    check('mods/ 条目一律 STORE', entries.filter(entry => entry.name.startsWith('mods/')).every(entry => entry.method === 0));

    const files = unzipSync(new Uint8Array(bytes));
    const text = name => new TextDecoder().decode(files[name]);
    const manifest = JSON.parse(text('manifest.json'));

    const modEntries = entries.filter(entry => entry.name.startsWith('mods/'));
    check('同内容模组只写一份', modEntries.length === 1, modEntries.map(entry => entry.name).join(', '));
    check('两条模组记录共享同一个文件', manifest.mods.items.length >= 2 && new Set(manifest.mods.items.map(item => item.file)).size === 1);
    check('模组记录带 sha256 与体积', manifest.mods.items.every(item => item.sha256.length === 64 && item.bytes > 0));
    if (typeof fixture.local === 'string' || fixture.local === null) {
      console.log(`  跳过 shadow 断言：localStorage 层写入失败（${fixture.local}）`);
    } else {
      check('双层存在的模组记 shadow', manifest.mods.items.some(item => item.shadow === 'localstorage'));
    }
    check('manifest 标识正确', manifest.app === 'AdvancedBackup' && manifest.format === 3, `${manifest.app} / ${manifest.format}`);
    check('manifest 记录游戏与模组版本', Boolean(manifest.game) && Boolean(manifest.mod), `${manifest.game} / ${manifest.mod}`);
    check('manifest 分区都有对应文件', manifest.sections.every(section => files[section.file]), JSON.stringify(manifest.sections));
    check('manifest blob 都有对应文件', manifest.blobs.every(blob => files[blob.file]));
    check('分区字节数与实际文件一致', manifest.sections.every(section => files[section.file].length === section.bytes));
    check('存档分区能解析出槽位', JSON.parse(text('saves.json')).saves.length >= 1);
    const readme = text('README.txt');
    check(
      'README 提到目录与手工还原（中英都有）',
      /mods\//.test(readme) && /手工还原/.test(readme)
        && /Contents/.test(readme) && /Manual restore/.test(readme),
    );

    if (existsSync(bsdtar)) {
      // 解压而不只是列目录：CRC 与长度写错时只有解压才会报出来
      const extractDir = path.join(work, 'unpacked');
      await mkdir(extractDir, { recursive: true });
      const extracted = spawnSync(bsdtar, ['-xf', file, '-C', extractDir], { encoding: 'utf8' });
      const unpacked = existsSync(path.join(extractDir, 'manifest.json'))
        && existsSync(path.join(extractDir, 'README.txt'));
      check('第三方工具能完整解出包', extracted.status === 0 && unpacked, (extracted.stderr ?? '').slice(0, 160));
    } else {
      skip('第三方工具能完整解出包', '可用 AB_BSDTAR 指定 bsdtar');
    }

    // 无头环境里保存选择器会直接抛 AbortError，这里关掉它走下载回退
    await cdp.evaluate(`(() => {
    Object.defineProperty(window, 'showSaveFilePicker', { value: undefined, configurable: true });
    return typeof window.showSaveFilePicker;
  })()`);
    await cdp.evaluate(`document.querySelector('button[data-advbk-export]').click(); true`);
    const exported = await cdp.waitFor(
      `/(已请求下载|Download requested:)/.test(document.querySelector('.advbk-toast')?.textContent ?? '')`,
      60000,
    );
    const status = await cdp.evaluate(`document.querySelector('.advbk-toast')?.textContent ?? ''`);
    check('面板导出回退只报告已请求下载', exported, status);
  }

  /**
   * 无法无损编码的值：导出先问一次，确认跳过后才继续。
   *
   * 用 CryptoKey 造这个值——IDB 接受它，本模组按设计不做有限支持；函数与 Symbol 写不进 IDB，
   * 在真实环境里造不出来。
   */
  async function exportSkipChecks(cdp) {
    const seeded = await cdp.evaluate(`(async () => {
    const key = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt']);
    const db = await new Promise((resolve, reject) => {
      const request = indexedDB.open('advbkE2EUnsupported', 1);
      request.onupgradeneeded = () => request.result.createObjectStore('items', { keyPath: 'id' });
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    await new Promise((resolve, reject) => {
      const transaction = db.transaction('items', 'readwrite');
      transaction.objectStore('items').put({ id: 1, key });
      transaction.oncomplete = resolve;
      transaction.onerror = () => reject(transaction.error);
    });
    db.close();
    return key.type;
  })()`);
    check('造出 IDB 能存、备份无法无损编码的记录', seeded === 'secret', String(seeded));

    await rescan(cdp);
    // 只勾这一个库：「模组」档先清掉存档与整库，再单独勾它
    await cdp.evaluate(`document.querySelector('[data-advbk-pane="export"] [data-advbk-preset="mods"]').click(); true`);
    const picked = await cdp.evaluate(`(() => {
    const row = document.querySelector('[data-advbk-pane="export"] .advbk-row[data-addr="idb:advbkE2EUnsupported"]');
    const box = row?.querySelector('input[data-advbk-leaf]');
    if (!box) return false;
    if (!box.checked) box.click();
    return box.checked;
  })()`);
    check('该库能单独选中', picked, String(picked));

    await cdp.evaluate(`document.querySelector('button[data-advbk-export]').click(); true`);
    const asked = await cdp.waitFor(`document.querySelector('[data-advbk-answer="skip"]')`, 20000);
    const body = await cdp.evaluate(`(() => {
    const button = document.querySelector('[data-advbk-answer="skip"]');
    return (button?.closest('#ui-dialog-body') ?? button?.parentElement?.parentElement)?.textContent ?? '';
  })()`);
    check('导出遇到无法无损编码的值先询问', asked, body.slice(0, 80));
    check('询问写明类型与位置', /CryptoKey/.test(body) && /advbkE2EUnsupported/.test(body), body.slice(0, 160));

    await cdp.evaluate(`document.querySelector('[data-advbk-answer="skip"]').click(); true`);
    const done = await cdp.waitFor(
      `/(已请求下载|Download requested:)/.test(document.querySelector('.advbk-toast')?.textContent ?? '')`,
      120000,
    );
    const toast = await cdp.evaluate(`document.querySelector('.advbk-toast')?.textContent ?? ''`);
    check('确认跳过后导出完成', done, toast);

    // 收尾：删掉探针库并重扫，后面的用例看不到它
    await cdp.evaluate(`new Promise(resolve => {
    const request = indexedDB.deleteDatabase('advbkE2EUnsupported');
    request.onsuccess = resolve;
    request.onerror = resolve;
    request.onblocked = resolve;
  })`);
    await rescan(cdp);
    const gone = await cdp.evaluate(`!document.querySelector('[data-advbk-pane="export"] .advbk-row[data-addr="idb:advbkE2EUnsupported"]')`);
    check('探针库已删除', gone === true, String(gone));
  }

  /**
   * ZSTD 档：包内 method 93、第三方工具能解，恢复后数据一字不差。
   * 走的是真导出 → 真导入，不拿函数自证。
   */
  async function zstdChecks(cdp) {
    // 面板：压缩是平铺单选三档；预处理已按实测下掉
    const options = await cdp.evaluate(`(() => {
    const pane = document.querySelector('[data-advbk-pane="export"]');
    return {
      compression: [...pane.querySelectorAll('[data-advbk-compression]')].map(node => node.dataset.advbkCompression),
      preprocess: !!pane.querySelector('[data-advbk-preprocess]'),
      select: !!pane.querySelector('select[data-advbk-compression]'),
    };
  })()`);
    check('压缩是三档平铺单选', JSON.stringify(options.compression) === '["zstd","standard","none"]', options.compression.join(','));
    check('压缩不再是下拉框', !options.select);
    check('没有预处理开关', !options.preprocess);

    // 造一张真图片进存档：dataURL 拆进打包块（去重 + 单独一条压缩流），恢复时按偏移拼回来
    const seeded = await cdp.evaluate(`(async () => {
    const raw = new Uint8Array(4096);
    for (let index = 0; index < raw.length; index++) raw[index] = (index * 37) & 0xff;
    const url = 'data:image/png;base64,' + btoa(String.fromCharCode(...raw));
    await window.__ab.touch(0, { data: { __abImage: url } });
    return url.length;
  })()`);
    check('存档里种进一张 dataURL', seeded > 4096, `${seeded} 字符`);

    const before = await cdp.evaluate('window.__ab.saves()');

    // 偏好直接写存储：导出走 readPrefs，与点按钮等价
    await cdp.evaluate(`localStorage.setItem('AdvancedBackup:settings', JSON.stringify({
    compression: 'zstd', skipCompressed: true, restoreMode: 'merge', autoSnapshot: false,
  })); true`);
    await rescan(cdp);
    const selected = await fullSelection(cdp);
    await cdp.evaluate(`window.__ab.packTo('zstd.b64', ${JSON.stringify(selected)})`);

    const bytes = Buffer.from(await readFile(path.join(UPLOAD_DIR, 'zstd.b64'), 'utf8'), 'base64');
    const entries = listEntries(bytes);
    const zstdEntries = entries.filter(entry => entry.method === 93);

    if (existsSync(bsdtar)) {
      const work = await makeTemp('advbk-zstd-');
      const file = path.join(work, 'zstd.zip');
      await writeFile(file, bytes);
      const extracted = spawnSync(bsdtar, ['-xf', file, '-C', work], { encoding: 'utf8' });
      const unpacked = existsSync(path.join(work, 'manifest.json')) && existsSync(path.join(work, 'saves.json'));
      check('第三方工具能解出 ZSTD 包', extracted.status === 0 && unpacked, (extracted.stderr ?? '').slice(0, 160));
    } else {
      skip('第三方工具能解出 ZSTD 包', '可用 AB_BSDTAR 指定 bsdtar');
    }
    const entryText = name => {
      const entry = entries.find(item => item.name === name);
      const raw = readEntry(bytes, entry);
      return Buffer.from(entry.method === 93 ? zstdDecompressSync(raw) : raw).toString('utf8');
    };
    const manifest = JSON.parse(entryText('manifest.json'));
    const savesText = entryText('saves.json');

    check('manifest 记录 ZSTD 档', manifest.options.compression === 'zstd', manifest.options.compression);
    check('manifest 不再记录预处理', manifest.options.preprocess === undefined, String(manifest.options.preprocess));
    check('包内有 method 93 条目', zstdEntries.length > 0, `${zstdEntries.length} / ${entries.length}`);
    check('mods/ 仍是 STORE', entries.filter(entry => entry.name.startsWith('mods/')).every(entry => entry.method === 0));
    check(
      'dataURL 拆进打包块',
      savesText.includes('"$ab:range"') && entries.some(entry => entry.name === 'data/images.bin'),
      `${savesText.includes('"$ab:range"')} / ${entries.some(entry => entry.name === 'data/images.bin')}`,
    );
    console.log(`  ZSTD 包 ${(bytes.length / 1024).toFixed(1)} KiB · ${zstdEntries.length} 个 method 93 条目`);

    // 清空后从 ZSTD 包恢复，存档内容要与导出前一致
    await cdp.evaluate('window.__ab.wipe([])');
    const restored = await runImport(cdp, 'zstd.b64', 'merge');
    check('ZSTD 包恢复没有失败项', restored.failed === 0, (restored.failures ?? []).join(' | '));
    check('ZSTD 包恢复写入了条目', restored.applied >= 2, JSON.stringify({ applied: restored.applied, skipped: restored.skipped }));

    const after = await cdp.evaluate('window.__ab.saves()');
    check(
      'ZSTD 包恢复后存档一字不差',
      JSON.stringify(before.saves) === JSON.stringify(after.saves),
      diffLines(before.saves, after.saves, '槽'),
    );

    // 收尾：偏好改回标准档，后面的快照与导出不受影响
    await cdp.evaluate(`localStorage.setItem('AdvancedBackup:settings', JSON.stringify({
    compression: 'standard', skipCompressed: true, restoreMode: 'merge', autoSnapshot: true,
  })); true`);
    await rescan(cdp);
  }

  /**
   * 覆盖与干净恢复：前者整项覆盖、本机多出来的留着；后者再按分类镜像删掉。
   * 复用上一步的包（slot 0 + 两个 probe 模组 + dolFeats），本机再种出独有数据。
   */

  return { probe93Checks, packMappingChecks, selfRestoreChecks, packChecks, exportSkipChecks, zstdChecks };
}
