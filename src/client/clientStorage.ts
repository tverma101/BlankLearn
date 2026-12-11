/**
 * The browser library's one storage module. BlankLearn's logical keys stay the
 * same, but in a browser with IndexedDB their values live there instead of
 * localStorage. The module loads the key/value cache before the app renders,
 * then keeps a synchronous read cache because the study screens' stores are
 * synchronous; every write is queued to IndexedDB and broadcast to other tabs.
 */

const DB_NAME = 'blanklearn-library';
const DB_VERSION = 1;
const STORE = 'entries';
const MIGRATION_KEY = '__blanklearn_storage_migrated_v1';
const CHANNEL = 'blanklearn-storage-v1';
const PREFIX = 'blanklearn:';

type Entry = { key: string; value: string };
type WriteFailureListener = (key: string, error: unknown) => void;

const cache = new Map<string, string>();
const failureListeners = new Set<WriteFailureListener>();
let database: IDBDatabase | null = null;
let initPromise: Promise<void> | null = null;
let queue: Promise<void> = Promise.resolve();
let channel: BroadcastChannel | null = null;
const hasIndexedDb = typeof indexedDB !== 'undefined';
let mode: 'indexeddb' | 'localstorage' = hasIndexedDb ? 'indexeddb' : 'localstorage';

function nativeLocalStorage(): Storage | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null;
  }
}

function requestValue<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('IndexedDB request failed'));
  });
}

function transactionDone(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(tx.error ?? new Error('IndexedDB transaction aborted'));
    tx.onerror = () => reject(tx.error ?? new Error('IndexedDB transaction failed'));
  });
}

function openDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE, { keyPath: 'key' });
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('IndexedDB could not open'));
    request.onblocked = () => reject(new Error('IndexedDB upgrade is blocked by another tab'));
  });
}

async function readEntries(db: IDBDatabase): Promise<Entry[]> {
  const tx = db.transaction(STORE, 'readonly');
  return (await requestValue(tx.objectStore(STORE).getAll() as IDBRequest<Entry[]>)).filter(
    (row): row is Entry => Boolean(row) && typeof row.key === 'string' && typeof row.value === 'string'
  );
}

async function writeRaw(entries: readonly Entry[], removals: readonly string[] = []): Promise<void> {
  if (!database) throw new Error('IndexedDB is not open');
  const tx = database.transaction(STORE, 'readwrite');
  const store = tx.objectStore(STORE);
  removals.forEach((key) => store.delete(key));
  entries.forEach((entry) => store.put(entry));
  await transactionDone(tx);
}

/** Copy the old localStorage keys, verify them from IndexedDB, then remove the old copies. */
async function migrateLocalStorage(db: IDBDatabase): Promise<void> {
  const rows = await readEntries(db);
  if (rows.some((row) => row.key === MIGRATION_KEY)) return;
  const local = nativeLocalStorage();
  const legacy = new Map<string, string>();
  if (local) {
    for (let i = 0; i < local.length; i += 1) {
      const key = local.key(i);
      const value = key ? local.getItem(key) : null;
      if (key?.startsWith(PREFIX) && value !== null) legacy.set(key, value);
    }
  }
  if (legacy.size) {
    await writeRaw([...legacy].map(([key, value]) => ({ key, value })));
    const copied = new Map((await readEntries(db)).map((row) => [row.key, row.value]));
    for (const [key, value] of legacy) {
      if (copied.get(key) !== value) throw new Error('IndexedDB migration could not be read back');
    }
  }
  // Mark the copy complete before touching the old copy. If writing this marker
  // fails, localStorage is still intact and the next launch tries again.
  await writeRaw([{ key: MIGRATION_KEY, value: new Date().toISOString() }]);
  if (legacy.size) {
    try {
      // Only now that every value was read back may the old localStorage copy go.
      // A refusal here is harmless: the marker makes IndexedDB authoritative.
      legacy.forEach((_value, key) => local?.removeItem(key));
    } catch {
      // Keep going with IndexedDB; leftover keys are ignored after migration.
    }
  }
}

