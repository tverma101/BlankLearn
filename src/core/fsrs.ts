/**
 * FSRS-6 spaced review, deterministic and framework-independent.
 *
 * FSRS is the scheduler used by Anki and RemNote: it fits a stability and a
 * difficulty per item instead of moving a card through fixed boxes. The memory
 * state is updated from the four review ratings (Again, Hard, Good, Easy) and
 * the elapsed whole days; the next due day is derived from the requested
 * retention. The caller passes every day number, so core never reads a clock.
 *
 * This module is intentionally the model, not the flashcard UI. The scheduler
 * has no learning or relearning steps: this app works in whole local days, so a
 * first review is due tomorrow (Again/Hard/Good) or when its stability says
 * (Easy) instead of after a ten-minute step. The model math matches FSRS-6;
 * the day-only scheduling wrapper is ours.
 *
 * References: FSRS-6 formulas and the default weights from
 * open-spaced-repetition/ts-fsrs v5.4.2 (`FSRS-6.test.ts`,
 * `algorithm.test.ts`) and fsrs-rs `model_v6.rs`. The vectors in
 * `tests/core/fsrs.test.ts` are those published reference values.
 */

/** FSRS-6 default weights. w0..w3 initial stability, w4/w5 initial difficulty,
 * w6/w7 difficulty update, w8..w10 recall stability, w11..w14 lapse stability,
 * w15 Hard penalty, w16 Easy bonus, w17..w19 same-day reviews, w20 decay. */
export const FSRS_DEFAULT_PARAMETERS: readonly number[] = [
  0.212, 1.2931, 2.3065, 8.2956, 6.4133, 0.8334, 3.0194, 0.001, 1.8722,
  0.1666, 0.796, 1.4835, 0.0614, 0.2629, 1.6483, 0.6014, 1.8729, 0.5425,
  0.0912, 0.0658, 0.1542,
];

export const FSRS_VERSION = 'FSRS-6';

/** 1 = Again, 2 = Hard, 3 = Good, 4 = Easy. */
export type FsrsRating = 1 | 2 | 3 | 4;

/** The four ratings, named for callers that do not want magic numbers. */
export const FSRS_RATING = { again: 1, hard: 2, good: 3, easy: 4 } as const;

/**
 * One item's memory state. `stability` is the days until recall probability
 * falls to the requested retention; `difficulty` is 1 (easy) to 10 (hard).
 * `due` and `lastReview` are whole local day numbers.
 */
export type FsrsState = {
  stability: number;
  difficulty: number;
  due: number;
  /** `null` for a new item that has never been reviewed. */
  lastReview: number | null;
  /** Number of reviews, including the first. */
  reviews: number;
  /** Again ratings after the first review (a forgotten review). */
  lapses: number;
};

export type FsrsOptions = {
  /** Defaults to `FSRS_DEFAULT_PARAMETERS`. Must be 21 finite weights. */
  parameters?: readonly number[];
  /** Recall probability the next interval aims for. Default 0.9. */
  desiredRetention?: number;
  /** Hard cap on a next interval in days. Default 36500. */
  maximumInterval?: number;
  /**
   * Enable the FSRS-6 same-day branch. Default true. With whole-day scheduling
   * this only matters when a caller reviews an item twice on the same day.
   */
  shortTerm?: boolean;
};

const S_MIN = 0.001;
const S_MAX = 36500;
const D_MIN = 1;
const D_MAX = 10;
const DEFAULT_RETENTION = 0.9;
const DEFAULT_MAX_INTERVAL = 36500;

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

function resolveParameters(parameters?: readonly number[]): readonly number[] {
  const resolved = parameters ?? FSRS_DEFAULT_PARAMETERS;
  if (resolved.length !== 21 || resolved.some((weight) => !Number.isFinite(weight))) {
    throw new RangeError('FSRS parameters must be 21 finite numbers.');
  }
  return resolved;
}

function validateRating(rating: FsrsRating): FsrsRating {
  if (rating !== 1 && rating !== 2 && rating !== 3 && rating !== 4) {
    throw new RangeError('An FSRS rating must be 1 (Again), 2 (Hard), 3 (Good) or 4 (Easy).');
  }
  return rating;
}

function validateDay(value: number, name: string): void {
  if (!Number.isFinite(value)) throw new RangeError(`${name} must be a finite day number.`);
}

