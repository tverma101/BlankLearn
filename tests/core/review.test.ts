import { describe, expect, it } from 'vitest';
import {
  TOP_BOX,
  dayNumber,
  hydrateReviewItem,
  isDue,
  migrateBoxToFsrs,
  scheduleReview,
  type ReviewItem,
} from '../../src/core/review';

const DAY = 20_000;

describe('scheduleReview (FSRS scheduler with a legacy box label)', () => {
  it('advances the box label while FSRS grows the gap', () => {
    let item = scheduleReview(undefined, 'correct', DAY);
    expect(item).toMatchObject({ box: 1, seen: 1, misses: 0 });
    expect(item.due).toBe(DAY + 2);
    const first = item.fsrs!;
    expect(first.stability).toBeCloseTo(2.3065, 4);

    for (let box = 2; box <= TOP_BOX; box += 1) item = scheduleReview(item, 'correct', item.due);
    expect(item.box).toBe(TOP_BOX);
    expect(item.seen).toBe(TOP_BOX);
    expect(item.fsrs).toBeDefined();
    expect(item.fsrs!.stability).toBeGreaterThan(first.stability);
    expect(item.due).toBe(item.fsrs!.due);
  });

  it('sends a missed card back to box 1, due tomorrow, and counts the miss', () => {
    const high: ReviewItem = { box: 4, due: DAY, seen: 6, misses: 0 };
    const missed = scheduleReview(high, 'missed', DAY);
    expect(missed).toMatchObject({ box: 1, due: DAY + 1, seen: 7, misses: 1 });
    expect(missed.fsrs!.stability).toBeLessThan(8);
    expect(scheduleReview(high, 'self-learning', DAY)).toMatchObject({ box: 1, due: DAY + 1, seen: 7, misses: 1 });
  });

  it('lets a flashcard "know" lift a card only to box 2, and never pull it down', () => {
    const fresh = scheduleReview(undefined, 'self-known', DAY);
    expect(fresh.box).toBe(1);
    // FSRS Hard gives a one-day interval; there is no separate compatibility floor.
    expect(fresh.due).toBe(DAY + 1);
    expect(fresh.fsrs!.difficulty).toBeCloseTo(5.11217071, 4);
    expect(scheduleReview(fresh, 'self-known', DAY).box).toBe(2);
    expect(scheduleReview({ box: 2, due: DAY, seen: 2, misses: 0 }, 'self-known', DAY).box).toBe(2);

    const typed: ReviewItem = { box: 4, due: DAY, seen: 5, misses: 0 };
    const sorted = scheduleReview(typed, 'self-known', DAY);
    expect(sorted.box).toBe(4);
    expect(sorted.due).toBe(sorted.fsrs!.due);
    // More than the old box-4 interval of eight days.
    expect(sorted.due).toBeGreaterThan(DAY + 8);
  });

  it('maps exact flashcard ratings to the four FSRS buttons', () => {
    const again = scheduleReview(undefined, 'self-again', DAY);
    const hard = scheduleReview(undefined, 'self-hard', DAY);
    const good = scheduleReview(undefined, 'self-good', DAY);
    const easy = scheduleReview(undefined, 'self-easy', DAY);
    expect(again.due).toBe(DAY + 1);
    expect(again.misses).toBe(1);
    expect(hard.due).toBe(DAY + 1);
    expect(good.due).toBe(DAY + 2);
    expect(easy.due).toBe(DAY + 8);
    expect(easy.due).toBeGreaterThan(good.due);
    expect(good.due).toBeGreaterThan(hard.due);
  });

  it('is pure: the same item, outcome and day give the same result', () => {
    const item: ReviewItem = { box: 3, due: DAY - 2, seen: 3, misses: 1 };
    const before = { ...item };
    const first = scheduleReview(item, 'correct', DAY);
    expect(first).toEqual(scheduleReview(item, 'correct', DAY));
    expect(item).toEqual(before);
    expect(item.fsrs).toBeUndefined();
    expect(first.fsrs).toBeDefined();
  });
});

describe('migrateBoxToFsrs', () => {
  it('keeps the saved due day and maps the box to an FSRS initial stability', () => {
    expect(migrateBoxToFsrs(3, 100)).toEqual({
      stability: 2.3065,
      difficulty: 5,
      due: 100,
      lastReview: 98,
      reviews: 3,
      lapses: 0,
    });
    expect(migrateBoxToFsrs(1, 1).stability).toBe(0.212);
    expect(migrateBoxToFsrs(2, 1).stability).toBe(1.2931);
    expect(migrateBoxToFsrs(5, 16).due).toBe(16);
    expect(migrateBoxToFsrs(1, 1).lastReview).toBe(0);
  });
});

describe('FSRS state persistence', () => {
  it('stores fsrs as a normal enumerable field', () => {
    const item = scheduleReview(undefined, 'correct', DAY);
    expect(Object.keys(item)).toEqual(['box', 'due', 'seen', 'misses', 'fsrs']);
    const spread = { ...item };
    expect(spread.fsrs).toEqual(item.fsrs);
    const stored = JSON.parse(JSON.stringify(item)) as ReviewItem;
    expect(stored.fsrs).toMatchObject({ stability: 2.3065, due: DAY + 2, reviews: 1, lapses: 0 });
    expect(stored).toEqual(item);
  });

  it('hydrates an old Leitner item once and round-trips its FSRS state', () => {
    const legacy: ReviewItem = { box: 3, due: DAY + 4, seen: 5, misses: 2 };
    const hydrated = hydrateReviewItem({ ...legacy });
    expect(hydrated).toMatchObject(legacy);
    expect(hydrated.fsrs).toMatchObject({
      stability: 2.3065,
      difficulty: 5,
      due: DAY + 4,
      lastReview: DAY + 2,
      reviews: 5,
      lapses: 2,
    });

    const stored = JSON.parse(JSON.stringify(hydrated)) as ReviewItem;
    const reloaded = hydrateReviewItem(stored);
    expect(reloaded).toEqual(hydrated);
    expect(reloaded.fsrs).toEqual(hydrated.fsrs);
  });
});

describe('isDue and dayNumber', () => {
  it('treats due on or before today as due', () => {
    expect(isDue({ box: 1, due: DAY, seen: 1, misses: 0 }, DAY)).toBe(true);
    expect(isDue({ box: 1, due: DAY + 1, seen: 1, misses: 0 }, DAY)).toBe(false);
  });

  it('counts local days from the timezone offset', () => {
    const utcMidnight = Date.UTC(2026, 11, 7);
    expect(dayNumber(utcMidnight, 0)).toBe(utcMidnight / 86_400_000);
    // 00:30 UTC is still the previous day five hours west (offset +300).
    expect(dayNumber(utcMidnight + 30 * 60_000, 300)).toBe(utcMidnight / 86_400_000 - 1);
  });
});
