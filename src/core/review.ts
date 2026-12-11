/**
 * Spaced review (PRD-3): the app's single review scheduler is FSRS-6. The
 * caller passes `today` as a whole day number, so core never reads the clock.
 *
 * `ReviewItem` keeps the original fields for saved data and display and adds a
 * plain `fsrs` field. New and migrated items always carry it; a pre-FSRS saved
 * item has no `fsrs` until `hydrateReviewItem` converts it from its box.
 *
 * `box` is a compatibility/mastery label, not a scheduler: FSRS owns the
 * interval. `due` mirrors `fsrs.due` for the existing UI and due calculations.
 *
 * The FSRS model math lives in `fsrs.ts`; exam-date planning lives in
 * `exam-plan.ts`. This module owns the saved review shape, its hydration and
 * migration, and the review-specific scheduling policy.
 */

import {
  FSRS_RATING,
  initialStability,
  reviewFsrs,
  validateDay,
  type FsrsRating,
  type FsrsState,
} from './fsrs.js';

/** Days until the next review for legacy boxes 1–5. Kept for saved data and display. */
export const BOX_DAYS = [1, 2, 4, 8, 16] as const;
export const TOP_BOX = 5;

export type Box = 1 | 2 | 3 | 4 | 5;
export type ReviewItem = {
  box: Box;
  due: number;
  seen: number;
  misses: number;
  /** FSRS-6 memory state. Absent only on pre-FSRS saved items. */
  fsrs?: FsrsState;
};

/**
 * - `correct`: recalled (typed). FSRS Good.
 * - `missed`: FSRS Again.
 * - `self-known`: a flashcard sorted into "know". FSRS Hard, so it counts less
 *   than a typed recall, matching the old box-2 ceiling.
 * - `self-learning`: a flashcard sorted into "still learning"; FSRS Again.
 */
export type ReviewOutcome = 'correct' | 'missed' | 'self-known' | 'self-learning';

const OUTCOME_RATING: Record<ReviewOutcome, FsrsRating> = {
  correct: FSRS_RATING.good,
  missed: FSRS_RATING.again,
  'self-known': FSRS_RATING.hard,
  'self-learning': FSRS_RATING.again,
};

/**
 * Product policy carried over from the box scheduler: once an item has been
 * reviewed before, a successful review never comes back the next day. The old
 * boxes gave such successes a two-day minimum (box 2). First-time successes
 * are left to FSRS, where Good is two days and Hard is one.
 */
const MIN_PRIOR_SUCCESS_INTERVAL_DAYS = 2;

/**
 * Convert a saved Leitner box without changing its due day. The box maps to
 * the FSRS initial stability for the rating that most likely put it there
 * (Again, Hard, Good, Easy, then an extended Easy gap for the top box), with a
 * neutral difficulty. This adapter lives beside `ReviewItem` because boxes are
 * saved review state, not FSRS model math.
 */
export function migrateBoxToFsrs(box: Box, due: number): FsrsState {
  validateDay(due, 'due');
  // Boxes 1–4 map to the four FSRS ratings; box 5 keeps the old extended gap.
  const stability = box === 5 ? 16 : initialStability(box);
  return {
    stability,
    difficulty: 5,
    due,
    lastReview: due - Math.max(1, Math.round(stability)),
    reviews: box,
    lapses: 0,
  };
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  Boolean(value) && typeof value === 'object' && !Array.isArray(value);

/** A stored fsrs record is untrusted (backups and localStorage); anything odd is ignored. */
function validFsrsState(value: unknown): FsrsState | undefined {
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
  return validFsrsState(item.fsrs) ?? migrateReviewItem(item);
}

/** `due` is the UI-facing projection of the single FSRS due value. */
function withFsrsState(item: ReviewItem, state: FsrsState): ReviewItem {
  return { ...item, due: state.due, fsrs: state };
}

/**
 * Attach plain FSRS state to an item loaded from storage or a backup. A saved
 * `fsrs` field wins; an old Leitner item is migrated once, preserving its due
 * day. The FSRS state is enumerable and serializes like any other field.
 */
export function hydrateReviewItem(item: ReviewItem): ReviewItem {
  return withFsrsState(item, stateOf(item));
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
  const due = successful && item ? Math.max(next.due, today + MIN_PRIOR_SUCCESS_INTERVAL_DAYS) : next.due;

  return withFsrsState({ box, due, seen, misses }, { ...next, due });
}

export const isDue = (item: ReviewItem, today: number) => item.due <= today;

/** Whole local day number for a timestamp (callers in the client pass `Date.now()`). */
export function dayNumber(epochMs: number, timezoneOffsetMinutes: number): number {
  return Math.floor((epochMs - timezoneOffsetMinutes * 60_000) / 86_400_000);
}
