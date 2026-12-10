/**
 * The numbers behind a ```stats block, from the learner's saved progress.
 * The AI only names the view; every number here comes from stored review
 * items and graded sittings, the same data the dashboard reads. Pure.
 */

import { TOP_BOX, type Box } from '../../core/review';
import { summarizeActivity, type DayActivity } from '../activity';
import type { SetProgress } from '../studyStore';

export type StatsSource = { id: string; title: string; progress: SetProgress };

/** Review items still in the set: deleted cards don't count. */
function liveItems(progress: SetProgress) {
  const deleted = new Set(progress.edits.deleted ?? []);
  return Object.entries(progress.review)
    .filter(([id]) => !deleted.has(id))
    .map(([, item]) => item);
}

export type Forecast = {
  /** One entry per day from today; today's count includes anything overdue. */
  days: Array<{ day: number; count: number }>;
  overdue: number;
  dueNow: number;
  total: number;
  busiest: { day: number; count: number } | null;
};

export function forecast(sources: readonly StatsSource[], today: number, span: number): Forecast {
  const counts = new Array<number>(span).fill(0);
  let overdue = 0;
  for (const { progress } of sources) {
    for (const item of liveItems(progress)) {
      if (item.due < today) overdue += 1;
      const offset = Math.max(0, item.due - today);
      if (offset < span) counts[offset] = (counts[offset] as number) + 1;
    }
  }
  const days = counts.map((count, i) => ({ day: today + i, count }));
  const busiest = days.reduce<Forecast['busiest']>((best, d) => (d.count > 0 && (!best || d.count > best.count) ? d : best), null);
  return { days, overdue, dueNow: counts[0] ?? 0, total: counts.reduce((a, b) => a + b, 0), busiest };
}

export type Mastery = {
  /** Cards in review boxes 1–5. */
  boxes: Array<{ box: Box; count: number }>;
  /** Cards never reviewed, when the card count is known. */
  unseen: number;
  memorized: number;
  total: number;
};

export function mastery(sources: readonly StatsSource[]): Mastery {
  const counts: Record<Box, number> = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 };
  let unseen = 0;
  for (const { progress } of sources) {
    const items = liveItems(progress);
    for (const item of items) counts[item.box] += 1;
    if (progress.cardCount !== null) unseen += Math.max(0, progress.cardCount - items.length);
  }
  const boxes = ([1, 2, 3, 4, 5] as Box[]).map((box) => ({ box, count: counts[box] }));
  const reviewed = boxes.reduce((n, b) => n + b.count, 0);
  return { boxes, unseen, memorized: counts[TOP_BOX as Box], total: reviewed + unseen };
}

export type Activity = {
  days: DayActivity[];
  streak: number;
  answers: number;
  /** Share right over the whole span, 0–100, or null with nothing graded. */
  accuracy: number | null;
  activeDays: number;
};

export function activity(sources: readonly StatsSource[], today: number, span: number): Activity {
  const summary = summarizeActivity(
    sources.flatMap((s) => s.progress.attempts),
    today,
    span
  );
  const answers = summary.days.reduce((n, d) => n + d.answers, 0);
  const correct = summary.days.reduce((n, d) => n + d.correct, 0);
  return {
    days: summary.days,
    streak: summary.streak,
    answers,
    accuracy: answers ? Math.round((correct / answers) * 100) : null,
    activeDays: summary.activeDays
  };
}

/** A local day number as a Date at local midnight. */
export function dateOfDay(day: number): Date {
  const utc = new Date(day * 86_400_000);
  return new Date(utc.getUTCFullYear(), utc.getUTCMonth(), utc.getUTCDate());
}

export function weekday(day: number): string {
  return dateOfDay(day).toLocaleDateString(undefined, { weekday: 'short' });
}

export function shortDate(day: number): string {
  return dateOfDay(day).toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' });
}
