/**
 * The browser library's one storage module. BlankLearn's logical keys stay the
 * same, but in a browser with IndexedDB their values live there instead of
 * localStorage. The module loads the key/value cache before the app renders,
 * then keeps a synchronous read cache because the study screens' stores are
 * synchronous; every write is queued to IndexedDB and broadcast to other tabs.
 */

import { mergeText } from './textMerge';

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
/** Key order for Storage.key(index), built lazily and dropped on every cache mutation. */
let cacheKeys: string[] | null = null;
const cacheSet = (key: string, value: string) => {
  cache.set(key, value);
  cacheKeys = null;
};
const cacheDelete = (key: string) => {
  if (cache.delete(key)) cacheKeys = null;
};
const cacheClear = () => {
  cache.clear();
  cacheKeys = null;
};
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
 * The write being committed per key. A write made meanwhile builds on that
 * value, not on the older one the database still held when it was made; without
 * this, this tab's own last keystroke would look like another tab's edit.
 */
const committing = new Map<string, { value: string; done: boolean }>();
/** Removals still queued: until one commits, the database holds a value this tab no longer shows. */
const pendingRemovals = new Map<string, object>();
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
  op: 'put' | 'remove' | 'clear' | 'patch' | 'oversize';
  key: string;
  value?: string;
  base?: string | null;
  upserts?: TableRow[];
  removeIds?: string[];
  order?: string[];
  /** Library epoch the writer belonged to (D2); absent on pre-epoch entries. */
  epoch?: number;
  /** The row an oversize marker could not journal (D3). */
  rowId?: string;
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

/**
 * The library epoch (D2): "Delete everything" and a backup restore replace
 * the whole library, so they stamp a new epoch — a monotonically increasing
 * integer plus the writer id — in a small synchronous record. The
 * localStorage key is the cross-tab source of truth every tab can read
 * before a commit; the IndexedDB meta row mirrors it inside the replacing
 * transaction. A tab that loaded an older epoch refuses further writes
 * (dropped, not save failures) and replay skips journal entries stamped
 * with an older epoch, so a stale tab can never resurrect replaced data.
 */
const EPOCH_KEY = 'blanklearn:epoch:v1';
const EPOCH_META_KEY = '__blanklearn_epoch_v1';
type EpochRecord = { epoch: number; writer: string };

function parseEpoch(text: string | null | undefined): EpochRecord | null {
  if (!text) return null;
  try {
    const parsed: unknown = JSON.parse(text);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      const row = parsed as Record<string, unknown>;
      const n = typeof row.epoch === 'number' ? row.epoch : typeof row.v === 'number' ? row.v : typeof row.n === 'number' ? row.n : NaN;
      if (Number.isFinite(n)) return { epoch: n, writer: typeof row.writer === 'string' ? row.writer : '' };
    }
  } catch {
    // Fall through to the plain forms below.
  }
  const plain = /^(\d+)(?:[:\n](.*))?$/.exec(text.trim());
  return plain ? { epoch: Number(plain[1]), writer: plain[2] ?? '' } : null;
}

/** The epoch this tab loaded or last adopted; it only ever moves forward. */
let ownEpoch: EpochRecord = storedEpoch() ?? { epoch: 0, writer: journalWriter };
/** The meta row's epoch as last read, so a new stamp stays monotonic without a read. */
let metaEpoch: EpochRecord | null = null;
const epochListeners = new Set<() => void>();

function storedEpoch(): EpochRecord | null {
  try {
    return parseEpoch(nativeLocalStorage()?.getItem(EPOCH_KEY));
  } catch {
    return null;
  }
}

/** Whole-library version for temporary local state that must not survive a replacement. */
export function storedEpochNumber(): number {
  return storedEpoch()?.epoch ?? 0;
}

/** True when another tab replaced the library after this tab loaded its epoch. */
export function libraryEpochStale(): boolean {
  return storedEpochNumber() > ownEpoch.epoch;
}

function notifyEpochListeners(): void {
  epochListeners.forEach((listener) => listener());
}

/** Subscribe to library-epoch changes (a replace elsewhere, or our own stamp). */
export function subscribeLibraryEpoch(listener: () => void): () => void {
  epochListeners.add(listener);
  return () => {
    epochListeners.delete(listener);
  };
}

