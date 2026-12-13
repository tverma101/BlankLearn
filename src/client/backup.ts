/**
 * Everything BlankLearn keeps in this browser, as one file the learner can
 * download and restore on another device. Work is saved in this browser's IndexedDB
 * (not cookies, which would be sent to the server with every request and
 * hold only 4 KB). AI keys are never in browser key/value storage, so never in a backup.
 */

import { clearAllClientStorageEntries, clientStorage, forgetClientStorageJournals, replaceClientStorageEntries } from './clientStorage';
import { parseDeck } from './decks';
import { parseFolder } from './folders';
import { parseNote } from './notes';
import { parseQuiz } from './quizzes';
import { parseRecent } from './recent';
import { parseSettings } from './settings';

export const BACKUP_ALL_FORMAT = 'blanklearn-backup-v1';
const PREFIX = 'blanklearn:';
/** Keys a backup may restore. Anything else in a file is ignored. */
const ALLOWED = [
  /^blanklearn:v1$/,
  /^blanklearn:recent:v1$/,
  /^blanklearn:set:v1:[a-z0-9]{6,24}$/,
  /^blanklearn:media:v1:[a-z0-9]{6,24}$/,
  /^blanklearn:(?:folders|notes|quizzes|decks):v1$/,
  /^blanklearn:settings:v1$/,
  /^blanklearn:speech:v1$/,
  /^blanklearn:chat:v1$/,
  /^blanklearn:chat:v2$/,
  /^blanklearn:create:v1$/,
  /^blanklearn:create:v2$/,
  /^blanklearn:appearance$/,
  /^blanklearn:theme$/,
  /^blanklearn:rail$/,
  /^blanklearn:library-sort$/,
  /^blanklearn:library-filter$/,
  /^blanklearn:pickup-hidden:v1$/,
  /^blanklearn:chat-model:v1$/,
  /^blanklearn:memory:v1$/
];
const MAX_VALUE_CHARS = 2_000_000;
/** The Library's sets and notes have no cap (#191), so each may fill the browser's whole quota. */
const MAX_LIBRARY_CHARS = 60_000_000;
// A set's progress entry can carry a saved test draft whose request holds the
// whole source notes, so it gets the library cap too: dropping it on restore
// would lose the learner's card edits along with the draft.
const maxCharsFor = (key: string) =>
  // Chat and Create histories grow without a library-style cap in the app
  // itself, so the generic value cap would silently drop a long history.
  key === 'blanklearn:recent:v1' ||
  key === 'blanklearn:notes:v1' ||
  key === 'blanklearn:quizzes:v1' ||
  key === 'blanklearn:decks:v1' ||
  key === 'blanklearn:chat:v1' ||
  key === 'blanklearn:chat:v2' ||
  key === 'blanklearn:create:v1' ||
  key === 'blanklearn:create:v2' ||
  key.startsWith('blanklearn:set:v1:')
    ? MAX_LIBRARY_CHARS
    : MAX_VALUE_CHARS;

type StorageLike = Pick<Storage, 'getItem' | 'setItem' | 'removeItem' | 'key'> & { readonly length: number };

function storage(): StorageLike | null {
  return clientStorage;
}

/** Every BlankLearn key in this browser. */
export function ownKeys(store: StorageLike | null = storage()): string[] {
  if (!store) return [];
  const keys: string[] = [];
  for (let i = 0; i < store.length; i += 1) {
    const key = store.key(i);
    if (key?.startsWith(PREFIX)) keys.push(key);
  }
  return keys.sort();
}

export type FullBackup = {
  format: typeof BACKUP_ALL_FORMAT;
  exportedAt: string;
  entries: Record<string, string>;
  /** Keys in the file that a restore will leave out (unknown, or too large). Empty for backups this app wrote. */
  dropped: string[];
  /** Collection keys whose rows were partly unreadable: only the readable rows are kept, and the restore dialog says so. */
  partial?: string[];
  /** Chat pictures left out of this backup (their bytes live outside the entries). Count only. */
  chatImagesOmitted?: number;
};

