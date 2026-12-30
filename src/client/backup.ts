import { clearAllQuizDrafts } from './quizDrafts';
import { clearAllQuizSittings } from './quizSittings';
/**
 * Everything BlankLearn keeps in this browser, as one file the learner can
 * download and restore on another device. Work is saved in this browser's IndexedDB
 * (not cookies, which would be sent to the server with every request and
 * hold only 4 KB). AI keys are never in browser key/value storage, so never in a backup.
 */

import { parseChat } from './ai/chat';
import { parseConversations } from './ai/conversations';
import { mediaIds } from './ai/versions';
import { parseCreations } from './ai/create';
import { clearAllClientStorageEntries, clientStorage, forgetClientStorageJournals, replaceClientStorageEntries } from './clientStorage';
import { parseDeck } from './decks';
import { parseFolder } from './folders';
import { validMediaSnapshot } from './media';
import { parseNote } from './notes';
import { parseQuiz } from './quizzes';
import { parseRecent } from './recent';
import { parseSettings } from './settings';
import { parsePersistedSession } from './storage';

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
  /^blanklearn:library-sort$/,
  /^blanklearn:library-filter$/,
  /^blanklearn:pickup-hidden:v1$/,
  /^blanklearn:chat-model:v1$/,
  /^blanklearn:memory:v1$/,
  /^blanklearn:study-mixes:v1$/,
  /^blanklearn:game-settings:v1$/,
  /^blanklearn:quiz-settings:v1$/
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
  // The open session (blanklearn:v1) rides this cap too: it holds the open
  // set plus per-set answers, so an app-exported session over the generic
  // cap must not be dropped on restore.
  key === 'blanklearn:v1' ||
  key === 'blanklearn:recent:v1' ||
  key === 'blanklearn:notes:v1' ||
  key === 'blanklearn:quizzes:v1' ||
  key === 'blanklearn:decks:v1' ||
  key === 'blanklearn:folders:v1' ||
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

/** The library-epoch record (D2) shares the prefix but is not a library entry. */
const EPOCH_KEY = 'blanklearn:epoch:v1';

/** Every BlankLearn library key in this browser (the epoch record excluded). */
export function ownKeys(store: StorageLike | null = storage()): string[] {
  if (!store) return [];
  const keys: string[] = [];
  for (let i = 0; i < store.length; i += 1) {
    const key = store.key(i);
    if (key?.startsWith(PREFIX) && key !== EPOCH_KEY) keys.push(key);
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
  'blanklearn:recent:v1': 'the list of sets (all sets’ notes)',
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
  'blanklearn:library-sort': 'the sort order',
  'blanklearn:library-filter': 'the type filter',
  'blanklearn:pickup-hidden:v1': 'the cleared Pick up list',
  'blanklearn:chat-model:v1': 'the Ask AI model choice',
  'blanklearn:memory:v1': 'memory',
  'blanklearn:study-mixes:v1': 'saved study mixes',
  'blanklearn:game-settings:v1': 'game options',
  'blanklearn:quiz-settings:v1': 'quiz options'
};

const isRecordValue = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === 'object' && !Array.isArray(value);

/** Whether parsing this surviving row lost sub-items inside it (a quiz question, a deck slide). */
function lostSubRows(key: string, rawRow: unknown, parsedRow: unknown): boolean {
  if (!isRecordValue(rawRow) || !isRecordValue(parsedRow)) return false;
  if (key === 'blanklearn:quizzes:v1') {
    const rawCount = Array.isArray(rawRow.questions) ? rawRow.questions.length : 0;
    return !Array.isArray(parsedRow.questions) || parsedRow.questions.length !== rawCount ||
      (Object.hasOwn(rawRow, 'sittings') && (!Array.isArray(rawRow.sittings) || !Array.isArray(parsedRow.sittings) || parsedRow.sittings.length !== rawRow.sittings.length));
  }
  if (key === 'blanklearn:decks:v1') {
    const rawCount = Array.isArray(rawRow.slides) ? rawRow.slides.length : 0;
    return !Array.isArray(parsedRow.slides) || parsedRow.slides.length !== rawCount;
  }
  return false;
}

/**
 * The rows of a collection entry that its own parser accepts, or null when the
 * entry is not a readable list at all. A backup is untrusted input: a truncated
 * or hand-edited entry must never reach storage, where the collection decode
 * would quietly turn it into an empty library. `survivingRaw` keeps the
 * original JSON objects of the surviving rows, in file order, so a partly
 * readable entry cleaned for restore keeps unknown or newer fields on them.
 */
function survivingRows(
  key: string,
  text: string
): { rows: unknown[]; rawLength: number; survivingRaw: unknown[]; subRowDrops: boolean } | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return null;
  }
  if (!Array.isArray(parsed)) return null;
  const parseRow = (row: unknown): unknown => {
    switch (key) {
      case 'blanklearn:recent:v1':
        return parseRecent(JSON.stringify([row]))[0] ?? null;
      case 'blanklearn:notes:v1':
        return parseNote(row);
      case 'blanklearn:quizzes:v1':
        return parseQuiz(row);
      case 'blanklearn:decks:v1':
        return parseDeck(row);
      case 'blanklearn:folders:v1':
        return parseFolder(row);
      default:
        return row;
    }
  };
  const rows: unknown[] = [];
  const survivingRaw: unknown[] = [];
  let subRowDrops = false;
  parsed.forEach((row) => {
    const parsedRow = parseRow(row);
    if (parsedRow === null || parsedRow === undefined) return;
    rows.push(parsedRow);
    survivingRaw.push(row);
    if (lostSubRows(key, row, parsedRow)) subRowDrops = true;
  });
  return { rows, rawLength: parsed.length, survivingRaw, subRowDrops };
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
 * `partial` also covers sub-row loss inside a surviving row (a dropped quiz
 * question or deck slide): the entry itself is kept as written, and the dialog
 * names it, so the loss is never silent. When rows were dropped the cleaned
 * entry carries the surviving rows as their original JSON objects.
 */
