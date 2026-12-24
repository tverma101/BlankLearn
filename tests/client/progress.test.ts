import { describe, expect, it, vi } from 'vitest';
import { dayNumber } from '../../src/core/review';
import { cardsForAnswers, dueCount, formatDay, msUntilNextDay, quizDueCount, quizzesDueCount, reconcileProgressCards, recordOutcomes, summarize, today } from '../../src/client/progress';
import { nextQuizDueDay, type Quiz } from '../../src/client/quizzes';
import { progressFrom, type SetProgress } from '../../src/client/studyStore';
import { addCards, editCard, undoDelete } from '../../src/client/cardIO';
import { applyCardEdits, extractCards } from '../../src/core/facts';
import { SAMPLE_MARKDOWN } from '../../src/client/sample';

const DAY = 20_000;
const cards = extractCards(SAMPLE_MARKDOWN);
const [a, b, c] = cards as [(typeof cards)[0], (typeof cards)[0], (typeof cards)[0]];
const empty: SetProgress = { starred: [], known: [], learning: [], mastery: {}, testBest: null, matchBest: null, cardCount: null, edits: {}, review: {}, attempts: [] };

describe('progress summary (PRD-4)', () => {
  it('derives due, memorized, recent scores and most-missed cards from stored attempts and review items', () => {
    let p = recordOutcomes(empty, [[a.id, 'missed'], [b.id, 'correct']], DAY);
    p = { ...p, review: { ...p.review, [c.id]: { box: 5, due: DAY + 16, seen: 5, misses: 0 } } };
    p = {
      ...p,
      attempts: [
        { at: 1, mode: 'test', correct: 1, total: 2, missed: [a.id] },
        { at: 2, mode: 'learn', correct: 3, total: 4, missed: [a.id, b.id] }
      ]
    };
    const s = summarize(p, cards, DAY + 1);
    // The missed card is due tomorrow; the correct card waits two days.
    expect(s.due).toBe(1);
    expect(s.mastered).toBe(1);
    expect(s.tracked).toBe(3);
    expect(s.recent).toEqual([
      { mode: 'test', percent: 50, at: 1 },
      { mode: 'learn', percent: 75, at: 2 }
    ]);
    expect(s.mostMissed.map((m) => [m.card.id, m.count])).toEqual([
      [a.id, 2],
      [b.id, 1]
    ]);
    expect(summarize(p, cards, DAY).nextDue).toBe(DAY + 1);
  });

  it('leaves deleted cards out of the due count', () => {
    const p = recordOutcomes(empty, [[a.id, 'missed'], [b.id, 'missed']], DAY);
    expect(dueCount(p, DAY + 1)).toBe(2);
    expect(dueCount({ ...p, edits: { deleted: [a.id] } }, DAY + 1)).toBe(1);
  });

  it('reconciles loaded cards without deleting dormant history for deliberately removed cards', () => {
    const stale = b.id;
    const retired = c.id;
    const p: SetProgress = {
      ...empty,
      edits: { deleted: [retired] },
      starred: [a.id, stale, retired],
      review: {
        [a.id]: { box: 1, due: DAY, seen: 1, misses: 1 },
        [stale]: { box: 1, due: DAY, seen: 1, misses: 1 },
        [retired]: { box: 2, due: DAY, seen: 2, misses: 1 }
      }
    };
    const reconciled = reconcileProgressCards(p, [a]);
    expect(reconciled.cardCount).toBe(1);
    expect(reconciled.starred).toEqual([a.id, retired]);
    expect(Object.keys(reconciled.review).sort()).toEqual([a.id, retired].sort());
    expect(dueCount(reconciled, DAY)).toBe(1);
    // A load that changes nothing returns the same progress object, so no save is triggered.
    expect(reconcileProgressCards(reconciled, [a])).toBe(reconciled);
  });

  it('retires review counts for edited or deleted added cards, and undo reactivates them', () => {
    const original = { term: 'ATP', definition: 'energy' };
    const before = addCards({}, [original]);
    const added = applyCardEdits([], before)[0]!;
    const progress = { ...recordOutcomes(empty, [[added.id, 'missed']], DAY), edits: before };
    expect(dueCount(progress, DAY + 1)).toBe(1);

    const renamed = editCard(before, added, { term: 'ATP', definition: 'energy currency' });
    expect(dueCount({ ...progress, edits: renamed }, DAY + 1)).toBe(0);

    const removed = editCard(before, added, null);
    expect(dueCount({ ...progress, edits: removed }, DAY + 1)).toBe(0);

    const restored = undoDelete(removed, added, before);
    expect(dueCount({ ...progress, edits: restored }, DAY + 1)).toBe(1);
  });

  it('ignores inherited review entries when counting due cards and quiz questions', () => {
    const inherited = { box: 1, due: DAY, seen: 1, misses: 1 } as const;
    const review = Object.create({ [a.id]: inherited }) as Record<string, typeof inherited>;
    review[b.id] = inherited;
    expect(dueCount({ ...empty, review }, DAY)).toBe(1);
    const quiz = {
      id: 'quiz00001',
      title: 'Inherited',
      folderId: null,
      questions: [
        { prompt: 'One?', choices: ['A', 'B'], answer: 0, why: '' },
        { prompt: 'Two?', choices: ['C', 'D'], answer: 1, why: '' }
      ],
      createdAt: 0,
      updatedAt: 0,
      best: null,
      last: null,
      review: Object.assign(Object.create({ '0': inherited }), { '1': inherited })
    } as Quiz;
    expect(quizDueCount(quiz, DAY)).toBe(1);
    expect(quizzesDueCount([quiz], DAY)).toBe(1);
  });

  it('counts due quiz questions beside cards, ignoring future and gone questions (#281)', () => {
    const quiz: Quiz = {
      id: 'quiz00001',
      title: 'Cells',
      folderId: null,
      questions: [
        { prompt: 'One?', choices: ['A', 'B'], answer: 0, why: '' },
        { prompt: 'Two?', choices: ['C', 'D'], answer: 1, why: '' }
      ],
      createdAt: 0,
      updatedAt: 0,
      best: null,
      last: null,
      review: {
        '0': { box: 1, due: DAY + 1, seen: 1, misses: 1 },
        '1': { box: 2, due: DAY + 5, seen: 2, misses: 1 },
        '7': { box: 1, due: DAY, seen: 1, misses: 1 }
      }
    };
    expect(quizDueCount(quiz, DAY)).toBe(0);
    expect(quizDueCount(quiz, DAY + 1)).toBe(1);
    expect(quizzesDueCount([quiz], DAY + 5)).toBe(2);
    expect(nextQuizDueDay([quiz])).toBe(DAY + 1);
    expect(quizDueCount({ ...quiz, review: undefined }, DAY + 9)).toBe(0);
  });

  it('maps graded notes blanks to cards by term, ignoring case and Markdown', () => {
    const term = a.term.replace(/\*\*/g, '');
    expect(cardsForAnswers(cards, [term.toUpperCase(), 'not a card'])).toEqual([a.id, null]);
  });

  it('maps repeated answers for a shared term to each card in turn', () => {
    const dupCards = [a, { ...b, term: a.term }];
    const term = a.term.replace(/\*\*/g, '');
    expect(cardsForAnswers(dupCards, [term])).toEqual([a.id]);
    expect(cardsForAnswers(dupCards, [term, term])).toEqual([a.id, b.id]);
    expect(cardsForAnswers(dupCards, [term, term, term])).toEqual([a.id, b.id, b.id]);
    // One card whose term is blanked twice in the notes still takes both blanks.
    expect(cardsForAnswers([a], [term, term])).toEqual([a.id, a.id]);
  });

  it('labels a due date across a daylight-saving change with that day\'s own date', () => {
    const saved = process.env.TZ;
    process.env.TZ = 'America/New_York';
    vi.useFakeTimers();
    try {
      // Viewed in July (UTC-4); the due day is in November (UTC-5). Using
      // today's offset to place the due day lands at 23:00 the day before.
      vi.setSystemTime(new Date(2026, 6, 15, 12));
      const nov3 = new Date(2026, 10, 3, 12);
      const due = dayNumber(nov3.getTime(), nov3.getTimezoneOffset());
      const todayNum = dayNumber(Date.now(), new Date().getTimezoneOffset());
      expect(formatDay(due, todayNum)).toBe('Nov 3');
    } finally {
      vi.useRealTimers();
      process.env.TZ = saved;
    }
  });

  it('formats review days relative to today', () => {
    expect(formatDay(DAY, DAY)).toBe('today');
    expect(formatDay(DAY + 1, DAY)).toBe('tomorrow');
    expect(formatDay(DAY + 3, DAY)).toBe('in 3 days');
  });

  it('names the right date for a review due after the autumn clock change', () => {
    const previousTz = process.env.TZ;
    process.env.TZ = 'America/New_York';
    vi.useFakeTimers();
    try {
      // Sun 25 Oct 2026, still daylight time; clocks go back on 1 Nov.
      vi.setSystemTime(new Date(2026, 9, 25, 12));
      const now = today(new Date(2026, 9, 25, 12).getTime());
      const expected = new Date(2026, 10, 4).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
      expect(formatDay(now + 10, now)).toBe(expected);
    } finally {
      vi.useRealTimers();
      if (previousTz === undefined) delete process.env.TZ;
      else process.env.TZ = previousTz;
    }
  });
});

