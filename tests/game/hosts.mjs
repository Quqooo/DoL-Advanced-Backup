import { readFile } from 'node:fs/promises';
import path from 'node:path';

export const gamesRoot = path.resolve(import.meta.dirname, '../../../games');
export const defaultVersion = '0.5.12.13';

export async function gameHosts(root) {
  const file = path.join(root, 'manifest.json');
  const manifest = JSON.parse(await readFile(file, 'utf8').catch(error => {
    throw new Error(`无法读取宿主清单 ${file}。用 --root 或 AB_GAME_ROOT 指定 games 目录。`, { cause: error });
  }));
  if (manifest.schema !== 3 || !Array.isArray(manifest.entries)) throw new Error(`不支持的宿主清单 ${file}`);
  return manifest.entries.filter(entry => entry.loader && entry.files.some(file => file.role === 'game')).map(entry => {
    const directory = path.resolve(root, entry.path);
    const game = entry.files.find(file => file.role === 'game');
    const imagePack = entry.files.find(file => file.role === 'imagePack');
    return {
      id: entry.id,
      version: entry.gameVersion,
      official: entry.dist === 'official' || (entry.dist === 'chs' && !entry.bodyTranslated),
      html: path.join(directory, game.name),
      images: entry.imagePackStrategy === 'same-dir' ? path.join(directory, 'img') : undefined,
      imagePack: imagePack ? path.join(directory, imagePack.name) : undefined,
    };
  });
}

export function defaultHosts(hosts) {
  const byVersion = new Map();
  for (const host of hosts) {
    if (host.official && (!byVersion.has(host.version) || host.id.endsWith('-official'))) byVersion.set(host.version, host);
  }
  return byVersion;
}
