import {
  IMAGE_FILELIST_DB,
  IMAGE_ORDER_DB,
  IMAGE_ORDER_KEY,
  IMAGE_ORDER_STORE,
  IMAGE_STORE_DB,
  MOD_DB,
  MOD_HIDDEN_KEY,
  MOD_KEY_PREFIX_BASE,
  MOD_LIST_KEY,
  MOD_LOCAL_LIST_KEY,
  MOD_LOCAL_PREFIX_BASE,
} from '../core/constants';
import type { ImagePackDbNames } from '../core/group';

/**
 * 加载器把数据放在哪：库名、仓库名、键名都可能被 `loaderKeyConfig` 改掉。
 *
 * 这一层只问运行时对象「现在用的是哪一套」，不读写任何数据；数据操作在 `mods.ts`。
 */
export interface ModKeys {
  db: string;
  store: string;
  /** 包键前缀，含冒号 */
  prefix: string;
  list: string;
  hidden: string;
  readonlyList?: string;
  localList: string;
  localPrefix: string;
}

/**
 * 加载器实例挂在自己的 `ModLoader` 上（`modUtils.getModLoader()` / `pSC2DataManager.getModLoader()`），
 * 不在 `modModLoadController` 上——控制器只有增删查与列表接口。
 *
 * 三条路径只执行一次：`modKeys()` 需要查询两个加载器，逐个查询会把同一串调用执行两次。
 */
function loaderCandidates(): unknown[] {
  const w = typeof window === 'undefined' ? null : (window as any);
  if (!w) return [];
  const out: unknown[] = [];
  for (const owner of [w.modUtils, w.modUtils?.pSC2DataManager, w.modSC2DataManager]) {
    try {
      const loader = owner?.getModLoader?.();
      if (loader && !out.includes(loader)) out.push(loader);
    } catch {
      /* 此入口失效不代表其他入口不可用。 */
    }
  }
  return out;
}

function loaderCtor(
  candidates: readonly unknown[],
  name: 'getIndexDBLoader' | 'getLocalStorageLoader',
): Record<string, unknown> | null {
  for (const loader of candidates) {
    const get = (loader as any)?.[name];
    if (typeof get !== 'function') continue;
    try {
      const ctor = get.call(loader)?.constructor;
      if (ctor) return ctor as Record<string, unknown>;
    } catch {
      /* 换下一条路 */
    }
  }
  return null;
}

function pick(source: Record<string, unknown> | null, key: string, fallback: string): string {
  const value = source?.[key];
  return typeof value === 'string' && value !== '' ? value : fallback;
}

interface ChunkedModLoader {
  K: Record<string, unknown>;
  getModData(name: string): Promise<unknown>;
  getModMetadata?(name: string): Promise<unknown>;
  loadReadonlyModList(): Promise<unknown>;
}

function chunked(idb: Record<string, unknown> | null): ChunkedModLoader | undefined {
  if (idb?.K && typeof idb.K === 'object'
    && typeof idb.getModData === 'function' && typeof idb.loadReadonlyModList === 'function') {
    return idb as unknown as ChunkedModLoader;
  }
}

export function chunkedModLoader(): ChunkedModLoader | undefined {
  return chunked(loaderCtor(loaderCandidates(), 'getIndexDBLoader'));
}

/**
 * 生效中的键名。2.21 起 `loaderKeyConfig` 可在初始化时经页面钩子改名，
 * `IndexDBLoader.init()` / `LocalStorageLoader.init()` 会把解析结果写回类的静态字段，
 * 所以问加载器实例的 `constructor` 就知道现在用的是哪一套；拿不到就退回默认名。
 *
 * 直接读 `window` 而不引 `host/modloader`：store 层本来就贴着平台（`localStorage` / `indexedDB`），
 * 为四个字符串把宿主层拉进来会破坏「host 与 store 互不引用」。
 */
