import { writeDatabase } from '../../src/store/idb/dump.ts';
export { writeDatabase };
export { writeModList } from '../../src/store/mods.ts';

function requestResult(request) {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

// 用浏览器 API 独立建立本机状态，避免恢复函数同时承担准备和待测行为。
export async function seedDatabase({ name, version, stores }) {
  const open = indexedDB.open(name, version);
  open.onupgradeneeded = () => {
    for (const { name: storeName, keyPath, records } of stores) {
      const store = open.result.createObjectStore(storeName, { keyPath });
      for (const { key, value } of records) {
        if (keyPath === null) store.put(value, key);
        else store.put(value);
      }
    }
  };
  const database = await requestResult(open);
  database.close();
}

export async function overwriteDatabase(dump) {
  try {
    return { outcome: await writeDatabase(dump, { recreate: true }) };
  } catch (error) {
    return { error: error.id ?? error.name };
  }
}

export async function databaseState(name) {
  const listed = (await indexedDB.databases()).some(database => database.name === name);
  if (!listed) return null;

  const database = await requestResult(indexedDB.open(name));
  try {
    const names = [...database.objectStoreNames];
    if (names.length === 0) return { version: database.version, stores: [] };
    const transaction = database.transaction(names, 'readonly');
    const stores = await Promise.all(names.map(async name => {
      const store = transaction.objectStore(name);
      const indexes = [...store.indexNames].map(name => {
        const index = store.index(name);
        return { name, keyPath: index.keyPath, unique: index.unique, multiEntry: index.multiEntry };
      });
      const [keys, values] = await Promise.all([
        requestResult(store.getAllKeys()),
        requestResult(store.getAll()),
      ]);
      return { name, keyPath: store.keyPath, indexes, keys, values };
    }));
    return { version: database.version, stores };
  } finally {
    database.close();
  }
}
export { applyPlan } from '../../src/restore/apply/index.ts';
export { useGameDb } from '../../src/store/db-identity.ts';
