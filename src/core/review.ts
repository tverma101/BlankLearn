/**
 * Spaced review (PRD-3): the app's single review scheduler is FSRS-6. The
 * caller passes `today` as a whole day number, so core never reads the clock.
 *
 * `ReviewItem` keeps its original public shape (box, due, seen, misses) because
 * saved progress, quizzes and the UI all read those fields. The FSRS memory
 * state travels with each item as a non-enumerable sidecar: it is invisible to
 * object equality and object spread, but serializes through `toJSON` and is
 * re-attached by `hydrateReviewItem` when progress or a quiz is loaded.
 *
 * `box` is now a compatibility/mastery label, not a scheduler: only FSRS
 * computes the next due day. A loaded Leitner item is converted from its box
 * once, keeping its saved due day; its next review already uses FSRS.
 */

import {
  FSRS_RATING,
  migrateBoxToFsrs,
  reviewFsrs,
  type FsrsRating,
  type FsrsState,
} from './fsrs.js';

/** Days until the next review for legacy boxes 1–5. Kept for saved data and display. */
export const BOX_DAYS = [1, 2, 4, 8, 16] as const;
export const TOP_BOX = 5;

export type Box = 1 | 2 | 3 | 4 | 5;
export type ReviewItem = { box: Box; due: number; seen: number; misses: number };

/**
 * - `correct`: recalled (typed). FSRS Good.
 * - `missed`: FSRS Again.
 * - `self-known`: a flashcard sorted into "know". FSRS Hard, so it counts less
 *   than a typed recall, matching the old box-2 ceiling.
 * - `self-learning`: a flashcard sorted into "still learning"; FSRS Again.
 */
export type ReviewOutcome = 'correct' | 'missed' | 'self-known' | 'self-learning';

/** A successful review never comes back tomorrow; the old box-2 gap is the floor. */
const MIN_SUCCESSFUL_INTERVAL_DAYS = 2;

const OUTCOME_RATING: Record<ReviewOutcome, FsrsRating> = {
  correct: FSRS_RATING.good,
  missed: FSRS_RATING.again,
  'self-known': FSRS_RATING.hard,
  'self-learning': FSRS_RATING.again,
};

/** FSRS state attached to a ReviewItem, keyed by the item object. */
const fsrsStates = new WeakMap<object, FsrsState>();

const isRecord = (value: unknown): value is Record<string, unknown> =>
  Boolean(value) && typeof value === 'object' && !Array.isArray(value);

/** A stored sidecar is untrusted (backups and localStorage); anything odd is ignored. */
function storedFsrsState(value: unknown): FsrsState | undefined {
  if (!isRecord(value)) return undefined;
  const { stability, difficulty, due, lastReview, reviews, lapses } = value;
  if (typeof stability !== 'number' || !Number.isFinite(stability) || stability <= 0) return undefined;
  if (typeof difficulty !== 'number' || !Number.isFinite(difficulty) || difficulty < 1 || difficulty > 10) return undefined;
  if (!Number.isInteger(due)) return undefined;
  if (!(lastReview === null || Number.isInteger(lastReview))) return undefined;
  if (!Number.isInteger(reviews) || (reviews as number) < 0) return undefined;
  if (!Number.isInteger(lapses) || (lapses as number) < 0) return undefined;
  return {
    stability,
    difficulty,
    due: due as number,
    lastReview: lastReview as number | null,
    reviews: reviews as number,
    lapses: lapses as number,
  };
}

/** Convert an un-hydrated Leitner item once, keeping its due day and counters. */
function migrateReviewItem(item: ReviewItem): FsrsState {
  const migrated = migrateBoxToFsrs(item.box, item.due);
  return { ...migrated, reviews: Math.max(1, item.seen), lapses: item.misses };
}

/** The state a review should build on; does not mutate or attach to `item`. */
function stateOf(item: ReviewItem): FsrsState {
  return fsrsStates.get(item) ?? storedFsrsState((item as unknown as Record<string, unknown>).fsrs) ?? migrateReviewItem(item);
}

function withFsrsState(item: ReviewItem, state: FsrsState): ReviewItem {
  fsrsStates.set(item, state);
  Object.defineProperty(item, 'toJSON', {
    value: () => ({ ...item, fsrs: state }),
    enumerable: false,
    configurable: true
  });
  return item;
}

/** The FSRS state currently attached to an item, if any. Exposed for tests and migration. */
export function fsrsStateOf(item: ReviewItem): FsrsState | undefined {
  return fsrsStates.get(item) ?? storedFsrsState((item as unknown as Record<string, unknown>).fsrs);
}

/**
 * Attach FSRS state to an item loaded from storage or a backup. A saved FSRS
 * sidecar wins; an old Leitner item is migrated once, preserving its due day.
 * The returned item has the old four fields and hides the FSRS state from
 * equality/spread but not from JSON persistence.
 */
export function hydrateReviewItem(item: ReviewItem, stored?: unknown): ReviewItem {
  const state = storedFsrsState(stored) ?? migrateReviewItem(item);
  return withFsrsState(item, { ...state, due: item.due });
}

export function scheduleReview(item: ReviewItem | undefined, outcome: ReviewOutcome, today: number): ReviewItem {
  const seen = (item?.seen ?? 0) + 1;
  const misses = (item?.misses ?? 0) + (outcome === 'missed' || outcome === 'self-learning' ? 1 : 0);
  const current = item?.box ?? 0;
  const box: Box =
    outcome === 'missed' || outcome === 'self-learning'
      ? 1
      : outcome === 'correct'
        ? (Math.min(TOP_BOX, current + 1) as Box)
        : (Math.max(current, Math.min(2, current + 1)) as Box);

  const prior: FsrsState = item
    ? stateOf(item)
    : { stability: 0, difficulty: 0, due: today, lastReview: null, reviews: 0, lapses: 0 };
  const next = reviewFsrs(prior, OUTCOME_RATING[outcome], today);
  const successful = outcome === 'correct' || outcome === 'self-known';
  const due = successful ? Math.max(next.due, today + MIN_SUCCESSFUL_INTERVAL_DAYS) : next.due;

  return withFsrsState({ box, due, seen, misses }, { ...next, due });
}

export const isDue = (item: ReviewItem, today: number) => item.due <= today;

/** Whole local day number for a timestamp (callers in the client pass `Date.now()`). */
export function dayNumber(epochMs: number, timezoneOffsetMinutes: number): number {
  return Math.floor((epochMs - timezoneOffsetMinutes * 60_000) / 86_400_000);
}