function checkedCollectionEntry(
  key: string,
  value: string
): { cleaned: string | null; droppedRows: boolean; partial: boolean } | null {
  const read = survivingRows(key, value);
  if (read === null) return null;
  const droppedRows = read.survivingRaw.length !== read.rawLength;
  if (!droppedRows) return { cleaned: null, droppedRows: false, partial: read.subRowDrops };
  return { cleaned: JSON.stringify(read.survivingRaw), droppedRows: true, partial: true };
}

/** The JSON-valued entries validated before a restore may keep them (collections have their own check above). */
function isValidatedJsonKey(key: string): boolean {
  return (
    key === 'blanklearn:v1' ||
    key === 'blanklearn:chat:v1' ||
    key === 'blanklearn:chat:v2' ||
    key === 'blanklearn:create:v1' ||
    key === 'blanklearn:create:v2' ||
    key === 'blanklearn:study-mixes:v1' ||
    key.startsWith('blanklearn:set:v1:') ||
    key.startsWith('blanklearn:media:v1:')
  );
}

/**
 * Whether a validated JSON entry is unreadable: its text does not JSON-parse,
 * or its own parser rejects it entirely while the text is non-empty. Valid
 * empty values (`[]`, `{}`) parse fine and are not unreadable. A readable
 * entry is kept byte for byte; only the unreadable kind is dropped and named,
 * exactly like an unreadable collection entry. Chat entries that retain some
 * readable rows can signal partial loss through markPartial.
 */
