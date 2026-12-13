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
const VERSIONS_KEY = '__blanklearn_storage_versions_v1';
const CHANNEL = 'blanklearn-storage-v1';
const PREFIX = 'blanklearn:';
const JOURNAL_PREFIX = 'blanklearn-journal:v1:';

type Entry = { key: string; value: string };
type WriteFailureListener = (key: string, error: unknown) => void;

const cache = new Map<string, string>();
const failureListeners = new Set<WriteFailureListener>();
let database: IDBDatabase | null = null;
let initPromise: Promise<void> | null = null;
let queue: Promise<void> = Promise.resolve();
let channel: BroadcastChannel | null = null;
const writeVersions = new Map<string, number>();
const durableValues = new Map<string, string>();
/**
 * The newest queued-but-not-started write per key (#4). Typing in a note
 * rewrites its whole collection per keystroke; when those writes queue up
 * behind a busy transaction, every superseded one can be skipped whole —
 * the newest carries the latest value, its merge base is the durable value
 * the skipped writes never changed, and the journal slot already holds only
 * the newest patch for the key (cleared under the version guard below).
 */
const pendingWriteByKey = new Map<string, object>();
/**
 * Per-key version counter (#275, for the future sync in #290): every committed
 * write bumps its key's version and stamps the time, in the same transaction
 * and in one small meta row beside the entries. Deletes keep their row as a
 * tombstone, so a key's version only ever rises. The meta row never rides in
 * a backup: a restored library starts its counters from the restore itself.
 */
const versions = new Map<string, { version: number; updatedAt: number }>();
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


type JournalOperation = {
  v: 1;
  writer: string;
  seq: number;
  time: number;
  op: 'put' | 'remove' | 'clear' | 'patch';
  key: string;
  value?: string;
  base?: string | null;
  upserts?: TableRow[];
  removeIds?: string[];
  order?: string[];
};

const randomWriter = (): string => {
  try {
    return globalThis.crypto.randomUUID();
  } catch {
    return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
  }
};

// Distinct writer ids keep one tab's journal slots separate from another's.
const journalWriter = randomWriter();
let journalSeq = 0;

const JOURNAL_MAX_CHARS = 1_000_000;

function journalKeyFor(op: Pick<JournalOperation, 'op' | 'key'>, part?: number): string {
  const base = `${JOURNAL_PREFIX}${journalWriter}:${encodeURIComponent(op.op === 'clear' ? '__clear__' : op.key)}`;
  return part === undefined ? base : `${base}#${part}`;
}

/** Remove this tab's journal slots for one target: its slot and any chunk parts. */
function clearJournalSlotsFor(op: Pick<JournalOperation, 'op' | 'key'>): void {
  const local = nativeLocalStorage();
  if (!local) return;
  const base = journalKeyFor(op);
  for (let i = local.length - 1; i >= 0; i -= 1) {
    const key = local.key(i);
    if (key === base || key?.startsWith(`${base}#`)) {
      try {
        local.removeItem(key);
      } catch {
        // Best effort; a leftover operation replays idempotently.
      }
    }
  }
}

/**
 * Write a patch journal, splitting one that exceeds a single slot across
 * numbered part slots (#3): bulk imports are exactly the writes that take
 * longest to commit, so they need the crash copy most. Each part is a
 * complete patch carrying the full row order and a disjoint slice of the
 * upserts/removals, so replay applies them in seq order and lands on the
 * same collection. A part that still does not fit alone (one huge row, or
 * an order longer than a slot) is left unjournaled rather than oversize,
 * but its removals still journal in a removes-only chunk (W3-07), so staged
 * deletions survive a crash even when the huge row itself cannot.
 */