const DROPPED_LABELS: Record<string, string> = {
  'blanklearn:v1': 'the open set and unsent draft',
  'blanklearn:recent:v1': 'the library list (all sets’ notes)',
  'blanklearn:folders:v1': 'folders',
  'blanklearn:notes:v1': 'notes',
  'blanklearn:quizzes:v1': 'quizzes',
  'blanklearn:decks:v1': 'presentations',
  'blanklearn:settings:v1': 'settings',
  'blanklearn:speech:v1': 'speech preferences',
  'blanklearn:chat:v1': 'chat history',
  'blanklearn:chat:v2': 'chat history',
  'blanklearn:create:v1': 'saved Create work',
  'blanklearn:create:v2': 'saved Create work',
  'blanklearn:appearance': 'appearance',
  'blanklearn:theme': 'appearance',
  'blanklearn:rail': 'sidebar state',
  'blanklearn:library-sort': 'library sort order',
  'blanklearn:library-filter': 'the library type filter',
  'blanklearn:pickup-hidden:v1': 'the cleared Pick up list',
  'blanklearn:chat-model:v1': 'the Ask AI model choice',
  'blanklearn:memory:v1': 'memory'
};

/**
 * The rows of a collection entry that its own parser accepts, or null when the
 * entry is not a readable list at all. A backup is untrusted input: a truncated
 * or hand-edited entry must never reach storage, where the collection decode
 * would quietly turn it into an empty library.
 */
function survivingRows(key: string, text: string): { rows: unknown[]; rawLength: number } | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return null;
  }
  if (!Array.isArray(parsed)) return null;
  const rows = ((): unknown[] => {
    switch (key) {
      case 'blanklearn:recent:v1':
        return parseRecent(text);
      case 'blanklearn:notes:v1':
        return parsed.map(parseNote).filter((row) => row !== null);
      case 'blanklearn:quizzes:v1':
        return parsed.map(parseQuiz).filter((row) => row !== null);
      case 'blanklearn:decks:v1':
        return parsed.map(parseDeck).filter((row) => row !== null);
      case 'blanklearn:folders:v1':
        return parsed.map(parseFolder).filter((row) => row !== null);
      default:
        return parsed;
    }
  })();
  return { rows, rawLength: parsed.length };
}

const isCollectionKey = (key: string): boolean =>
  key === 'blanklearn:recent:v1' ||
  key === 'blanklearn:notes:v1' ||
  key === 'blanklearn:quizzes:v1' ||
  key === 'blanklearn:decks:v1' ||
  key === 'blanklearn:folders:v1';

/**
 * Validate one collection entry before it may touch storage. `cleaned` is set
 * only when some rows had to be dropped, so a sound entry restores byte for byte.
 */
function checkedCollectionEntry(key: string, value: string): { cleaned: string | null; droppedRows: boolean } | null {
  const read = survivingRows(key, value);
  if (read === null) return null;
  if (read.rows.length === read.rawLength) return { cleaned: null, droppedRows: false };
  return { cleaned: JSON.stringify(read.rows), droppedRows: true };
}

/** What a backup holds, as "3 sets, 1 note"; empty when it has no sets, notes, quizzes or folders. */
export function backupContents(backup: Pick<FullBackup, 'entries'>): string {
  const count = (key: string): number => {
    const text = backup.entries[key];
    if (text === undefined) return 0;
    // Count only rows the collection parser would keep, so the preview never
    // promises notes a restore would silently drop.
    return survivingRows(key, text)?.rows.length ?? 0;
  };
  const parts: Array<[number, string, string]> = [
    [count('blanklearn:recent:v1'), 'set', 'sets'],
    [count('blanklearn:notes:v1'), 'note', 'notes'],
    [count('blanklearn:quizzes:v1'), 'quiz', 'quizzes'],
    [count('blanklearn:decks:v1'), 'presentation', 'presentations'],
    [count('blanklearn:folders:v1'), 'folder', 'folders']
  ];
  return parts
    .filter(([n]) => n > 0)
    .map(([n, one, many]) => `${n} ${n === 1 ? one : many}`)
    .join(', ');
}

