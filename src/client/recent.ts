/**
 * Saved sets: the first screen's "pick up" list and the library.
 *
 * Interim slice of the library (PRD-2, issue #21): only the source text and
 * difficulty are kept, because generation is deterministic — reopening a
 * recent quiz regenerates the identical exercise. Answers are not stored here.
 */

import type { ManualOverrides } from '../core/types';
import { detectFrontMatterRange } from '../core/front-matter';
import { clientStorage } from './clientStorage';
import { newId } from './collection';
import { OLD_SAMPLE_MARKDOWN, SAMPLE_ID, SAMPLE_MARKDOWN } from './sample';
import { mergeProgress, progressFrom } from './studyStore';
import { folderIdOf } from './folders';
import { validExamCapacity, validExamDate } from './exam';

export const RECENT_KEY = 'blanklearn:recent:v1';
const MAX_TITLE_CHARS = 60;

export type RecentQuiz = {
  id: string;
  /** The pre-#276 content-hash id, kept so old links can be resolved once. */
  legacyId?: string;
  title: string;
  sourceMarkdown: string;
  difficulty: number;
  blankCount: number;
  /** Epoch milliseconds of the last generate or grade. */
  updatedAt: number;
  /** Last checked score, or null when never checked. */
  score: { correct: number; total: number } | null;
  /** The learner's blank edits (UX-1) for these notes. */
  overrides?: ManualOverrides;
  /** The folder it is in; absent when it isn't in one. */
  folderId?: string | null;
  /** Optional exam date and daily review capacity for its exam plan. */
  examDate?: string;
  examCapacity?: number;
};

type StorageLike = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

function defaultStorage(): StorageLike | null {
  return clientStorage;
}

/** FNV-1a content hash, used only to notice an identical paste. */
export function contentHashFor(sourceMarkdown: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < sourceMarkdown.length; i += 1) {
    hash ^= sourceMarkdown.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

/** Kept for callers from before ids stopped being content hashes. */
export const recentIdFor = contentHashFor;

/** A random set id, like folders, notes and quizzes use. */
export function newSetId(now = Date.now()): string {
  return newId(now);
}

/** Ids made before #276 were eight hex digits from the notes. */
export const isLegacySetId = (id: string): boolean => /^[0-9a-f]{8}$/.test(id);

/** The current id for a link or record that may still name a pre-#276 hash id. */
export function canonicalSetId(list: readonly RecentQuiz[], id: string): string {
  return list.find((row) => row.id === id || row.legacyId === id)?.id ?? id;
}

const sameSource = (row: RecentQuiz, sourceMarkdown: string) =>
  row.sourceMarkdown === sourceMarkdown && contentHashFor(row.sourceMarkdown) === contentHashFor(sourceMarkdown);

/** The id a new or opened set should use: the exact paste's existing id, otherwise a fresh random one. */
export function setIdForSource(list: readonly RecentQuiz[], sourceMarkdown: string, preferredId?: string): string {
  if (preferredId) return canonicalSetId(list, preferredId);
  const existing = list.find((row) => sameSource(row, sourceMarkdown));
  if (existing) return existing.id;
  let id = newSetId();
  while (list.some((row) => row.id === id || row.legacyId === id)) id = newSetId();
  return id;
}

function clip(text: string): string {
  if (text.length <= MAX_TITLE_CHARS) return text;
  return `${text.slice(0, MAX_TITLE_CHARS - 1).trimEnd()}…`;
}

/** The notes' lines outside code fences: a "# comment" in code is not a heading. */
function visibleLines(sourceMarkdown: string): string[] {
  const out: string[] = [];
  let fence: string | null = null;
  const frontMatter = detectFrontMatterRange(sourceMarkdown);
  const body = frontMatter ? sourceMarkdown.slice(frontMatter.end) : sourceMarkdown;
  for (const raw of body.split('\n')) {
    const line = raw.trim();
    const f = /^(`{3,}|~{3,})/.exec(line);
    if (f) {
      const run = f[1] as string;
      if (fence === null) fence = run;
      else if (run[0] === fence[0] && run.length >= fence.length) fence = null;
      continue;
    }
    if (fence === null) out.push(line);
  }
  return out;
}

/** Plain-text title: the first heading, else the first few words. */
export function titleFromMarkdown(sourceMarkdown: string): string {
  const lines = visibleLines(sourceMarkdown);
  const heading = lines.find((line) => /^#{1,6}\s+\S/.test(line));
  const raw = heading ?? lines.find(Boolean) ?? '';
  // A closing # sequence needs whitespace before it; "# C#" is the title C#.
  const titleLine = heading ? raw.replace(/\s+#+\s*$/, '') : raw;
  const plain = titleLine
    .replace(/^#{1,6}\s+/, '')
    .replace(/\\text\{([^}]*)\}/g, '$1')
    .replace(/[*_`$>]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!plain) return 'Untitled notes';
  if (heading) return clip(plain);
  const words = plain.split(' ');
  return clip(words.length > 6 ? `${words.slice(0, 6).join(' ')}…` : plain);
}

/** Keep only range selectors that fit these notes; the server validates the rest. */
function overridesOf(value: unknown, sourceLength: number): ManualOverrides | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const list = (v: unknown) =>
    (Array.isArray(v) ? v : [])
      .filter((s): s is { range: { start: number; end: number } } => {
        const r = (s as { range?: { start?: unknown; end?: unknown } } | null)?.range;
        return (
          Boolean(r) &&
          Number.isInteger(r?.start) &&
          Number.isInteger(r?.end) &&
          (r!.start as number) >= 0 &&
          (r!.end as number) > (r!.start as number) &&
          (r!.end as number) <= sourceLength
        );
      })
      .map((s) => ({ range: { start: s.range.start, end: s.range.end } }))
      .slice(0, 200);
  const v = value as Record<string, unknown>;
  const include = list(v.include);
  const exclude = list(v.exclude);
  if (!include.length && !exclude.length) return undefined;
  return { ...(include.length ? { include } : {}), ...(exclude.length ? { exclude } : {}) };
}

