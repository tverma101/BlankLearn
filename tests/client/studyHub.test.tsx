// @vitest-environment jsdom
import { cleanup, fireEvent, render, renderHook, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { modeStat } from '../../src/client/modeStat';
import { progressFrom, saveProgress } from '../../src/client/studyStore';
import { today } from '../../src/client/progress';
import { SAMPLE_ID } from '../../src/client/appShared';
import ModeTiles from '../../src/client/components/ModeTiles';
import StudySourcePicker from '../../src/client/components/StudySourcePicker';
import { upsertRecent, type RecentQuiz } from '../../src/client/recent';
import { chooseStudySource, rememberMix, mixMarkdown } from '../../src/client/studyMix';
import { applyCardEdits, extractCardFacts } from '../../src/core/facts';
import type { StudySource } from '../../src/client/api';
import { createQuiz, quizStore, type Quiz } from '../../src/client/quizzes';
import { cardsMarkdown, quizToCards } from '../../src/client/studyNav';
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
afterEach(() => { cleanup(); chooseStudySource(null); quizStore.remove(...quizStore.all().map((quiz) => quiz.id)); });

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
    expect(modeStat('learn', modeCards, mastery, null)).toEqual({ label: '0 of 9 learned', part: 0 });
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
        <ModeTiles kind="study" cards={null} onOpen={() => undefined} stateOf={(mode) => ({ shortfall: null, stat: mode === 'test' ? { label: 'x', part } : 'best 14.2s' })} />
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

describe('quizzes on the Study page', () => {
  const makeQuiz = () =>
    createQuiz({ title: 'Java Basics Quiz', questions: [{ prompt: 'Entry point?', choices: ['main', 'run'], answer: 0, why: '' }] }) as Quiz;
  /** The flashcard set older versions saved when a quiz was opened in a study mode. */
  const copyOf = (quiz: Quiz): RecentQuiz => ({ ...set, id: 'quizcopy0001', title: quiz.title, updatedAt: 9, sourceMarkdown: cardsMarkdown(quiz.title, quizToCards(quiz)) });
  const sourceName = () => document.querySelector('.study-source-name')?.textContent;

  it('never studies a quiz: with only a quiz it invites notes and still lists the quiz', () => {
    makeQuiz();
    hub({ sets: [], openSetId: null, list: <p>Quiz list</p> });
    expect(sourceName()).toBeUndefined();
    expect(screen.getByRole('heading', { name: 'Add something to study' })).toBeTruthy();
    expect(screen.getByText('Quiz list')).toBeTruthy();
  });

  it('does not list quizzes in the source picker', () => {
    makeQuiz();
    hub();
    fireEvent.click(screen.getByRole('button', { name: 'Change' }));
    expect(screen.getByRole('checkbox', { name: /Hub set/ })).toBeTruthy();
    expect(screen.queryByRole('checkbox', { name: /Java Basics Quiz/ })).toBeNull();
  });

  it('does not open on an old flashcard copy of a quiz, but studies it when picked', () => {
    const copy = copyOf(makeQuiz());
    hub({ sets: [copy, set], openSetId: copy.id });
    expect(sourceName()).toBe('Hub set');
    cleanup();
    hub({ sets: [copy], openSetId: copy.id });
    expect(sourceName()).toBeUndefined();
    cleanup();
    chooseStudySource({ kind: 'item', choice: { kind: 'set', id: copy.id } });
    hub({ sets: [copy], openSetId: copy.id });
    expect(sourceName()).toBe('Java Basics Quiz');
    cleanup();
    // A group picked by hand is studied too, even when it holds only such copies.
    const other = { ...copy, id: 'quizcopy0002' };
    chooseStudySource({ kind: 'picks', picks: [copy, other].map(({ id }) => ({ kind: 'set' as const, id })) });
    hub({ sets: [copy, other], openSetId: null });
    expect(sourceName()).toBe('Java Basics Quiz + Java Basics Quiz');
  });

  it('does not default to an old quiz copy with a sanitized, clipped saved title', () => {
    const quiz = createQuiz({
      title: 'Advanced Java_method Practice for Data Structures, Algorithms, Complexity and Systems',
      questions: [{ prompt: 'Entry point?', choices: ['main', 'run'], answer: 0, why: '' }]
    }) as Quiz;
    const sourceMarkdown = cardsMarkdown(quiz.title, quizToCards(quiz));
    const copy = upsertRecent([], { sourceMarkdown, difficulty: 45, blankCount: 0 }, 9)[0]!;
    expect(copy.title).not.toBe(quiz.title);
    hub({ sets: [copy], openSetId: copy.id });
    expect(sourceName()).toBeUndefined();
    expect(screen.getByRole('heading', { name: 'Add something to study' })).toBeTruthy();
    cleanup();
    const independent = { ...copy, id: 'independent1', sourceMarkdown: cardsMarkdown(quiz.title, [{ term: 'Heap', definition: 'Priority queue' }]) };
    const regular = renderHook(() => useStudySource([copy, independent], [], [quiz], [], [], copy.id, 1));
    expect(regular.result.current[0]).toEqual({ kind: 'item', choice: { kind: 'set', id: independent.id } });
    regular.unmount();
    chooseStudySource({ kind: 'item', choice: { kind: 'set', id: copy.id } });
    const picked = renderHook(() => useStudySource([copy, independent], [], [quiz], [], [], copy.id, 1));
    expect(picked.result.current[0]).toEqual({ kind: 'item', choice: { kind: 'set', id: copy.id } });
  });

  it('keeps Change beside the sample while the learner has a set of their own', () => {
    chooseStudySource({ kind: 'item', choice: { kind: 'set', id: SAMPLE_ID } });
    hub();
    expect(screen.getByRole('button', { name: 'Change' })).toBeTruthy();
  });
});

describe('How much is memorized', () => {
  const item = (box: 1 | 5, due: number) => ({ box, due, seen: 2, misses: 0 });

  it('says it in one line, with the next review only while nothing is due', async () => {
    saveProgress(set.id, { ...progressFrom({}), review: { [cards[0]!.id]: item(5, today() + 9), [cards[1]!.id]: item(1, today() + 1) } });
    hub();
    const line = (await screen.findByText(`1 of ${cards.length} memorized`)).parentElement!;
    expect(line.textContent).toContain('Next review tomorrow');
    cleanup();
    saveProgress(set.id, { ...progressFrom({}), review: { [cards[0]!.id]: item(5, today() + 9), [cards[1]!.id]: item(1, today()) } });
    hub();
    expect((await screen.findByText(`1 of ${cards.length} memorized`)).parentElement!.textContent).not.toContain('Next review');
  });
});

describe('Recent progress', () => {
  const scored = (n: number, missed: string[] = []) =>
    saveProgress(set.id, {
      ...progressFrom({}),
      review: { [cards[0]!.id]: { box: 1, due: today() + 1, seen: 1, misses: 1 } },
      attempts: Array.from({ length: n }, (_, i) => ({ mode: 'learn' as const, at: i + 1, correct: 1, total: 2, missed }))
    });

  it('waits for three scores before drawing a chart', async () => {
    scored(2);
    hub();
    // The cards are in once this line counts them.
    expect(await screen.findByText(`0 of ${cards.length} memorized`)).toBeTruthy();
    expect(screen.queryByText('Recent progress')).toBeNull();
    cleanup();
    scored(3);
    hub();
    expect(await screen.findByText('Last 3 scores, newest on the right')).toBeTruthy();
    expect(document.querySelectorAll('.history-bars li')).toHaveLength(3);
  });

  it('still lists missed cards when there are too few scores for the chart', async () => {
    scored(1, [cards[0]!.id]);
    hub();
    expect(await screen.findByText('Missed most')).toBeTruthy();
    expect(document.querySelector('.history')).toBeNull();
  });
});

describe('Make a custom set, on the Study page', () => {
  it('asks AI for a set made from what is being studied', () => {
    const onAskMake = vi.fn();
    hub({ onAskMake });
    fireEvent.click(screen.getByRole('button', { name: /^Make a custom set/ }));
    expect(onAskMake).toHaveBeenCalledTimes(1);
    const request = onAskMake.mock.calls[0]![0];
    expect(request.setId).toBe(set.id);
    expect(request.suggestion).toMatchObject({ label: 'Make a clean flashcard set', text: expect.stringMatching(/create_set/) });
    // What it should be about, the learner types in Ask AI.
    expect(request.text).toBe('');
  });

  it('points to Settings instead while no AI model is connected, and studying still works', async () => {
    const onSetUpAi = vi.fn();
    hub({ onSetUpAi });
    fireEvent.click(screen.getByRole('button', { name: /^Make a custom set.*Connect an AI model/ }));
    expect(onSetUpAi).toHaveBeenCalledTimes(1);
    expect(await screen.findByText('1 of 9 known')).toBeTruthy();
  });

  it('hands a whole folder to AI by id, to be read with the library tools and saved back in it', () => {
    const folders = [{ id: 'bio', name: 'Biology', color: 'cobalt' as const, parentId: null, createdAt: 1, updatedAt: 1 }];
    const request = aiMakeRequest({ kind: 'folder', folderId: 'bio' }, folders, () => '');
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
    fireEvent.click(await screen.findByRole('button', { name: /^Make a custom set/ }));
    expect(onAskMake).toHaveBeenCalledWith(expect.objectContaining({
      setId: null,
      context: { label: 'Cellular respiration', text: SAMPLE_MARKDOWN }
    }));
  });
});