/** Plain-language names for backup entries a restore will leave out, grouped where a file could hold many. */
export function droppedEntryLabels(dropped: readonly string[]): string[] {
  const labels: string[] = [];
  const seen = new Set<string>();
  let setCount = 0;
  let imageCount = 0;
  let unknownCount = 0;
  for (const key of dropped) {
    const isSet = key.startsWith('blanklearn:set:v1:');
    if (isSet || key.startsWith('blanklearn:media:v1:')) {
      if (isSet) setCount += 1;
      else imageCount += 1;
      continue;
    }
    const label = Object.hasOwn(DROPPED_LABELS, key) ? DROPPED_LABELS[key] : undefined;
    if (!label) {
      unknownCount += 1;
      continue;
    }
    if (!seen.has(label)) {
      seen.add(label);
      labels.push(label);
    }
  }
  if (setCount) labels.push(`progress for ${setCount} ${setCount === 1 ? 'set' : 'sets'}`);
  if (imageCount) labels.push(`${imageCount} card ${imageCount === 1 ? 'image' : 'images'}`);
  if (unknownCount) labels.push(`${unknownCount} unrecognised ${unknownCount === 1 ? 'entry' : 'entries'}`);
  return labels;
}

function cleanEntry(key: string, value: string): string {
  return key === 'blanklearn:settings:v1' ? JSON.stringify(parseSettings(value)) : value;
}

/** `unsaved` holds work the browser refused to store; it wins over what is stored. */
export function buildFullBackup(
  now = new Date(),
  store: StorageLike | null = storage(),
  unsaved: Record<string, string> = {}
): string {
  const entries: Record<string, string> = {};
  for (const key of ownKeys(store)) {
    const value = store?.getItem(key);
    if (typeof value === 'string' && ALLOWED.some((re) => re.test(key))) entries[key] = cleanEntry(key, value);
  }
  for (const [key, value] of Object.entries(unsaved)) {
    if (ALLOWED.some((re) => re.test(key))) entries[key] = cleanEntry(key, value);
  }
  const chatImagesOmitted = countChatImageRefs(entries);
  const backup: FullBackup = {
    format: BACKUP_ALL_FORMAT,
    exportedAt: now.toISOString(),
    entries,
    dropped: [],
    partial: [],
    ...(chatImagesOmitted ? { chatImagesOmitted } : {})
  };
  return `${JSON.stringify({ format: backup.format, exportedAt: backup.exportedAt, entries: backup.entries, ...(chatImagesOmitted ? { chatImagesOmitted } : {}) })}\n`;
}

/** Distinct chat picture ids referenced by the kept entries (their bytes are not part of a backup). */
function countChatImageRefs(entries: Readonly<Record<string, string>>): number {
  const ids = new Set<string>();
  for (const value of Object.values(entries)) {
    for (const match of value.matchAll(/"(?:images|audio)":\[([^\]]*)\]/g)) {
      for (const id of match[1]!.matchAll(/"id":"([a-z0-9]{6,24})"/g)) ids.add(id[1]!);
    }
  }
  return ids.size;
}

/** Read a full backup, keeping only keys BlankLearn knows. Null when the text isn't one. */
export function parseFullBackup(text: string): FullBackup | null {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return null;
  }
  if (!value || typeof value !== 'object') return null;
  const v = value as Partial<FullBackup>;
  // An array would pass the object check and read as an empty backup,
  // whose restore then deletes everything the learner has.
  if (v.format !== BACKUP_ALL_FORMAT || !v.entries || typeof v.entries !== 'object' || Array.isArray(v.entries)) return null;
  const entries: Record<string, string> = {};
  const dropped: string[] = [];
  const partial: string[] = [];
  for (const [key, val] of Object.entries(v.entries)) {
    if (typeof val !== 'string' || val.length > maxCharsFor(key) || !ALLOWED.some((re) => re.test(key))) {
      dropped.push(key);
      continue;
    }
    if (isCollectionKey(key)) {
      // Validate the inner payload before anything is stored: an entry that
      // is not a readable list is left out entirely, and one whose rows only
      // partly read keeps just the readable rows — both are reported in the
      // restore dialog instead of silently emptying a collection.
      const checked = checkedCollectionEntry(key, val);
      if (checked === null) {
        dropped.push(key);
        continue;
      }
      entries[key] = cleanEntry(key, checked.cleaned ?? val);
      if (checked.droppedRows) partial.push(key);
      continue;
    }
    entries[key] = cleanEntry(key, val);
  }
  const exportedAt = typeof v.exportedAt === 'string' && !Number.isNaN(Date.parse(v.exportedAt)) ? v.exportedAt : '';
  const chatImagesOmitted =
    typeof v.chatImagesOmitted === 'number' && Number.isFinite(v.chatImagesOmitted) && v.chatImagesOmitted > 0 && v.chatImagesOmitted <= 100_000
      ? Math.floor(v.chatImagesOmitted)
      : undefined;
  return { format: BACKUP_ALL_FORMAT, exportedAt, entries, dropped: dropped.sort(), partial: partial.sort(), ...(chatImagesOmitted ? { chatImagesOmitted } : {}) };
}