// A native storage event is the backstop delivery path: it reaches tabs in
// localStorage mode and any tab whose broadcast was missed.
try {
  globalThis.window?.addEventListener('storage', (event: StorageEvent) => {
    if (event.key === EPOCH_KEY || event.key === null) notifyEpochListeners();
  });
} catch {
  // No window (a worker): cross-tab storage events cannot arrive anyway.
}

/** Stamp a new epoch for a whole-library replacement and adopt it in this tab. */
function stampNewEpoch(): EpochRecord {
  const record: EpochRecord = {
    epoch: Math.max(storedEpochNumber(), ownEpoch.epoch, metaEpoch?.epoch ?? 0) + 1,
    writer: journalWriter
  };
  ownEpoch = record;
  metaEpoch = record;
  try {
    nativeLocalStorage()?.setItem(EPOCH_KEY, JSON.stringify(record));
  } catch {
    // The IndexedDB meta row still carries the stamp for the next launch.
  }
  notifyEpochListeners();
  return record;
}

/**
 * Fold the meta row into this tab's view at load: the effective stored epoch
 * is the newer of the localStorage record and the meta row, the localStorage
 * record is repaired from the meta row when it fell behind, and this tab
 * adopts it (a tab loading now belongs to the current library).
 */
function syncEpochFromRows(rows: readonly Entry[]): EpochRecord {
  const meta = parseEpoch(rows.find((row) => row.key === EPOCH_META_KEY)?.value);
  const local = storedEpoch();
  const effective = meta && (!local || meta.epoch > local.epoch) ? meta : local;
  if (effective) {
    metaEpoch = effective;
    if (effective.epoch > ownEpoch.epoch) ownEpoch = effective;
    if (!local || effective.epoch > local.epoch) {
      try {
        nativeLocalStorage()?.setItem(EPOCH_KEY, JSON.stringify(effective));
      } catch {
        // The meta row remains the durable copy.
      }
    }
  }
  return effective ?? ownEpoch;
}

/** The error a leftover oversize marker reports through saveHealth (D3). */
function oversizeJournalError(): Error {
  try {
    return new DOMException('A large item could not be journaled', 'OversizeJournal');
  } catch {
    const error = new Error('A large item could not be journaled');
    error.name = 'OversizeJournal';
    return error;
  }
}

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
 * Write the small marker left when a value or a single row cannot be
 * journaled at all (D3). It rides in this writer's base slot for the key,
 * so the commit clears it with the operation's other slots, and a leftover
 * marker at replay is reported through saveHealth instead of the loss
 * staying silent. Returns the slot id either way so cleanup still runs.
 */
function writeOversizeMarker(key: string, rowId?: string): string {
  const id = journalKeyFor({ op: 'oversize', key });
  const entry: JournalOperation = {
    v: 1,
    writer: journalWriter,
    seq: ++journalSeq,
    time: Date.now(),
    op: 'oversize',
    key,
    epoch: ownEpoch.epoch,
    ...(rowId ? { rowId } : {})
  };
  try {
    nativeLocalStorage()?.setItem(id, JSON.stringify(entry));
  } catch {
    // No slot could hold even the marker; the commit's own failure path
    // still reports through saveHealth.
  }
  return id;
}

/**
 * Write a patch journal, splitting one that exceeds a single slot across
 * numbered part slots (#3): bulk imports are exactly the writes that take
 * longest to commit, so they need the crash copy most. Each part is a
 * complete patch carrying the full row order and a disjoint slice of the
 * upserts/removals, so replay applies them in seq order and lands on the
 * same collection. A part that still does not fit alone (one huge row, or
 * an order longer than a slot) cannot journal its row, so it leaves an
 * oversize marker (D3), but its removals still journal in a removes-only
 * chunk (W3-07), so staged deletions survive a crash even when the huge
 * row itself cannot.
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
    order,
    epoch: ownEpoch.epoch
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
    // removals still can, on their own. The dropped row leaves a small
    // marker instead of vanishing silently (D3): if the commit never
    // lands, replay reports it through saveHealth.
    writeRemovesOnly(removeIds);
    const marker = writeOversizeMarker(op.key, upserts[0]?.id);
    if (!ids.includes(marker)) ids.push(marker);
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
    const entry: JournalOperation = { v: 1, writer: journalWriter, seq, time: Date.now(), epoch: ownEpoch.epoch, ...op };
    const text = JSON.stringify(entry);
    // A whole-value journal row this large cannot fit in the small
    // synchronous journal anyway. Remove the superseded operation first:
    // replaying it after the larger committed write would restore stale bytes.
    // (Collection writes journal as patches above, chunked to fit.) The
    // oversize marker (D3) takes the slot instead, so a crash before the
    // commit lands is reported rather than silently losing the value.
    if (text.length > JOURNAL_MAX_CHARS) {
      clearJournalSlotsFor(op);
      return op.key.startsWith(PREFIX) ? [writeOversizeMarker(op.key)] : [];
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
    if (row.op !== 'put' && row.op !== 'remove' && row.op !== 'clear' && row.op !== 'patch' && row.op !== 'oversize') return null;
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

/**
 * Recently parsed list texts by their exact string. One write touches up
 * to three texts (the merge base, the outgoing value and the stored row),
 * so a one-entry cache evicted each before the next use and typing in a
 * large library re-parsed the whole list two to three times per keystroke.
 * Four entries hold one write's texts; more would only pin old copies of a
 * large library in memory.
 * Callers treat the rows as read-only.
 */
