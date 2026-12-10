import type { CardEdits } from '../core/facts';
import type { ReviewItem } from '../core/review';
import type { LearnState } from '../core/study';
import { forgetWrite, persist, unsavedValue } from './saveHealth';

export type AttemptMode = 'notes' | 'learn' | 'test' | 'review' | 'recall';
/** How a recall attempt was checked: deterministically, or with the learner's own AI. */
export type AttemptCheck = 'local' | 'ai';
/** One graded sitting. Missed holds card ids only, never answer text. */
export type Attempt = { at: number; mode: AttemptMode; correct: number; total: number; missed: string[]; check?: AttemptCheck };
export const MAX_ATTEMPTS = 60;

/** Per-set study progress, kept in this browser only. Keyed by the notes' hash. */
export type SetProgress = {
  starred: string[];
  /** Flashcards sorted into "know" / "still learning" this pass. */
  known: string[];
  learning: string[];
  mastery: LearnState['mastery'];
  testBest: number | null;
  /** Fastest match game, in tenths of a second. */
  matchBest: number | null;
  /** Number of cards when last opened, for the library's progress line. */
  cardCount: number | null;
  /** The learner's own card edits (PRD-10). Text the learner typed, like the notes. */
  edits: CardEdits;
  /** Spaced review state per card (PRD-3). */
  review: Record<string, ReviewItem>;
  /** Graded sittings, newest last (PRD-4). */
  attempts: Attempt[];
};

const PREFIX = 'blanklearn:set:v1:';
const EMPTY: SetProgress = { starred: [], known: [], learning: [], mastery: {}, testBest: null, matchBest: null, cardCount: null, edits: {}, review: {}, attempts: [] };

function masteryOf(value: unknown): LearnState['mastery'] {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  return Object.fromEntries(
    Object.entries(value).filter(
      (entry): entry is [string, 0 | 1 | 2 | 3] => /^card_[0-9a-f]{16}$/.test(entry[0]) && [0, 1, 2, 3].includes(entry[1] as number)
    )
  );
}

const CARD_ID = /^card_[0-9a-f]{16}$/;
const isRecord = (v: unknown): v is Record<string, unknown> => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
const isText = (v: unknown): v is string => typeof v === 'string' && v.trim() !== '' && v.length <= 1_000;
const isPair = (v: unknown): v is { term: string; definition: string } => isRecord(v) && isText(v.term) && isText(v.definition);

function editsOf(value: unknown): CardEdits {
  if (!isRecord(value)) return {};
  const out: CardEdits = {};
  if (isRecord(value.changed)) {
    out.changed = Object.fromEntries(
      Object.entries(value.changed)
        .filter(([id, v]) => CARD_ID.test(id) && isPair(v))
        .map(([id, v]) => [id, { term: (v as { term: string }).term, definition: (v as { definition: string }).definition }])
    );
  }
  if (Array.isArray(value.deleted)) out.deleted = value.deleted.filter((id): id is string => typeof id === 'string' && CARD_ID.test(id));
  if (Array.isArray(value.added)) out.added = value.added.filter(isPair).map((v) => ({ term: v.term, definition: v.definition })).slice(0, 200);
  return out;
}

function reviewOf(value: unknown): Record<string, ReviewItem> {
  if (!isRecord(value)) return {};
  const ok = (v: unknown): v is ReviewItem =>
    isRecord(v) &&
    [1, 2, 3, 4, 5].includes(v.box as number) &&
    Number.isInteger(v.due) &&
    Number.isInteger(v.seen) &&
    Number.isInteger(v.misses);
  return Object.fromEntries(Object.entries(value).filter(([id, v]) => CARD_ID.test(id) && ok(v))) as Record<string, ReviewItem>;
}

