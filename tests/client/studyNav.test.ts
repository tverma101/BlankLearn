import { describe, expect, it } from 'vitest';
import { notesFromCards } from '../../src/client/cardIO';
import type { Deck } from '../../src/client/decks';
import { IN_APP_HREF } from '../../src/client/modes';
import type { Quiz } from '../../src/client/quizzes';
import { upsertRecent, type RecentQuiz } from '../../src/client/recent';
import type { SetProgress } from '../../src/client/studyStore';
import {
  bestGameLabel,
  deckToCards,
  findSetForCards,
  isQuizCopy,
  pickDefaultSetId,
  quizToCards
} from '../../src/client/studyNav';

const quiz = (questions: Quiz['questions']): Quiz =>
  ({
    id: 'quiz1',
    title: 'Capitals',
    questions,
    folderId: null,
    createdAt: 1,
    updatedAt: 2,
    best: null,
    last: null
  }) as Quiz;

const question = (prompt: string, correct: string, why = ''): Quiz['questions'][number] =>
  ({ prompt, choices: [correct, 'Wrong'], answer: 0, why }) as Quiz['questions'][number];

const progress = (overrides: Partial<SetProgress> = {}): SetProgress =>
  ({
    starred: [],
    known: [],
    learning: [],
    mastery: {},
    testBest: null,
    matchBest: null,
    cardCount: null,
    edits: {},
    review: {},
    attempts: [],
    ...overrides
  }) as SetProgress;

const set = (id: string, updatedAt: number, sourceMarkdown = ''): RecentQuiz =>
  ({ id, title: id, sourceMarkdown, updatedAt, folderId: null, score: null, blankCount: 0 }) as RecentQuiz;

describe('quizToCards', () => {
  it('turns each question into a card whose back is the right answer with its why', () => {
    expect(quizToCards(quiz([question('Capital of France?', 'Paris', 'It is the capital.')]))).toEqual([
      { term: 'Capital of France?', definition: 'Paris\n\nIt is the capital.' }
    ]);
  });

  it('keeps distinct cards when a line break belongs to different sides', () => {
    const pairs = [
      { term: 'Read this code\nA', definition: 'B' },
      { term: 'Read this code', definition: 'A\nB' }
    ];
    expect(quizToCards(quiz(pairs.map(({ term, definition }) => question(term, definition))))).toEqual(pairs);
  });

  it('skips questions with no usable prompt or answer and drops exact repeats', () => {
    const q = quiz([
      question('Capital of France?', 'Paris'),
      question('Capital of France?', 'Paris'),
      question('  ', 'Paris'),
      question('Capital of Spain?', '')
    ]);
    expect(quizToCards(q)).toEqual([{ term: 'Capital of France?', definition: 'Paris' }]);
  });
});

describe('deckToCards', () => {
  const deck = (slides: Deck['slides']): Deck =>
    ({ id: 'deck1', title: 'Water', theme: 'auto', slides, folderId: null, createdAt: 1, updatedAt: 2 }) as Deck;
  const slide = (title: string, points: string[], body = '') =>
    ({ title, points, body, subtitle: '', quote: '', by: '', big: '', visual: '', notes: '', layout: 'points' }) as Deck['slides'][number];

  it('asks each slide title and answers with its points, falling back to the body', () => {
    expect(deckToCards(deck([slide('Cycle', ['Evaporation', 'Rain']), slide('Store', [], 'Oceans store it.')]))).toEqual([
      { term: 'Cycle', definition: 'Evaporation; Rain' },
      { term: 'Store', definition: 'Oceans store it.' }
    ]);
  });

  it('keeps distinct slide cards with multiline titles or body text', () => {
    const pairs = [
      { term: 'Example\nA', definition: 'B' },
      { term: 'Example', definition: 'A\nB' }
    ];
    expect(deckToCards(deck(pairs.map(({ term, definition }) => slide(term, [], definition))))).toEqual(pairs);
  });

  it('skips slides with no title or no text', () => {
    expect(deckToCards(deck([slide('', ['Orphan']), slide('Empty', [])]))).toEqual([]);
  });
});

