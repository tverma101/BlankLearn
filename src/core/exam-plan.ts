/**
 * Exam-date planning: a deterministic simulation of the reviews due before an
 * exam. This module owns only planning; the FSRS memory model lives in
 * `fsrs.ts`, and saved review state lives in `review.ts`.
 *
 * The result separates the exact average load from the busiest day's required
 * capacity. `achievable` is derived from the exposed numbers, so callers never
 * have to reconcile a rounded target with a different peak.
 */

import {
  FSRS_RATING,
  reviewFsrs,
  validateDay,
  validateRating,
  type FsrsOptions,
  type FsrsRating,
  type FsrsState,
} from './fsrs.js';

export type ExamPlanOptions = FsrsOptions & {
  /** Whole local day the exam is on. The exam day itself has no reviews. */
  examDay: number;
  /** Reviews the learner can do in one day. Default 100. */
  dailyCapacity?: number;
  today: number;
  /** Assumed rating for every due review. Default Good (3). */
  rating?: FsrsRating;
};

export type ExamPlan = {
  /** Study days from today up to, but not including, the exam day. */
  days: number;
  /** Reviews the simulation can schedule before the exam. */
  reviews: number;
  /** Exact average reviews per study day; 0 when there are no study days. */
  averageReviewsPerDay: number;
  /** Busiest single day; this is the daily capacity the plan actually needs. */
  requiredDailyCapacity: number;
  /** The daily capacity supplied by the caller, defaulted to 100. */
  dailyCapacity: number;
  /**
   * Reviews due on or before the exam that cannot be scheduled because there
   * are no study days. This is 0 for every plan with at least one study day.
   */
  unscheduledReviews: number;
  achievable: boolean;
  reason: 'no-study-days' | 'over-capacity' | null;
  /** Days with at least one review, in day order. */
  loads: ReadonlyArray<{ day: number; count: number }>;
};

/**
 * Plan the reviews due before an exam. Starting from today, every item whose
 * due day arrives is reviewed with `rating` (Good by default) and rescheduled
 * by the same FSRS model. The result separates the exact average load from the
 * busiest day's required capacity, and exposes the caller's capacity so
 * `achievable` can be read directly as:
 *
 *   unscheduledReviews === 0 && requiredDailyCapacity <= dailyCapacity
 *
 * This is a deterministic floor, not a promise: it assumes every review is
 * recalled at the chosen rating and only counts reviews due before the exam.
 */
export function planExam(states: readonly FsrsState[], options: ExamPlanOptions): ExamPlan {
  validateDay(options.today, 'today');
  validateDay(options.examDay, 'examDay');
  const dailyCapacity = options.dailyCapacity ?? 100;
  if (!(dailyCapacity > 0) || !Number.isFinite(dailyCapacity)) {
    throw new RangeError('dailyCapacity must be a positive number.');
  }
  const days = Math.max(0, options.examDay - options.today);
  if (days === 0) {
    const unscheduledReviews = states.filter((state) => state.due <= options.examDay).length;
    const requiredDailyCapacity = 0;
    const achievable = unscheduledReviews === 0 && requiredDailyCapacity <= dailyCapacity;
    return {
      days: 0,
      reviews: 0,
      averageReviewsPerDay: 0,
      requiredDailyCapacity,
      dailyCapacity,
      unscheduledReviews,
      achievable,
      reason: achievable ? null : 'no-study-days',
      loads: [],
    };
  }

  const rating = validateRating(options.rating ?? FSRS_RATING.good);
  const work = states.map((state) => ({ ...state }));
  const loads: Array<{ day: number; count: number }> = [];
  let reviews = 0;

  for (let day = options.today; day < options.examDay; day += 1) {
    let count = 0;
    for (let index = 0; index < work.length; index += 1) {
      const state = work[index]!;
      if (state.due > day) continue;
      const next = reviewFsrs(state, rating, day, options);
      // `scheduleReview` carries the product's two-day floor for a successful
      // review of a card with prior history; the forecast has to use the same
      // due day or it can invent an extra repetition before the exam.
      const experienced = state.reviews > 0 || state.lastReview !== null;
      work[index] =
        rating !== FSRS_RATING.again && experienced ? { ...next, due: Math.max(next.due, day + 2) } : next;
      count += 1;
    }
    if (count > 0) {
      loads.push({ day, count });
      reviews += count;
    }
  }

  const requiredDailyCapacity = loads.reduce((peak, load) => Math.max(peak, load.count), 0);
  const unscheduledReviews = 0;
  const achievable = unscheduledReviews === 0 && requiredDailyCapacity <= dailyCapacity;
  return {
    days,
    reviews,
    averageReviewsPerDay: reviews / days,
    requiredDailyCapacity,
    dailyCapacity,
    unscheduledReviews,
    achievable,
    reason: achievable ? null : unscheduledReviews > 0 ? 'no-study-days' : 'over-capacity',
    loads,
  };
}