/** FSRS-6 decay (`-w20`) and factor (`0.9^(1/decay) - 1`). */
function curve(parameters: readonly number[]): { decay: number; factor: number } {
  const decay = -parameters[20];
  return { decay, factor: 0.9 ** (1 / decay) - 1 };
}

/** Probability of recall after `elapsedDays`, for a given stability. */
export function retrievability(elapsedDays: number, stability: number, parameters?: readonly number[]): number {
  if (!(stability > 0)) return 0;
  const { decay, factor } = curve(resolveParameters(parameters));
  const days = Math.max(0, elapsedDays);
  return (1 + (factor * days) / clamp(stability, S_MIN, S_MAX)) ** decay;
}

/**
 * Whole days until recall probability falls to `desiredRetention`. Rounded,
 * at least one day, and capped by `maximumInterval`.
 */
export function nextInterval(
  stability: number,
  options: Pick<FsrsOptions, 'desiredRetention' | 'maximumInterval' | 'parameters'> = {},
): number {
  const parameters = resolveParameters(options.parameters);
  const { decay, factor } = curve(parameters);
  const retention = clamp(options.desiredRetention ?? DEFAULT_RETENTION, 0.0001, 0.9999);
  const maximum = Math.max(1, options.maximumInterval ?? DEFAULT_MAX_INTERVAL);
  const raw = (clamp(stability, S_MIN, S_MAX) / factor) * (retention ** (1 / decay) - 1);
  return Math.min(maximum, Math.max(1, Math.round(raw)));
}

/** FSRS-6 initial stability: the rating's first default weight. */
export function initialStability(rating: FsrsRating, parameters?: readonly number[]): number {
  const weights = resolveParameters(parameters);
  return clamp(weights[validateRating(rating) - 1] as number, S_MIN, S_MAX);
}

function initialDifficultyRaw(rating: FsrsRating, parameters: readonly number[]): number {
  return parameters[4]! - Math.exp(parameters[5]! * (rating - 1)) + 1;
}

/** FSRS-6 initial difficulty, clamped to 1..10. */
export function initialDifficulty(rating: FsrsRating, parameters?: readonly number[]): number {
  const weights = resolveParameters(parameters);
  return clamp(initialDifficultyRaw(validateRating(rating), weights), D_MIN, D_MAX);
}

/**
 * FSRS-6 difficulty after a review: linear damping plus mean reversion toward
 * the Easy initial difficulty. The reference implementations use the
 * unclamped Easy target, even though it is below the valid 1..10 range.
 */
export function nextDifficulty(difficulty: number, rating: FsrsRating, parameters?: readonly number[]): number {
  const weights = resolveParameters(parameters);
  const current = clamp(difficulty, D_MIN, D_MAX);
  const delta = -weights[6]! * (validateRating(rating) - 3);
  const damped = current + (delta * (10 - current)) / 9;
  const target = initialDifficultyRaw(4, weights);
  return clamp(weights[7]! * target + (1 - weights[7]!) * damped, D_MIN, D_MAX);
}

/** FSRS-6 stability after a successful recall (Hard, Good or Easy). */
export function nextRecallStability(
  stability: number,
  difficulty: number,
  currentRetrievability: number,
  rating: FsrsRating,
  parameters?: readonly number[],
): number {
  const weights = resolveParameters(parameters);
  const hardPenalty = rating === 2 ? weights[15]! : 1;
  const easyBonus = rating === 4 ? weights[16]! : 1;
  const next =
    clamp(stability, S_MIN, S_MAX) *
    (1 +
      Math.exp(weights[8]!) *
        (11 - clamp(difficulty, D_MIN, D_MAX)) *
        clamp(stability, S_MIN, S_MAX) ** -weights[9]! *
        (Math.exp(weights[10]! * (1 - currentRetrievability)) - 1) *
        hardPenalty *
        easyBonus);
  return clamp(next, S_MIN, S_MAX);
}

/**
 * FSRS-6 stability after forgetting (Again). The post-lapse stability is
 * capped so a long-established item cannot gain stability by being forgotten.
 */
export function nextForgetStability(
  stability: number,
  difficulty: number,
  currentRetrievability: number,
  parameters?: readonly number[],
): number {
  const weights = resolveParameters(parameters);
  const current = clamp(stability, S_MIN, S_MAX);
  const next =
    weights[11]! *
    clamp(difficulty, D_MIN, D_MAX) ** -weights[12]! *
    ((current + 1) ** weights[13]! - 1) *
    Math.exp(weights[14]! * (1 - currentRetrievability));
  const cap = current * Math.exp(-weights[17]! * weights[18]!);
  return clamp(Math.min(next, cap), S_MIN, S_MAX);
}