describe('findSetForCards', () => {
  it('finds the set already made from exactly these cards, and nothing else', () => {
    const cards = [{ term: 'Paris', definition: 'Capital of France' }];
    const made = { ...set('made1', 1), sourceMarkdown: notesFromCards('Capitals', cards) } as RecentQuiz;
    expect(findSetForCards([made, set('other', 2)], 'Capitals', cards)).toBe('made1');
    expect(findSetForCards([made], 'Capitals', [{ term: 'Lyon', definition: 'No' }])).toBeNull();
    expect(findSetForCards([made], 'Capitals', [])).toBeNull();
  });
});

describe('isQuizCopy', () => {
  it('recognizes the exact old copy with its saved, clipped Markdown title, not unrelated same-title cards', () => {
    const q = {
      ...quiz([question('Java entry point?', 'main')]),
      title: 'Advanced Java_method Practice for Data Structures, Algorithms, Complexity and Systems'
    };
    const sourceMarkdown = notesFromCards(q.title, quizToCards(q));
    // The old saveCards path used upsertRecent, which derives display titles from Markdown.
    const made = upsertRecent([], { sourceMarkdown, difficulty: 45, blankCount: 0 }, 1)[0]!;
    expect(made.title).not.toBe(q.title);
    expect(made.title).toContain('Javamethod');
    expect(isQuizCopy(made, [q])).toBe(true);
    expect(isQuizCopy({ ...made, title: q.title }, [q])).toBe(true);
    expect(isQuizCopy({ ...made, sourceMarkdown: notesFromCards(q.title, [{ term: 'Heap', definition: 'Priority queue' }]) }, [q])).toBe(false);
    expect(isQuizCopy(made, [])).toBe(false);
  });
});

describe('pickDefaultSetId', () => {
  const byId: Record<string, SetProgress> = {
    a: progress({ attempts: [{ at: 300 } as SetProgress['attempts'][number]] }),
    b: progress({ attempts: [{ at: 100 } as SetProgress['attempts'][number]] }),
    c: progress()
  };
  const due: Record<string, number> = { a: 0, b: 5, c: 9 };
  const sets = [set('a', 10), set('b', 20), set('c', 30)];

  it('keeps the set being studied now', () => {
    expect(pickDefaultSetId(sets, 'b', (id) => byId[id], (id) => due[id])).toBe('b');
  });

  it('otherwise picks the most recently studied, then the most due', () => {
    expect(pickDefaultSetId(sets, null, (id) => byId[id], (id) => due[id])).toBe('a');
    expect(pickDefaultSetId(sets, 'gone', () => progress(), (id) => due[id])).toBe('c');
  });

  it('is null with no sets', () => {
    expect(pickDefaultSetId([], null, () => progress(), () => 0)).toBeNull();
  });
});

describe('bestGameLabel', () => {
  it('reads the fastest time and the highest score across sets', () => {
    const progresses = [
      progress({ matchBest: 52, gameBest: { crossword: 7 } }),
      progress({ matchBest: 41, gameBest: { crossword: 12 } })
    ];
    expect(bestGameLabel('match', progresses)).toBe('best 4.1s');
    expect(bestGameLabel('crossword', progresses)).toBe('best 12');
    expect(bestGameLabel('assemble', progresses)).toBeNull();
    expect(bestGameLabel('flashcards', progresses)).toBeNull();
  });
});

describe('new in-app addresses', () => {
  it('lets the AI open the study hub, games and content homes', () => {
    for (const href of ['#/study', '#/games', '#/notes', '#/sets', '#/quizzes', '#/presentations']) {
      expect(IN_APP_HREF.test(href)).toBe(true);
    }
  });
});
