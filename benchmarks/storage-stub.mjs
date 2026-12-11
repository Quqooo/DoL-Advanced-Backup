const fixture = () => globalThis.__advbkBenchmarkDataset;

export const databases = async () => [...fixture().databases.keys()].map(name => ({ name, version: 1 }));
export async function openDbReader(name) {
  const database = fixture().databases.get(name);
  if (!database) return null;
  const [store] = database.stores;
  const records = store.records;
  return {
    version: database.version,
    stores: [{ ...store, records: undefined }],
    page: async (_, after, count) => {
      const start = after === undefined ? 0 : after + 1;
      return records.slice(start, start + count);
    },
    close() {},
  };
}
export const readSaveSlots = async slots => ({
  saves: fixture().saves.filter(row => slots.has(row.slot)),
  details: fixture().details.filter(row => slots.has(row.slot)),
});
export const readLegacy = () => ({ saves: null, details: null });
export const listStorageKeys = kind => [...fixture()[kind].keys()];
export const readKey = (key, kind = 'local') => fixture()[kind].get(key) ?? null;
export const readIdbModLists = async () => ({
  enabled: [...fixture().mods.keys()], hidden: [],
  orderPresent: true, hiddenPresent: true, orderValid: true, hiddenValid: true,
});
export const openModReader = async () => ({
  async read(name) {
    const value = fixture().mods.get(name);
    return value ? { idb: value } : undefined;
  },
  close() {},
});
export const injectedValues = () => [];
