import { describe, expect, it } from 'vitest';
import {
  FSRS_DEFAULT_PARAMETERS,
  FSRS_VERSION,
  createFsrsState,
  initialDifficulty,
  initialStability,
  migrateBoxToFsrs,
  nextDifficulty,
  nextForgetStability,
  nextInterval,
  nextRecallStability,
  nextShortTermStability,
  planExam,
  retrievability,
  reviewFsrs,
  type ExamPlan,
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

const newStates = (count: number): FsrsState[] => Array.from({ length: count }, () => emptyState());

/** The result exposes every number its achievable flag is derived from. */
function expectPlanConsistent(plan: ExamPlan): void {
  expect(plan.averageReviewsPerDay).toBeCloseTo(plan.days === 0 ? 0 : plan.reviews / plan.days, 12);
  expect(plan.requiredDailyCapacity).toBe(plan.loads.reduce((peak, load) => Math.max(peak, load.count), 0));
  expect(plan.loads.reduce((total, load) => total + load.count, 0)).toBe(plan.reviews);
  expect(plan.achievable).toBe(plan.unscheduledReviews === 0 && plan.requiredDailyCapacity <= plan.dailyCapacity);
  expect(plan.reason).toBe(plan.achievable ? null : plan.unscheduledReviews > 0 ? 'no-study-days' : 'over-capacity');
}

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

describe('planExam', () => {
  it('reports the average load separately from the capacity the plan requires', () => {
    const plan = planExam(newStates(5), { today: 0, examDay: 7, dailyCapacity: 2 });
    expect(plan).toMatchObject({
      days: 7,
      reviews: 10,
      requiredDailyCapacity: 5,
      dailyCapacity: 2,
      unscheduledReviews: 0,
      achievable: false,
      reason: 'over-capacity',
      loads: [
        { day: 0, count: 5 },
        { day: 2, count: 5 },
      ],
    });
    expect(plan.averageReviewsPerDay).toBeCloseTo(10 / 7, 12);
    expectPlanConsistent(plan);
  });

  it('is achievable when capacity exactly matches the required peak', () => {
    const plan = planExam(newStates(5), { today: 0, examDay: 7, dailyCapacity: 5 });
    expect(plan).toMatchObject({
      days: 7,
      reviews: 10,
      requiredDailyCapacity: 5,
      dailyCapacity: 5,
      unscheduledReviews: 0,
      achievable: true,
      reason: null,
    });
    expect(plan.averageReviewsPerDay).toBeCloseTo(10 / 7, 12);
    expectPlanConsistent(plan);
  });

  it('reports a large backlog with the same contract', () => {
    const plan = planExam(newStates(100), { today: 0, examDay: 7, dailyCapacity: 20 });
    expect(plan).toMatchObject({
      days: 7,
      reviews: 200,
      requiredDailyCapacity: 100,
      dailyCapacity: 20,
      unscheduledReviews: 0,
      achievable: false,
      reason: 'over-capacity',
      loads: [
        { day: 0, count: 100 },
        { day: 2, count: 100 },
      ],
    });
    expect(plan.averageReviewsPerDay).toBeCloseTo(200 / 7, 12);
    expectPlanConsistent(plan);
  });

  it('flags work due on an exam today as unscheduled', () => {
    const plan = planExam(newStates(5), { today: 3, examDay: 3, dailyCapacity: 10 });
    expect(plan).toEqual({
      days: 0,
      reviews: 0,
      averageReviewsPerDay: 0,
      requiredDailyCapacity: 0,
      dailyCapacity: 10,
      unscheduledReviews: 5,
      achievable: false,
      reason: 'no-study-days',
      loads: [],
    });
    expectPlanConsistent(plan);
  });

  it('is achievable on an exam today when nothing is due', () => {
    const plan = planExam([], { today: 3, examDay: 3, dailyCapacity: 10 });
    expect(plan).toEqual({
      days: 0,
      reviews: 0,
      averageReviewsPerDay: 0,
      requiredDailyCapacity: 0,
      dailyCapacity: 10,
      unscheduledReviews: 0,
      achievable: true,
      reason: null,
      loads: [],
    });
    expectPlanConsistent(plan);
  });

  it('leaves a fully reviewed backlog with nothing to do', () => {
    const plan = planExam([migrateBoxToFsrs(5, 20)], { today: 0, examDay: 7, dailyCapacity: 5 });
    expect(plan).toEqual({
      days: 7,
      reviews: 0,
      averageReviewsPerDay: 0,
      requiredDailyCapacity: 0,
      dailyCapacity: 5,
      unscheduledReviews: 0,
      achievable: true,
      reason: null,
      loads: [],
    });
    expectPlanConsistent(plan);
  });

  it('lowers the average load as the exam moves later without lowering the peak', () => {
    const tomorrow = planExam(newStates(10), { today: 0, examDay: 1, dailyCapacity: 20 });
    const week = planExam(newStates(10), { today: 0, examDay: 7, dailyCapacity: 20 });
    const month = planExam(newStates(10), { today: 0, examDay: 30, dailyCapacity: 20 });

    expect(tomorrow).toMatchObject({ reviews: 10, averageReviewsPerDay: 10, requiredDailyCapacity: 10 });
    expect(week.reviews).toBe(20);
    expect(week.averageReviewsPerDay).toBeCloseTo(20 / 7, 12);
    expect(month).toMatchObject({ reviews: 30, averageReviewsPerDay: 1, requiredDailyCapacity: 10 });
    expect([tomorrow, week, month].every((plan) => plan.achievable)).toBe(true);
    for (const plan of [tomorrow, week, month]) expectPlanConsistent(plan);
  });

  it('is deterministic and leaves the input states untouched', () => {
    const states = [createFsrsState(3, 0), createFsrsState(1, 0), migrateBoxToFsrs(4, 0)];
    const before = states.map((state) => ({ ...state }));
    const plan = planExam(states, { today: 0, examDay: 14 });
    expect(plan).toEqual(planExam(states, { today: 0, examDay: 14 }));
    expect(states).toEqual(before);
    expectPlanConsistent(plan);
  });
});