function isUnreadableJsonEntry(key: string, value: string, markPartial?: () => void): boolean {
  if (!isValidatedJsonKey(key) || !value.trim()) return false;
  if (key.startsWith('blanklearn:media:v1:')) return !validMediaSnapshot(key, value);
  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch {
    return true;
  }
  if (key === 'blanklearn:v1') {
    if (parsePersistedSession(value) !== null) return false;
    if (!isRecordValue(parsed)) return true;
    if (Object.keys(parsed).length === 0) return false;
    // The session parser also returns null for a valid session with nothing
    // in it; that empty shape (right version, no content) loses nothing.
    const hasContent =
      (typeof parsed.sourceMarkdown === 'string' && parsed.sourceMarkdown !== '') ||
      (typeof parsed.draftMarkdown === 'string' && parsed.draftMarkdown !== '') ||
      parsed.exercise != null ||
      parsed.generationInput != null ||
      parsed.grade != null ||
      (isRecordValue(parsed.answers) && Object.keys(parsed.answers).length > 0) ||
      (isRecordValue(parsed.answersBySet) && Object.keys(parsed.answersBySet).length > 0);
    return !(parsed.version === 1 && !hasContent);
  }
  if (key === 'blanklearn:chat:v1') {
    if (!Array.isArray(parsed)) return true;
    const readable = parseChat(value);
    if (parsed.length > 0 && readable.length === 0) return true;
    if (readable.length !== parsed.length) markPartial?.();
    return false;
  }
  if (key === 'blanklearn:chat:v2') {
    if (!Array.isArray(parsed)) return true;
    const readable = parseConversations(value);
    if (parsed.length > 0 && readable.length === 0) return true;
    if (markPartial) {
      // Conversation parsing can keep a thread while dropping damaged messages.
      // Count those losses too, not only entirely unreadable conversations.
      const byId = new Map(readable.map((conversation) => [conversation.id, conversation]));
      // Repeated IDs cannot be compared unambiguously: flag the damage.
      if (readable.length !== parsed.length || byId.size !== readable.length || parsed.some((row) => {
        if (!isRecordValue(row) || typeof row.id !== 'string') return true;
        const conversation = byId.get(row.id);
        return !conversation || !Array.isArray(row.messages) || row.messages.length !== conversation.messages.length;
      })) markPartial();
    }
    return false;
  }
  if (key === 'blanklearn:create:v1') {
    // The Create parser sanitises any record field by field; only a
    // non-record holds nothing it can read.
    return !isRecordValue(parsed);
  }
  if (key === 'blanklearn:create:v2') {
    if (!Array.isArray(parsed)) return true;
    const readable = parseCreations(value);
    if (parsed.length > 0 && readable.length === 0) return true;
    if (readable.length !== parsed.length) markPartial?.();
    return false;
  }
  if (key === 'blanklearn:study-mixes:v1') {
    return !isRecordValue(parsed) || Object.values(parsed).some((entry) => typeof entry !== 'string');
  }
  // Set progress: the progress parser accepts any record, sanitising it
  // field by field; only a non-record is rejected entirely.
  return !isRecordValue(parsed);
}