const rowsCache = new Map<string, TableRow[] | null>();
const ROWS_CACHE_LIMIT = 4;

/**
 * The rows in a stored list text, or null when it is not an id-keyed list.
 * Cached by exact text (see `rowsCache`): a write's merge base is usually
 * the previous write's text, so typing reuses parses instead of
 * re-parsing the whole list for the journal, the merge and the patch on
 * every keystroke. Callers treat the rows as read-only.
 */
function rowsWithIds(value: string | null): TableRow[] | null {
  if (value === null) return null;
  const cached = rowsCache.get(value);
  if (cached !== undefined) {
    rowsCache.delete(value);
    rowsCache.set(value, cached);
    return cached;
  }
  let rows: TableRow[] | null = null;
  try {
    const parsed: unknown = JSON.parse(value);
    if (Array.isArray(parsed) && parsed.every((row) => Boolean(row) && typeof row === 'object' && !Array.isArray(row) && typeof (row as TableRow).id === 'string')) {
      rows = parsed as TableRow[];
    }
  } catch {
    rows = null;
  }
  // A Map keeps insertion order, and a hit re-inserts, so the first key is the oldest.
  if (rowsCache.size >= ROWS_CACHE_LIMIT) rowsCache.delete(rowsCache.keys().next().value!);
  rowsCache.set(value, rows);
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

/**
 * A row two tabs changed at the same moment, usually a note being typed in
 * while the other tab stores an edit from another device: both texts, when
 * they can be put together. The newer row is otherwise taken whole.
 */
function withBothTexts(old: TableRow | undefined, shared: TableRow | undefined, own: TableRow | undefined, chosen: TableRow | undefined): TableRow | undefined {
  if (!old || !shared || !own || !chosen) return chosen;
  const field = typeof old.body === 'string' ? 'body' : 'sourceMarkdown';
  const [was, theirs, ours] = [old[field], shared[field], own[field]];
  if (typeof was !== 'string' || typeof theirs !== 'string' || typeof ours !== 'string') return chosen;
  const both = mergeText(was, ours, theirs);
  return both === null || both === chosen[field] ? chosen : { ...chosen, [field]: both };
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
      const chosen = withBothTexts(old, shared, own, ownAt !== null && sharedAt !== null && sharedAt > ownAt ? shared : own);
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
 * Three-way merge of one blank-id → answer map (#2, D1): for each blank, an
 * outgoing value equal to the base takes the stored value (so the other
 * tab's typing survives); anything else takes the outgoing value, including
 * a blank both tabs changed and a blank only this tab added. A blank this
 * side deleted (in the base, absent outgoing) is deleted only when the
 * stored side still equals the base; a stored edit to it is kept.
 * `storage.ts` merges typed sessions with this same helper.
 */
export function mergeAnswersByBlank<T>(
  base: Readonly<Record<string, T>> | undefined,
  stored: Readonly<Record<string, T>> | undefined,
  outgoing: Readonly<Record<string, T>> | undefined
): Record<string, T> {
  const b = base ?? {};
  const s = stored ?? {};
  const o = outgoing ?? {};
  const has = (record: Readonly<Record<string, T>>, id: string): boolean => Object.prototype.hasOwnProperty.call(record, id);
  const out: Record<string, T> = {};
  for (const id of new Set([...Object.keys(b), ...Object.keys(s), ...Object.keys(o)])) {
    if (has(o, id)) {
      if (!has(b, id) || !sameJson(o[id], b[id])) out[id] = o[id]!;
      else if (has(s, id)) out[id] = s[id]!;
    } else if (!has(b, id)) {
      if (has(s, id)) out[id] = s[id]!;
    } else if (has(s, id) && !sameJson(s[id], b[id])) {
      out[id] = s[id]!;
    }
  }
  return out;
}

/**
 * Merge the active answers of the set that lost a cross-set active-session
 * merge into that set's stash. When the common base had that same set open,
 * its active answers are the three-way base: untouched generated placeholders
 * do not overwrite typing another tab already stashed, while a deliberate
 * clear still differs from the base and lands. Without that base there is no
 * way to tell an untouched empty placeholder from a deliberate clear, so only
 * non-empty losing answers may add to the existing stash.
 */
function mergeLosingSetAnswers(
  baseActiveAnswers: Readonly<Record<string, string>> | undefined,
  stashedAnswers: Readonly<Record<string, string>> | undefined,
  losingAnswers: Readonly<Record<string, string>>
): Record<string, string> {
  if (baseActiveAnswers !== undefined) {
    const merged = mergeAnswersByBlank(baseActiveAnswers, stashedAnswers, losingAnswers);
    // Unchanged active answers are still the losing set's state. Seed only
    // keys the three-way merge did not resolve, so placeholders cannot cover
    // an answer another tab already stashed.
    for (const [id, value] of Object.entries(losingAnswers)) {
      if (!Object.prototype.hasOwnProperty.call(merged, id)) merged[id] = value;
    }
    return merged;
  }
  const merged: Record<string, string> = { ...(stashedAnswers ?? {}) };
  for (const [id, value] of Object.entries(losingAnswers)) {
    if (value !== '') merged[id] = value;
  }
  return merged;
}

/**
 * Merge a study session another tab saved over ours (#2, D1). Fields this
 * write did not change since the base take the stored value, while `answers`
 * and each `answersBySet[setId].answers` merge per blank against the base
 * (see mergeAnswersByBlank), so two tabs studying the same set keep both
 * tabs' typed answers. An entry whose answers end up empty and that this
 * write deleted is removed; `blanks` metadata takes this write's when it
 * changed them, else the stored entry's.
 */
function mergeSessionText(base: string | null, current: string, next: string): string | null {
  const nextObject = parseRecord(next);
  const currentObject = parseRecord(current);
  if (!isSessionObject(nextObject) || !isSessionObject(currentObject)) return null;
  const baseObject = parseRecord(base) ?? {};
  const asRecord = (value: unknown): Record<string, unknown> =>
    value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
  const mergedSetId = sameJson(nextObject.setId, baseObject.setId) ? currentObject.setId : nextObject.setId;
  const sameActiveSet = sameJson(nextObject.setId ?? null, currentObject.setId ?? null);
  const activeFromNext = sameJson(mergedSetId ?? null, nextObject.setId ?? null);
  const merged: Record<string, unknown> = {};
  for (const key of [...Object.keys(nextObject), ...Object.keys(currentObject), ...Object.keys(baseObject)]) {
    if (key in merged) continue;
    if (key === 'answers') {
      if ('answers' in nextObject || 'answers' in currentObject) {
        // Blank ids restart at BL000001 in every set, so merging by id across
        // two tabs studying different sets would copy one set's answer into
        // the other (#375): merge only while both writes are for the same set;
        // otherwise the active answers belong to the side whose set won the merge.
        merged.answers = sameActiveSet
          ? mergeAnswersByBlank(asRecord(baseObject.answers), asRecord(currentObject.answers), asRecord(nextObject.answers))
          : activeFromNext
            ? asRecord(nextObject.answers)
            : asRecord(currentObject.answers);
      }
      continue;
    }
    if (key === 'answersBySet') {
      const baseBySet = asRecord(baseObject.answersBySet);
      const storedBySet = asRecord(currentObject.answersBySet);
      const nextBySet = asRecord(nextObject.answersBySet);
      const bySet: Record<string, unknown> = {};
      // Sessions in memory can hold full blank objects while the parsed base
      // holds only id and range. Compare the stored identity, not the
      // incidental object shape, so a reload does not look like a regeneration.
      const blankPlaces = (value: unknown) =>
        Array.isArray(value)
          ? value.map((blank) => {
              const row = asRecord(blank);
              const range = asRecord(row.range);
              return [row.blankId, range.start, range.end];
            })
          : undefined;
      for (const setId of new Set([...Object.keys(baseBySet), ...Object.keys(storedBySet), ...Object.keys(nextBySet)])) {
        const present = (map: Record<string, unknown>): boolean => Object.prototype.hasOwnProperty.call(map, setId);
        const baseEntry = present(baseBySet) ? asRecord(baseBySet[setId]) : undefined;
        const storedEntry = present(storedBySet) ? asRecord(storedBySet[setId]) : undefined;
        const nextEntry = present(nextBySet) ? asRecord(nextBySet[setId]) : undefined;
        const answers = mergeAnswersByBlank(
          baseEntry ? asRecord(baseEntry.answers) : undefined,
          storedEntry ? asRecord(storedEntry.answers) : undefined,
          nextEntry ? asRecord(nextEntry.answers) : undefined
        );
        if (!Object.keys(answers).length && baseEntry && !nextEntry) continue;
        const blanksFrom = nextEntry && !sameJson(blankPlaces(nextEntry.blanks), blankPlaces(baseEntry?.blanks)) ? nextEntry : storedEntry;
        const shaped: Record<string, unknown> = { ...(blanksFrom ?? nextEntry ?? storedEntry ?? {}), answers };
        const blanks = blanksFrom?.blanks ?? nextEntry?.blanks ?? storedEntry?.blanks ?? baseEntry?.blanks;
        if (blanks !== undefined) shaped.blanks = blanks;
        bySet[setId] = shaped;
      }
      if (Object.keys(bySet).length || 'answersBySet' in nextObject || 'answersBySet' in currentObject) merged.answersBySet = bySet;
      continue;
    }
    const chosen = sameJson(nextObject[key], baseObject[key]) ? currentObject[key] : nextObject[key];
    if (chosen !== undefined) merged[key] = chosen;
  }
  if (!sameActiveSet) {
    // The active open session is one coherent unit: set id, exact grading
    // input, exercise, answers, grade, retry state, notes and difficulty all
    // belong to the side whose set won. Only the draft and saved-set answers
    // merge independently. Picking active fields one by one can grade one
    // set with another set's answers or feedback (#375).
    const winning = activeFromNext ? nextObject : currentObject;
    const independent = { answersBySet: merged.answersBySet, draftMarkdown: merged.draftMarkdown };
    Object.assign(merged, winning, independent);
    const losing = activeFromNext ? currentObject : nextObject;
    const losingSetId = typeof losing.setId === 'string' ? losing.setId : null;
    const typed = Object.fromEntries(
      Object.entries(asRecord(losing.answers)).filter(([, value]) => typeof value === 'string')
    ) as Record<string, string>;
    if (losingSetId && Object.keys(typed).length) {
      const bySet = asRecord(merged.answersBySet);
      const existing = asRecord(bySet[losingSetId]);
      const exercise = asRecord(losing.exercise);
      const blanks = Array.isArray(exercise.blanks) ? exercise.blanks : existing.blanks;
      const baseStash = asRecord(asRecord(baseObject.answersBySet)[losingSetId]);
      const baseAnswers = baseObject.setId === losingSetId
        ? asRecord(baseObject.answers) as Record<string, string>
        : Object.keys(baseStash).length
          ? asRecord(baseStash.answers) as Record<string, string>
          : undefined;
      const shaped: Record<string, unknown> = {
        ...existing,
        answers: mergeLosingSetAnswers(baseAnswers, asRecord(existing.answers) as Record<string, string>, typed)
      };
      shaped.blanks = blanks ?? [];
      bySet[losingSetId] = shaped;
      merged.answersBySet = bySet;
    }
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
  // Only the two rows this needs: the whole library is read once, after this,
  // and reading it twice doubled the memory a library full of photos opens with.
  const rows: Entry[] = [];
  for (const key of [EPOCH_META_KEY, MIGRATION_KEY]) {
    const value = await readEntry(db, key);
    if (value !== null) rows.push({ key, value });
  }
  // This tab loads into the current library: adopt the effective stored
  // epoch (localStorage record or meta row, whichever is newer) before
  // replay decides which journal entries belong to it (D2).
  const storedEpochRecord = syncEpochFromRows(rows);
  if (storedEpochRecord.epoch > 0) {
    try {
      await writeRaw([{ key: EPOCH_META_KEY, value: JSON.stringify(storedEpochRecord) }]);
    } catch {
      // The localStorage record still carries the epoch for this launch.
    }
  }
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
      // The epoch record shares the prefix but is not a library entry: it
      // must neither migrate into IndexedDB nor be removed as a legacy copy.
      if (key.startsWith(PREFIX) && key !== EPOCH_KEY) legacy.set(key, value);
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
    // Entries stamped with an older epoch than the stored one belong to a
    // library that was replaced (D2): replaying them would resurrect it.
    // Entries from before epochs existed carry no stamp: they count as epoch 0,
    // so they still replay until the first replace and never after it.
    if ((typeof entry.epoch === 'number' ? entry.epoch : 0) < storedEpochRecord.epoch) continue;
    // A leftover oversize marker (D3) applies nothing; it reports through
    // saveHealth that a large item may not have saved before the close.
    if (entry.op === 'oversize') {
      notifyWriteFailure(entry.key, oversizeJournalError());
      continue;
    }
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
      cacheClear();
      durableValues.clear();
      const rows = await readEntries(database);
      for (const row of rows) {
        if (row.key.startsWith(PREFIX) && row.key !== EPOCH_KEY) {
          cacheSet(row.key, row.value);
          durableValues.set(row.key, row.value);
        }
      }
      applyVersionsRow(rows);
      syncEpochFromRows(rows);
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
            if (local.key(i)?.startsWith(PREFIX) && local.key(i) !== EPOCH_KEY) {
              hasLegacyCopy = true;
              break;
            }
          }
        }
        if (!hasLegacyCopy && database) {
          ensureChannel();
          cacheClear();
          durableValues.clear();
          const rows = await readEntries(database);
          for (const row of rows) {
            if (row.key.startsWith(PREFIX) && row.key !== EPOCH_KEY) {
              cacheSet(row.key, row.value);
              durableValues.set(row.key, row.value);
            }
          }
          applyVersionsRow(rows);
          syncEpochFromRows(rows);
          mode = 'indexeddb';
          return;
        }
      } catch {
        // Fall through to the pre-migration localStorage path.
      }
      void error;
      database?.close();
      database = null;
      cacheClear();
      versions.clear();
      parseVersions(nativeLocalStorage()?.getItem(VERSIONS_KEY) ?? undefined).forEach((row, key) => versions.set(key, row));
      // A failed initial migration leaves localStorage untouched, so the old library remains usable.
      mode = 'localstorage';
    }
  })();
  return initPromise;
}

