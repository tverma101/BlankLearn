// @vitest-environment jsdom
import { cleanup, fireEvent, render, renderHook, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { modeStat } from '../../src/client/modeStat';
import { progressFrom, saveProgress } from '../../src/client/studyStore';
import { SAMPLE_ID } from '../../src/client/appShared';
import ModeTiles from '../../src/client/components/ModeTiles';
import StudySourcePicker from '../../src/client/components/StudySourcePicker';
import type { RecentQuiz } from '../../src/client/recent';
import { chooseStudySource, rememberMix, mixMarkdown } from '../../src/client/studyMix';
import { applyCardEdits, extractCardFacts } from '../../src/core/facts';
import type { StudySource } from '../../src/client/api';
import { SAMPLE_MARKDOWN } from '../../src/client/sample';

const fetchCards = vi.fn();
vi.mock('../../src/client/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/client/api')>()),
  fetchCards: (...args: unknown[]) => fetchCards(...args)
}));

const { default: StudyHub, aiMakeRequest, useStudySource } = await import('../../src/client/components/StudyHub');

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
afterEach(() => { cleanup(); chooseStudySource(null); });

it('defaults to study material rather than a newer title-only note', () => {
  const notes = [
    { id: 'empty', title: 'Empty draft', body: '  ', folderId: null, setId: null, createdAt: 2, updatedAt: 2 },
    { id: 'written', title: 'Cell biology', body: 'ATP stores energy.', folderId: null, setId: null, createdAt: 1, updatedAt: 1 }
  ];
  const { result } = renderHook(() => useStudySource([], notes, [], [], [], null, 1));
  expect(result.current[0]).toEqual({ kind: 'item', choice: { kind: 'note', id: 'written' } });
});

describe('mode standing', () => {
  it('shows a started flashcard or learn pass at zero, with an empty bar, not nothing', () => {
    const modeCards = cards.map((card) => ({ id: card.id, term: card.term, definition: card.definition }));
    const idle = modeCards.map((card) => ({ ...card, id: card.id }));
    const learning = progressFrom({ learning: [id(1)] });
    expect(modeStat('flashcards', idle, learning, null)).toEqual({ label: '0 of 9 known', part: 0 });
    const mastery = progressFrom({ mastery: { [id(1)]: 1 } });
    expect(modeStat('learn', modeCards, mastery, null)).toEqual({ label: '0 of 9 mastered', part: 0 });
    expect(modeStat('flashcards', idle, progressFrom({}), null)).toBeNull();
    expect(modeStat('learn', modeCards, progressFrom({}), null)).toBeNull();
  });
});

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
        onAddSources={() => undefined}
        onGoAsk={() => undefined}
        onGoHome={() => undefined}
      />
    );
    expect(await screen.findByText('1 of 9 known')).toBeTruthy();
    // One tile has been started, so one pixel bar: no tile shows an empty row of zeros.
    expect(document.querySelectorAll('.pixel-bar')).toHaveLength(1);
    expect(document.querySelectorAll('.pixel-bar .is-lit')).toHaveLength(1);
  });

  it('fills the pixel bar only when the whole is done, and gives a best time no bar', () => {
    const lit = (part: number) => {
      const { container, unmount } = render(
        <ModeTiles kind="study" onOpen={() => undefined} stateOf={(mode) => ({ shortfall: null, stat: mode === 'test' ? { label: 'x', part } : 'best 14.2s' })} />
      );
      expect(container.querySelectorAll('.pixel-bar')).toHaveLength(1);
      const count = container.querySelectorAll('.is-lit').length;
      unmount();
      return count;
    };
    expect([0, 0.01, 0.5, 0.99, 1].map(lit)).toEqual([0, 1, 5, 9, 10]);
  });
});

it('switches from the built-in sample to a real set without mixing them', () => {
  const onChange = vi.fn();
  render(
    <StudySourcePicker
      sets={[set]}
      notes={[]}
      quizzes={[]}
      folders={[]}
      sample={{ ...set, id: SAMPLE_ID, title: 'Sample biology' }}
      value={{ kind: 'item', choice: { kind: 'set', id: SAMPLE_ID } }}
      onChange={onChange}
      onClose={() => undefined}
    />
  );
  fireEvent.click(screen.getByRole('checkbox', { name: /Hub set/ }));
  expect(screen.getByRole<HTMLInputElement>('checkbox', { name: /Sample biology/ }).checked).toBe(false);
  fireEvent.click(screen.getByRole('button', { name: 'Study this' }));
  expect(onChange).toHaveBeenCalledWith({ kind: 'item', choice: { kind: 'set', id: set.id } });
});

const hub = (extra: Partial<Parameters<typeof StudyHub>[0]> = {}) =>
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
        onAddSources={() => undefined}
      onGoAsk={() => undefined}
      onGoHome={() => undefined}
      {...extra}
    />
  );