function isRecent(value: unknown): value is RecentQuiz {
  if (!value || typeof value !== 'object') return false;
  const v = value as Record<string, unknown>;
  const score = v.score as Record<string, unknown> | null | undefined;
  return (
    typeof v.id === 'string' &&
    typeof v.title === 'string' &&
    typeof v.sourceMarkdown === 'string' &&
    v.sourceMarkdown.trim() !== '' &&
    typeof v.difficulty === 'number' &&
    Number.isFinite(v.difficulty) &&
    // JSON numbers like 1e999 overflow to Infinity, which sorts and
    // displays as nonsense; an entry without finite counts is not usable.
    Number.isInteger(v.blankCount) &&
    (v.blankCount as number) >= 0 &&
    Number.isFinite(v.updatedAt) &&
    (score === null ||
      (Boolean(score) && typeof score?.correct === 'number' && typeof score?.total === 'number'))
  );
}

/** Parse stored recents, skipping any entry that fails validation. */
export function parseRecent(raw: string | null): RecentQuiz[] {
  if (!raw) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) return [];
  return parsed
    .filter(isRecent)
    .map((r) => {
      const { overrides, folderId, score, legacyId, examDate, examCapacity, ...rest } = r;
      const folder = folderIdOf(folderId);
      const ok = overridesOf(overrides, r.sourceMarkdown.length);
      const validDate = validExamDate(examDate);
      const validCapacity = validExamCapacity(examCapacity);
      // A damaged score (more right than questions, or none at all) would
      // display as an impossible result; the set itself is still usable.
      const usableScore =
        score !== null &&
        Number.isInteger(score.correct) &&
        Number.isInteger(score.total) &&
        score.total > 0 &&
        score.correct >= 0 &&
        score.correct <= score.total
          ? score
          : null;
      return {
        ...rest,
        score: usableScore,
        difficulty: Math.min(100, Math.max(0, Math.round(r.difficulty))),
        ...(typeof legacyId === 'string' && isLegacySetId(legacyId) ? { legacyId } : {}),
        ...(ok ? { overrides: ok } : {}),
        ...(folder ? { folderId: folder } : {}),
        ...(validDate ? { examDate: validDate } : {}),
        ...(validCapacity ? { examCapacity: validCapacity } : {})
      };
    })
    .sort((a, b) => b.updatedAt - a.updatedAt);
}