/** Load IndexedDB and migrate existing BlankLearn keys once. Falls back to localStorage when IndexedDB is unavailable. */
export function initClientStorage(): Promise<void> {
  if (initPromise) return initPromise;
  initPromise = (async () => {
    if (!hasIndexedDb) return;
    try {
      database = await openDatabase();
      await migrateLocalStorage(database);
      // Listen before the first read: a write broadcast follows its IndexedDB
      // commit, so a slow commit during this startup can never leave this tab stale.
      ensureChannel();
      cache.clear();
      for (const row of await readEntries(database)) {
        if (row.key.startsWith(PREFIX)) cache.set(row.key, row.value);
      }
      mode = 'indexeddb';
    } catch {
      database?.close();
      database = null;
      cache.clear();
      // A failed migration leaves localStorage untouched, so the old library remains usable.
      mode = 'localstorage';
    }
  })();
  return initPromise;
}

function notifyWriteFailure(key: string, error: unknown): void {
  failureListeners.forEach((listener) => listener(key, error));
}

function runQueued(work: () => Promise<void>): Promise<void> {
  const run = queue.then(async () => {
    await initClientStorage();
    if (mode !== 'indexeddb' || !database) throw new Error('IndexedDB is not open');
    await work();
  });
  // Later writes still run after a failure: their own transaction can succeed.
  queue = run.catch(() => undefined);
  return run;
}

function enqueue(key: string, work: () => Promise<void>): void {
  void runQueued(work).catch((error) => notifyWriteFailure(key, error));
}

function emitStorageEvent(key: string | null, value: string | null): void {
  try {
    window.dispatchEvent(new StorageEvent('storage', { key, newValue: value }));
  } catch {
    // A worker or very old browser has no storage events; its own callers already updated.
  }
}

function ensureChannel(): BroadcastChannel | null {
  if (typeof BroadcastChannel === 'undefined') return null;
  if (!channel) {
    channel = new BroadcastChannel(CHANNEL);
    channel.onmessage = (event: MessageEvent<{ key: string | null; value: string | null; replace?: boolean }>) => {
      const message = event.data;
      if (!message || typeof message !== 'object') return;
      if (message.replace) {
        // A backup restore is one atomic transaction. Re-read it rather than
        // sending what may be tens of megabytes through the channel.
        queue = queue.then(async () => {
          if (!database) return;
          cache.clear();
          for (const row of await readEntries(database)) {
            if (row.key.startsWith(PREFIX)) cache.set(row.key, row.value);
          }
          emitStorageEvent(null, null);
        });
        return;
      }
      if (message.key === null) {
        cache.clear();
        emitStorageEvent(null, null);
        return;
      }
      if (typeof message.key !== 'string') return;
      if (message.value === null) cache.delete(message.key);
      else if (typeof message.value === 'string') cache.set(message.key, message.value);
      else return;
      emitStorageEvent(message.key, message.value);
    };
  }
  return channel;
}

function broadcast(key: string | null, value: string | null): void {
  try {
    ensureChannel()?.postMessage({ key, value });
  } catch {
    // Cross-tab refresh is best effort; the database still has the write.
  }
}

function broadcastReplace(): void {
  try {
    ensureChannel()?.postMessage({ key: null, value: null, replace: true });
  } catch {
    // Cross-tab refresh is best effort; the database still has the restore.
  }
}


/** Wait for every queued IndexedDB write. Tests and explicit flush points use this; normal screens do not block on it. */
export function flushClientStorage(): Promise<void> {
  return queue;
}

/** Register for asynchronous IndexedDB write failures (saveHealth turns these into the recovery banner). */
export function onClientStorageWriteFailure(listener: WriteFailureListener): () => void {
  failureListeners.add(listener);
  return () => failureListeners.delete(listener);
}

/** The value currently known for a key, whether or not its queued IndexedDB write has finished. */
function cachedGet(key: string): string | null {
  return cache.get(key) ?? null;
}


function replaceRaw(entries: readonly Entry[]): Promise<void> {
  const db = database;
  if (!db) return Promise.reject(new Error('IndexedDB is not open'));
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, 'readwrite');
    const store = tx.objectStore(STORE);
    const keys = store.getAllKeys();
    keys.onsuccess = () => {
      for (const key of keys.result) {
        if (typeof key === 'string' && key.startsWith(PREFIX)) store.delete(key);
      }
      entries.forEach((entry) => store.put(entry));
    };
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(tx.error ?? new Error('IndexedDB transaction aborted'));
    tx.onerror = () => reject(tx.error ?? new Error('IndexedDB transaction failed'));
  });
}

