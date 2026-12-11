import { createReadStream, createWriteStream } from 'node:fs';
import { access, readFile, stat } from 'node:fs/promises';
import { createServer } from 'node:http';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { strFromU8, unzipSync } from 'fflate';
import { chromium } from 'playwright';
import { defaultHosts, defaultVersion, gameHosts, gamesRoot } from './hosts.mjs';

const root = path.resolve(import.meta.dirname, '../..');
const modMarker = 'window.modDataValueZipList = [';
const thaliaLoader = /<script\b[^>]*\bsrc="\.\/thalia-before-sc2\.js"[^>]*>/;
const imageTypes = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
  '.gif': 'image/gif', '.webp': 'image/webp', '.svg': 'image/svg+xml' };

async function gameInputs(head) {
  const { version } = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8'));
  const defaults = process.env.AB_GAME_HTML ? null
    : defaultHosts(await gameHosts(path.resolve(process.env.AB_GAME_ROOT || gamesRoot))).get(defaultVersion);
  if (!process.env.AB_GAME_HTML && !defaults) throw new Error(`宿主清单缺少默认版本 ${defaultVersion}`);
  const host = path.resolve(process.env.AB_GAME_HTML || defaults.html);
  const mod = path.resolve(process.env.AB_MOD_ZIP || path.join(root, 'dist', `AdvancedBackup-v${version}.mod.zip`));
  const imageMod = process.env.AB_GAME_IMAGE_PACK || (process.env.AB_GAME_IMAGES ? undefined : defaults?.imagePack);
  const images = !imageMod ? path.resolve(process.env.AB_GAME_IMAGES || defaults?.images || path.join(path.dirname(host), 'img')) : null;
  await access(host).catch(error => {
    throw new Error(`找不到游戏构建 ${host}。用 AB_GAME_HTML 指定已集成 ModLoader 的游戏 HTML。`, { cause: error });
  });
  if (images) await access(images).catch(error => {
    throw new Error(`找不到游戏图片目录 ${images}。用 AB_GAME_IMAGES 指定同一构建的图片目录。`, { cause: error });
  });
  const [html, zip, fixture, imagePack] = await Promise.all([
    readFile(host, 'utf8'),
    readFile(mod).catch(error => {
      throw new Error(`找不到模组包 ${mod}。先运行 npm run pack 或设置 AB_MOD_ZIP。`, { cause: error });
    }),
    readFile(new URL('./storage.fixture.mjs', import.meta.url)),
    imageMod ? readFile(path.resolve(imageMod)).catch(error => {
      throw new Error(`无法读取宿主图片包 ${imageMod}`, { cause: error });
    }) : null,
  ]);
  const splitThalia = !html.includes(modMarker) && thaliaLoader.test(html);
  if (!html.includes(modMarker) && !splitThalia) throw new Error(`找不到 ModLoader 注入位置 ${host}`);
  const assets = new Map();
  if (splitThalia) {
    for (const [, file] of html.matchAll(/\b(?:src|href)="\.\/(thalia-[\w.-]+\.(?:js|css))"/g)) {
      assets.set('/' + file, path.join(path.dirname(host), file));
    }
  }
  const boot = unzipSync(zip, { filter: file => file.name === 'boot.json' })['boot.json'];
  if (!boot) throw new Error(`模组包缺少 boot.json ${mod}`);
  const metadata = JSON.parse(strFromU8(boot));
  if (metadata.name !== 'AdvancedBackup' || typeof metadata.version !== 'string') {
    throw new Error(`请选择高级备份模组 ZIP ${mod}`);
  }
  // Thalia 的内置清单由外置片段解码。插在解码之后，才能保留原有模组。
  const game = splitThalia ? html.replace(thaliaLoader,
    loader => `<script>${modMarker}...window.modDataValueZipList];</script>${loader}`) : html;
  const configured = head ? game.replace('</head>', () => `${head}</head>`) : game;
  const bare = imagePack
    ? configured.replace(modMarker, () => `${modMarker}"${imagePack.toString('base64')}",`) : configured;
  const injected = bare.replace(modMarker, () => `${modMarker}"${zip.toString('base64')}",`);
  return { html: injected, bare, images, fixture, zip, assets, splitThalia, version: metadata.version };
}