function writePatchJournal(op: { op: 'patch'; key: string; upserts: TableRow[]; removeIds: string[]; order: string[] }): string[] {
  clearJournalSlotsFor(op);
  const ids: string[] = [];
  const entryFor = (upserts: TableRow[], removeIds: string[], order: string[]): JournalOperation => ({
    v: 1,
    writer: journalWriter,
    seq: ++journalSeq,
    time: Date.now(),
    op: 'patch',
    key: op.key,
    upserts,
    removeIds,
    order
  });
  const tryWrite = (entry: JournalOperation): boolean => {
    const text = JSON.stringify(entry);
    if (text.length > JOURNAL_MAX_CHARS) return false;
    const id = journalKeyFor(op, ids.length);
    nativeLocalStorage()?.setItem(id, text);
    ids.push(id);
    return true;
  };
  // Journal only removals, with the full order when it fits beside them.
  // Replay applies a removal even when its row is absent from `order`, so a
  // single removal whose order alone overflows a slot still journals with
  // an empty order rather than vanishing with the oversize upsert.
  const writeRemovesOnly = (removeIds: string[]): void => {
    if (!removeIds.length) return;
    if (tryWrite(entryFor([], removeIds, op.order))) return;
    if (removeIds.length > 1) {
      const mid = Math.ceil(removeIds.length / 2);
      writeRemovesOnly(removeIds.slice(0, mid));
      writeRemovesOnly(removeIds.slice(mid));
      return;
    }
    tryWrite(entryFor([], removeIds, []));
  };
  const writeChunk = (upserts: TableRow[], removeIds: string[]): void => {
    if (tryWrite(entryFor(upserts, removeIds, op.order))) return;
    if (upserts.length > 1) {
      const mid = Math.ceil(upserts.length / 2);
      writeChunk(upserts.slice(0, mid), removeIds);
      writeChunk(upserts.slice(mid), []);
      return;
    }
    if (removeIds.length > 1) {
      const mid = Math.ceil(removeIds.length / 2);
      writeChunk(upserts, removeIds.slice(0, mid));
      writeChunk([], removeIds.slice(mid));
      return;
    }
    // One oversize upsert (or an oversize order) cannot journal; its
    // removals still can, on their own.
    writeRemovesOnly(removeIds);
  };
  writeChunk(op.upserts, op.removeIds);
  return ids;
}

/** Write one pending operation to this tab's journal before IndexedDB starts it. Returns its slot ids. */
function writeJournal(op: Omit<JournalOperation, 'v' | 'writer' | 'seq' | 'time'>): string[] {
  try {
    if (op.op === 'patch') return writePatchJournal({ op: 'patch', key: op.key, upserts: op.upserts ?? [], removeIds: op.removeIds ?? [], order: op.order ?? [] });
    const seq = ++journalSeq;
    const id = journalKeyFor(op);
    const entry: JournalOperation = { v: 1, writer: journalWriter, seq, time: Date.now(), ...op };
    const text = JSON.stringify(entry);
    // A whole-value journal row this large cannot fit in the small
    // synchronous journal anyway. Remove the superseded operation first:
    // replaying it after the larger committed write would restore stale bytes.
    // (Collection writes journal as patches above, chunked to fit.)
    if (text.length > JOURNAL_MAX_CHARS) {
      clearJournalSlotsFor(op);
      return [];
    }
    // The writer id keeps one tab's cleanup from erasing another tab's copy;
    // one slot per key keeps rapid typing from filling the small journal with
    // superseded snapshots.
    clearJournalSlotsFor(op);
    nativeLocalStorage()?.setItem(id, text);
    return [id];
  } catch {
    clearJournalSlotsFor(op);
    return [];
  }
}

/** Compact a whole-value write to changed rows when it is an id-keyed collection. */
function writeJournalForPut(key: string, value: string, base: string | null): string[] {
  const beforeRows = rowsWithIds(base);
  const nextRows = rowsWithIds(value);
  if (beforeRows && nextRows) {
    const before = new Map(beforeRows.map((row) => [row.id, row]));
    const next = new Map(nextRows.map((row) => [row.id, row]));
    const upserts = nextRows.filter((row) => !sameJson(before.get(row.id), row));
    const removeIds = beforeRows.filter((row) => !next.has(row.id)).map((row) => row.id);
    return writeJournal({ op: 'patch', key, upserts, removeIds, order: nextRows.map((row) => row.id) });
  }
  return writeJournal({ op: 'put', key, value, base });
}

function clearJournalEntry(id: string | readonly string[] | null): void {
  if (!id) return;
  for (const slot of typeof id === 'string' ? [id] : id) {
    try {
      nativeLocalStorage()?.removeItem(slot);
    } catch {
      // A leftover operation replays idempotently on the next launch.
    }
  }
}