/**
 * FSRS-6 same-day stability. Hard, Good and Easy never reduce stability below
 * its current value; Again may.
 */
export function nextShortTermStability(stability: number, rating: FsrsRating, parameters?: readonly number[]): number {
  const weights = resolveParameters(parameters);
  const current = clamp(stability, S_MIN, S_MAX);
  const multiplier = Math.exp(weights[17]! * (validateRating(rating) - 3 + weights[18]!)) * current ** -weights[19]!;
  return clamp(current * (rating >= 2 ? Math.max(1, multiplier) : multiplier), S_MIN, S_MAX);
}

/**
 * Apply one rating on `today` and return the next state. Pure: `state` is not
 * mutated. The first review initializes stability and difficulty; later
 * reviews use the FSRS-6 same-day, forgetting or recall branch.
 */
export function reviewFsrs(
  state: FsrsState,
  rating: FsrsRating,
  today: number,
  options: FsrsOptions = {},
): FsrsState {
  validateDay(today, 'today');
  const weights = resolveParameters(options.parameters);
  const validated = validateRating(rating);
  const isNew = state.reviews <= 0 || !(state.stability > 0);

  let stability: number;
  let difficulty: number;
  if (isNew) {
    stability = initialStability(validated, weights);
    difficulty = initialDifficulty(validated, weights);
  } else {
    const lastReview = state.lastReview ?? today;
    const elapsed = Math.max(0, today - lastReview);
    const recall = retrievability(elapsed, state.stability, weights);
    stability =
      options.shortTerm !== false && elapsed === 0
        ? nextShortTermStability(state.stability, validated, weights)
        : validated === 1
          ? nextForgetStability(state.stability, state.difficulty, recall, weights)
          : nextRecallStability(state.stability, state.difficulty, recall, validated, weights);
    difficulty = nextDifficulty(state.difficulty, validated, weights);
  }

  const due = today + nextInterval(stability, options);
  return {
    stability,
    difficulty,
    due,
    lastReview: today,
    reviews: state.reviews + 1,
    // A first "Again" is the start of learning, not a forgotten review.
    lapses: state.lapses + (!isNew && validated === 1 ? 1 : 0),
  };
}

/** A brand-new item reviewed for the first time on `today`. */
export function createFsrsState(rating: FsrsRating, today: number, options: FsrsOptions = {}): FsrsState {
  return reviewFsrs(
    { stability: 0, difficulty: 0, due: today, lastReview: null, reviews: 0, lapses: 0 },
    rating,
    today,
    options,
  );
}

/**
 * Convert a saved Leitner item without changing its due day. The box maps to
 * the FSRS initial stability for the rating that most likely put it there
 * (Again, Hard, Good, Easy, then an extended Easy gap for the top box), with a
 * neutral difficulty. `lastReview` is placed so the item's current interval is
 * preserved; hydrate overrides `reviews`/`lapses` with the saved counters.
 */
export function migrateBoxToFsrs(box: 1 | 2 | 3 | 4 | 5, due: number): FsrsState {
  validateDay(due, 'due');
  const stability = [
    FSRS_DEFAULT_PARAMETERS[0]!,
    FSRS_DEFAULT_PARAMETERS[1]!,
    FSRS_DEFAULT_PARAMETERS[2]!,
    FSRS_DEFAULT_PARAMETERS[3]!,
    16,
  ][box - 1];
  if (stability === undefined) throw new RangeError('A Leitner box must be 1..5.');
  return {
    stability,
    difficulty: 5,
    due,
    lastReview: due - Math.max(1, Math.round(stability)),
    reviews: box,
    lapses: 0,
  };
}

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

  const rating = validateRating(options.rating ?? 3);
  const work = states.map((state) => ({ ...state }));
  const loads: Array<{ day: number; count: number }> = [];
  let reviews = 0;

  for (let day = options.today; day < options.examDay; day += 1) {
    let count = 0;
    for (let index = 0; index < work.length; index += 1) {
      const state = work[index]!;
      if (state.due > day) continue;
      work[index] = reviewFsrs(state, rating, day, options);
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
