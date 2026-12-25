import { describe, expect, it } from 'vitest';
import {
  FSRS_DEFAULT_PARAMETERS,
  FSRS_VERSION,
  createFsrsState,
  initialDifficulty,
  initialStability,
  nextDifficulty,
  nextForgetStability,
  nextInterval,
  nextRecallStability,
  nextShortTermStability,
  retrievability,
  reviewFsrs,
  type FsrsState,
} from '../../src/core/fsrs';

const emptyState = (due = 0): FsrsState => ({
  stability: 0,
  difficulty: 0,
  due,
  lastReview: null,
  reviews: 0,
  lapses: 0,
});

describe('FSRS-6 reference vectors', () => {
  it('uses the published FSRS-6 default weights', () => {
    expect(FSRS_VERSION).toBe('FSRS-6');
    expect(FSRS_DEFAULT_PARAMETERS).toHaveLength(21);
    expect(FSRS_DEFAULT_PARAMETERS[0]).toBe(0.212);
    expect(FSRS_DEFAULT_PARAMETERS[20]).toBe(0.1542);
  });

  it('initialises stability and difficulty from the first rating', () => {
    const ratings = [1, 2, 3, 4] as const;
    expect(ratings.map((rating) => initialStability(rating))).toEqual([0.212, 1.2931, 2.3065, 8.2956]);
    const difficulty = ratings.map((rating) => initialDifficulty(rating));
    expect(difficulty[0]).toBeCloseTo(6.4133, 4);
    expect(difficulty[1]).toBeCloseTo(5.11217071, 4);
    expect(difficulty[2]).toBeCloseTo(2.11810397, 4);
    expect(difficulty[3]).toBe(1);
  });

  it('matches the published difficulty-update vector at D=5', () => {
    const ratings = [1, 2, 3, 4] as const;
    const values = ratings.map((rating) => nextDifficulty(5, rating));
    expect(values[0]).toBeCloseTo(8.34176237, 4);
    expect(values[1]).toBeCloseTo(6.66599536, 4);
    expect(values[2]).toBeCloseTo(4.99022837, 4);
    expect(values[3]).toBeCloseTo(3.31446137, 4);
  });

  it('matches the published recall-stability vector', () => {
    const cases = [
      { rating: 1 as const, difficulty: 1, recall: 0.9, expected: 25.60252118 },
      { rating: 2 as const, difficulty: 2, recall: 0.8, expected: 28.22657096 },
      { rating: 3 as const, difficulty: 3, recall: 0.7, expected: 58.65599107 },
      { rating: 4 as const, difficulty: 4, recall: 0.6, expected: 127.2266925 },
    ];
    for (const { rating, difficulty, recall, expected } of cases) {
      expect(nextRecallStability(5, difficulty, recall, rating)).toBeCloseTo(expected, 4);
    }
  });

  it('matches the published forget-stability vector', () => {
    const cases = [
      { difficulty: 1, recall: 0.9, expected: 1.05253961 },
      { difficulty: 2, recall: 0.8, expected: 1.18943295 },
      { difficulty: 3, recall: 0.7, expected: 1.36808387 },
      { difficulty: 4, recall: 0.6, expected: 1.58498896 },
    ];
    for (const { difficulty, recall, expected } of cases) {
      expect(nextForgetStability(5, difficulty, recall)).toBeCloseTo(expected, 4);
    }
  });

  it('matches the published same-day stability vector', () => {
    const ratings = [1, 2, 3, 4] as const;
    const values = ratings.map((rating) => nextShortTermStability(5, rating));
    expect(values[0]).toBeCloseTo(1.596818, 4);
    expect(values[1]).toBeCloseTo(5, 4);
    expect(values[2]).toBeCloseTo(5, 4);
    expect(values[3]).toBeCloseTo(8.12960956, 4);
  });

  it('matches the published retrievability vector', () => {
    expect(retrievability(0, 1)).toBe(1);
    expect(retrievability(1, 1)).toBeCloseTo(0.9, 4);
    expect(retrievability(2, 1)).toBeCloseTo(0.84588465, 4);
    expect(retrievability(3, 1)).toBeCloseTo(0.8093881, 4);
  });

  it('matches the published interval vector', () => {
    const intervals = Array.from({ length: 10 }, (_, index) =>
      nextInterval(1, {
        desiredRetention: (index + 1) / 10,
        maximumInterval: Number.MAX_SAFE_INTEGER,
      }),
    );
    expect(intervals).toEqual([3116769, 34793, 2508, 387, 90, 27, 9, 3, 1, 1]);
  });
});