describe('mode drafts in stored progress', () => {
  const draft = {
    request: {
      sourceMarkdown: 'notes',
      seed: '42',
      config: { count: 5, types: ['written'], answerWith: 'term' }
    },
    paper: { testId: 't1', questions: [{ id: 'q1', type: 'written', answerSide: 'term', prompt: 'P' }], warnings: [] },
    answers: { q1: 'typed', q2: [1, 2], q3: { nested: true } }
  };

  it('keeps well-formed drafts and drops malformed answer values', () => {
    const p = progressFrom({
      testDraft: draft,
      recallDraft: { sectionTitle: 'Cells', text: 'half', phase: 'write' },
      flashcardOrder: { [a.id]: 0.5, bogus: 1, [b.id]: 'soon' }
    });
    expect(p.testDraft?.answers).toEqual({ q1: 'typed', q2: [1, 2] });
    expect(p.testDraft?.paper.testId).toBe('t1');
    expect(p.recallDraft).toEqual({ sectionTitle: 'Cells', text: 'half', phase: 'write' });
    expect(p.flashcardOrder).toEqual({ [a.id]: 0.5 });
  });

  it('keeps a recall draft\'s section start line, dropping a malformed one', () => {
    const p = progressFrom({ recallDraft: { sectionTitle: 'Summary', sectionStartLine: 7, text: 'half', phase: 'write' } });
    expect(p.recallDraft).toEqual({ sectionTitle: 'Summary', sectionStartLine: 7, text: 'half', phase: 'write' });
    const bad = progressFrom({ recallDraft: { sectionTitle: 'Summary', sectionStartLine: 'soon', text: 'half', phase: 'write' } });
    expect(bad.recallDraft).toEqual({ sectionTitle: 'Summary', text: 'half', phase: 'write' });
  });

  it('keeps a recall draft\'s round (checks and recalled cards), dropping malformed parts', () => {
    const p = progressFrom({ recallDraft: { sectionTitle: null, text: 'half', phase: 'write', checks: 2, recalled: ['card_a', 7] } });
    expect(p.recallDraft).toEqual({ sectionTitle: null, text: 'half', phase: 'write', checks: 2, recalled: ['card_a'] });
    const bad = progressFrom({ recallDraft: { sectionTitle: null, text: 'half', phase: 'write', checks: 'soon', recalled: 'nope' } });
    expect(bad.recallDraft).toEqual({ sectionTitle: null, text: 'half', phase: 'write' });
  });

  it('drops a draft whose questions lack the fields their type renders', () => {
    const badChoice = { ...draft, paper: { testId: 't', questions: [{ id: 'q1', type: 'choice', answerSide: 'term', prompt: 'P' }], warnings: [] } };
    const badMatching = {
      ...draft,
      paper: { testId: 't', questions: [{ id: 'q1', type: 'matching', answerSide: 'term', options: ['a'] }], warnings: [] }
    };
    const badWritten = {
      ...draft,
      paper: { testId: 't', questions: [{ id: 'q1', type: 'written', answerSide: 'term', prompt: 42 }], warnings: [] }
    };
    for (const testDraft of [badChoice, badMatching, badWritten]) {
      expect(progressFrom({ testDraft }).testDraft ?? null).toBeNull();
    }
  });

  it('rebuilds the paper with only public fields and valid warnings', () => {
    const p = progressFrom({
      testDraft: {
        ...draft,
        request: { ...draft.request, confidence: 'high' },
        paper: {
          testId: 't1',
          questions: [{ id: 'q1', type: 'written', answerSide: 'term', prompt: 'P', key: 'secret', expected: ['A'] }],
          warnings: [null, { code: 'MATCHING_SHORTFALL', message: 'short', extra: 1 }, { code: 'BOGUS', message: 'x' }]
        }
      }
    });
    expect(p.testDraft?.paper.questions).toEqual([{ id: 'q1', type: 'written', answerSide: 'term', prompt: 'P' }]);
    expect(p.testDraft?.paper.warnings).toEqual([{ code: 'MATCHING_SHORTFALL', message: 'short' }]);
    expect(p.testDraft?.request).toEqual(draft.request);
  });

  it('drops drafts with the wrong shape', () => {
    const p = progressFrom({
      testDraft: { ...draft, paper: { testId: 't', questions: 'nope', warnings: [] } },
      recallDraft: { sectionTitle: null, text: 'x', phase: 'dance' },
      flashcardOrder: [1, 2]
    });
    expect(p.testDraft ?? null).toBeNull();
    expect(p.recallDraft ?? null).toBeNull();
    expect(p.flashcardOrder ?? null).toBeNull();
  });
});

describe('msUntilNextDay', () => {
  it('lands exactly on the next local midnight, across months and years', () => {
    const cases: Array<[Date, Date]> = [
      [new Date(2026, 0, 10, 23, 0, 0), new Date(2026, 0, 11, 0, 0, 0)],
      [new Date(2026, 11, 31, 23, 59, 30), new Date(2027, 0, 1, 0, 0, 0)],
      [new Date(2026, 5, 15, 0, 0, 0), new Date(2026, 5, 16, 0, 0, 0)]
    ];
    for (const [now, expected] of cases) {
      expect(now.getTime() + msUntilNextDay(now)).toBe(expected.getTime());
    }
  });
});