const SESSION_KEY = 'blanklearn:v1';
const PROGRESS_PREFIX = 'blanklearn:set:v1:';
const NOTES_KEY = 'blanklearn:notes:v1';
/** Ask AI conversations; mirrors CONVERSATIONS_KEY in ai/conversations.ts. */
const CHAT_KEY = 'blanklearn:chat:v2';

function writeRecentRows(rows: readonly RecentQuiz[], storage: StorageLike): boolean {
  try {
    const text = serializeRecent(rows);
    if (text === null) storage.removeItem(RECENT_KEY);
    else storage.setItem(RECENT_KEY, text);
    return true;
  } catch {
    return false;
  }
}

function remapStoredListKey(storage: StorageLike, key: string, mapping: ReadonlyMap<string, string>, field?: string): void {
  try {
    const raw = storage.getItem(key);
    if (!raw) return;
    const value: unknown = JSON.parse(raw);
    if (!Array.isArray(value)) return;
    let changed = false;
    const next = value.map((row) => {
      if (field === undefined && typeof row === 'string' && mapping.has(row)) {
        changed = true;
        return mapping.get(row);
      }
      if (!row || typeof row !== 'object' || Array.isArray(row)) return row;
      const record = row as Record<string, unknown>;
      const old = record[field ?? 'id'];
      if (typeof old !== 'string' || !mapping.has(old)) return row;
      changed = true;
      return { ...record, [field ?? 'id']: mapping.get(old) };
    });
    if (changed) storage.setItem(key, JSON.stringify(next));
  } catch {
    // A malformed or refused ancillary key does not block the library migration.
  }
}

function migrateSessionIds(storage: StorageLike, mapping: ReadonlyMap<string, string>): void {
  try {
    const raw = storage.getItem(SESSION_KEY);
    if (!raw) return;
    const value: unknown = JSON.parse(raw);
    if (!value || typeof value !== 'object' || Array.isArray(value)) return;
    const session = value as Record<string, unknown>;
    let changed = false;
    if (typeof session.setId === 'string' && mapping.has(session.setId)) {
      session.setId = mapping.get(session.setId);
      changed = true;
    }
    if (session.answersBySet && typeof session.answersBySet === 'object' && !Array.isArray(session.answersBySet)) {
      const answers: Record<string, unknown> = {};
      let answersChanged = false;
      for (const [id, entry] of Object.entries(session.answersBySet)) {
        const nextId = mapping.get(id) ?? id;
        if (nextId !== id) answersChanged = true;
        answers[nextId] = entry;
      }
      if (answersChanged) {
        session.answersBySet = answers;
        changed = true;
      }
    }
    if (changed) storage.setItem(SESSION_KEY, JSON.stringify(value));
  } catch {
    // Session migration is best-effort; the set rows themselves carry the mapping.
  }
}

/** The review day a stored schedule recorded itself, or null for a pre-FSRS one, whose hydrated day is only an estimate. */
function recordedReviewDay(progress: unknown, cardId: string): number | null {
  const review = (progress as { review?: Record<string, { fsrs?: { lastReview?: unknown } } | undefined> } | null)?.review;
  const day = review?.[cardId]?.fsrs?.lastReview;
  return typeof day === 'number' ? day : null;
}

