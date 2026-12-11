import { describe, expect, it, vi } from 'vitest';
import { cardsForAnswers, dueCount, formatDay, recordOutcomes, summarize, today } from '../../src/client/progress';
import { progressFrom, type SetProgress } from '../../src/client/studyStore';
import { extractCards } from '../../src/core/facts';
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
    // Both box-1 cards come back the next day.
    expect(s.due).toBe(2);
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

  it('maps graded notes blanks to cards by term, ignoring case and Markdown', () => {
    const term = a.term.replace(/\*\*/g, '');
    expect(cardsForAnswers(cards, [term.toUpperCase(), 'not a card'])).toEqual([a.id, null]);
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