const localChangeListeners = new Set<(key: string | null) => void>();

/** Hear of every change this tab makes to the IndexedDB library (null: all of it). Other tabs hear of their own. */
export function onLocalStorageChange(listener: (key: string | null) => void): () => void {
  localChangeListeners.add(listener);
  return () => localChangeListeners.delete(listener);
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
          cacheClear();
          durableValues.clear();
          const rows = await readEntries(database);
          for (const row of rows) {
            if (row.key.startsWith(PREFIX) && row.key !== EPOCH_KEY) {
              cacheSet(row.key, row.value);
              durableValues.set(row.key, row.value);
            }
          }
          applyVersionsRow(rows);
          // The replacing tab stamped a new epoch (D2); this tab keeps its
          // older remembered epoch and turns stale instead of adopting it.
          // The meta row only repairs the localStorage record if it lagged.
          const metaRecord = parseEpoch(rows.find((row) => row.key === EPOCH_META_KEY)?.value);
          if (metaRecord) {
            metaEpoch = metaRecord;
            const local = storedEpoch();
            if (!local || metaRecord.epoch > local.epoch) {
              try {
                nativeLocalStorage()?.setItem(EPOCH_KEY, JSON.stringify(metaRecord));
              } catch {
                // The meta row remains readable at the next load.
              }
            }
          }
          notifyEpochListeners();
          emitStorageEvent(null, null);
        });
        return;
      }
      if (message.key === null) {
        cacheClear();
        // A clear elsewhere stamped a new epoch (D2): re-check ours.
        notifyEpochListeners();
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
            if (stored === null) cacheDelete(key);
            else cacheSet(key, stored);
            emitStorageEvent(key, stored);
          } catch {
            // A later write notice or reload can refresh the key again.
          }
        });
        return;
      }
      if (message.value === null) cacheDelete(message.key);
      else if (typeof message.value === 'string') cacheSet(message.key, message.value);
      else return;
      emitStorageEvent(message.key, message.value);
    };
  }
  return channel;
}

