// 加载器的键名解析：默认名回退，宿主改过名（loaderKeyConfig）时按加载器类的静态字段
import { load, eq } from '../support/unit.mjs';

const { modKeys, localModKeys, loaderKeyOf, imagePackKeys } = await load('store/modkeys.ts', 'modkeys');

// 没有控制器（Node 里连 window 都没有）时用默认名
eq('没有控制器时用默认名', localModKeys(), {
  list: 'modDataLocalStorageZipList',
  prefix: 'modDataLocalStorageZip:',
});
eq('没有宿主时库名原样返回', loaderKeyOf('BeautySelectorAddon'), 'BeautySelectorAddon');
eq('图像包三个库名回落默认', Object.values(imagePackKeys()), [
  'BeautySelectorAddon',
  'BeautySelectorAddon_dbNameCacheFileList',
  'BeautySelectorAddon_dbNameImageStore',
]);

const loader = (idb, local) => ({
  getIndexDBLoader: () => ({ constructor: idb }),
  getLocalStorageLoader: () => ({ constructor: local }),
});

globalThis.window = {
  modUtils: {
    getModLoader: () =>
      loader(
        {
          dbName: 'CustomDB',
          storeName: 'CustomStore',
          modDataIndexDBZipPrefix: 'customZip',
          modDataIndexDBZipList: 'customList',
          modDataIndexDBZipListHidden: 'customHidden',
        },
        {
          modDataLocalStorageZipList: 'customLocalList',
          modDataLocalStorageZipPrefix: 'customLocalZip',
        },
      ),
  },
};
eq('键名跟着加载器走', modKeys(), {
  db: 'CustomDB',
  store: 'CustomStore',
  prefix: 'customZip:',
  list: 'customList',
  hidden: 'customHidden',
  localList: 'customLocalList',
  localPrefix: 'customLocalZip:',
});

// 图像包三个库名也过同一套配置：注册过改名的模组不会掉进「其他」
globalThis.window.modUtils.loaderKeyConfig = { getLoaderKey: name => `custom_${name}` };
eq('loaderKeyConfig 改写图像包库名', Object.values(imagePackKeys()), [
  'custom_BeautySelectorAddon',
  'custom_BeautySelectorAddon_dbNameCacheFileList',
  'custom_BeautySelectorAddon_dbNameImageStore',
]);
delete globalThis.window.modUtils.loaderKeyConfig;

// 静态字段缺项或为空时逐项回落到默认名
globalThis.window.modUtils.getModLoader = () => loader({ dbName: '', storeName: 'S' }, {});
const partial = modKeys();
eq('缺项回落到默认名', [partial.db, partial.store, partial.prefix, partial.list], [
  'ModLoader_IndexDBLoader',
  'S',
  'modDataIndexDBZip:',
  'modDataIndexDBZipList',
]);

// 老版本没有 modUtils.getModLoader 时走 pSC2DataManager
delete globalThis.window.modUtils.getModLoader;
globalThis.window.modUtils.pSC2DataManager = {
  getModLoader: () => loader({ dbName: 'FallbackDB' }, {}),
};
eq('退到 pSC2DataManager 取加载器', modKeys().db, 'FallbackDB');

// 加载器构造抛错时不应让采集失败：取不到就使用默认名
globalThis.window.modUtils.pSC2DataManager.getModLoader = () => ({
  getIndexDBLoader: () => {
    throw new Error('boom');
  },
});
eq('探针抛错回落到默认名', modKeys().db, 'ModLoader_IndexDBLoader');