function migrateProgressKeys(storage: StorageLike, mapping: ReadonlyMap<string, string>): void {
  for (const [legacy, current] of mapping) {
    try {
      const oldKey = `${PROGRESS_PREFIX}${legacy}`;
      const newKey = `${PROGRESS_PREFIX}${current}`;
      if (oldKey === newKey) continue;
      const old = storage.getItem(oldKey);
      if (old === null) continue;
      const existing = storage.getItem(newKey);
      if (existing === null) {
        storage.setItem(newKey, old);
      } else if (existing !== old) {
        // A first attempt may have copied only part-way, the learner may have
        // studied under the new id, or a tab still running the old code may have
        // kept reviewing under the legacy id. Never discard either copy: the new
        // id's copy wins in general, but a card keeps its legacy schedule when
        // that one recorded a strictly later review day, or when the new copy
        // has no recorded day: reviews under the new id always record one, so it
        // is still the migrated original. Days are whole days, so two reviews on
        // the same day cannot be ordered and the new copy stays.
        const legacyRaw: unknown = JSON.parse(old);
        const newerRaw: unknown = JSON.parse(existing);
        const legacyCopy = progressFrom(legacyRaw);
        const newer = progressFrom(newerRaw);
        const merged = { ...mergeProgress(legacyCopy, newer), edits: newer.edits };
        for (const [cardId, item] of Object.entries(legacyCopy.review)) {
          const legacyDay = recordedReviewDay(legacyRaw, cardId);
          const newerDay = recordedReviewDay(newerRaw, cardId);
          if (newerDay === null || (legacyDay !== null && legacyDay > newerDay)) merged.review[cardId] = item;
        }
        storage.setItem(newKey, JSON.stringify(merged));
      }
      storage.removeItem(oldKey);
    } catch {
      // A refused copy leaves the old key in place rather than losing it.
    }
  }
}

/** Convert pre-#276 content-hash rows and their companion keys to random ids once. */
function migrateLegacySetIds(rows: readonly RecentQuiz[], storage: StorageLike): RecentQuiz[] {
  const legacyRows = rows.filter((row) => isLegacySetId(row.id) && !row.legacyId);
  const remapped = new Map<string, string>();
  rows.forEach((row) => {
    if (row.legacyId && !remapped.has(row.legacyId)) remapped.set(row.legacyId, row.id);
  });
  if (!legacyRows.length) {
    // Rows keep their legacy id, so a companion write the first migration
    // could not complete is retried here without changing the row ids again.
    if (remapped.size) {
      migrateProgressKeys(storage, remapped);
      remapStoredListKey(storage, PICK_UP_HIDDEN_KEY, remapped);
      remapStoredListKey(storage, NOTES_KEY, remapped, 'setId');
      remapStoredListKey(storage, CHAT_KEY, remapped, 'setId');
      migrateSessionIds(storage, remapped);
    }
    return [...rows];
  }
  const taken = new Set(rows.flatMap((row) => (row.legacyId ? [row.id, row.legacyId] : [row.id])));
  const migrated = rows.map((row) => {
    if (!isLegacySetId(row.id) || row.legacyId) return row;
    let id = newSetId();
    while (taken.has(id)) id = newSetId();
    taken.add(id);
    remapped.set(row.id, id);
    return { ...row, id, legacyId: row.id };
  });
  // The rows carry the legacy mapping. Only rewrite companion keys after they
  // are safely stored; otherwise the next load can try again without loss.
  if (!writeRecentRows(migrated, storage)) return [...rows];
  migrateProgressKeys(storage, remapped);
  remapStoredListKey(storage, PICK_UP_HIDDEN_KEY, remapped);
  remapStoredListKey(storage, NOTES_KEY, remapped, 'setId');
  remapStoredListKey(storage, CHAT_KEY, remapped, 'setId');
  migrateSessionIds(storage, remapped);
  return migrated;
}

/**
 * Opening the built-in sample only tries it out: it is not the learner's, so
 * it stays out of their library until they change it (its notes, blanks or cards).
 */