/** Drop operations begun before a whole-library replacement superseded them. */
function clearJournalEntriesBefore(cutoff: number): void {
  const local = nativeLocalStorage();
  if (!local) return;
  const stale: string[] = [];
  for (let i = 0; i < local.length; i += 1) {
    const key = local.key(i);
    const value = key ? local.getItem(key) : null;
    if (!key?.startsWith(JOURNAL_PREFIX) || value === null) continue;
    const parsed = parseJournal(key, value);
    if (parsed && parsed.entry.time <= cutoff) stale.push(key);
  }
  stale.forEach((key) => {
    try {
      local.removeItem(key);
    } catch {
      // Best effort; a stale row may replay once more but remains merge-safe.
    }
  });
}

/** Drop every pending write journal, including other tabs'. Deleted data must not replay back. */
function forgetJournalSlotsExcept(keep: ReadonlySet<string>): void {
  const local = nativeLocalStorage();
  if (!local) return;
  for (let i = local.length - 1; i >= 0; i -= 1) {
    const key = local.key(i);
    if (!key?.startsWith(JOURNAL_PREFIX) || keep.has(key)) continue;
    try {
      local.removeItem(key);
    } catch {
      // Best effort.
    }
  }
}

export function forgetClientStorageJournals(): void {
  forgetJournalSlotsExcept(new Set());
}

function parseJournal(key: string, text: string): { id: string; entry: JournalOperation } | null {
  try {
    const entry: unknown = JSON.parse(text);
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return null;
    const row = entry as JournalOperation;
    if (row.v !== 1 || typeof row.writer !== 'string' || typeof row.seq !== 'number') return null;
    if (row.op !== 'put' && row.op !== 'remove' && row.op !== 'clear' && row.op !== 'patch') return null;
    if (typeof row.key !== 'string' || (row.op !== 'clear' && !row.key.startsWith(PREFIX))) return null;
    if (row.op === 'put' && typeof row.value !== 'string') return null;
    if (row.op === 'patch' && (!Array.isArray(row.upserts) || !Array.isArray(row.removeIds) || !Array.isArray(row.order))) return null;
    return { id: key, entry: row };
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


type TableRow = Record<string, unknown> & { id: string };

let rowsCacheText: string | null = null;
let rowsCacheRows: TableRow[] | null = null;

/**
 * The rows in a stored list text, or null when it is not an id-keyed list.
 * One-entry cache: a write's merge base is usually the previous write's
 * text, so typing reuses one parse instead of re-parsing the whole list
 * for the journal, the merge and the patch on every keystroke. Callers
 * treat the rows as read-only.
 */
function rowsWithIds(value: string | null): TableRow[] | null {
  if (value === null) return null;
  if (value === rowsCacheText) return rowsCacheRows;
  let rows: TableRow[] | null = null;
  try {
    const parsed: unknown = JSON.parse(value);
    if (Array.isArray(parsed) && parsed.every((row) => Boolean(row) && typeof row === 'object' && !Array.isArray(row) && typeof (row as TableRow).id === 'string')) {
      rows = parsed as TableRow[];
    }
  } catch {
    rows = null;
  }
  rowsCacheText = value;
  rowsCacheRows = rows;
  return rows;
}

/**
 * Structural equality for JSON-parsed values. The merge and journal paths
 * compared rows with JSON.stringify on both sides, re-allocating the
 * string form of every unchanged row (a 200KB note body included) on
 * every keystroke; field-by-field comparison stops at the first
 * differing primitive and shares equal strings by content.
 */
function sameJson(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== typeof b || a === null || b === null) return false;
  if (Array.isArray(a) || Array.isArray(b)) {
    return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((item, i) => sameJson(item, b[i]));
  }
  if (typeof a === 'object') {
    const aRows = a as Record<string, unknown>;
    const bRows = b as Record<string, unknown>;
    const keys = Object.keys(aRows);
    return keys.length === Object.keys(bRows).length && keys.every((key) => Object.prototype.hasOwnProperty.call(bRows, key) && sameJson(aRows[key], bRows[key]));
  }
  return false;
}

/** A row's numeric `updatedAt`, or null when it has none that can be compared. */
function rowUpdatedAt(row: TableRow | undefined): number | null {
  const value = row?.updatedAt;
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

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
    // Rows unchanged on one side take the other side's change. When both
    // sides changed the same row, the larger numeric `updatedAt` wins — a
    // replayed journal must never regress a row another tab committed newer
    // (W3-03 tie/missing timestamps keep keeping this write)…
    if (!sameJson(own, old) && !sameJson(shared, old)) {
      const ownAt = rowUpdatedAt(own);
      const sharedAt = rowUpdatedAt(shared);
      const chosen = ownAt !== null && sharedAt !== null && sharedAt > ownAt ? shared : own;
      if (chosen !== undefined) out.push(chosen);
      continue;
    }
    const chosen = sameJson(own, old) ? shared : own;
    if (chosen !== undefined) out.push(chosen);
  }
  return out;
}