function serve(inputs, transfers) {
  const { images, fixture } = inputs;
  return createServer(async (request, response) => {
    try {
      const url = decodeURIComponent(new URL(request.url, 'http://127.0.0.1').pathname);
      if (url === '/game.html') {
        response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }).end(inputs.html);
        return;
      }
      if (url === '/modList.json') {
        response.writeHead(200, { 'Content-Type': 'application/json' }).end('[]');
        return;
      }
      if (url === '/fixture.mjs') {
        response.writeHead(200, { 'Content-Type': 'text/javascript; charset=utf-8' }).end(fixture);
        return;
      }
      const asset = inputs.assets.get(url);
      if (asset) {
        await access(asset);
        response.writeHead(200, {
          'Content-Type': asset.endsWith('.js') ? 'text/javascript' : 'text/css',
          'Cache-Control': 'public, max-age=3600',
        });
        await pipeline(createReadStream(asset), response);
        return;
      }
      const transfer = transfers && /^\/(upload|download)\/([\w.-]+)$/.exec(url);
      if (transfer && !['.', '..'].includes(transfer[2])) {
        const file = path.join(transfers, transfer[2]);
        if (transfer[1] === 'upload' && request.method === 'POST') {
          const output = createWriteStream(file);
          await pipeline(request, output);
          response.writeHead(200, { 'Content-Type': 'text/plain' }).end(String(output.bytesWritten));
          return;
        }
        if (transfer[1] === 'download' && request.method === 'GET' && (await stat(file).catch(() => null))?.isFile()) {
          response.writeHead(200, { 'Content-Type': 'application/octet-stream' });
          await pipeline(createReadStream(file), response);
          return;
        }
      }
      if (images && url.startsWith('/img/')) {
        const file = path.resolve(images, url.slice(5));
        const relative = path.relative(images, file);
        if (relative && !path.isAbsolute(relative) && !relative.split(path.sep).includes('..')
          && (await stat(file).catch(() => null))?.isFile()) {
          response.writeHead(200, { 'Content-Type': imageTypes[path.extname(file)] ?? 'application/octet-stream' });
          await pipeline(createReadStream(file), response);
          return;
        }
      }
      response.writeHead(404).end();
    } catch {
      if (response.headersSent) response.destroy();
      else response.writeHead(500).end();
    }
  });
}

export async function startGame(t, workDir, { head, transfers, regression = false, onPage, launchArgs } = {}) {
  const inputs = await gameInputs(head);
  const server = serve(inputs, transfers);
  t.after(() => new Promise((resolve, reject) => {
    if (!server.listening) return resolve();
    server.close(error => error ? reject(error) : resolve());
    server.closeAllConnections();
  }));
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });

  const browser = await chromium.launch({
    channel: process.env.ADVBK_CHROMIUM_CHANNEL || undefined, downloadsPath: workDir, args: launchArgs,
  });
  t.after(() => browser.close());
  const context = await browser.newContext({ acceptDownloads: true });
  await context.addInitScript(({ regression, splitThalia }) => {
    localStorage.setItem('verifiedAge', 'true');
    if (splitThalia) localStorage.setItem('maplebirchFrameworkNotice', 'true');
    if (!sessionStorage.getItem('ab-test-lang')) {
      sessionStorage.setItem('ab-test-lang', '1');
      const key = 'AdvancedBackup:settings';
      const prefs = JSON.parse(localStorage.getItem(key) || '{}');
      sessionStorage.setItem('ab-test-lang-default', prefs.lang ?? 'auto');
      localStorage.setItem(key, JSON.stringify({ ...prefs, lang: 'zh', ...(regression ? {} : { selfRestore: false }) }));
    }
    // 无头会话使用实际下载，避免系统文件选择器阻塞测试。
    if (!regression) Object.defineProperty(window, 'showSaveFilePicker', { value: undefined, configurable: true });
  }, { regression, splitThalia: inputs.splitThalia });
  const page = await context.newPage();
  page.setDefaultTimeout(30_000);
  const errors = [];
  page.on('pageerror', error => {
    if (errors.length < 20) errors.push(error.message);
  });
  await onPage?.(page, context);
  const origin = `http://127.0.0.1:${server.address().port}`;
  try {
    await page.goto(`${origin}/game.html`, { waitUntil: 'domcontentloaded', timeout: 120_000 });
    await page.waitForFunction(() => window.AdvancedBackup && window.SugarCube?.State
      && document.getElementById('passages') && window.idb?.dbName && window.modModLoadController, null, { timeout: 180_000 });
  } catch (error) {
    throw new Error(`游戏未就绪。导航或就绪检查错误 ${error.message}。页面异常 ${errors.join(' | ') || '无'}`, { cause: error });
  }
  return {
    page,
    version: inputs.version,
    errors,
    zip: inputs.zip,
    withAge: inputs.bare,
    setHtml: html => { inputs.html = html; },
  };
}
