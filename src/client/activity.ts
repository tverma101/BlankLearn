/**
 * Study activity across every set, for the dashboard. Like the progress
 * panel, every number is derived from stored graded sittings (attempts), never
 * from separate counters that could drift.
 */

import { dayNumber, isDue } from '../core/review';
import { activeReviewItems, memorizedCount } from './progress';
import { quizSittings, type Quiz } from './quizzes';
import type { Attempt, SetProgress } from './studyStore';

export type DayActivity = { day: number; answers: number; correct: number; sittings: number };

export type ActivitySummary = {
  /** The last `span` days, oldest first, ending today. */
  days: DayActivity[];
  /** Days in a row with at least one graded sitting, counting back from today (or yesterday, if today is still empty). */
  streak: number;
  /** Longest run of study days in the window. */
  bestStreak: number;
  todayAnswers: number;
  weekAnswers: number;
  /** Share right over the last 7 days, 0–100, or null with nothing graded. */
  weekAccuracy: number | null;
  activeDays: number;
};

/** The local day an attempt happened on. */
export function dayOf(at: number): number {
  return dayNumber(at, new Date(at).getTimezoneOffset());
}

/**
 * Whole calendar days from `at` to `now`: yesterday is 1 even an hour
 * after midnight, where a 24-hour span would still call it today.
 */
export function calendarDaysAgo(at: number, now = Date.now()): number {
  return dayOf(now) - dayOf(at);
}

/** Finished quiz sittings as activity entries, counted once each. */
export function quizAttempts(quizzes: readonly Quiz[]): Attempt[] {
  const out: Attempt[] = [];
  for (const quiz of quizzes) {
    for (const score of quizSittings(quiz)) {
      out.push({ at: score.at, mode: 'test', correct: score.correct, total: score.total, missed: [] });
    }
  }
  return out;
}

export function summarizeActivity(attempts: readonly Attempt[], todayNumber: number, span = 28): ActivitySummary {
  const byDay = new Map<number, DayActivity>();
  for (const a of attempts) {
    const day = dayOf(a.at);
    const entry = byDay.get(day) ?? { day, answers: 0, correct: 0, sittings: 0 };
    entry.answers += a.total;
    entry.correct += a.correct;
    entry.sittings += 1;
    byDay.set(day, entry);
  }
  const days: DayActivity[] = [];
  for (let d = todayNumber - span + 1; d <= todayNumber; d += 1) days.push(byDay.get(d) ?? { day: d, answers: 0, correct: 0, sittings: 0 });

  const studied = (d: number) => (byDay.get(d)?.sittings ?? 0) > 0;
  let streak = 0;
  for (let d = studied(todayNumber) ? todayNumber : todayNumber - 1; studied(d); d -= 1) streak += 1;

  let bestStreak = 0;
  let run = 0;
  for (const day of days) {
    run = day.sittings > 0 ? run + 1 : 0;
    bestStreak = Math.max(bestStreak, run);
  }
  bestStreak = Math.max(bestStreak, streak);

  const week = days.slice(-7);
  const weekAnswers = week.reduce((n, d) => n + d.answers, 0);
  const weekCorrect = week.reduce((n, d) => n + d.correct, 0);
  return {
    days,
    streak,
    bestStreak,
    todayAnswers: byDay.get(todayNumber)?.answers ?? 0,
    weekAnswers,
    weekAccuracy: weekAnswers ? Math.round((weekCorrect / weekAnswers) * 100) : null,
    activeDays: days.filter((d) => d.sittings > 0).length
  };
}

export type SetSnapshot = {
  id: string;
  title: string;
  cards: number | null;
  due: number;
  memorized: number;
  /** Last graded sitting, epoch ms. */
  lastStudied: number | null;
  /** Accuracy of the last three sittings, 0–100. */
  recentAccuracy: number | null;
  testBest: number | null;
};

/** One row of the dashboard's set table. Deleted cards don't count as due. */
export function snapshotSet(id: string, title: string, progress: SetProgress, todayNumber: number): SetSnapshot {
  const items = activeReviewItems(progress);
  const last = progress.attempts.slice(-3);
  const total = last.reduce((n, a) => n + a.total, 0);
  return {
    id,
    title,
    cards: progress.cardCount,
    due: items.filter(([, item]) => isDue(item, todayNumber)).length,
    memorized: memorizedCount(progress),
    lastStudied: progress.attempts.length ? Math.max(...progress.attempts.map((a) => a.at)) : null,
    recentAccuracy: total ? Math.round((last.reduce((n, a) => n + a.correct, 0) / total) * 100) : null,
    testBest: progress.testBest
  };
}

export type Suggestion = { kind: 'review' | 'weak' | 'resume' | 'new'; setId?: string; text: string };

/**
 * What to do next, most useful first: due cards beat a weak set, which beats
 * the set studied longest ago. Plain rules, so the advice is predictable.
 */
export function suggestNext(sets: readonly SetSnapshot[], totalDue: number): Suggestion[] {
  const out: Suggestion[] = [];
  if (totalDue > 0) out.push({ kind: 'review', text: `Review ${totalDue} due ${totalDue === 1 ? 'card' : 'cards'}` });
  const weak = sets
    .filter((s) => s.recentAccuracy !== null && s.recentAccuracy < 70)
    .sort((a, b) => (a.recentAccuracy as number) - (b.recentAccuracy as number))[0];
  if (weak) out.push({ kind: 'weak', setId: weak.id, text: `Practise ${weak.title} (${weak.recentAccuracy}% lately)` });
  const stale = sets
    .filter((s) => s.lastStudied !== null && s.id !== weak?.id)
    .sort((a, b) => (a.lastStudied as number) - (b.lastStudied as number))[0];
  if (stale) out.push({ kind: 'resume', setId: stale.id, text: `Refresh ${stale.title}` });
  if (!sets.length) out.push({ kind: 'new', text: 'Make your first set' });
  return out.slice(0, 3);
}