export function modKeys(): ModKeys {
  const candidates = loaderCandidates();
  const idb = loaderCtor(candidates, 'getIndexDBLoader');
  const local = loaderCtor(candidates, 'getLocalStorageLoader');
  const layout = chunked(idb)?.K;
  const readonlyList = pick(layout ?? null, 'readonly', '');
  return {
    db: pick(layout ?? idb, 'dbName', MOD_DB),
    store: pick(layout ?? idb, 'storeName', MOD_DB),
    prefix: `${pick(layout ?? idb, layout ? 'prefix' : 'modDataIndexDBZipPrefix', MOD_KEY_PREFIX_BASE)}:`,
    list: pick(layout ?? idb, layout ? 'list' : 'modDataIndexDBZipList', MOD_LIST_KEY),
    hidden: pick(layout ?? idb, layout ? 'hidden' : 'modDataIndexDBZipListHidden', MOD_HIDDEN_KEY),
    ...(readonlyList ? { readonlyList } : {}),
    localList: pick(local, 'modDataLocalStorageZipList', MOD_LOCAL_LIST_KEY),
    localPrefix: `${pick(local, 'modDataLocalStorageZipPrefix', MOD_LOCAL_PREFIX_BASE)}:`,
  };
}

/** 整库操作不能把未识别的加载器库当作普通库。 */
export function confirmedModDb(): string | null {
  const idb = loaderCtor(loaderCandidates(), 'getIndexDBLoader');
  const name = (chunked(idb)?.K ?? idb)?.dbName;
  if (typeof name === 'string' && name !== '') return name;
  // 只有明确的改名或已知不支持改名的加载器才能证明真实目标。
  const configured = keyOf(MOD_DB, keyConfigs());
  if (configured !== MOD_DB) return configured;
  if (typeof document === 'undefined') return MOD_DB;
  const version = /^v?2\.(\d+)(?:\.|$)/.exec(String((window as any).modUtils?.version ?? ''));
  return version && Number(version[1]) < 21 ? MOD_DB : null;
}

/** 只有 localStorage 层用得上，采集器拼认领地址时要它与实际键名一致 */
export function localModKeys(): { list: string; prefix: string } {
  const keys = modKeys();
  return { list: keys.localList, prefix: keys.localPrefix };
}

/**
 * `loaderKeyConfig` 的一份别名。加载器实例上有它，`modUtils` 上偶尔也有；
 * 两处都问一遍，拿不到就按原名返回。
 */
function keyConfigs(): any[] {
  const out: any[] = [];
  const api = typeof window === 'undefined' ? null : (window as any);
  if (api?.modUtils?.loaderKeyConfig) out.push(api.modUtils.loaderKeyConfig);
  for (const loader of loaderCandidates()) {
    for (const getter of ['getIndexDBLoader', 'getLocalStorageLoader'] as const) {
      try {
        const config = (loader as any)?.[getter]?.()?.loaderKeyConfig;
        if (config && !out.includes(config)) out.push(config);
      } catch {
        /* 老版本接口不齐，换下一条 */
      }
    }
  }
  return out;
}

function keyOf(name: string, configs: ReturnType<typeof keyConfigs>): string {
  for (const config of configs) {
    const get = config?.getLoaderKey;
    if (typeof get !== 'function') continue;
    try {
      const value = get.call(config, name);
      if (typeof value === 'string' && value !== '') return value;
    } catch {
      /* 换下一条 */
    }
  }
  return name;
}

/** 一个默认名在当前宿主上的实际名字：`getLoaderKey` 只认注册过的键，其余原样返回 */
export function loaderKeyOf(name: string): string {
  return keyOf(name, keyConfigs());
}

function imageDbs(configs: ReturnType<typeof keyConfigs>): ImagePackDbNames {
  return {
    order: keyOf(IMAGE_ORDER_DB, configs),
    fileList: keyOf(IMAGE_FILELIST_DB, configs),
    imageStore: keyOf(IMAGE_STORE_DB, configs),
  };
}

/** 图像包（BeautySelectorAddon）的三个库名：与模组键一样可能被宿主改名。 */
export function imagePackKeys(): ImagePackDbNames {
  return imageDbs(keyConfigs());
}

export interface ImagePackLayout extends ImagePackDbNames {
  readonly orderStore: string;
  readonly orderKey: string;
}

export function imagePackLayout(): ImagePackLayout {
  const configs = keyConfigs();
  const names = imageDbs(configs);
  return {
    ...names,
    orderStore: IMAGE_ORDER_STORE === IMAGE_ORDER_DB ? names.order : keyOf(IMAGE_ORDER_STORE, configs),
    orderKey: keyOf(IMAGE_ORDER_KEY, configs),
  };
}
