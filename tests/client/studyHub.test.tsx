// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { progressFrom, saveProgress } from '../../src/client/studyStore';
import type { RecentQuiz } from '../../src/client/recent';

const fetchCards = vi.fn();
vi.mock('../../src/client/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/client/api')>()),
  fetchCards: (...args: unknown[]) => fetchCards(...args)
}));

const { default: StudyHub } = await import('../../src/client/components/StudyHub');

const id = (n: number) => `card_${String(n).padStart(16, '0')}`;
const cards = Array.from({ length: 9 }, (_, i) => ({ id: id(i + 1), term: `Term ${i + 1}`, definition: `Definition ${i + 1}` }));
const set: RecentQuiz = {
  id: 'sethub000001',
  title: 'Hub set',
  sourceMarkdown: '# Hub set\n\nTerm 1: Definition 1',
  difficulty: 45,
  blankCount: 0,
  updatedAt: 1,
  score: null
};

beforeEach(() => {
  localStorage.clear();
  fetchCards.mockReset();
  fetchCards.mockResolvedValue({ cards });
  saveProgress(set.id, { ...progressFrom({}), cardCount: 8, known: [cards[0]!.id] });
});
afterEach(cleanup);

describe('Study hub progress', () => {
  it('uses the loaded card count as the known-count denominator (#358)', async () => {
    render(
      <StudyHub
        sets={[set]}
        openSetId={set.id}
        day={1}
        totalDue={0}
        onOpenSetMode={() => undefined}
        onOpenNoteMode={() => undefined}
        onOpenQuizMode={() => undefined}
        onGoReview={() => undefined}
        onGoGames={() => undefined}
        onGoAsk={() => undefined}
        onGoHome={() => undefined}
      />
    );
    expect(await screen.findByText('1 of 9 known')).toBeTruthy();
  });
});