/** Replace this browser's BlankLearn data with a backup. False when storage refused it; the old data is left in place. */
export async function restoreFullBackup(backup: FullBackup, store: StorageLike | null = storage()): Promise<boolean> {
  if (!store) return false;
  // All-or-nothing: validate every collection payload before storage is
  // touched, so a malformed entry can never replace a working library with
  // an empty one. parseFullBackup already drops or cleans such entries for
  // the restore dialog; this guards direct callers too.
  for (const [key, value] of Object.entries(backup.entries)) {
    if (!isCollectionKey(key)) continue;
    const checked = typeof value === 'string' ? checkedCollectionEntry(key, value) : null;
    if (checked === null || checked.droppedRows) return false;
  }
  if (store === clientStorage) {
    try {
      await replaceClientStorageEntries(backup.entries);
      return true;
    } catch {
      return false;
    }
  }
  const before = Object.fromEntries(ownKeys(store).map((k) => [k, store.getItem(k) ?? '']));
  try {
    for (const key of Object.keys(before)) store.removeItem(key);
    for (const [key, value] of Object.entries(backup.entries)) store.setItem(key, value);
    return true;
  } catch {
    for (const key of ownKeys(store)) store.removeItem(key);
    for (const [key, value] of Object.entries(before)) {
      try {
        store.setItem(key, value);
      } catch {
        // Best effort.
      }
    }
    return false;
  }
}

/** Remove every BlankLearn key from this browser. */
export function deleteAllData(store: StorageLike | null = storage()): void {
  if (store === clientStorage) {
    // Journaled clear (#11): the wipe is durable from this line on, even if
    // the tab closes before its queued commit lands. Other tabs' pending
    // journals are forgotten inside; this tab's clear slot stays until then.
    clearAllClientStorageEntries();
  } else {
    for (const key of ownKeys(store)) store?.removeItem(key);
    // Pending write journals from closed tabs would replay the deleted data on
    // the next launch, so they go with it (this tab's own are cleared on commit).
    forgetClientStorageJournals();
  }
  // Chat picture blobs live in their own database; free them too (loaded lazily to keep this module light).
  void import('./ai/chatImages')
    .then((m) => m.clearAllChatImages())
    .catch(() => undefined);
}

/** Approximate bytes used (the browser cache keeps UTF-16 strings). */
export function usedBytes(store: StorageLike | null = storage()): number {
  return ownKeys(store).reduce((n, key) => n + (key.length + (store?.getItem(key)?.length ?? 0)) * 2, 0);
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

/** Ask the browser not to clear this site's storage under pressure. Resolves to whether it agreed. */
export async function requestPersistence(): Promise<boolean | null> {
  try {
    if (typeof navigator === 'undefined' || !navigator.storage?.persist) return null;
    if (await navigator.storage.persisted?.()) return true;
    return await navigator.storage.persist();
  } catch {
    return null;
  }
}

export async function isPersisted(): Promise<boolean | null> {
  try {
    if (typeof navigator === 'undefined' || !navigator.storage?.persisted) return null;
    return await navigator.storage.persisted();
  } catch {
    return null;
  }
}
