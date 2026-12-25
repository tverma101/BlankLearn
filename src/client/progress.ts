/**
 * Progress you can trust (PRD-4): every number is derived from stored
 * attempts and review items, never from separate counters.
 */

import { normalizeAnswer } from '../core/normalize';
import { addedCardId, type CardEdits, type StudyCard } from '../core/facts';
import { dayNumber, isDue, scheduleReview, TOP_BOX, type ReviewOutcome } from '../core/review';
import type { Quiz } from './quizzes';
import type { Attempt, SetProgress } from './studyStore';

/** Today as a whole local day number. */
export function today(now = Date.now()): number {
  return dayNumber(now, new Date(now).getTimezoneOffset());
}

export type ProgressSummary = {
  due: number;
  /** Cards in the top review box. */
  mastered: number;
  /** Cards with any review history. */
  tracked: number;
  /** Accuracy of the most recent attempts, oldest first, 0–100. */
  recent: Array<{ mode: Attempt['mode']; percent: number; at: number }>;
  /** Cards missed most often across attempts, most first. */
  mostMissed: Array<{ card: StudyCard; count: number }>;
  /** Next day something is due, when nothing is due today. */
  nextDue: number | null;
};

/** Cards at the top of the review schedule: what every page calls memorized. */
export const memorizedCount = (progress: SetProgress): number => activeReviewItems(progress).filter(([, item]) => item.box === TOP_BOX).length;

export function summarize(progress: SetProgress, cards: readonly StudyCard[], day: number, recentCount = 12): ProgressSummary {
  const ids = new Set(cards.map((c) => c.id));
  const items = Object.entries(progress.review).filter(([id]) => ids.has(id));
  const missCounts = new Map<string, number>();
  for (const attempt of progress.attempts) {
    for (const id of attempt.missed) if (ids.has(id)) missCounts.set(id, (missCounts.get(id) ?? 0) + 1);
  }
  const byId = new Map(cards.map((c) => [c.id, c] as const));
  const upcoming = items.map(([, item]) => item.due).filter((due) => due > day);
  return {
    due: items.filter(([, item]) => isDue(item, day)).length,
    mastered: items.filter(([, item]) => item.box === TOP_BOX).length,
    tracked: items.length,
    recent: progress.attempts.slice(-recentCount).map((a) => ({ mode: a.mode, percent: Math.round((a.correct / a.total) * 100), at: a.at })),
    mostMissed: [...missCounts.entries()]
      .sort((a, b) => b[1] - a[1] || (byId.get(a[0])?.line ?? 0) - (byId.get(b[0])?.line ?? 0))
      .slice(0, 5)
      .map(([id, count]) => ({ card: byId.get(id) as StudyCard, count })),
    nextDue: upcoming.length ? Math.min(...upcoming) : null
  };
}

const NO_INACTIVE_IDS: ReadonlySet<string> = new Set();

/**
 * Cards whose review history is inactive because they were removed or retired.
 * `deleted` also holds the old id of an edited/deleted added card; when that
 * exact added card is restored, its id is active again even if an old tombstone
 * is still present.
 */
export function inactiveReviewCardIds(edits: CardEdits): ReadonlySet<string> {
  const deleted = edits.deleted;
  if (!deleted?.length) return NO_INACTIVE_IDS;
  // Most sets have no added cards to restore, so skip building that lookup.
  if (!edits.added?.length) return new Set(deleted);
  const activeAdded = new Set(edits.added.map((card) => addedCardId(card.term, card.definition)));
  return new Set(deleted.filter((id) => !activeAdded.has(id)));
}

/** Review entries whose cards have not deliberately been removed or retired. None while the notes make no cards. */
export function activeReviewItems(progress: SetProgress): Array<[string, SetProgress['review'][string]]> {
  if (progress.cardCount === 0) return [];
  const inactive = inactiveReviewCardIds(progress.edits);
  if (inactive.size === 0) return Object.entries(progress.review);
  return Object.entries(progress.review).filter(([id]) => !inactive.has(id));
}

/**
 * Reconcile per-card progress after cards load. Sorting and scheduling for a
 * card that no longer exists are dropped, while deliberately removed/retired
 * ids keep their dormant history so undo (or re-adding the same added card)
 * can bring it back. This also migrates pre-fix stale added-card review rows,
 * which had no tombstone and could otherwise count as due forever.
 */
