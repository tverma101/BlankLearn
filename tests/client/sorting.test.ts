import { describe, expect, it } from 'vitest';
import type { StudyCard } from '../../src/core/facts';
import { sortCards } from '../../src/client/components/SetCards';
import { sortLibrary } from '../../src/client/librarySort';
import type { RecentQuiz } from '../../src/client/recent';
import { loadProgress, type SetProgress } from '../../src/client/studyStore';
import type { ReviewItem } from '../../src/core/review';

const set = (id: string, title: string, updatedAt: number): RecentQuiz => ({
  id,
  title,
  sourceMarkdown: `# ${title}`,
  difficulty: 45,
  blankCount: 1,
  updatedAt,
  score: null
});
const DAY = 100;
const progress = (change: Partial<SetProgress>): SetProgress => ({ ...loadProgress('none'), ...change });
const due = (n: number): Record<string, ReviewItem> =>
  Object.fromEntries(Array.from({ length: n }, (_, i) => [`c${i}`, { box: 1, due: 0, seen: 1, misses: 0 } satisfies ReviewItem]));
const memorized = (n: number): Record<string, ReviewItem> =>
  Object.fromEntries(Array.from({ length: n }, (_, i) => [`m${i}`, { box: 5, due: DAY + 30, seen: 6, misses: 0 } satisfies ReviewItem]));

describe('library order', () => {
  const sets = [set('a', 'cells', 3), set('b', 'Atoms', 1), set('c', 'bonds', 2), set('d', 'Zinc', 4)];
  const stored: Record<string, SetProgress> = {
    a: progress({ cardCount: 4, review: { ...due(1), ...memorized(2) } }),
    b: progress({ cardCount: 4, review: { ...due(3), ...memorized(1) } }),
    c: progress({ cardCount: 2, review: memorized(2) }),
    d: progress({})
  };
  const order = (sort: Parameters<typeof sortLibrary>[1]) => sortLibrary(sets, sort, DAY, (id) => stored[id]!).map((s) => s.id);

  it('sorts by recent study, title, due cards and what is memorized', () => {
    expect(order('recent')).toEqual(['d', 'a', 'c', 'b']);
    expect(order('az')).toEqual(['b', 'c', 'a', 'd']);
    // Most due first; ties go to the most recently studied.
    expect(order('due')).toEqual(['b', 'a', 'd', 'c']);
    // Least memorized share first; a set whose cards were never counted goes last.
    expect(order('mastery')).toEqual(['b', 'a', 'c', 'd']);
  });

  it('leaves the list it was given alone', () => {
    const before = sets.map((s) => s.id);
    order('az');
    expect(sets.map((s) => s.id)).toEqual(before);
  });
});

describe('card order', () => {
  const card = (id: string, term: string): StudyCard => ({ id, kind: 'definition', term, definition: 'd', context: 'c' }) as StudyCard;
  const cards = [card('1', '**Pyruvate**'), card('2', 'ATP'), card('3', 'glucose')];

  it('keeps the notes order, or sorts A–Z, starred first or by least practice', () => {
    expect(sortCards(cards, 'notes', []).map((c) => c.id)).toEqual(['1', '2', '3']);
    // Bold markers don't count, and case doesn't either.
    expect(sortCards(cards, 'az', []).map((c) => c.id)).toEqual(['2', '3', '1']);
    expect(sortCards(cards, 'starred', ['3']).map((c) => c.id)).toEqual(['3', '1', '2']);
    expect(sortCards(cards, 'practice', [], { 1: 3, 2: 1 }).map((c) => c.id)).toEqual(['3', '2', '1']);
  });
});
