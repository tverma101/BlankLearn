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
const writeVersions = new Map<string, number>();
let writeVersion = 0;
const hasIndexedDb = typeof indexedDB !== 'undefined';
let mode: 'indexeddb' | 'localstorage' = hasIndexedDb ? 'indexeddb' : 'localstorage';

function nativeLocalStorage(): Storage | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null;
  }
}


/** Keep a small pending write in localStorage until IndexedDB commits it. */
function mirrorPendingWrite(key: string, value: string): void {
  try {
    // This is a write-ahead journal for reloads/crashes, not a second library:
    // the commit path removes it. Oversized values can refuse the 5 MB journal;
    // their IndexedDB transaction is still the primary write path.
    nativeLocalStorage()?.setItem(key, value);
  } catch {
    // The save-health banner still reports the IndexedDB write if that fails.
  }
}

function clearPendingWrite(key: string): void {
  try {
    nativeLocalStorage()?.removeItem(key);
  } catch {
    // A leftover journal row is imported idempotently on the next launch.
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


type TableRow = Record<string, unknown> & { id: string };

function rowsWithIds(value: string | null): TableRow[] | null {
  if (value === null) return null;
  try {
    const parsed: unknown = JSON.parse(value);
    if (!Array.isArray(parsed)) return null;
    return parsed.every((row) => Boolean(row) && typeof row === 'object' && !Array.isArray(row) && typeof (row as TableRow).id === 'string')
      ? (parsed as TableRow[])
      : null;
  } catch {
    return null;
  }
}

const sameJson = (a: unknown, b: unknown): boolean => (a === undefined && b === undefined) || JSON.stringify(a) === JSON.stringify(b);

/** Three-way merge collection-shaped arrays by id, so concurrent tabs keep each other's rows. */
function mergeRows(base: readonly TableRow[], current: readonly TableRow[], next: readonly TableRow[]): TableRow[] {
  const byId = (rows: readonly TableRow[]) => new Map(rows.map((row) => [row.id, row]));
  const before = byId(base);
  const stored = byId(current);
  const ours = byId(next);
  const order = [...ours.keys(), ...[...stored.keys()].filter((id) => !ours.has(id))];
  const out: TableRow[] = [];
  for (const id of order) {
    const old = before.get(id);
    const shared = stored.get(id);
    const own = ours.get(id);
    // Rows unchanged on one side take the other side's change. A true conflict
    // over the same row keeps this write, while non-conflicting rows survive.
    const chosen = sameJson(own, old) ? shared : sameJson(shared, old) ? own : own;
    if (chosen !== undefined) out.push(chosen);
  }
  return out;
}

/**
 * Merge the value this tab wrote (`next`) with what another tab committed first.
 * `base` is what this tab had before writing; null means no key was present.
 */
export function mergeStoredText(base: string | null, current: string | null, next: string): string {
  if (current === null || current === base) return next;
  if (next === base) return current;
  const beforeRows = rowsWithIds(base) ?? [];
  const storedRows = rowsWithIds(current);
  const ownRows = rowsWithIds(next);
  if (!storedRows || !ownRows || (base !== null && !rowsWithIds(base))) return next;
  return JSON.stringify(mergeRows(beforeRows, storedRows, ownRows));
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


async function readEntry(db: IDBDatabase, key: string): Promise<string | null> {
  const tx = db.transaction(STORE, 'readonly');
  const row = await requestValue(tx.objectStore(STORE).get(key) as IDBRequest<Entry | undefined>);
  return typeof row?.value === 'string' ? row.value : null;
}

/** Commit one key with a three-way merge against what another tab committed since this write began. */
function writeMergedRaw(key: string, value: string, base: string | null): Promise<string> {
  const db = database;
  if (!db) return Promise.reject(new Error('IndexedDB is not open'));
  return new Promise((resolve, reject) => {
    let committed = value;
    const tx = db.transaction(STORE, 'readwrite');
    const store = tx.objectStore(STORE);
    const existing = store.get(key);
    existing.onsuccess = () => {
      const row = existing.result as Entry | undefined;
      const current = typeof row?.value === 'string' ? row.value : null;
      committed = mergeStoredText(base, current, value);
      store.put({ key, value: committed });
    };
    tx.oncomplete = () => resolve(committed);
    tx.onabort = () => reject(tx.error ?? new Error('IndexedDB transaction aborted'));
    tx.onerror = () => reject(tx.error ?? new Error('IndexedDB transaction failed'));
  });
}


type MigrationMeta = { version: 1; copies: Record<string, string> };

function fingerprint(value: string): string {
  // Two independent simple hashes plus length: enough to tell an untouched old
  // copy from a write an old tab made after migration, without storing a second copy.
  let a = 0x811c9dc5;
  let b = 5381;
  for (let i = 0; i < value.length; i += 1) {
    const c = value.charCodeAt(i);
    a = Math.imul(a ^ c, 0x01000193);
    b = (Math.imul(b, 33) ^ c) | 0;
  }
  return `${value.length}:${(a >>> 0).toString(36)}:${(b >>> 0).toString(36)}`;
}

function parseMigrationMeta(value: string | undefined): MigrationMeta {
  try {
    const parsed: unknown = value ? JSON.parse(value) : null;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return { version: 1, copies: {} };
    const copies = (parsed as MigrationMeta).copies;
    if (!copies || typeof copies !== 'object' || Array.isArray(copies)) return { version: 1, copies: {} };
    return { version: 1, copies: Object.fromEntries(Object.entries(copies).filter(([, v]) => typeof v === 'string')) as Record<string, string> };
  } catch {
    return { version: 1, copies: {} };
  }
}

/** Copy localStorage keys, verify them from IndexedDB, then remove the old copies. */
async function migrateLocalStorage(db: IDBDatabase): Promise<void> {
  const rows = await readEntries(db);
  const metaRow = rows.find((row) => row.key === MIGRATION_KEY);
  const meta = parseMigrationMeta(metaRow?.value);
  const firstMigration = !metaRow;
  const local = nativeLocalStorage();
  const legacy = new Map<string, string>();
  if (local) {
    for (let i = 0; i < local.length; i += 1) {
      const key = local.key(i);
      const value = key ? local.getItem(key) : null;
      if (key?.startsWith(PREFIX) && value !== null) legacy.set(key, value);
    }
  }

  if (firstMigration && legacy.size) {
    await writeRaw([...legacy].map(([key, value]) => ({ key, value })));
    const copied = new Map((await readEntries(db)).map((row) => [row.key, row.value]));
    for (const [key, value] of legacy) {
      if (copied.get(key) !== value) throw new Error('IndexedDB migration could not be read back');
      meta.copies[key] = fingerprint(value);
    }
  } else {
    // A pre-upgrade tab can keep writing to localStorage after another tab has
    // migrated. Import those late writes on the next start; untouched copies
    // whose removal failed are recognised by their migration fingerprint instead.
    for (const [key, value] of legacy) {
      if (meta.copies[key] === fingerprint(value)) continue;
      const committed = await writeMergedRaw(key, value, null);
      if ((await readEntry(db, key)) !== committed) throw new Error('IndexedDB migration could not be read back');
      meta.copies[key] = fingerprint(value);
    }
  }

  // Mark the copy complete before touching the old copy. If writing this marker
  // fails, localStorage is still intact and the next launch tries again.
  await writeRaw([{ key: MIGRATION_KEY, value: JSON.stringify(meta) }]);
  if (legacy.size) {
    try {
      // Only now that every value was read back or merged may the old localStorage copy go.
      // A refusal here is harmless: fingerprints make IndexedDB authoritative.
      legacy.forEach((_value, key) => local?.removeItem(key));
    } catch {
      // Keep going with IndexedDB; leftover keys are recognised after migration.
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
    channel.onmessage = (event: MessageEvent<{ key: string | null; value: string | null; replace?: boolean; durable?: boolean }>) => {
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
      if (message.durable) {
        // A committed-write notice is only a signal: read the shared database so
        // an older notice arriving after a newer commit cannot restore stale bytes.
        const key = message.key;
        const versionAtNotice = writeVersions.get(key) ?? 0;
        queue = queue.then(async () => {
          if (!database) return;
          try {
            const stored = await readEntry(database, key);
            // A local optimistic write that happened while this read was in
            // flight is newer than the notice; its own commit will refresh us.
            if ((writeVersions.get(key) ?? 0) !== versionAtNotice) return;
            if (stored === null) cache.delete(key);
            else cache.set(key, stored);
            emitStorageEvent(key, stored);
          } catch {
            // A later write notice or reload can refresh the key again.
          }
        });
        return;
      }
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

function broadcastDurable(key: string): void {
  try {
    ensureChannel()?.postMessage({ key, value: null, durable: true });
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
    const base = cachedGet(key);
    const version = ++writeVersion;
    writeVersions.set(key, version);
    mirrorPendingWrite(key, value);
    cache.set(key, value);
    // Optimistic cross-tab sharing keeps row-level merges current. The commit
    // itself is three-way merged and other tabs re-read it, so a stale broadcast
    // cannot reintroduce the whole-list overwrite localStorage had.
    broadcast(key, value);
    enqueue(key, async () => {
      const committed = await writeMergedRaw(key, value, base);
      if (writeVersions.get(key) === version) clearPendingWrite(key);
      if (writeVersions.get(key) === version && cachedGet(key) !== committed) {
        cache.set(key, committed);
        emitStorageEvent(key, committed);
      }
      broadcastDurable(key);
    });
  },
  removeItem(key: string): void {
    if (mode === 'localstorage') {
      const local = nativeLocalStorage();
      if (!local) throw new Error('No storage');
      local.removeItem(key);
      return;
    }
    writeVersions.set(key, ++writeVersion);
    clearPendingWrite(key);
    cache.delete(key);
    broadcast(key, null);
    enqueue(key, async () => {
      await writeRaw([], [key]);
      broadcastDurable(key);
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