/** What a backup holds, as "3 sets, 1 note"; empty when it has no sets, notes, quizzes, presentations, folders, chats, creations or study mixes. */
export function backupContents(backup: Pick<FullBackup, 'entries'>): string {
  const count = (key: string): number => {
    const text = backup.entries[key];
    if (text === undefined) return 0;
    // Count only rows the collection parser would keep, so the preview never
    // promises notes a restore would silently drop.
    return survivingRows(key, text)?.rows.length ?? 0;
  };
  const chatText = backup.entries['blanklearn:chat:v2'];
  const legacyChat = chatText === undefined ? backup.entries['blanklearn:chat:v1'] : undefined;
  const chatCount = parseConversations(chatText ?? null, legacyChat ?? null).length;
  const createText = backup.entries['blanklearn:create:v2'];
  const legacyCreate = createText === undefined ? backup.entries['blanklearn:create:v1'] : undefined;
  const creationCount = parseCreations(createText ?? null, legacyCreate ?? null).length;
  let mixCount = 0;
  const mixText = backup.entries['blanklearn:study-mixes:v1'];
  if (mixText !== undefined) {
    try {
      const parsed = JSON.parse(mixText) as unknown;
      if (isRecordValue(parsed)) mixCount = Object.values(parsed).filter((value) => typeof value === 'string').length;
    } catch {
      // An unreadable mixes entry restores nothing, so it adds nothing to the preview.
    }
  }
  const parts: Array<[number, string, string]> = [
    [count('blanklearn:recent:v1'), 'set', 'sets'],
    [count('blanklearn:notes:v1'), 'note', 'notes'],
    [count('blanklearn:quizzes:v1'), 'quiz', 'quizzes'],
    [count('blanklearn:decks:v1'), 'presentation', 'presentations'],
    [count('blanklearn:folders:v1'), 'folder', 'folders'],
    [chatCount, 'chat', 'chats'],
    [creationCount, 'creation', 'creations'],
    [mixCount, 'study mix', 'study mixes']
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
  if (imageCount) labels.push(`${imageCount} ${imageCount === 1 ? 'image' : 'images'}`);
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
    // Whether the old sidebar was folded: nothing is lost by leaving it out, so don't ask about it.
    if (key === 'blanklearn:rail') continue;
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
      if (checked.partial) partial.push(key);
      continue;
    }
    if (isUnreadableJsonEntry(key, val, () => partial.push(key))) {
      // The session, chats, Create histories, set progress and media payloads
      // are validated too: an unreadable one is left out and named exactly
      // like an unreadable collection, never stored verbatim to decode empty.
      dropped.push(key);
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
  // the restore dialog; this guards direct callers too. The same guard covers
  // the validated JSON entries (session, chats, Create, progress, media): a
  // hand-built backup carrying an unreadable one is refused whole.
  for (const [key, value] of Object.entries(backup.entries)) {
    if (isCollectionKey(key)) {
      const checked = typeof value === 'string' ? checkedCollectionEntry(key, value) : null;
      if (checked === null || checked.droppedRows) return false;
      continue;
    }
    if (isValidatedJsonKey(key) && (typeof value !== 'string' || isUnreadableJsonEntry(key, value))) return false;
  }
  const chatMedia = restoredChatMedia(backup.entries);
  if (store === clientStorage) {
    try {
      await replaceClientStorageEntries(backup.entries);
      clearAllQuizDrafts();
      clearAllQuizSittings();
      await sweepChatMedia(chatMedia);
      return true;
    } catch {
      return false;
    }
  }
  const before = Object.fromEntries(ownKeys(store).map((k) => [k, store.getItem(k) ?? '']));
  try {
    for (const key of Object.keys(before)) store.removeItem(key);
    for (const [key, value] of Object.entries(backup.entries)) store.setItem(key, value);
    await sweepChatMedia(chatMedia);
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

/**
 * Which chat media a restore keeps: the attachment ids still referenced by
 * the restored messages, or null to free all of it. Pictures and audio live
 * in their own database and never travel in a backup, so unreferenced media —
 * including media attached after the backup was exported — would otherwise
 * stay on the device (#382).
 */
function restoredChatMedia(entries: Readonly<Record<string, string>>): ReadonlySet<string> | null {
  const v2 = entries['blanklearn:chat:v2'];
  const v1 = entries['blanklearn:chat:v1'];
  if (v2 === undefined && v1 === undefined) return null;
  const conversations = v2 !== undefined ? parseConversations(v2) : parseConversations(null, v1 ?? null);
  const keep = new Set<string>();
  for (const conversation of conversations) mediaIds(conversation.messages, keep);
  return keep;
}

async function sweepChatMedia(keep: ReadonlySet<string> | null): Promise<void> {
  try {
    const m = await import('./ai/chatImages');
    await m.pruneChatImages(keep);
  } catch {
    // Media cleanup is best-effort after the library itself has restored.
  }
}

/** Remove every BlankLearn key from this browser. */
export function deleteAllData(store: StorageLike | null = storage(), keepSyncing = false): Promise<void> {
  if (!keepSyncing && store?.getItem('blanklearn:sync:v1')) {
    // The account keeps its copy, so stop syncing here (sync/engine.ts) or it
    // would all come straight back.
    try {
      localStorage.setItem('blanklearn-sync-off', '1');
    } catch {
      // Blocked storage: this library wasn't syncing.
    }
  }
  clearAllQuizDrafts();
  clearAllQuizSittings();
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
  // Chat attachments live in their own database. Return the cleanup promise so
  // Settings can wait before reloading and interrupting an unfinished wipe.
  // Account sync keeps the last-synced texts in another.
  return Promise.allSettled([
    import('./ai/chatImages').then((m) => m.clearAllChatImages()),
    import('./sync/bases').then((m) => m.forgetBases())
  ]).then(() => undefined);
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
