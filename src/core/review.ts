/**
 * Spaced review (PRD-3): a small Leitner scheduler. Pure: the caller passes
 * `today` as a whole day number, so core never reads the clock.
 */

/** Days until the next review for boxes 1–5. */
export const BOX_DAYS = [1, 2, 4, 8, 16] as const;
export const TOP_BOX = 5;

export type Box = 1 | 2 | 3 | 4 | 5;
export type ReviewItem = { box: Box; due: number; seen: number; misses: number };

/**
 * - `correct`: recalled (typed). Moves up one box.
 * - `missed`: back to box 1, due tomorrow.
 * - `self-known`: a flashcard sorted into "know". Counts less: it moves up
 *   only to box 2, and never past where typed answers put the card.
 * - `self-learning`: a flashcard sorted into "still learning"; same as missed.
 */
export type ReviewOutcome = 'correct' | 'missed' | 'self-known' | 'self-learning';

const dueIn = (box: Box, today: number) => today + BOX_DAYS[box - 1];

export function scheduleReview(item: ReviewItem | undefined, outcome: ReviewOutcome, today: number): ReviewItem {
  const seen = (item?.seen ?? 0) + 1;
  const misses = item?.misses ?? 0;
  if (outcome === 'missed' || outcome === 'self-learning') {
    return { box: 1, due: today + 1, seen, misses: misses + 1 };
  }
  const current = item?.box ?? 0;
  const box = (outcome === 'correct' ? Math.min(TOP_BOX, current + 1) : Math.max(current, Math.min(2, current + 1))) as Box;
  return { box, due: dueIn(box, today), seen, misses };
}

export const isDue = (item: ReviewItem, today: number) => item.due <= today;

/** Whole local day number for a timestamp (callers in the client pass `Date.now()`). */
export function dayNumber(epochMs: number, timezoneOffsetMinutes: number): number {
  return Math.floor((epochMs - timezoneOffsetMinutes * 60_000) / 86_400_000);
}