export function reconcileProgressCards(progress: SetProgress, cards: readonly StudyCard[]): SetProgress {
  const ids = new Set(cards.map((card) => card.id));
  const inactive = inactiveReviewCardIds(progress.edits);
  const keep = (id: string) => ids.has(id) || inactive.has(id);
  const keptList = (list: string[]): string[] => {
    for (const id of list) if (!keep(id)) return list.filter(keep);
    return list;
  };
  const keptRecord = <T,>(record: Record<string, T>): Record<string, T> => {
    for (const id in record) {
      if (Object.hasOwn(record, id) && !keep(id)) {
        const out: Record<string, T> = {};
        for (const [key, value] of Object.entries(record)) if (keep(key)) out[key] = value;
        return out;
      }
    }
    return record;
  };
  const starred = keptList(progress.starred);
  const known = keptList(progress.known);
  const learning = keptList(progress.learning);
  const mastery = keptRecord(progress.mastery);
  const review = keptRecord(progress.review);
  if (
    progress.cardCount === cards.length &&
    starred === progress.starred &&
    known === progress.known &&
    learning === progress.learning &&
    mastery === progress.mastery &&
    review === progress.review
  ) {
    return progress;
  }
  return { ...progress, cardCount: cards.length, starred, known, learning, mastery, review };
}

/** Due count for a set without its cards (the rail and library). Removed and retired cards are skipped, and a set whose notes make no cards has none. */
export function dueCount(progress: SetProgress, day: number): number {
  if (progress.cardCount === 0) return 0;
  const inactive = inactiveReviewCardIds(progress.edits);
  const review = progress.review;
  const skipInactive = inactive.size > 0;
  let count = 0;
  for (const id in review) {
    if (!Object.hasOwn(review, id) || (skipInactive && inactive.has(id))) continue;
    const item = review[id];
    if (item && isDue(item, day)) count += 1;
  }
  return count;
}

function dueQuestionsInQuiz(quiz: Quiz, day: number): number {
  const review = quiz.review;
  if (!review) return 0;
  let count = 0;
  for (const key in review) {
    if (!Object.hasOwn(review, key)) continue;
    const item = review[key];
    if (item && quiz.questions[Number(key)] && isDue(item, day)) count += 1;
  }
  return count;
}

/** Due missed quiz questions in one quiz (#281). Questions that no longer exist contribute nothing. */
export function quizDueCount(quiz: Quiz, day: number): number {
  return dueQuestionsInQuiz(quiz, day);
}

/** Due missed quiz questions across quizzes (#281), for the same due totals as cards. */
export function quizzesDueCount(quizzes: readonly Quiz[], day: number): number {
  let count = 0;
  for (const quiz of quizzes) count += dueQuestionsInQuiz(quiz, day);
  return count;
}

/** Record review outcomes for several cards at once. */
export function recordOutcomes(progress: SetProgress, outcomes: ReadonlyArray<[string, ReviewOutcome]>, day: number): SetProgress {
  const review = { ...progress.review };
  for (const [id, outcome] of outcomes) review[id] = scheduleReview(review[id], outcome, day);
  return { ...progress, review };
}

/**
 * Match graded notes blanks to cards by their answer, so missed blanks come back in review.
 * Cards sharing a term are consumed in card order, one per blank: two cards
 * with the same term are different cards, and a single blank belongs to the
 * first of them, not whichever the map happened to keep last.
 */
export function cardsForAnswers(cards: readonly StudyCard[], expected: readonly string[]): Array<string | null> {
  const plain = (s: string) => normalizeAnswer(s.replace(/\*\*|__|\\_|\$/g, ''));
  const byTerm = new Map<string, string[]>();
  for (const card of cards) {
    const key = plain(card.term);
    const queue = byTerm.get(key);
    if (queue) queue.push(card.id);
    else byTerm.set(key, [card.id]);
  }
  // The last card for a term stays to take any further blanks of it: one card's
  // term can be blanked more than once in the same notes.
  return expected.map((answer) => {
    const queue = byTerm.get(plain(answer));
    return (queue && queue.length > 1 ? queue.shift() : queue?.[0]) ?? null;
  });
}

/** Milliseconds from `now` to the next local midnight (DST-correct via the Date constructor). */
export function msUntilNextDay(now = new Date()): number {
  const next = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
  return Math.max(0, next.getTime() - now.getTime());
}

export function formatDay(day: number, todayNumber: number): string {
  const diff = day - todayNumber;
  if (diff <= 0) return 'today';
  if (diff === 1) return 'tomorrow';
  if (diff < 7) return `in ${diff} days`;
  // A day number's UTC date is its local calendar date (dayNumber folds the
  // offset in), so format in UTC: today's offset would place a due day in
  // another season at 23:00 the day before, under the wrong date.
  const date = new Date(day * 86_400_000);
  return date.toLocaleDateString(undefined, { month: 'short', day: 'numeric', timeZone: 'UTC' });
}