describe('reviewFsrs', () => {
  it('matches the published six-review memory-state vector', () => {
    let state = emptyState();
    // Again at day 0, Good at day 0, then elapsed 1, 3, 8 and 21 days.
    state = reviewFsrs(state, 1, 0);
    state = reviewFsrs(state, 3, 0);
    state = reviewFsrs(state, 3, 1);
    state = reviewFsrs(state, 3, 4);
    state = reviewFsrs(state, 3, 12);
    state = reviewFsrs(state, 3, 33);
    expect(state.stability).toBeCloseTo(53.62691, 4);
    expect(state.difficulty).toBeCloseTo(6.3574867, 4);

    let longTerm = emptyState();
    for (const [rating, day] of [
      [1, 0],
      [3, 0],
      [3, 1],
      [3, 4],
      [3, 12],
      [3, 33],
    ] as const) {
      longTerm = reviewFsrs(longTerm, rating, day, { shortTerm: false });
    }
    expect(longTerm.stability).toBeCloseTo(53.335106, 4);
    expect(longTerm.difficulty).toBeCloseTo(6.3574867, 4);
  });

  it('initialises a new item and due day from its first rating', () => {
    const easy = createFsrsState(4, 10);
    expect(easy.stability).toBeCloseTo(8.2956, 4);
    expect(easy.difficulty).toBe(1);
    expect(easy.due).toBe(18);
    expect(easy.reviews).toBe(1);
    expect(easy.lapses).toBe(0);

    const again = createFsrsState(1, 10);
    expect(again.due).toBe(11);
    expect(again.lapses).toBe(0);
  });

  it('counts a later Again as a lapse but never mutates the input state', () => {
    const first = createFsrsState(3, 0);
    const before = { ...first };
    const missed = reviewFsrs(first, 1, 3);
    expect(first).toEqual(before);
    expect(missed.lapses).toBe(1);
    expect(missed.reviews).toBe(2);
    expect(missed.stability).toBeLessThan(first.stability);
  });

  it('is deterministic for the same state, rating and day', () => {
    const state = createFsrsState(3, 4);
    expect(reviewFsrs(state, 2, 11)).toEqual(reviewFsrs(state, 2, 11));
  });
});

describe('FSRS input validation and boundaries', () => {
  it('rejects parameters that are not 21 finite weights', () => {
    expect(() => retrievability(1, 1, [1, 2, 3])).toThrow(RangeError);
    expect(() => nextInterval(1, { parameters: [...FSRS_DEFAULT_PARAMETERS.slice(0, 20), Number.NaN] })).toThrow(RangeError);
    expect(() => initialStability(3, [])).toThrow(RangeError);
    expect(() =>
      reviewFsrs(emptyState(), 3, 0, { parameters: FSRS_DEFAULT_PARAMETERS.map(() => Number.POSITIVE_INFINITY) }),
    ).toThrow(RangeError);
  });

  it('rejects ratings outside 1..4', () => {
    for (const rating of [0, 5, -1, 1.5]) {
      expect(() => initialStability(rating as 1), `initialStability ${rating}`).toThrow(RangeError);
      expect(() => initialDifficulty(rating as 1), `initialDifficulty ${rating}`).toThrow(RangeError);
      expect(() => nextDifficulty(5, rating as 1), `nextDifficulty ${rating}`).toThrow(RangeError);
      expect(() => reviewFsrs(emptyState(), rating as 1, 0), `reviewFsrs ${rating}`).toThrow(RangeError);
    }
  });

  it('rejects non-finite day numbers', () => {
    expect(() => reviewFsrs(emptyState(), 3, Number.NaN)).toThrow(RangeError);
    expect(() => reviewFsrs(emptyState(), 3, Number.POSITIVE_INFINITY)).toThrow(RangeError);
  });

  it('clamps elapsed days, non-positive stability, and interval bounds', () => {
    expect(retrievability(5, 0)).toBe(0);
    expect(retrievability(5, -1)).toBe(0);
    expect(retrievability(-5, 1)).toBe(1);
    expect(nextInterval(0.001)).toBe(1);
    expect(nextInterval(100, { maximumInterval: 30 })).toBe(30);
    expect(nextInterval(100, { maximumInterval: 0 })).toBe(1);
    expect(createFsrsState(4, 5, { maximumInterval: 3 }).due).toBe(8);
  });

  it('treats zero reviews or zero stability as a new item', () => {
    const zeroReviews: FsrsState = { stability: 5, difficulty: 5, due: 0, lastReview: 0, reviews: 0, lapses: 0 };
    const freshFromReviews = reviewFsrs(zeroReviews, 3, 0);
    expect(freshFromReviews.stability).toBeCloseTo(2.3065, 4);
    expect(freshFromReviews.difficulty).toBeCloseTo(2.11810397, 4);
    expect(freshFromReviews.reviews).toBe(1);

    const zeroStability: FsrsState = { stability: 0, difficulty: 5, due: 0, lastReview: 0, reviews: 3, lapses: 0 };
    expect(reviewFsrs(zeroStability, 3, 1).stability).toBeCloseTo(2.3065, 4);
  });
});