export function isSampleTrial(
  list: readonly RecentQuiz[],
  entry: { id: string; sourceMarkdown: string; overrides?: ManualOverrides }
): boolean {
  return entry.id === SAMPLE_ID && entry.sourceMarkdown === SAMPLE_MARKDOWN && !entry.overrides && !list.some((row) => row.id === SAMPLE_ID);
}

/** The learner's own copy of the sample, whichever version of it they started from. */
export const savedSample = (list: readonly RecentQuiz[]): RecentQuiz | undefined =>
  list.find((row) => row.sourceMarkdown === SAMPLE_MARKDOWN) ?? list.find((row) => row.sourceMarkdown === OLD_SAMPLE_MARKDOWN);

/**
 * A row older versions saved just because the sample was opened. The learner
 * never changed or filed it, so it is dropped from the library. Progress made
 * on it stays under the sample's id and is there when the sample is opened.
 */
function isUnaskedSample(row: RecentQuiz, storage: StorageLike): boolean {
  if (![SAMPLE_MARKDOWN, OLD_SAMPLE_MARKDOWN].includes(row.sourceMarkdown) || row.overrides || row.folderId || row.examDate || row.examCapacity) return false;
  if (row.id !== SAMPLE_ID && !row.legacyId) return false;
  try {
    const progress = progressFrom(JSON.parse(storage.getItem(`${PROGRESS_PREFIX}${row.id}`) ?? '{}'));
    const { added, changed, deleted } = progress.edits;
    if (added?.length || deleted?.length || Object.keys(changed ?? {}).length) return false;
    // Under the sample's own id, its progress stays reachable when the trial opens again.
    if (row.id === SAMPLE_ID) return true;
    // Under any other id, keep the row when any progress would otherwise be lost.
    const hasProgress =
      progress.starred.length > 0 ||
      progress.known.length > 0 ||
      progress.learning.length > 0 ||
      Object.keys(progress.mastery).length > 0 ||
      progress.testBest !== null ||
      progress.matchBest !== null ||
      progress.arcadeBest != null ||
      progress.blocksBest != null ||
      progress.memoryBest != null ||
      Object.keys(progress.gameBest ?? {}).length > 0 ||
      Object.keys(progress.review).length > 0 ||
      progress.attempts.length > 0 ||
      Boolean(progress.testDraft || progress.recallDraft);
    return !hasProgress;
  } catch {
    return false;
  }
}

export function loadRecent(storage: StorageLike | null = defaultStorage()): RecentQuiz[] {
  if (!storage) return [];
  try {
    return migrateLegacySetIds(parseRecent(storage.getItem(RECENT_KEY)), storage).filter((row) => !isUnaskedSample(row, storage));
  } catch {
    return [];
  }
}

/** The stored list, or null when storage can't be read (so callers keep what they have in memory). */
export function readRecent(storage: StorageLike | null = defaultStorage()): RecentQuiz[] | null {
  if (!storage) return null;
  try {
    return parseRecent(storage.getItem(RECENT_KEY)).filter((row) => !isUnaskedSample(row, storage));
  } catch {
    return null;
  }
}

/** What one change did to the list: the rows it added or changed, and the ids it removed. */
export function diffRecent(
  before: readonly RecentQuiz[],
  after: readonly RecentQuiz[]
): { upserts: RecentQuiz[]; deletes: string[] } {
  const old = new Map(before.map((r) => [r.id, r]));
  const kept = new Set(after.map((r) => r.id));
  return {
    upserts: after.filter((r) => old.get(r.id) !== r),
    deletes: before.filter((r) => !kept.has(r.id)).map((r) => r.id)
  };
}

/**
 * Apply one tab's changes to the stored list by set id, so sets another tab saved
 * in the meantime are kept. Newest first, like the stored order.
 */