it('uses the remembered group’s edited cards when gating games on the Study hub', async () => {
  const a = { ...set, sourceMarkdown: '# Cells\n\n- **ATP**: transfers usable energy' };
  const b = { ...set, id: 'sethub000002', title: 'Water', sourceMarkdown: '# Water\n\n- **Osmosis**: movement of water' };
  const source = { kind: 'picks' as const, picks: [a, b].map(({ id }) => ({ kind: 'set' as const, id })) };
  const built = mixMarkdown('Hub set + Water', { notes: [], sets: [a, b] });
  if ('error' in built) throw Error(built.error);
  const group = { ...set, id: 'sethub000003', title: 'Hub set + Water', sourceMarkdown: built.markdown };
  const extracted = extractCardFacts(group.sourceMarkdown).cards;
  expect(extracted).toHaveLength(2);
  const edits = { deleted: [extracted[0]!.id] };
  saveProgress(group.id, { ...progressFrom({}), edits });
  rememberMix(source, group.id);
  chooseStudySource(source);
  fetchCards.mockImplementation(async (request: StudySource) => ({
    cards: applyCardEdits(extractCardFacts(request.sourceMarkdown).cards, request.edits)
  }));
  hub({ sets: [a, b, group] });
  const games = screen.getByRole('navigation', { name: 'Games' });
  await waitFor(() => expect(within(games).getByRole<HTMLButtonElement>('button', { name: /^Match: Match needs 2 pairs.*this set has 1$/ }).disabled).toBe(true));
  expect(fetchCards).toHaveBeenCalledWith({ sourceMarkdown: group.sourceMarkdown, edits });
});

it('uses existing identical mixed notes with their added cards on a first pick', async () => {
  const a = { ...set, sourceMarkdown: '# Cells\n\n- **ATP**: transfers usable energy' };
  const b = { ...set, id: 'sethub000002', title: 'Water', sourceMarkdown: '# Water\n\n- **ATP**: transfers usable energy' };
  const source = { kind: 'picks' as const, picks: [a, b].map(({ id }) => ({ kind: 'set' as const, id })) };
  const built = mixMarkdown('Hub set + Water', { notes: [], sets: [a, b] });
  if ('error' in built) throw Error(built.error);
  const group = { ...set, id: 'sethub000003', title: 'Hub set + Water', sourceMarkdown: built.markdown };
  expect(extractCardFacts(group.sourceMarkdown).cards).toHaveLength(1);
  const edits = { added: [{ term: 'Osmosis', definition: 'Movement of water' }] };
  saveProgress(group.id, { ...progressFrom({}), edits });
  chooseStudySource(source);
  fetchCards.mockImplementation(async (request: StudySource) => ({
    cards: applyCardEdits(extractCardFacts(request.sourceMarkdown).cards, request.edits)
  }));
  hub({ sets: [a, b, group] });
  const games = screen.getByRole('navigation', { name: 'Games' });
  await waitFor(() => expect(within(games).getByText('Match', { exact: true }).closest('button')?.disabled).toBe(false));
  expect(fetchCards).toHaveBeenCalledWith({ sourceMarkdown: group.sourceMarkdown, edits });
});

describe('Study hub AI box', () => {
  it('asks AI for a set made from what is being studied, with the focus the learner typed', () => {
    const onAskMake = vi.fn();
    hub({ onAskMake });
    fireEvent.change(screen.getByRole('textbox', { name: /focus on/ }), { target: { value: 'only terms 1 to 3' } });
    fireEvent.click(screen.getByRole('button', { name: 'Make it with AI' }));
    expect(onAskMake).toHaveBeenCalledTimes(1);
    const request = onAskMake.mock.calls[0]![0];
    expect(request.setId).toBe(set.id);
    expect(request.suggestion).toMatchObject({ label: 'Make a clean flashcard set', text: expect.stringMatching(/create_set/) });
    expect(request.text).toBe('Focus on: only terms 1 to 3');
  });

  it('points to Settings instead while no AI model is connected, and studying still works', async () => {
    const onSetUpAi = vi.fn();
    hub({ onSetUpAi });
    expect(screen.queryByRole('button', { name: 'Make it with AI' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /Connect an AI model/ }));
    expect(onSetUpAi).toHaveBeenCalledTimes(1);
    expect(await screen.findByText('1 of 9 known')).toBeTruthy();
  });

  it('hands a whole folder to AI by id, to be read with the library tools and saved back in it', () => {
    const folders = [{ id: 'bio', name: 'Biology', color: 'cobalt' as const, parentId: null, createdAt: 1, updatedAt: 1 }];
    const request = aiMakeRequest({ kind: 'folder', folderId: 'bio' }, '', folders, () => '');
    expect(request).toMatchObject({ setId: null, folderId: 'bio', context: { label: 'Folder: Biology' } });
    expect(request.context?.text).toContain('id bio');
    expect(request.suggestion.text).toMatch(/Save it in that folder\.$/);
  });

  it('hands Ask AI the sample text when the sample is not a saved set', async () => {
    const onAskMake = vi.fn();
    hub({ onAskMake });
    fireEvent.click(screen.getByRole('button', { name: 'Change' }));
    fireEvent.click(screen.getByRole('checkbox', { name: /Cellular respiration/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Study this' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Make it with AI' }));
    expect(onAskMake).toHaveBeenCalledWith(expect.objectContaining({
      setId: null,
      context: { label: 'Cellular respiration', text: SAMPLE_MARKDOWN }
    }));
  });
});
