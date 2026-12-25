/** Where this browser remembers what it and the account last agreed on: a database of its own, beside the library. */
import type { Base, Bases, Meta } from './core';

const DATABASE = 'blanklearn-sync';
const STORE = 'entries';
const META = 'meta';
const ITEM = 'item ';

function open(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DATABASE, 1);
    request.onupgradeneeded = () => request.result.createObjectStore(STORE);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('Could not open the sync database'));
    request.onblocked = () => reject(new Error('The sync database is busy'));
  });
}

async function run<T>(mode: IDBTransactionMode, work: (store: IDBObjectStore) => T): Promise<T> {
  const db = await open();
  try {
    return await new Promise<T>((resolve, reject) => {
      const tx = db.transaction(STORE, mode);
      const result = work(tx.objectStore(STORE));
      tx.oncomplete = () => resolve(result);
      tx.onerror = tx.onabort = () => reject(tx.error ?? new Error('The sync database refused'));
    });
  } finally {
    db.close();
  }
}

export const bases: Bases = {
  async meta() {
    return ((await run('readonly', (store) => store.get(META))).result as Meta | undefined) ?? null;
  },
  async all() {
    const [keys, values] = await run('readonly', (store) => {
      const items = IDBKeyRange.bound(ITEM, `${ITEM}\uffff`);
      return [store.getAllKeys(items), store.getAll(items)] as const;
    });
    return new Map(keys.result.map((key, i) => [String(key).slice(ITEM.length), values.result[i] as Base]));
  },
  async save(meta, changes, reset) {
    await run('readwrite', (store) => {
      if (reset) store.clear();
      changes.forEach((base, key) => store.put(base, ITEM + key));
      store.put(meta, META);
    });
  }
};

/** Forget everything, note texts included. */
export const forgetBases = (): Promise<unknown> => run('readwrite', (store) => store.clear());
