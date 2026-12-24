import { describe, expect, it } from 'vitest';
import { calendarDaysAgo, dayOf, quizAttempts, snapshotSet, suggestNext, summarizeActivity } from '../../src/client/activity';
import type { Quiz } from '../../src/client/quizzes';
import type { Attempt, SetProgress } from '../../src/client/studyStore';
import { addedCardId } from '../../src/core/facts';

const empty: SetProgress = { starred: [], known: [], learning: [], mastery: {}, testBest: null, matchBest: null, cardCount: null, edits: {}, review: {}, attempts: [] };
// Noon local time, `daysAgo` days before a fixed "today".
const NOW = new Date(2026, 11, 7, 12).getTime();
const TODAY = dayOf(NOW);
const at = (daysAgo: number) => new Date(2026, 11, 7 - daysAgo, 12).getTime();
const attempt = (daysAgo: number, correct: number, total: number): Attempt => ({ at: at(daysAgo), mode: 'learn', correct, total, missed: [] });

describe('study activity (dashboard)', () => {
  it('counts answers per day, the streak back from today and 7-day accuracy', () => {
    const s = summarizeActivity([attempt(0, 8, 10), attempt(0, 2, 2), attempt(1, 3, 4), attempt(2, 1, 4), attempt(5, 5, 5)], TODAY);
    expect(s.days).toHaveLength(28);
    expect(s.days[27]).toEqual({ day: TODAY, answers: 12, correct: 10, sittings: 2 });
    expect(s.todayAnswers).toBe(12);
    expect(s.streak).toBe(3);
    expect(s.weekAnswers).toBe(25);
    expect(s.weekAccuracy).toBe(76);
    expect(s.activeDays).toBe(4);
    expect(s.bestStreak).toBe(3);
  });

  it('keeps yesterday\'s streak alive until today ends, and breaks it after a missed day', () => {
    expect(summarizeActivity([attempt(1, 1, 1), attempt(2, 1, 1)], TODAY).streak).toBe(2);
    expect(summarizeActivity([attempt(2, 1, 1), attempt(3, 1, 1)], TODAY).streak).toBe(0);
    expect(summarizeActivity([], TODAY)).toMatchObject({ streak: 0, todayAnswers: 0, weekAccuracy: null, activeDays: 0 });
  });

  it('counts calendar days ago across midnight, not 24-hour spans', () => {
    const now = new Date(2026, 0, 10, 0, 30).getTime();
    expect(calendarDaysAgo(new Date(2026, 0, 9, 23, 30).getTime(), now)).toBe(1);
    expect(calendarDaysAgo(new Date(2026, 0, 3, 23, 59).getTime(), now)).toBe(7);
    expect(calendarDaysAgo(now, now)).toBe(0);
  });

  it('snapshots a set without counting deleted cards, and suggests due review, then the weakest set, then the stalest', () => {
    const p: SetProgress = {
      ...empty,
      cardCount: 3,
      edits: { deleted: ['card_cccccccccccccccc'] },
      review: {
        card_aaaaaaaaaaaaaaaa: { box: 1, due: TODAY, seen: 1, misses: 1 },
        card_bbbbbbbbbbbbbbbb: { box: 5, due: TODAY + 16, seen: 5, misses: 0 },
        card_cccccccccccccccc: { box: 1, due: TODAY - 1, seen: 1, misses: 1 }
      },
      attempts: [attempt(3, 1, 4), attempt(2, 1, 4)]
    };
    const weak = snapshotSet('aaaaaaaa', 'Cells', p, TODAY);
    expect(weak).toMatchObject({ due: 1, memorized: 1, cards: 3, recentAccuracy: 25, lastStudied: at(2) });
    const stale = snapshotSet('bbbbbbbb', 'Atoms', { ...empty, attempts: [attempt(9, 4, 4)] }, TODAY);
    expect(suggestNext([weak, stale], 1).map((s) => s.kind)).toEqual(['review', 'weak', 'resume']);
    expect(suggestNext([], 0)).toEqual([{ kind: 'new', text: 'Make your first set' }]);
  });

  it('counts finished quiz sittings once each as activity, including legacy best and last', () => {
    const quiz = (over: Partial<Quiz>): Quiz => ({
      id: 'quiz1', title: 'Quiz', folderId: null, questions: [], createdAt: 0, updatedAt: 0, best: null, last: null, ...over
    });
    const sitting = (daysAgo: number, correct: number, total: number) => ({ correct, total, at: at(daysAgo) });
    const withHistory = quiz({ sittings: [sitting(1, 1, 2), sitting(0, 2, 2), sitting(0, 1, 2)] });
    const legacy = quiz({ best: sitting(2, 3, 4), last: sitting(2, 3, 4) });
    const attempts = quizAttempts([withHistory, legacy]);
    expect(attempts).toHaveLength(4);
    expect(attempts.every((a) => a.mode === 'test')).toBe(true);
    const summary = summarizeActivity(attempts, TODAY);
    expect(summary.todayAnswers).toBe(4);
    expect(summary.streak).toBe(3);
    expect(summary.weekAccuracy).toBe(70);
    expect(summarizeActivity([], TODAY).todayAnswers).toBe(0);
  });

  it('counts a re-added card whose old id is tombstoned, like the set page does', () => {
    // The card was edited (old id tombstoned) then added back with the same
    // words, so its id is live again; the dashboard must count it due and
    // memorized, as dueCount() on the set page does.
    const id = addedCardId('Foo', 'Bar');
    const p: SetProgress = {
      ...empty,
      cardCount: 1,
      edits: { added: [{ term: 'Foo', definition: 'Bar' }], deleted: [id] },
      review: { [id]: { box: 5, due: TODAY - 1, seen: 5, misses: 1 } }
    };
    expect(snapshotSet('aaaaaaaa', 'Cells', p, TODAY)).toMatchObject({ due: 1, memorized: 1 });
  });
});
