import { describe, expect, it } from 'vitest';
import { planExam, type ExamPlan } from '../../src/core/exam-plan';
import { createFsrsState, reviewFsrs, type FsrsState } from '../../src/core/fsrs';
import { migrateBoxToFsrs } from '../../src/core/review';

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

  it('uses the two-day successful-review floor after repeated Again ratings', () => {
    let state = emptyState();
    for (let day = 0; day < 5; day += 1) state = reviewFsrs(state, 1, day);
    const plan = planExam([state], { today: 5, examDay: 8, dailyCapacity: 1 });
    expect(plan.loads).toEqual([
      { day: 5, count: 1 },
      { day: 7, count: 1 },
    ]);
    expect(plan.achievable).toBe(true);
    expectPlanConsistent(plan);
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