export function mergeRecent(
  stored: readonly RecentQuiz[],
  upserts: readonly RecentQuiz[],
  deletes: Iterable<string>
): RecentQuiz[] {
  const drop = new Set(deletes);
  upserts.forEach((r) => drop.add(r.id));
  return [...upserts, ...stored.filter((r) => !drop.has(r.id))].sort((a, b) => b.updatedAt - a.updatedAt);
}

/** The stored form of the list: null removes the key. */
export function serializeRecent(list: readonly RecentQuiz[]): string | null {
  return list.length === 0 ? null : JSON.stringify(list);
}

/** Write the list; false when the browser refused (quota, private mode or no storage). */
export function saveRecent(list: readonly RecentQuiz[], storage: StorageLike | null = defaultStorage()): boolean {
  if (!storage) return false;
  try {
    const text = serializeRecent(list);
    if (text === null) storage.removeItem(RECENT_KEY);
    else storage.setItem(RECENT_KEY, text);
    return true;
  } catch {
    return false;
  }
}

/**
 * Sets hidden from Pick up by Clear history (#216). They stay saved and in the
 * Library; opening one again takes it off this list.
 */
export const PICK_UP_HIDDEN_KEY = 'blanklearn:pickup-hidden:v1';

export function loadPickUpHidden(storage: StorageLike | null = defaultStorage()): string[] {
  try {
    const value: unknown = JSON.parse(storage?.getItem(PICK_UP_HIDDEN_KEY) ?? '[]');
    return Array.isArray(value) ? value.filter((id): id is string => typeof id === 'string') : [];
  } catch {
    return [];
  }
}

/** Insert or refresh the entry for this source text and move it to the front. */
export function upsertRecent(
  list: readonly RecentQuiz[],
  /** `folderId` left out keeps the folder the set is already in. */
  entry: {
    sourceMarkdown: string;
    difficulty: number;
    blankCount: number;
    overrides?: ManualOverrides;
    folderId?: string | null;
    /** The set being opened or replaced; absent for a fresh paste. */
    id?: string;
  },
  now: number
): RecentQuiz[] {
  const preferred = entry.id ? canonicalSetId(list, entry.id) : undefined;
  const previous = preferred
    ? list.find((r) => r.id === preferred)
    : list.find((r) => sameSource(r, entry.sourceMarkdown));
  const id = preferred ?? previous?.id ?? setIdForSource(list, entry.sourceMarkdown);
  const folderId = entry.folderId === undefined ? previous?.folderId : entry.folderId;
  const next: RecentQuiz = {
    id,
    title: titleFromMarkdown(entry.sourceMarkdown),
    sourceMarkdown: entry.sourceMarkdown,
    difficulty: entry.difficulty,
    blankCount: entry.blankCount,
    updatedAt: now,
    // A new difficulty or edited notes are a different quiz, so an old score no
    // longer applies. Manual blank picks change the count without the difficulty:
    // a score out of the old count is not a score for the new set of blanks.
    score:
      previous && previous.sourceMarkdown === entry.sourceMarkdown && previous.difficulty === entry.difficulty && previous.blankCount === entry.blankCount
        ? previous.score
        : null,
    ...(previous?.legacyId ? { legacyId: previous.legacyId } : {}),
    ...(entry.overrides && (entry.overrides.include?.length || entry.overrides.exclude?.length) ? { overrides: entry.overrides } : {}),
    ...(folderId ? { folderId } : {}),
    ...(previous?.examDate ? { examDate: previous.examDate } : {}),
    ...(previous?.examCapacity ? { examCapacity: previous.examCapacity } : {})
  };
  return [next, ...list.filter((r) => r.id !== id)];
}

/** Record the latest checked score for the quiz built from this source text. */
export function recordRecentScore(
  list: readonly RecentQuiz[],
  id: string,
  score: { correct: number; total: number },
  now: number
): RecentQuiz[] {
  const found = list.find((r) => r.id === id);
  if (!found) return [...list];
  const updated = { ...found, score, updatedAt: now };
  return [updated, ...list.filter((r) => r.id !== id)];
}