function replaceLocalStorage(entries: ReadonlyMap<string, string>): void {
  const local = nativeLocalStorage();
  if (!local) throw new Error('No storage');
  const before = new Map<string, string>();
  for (let i = 0; i < local.length; i += 1) {
    const key = local.key(i);
    const value = key ? local.getItem(key) : null;
    if (key?.startsWith(PREFIX) && value !== null) before.set(key, value);
  }
  try {
    before.forEach((_value, key) => local.removeItem(key));
    entries.forEach((value, key) => local.setItem(key, value));
  } catch (error) {
    for (let i = local.length - 1; i >= 0; i -= 1) {
      const key = local.key(i);
      if (key?.startsWith(PREFIX)) {
        try {
          local.removeItem(key);
        } catch {
          // Best effort rollback.
        }
      }
    }
    before.forEach((value, key) => {
      try {
        local.setItem(key, value);
      } catch {
        // Best effort rollback.
      }
    });
    throw error;
  }
}

/**
 * Atomically replace every BlankLearn key with a backup's entries. IndexedDB's
 * transaction commits before the cache or other tabs change, so a refused
 * restore leaves the old library untouched.
 */
export async function replaceClientStorageEntries(entries: Record<string, string>): Promise<void> {
  const clean = new Map(Object.entries(entries).filter(([key, value]) => key.startsWith(PREFIX) && typeof value === 'string'));
  await initClientStorage();
  if (clientStorageKind() === 'localstorage') {
    replaceLocalStorage(clean);
    return;
  }
  await runQueued(async () => {
    await replaceRaw([...clean].map(([key, value]) => ({ key, value })));
    cache.clear();
    clean.forEach((value, key) => cache.set(key, value));
    broadcastReplace();
  });
}

/**
 * A synchronous Storage-shaped facade over the loaded IndexedDB cache. In
 * browsers without IndexedDB it delegates to localStorage unchanged.
 */
export const clientStorage: Storage = {
  get length(): number {
    if (mode === 'localstorage') return nativeLocalStorage()?.length ?? 0;
    return cache.size;
  },
  key(index: number): string | null {
    if (mode === 'localstorage') return nativeLocalStorage()?.key(index) ?? null;
    return [...cache.keys()][index] ?? null;
  },
  getItem(key: string): string | null {
    if (mode === 'localstorage') return nativeLocalStorage()?.getItem(key) ?? null;
    return cachedGet(key);
  },
  setItem(key: string, value: string): void {
    if (mode === 'localstorage') {
      const local = nativeLocalStorage();
      if (!local) throw new Error('No storage');
      local.setItem(key, value);
      return;
    }
    cache.set(key, value);
    // Optimistic cross-tab sharing keeps row-level merges current; the post-commit
    // broadcast below covers a tab that started while this commit was still queued.
    broadcast(key, value);
    enqueue(key, async () => {
      await writeRaw([{ key, value }]);
      broadcast(key, value);
    });
  },
  removeItem(key: string): void {
    if (mode === 'localstorage') {
      const local = nativeLocalStorage();
      if (!local) throw new Error('No storage');
      local.removeItem(key);
      return;
    }
    cache.delete(key);
    broadcast(key, null);
    enqueue(key, async () => {
      await writeRaw([], [key]);
      broadcast(key, null);
    });
  },
  clear(): void {
    if (mode === 'localstorage') {
      const local = nativeLocalStorage();
      if (!local) throw new Error('No storage');
      local.clear();
      return;
    }
    const removals = [...cache.keys()];
    cache.clear();
    broadcast(null, null);
    enqueue('', async () => {
      await writeRaw([], removals);
      broadcast(null, null);
    });
  }
};

/** Tests and migration diagnostics: which backing store this browser is using. */
export function clientStorageKind(): 'indexeddb' | 'localstorage' {
  return mode;
}