/**
 * Merge the value this tab wrote (`next`) with what another tab committed first.
 * `base` is what this tab had before writing; null means no key was present.
 */
function parseRecord(text: string | null): Record<string, unknown> | null {
  if (text === null) return null;
  try {
    const parsed: unknown = JSON.parse(text);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

const isSessionObject = (value: Record<string, unknown> | null): value is Record<string, unknown> =>
  value !== null && value.version === 1 && 'sourceMarkdown' in value && ('answersBySet' in value || 'draftMarkdown' in value);

/**
 * Merge a study session another tab saved over ours (#2). Fields this write
 * did not change since the base take the stored value, and per-set saved
 * answers are unioned (this write wins a set both tabs changed), so two tabs
 * studying different sets keep each other's unfinished answers. Deletions of
 * a per-set entry only land when no other tab changed the session in between
 * (the same-value early returns above), never over a concurrent save.
 */
function mergeSessionText(base: string | null, current: string, next: string): string | null {
  const nextObject = parseRecord(next);
  const currentObject = parseRecord(current);
  if (!isSessionObject(nextObject) || !isSessionObject(currentObject)) return null;
  const baseObject = parseRecord(base) ?? {};
  const merged: Record<string, unknown> = {};
  for (const key of [...Object.keys(nextObject), ...Object.keys(currentObject), ...Object.keys(baseObject)]) {
    if (key in merged) continue;
    if (key === 'answersBySet') {
      const asRecord = (value: unknown): Record<string, unknown> =>
        value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
      const union = { ...asRecord(currentObject.answersBySet), ...asRecord(nextObject.answersBySet) };
      if (Object.keys(union).length || 'answersBySet' in nextObject || 'answersBySet' in currentObject) merged.answersBySet = union;
      continue;
    }
    const chosen = sameJson(nextObject[key], baseObject[key]) ? currentObject[key] : nextObject[key];
    if (chosen !== undefined) merged[key] = chosen;
  }
  return JSON.stringify(merged);
}

export function mergeStoredText(base: string | null, current: string | null, next: string): string {
  if (current === null || current === base) return next;
  if (next === base) return current;
  const session = mergeSessionText(base, current, next);
  if (session !== null) return session;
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
  bumpVersionsInTx(store, [...entries.map((entry) => entry.key), ...removals]);
  await transactionDone(tx);
}

/** Put each entry only where its key is still absent, in one transaction, so a copy never overwrites a newer value. */
async function writeAbsentRaw(entries: readonly Entry[]): Promise<void> {
  if (!database) throw new Error('IndexedDB is not open');
  const tx = database.transaction(STORE, 'readwrite');
  const store = tx.objectStore(STORE);
  entries.forEach((entry) => {
    const existing = store.get(entry.key);
    existing.onsuccess = () => {
      if (existing.result === undefined) store.put(entry);
    };
  });
  // Bumped whether or not this copy won the race: the counter only rises.
  bumpVersionsInTx(store, entries.map((entry) => entry.key));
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
      bumpVersionsInTx(store, [key]);
    };
    tx.oncomplete = () => resolve(committed);
    tx.onabort = () => reject(tx.error ?? new Error('IndexedDB transaction aborted'));
    tx.onerror = () => reject(tx.error ?? new Error('IndexedDB transaction failed'));
  });
}


/**
 * Apply a compact row journal to the current collection value. `journalTime`
 * is the journal's own time on replay: a removal is skipped when the
 * committed row's numeric `updatedAt` is newer than it, so a crashed tab's
 * staged delete cannot delete a row another tab committed since (W3-03).
 */
