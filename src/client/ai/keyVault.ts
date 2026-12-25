/**
 * Where a remembered AI key is kept: this browser's IndexedDB, encrypted with
 * a key the browser won't export. That keeps it out of localStorage, backups
 * and a casual look at saved data. It can't stop a script running on this page
 * or someone using this browser, which is why remembering is a choice.
 */

const DB = 'blanklearn-keys';
const STORE = 'vault';
const WRAP = 'wrap';
const entry = (connectionId: string) => `key:${connectionId}`;

type Sealed = { iv: Uint8Array<ArrayBuffer>; data: ArrayBuffer };

/** False where the browser can't keep a key safely (plain http, storage blocked). */
export function canRemember(): boolean {
  try {
    return Boolean(globalThis.indexedDB && globalThis.crypto?.subtle);
  } catch {
    return false;
  }
}

const result = <T>(request: IDBRequest<T>): Promise<T> =>
  new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });

function open(): Promise<IDBDatabase> {
  const request = indexedDB.open(DB, 1);
  request.onupgradeneeded = () => request.result.createObjectStore(STORE);
  return result(request);
}

/** Run one transaction, resolving once it is safely written. */
async function transact<T>(mode: IDBTransactionMode, run: (store: IDBObjectStore) => Promise<T>): Promise<T> {
  const db = await open();
  try {
    const tx = db.transaction(STORE, mode);
    const done = new Promise<void>((resolve, reject) => {
      tx.oncomplete = () => resolve();
      tx.onabort = tx.onerror = () => reject(tx.error);
    });
    const [value] = await Promise.all([run(tx.objectStore(STORE)), done]);
    return value;
  } finally {
    db.close();
  }
}

async function wrappingKey(): Promise<CryptoKey> {
  const fresh = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
  // Check and store in one transaction, so two tabs can't each make one.
  return transact('readwrite', async (store) => {
    const saved = (await result(store.get(WRAP))) as CryptoKey | undefined;
    if (saved) return saved;
    store.put(fresh, WRAP);
    return fresh;
  });
}

export async function rememberKey(connectionId: string, value: string): Promise<void> {
  const key = await wrappingKey();
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const data = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, new TextEncoder().encode(value));
  await transact('readwrite', async (store) => {
    store.put({ iv, data } satisfies Sealed, entry(connectionId));
  });
}

export async function dropKey(connectionId: string): Promise<void> {
  await transact('readwrite', async (store) => {
    store.delete(entry(connectionId));
  });
}

export async function dropAllKeys(): Promise<void> {
  await transact('readwrite', async (store) => {
    store.clear();
  });
}

/**
 * What this device and the account last agreed on (sync/keys.ts): fingerprints,
 * no keys. Kept here so that whatever empties the vault forgets this as well:
 * missing keys must never be taken for keys the learner chose to forget.
 */
export type Agreed = { token: string; v: number; seen: Record<string, string> };
const AGREED = 'account';
export const agreedKeys = (): Promise<Agreed | undefined> => transact('readonly', (store) => result(store.get(AGREED)));
export const saveAgreedKeys = (agreed: Agreed): Promise<void> => transact('readwrite', async (store) => void store.put(agreed, AGREED));

/** Every remembered key, by connection id. One that can't be read is ''. */
export async function rememberedKeys(): Promise<Map<string, string>> {
  const [names, values] = await transact('readonly', (store) => Promise.all([result(store.getAllKeys()), result(store.getAll())]));
  const keys = new Map<string, string>();
  const wrap = values[names.indexOf(WRAP)] as CryptoKey | undefined;
  for (const [i, name] of names.entries()) {
    if (typeof name !== 'string' || !name.startsWith('key:')) continue;
    try {
      // A malformed entry (not an object) is like an unreadable one, not fatal for the rest.
      const { iv, data } = values[i] as Sealed;
      keys.set(name.slice(4), new TextDecoder().decode(await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, wrap!, data)));
    } catch {
      // Not readable here; the account has it, or the learner adds it again.
      keys.set(name.slice(4), '');
    }
  }
  return keys;
}
