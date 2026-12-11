const modFile = 'advbk-round-trip.mod.zip';
const probeDb = 'advbk-round-trip';
const probeStore = 'records';
const key = 'advbkRoundTrip';
const slots = [0, 1];

function requestResult(request) {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function transact(name, stores, mode, run) {
  const db = await requestResult(indexedDB.open(name));
  try {
    const tx = db.transaction(stores, mode);
    const done = new Promise((resolve, reject) => {
      tx.oncomplete = resolve;
      tx.onabort = () => reject(tx.error);
    });
    const [value] = await Promise.all([run(tx), done]);
    return value;
  } finally {
    db.close();
  }
}

async function readRecords(name, stores, keys) {
  return transact(name, stores, 'readonly', tx => Promise.all(stores.map(store => {
    const records = tx.objectStore(store);
    return keys ? Promise.all(keys.map(key => requestResult(records.get(key)))) : requestResult(records.getAll());
  })));
}

async function digest(value) {
  if (value === undefined) return null;
  const bytes = typeof value === 'string' ? Uint8Array.from(atob(value), char => char.charCodeAt(0)) : value;
  const hash = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, '0')).join('');
}

function modLayout() {
  const loader = window.modUtils.getModLoader().getIndexDBLoader().constructor;
  if (typeof loader.getModData === 'function' && loader.K) {
    return { read: () => loader.getModData(modFile) };
  }
  return {
    async read() {
      const [[value]] = await readRecords(loader.dbName, [loader.storeName], [`${loader.modDataIndexDBZipPrefix}:${modFile}`]);
      return value;
    },
  };
}

export async function seed(modBase64) {
  await window.idb.saveState(0, 'Advanced Backup E2E auto');
  await window.idb.saveState(1, 'Advanced Backup E2E manual');
  await window.modModLoadController.addModIndexDB(modFile, modBase64);
  await window.modModLoadController.addModLocalStorage(modFile, modBase64);
  localStorage.setItem(key, 'local storage fixture');
  sessionStorage.setItem(key, 'session storage fixture');
  const open = indexedDB.open(probeDb, 2);
  open.onupgradeneeded = () => {
    const store = open.result.createObjectStore(probeStore, { keyPath: ['group', 'id'] });
    store.createIndex('by-label', 'label', { unique: true });
    store.put({ group: 'test', id: 1, label: 'first' });
    store.put({ group: 'test', id: 2, label: 'second' });
  };
  (await requestResult(open)).close();
}

export async function capture() {
  const [saves, details] = await readRecords(window.idb.dbName, ['saves', 'details'], slots);
  const modValue = await modLayout().read();
  const meta = (await indexedDB.databases()).find(entry => entry.name === probeDb);
  const db = meta ? await transact(probeDb, [probeStore], 'readonly', async tx => {
    const store = tx.objectStore(probeStore);
    const index = store.index('by-label');
    const rows = await requestResult(index.getAll());
    return { version: meta.version, keyPath: store.keyPath, unique: index.unique, rows };
  }) : null;
  return {
    // 存档是游戏创建的记录。用 JSON 对照，以统一包格式对 undefined 成员的表示。
    saves: JSON.parse(JSON.stringify(saves)),
    details: JSON.parse(JSON.stringify(details)),
    mod: await digest(modValue),
    idbMod: (await window.modModLoadController.listModIndexDB()).includes(modFile),
    localMod: (await window.modModLoadController.listModLocalStorage()).includes(modFile),
    local: localStorage.getItem(key),
    session: sessionStorage.getItem(key),
    db,
  };
}

export async function clear() {
  await transact(window.idb.dbName, ['saves', 'details'], 'readwrite', tx => {
    for (const store of tx.objectStoreNames) {
      for (const slot of slots) tx.objectStore(store).delete(slot);
    }
  });
  await window.modModLoadController.removeModIndexDB(modFile);
  await window.modModLoadController.removeModLocalStorage(modFile);
  localStorage.removeItem(key);
  sessionStorage.removeItem(key);
  await requestResult(indexedDB.deleteDatabase(probeDb));
}

export async function addLocalOnly() {
  await window.idb.saveState(3, 'Advanced Backup E2E local only');
  localStorage.setItem('advbkRoundTripLocalOnly', 'keep local data');
}

export async function localOnly() {
  const [[save], [details]] = await readRecords(window.idb.dbName, ['saves', 'details'], [3]);
  return { save: Boolean(save), details: Boolean(details), key: localStorage.getItem('advbkRoundTripLocalOnly') };
}