function applyRowsPatch(
  currentText: string | null,
  upserts: readonly TableRow[],
  removeIds: readonly string[],
  order: readonly string[],
  journalTime?: number
): string {
  const currentRows = rowsWithIds(currentText) ?? [];
  const current = new Map(currentRows.map((row) => [row.id, row]));
  const changed = new Map(upserts.filter((row) => row && typeof row.id === 'string').map((row) => [row.id, row]));
  const removed = new Set(
    removeIds.filter((id) => {
      if (journalTime === undefined) return true;
      const committedAt = rowUpdatedAt(current.get(id));
      return committedAt === null || committedAt <= journalTime;
    })
  );
  const ordered = new Set(order);
  // A journaled upsert is older than the committed row when the other tab
  // edited after this write was journaled but before it crashed (#10):
  // replaying it must not regress the newer row. Rows carry updatedAt.
  const pickRow = (id: string): TableRow | undefined => {
    const incoming = changed.get(id);
    const committed = current.get(id);
    if (
      incoming &&
      committed &&
      typeof incoming.updatedAt === 'number' &&
      typeof committed.updatedAt === 'number' &&
      incoming.updatedAt < committed.updatedAt
    ) {
      return committed;
    }
    return incoming ?? committed;
  };
  const out: TableRow[] = [];
  for (const id of order) {
    if (removed.has(id)) continue;
    const row = pickRow(id);
    if (row) out.push(row);
  }
  // Rows another tab added after this write was journaled are not in its order;
  // keep them rather than treating the whole value as a replacement.
  for (const row of currentRows) {
    if (!ordered.has(row.id) && !removed.has(row.id)) out.push(pickRow(row.id) ?? row);
  }
  return JSON.stringify(out);
}