function attemptsOf(value: unknown): Attempt[] {
  if (!Array.isArray(value)) return [];
  const modes: AttemptMode[] = ['notes', 'learn', 'test', 'review', 'recall'];
  return value
    .filter(
      (a): a is Attempt =>
        isRecord(a) &&
        typeof a.at === 'number' &&
        modes.includes(a.mode as AttemptMode) &&
        Number.isInteger(a.correct) &&
        Number.isInteger(a.total) &&
        (a.total as number) > 0 &&
        (a.correct as number) >= 0 &&
        (a.correct as number) <= (a.total as number) &&
        Array.isArray(a.missed)
    )
    .map(({ check, ...a }) => ({
      ...a,
      ...(check === 'local' || check === 'ai' ? { check } : {}),
      missed: a.missed.filter((id) => typeof id === 'string' && CARD_ID.test(id))
    }))
    .slice(-MAX_ATTEMPTS);
}

/** A stored progress value with anything malformed dropped; also used to read a set backup's progress. */
export function progressFrom(value: unknown): SetProgress {
  if (!isRecord(value)) return { ...EMPTY };
  const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : null);
  const ids = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);
  return {
    starred: ids(value.starred),
    known: ids(value.known),
    learning: ids(value.learning),
    mastery: masteryOf(value.mastery),
    testBest: num(value.testBest),
    matchBest: num(value.matchBest),
    cardCount: num(value.cardCount),
    edits: editsOf(value.edits),
    review: reviewOf(value.review),
    attempts: attemptsOf(value.attempts)
  };
}

/** Load progress for one set, dropping anything malformed. */
export function loadProgress(setId: string): SetProgress {
  try {
    // Progress the browser refused to store stays in use for this visit until a retry saves it.
    const raw = unsavedValue(PREFIX + setId) ?? localStorage.getItem(PREFIX + setId);
    if (!raw) return { ...EMPTY };
    return progressFrom(JSON.parse(raw));
  } catch {
    return { ...EMPTY };
  }
}

/** Store one set's progress; false when the browser refused (the progress stays for this visit). */
export function saveProgress(setId: string, progress: SetProgress): boolean {
  const text = JSON.stringify(progress);
  return persist(PREFIX + setId, () => text);
}

export function clearProgress(setId: string): void {
  forgetWrite(PREFIX + setId);
  try {
    localStorage.removeItem(PREFIX + setId);
  } catch {
    // Nothing to clear.
  }
}

/** Delete every set's stored progress, including sets no longer in the Library. */
export function clearAllProgress(): void {
  let ids: string[] = [];
  try {
    ids = Object.keys(localStorage)
      .filter((key) => key.startsWith(PREFIX))
      .map((key) => key.slice(PREFIX.length));
  } catch {
    // Storage blocked: nothing stored to clear.
  }
  ids.forEach(clearProgress);
}

/** Read, change and write one set's progress in one step, so two screens never overwrite each other. */
export function updateStoredProgress(setId: string, change: (progress: SetProgress) => SetProgress): SetProgress {
  const next = change(loadProgress(setId));
  saveProgress(setId, next);
  return next;
}

/**
 * Merge a backup's progress into the progress already stored for a set: lists
 * union, per-card records take the backup's, best scores keep the higher, and
 * attempts combine oldest-first within the cap. Card edits stay untouched;
 * the backup's own edits field is applied by the caller.
 */
export function mergeProgress(current: SetProgress, restored: SetProgress): SetProgress {
  const best = (a: number | null, b: number | null) => (a === null ? b : b === null ? a : Math.max(a, b));
  const union = (a: string[], b: string[]) => [...new Set([...a, ...b])];
  return {
    ...current,
    starred: union(current.starred, restored.starred),
    known: union(current.known, restored.known),
    learning: union(current.learning, restored.learning),
    mastery: { ...current.mastery, ...restored.mastery },
    testBest: best(current.testBest, restored.testBest),
    matchBest: best(current.matchBest, restored.matchBest),
    cardCount: restored.cardCount ?? current.cardCount,
    review: { ...current.review, ...restored.review },
    attempts: [...current.attempts, ...restored.attempts].sort((a, b) => a.at - b.at).slice(-MAX_ATTEMPTS)
  };
}

export function addAttempt(progress: SetProgress, attempt: Attempt): SetProgress {
  return { ...progress, attempts: [...progress.attempts, attempt].slice(-MAX_ATTEMPTS) };
}