function broadcast(key: string | null, value: string | null): void {
  localChangeListeners.forEach((listener) => listener(key));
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
  const clean = new Map(Object.entries(entries).filter(([key, value]) => key.startsWith(PREFIX) && key !== EPOCH_KEY && typeof value === 'string'));
  await initClientStorage();
  if (clientStorageKind() === 'localstorage') {
    replaceLocalStorage(clean);
    // The replacement landed; stamp its epoch (D2) for other tabs to refuse.
    stampNewEpoch();
    return;
  }
  await runQueued(async () => {
    // Stamp the new epoch in the same breath as the replacement (D2): other
    // tabs refuse writes from here on, and journal replay skips entries from
    // the replaced library. A refused restore rolls the stamp back.
    const previousEpochText = (() => {
      try {
        return nativeLocalStorage()?.getItem(EPOCH_KEY) ?? null;
      } catch {
        return null;
      }
    })();
    const previousOwnEpoch = ownEpoch;
    const previousMetaEpoch = metaEpoch;
    const record = stampNewEpoch();
    try {
      await replaceRaw([
        ...[...clean].map(([key, value]) => ({ key, value })),
        { key: EPOCH_META_KEY, value: JSON.stringify(record) }
      ]);
    } catch (error) {
      try {
        const local = nativeLocalStorage();
        if (previousEpochText === null) local?.removeItem(EPOCH_KEY);
        else local?.setItem(EPOCH_KEY, previousEpochText);
      } catch {
        // Best effort; the meta row still holds the previous epoch.
      }
      ownEpoch = previousOwnEpoch;
      metaEpoch = previousMetaEpoch;
      notifyEpochListeners();
      throw error;
    }
    // Every operation journaled before the restore committed was based on the
    // replaced library; replaying one on the next launch would undo the restore.
    clearJournalEntriesBefore(Date.now());
    cacheClear();
    durableValues.clear();
    clean.forEach((value, key) => {
      cacheSet(key, value);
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
  // Stamp the new epoch first (D2): from here other tabs refuse writes and
  // replay skips their journals, and this tab adopts the epoch so its own
  // wipe below is not refused. The epoch record itself survives the wipe.
  const record = stampNewEpoch();
  if (mode === 'localstorage') {
    const local = nativeLocalStorage();
    if (local) {
      const keys: string[] = [];
      for (let i = 0; i < local.length; i += 1) {
        const key = local.key(i);
        if (key?.startsWith(PREFIX) && key !== EPOCH_KEY) keys.push(key);
      }
      for (const key of keys) clientStorage.removeItem(key);
    }
    forgetClientStorageJournals();
    return;
  }
  const journalId = writeJournal({ op: 'clear', key: '' });
  pendingWriteByKey.clear(); // queued puts are superseded by the wipe
  forgetJournalSlotsExcept(new Set(journalId));
  cacheClear();
  broadcast(null, null);
  enqueue('', async () => {
    await replaceRaw([{ key: EPOCH_META_KEY, value: JSON.stringify(record) }]);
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
    if (index < 0 || index >= cache.size) return null;
    if (!cacheKeys) cacheKeys = [...cache.keys()];
    return cacheKeys[index] ?? null;
  },
  getItem(key: string): string | null {
    if (mode === 'localstorage') return nativeLocalStorage()?.getItem(key) ?? null;
    return cachedGet(key);
  },
  setItem(key: string, value: string): void {
    // A tab whose library was replaced in another tab refuses writes (D2):
    // dropped silently here, never reported as a save failure; the epoch
    // notice tells the learner to reload.
    if (libraryEpochStale()) {
      notifyEpochListeners();
      return;
    }
    if (mode === 'localstorage') {
      const local = nativeLocalStorage();
      if (!local) throw new Error('No storage');
      local.setItem(key, value);
      bumpVersionsLocal([key]);
      return;
    }
    const base = durableGet(key);
    const after = committing.get(key);
    const version = ++writeVersion;
    writeVersions.set(key, version);
    const journalId = writeJournalForPut(key, value, base);
    cacheSet(key, value);
    // Optimistic cross-tab sharing keeps row-level merges current. The commit
    // itself is three-way merged and other tabs re-read it, so a stale broadcast
    // cannot reintroduce the whole-list overwrite localStorage had.
    broadcast(key, value);
    const turn = {};
    pendingWriteByKey.set(key, turn);
    enqueue(key, async () => {
      if (pendingWriteByKey.get(key) !== turn) return; // superseded before starting (#4)
      pendingWriteByKey.delete(key);
      // Backstop (D2): the library may have been replaced while this write
      // queued. The journal entry carries the older epoch, so replay skips it.
      if (libraryEpochStale()) {
        notifyEpochListeners();
        return;
      }
      const mine = { value, done: false };
      committing.set(key, mine);
      let committed: string;
      try {
        committed = await writeMergedRaw(key, value, after?.done ? after.value : base);
        mine.done = true;
      } finally {
        committing.delete(key);
      }
      durableValues.set(key, committed);
      if (writeVersions.get(key) === version) clearJournalEntry(journalId);
      if (writeVersions.get(key) === version && cachedGet(key) !== committed) {
        cacheSet(key, committed);
        emitStorageEvent(key, committed);
      }
      broadcastDurable(key);
    });
  },
  removeItem(key: string): void {
    if (libraryEpochStale()) {
      notifyEpochListeners();
      return;
    }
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
    cacheDelete(key);
    broadcast(key, null);
    const turn = {};
    pendingRemovals.set(key, turn);
    enqueue(key, async () => {
      if (pendingRemovals.get(key) === turn) pendingRemovals.delete(key);
      if (libraryEpochStale()) {
        notifyEpochListeners();
        return;
      }
      await writeRaw([], [key]);
      durableValues.delete(key);
      if (writeVersions.get(key) === version) clearJournalEntry(journalId);
      broadcastDurable(key);
    });
  },
  clear(): void {
    if (libraryEpochStale()) {
      notifyEpochListeners();
      return;
    }
    // Clearing the whole library is a replacement (D2): stamp its epoch.
    const record = stampNewEpoch();
    if (mode === 'localstorage') {
      const local = nativeLocalStorage();
      if (!local) throw new Error('No storage');
      const existed: string[] = [];
      for (let i = 0; i < local.length; i += 1) {
        const key = local.key(i);
        if (key?.startsWith(PREFIX)) existed.push(key);
      }
      local.clear();
      stampNewEpoch();
      bumpVersionsLocal(existed);
      return;
    }
    const journalId = writeJournal({ op: 'clear', key: '' });
    pendingWriteByKey.clear(); // queued puts are superseded by the clear
    cacheClear();
    broadcast(null, null);
    enqueue('', async () => {
      await replaceRaw([{ key: EPOCH_META_KEY, value: JSON.stringify(record) }]);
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
 * For diagnostics: account sync compares contents instead (sync/engine.ts).
 */
export function clientStorageVersions(): StorageVersion[] {
  return [...versions].map(([key, row]) => ({ key, ...row })).sort((a, b) => a.key.localeCompare(b.key));
}

/** Store a value account sync fetched, and tell this tab's screens as if another tab had changed it. */
export function writeSyncedValue(key: string, value: string | null): void {
  if (value === null) clientStorage.removeItem(key);
  else clientStorage.setItem(key, value);
  emitStorageEvent(key, clientStorage.getItem(key));
}

/** Wait for queued writes, then say whether what this tab shows for a key is what the database holds. */
export async function storedDurably(keys: readonly string[]): Promise<(key: string) => boolean> {
  await flushClientStorage();
  const late = new Set(keys.filter((key) => pendingWriteByKey.has(key) || pendingRemovals.has(key) || cachedGet(key) !== durableGet(key)));
  return (key) => !late.has(key);
}

/**
 * Read the library again from the database. Another tab's commits normally
 * arrive by message, a moment later; account sync compares the library with
 * what that tab last synced, so it can't work from a copy that is behind.
 */
export function rereadClientStorage(): Promise<void> {
  return runQueued(async () => {
    const before = new Map(writeVersions);
    const rows = (await readEntries(database!)).filter((row) => row.key.startsWith(PREFIX) && row.key !== EPOCH_KEY);
    const found = new Map(rows.map((row) => [row.key, row.value]));
    for (const key of new Set([...cache.keys(), ...found.keys()])) {
      const value = found.get(key) ?? null;
      if (value === null) durableValues.delete(key);
      else durableValues.set(key, value);
      // A write this tab made meanwhile, or has queued, is newer than that read.
      if (writeVersions.get(key) !== before.get(key) || pendingWriteByKey.has(key) || pendingRemovals.has(key) || cachedGet(key) === value) continue;
      if (value === null) cacheDelete(key);
      else cacheSet(key, value);
      emitStorageEvent(key, value);
    }
  });
}