/** Commit a compact row patch atomically against the newest stored collection. */
function writePatchRaw(
  key: string,
  upserts: readonly TableRow[],
  removeIds: readonly string[],
  order: readonly string[],
  journalTime?: number
): Promise<string> {
  const db = database;
  if (!db) return Promise.reject(new Error('IndexedDB is not open'));
  return new Promise((resolve, reject) => {
    let committed = '[]';
    const tx = db.transaction(STORE, 'readwrite');
    const store = tx.objectStore(STORE);
    const existing = store.get(key);
    existing.onsuccess = () => {
      const row = existing.result as Entry | undefined;
      const current = typeof row?.value === 'string' ? row.value : null;
      committed = applyRowsPatch(current, upserts, removeIds, order, journalTime);
      store.put({ key, value: committed });
      bumpVersionsInTx(store, [key]);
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

function parseVersions(value: string | undefined): Map<string, { version: number; updatedAt: number }> {
  const out = new Map<string, { version: number; updatedAt: number }>();
  try {
    const parsed: unknown = value ? JSON.parse(value) : null;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return out;
    for (const [key, row] of Object.entries(parsed as Record<string, unknown>)) {
      if (!key.startsWith(PREFIX) || !row || typeof row !== 'object' || Array.isArray(row)) continue;
      const { version, updatedAt } = row as { version?: unknown; updatedAt?: unknown };
      if (typeof version === 'number' && Number.isInteger(version) && version >= 1 && typeof updatedAt === 'number' && Number.isFinite(updatedAt)) {
        out.set(key, { version, updatedAt });
      }
    }
  } catch {
    // A damaged counter row restarts from zero; the library values are untouched.
  }
  return out;
}

/** Replace this tab's version view with the meta row's contents. */
function applyVersionsRow(rows: readonly Entry[]): void {
  versions.clear();
  parseVersions(rows.find((row) => row.key === VERSIONS_KEY)?.value).forEach((row, key) => versions.set(key, row));
}

/**
 * Bump each key's version inside the caller's transaction, so the counter
 * commits or rolls back with the value it describes. The in-memory mirror
 * updates when the meta row is read; a transaction that aborts afterwards
 * corrects itself on the next launch.
 */
function bumpVersionsInTx(store: IDBObjectStore, keys: readonly string[]): void {
  const wanted = [...new Set(keys.filter((key) => key.startsWith(PREFIX)))];
  if (!wanted.length) return;
  const existing = store.get(VERSIONS_KEY);
  existing.onsuccess = () => {
    const row = existing.result as Entry | undefined;
    const meta = parseVersions(typeof row?.value === 'string' ? row.value : undefined);
    const now = Date.now();
    wanted.forEach((key) => meta.set(key, { version: (meta.get(key)?.version ?? 0) + 1, updatedAt: now }));
    store.put({ key: VERSIONS_KEY, value: JSON.stringify(Object.fromEntries(meta)) });
    meta.forEach((row, key) => versions.set(key, row));
  };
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

/** Copy legacy keys and replay journaled writes, verifying IndexedDB before removing their recovery copies. */
async function migrateLocalStorage(db: IDBDatabase): Promise<void> {
  const rows = await readEntries(db);
  const metaRow = rows.find((row) => row.key === MIGRATION_KEY);
  const meta = parseMigrationMeta(metaRow?.value);
  const firstMigration = !metaRow;
  const local = nativeLocalStorage();
  const legacy = new Map<string, string>();
  const journaled: Array<{ id: string; raw: string; entry: JournalOperation }> = [];
  if (local) {
    for (let i = 0; i < local.length; i += 1) {
      const key = local.key(i);
      const value = key ? local.getItem(key) : null;
      if (!key || value === null) continue;
      if (key.startsWith(PREFIX)) legacy.set(key, value);
      else if (key.startsWith(JOURNAL_PREFIX)) {
        const parsed = parseJournal(key, value);
        if (parsed) journaled.push({ ...parsed, raw: value });
      }
    }
  }
  journaled.sort((a, b) => a.entry.time - b.entry.time || a.entry.writer.localeCompare(b.entry.writer) || a.entry.seq - b.entry.seq);

  if (firstMigration && legacy.size) {
    // Another tab may be migrating at the same time and already committing
    // newer values; only fill keys IndexedDB does not have yet.
    await writeAbsentRaw([...legacy].map(([key, value]) => ({ key, value })));
    const copied = new Map((await readEntries(db)).map((row) => [row.key, row.value]));
    for (const [key, value] of legacy) {
      if (!copied.has(key)) throw new Error('IndexedDB migration could not be read back');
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

  // Operations interrupted by a reload carry their own merge base. Replaying
  // them here preserves deletes as deletes instead of treating a missing row as
  // one this tab had never seen. A replayed operation is durable even when its
  // originating tab is still alive, so its journal copy can always be removed;
  // keeping it for a live writer would replay the stale operation forever.
  let replayFailed = false;
  for (const { entry } of journaled) {
    try {
      if (entry.op === 'put' && typeof entry.value === 'string') {
        const committed = await writeMergedRaw(entry.key, entry.value, entry.base ?? null);
        if ((await readEntry(db, entry.key)) !== committed) throw new Error('IndexedDB journal replay could not be read back');
      } else if (entry.op === 'patch') {
        const committed = await writePatchRaw(entry.key, entry.upserts ?? [], entry.removeIds ?? [], entry.order ?? [], entry.time);
        if ((await readEntry(db, entry.key)) !== committed) throw new Error('IndexedDB journal replay could not be read back');
      } else if (entry.op === 'remove') {
        await writeRaw([], [entry.key]);
        if ((await readEntry(db, entry.key)) !== null) throw new Error('IndexedDB journal replay could not be read back');
      } else if (entry.op === 'clear') {
        await replaceRaw([]);
      }
    } catch (error) {
      // The saved IndexedDB library must still open. Leave every journal row in
      // place so a transient failure can finish in order on the next launch.
      replayFailed = true;
      notifyWriteFailure(entry.key, error);
      break;
    }
  }

  // Mark migration/replay complete before touching recovery copies. If writing
  // this marker fails, localStorage is still intact and the next launch tries again.
  await writeRaw([{ key: MIGRATION_KEY, value: JSON.stringify(meta) }]);
  try {
    // A pre-upgrade tab may have written since these were read. Keep any copy
    // that changed so the next launch imports it instead of losing it.
    legacy.forEach((value, key) => {
      if (local?.getItem(key) === value) local.removeItem(key);
    });
    if (!replayFailed) {
      journaled.forEach(({ id, raw }) => {
        if (local?.getItem(id) === raw) local.removeItem(id);
      });
    }
  } catch {
    // Keep going with IndexedDB; leftover copies replay idempotently or are
    // recognised by their migration fingerprint.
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
      durableValues.clear();
      const rows = await readEntries(database);
      for (const row of rows) {
        if (row.key.startsWith(PREFIX)) {
          cache.set(row.key, row.value);
          durableValues.set(row.key, row.value);
        }
      }
      applyVersionsRow(rows);
      mode = 'indexeddb';
    } catch (error) {
      // A write-side migration failure must not hide entries already saved in
      // IndexedDB. Only fall back to localStorage while its legacy library copy
      // is still present; otherwise open what can be read and let later writes
      // report their own failures through saveHealth.
      try {
        const local = nativeLocalStorage();
        let hasLegacyCopy = false;
        if (local) {
          for (let i = 0; i < local.length; i += 1) {
            if (local.key(i)?.startsWith(PREFIX)) {
              hasLegacyCopy = true;
              break;
            }
          }
        }
        if (!hasLegacyCopy && database) {
          ensureChannel();
          cache.clear();
          durableValues.clear();
          const rows = await readEntries(database);
          for (const row of rows) {
            if (row.key.startsWith(PREFIX)) {
              cache.set(row.key, row.value);
              durableValues.set(row.key, row.value);
            }
          }
          applyVersionsRow(rows);
          mode = 'indexeddb';
          return;
        }
      } catch {
        // Fall through to the pre-migration localStorage path.
      }
      void error;
      database?.close();
      database = null;
      cache.clear();
      versions.clear();
      parseVersions(nativeLocalStorage()?.getItem(VERSIONS_KEY) ?? undefined).forEach((row, key) => versions.set(key, row));
      // A failed initial migration leaves localStorage untouched, so the old library remains usable.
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
          durableValues.clear();
          const rows = await readEntries(database);
          for (const row of rows) {
            if (row.key.startsWith(PREFIX)) {
              cache.set(row.key, row.value);
              durableValues.set(row.key, row.value);
            }
          }
          applyVersionsRow(rows);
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
            if (stored === null) durableValues.delete(key);
            else durableValues.set(key, stored);
            const stamped = parseVersions((await readEntry(database, VERSIONS_KEY)) ?? undefined).get(key);
            if (stamped) versions.set(key, stamped);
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

/** The newest value known to be durable, not merely this tab's optimistic cache. */
function durableGet(key: string): string | null {
  return durableValues.get(key) ?? null;
}

/** The localStorage fallback's share of the version counter: memory first, the small meta row when it fits. */
function bumpVersionsLocal(keys: readonly string[]): void {
  const wanted = keys.filter((key) => key.startsWith(PREFIX));
  if (!wanted.length) return;
  const now = Date.now();
  wanted.forEach((key) => versions.set(key, { version: (versions.get(key)?.version ?? 0) + 1, updatedAt: now }));
  try {
    nativeLocalStorage()?.setItem(VERSIONS_KEY, JSON.stringify(Object.fromEntries(versions)));
  } catch {
    // The value write already succeeded; only the counter's durability is lost.
  }
}


function replaceRaw(entries: readonly Entry[]): Promise<void> {
  const db = database;
  if (!db) return Promise.reject(new Error('IndexedDB is not open'));
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, 'readwrite');
    const store = tx.objectStore(STORE);
    const keys = store.getAllKeys();
    keys.onsuccess = () => {
      const touched: string[] = entries.map((entry) => entry.key);
      for (const key of keys.result) {
        if (typeof key === 'string' && key.startsWith(PREFIX)) {
          store.delete(key);
          touched.push(key);
        }
      }
      entries.forEach((entry) => store.put(entry));
      // A restore or clear bumps every key it removes or replaces, tombstones included.
      bumpVersionsInTx(store, touched);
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
  bumpVersionsLocal([...before.keys(), ...entries.keys()]);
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
    // Every operation journaled before the restore committed was based on the
    // replaced library; replaying one on the next launch would undo the restore.
    clearJournalEntriesBefore(Date.now());
    cache.clear();
    durableValues.clear();
    clean.forEach((value, key) => {
      cache.set(key, value);
      durableValues.set(key, value);
    });
    broadcastReplace();
  });
}

/**
 * Delete every entry on behalf of "Delete everything" (#11). Other tabs'
 * pending journals are forgotten, but this tab's clear journal stays until
 * the wipe commits: closing the tab before the flush replays the clear on
 * the next launch instead of resurrecting the library from the uncommitted
 * removes. In localStorage mode the removes are synchronous already.
 */
export function clearAllClientStorageEntries(): void {
  if (mode === 'localstorage') {
    const local = nativeLocalStorage();
    if (local) {
      const keys: string[] = [];
      for (let i = 0; i < local.length; i += 1) {
        const key = local.key(i);
        if (key?.startsWith(PREFIX)) keys.push(key);
      }
      for (const key of keys) clientStorage.removeItem(key);
    }
    forgetClientStorageJournals();
    return;
  }
  const journalId = writeJournal({ op: 'clear', key: '' });
  pendingWriteByKey.clear(); // queued puts are superseded by the wipe
  forgetJournalSlotsExcept(new Set(journalId));
  cache.clear();
  broadcast(null, null);
  enqueue('', async () => {
    await replaceRaw([]);
    durableValues.clear();
    clearJournalEntry(journalId);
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
      bumpVersionsLocal([key]);
      return;
    }
    const base = durableGet(key);
    const version = ++writeVersion;
    writeVersions.set(key, version);
    const journalId = writeJournalForPut(key, value, base);
    cache.set(key, value);
    // Optimistic cross-tab sharing keeps row-level merges current. The commit
    // itself is three-way merged and other tabs re-read it, so a stale broadcast
    // cannot reintroduce the whole-list overwrite localStorage had.
    broadcast(key, value);
    const turn = {};
    pendingWriteByKey.set(key, turn);
    enqueue(key, async () => {
      if (pendingWriteByKey.get(key) !== turn) return; // superseded before starting (#4)
      pendingWriteByKey.delete(key);
      const committed = await writeMergedRaw(key, value, base);
      durableValues.set(key, committed);
      if (writeVersions.get(key) === version) clearJournalEntry(journalId);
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
      bumpVersionsLocal([key]);
      return;
    }
    const version = ++writeVersion;
    writeVersions.set(key, version);
    pendingWriteByKey.delete(key); // a queued put to this key is superseded by the removal
    const journalId = writeJournal({ op: 'remove', key });
    cache.delete(key);
    broadcast(key, null);
    enqueue(key, async () => {
      await writeRaw([], [key]);
      durableValues.delete(key);
      if (writeVersions.get(key) === version) clearJournalEntry(journalId);
      broadcastDurable(key);
    });
  },
  clear(): void {
    if (mode === 'localstorage') {
      const local = nativeLocalStorage();
      if (!local) throw new Error('No storage');
      const existed: string[] = [];
      for (let i = 0; i < local.length; i += 1) {
        const key = local.key(i);
        if (key?.startsWith(PREFIX)) existed.push(key);
      }
      local.clear();
      bumpVersionsLocal(existed);
      return;
    }
    const journalId = writeJournal({ op: 'clear', key: '' });
    pendingWriteByKey.clear(); // queued puts are superseded by the clear
    cache.clear();
    broadcast(null, null);
    enqueue('', async () => {
      await replaceRaw([]);
      durableValues.clear();
      clearJournalEntry(journalId);
      broadcastReplace();
    });
  }
};

/** Tests and migration diagnostics: which backing store this browser is using. */
export function clientStorageKind(): 'indexeddb' | 'localstorage' {
  return mode;
}

export type StorageVersion = { key: string; version: number; updatedAt: number };

/** One key's committed-change counter and last-change time, or null when it was never written. */
export function clientStorageVersion(key: string): StorageVersion | null {
  const row = versions.get(key);
  return row ? { key, ...row } : null;
}

/**
 * Every key's counter, tombstones for deleted keys included, ordered by key.
 * This is the change log a future sync (#290) reads to find what moved since
 * it last looked; nothing consumes it yet.
 */
export function clientStorageVersions(): StorageVersion[] {
  return [...versions].map(([key, row]) => ({ key, ...row })).sort((a, b) => a.key.localeCompare(b.key));
}
