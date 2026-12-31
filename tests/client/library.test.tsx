// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import FolderPicker from '../../src/client/components/FolderPicker';
import LibraryPage, { type LibraryPageProps } from '../../src/client/components/LibraryPage';
import * as folders from '../../src/client/folders';
import { createFolder, folderStore } from '../../src/client/folders';
import { LIBRARY_SORT_KEY } from '../../src/client/librarySort';
import { createNote, noteStore, noteTitle } from '../../src/client/notes';
import { todayInputValue } from '../../src/client/exam';
import { today } from '../../src/client/progress';
import { createQuiz, quizStore, recordQuizOutcomes } from '../../src/client/quizzes';
import { createDeck, deckStore } from '../../src/client/decks';
import { loadRecent, recentIdFor, saveRecent, type RecentQuiz } from '../../src/client/recent';
import { resetSaveHealth } from '../../src/client/saveHealth';
import { TOP_BOX } from '../../src/core/review';
import { updateStoredProgress } from '../../src/client/studyStore';
import { clientStorage } from '../../src/client/clientStorage';
import { mediaKey } from '../../src/client/media';
import type { ToastValue } from '../../src/client/components/Toast';
import { zipSync } from 'fflate';
import { pickMore } from './moreMenu';
import { decodeSharePayload } from '../../src/client/share';

const day = today();

function makeSet(title: string, folderId: string | null = null, updatedAt = 1000): RecentQuiz {
  const sourceMarkdown = `# ${title}\n\nNotes about ${title.toLowerCase()} and other things.`;
  return {
    id: recentIdFor(sourceMarkdown),
    title,
    sourceMarkdown,
    difficulty: 45,
    blankCount: 3,
    updatedAt,
    score: null,
    ...(folderId ? { folderId } : {})
  };
}

function setup(overrides: Partial<LibraryPageProps> = {}) {
  const props: LibraryPageProps = {
    place: 'notes',
    folderId: null,
    onOpenSets: vi.fn(),
    onGoStudy: vi.fn(),
    sets: [],
    day,
    onOpenFolder: vi.fn(),
    onOpenSet: vi.fn(),
    onStudySet: vi.fn(),
    onStudyFolder: vi.fn(),
    onOpenNote: vi.fn(),
    onOpenQuiz: vi.fn(),
    onOpenDeck: vi.fn(),
    onNewNote: vi.fn(),
    onNewSet: vi.fn(),
    onAddSources: vi.fn(),
    onAskAi: vi.fn(),
    onTrySample: vi.fn(),
    onMoveSets: vi.fn(),
    onDeleteSets: vi.fn(),
    onMergeSets: vi.fn(),
    onExportSets: vi.fn(),
    onImportSet: vi.fn(),
    onRestoreSet: vi.fn(),
    importOpen: false,
    onImportOpen: vi.fn(),
    showToast: vi.fn(),
    ...overrides
  };
  const view = render(<LibraryPage {...props} />);
  return { props, view };
}

const toastOf = (props: LibraryPageProps): ToastValue => {
  const calls = vi.mocked(props.showToast).mock.calls;
  return calls[calls.length - 1]![0] as ToastValue;
};
/** Press the toast's Undo, as the toast button would. */
const pressUndo = (props: LibraryPageProps) =>
  act(() => {
    toastOf(props).undo?.();
  });

/** A moveSets that persists like App's, so fresh folder reads see the move. */
const persistingMoveSets = () => (ids: readonly string[], folderId: string | null) => {
  saveRecent(
    loadRecent().map((s) => {
      if (!ids.includes(s.id)) return s;
      const { folderId: _gone, ...rest } = s;
      return folderId ? { ...rest, folderId } : rest;
    })
  );
};

beforeEach(() => {
  localStorage.clear();
  resetSaveHealth();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

it('shares card edits but not stars from the Library row', async () => {
  const set = makeSet('Edited biology');
  const cardEdits = {
    added: [{ term: 'Quasar', definition: 'An active nucleus' }],
    changed: { card_0123456789abcdef: { term: 'ATP', definition: 'Energy carrier' } },
    deleted: ['card_fedcba9876543210']
  };
  updateStoredProgress(set.id, (progress) => ({ ...progress, edits: cardEdits, starred: ['card_0123456789abcdef'] }));
  setup({ place: 'study', sets: [set] });
  pickMore(set.title, 'Share link for Edited biology');
  const link = await screen.findByRole<HTMLInputElement>('textbox', { name: 'Share link' });
  const payload = link.value.split('#/shared/')[1]!;
  expect(decodeSharePayload(payload)).toEqual({
    ok: true,
    item: { kind: 'set', sourceMarkdown: set.sourceMarkdown, difficulty: set.difficulty, cardEdits }
  });
});

describe('notes, and sets and quizzes', () => {
  it('shows an empty state with ways to start when nothing is saved', () => {
    const { props } = setup();
    expect(screen.getByText('Nothing saved yet')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Try the sample' }));
    expect(props.onTrySample).toHaveBeenCalled();
    const invite = screen.getByText('Nothing saved yet').closest('section, .source-invite') as HTMLElement;
    fireEvent.click(within(invite).getByRole('button', { name: 'Add sources' }));
    expect(props.onAddSources).toHaveBeenCalledWith(null);
    fireEvent.click(within(invite).getByRole('button', { name: 'New note' }));
    expect(props.onNewNote).toHaveBeenCalled();
  });

  it('shows folders before loose items, with counts, and opens a folder', () => {
    const biology = createFolder('Biology')!;
    const note = createNote({ title: 'Sunlight notes', body: 'plants' });
    const rivers = makeSet('Rivers');
    const { props } = setup({ sets: [rivers] });
    expect(screen.getByText('Empty')).toBeTruthy();
    expect(screen.getByText(noteTitle(note))).toBeTruthy();
    // Sets are in Study, never among the notes.
    expect(screen.queryByText('Rivers')).toBeNull();
    const card = document.querySelector('.lib-folder')!;
    expect(card.textContent).not.toContain('Rivers');
    fireEvent.click(screen.getByRole('button', { name: 'Biology' }));
    expect(props.onOpenFolder).toHaveBeenCalledWith(biology.id);
    expect(screen.queryByRole('navigation', { name: 'Breadcrumb' })).toBeNull();
    // Filing the note gives the card its count.
    act(() => noteStore.change(note.id, (n) => ({ ...n, folderId: biology.id })));
    expect(within(card as HTMLElement).getByText('1 note')).toBeTruthy();
  });

  it('names the sets and quizzes of a folder that holds no notes', () => {
    const biology = createFolder('Biology')!;
    createQuiz({ title: 'Cell quiz', folderId: biology.id, questions: [{ prompt: 'Which organelle?', choices: ['Nucleus', 'Mitochondria'], answer: 1, why: '' }] });
    setup({ sets: [makeSet('Rivers', biology.id), makeSet('Lakes', biology.id)] });
    expect(screen.getByText('2 sets · 1 quiz')).toBeTruthy();
    act(() => void createNote({ title: 'Inside note', body: 'x', folderId: biology.id }));
    expect(screen.getByText('1 note · 2 sets · 1 quiz')).toBeTruthy();
  });

  it('breadcrumbs into a folder, lists only its notes, and says what it keeps in Study', () => {
    const biology = createFolder('Biology')!;
    const unit = createFolder('Unit 1', biology.id)!;
    createNote({ title: 'Inside note', body: 'x', folderId: biology.id });
    createNote({ title: 'Top note', body: 'x' });
    createQuiz({ title: 'Unit quiz', folderId: unit.id, questions: [{ prompt: 'Which?', choices: ['A', 'B'], answer: 1, why: '' }] });
    const { props } = setup({ folderId: biology.id, sets: [makeSet('Inside set', biology.id), makeSet('Top set')] });
    const crumbs = screen.getByRole('navigation', { name: 'Breadcrumb' });
    expect(within(crumbs).getByText('Biology')).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Biology' })).toBeTruthy();
    expect(screen.getByText('Inside note')).toBeTruthy();
    expect(screen.queryByText('Top note')).toBeNull();
    expect(screen.queryByText('Inside set')).toBeNull();
    expect(screen.getByRole('button', { name: 'Unit 1' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '1 set and 1 quiz in Study' }));
    expect(props.onOpenSets).toHaveBeenCalledWith(biology.id);
    fireEvent.click(within(crumbs).getByRole('button', { name: 'Notes' }));
    expect(props.onOpenFolder).toHaveBeenCalledWith(null);
  });

  it('narrows the sets and quizzes to one folder and those inside it', () => {
    const biology = createFolder('Biology')!;
    const unit = createFolder('Unit 1', biology.id)!;
    const { props } = setup({ place: 'study', folderId: biology.id, sets: [makeSet('Inside', biology.id), makeSet('Deeper', unit.id), makeSet('Elsewhere')] });
    expect(screen.getByText('Inside')).toBeTruthy();
    expect(screen.getByText('Deeper')).toBeTruthy();
    expect(screen.queryByText('Elsewhere')).toBeNull();
    fireEvent.change(screen.getByLabelText('Folder'), { target: { value: '' } });
    expect(props.onOpenSets).toHaveBeenCalledWith(null);
    fireEvent.click(screen.getByRole('button', { name: 'Study' }));
    expect(props.onGoStudy).toHaveBeenCalled();
  });

  it('shows a note as a card with its first words, not its title twice, and the cards made from it', () => {
    const rivers = makeSet('Rivers');
    updateStoredProgress(rivers.id, (p) => ({ ...p, cardCount: 3 }));
    const note = createNote({ title: 'Rivers', body: '# Rivers\n\nWater runs downhill.' });
    noteStore.change(note.id, (n) => ({ ...n, setId: rivers.id }));
    const { props } = setup({ sets: [rivers] });
    const card = screen.getByRole('list', { name: 'Notes' }).querySelector('li')!;
    expect(card.querySelector('.note-card-text')?.textContent).toBe('Water runs downhill.');
    expect(card.textContent).toContain('3 cards');
    fireEvent.click(within(card).getByText('Rivers'));
    expect(props.onOpenNote).toHaveBeenCalledWith(note.id);
    cleanup();
    setup({ place: 'study', sets: [rivers] });
    expect(screen.getByText('Rivers').closest('li')!.textContent).toContain('3 cards');
  });

  it('lists the newest few on the Study page: a set starts studying there, and its own page opens from the menu', () => {
    const sets = Array.from({ length: 7 }, (_, i) => makeSet(`Set ${i}`, null, 1000 + i));
    const { props } = setup({ place: 'study', limit: 5, sets });
    expect(screen.getByRole('heading', { name: 'Your sets and quizzes' })).toBeTruthy();
    expect([...document.querySelectorAll('.item-list .lead-title')].map((title) => title.textContent)).toEqual(['Set 6', 'Set 5', 'Set 4', 'Set 3', 'Set 2']);
    expect(screen.queryByRole('checkbox')).toBeNull();
    fireEvent.click(screen.getByText('Set 6'));
    expect(props.onStudySet).toHaveBeenCalledWith(sets[6]!.id);
    pickMore('Set 6', 'Open Set 6');
    expect(props.onOpenSet).toHaveBeenCalledWith(sets[6]!.id);
    fireEvent.click(screen.getByRole('button', { name: 'See all' }));
    expect(props.onOpenSets).toHaveBeenCalledWith(null);
  });

  it('says where sets come from when there are none', () => {
    createNote({ title: 'Sunlight notes', body: 'plants' });
    const { props } = setup({ place: 'study' });
    expect(screen.getByText('No sets or quizzes here yet')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Import cards' }));
    expect(props.onImportOpen).toHaveBeenCalledWith(true);
  });

  it('searches note text and folder names in Notes, and set notes and quiz titles in Study', () => {
    const biology = createFolder('Biology')!;
    createNote({ title: 'Sunlight notes', body: 'Plants convert sunlight', folderId: biology.id });
    createQuiz({ title: 'Cell quiz', questions: [{ prompt: 'Which organelle?', choices: ['Nucleus', 'Mitochondria'], answer: 1, why: '' }] });
    const sets = [makeSet('Rivers'), makeSet('Atoms'), makeSet('Poems')];
    const { view } = setup({ sets });
    const search = screen.getByLabelText('Search notes');
    fireEvent.change(search, { target: { value: 'sunlight' } });
    expect(screen.getByText('Sunlight notes').closest('li')!.textContent).toContain('Biology');
    fireEvent.change(search, { target: { value: 'Biology' } });
    expect(screen.getByRole('button', { name: 'Biology' })).toBeTruthy();
    expect(screen.queryByText('Sunlight notes')).toBeNull();
    fireEvent.change(search, { target: { value: 'zzz' } });
    expect(screen.getByText(/Nothing matches “zzz”/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Clear search' }));
    expect(screen.getByRole('button', { name: 'Biology' })).toBeTruthy();
    view.unmount();

    setup({ place: 'study', sets });
    const inStudy = screen.getByLabelText('Search sets and quizzes');
    fireEvent.change(inStudy, { target: { value: 'cell quiz' } });
    expect(screen.getByText('Cell quiz')).toBeTruthy();
    expect(screen.queryByText('Rivers')).toBeNull();
    fireEvent.change(inStudy, { target: { value: 'other things' } });
    expect(screen.getAllByText(/^(Rivers|Atoms|Poems)$/)).toHaveLength(3);
  });

  it('batches search results and only selects shown sets', () => {
    const sets = Array.from({ length: 67 }, (_, i) => makeSet(`Course ${String(i).padStart(3, '0')}`, null, i));
    setup({ place: 'study', sets });
    const search = screen.getByRole('searchbox', { name: 'Search sets and quizzes' });
    fireEvent.change(search, { target: { value: 'Course' } });

    expect(screen.getByText(/Showing 50 of 67 matches/)).toBeTruthy();
    expect(screen.getAllByRole('checkbox', { name: /^Select Course/ })).toHaveLength(50);
    fireEvent.click(screen.getByRole('checkbox', { name: 'Select Course 066' }));
    fireEvent.click(screen.getByRole('button', { name: 'Select shown' }));
    expect(screen.getByText('50 selected')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Show 17 more' }));
    expect(screen.getAllByRole('checkbox', { name: /^Select Course/ })).toHaveLength(67);
    expect(screen.queryByRole('button', { name: /Show .* more/ })).toBeNull();
    fireEvent.change(search, { target: { value: 'Course ' } });
    expect(screen.getByText(/Showing 50 of 67 matches/)).toBeTruthy();
    expect(screen.queryByRole('toolbar', { name: 'Selected sets' })).toBeNull();
  });

  it('does not refold every note body on each search keystroke', () => {
    // A restored library can hold tens of megabytes of note text. Folding it
    // all again per keystroke made typing in search freeze; the folded text
    // is now built once per library contents.
    const filler = 'filler word '.repeat(90_000);
    const ids: string[] = [];
    try {
      for (let i = 1; i <= 8; i += 1) {
        ids.push(createNote({ title: `Big ${i}`, body: `${filler} needleword end` }).id);
      }
      setup();
      const search = screen.getByLabelText('Search notes');
      fireEvent.change(search, { target: { value: 'needle' } });
      expect(screen.getByText('Big 1')).toBeTruthy();
      // Deterministic check instead of timing: folding a body runs
      // String.normalize on it, so count normalizations of large strings
      // during the next keystroke; a memoized fold must do none.
      const original = String.prototype.normalize;
      let bigFolds = 0;
      String.prototype.normalize = function (this: string) {
        if (this.length > 100_000) bigFolds += 1;
        return original.call(this, 'NFD');
      };
      try {
        fireEvent.change(search, { target: { value: 'needleword' } });
      } finally {
        String.prototype.normalize = original;
      }
      expect(bigFolds).toBe(0);
      expect(screen.getByText('Big 8')).toBeTruthy();
    } finally {
      // Too large to persist in this environment, so the store would keep
      // them in memory and leak into later tests without this.
      noteStore.remove(...ids);
    }
  });

  it('counts search matches against the type on the tab', () => {
    createQuiz({ title: 'River quiz', questions: [{ prompt: 'Where?', choices: ['A', 'B'], answer: 1, why: '' }] });
    setup({ place: 'study', sets: [makeSet('Rivers'), makeSet('Other one'), makeSet('Other two'), makeSet('Other three')] });
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'river' } });
    expect(screen.getByText('2 of 5')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /Study sets/ }));
    expect(screen.getByText('1 of 4')).toBeTruthy();
  });

  it('finds accented titles and notes without the accents, across line breaks', () => {
    createNote({ title: 'Café notes', body: 'The Żubr\nsurvey results' });
    createFolder('Café');
    createNote({ title: 'Rivers', body: 'water' });
    setup();
    const search = screen.getByLabelText('Search notes');
    fireEvent.change(search, { target: { value: 'cafe' } });
    expect(screen.getByText('Café notes')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Café' })).toBeTruthy();
    expect(screen.queryByText('Rivers')).toBeNull();
    fireEvent.change(search, { target: { value: 'zubr survey' } });
    expect(screen.getByText('Café notes')).toBeTruthy();
  });

  it('finds a quiz by its questions, not only its title', () => {
    createQuiz({
      title: 'Cell quiz',
      questions: [{ prompt: 'Which organelle makes ATP?', choices: ['Nucleus', 'Mitochondria'], answer: 1, why: 'It feeds the cell.' }]
    });
    setup({ place: 'study', sets: [makeSet('Rivers'), makeSet('Atoms'), makeSet('Poems')] });
    fireEvent.change(screen.getByLabelText('Search sets and quizzes'), { target: { value: 'organelle' } });
    expect(screen.getByText('Cell quiz')).toBeTruthy();
    expect(screen.queryByText('Rivers')).toBeNull();
  });

  it('filters sets and quizzes by type only when both are around, starting on quizzes from #/quizzes', () => {
    createQuiz({ title: 'Cell quiz', questions: [{ prompt: 'Which organelle?', choices: ['Nucleus', 'Mitochondria'], answer: 1, why: '' }] });
    const { props, view } = setup({ place: 'study', sets: [makeSet('Rivers')] });
    const tabs = screen.getByRole('group', { name: 'Filter by type' });
    expect(within(tabs).getAllByRole('button').map((tab) => tab.textContent)).toEqual(['All 2', 'Study sets 1', 'Quizzes 1']);
    fireEvent.click(within(tabs).getByRole('button', { name: /Quizzes/ }));
    expect(screen.getByText('Cell quiz')).toBeTruthy();
    expect(screen.queryByText('Rivers')).toBeNull();
    fireEvent.click(within(tabs).getByRole('button', { name: /^All/ }));
    expect(screen.getByText('Rivers')).toBeTruthy();
    view.rerender(<LibraryPage {...props} kindFilter="quiz" />);
    expect(screen.queryByText('Rivers')).toBeNull();
    view.rerender(<LibraryPage {...props} />);
    expect(screen.getByText('Rivers')).toBeTruthy();
  });

  it('shows a search match of another type instead of saying nothing matches', () => {
    createQuiz({ title: 'Cell quiz', questions: [{ prompt: 'Which?', choices: ['A', 'B'], answer: 1, why: '' }] });
    setup({ place: 'study', sets: [makeSet('Rivers'), makeSet('Atoms'), makeSet('Poems'), makeSet('Rocks')] });
    const tabs = screen.getByRole('group', { name: 'Filter by type' });
    fireEvent.click(within(tabs).getByRole('button', { name: /Quizzes/ }));
    fireEvent.change(screen.getByLabelText('Search sets and quizzes'), { target: { value: 'Rivers' } });
    expect(screen.getByText('Rivers')).toBeTruthy();
    expect(screen.queryByText(/Nothing matches/)).toBeNull();
  });

  it('falls back to every type in a folder that has none of the filtered type', () => {
    const biology = createFolder('Biology')!;
    const chemistry = createFolder('Chemistry')!;
    createQuiz({ title: 'Cell quiz', folderId: biology.id, questions: [{ prompt: 'Which?', choices: ['A', 'B'], answer: 1, why: '' }] });
    const rivers = makeSet('Rivers', biology.id);
    const atoms = makeSet('Atoms', chemistry.id);
    const { props, view } = setup({ place: 'study', folderId: biology.id, sets: [rivers, atoms] });
    const tabs = screen.getByRole('group', { name: 'Filter by type' });
    fireEvent.click(within(tabs).getByRole('button', { name: /Quizzes/ }));
    expect(screen.getByText('Cell quiz')).toBeTruthy();
    view.rerender(<LibraryPage {...props} folderId={chemistry.id} sets={[rivers, atoms]} />);
    expect(screen.getByText('Atoms')).toBeTruthy();
    expect(screen.queryByText('No sets or quizzes here yet')).toBeNull();
  });

  it('offers search when folders are there to search, even with one item', () => {
    createFolder('Biology');
    createNote({ title: 'Rivers', body: 'water' });
    setup();
    fireEvent.change(screen.getByLabelText('Search notes'), { target: { value: 'bio' } });
    expect(screen.getByRole('button', { name: 'Biology' })).toBeTruthy();
    expect(screen.queryByText('Rivers')).toBeNull();
  });

  it('leaves for Notes when the folder in the address is gone', () => {
    const { props } = setup({ folderId: 'zzzzzzzzzz', sets: [makeSet('Rivers')] });
    expect(props.onOpenFolder).toHaveBeenCalledWith(null);
  });

  it('hides the type filter when only one type is around', () => {
    setup({ place: 'study', sets: [makeSet('Rivers'), makeSet('Atoms')] });
    expect(screen.queryByRole('group', { name: 'Filter by type' })).toBeNull();
  });

  it('opens a set', () => {
    const rivers = makeSet('Rivers');
    const { props } = setup({ place: 'study', sets: [rivers] });
    fireEvent.click(screen.getByText('Rivers'));
    expect(props.onOpenSet).toHaveBeenCalledWith(rivers.id);
  });

  it('draws a set as a tile with a term from its notes and a square per card', () => {
    const rivers = { ...makeSet('Rivers'), sourceMarkdown: '# Rivers\n\n- **Delta**: where it meets the sea\n- **Source**: where it starts' };
    updateStoredProgress(rivers.id, (p) => ({ ...p, cardCount: 4, review: { card_aaaaaaaaaaaaaaaa: { box: TOP_BOX, due: day, seen: 3, misses: 0 } } }));
    setup({ place: 'study', sets: [rivers] });
    const tile = screen.getByText('Rivers').closest('li')!;
    expect(tile.querySelector('.home-paper')?.textContent).toBe('Delta');
    expect(tile.querySelectorAll('.home-squares i')).toHaveLength(4);
    expect(tile.querySelectorAll('.home-squares .is-lit')).toHaveLength(1);
  });

  it('sorts A–Z and remembers the choice', () => {
    const beta = makeSet('Beta', null, 2000);
    const alpha = makeSet('Alpha', null, 1000);
    setup({ place: 'study', sets: [beta, alpha] });
    const order = () => screen.getAllByRole('checkbox', { name: /^Select / }).map((b) => b.getAttribute('aria-label'));
    expect(order()).toEqual(['Select Beta', 'Select Alpha']);
    fireEvent.change(screen.getByLabelText('Sort'), { target: { value: 'az' } });
    expect(order()).toEqual(['Select Alpha', 'Select Beta']);
    expect(localStorage.getItem(LIBRARY_SORT_KEY)).toBe('az');
  });

  it('counts due missed quiz questions on the quiz row, like due cards on a set, and leaves reviewing to Study (#281)', () => {
    const rivers = makeSet('Rivers');
    updateStoredProgress(rivers.id, (p) => ({
      ...p,
      cardCount: 2,
      review: { card_aaaaaaaaaaaaaaaa: { box: 1, due: day, seen: 1, misses: 0 } }
    }));
    const quiz = createQuiz({
      title: 'Cell quiz',
      questions: [{ prompt: 'Which organelle?', choices: ['Nucleus', 'Mitochondria'], answer: 1, why: '' }]
    })!;
    recordQuizOutcomes(quiz.id, [{ question: 0, correct: false }], day - 1, 100);
    setup({ place: 'study', sets: [rivers] });
    expect(screen.queryByRole('button', { name: /^Review/ })).toBeNull();
    expect(screen.getAllByText(/1 due/)).toHaveLength(2);
  });

  it('returns focus to the folder list after creating a folder or cancelling', async () => {
    const onChange = vi.fn();
    render(<FolderPicker value={null} onChange={onChange} label="Folder for the new set" />);
    const select = screen.getByLabelText('Folder for the new set') as HTMLSelectElement;
    fireEvent.change(select, { target: { value: '__new_folder__' } });
    fireEvent.change(screen.getByLabelText('New folder name'), { target: { value: 'Trips' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create folder' }));
    expect(onChange).toHaveBeenCalledWith(expect.any(String));
    await waitFor(() => expect(document.activeElement).toBe(select));
    fireEvent.change(select, { target: { value: '__new_folder__' } });
    fireEvent.keyDown(screen.getByLabelText('New folder name'), { key: 'Escape' });
    await waitFor(() => expect(document.activeElement).toBe(select));
  });

  it('keeps a set whose folder is gone at the top level', () => {
    const note = createNote({ title: 'Orphan note', body: 'x', folderId: 'zzzzzzzzzz' });
    const ghost = makeSet('Ghost set', 'zzzzzzzzzz');
    setup({ sets: [ghost] });
    expect(screen.getByText('Orphan note')).toBeTruthy();
    cleanup();
    setup({ place: 'study', sets: [ghost] });
    expect(screen.getByText('Ghost set')).toBeTruthy();
    void note;
  });
});

describe('add menu', () => {
  it('is a menu button: arrows move, Escape closes and refocuses', async () => {
    setup({ sets: [makeSet('Rivers')] });
    const button = screen.getByRole('button', { name: 'Add' });
    fireEvent.keyDown(button, { key: 'ArrowDown' });
    await waitFor(() => expect(document.activeElement?.textContent).toBe('Add sources'));
    fireEvent.keyDown(document.activeElement!, { key: 'ArrowDown' });
    expect(document.activeElement?.textContent).toBe('Note');
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
    expect(screen.queryByRole('menuitem', { name: 'Note' })).toBeNull();
    expect(document.activeElement).toBe(button);
  });

  it('keeps Tab out of its menus, so tabbing away lands outside instead of on the page', () => {
    createFolder('Biology');
    setup({ sets: [makeSet('Rivers')] });
    fireEvent.click(screen.getByRole('button', { name: 'More actions for Biology' }));
    const folderMenu = screen.getByRole('menu', { name: 'Actions for Biology' });
    for (const item of within(folderMenu).getAllByRole('menuitem')) expect(item.tabIndex).toBe(-1);
    for (const swatch of within(folderMenu).getAllByRole('menuitemradio', { name: /^Colour / })) expect(swatch.tabIndex).toBe(-1);
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
    fireEvent.click(screen.getByRole('button', { name: 'Add' }));
    const newMenu = screen.getByRole('menu', { name: 'Add' });
    for (const item of within(newMenu).getAllByRole('menuitem')) expect(item.tabIndex).toBe(-1);
  });

  it('returns Escape focus to the folder whose menu was open, even with a same-named twin', async () => {
    const alpha = createFolder('Alpha')!;
    const beta = createFolder('Beta')!;
    createFolder('Notes', alpha.id);
    createFolder('Notes', beta.id);
    setup({ sets: [makeSet('Rivers')] });
    fireEvent.change(screen.getByLabelText('Search notes'), { target: { value: 'Notes' } });
    const triggers = screen.getAllByRole('button', { name: 'More actions for Notes' });
    expect(triggers).toHaveLength(2);
    const second = triggers[1]!;
    fireEvent.click(second);
    await waitFor(() => expect(document.activeElement?.getAttribute('role')).toBe('menuitem'));
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
    expect(document.activeElement).toBe(second);
  });

  it('opens onto its first item from Enter or a click', async () => {
    setup({ sets: [makeSet('Rivers')] });
    fireEvent.click(screen.getByRole('button', { name: 'Add' }));
    await waitFor(() => expect(document.activeElement?.textContent).toBe('Add sources'));
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
    expect(screen.queryByRole('menuitem', { name: 'Note' })).toBeNull();
  });

  it('creates from the current folder', () => {
    const biology = createFolder('Biology')!;
    const { props } = setup({ folderId: biology.id, sets: [makeSet('Rivers', biology.id)] });
    fireEvent.click(screen.getByRole('button', { name: 'Add' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Note' }));
    expect(props.onNewNote).toHaveBeenCalledWith(biology.id);
    fireEvent.click(screen.getByRole('button', { name: 'Add' }));
    // Sets, quizzes and card imports start from Study.
    expect(screen.queryByRole('menuitem', { name: /Study set|Quiz|Import cards/ })).toBeNull();
    fireEvent.click(screen.getByRole('menuitem', { name: 'Ask AI' }));
    expect(props.onAskAi).toHaveBeenCalledWith(biology.id);
  });

  it('makes a folder from its inline field on Enter', () => {
    setup({ sets: [makeSet('Rivers')] });
    fireEvent.click(screen.getByRole('button', { name: 'Add' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Folder' }));
    const input = screen.getByLabelText('New folder name');
    fireEvent.change(input, { target: { value: 'Chemistry' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(folderStore.all().map((f) => f.name)).toContain('Chemistry');
    expect(screen.getByRole('button', { name: 'Chemistry' })).toBeTruthy();
  });

  it('says a folder name is taken instead of claiming it made one', () => {
    createFolder('Chemistry');
    const { props } = setup({ sets: [makeSet('Rivers')] });
    fireEvent.click(screen.getByRole('button', { name: 'Add' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Folder' }));
    const input = screen.getByLabelText('New folder name');
    fireEvent.change(input, { target: { value: 'chemistry' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(folderStore.all()).toHaveLength(1);
    expect(toastOf(props).text).toBe('There is already a folder called Chemistry here.');
    expect(screen.getByLabelText('New folder name')).toBeTruthy();
  });

  it('returns focus to Add after making or cancelling a folder from its inline field', async () => {
    setup({ sets: [makeSet('Rivers')] });
    const newButton = screen.getByRole('button', { name: 'Add' });
    fireEvent.click(newButton);
    fireEvent.click(screen.getByRole('menuitem', { name: 'Folder' }));
    const input = screen.getByLabelText('New folder name');
    fireEvent.change(input, { target: { value: 'Chemistry' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    await waitFor(() => expect(document.activeElement).toBe(newButton));
    fireEvent.click(newButton);
    fireEvent.click(screen.getByRole('menuitem', { name: 'Folder' }));
    fireEvent.keyDown(screen.getByLabelText('New folder name'), { key: 'Escape' });
    await waitFor(() => expect(document.activeElement).toBe(newButton));
  });

  it('opens Import cards from the Add menu', () => {
    const { props, view } = setup({ place: 'study', sets: [makeSet('Rivers')] });
    fireEvent.click(screen.getByRole('button', { name: 'Add' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Import cards' }));
    expect(props.onImportOpen).toHaveBeenCalledWith(true);
    view.rerender(<LibraryPage {...props} importOpen />);
    expect(screen.getByRole('heading', { name: 'Import cards' })).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Cards to import'), { target: { value: 'Mito\tEnergy powerhouse\n' } });
    fireEvent.change(screen.getByLabelText('Title'), { target: { value: 'Imported cells' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create set with 1 card' }));
    expect(props.onImportSet).toHaveBeenCalledWith([{ term: 'Mito', definition: 'Energy powerhouse' }], 'Imported cells', null);
  });

  it('imports root-level notes from a Markdown zip into the folder on screen', async () => {
    const biology = createFolder('Biology')!;
    const { props, view } = setup({ place: 'study', folderId: biology.id, sets: [makeSet('Rivers', biology.id)] });
    view.rerender(<LibraryPage {...props} importOpen />);
    const zip = new File(
      [zipSync({ 'Loose note.md': new TextEncoder().encode('# Loose note\n\nSome body text.'), 'Unit 1/Deep note.md': new TextEncoder().encode('# Deep note\n\nMore body.') })],
      'vault.zip',
      { type: 'application/zip' }
    );
    fireEvent.change(screen.getByLabelText('Cards file'), { target: { files: [zip] } });
    fireEvent.click(await screen.findByRole('button', { name: 'Import 2 notes' }));
    const loose = noteStore.all().find((n) => n.title === 'Loose note');
    expect(loose?.folderId).toBe(biology.id);
    const deep = noteStore.all().find((n) => n.title === 'Deep note');
    expect(deep?.folderId).toBeTruthy();
    expect(folderStore.all().find((f) => f.id === deep?.folderId)?.parentId).toBeNull();
    // The toast follows the durable write, not just the in-memory notes.
    await waitFor(() => expect(props.showToast).toHaveBeenCalledWith({ text: 'Imported 2 notes into Notes.' }));
    expect(props.onImportOpen).toHaveBeenCalledWith(false);
  });
});

describe('folder cards', () => {
  it('renames inline', () => {
    const biology = createFolder('Biology')!;
    setup({ sets: [makeSet('Rivers')] });
    fireEvent.click(screen.getByRole('button', { name: 'More actions for Biology' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Rename' }));
    const input = screen.getByLabelText('Rename Biology');
    fireEvent.change(input, { target: { value: 'Life Science' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(folderStore.get(biology.id)?.name).toBe('Life Science');
    expect(screen.getByRole('button', { name: 'Life Science' })).toBeTruthy();
  });

  it('keeps the rename field open when the new name is already taken', () => {
    const biology = createFolder('Biology')!;
    const chemistry = createFolder('Chemistry')!;
    setup({ sets: [makeSet('Rivers')] });
    fireEvent.click(screen.getByRole('button', { name: 'More actions for Chemistry' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Rename' }));
    const input = screen.getByLabelText('Rename Chemistry');
    fireEvent.change(input, { target: { value: 'biology' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(folderStore.get(chemistry.id)?.name).toBe('Chemistry');
    expect(screen.getByLabelText('Rename Chemistry')).toBeTruthy();
    void biology;
  });

  it('colours a folder from its menu', () => {
    const biology = createFolder('Biology')!;
    setup({ sets: [makeSet('Rivers')] });
    fireEvent.click(screen.getByRole('button', { name: 'More actions for Biology' }));
    fireEvent.click(screen.getByRole('menuitemradio', { name: 'Colour mint' }));
    expect(folderStore.get(biology.id)?.color).toBe('mint');
    expect(document.querySelector('.lib-folder')?.className).toContain('c-mint');
    fireEvent.click(screen.getByRole('button', { name: 'More actions for Biology' }));
    expect(screen.getByRole('menuitemradio', { checked: true }).getAttribute('aria-label')).toBe('Colour mint');
  });

  it('moves a folder under another from its menu', () => {
    const biology = createFolder('Biology')!;
    const chemistry = createFolder('Chemistry')!;
    const { props } = setup({ sets: [makeSet('Rivers')] });
    fireEvent.click(screen.getByRole('button', { name: 'More actions for Biology' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Move to…' }));
    fireEvent.change(screen.getByLabelText('Move Biology to folder'), { target: { value: chemistry.id } });
    expect(folderStore.get(biology.id)?.parentId).toBe(chemistry.id);
    pressUndo(props);
    expect(folderStore.get(biology.id)?.parentId).toBeNull();
  });

  it('does not look up children per card and only builds destinations for the active move picker', () => {
    const biology = createFolder('Biology')!;
    createFolder('Unit 1', biology.id);
    createFolder('Chemistry');
    createFolder('Physics');
    const children = vi.spyOn(folders, 'childFolders');
    const paths = vi.spyOn(folders, 'folderPath');
    setup();

    expect(children.mock.calls.every(([, id]) => id === null)).toBe(true);
    expect(paths.mock.calls.every(([, id]) => id === null)).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'More actions for Physics' }));
    expect(screen.queryByLabelText('Move Physics to folder')).toBeNull();
    expect(paths.mock.calls.every(([, id]) => id === null)).toBe(true);

    fireEvent.click(screen.getByRole('menuitem', { name: 'Move to…' }));
    const picker = screen.getByRole('combobox', { name: 'Move Physics to folder' });
    expect(within(picker).getAllByRole('option').map((option) => option.textContent)).toEqual(['Top level', 'Biology', 'Chemistry']);
    expect(paths.mock.calls.every(([, id]) => id === null)).toBe(true);
  });

  it('offers only the top level to a folder that holds folders', () => {
    const biology = createFolder('Biology')!;
    createFolder('Unit 1', biology.id);
    createFolder('Chemistry');
    setup({ sets: [makeSet('Rivers')] });
    fireEvent.click(screen.getByRole('button', { name: 'More actions for Biology' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Move to…' }));
    const options = Array.from((screen.getByLabelText('Move Biology to folder') as HTMLSelectElement).options).map((o) => o.text);
    expect(options).toEqual(['Top level']);
  });

  it('refuses to move a folder under a parent that already has a folder with its name', () => {
    const biology = createFolder('Biology')!;
    createFolder('Unit 1', biology.id);
    const unit = createFolder('Unit 1')!;
    const { props } = setup({ sets: [makeSet('Rivers')] });
    fireEvent.click(screen.getByRole('button', { name: 'More actions for Unit 1' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Move to…' }));
    fireEvent.change(screen.getByLabelText('Move Unit 1 to folder'), { target: { value: biology.id } });
    expect(folderStore.get(unit.id)?.parentId).toBeNull();
    expect(toastOf(props).text).toBe('There is already a folder called Unit 1 there.');
  });

  it('deleting a folder moves its contents up, and Undo restores everything', () => {
    const biology = createFolder('Biology')!;
    const unit = createFolder('Unit 1', biology.id)!;
    const note = createNote({ title: 'Sunlight notes', body: 'plants', folderId: biology.id });
    const quiz = createQuiz({
      title: 'Cell quiz',
      folderId: biology.id,
      questions: [{ prompt: 'Which organelle?', choices: ['Nucleus', 'Mitochondria'], answer: 1, why: '' }]
    })!;
    const rivers = makeSet('Rivers', biology.id);
    const { props } = setup({ sets: [rivers] });
    expect(screen.getByText('1 folder · 1 note · 1 set · 1 quiz')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'More actions for Biology' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Delete' }));

    expect(folderStore.get(biology.id)).toBeUndefined();
    expect(folderStore.get(unit.id)?.parentId).toBeNull();
    expect(noteStore.get(note.id)?.folderId).toBeNull();
    expect(quizStore.get(quiz.id)?.folderId).toBeNull();
    expect(props.onMoveSets).toHaveBeenCalledWith([rivers.id], null);
    expect(toastOf(props).text).toBe('Deleted folder Biology.');

    pressUndo(props);
    expect(folderStore.get(biology.id)?.name).toBe('Biology');
    expect(folderStore.get(unit.id)?.parentId).toBe(biology.id);
    expect(noteStore.get(note.id)?.folderId).toBe(biology.id);
    expect(props.onMoveSets).toHaveBeenLastCalledWith([rivers.id], biology.id);
  });

  it('refuses a folder delete that would create indistinguishable sibling paths', () => {
    const biology = createFolder('Biology')!;
    const nested = createFolder('Unit 1', biology.id)!;
    const existing = createFolder('unit 1')!;
    const nestedNote = createNote({ title: 'Biology notes', body: 'cells', folderId: nested.id });
    const existingNote = createNote({ title: 'Different notes', body: 'rivers', folderId: existing.id });
    const { props } = setup();

    fireEvent.click(screen.getByRole('button', { name: 'More actions for Biology' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Delete' }));

    // The spill would otherwise create two same-named top-level folders.
    expect(folderStore.get(biology.id)).toBeDefined();
    expect(folderStore.get(nested.id)?.parentId).toBe(biology.id);
    expect(folderStore.get(existing.id)?.parentId).toBeNull();
    expect(noteStore.get(nestedNote.id)?.folderId).toBe(nested.id);
    expect(noteStore.get(existingNote.id)?.folderId).toBe(existing.id);
    expect(toastOf(props).text).toMatch(/rename or move Unit 1/i);
    expect(toastOf(props).undo).toBeUndefined();
    expect(folders.createFolderPath(['Biology', 'Unit 1'])).toBe(nested.id);
    expect(folders.createFolderPath(['Unit 1'])).toBe(existing.id);

    // Resolving the conflict lets the ordinary delete and Undo proceed.
    act(() => { folders.renameFolder(nested.id, 'Biology Unit 1'); });
    fireEvent.click(screen.getByRole('button', { name: 'More actions for Biology' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Delete' }));
    expect(folderStore.get(biology.id)).toBeUndefined();
    expect(folderStore.get(nested.id)?.parentId).toBeNull();
    pressUndo(props);
    expect(folderStore.get(nested.id)?.parentId).toBe(biology.id);
    expect(folderStore.get(existing.id)?.parentId).toBeNull();
  });

  it('deleting a folder in a restored cycle spills to the top level, never to itself (W3-10)', () => {
    const alpha = { id: 'folderaa1', name: 'Alpha', color: 'cobalt' as const, parentId: 'folderbb1', createdAt: 1, updatedAt: 1 };
    const beta = { id: 'folderbb1', name: 'Beta', color: 'cobalt' as const, parentId: 'folderaa1', createdAt: 1, updatedAt: 1 };
    folderStore.put(alpha, beta);
    const rivers = makeSet('Rivers', alpha.id);
    const { props } = setup({ sets: [rivers] });

    fireEvent.click(screen.getByRole('button', { name: 'More actions for Alpha' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Delete' }));

    expect(folderStore.get(alpha.id)).toBeUndefined();
    // Beta counted Alpha as its raw parent, but Alpha's effective parent is
    // the top level: Beta lands there too, never parented to itself.
    expect(folderStore.get(beta.id)?.parentId).toBeNull();
    expect(props.onMoveSets).toHaveBeenCalledWith([rivers.id], null);
  });

  it('folder Undo does not steal back contents moved elsewhere since the delete', () => {
    const biology = createFolder('Biology')!;
    const chemistry = createFolder('Chemistry')!;
    const unit = createFolder('Unit 1', biology.id)!;
    const note = createNote({ title: 'Sunlight notes', body: 'plants', folderId: biology.id });
    const rivers = makeSet('Rivers', biology.id);
    saveRecent([rivers]);
    // Loading migrates the set's legacy id; drive the page with the stored row.
    const saved = loadRecent()[0]!;
    const { props } = setup({
      sets: [saved],
      // Persist moves like App does, so the stale-prop guard sees fresh folders.
      onMoveSets: (ids: readonly string[], folderId: string | null) => {
        saveRecent(
          loadRecent().map((s) => {
            if (!ids.includes(s.id)) return s;
            const { folderId: _gone, ...rest } = s;
            return folderId ? { ...rest, folderId } : rest;
          })
        );
      }
    });
    fireEvent.click(screen.getByRole('button', { name: 'More actions for Biology' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Delete' }));
    expect(noteStore.get(note.id)?.folderId).toBeNull();
    // Before Undo, the learner files the spilled note, set and sub-folder into Chemistry.
    act(() => {
      noteStore.change(note.id, (n) => ({ ...n, folderId: chemistry.id }));
      folderStore.change(unit.id, (f) => ({ ...f, parentId: chemistry.id }));
      saveRecent(loadRecent().map((s) => ({ ...s, folderId: chemistry.id })));
    });

    pressUndo(props);
    expect(folderStore.get(biology.id)?.name).toBe('Biology');
    expect(noteStore.get(note.id)?.folderId).toBe(chemistry.id);
    expect(folderStore.get(unit.id)?.parentId).toBe(chemistry.id);
    expect(loadRecent().find((s) => s.id === saved.id)?.folderId).toBe(chemistry.id);
  });
});

describe('moving and deleting rows', () => {
  it('moves a note with its Move control', () => {
    const biology = createFolder('Biology')!;
    const note = createNote({ title: 'Sunlight notes', body: 'plants' });
    setup({ sets: [makeSet('Rivers')] });
    pickMore('Sunlight notes', 'Move to folder: Sunlight notes');
    fireEvent.change(screen.getByLabelText('Folder for Sunlight notes'), { target: { value: biology.id } });
    expect(noteStore.get(note.id)?.folderId).toBe(biology.id);
    expect(screen.queryByText('Sunlight notes')).toBeNull();
  });

  it('moves a set with its Move control through the lead', () => {
    const biology = createFolder('Biology')!;
    const rivers = makeSet('Rivers');
    const { props } = setup({ place: 'study', sets: [rivers] });
    pickMore('Rivers', 'Move to folder: Rivers');
    fireEvent.change(screen.getByLabelText('Folder for Rivers'), { target: { value: biology.id } });
    expect(props.onMoveSets).toHaveBeenCalledWith([rivers.id], biology.id);
  });

  it('drags a note onto a folder card', () => {
    const biology = createFolder('Biology')!;
    const note = createNote({ title: 'Sunlight notes', body: 'plants' });
    setup({ sets: [makeSet('Rivers')] });
    const row = screen.getByText('Sunlight notes').closest('li')!;
    fireEvent.dragStart(row, { dataTransfer: { setData: vi.fn(), getData: vi.fn(() => '') } });
    const card = document.querySelector('.lib-folder')!;
    fireEvent.dragOver(card);
    fireEvent.drop(card, { dataTransfer: { getData: vi.fn(() => ''), setData: vi.fn() } });
    expect(noteStore.get(note.id)?.folderId).toBe(biology.id);
  });

  it('drags a photo card as a note, not as a new file, while files from outside still go to Add sources', () => {
    const biology = createFolder('Biology')!;
    const note = createNote({ title: 'Board', body: '![Board](media:board0001)' });
    const { props } = setup();
    // Browsers list a picture dragged from the page as a file too.
    const dataTransfer = { types: ['Files', 'text/html'], files: [], items: [], setData: vi.fn(), getData: () => '' };
    fireEvent.dragStart(document.querySelector('.note-card')!, { dataTransfer });
    fireEvent.drop(document.querySelector('.lib-folder')!, { dataTransfer });
    expect(props.onAddSources).not.toHaveBeenCalled();
    expect(noteStore.get(note.id)?.folderId).toBe(biology.id);

    fireEvent.pointerMove(window);
    fireEvent.drop(document.querySelector('.lib-folder')!, { dataTransfer });
    expect(props.onAddSources).toHaveBeenCalledWith(biology.id, expect.anything());
  });

  it('drops on the folder named in the trail', () => {
    const biology = createFolder('Biology')!;
    const cells = createFolder('Cells', biology.id)!;
    const note = createNote({ title: 'Osmosis', body: 'water', folderId: cells.id });
    setup({ folderId: cells.id });
    const trail = within(screen.getByRole('navigation', { name: 'Breadcrumb' }));
    fireEvent.dragStart(screen.getByText('Osmosis').closest('li')!, { dataTransfer: { types: [], setData: vi.fn() } });
    fireEvent.drop(trail.getByRole('button', { name: 'Biology' }), { dataTransfer: { types: [] } });
    expect(noteStore.get(note.id)?.folderId).toBe(biology.id);
  });

  describe('picking several notes', () => {
    const open = (title: string) => screen.getByText(title).closest('button')!;
    const setupNotes = () => {
      const notes = ['Atoms', 'Bonds', 'Cells', 'Light'].map((title) => createNote({ title, body: `about ${title}` }));
      clientStorage.setItem(LIBRARY_SORT_KEY, 'az');
      return { notes, ...setup() };
    };
    const bar = () => within(screen.getByRole('toolbar', { name: 'Selected notes' }));

    it('picks with Ctrl or Cmd+click and Shift+click, clears with Escape, and still opens on a plain click', () => {
      const { props } = setupNotes();
      fireEvent.click(open('Atoms'), { ctrlKey: true });
      expect(bar().getByText('1 selected')).toBeTruthy();
      fireEvent.click(open('Cells'), { shiftKey: true });
      expect(bar().getByText('3 selected')).toBeTruthy();
      fireEvent.click(open('Bonds'), { metaKey: true });
      expect(bar().getByText('2 selected')).toBeTruthy();
      expect(props.onOpenNote).not.toHaveBeenCalled();
      fireEvent.keyDown(document.body, { key: 'Escape' });
      expect(screen.queryByRole('toolbar')).toBeNull();
      fireEvent.click(open('Atoms'));
      expect(props.onOpenNote).toHaveBeenCalledTimes(1);
    });

    it('does not reuse a cleared range anchor when starting a new Shift selection', () => {
      setupNotes();
      fireEvent.click(open('Atoms'), { ctrlKey: true });
      fireEvent.keyDown(document.body, { key: 'Escape' });
      expect(screen.queryByRole('toolbar')).toBeNull();
      fireEvent.click(open('Light'), { shiftKey: true });
      expect(bar().getByText('1 selected')).toBeTruthy();
      expect((screen.getByRole('checkbox', { name: 'Select Atoms' }) as HTMLInputElement).checked).toBe(false);
      expect((screen.getByRole('checkbox', { name: 'Select Light' }) as HTMLInputElement).checked).toBe(true);
    });

    it('drags every ticked note with the one under the pointer, and Undo puts them all back', () => {
      const biology = createFolder('Biology')!;
      const { notes, props } = setupNotes();
      fireEvent.click(screen.getByRole('checkbox', { name: 'Select Atoms' }));
      fireEvent.click(screen.getByRole('checkbox', { name: 'Select Cells' }), { shiftKey: true });
      const filed = () => notes.map((note) => noteStore.get(note.id)?.folderId ?? null);
      const dataTransfer = { types: [], setData: vi.fn(), setDragImage: vi.fn() };
      fireEvent.dragStart(screen.getByText('Bonds').closest('li')!, { dataTransfer });
      fireEvent.drop(document.querySelector('.lib-folder')!, { dataTransfer });
      expect(filed()).toEqual([biology.id, biology.id, biology.id, null]);
      expect(toastOf(props).text).toBe('Moved 3 notes to Biology.');
      expect(screen.queryByRole('toolbar')).toBeNull();
      pressUndo(props);
      expect(filed()).toEqual([null, null, null, null]);
    });

    it('drags an unticked note alone', () => {
      const biology = createFolder('Biology')!;
      const { notes } = setupNotes();
      fireEvent.click(screen.getByRole('checkbox', { name: 'Select Atoms' }));
      fireEvent.dragStart(screen.getByText('Light').closest('li')!, { dataTransfer: { types: [], setData: vi.fn() } });
      fireEvent.drop(document.querySelector('.lib-folder')!, { dataTransfer: { types: [] } });
      expect(notes.map((note) => noteStore.get(note.id)?.folderId ?? null)).toEqual([null, null, null, biology.id]);
    });

    it('deletes notes and presentations together, and one Undo brings back all of them', () => {
      const deck = createDeck({ spec: { title: 'Talk', theme: 'cobalt', slides: [{ layout: 'title', title: 'Talk' }] } as never })!;
      const { notes, props } = setupNotes();
      pickMore('Atoms', 'Select Atoms');
      fireEvent.click(bar().getByRole('button', { name: 'Select all' }));
      fireEvent.click(bar().getByRole('button', { name: 'Delete' }));
      expect(noteStore.all()).toHaveLength(0);
      expect(deckStore.get(deck.id)).toBeUndefined();
      expect(toastOf(props).text).toBe('Deleted 5 items.');
      pressUndo(props);
      expect(noteStore.all()).toHaveLength(notes.length);
      expect(deckStore.get(deck.id)?.title).toBe('Talk');
    });
  });

  it('deletes a note from its row and Undo brings it back', () => {
    const note = createNote({ title: 'Sunlight notes', body: 'plants' });
    const { props } = setup({ sets: [makeSet('Rivers')] });
    pickMore('Sunlight notes', 'Delete Sunlight notes');
    expect(noteStore.get(note.id)).toBeUndefined();
    expect(toastOf(props).text).toBe('Deleted Sunlight notes.');
    pressUndo(props);
    expect(noteStore.get(note.id)?.title).toBe('Sunlight notes');
  });

  it('deletes a quiz from its row and Undo brings it back', () => {
    const quiz = createQuiz({
      title: 'Cell quiz',
      questions: [{ prompt: 'Which organelle?', choices: ['Nucleus', 'Mitochondria'], answer: 1, why: '' }]
    })!;
    const { props } = setup({ place: 'study', sets: [makeSet('Rivers')] });
    pickMore('Cell quiz', 'Delete Cell quiz');
    expect(quizStore.get(quiz.id)).toBeUndefined();
    pressUndo(props);
    expect(quizStore.get(quiz.id)?.title).toBe('Cell quiz');
  });

  it('lists a presentation with its slide count, finds and opens it, and deletes it with Undo', () => {
    const slide = (title: string, points: string[] = []) => ({ layout: 'points' as const, title, subtitle: '', points, body: '', quote: '', by: '', big: '', visual: '', notes: '' });
    const deck = createDeck({ spec: { title: 'Cells talk', theme: 'auto', slides: [slide('Cells talk'), slide('Parts', ['Membrane controls entry'])] } })!;
    ['Rivers', 'Atoms', 'Poems'].forEach((title) => createNote({ title, body: 'x' }));
    const { props } = setup();
    const row = screen.getByText('Cells talk').closest('li')!;
    expect(row.textContent).toContain('2 slides');
    expect(screen.getByRole('heading', { name: 'Presentations' })).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Search notes'), { target: { value: 'membrane' } });
    expect(screen.getByText('Cells talk')).toBeTruthy();
    expect(screen.queryByText('Rivers')).toBeNull();
    fireEvent.click(screen.getByText('Cells talk'));
    expect(props.onOpenDeck).toHaveBeenCalledWith(deck.id);
    pickMore('Cells talk', 'Delete Cells talk');
    expect(deckStore.get(deck.id)).toBeUndefined();
    pressUndo(props);
    expect(deckStore.get(deck.id)?.title).toBe('Cells talk');
  });

  it('deleting a presentation sweeps its pictures, and Undo brings them back (#8)', async () => {
    const mediaId = 'deckmedia1';
    clientStorage.setItem(mediaKey(mediaId), JSON.stringify({ v: 1, mime: 'image/png', data: 'AAAA', at: Date.now() }));
    const slide = { layout: 'title' as const, title: 'Cells talk', subtitle: '', points: [], body: `![cell](media:${mediaId})`, quote: '', by: '', big: '', visual: '', notes: '' };
    const deck = createDeck({ spec: { title: 'Cells talk', theme: 'auto', slides: [slide] } })!;
    const { props } = setup({ sets: [] });
    pickMore('Cells talk', 'Delete Cells talk');
    expect(deckStore.get(deck.id)).toBeUndefined();
    // The named-candidate sweep collects the fresh picture at once.
    await waitFor(() => expect(clientStorage.getItem(mediaKey(mediaId))).toBeNull());
    pressUndo(props);
    expect(deckStore.get(deck.id)?.title).toBe('Cells talk');
    expect(clientStorage.getItem(mediaKey(mediaId))).not.toBeNull();
    clientStorage.removeItem(mediaKey(mediaId));
  });

  it('deleting a folder moves its presentations up too', () => {
    const biology = createFolder('Biology')!;
    const deck = createDeck({ spec: { title: 'Cells talk', theme: 'auto', slides: [{ layout: 'title', title: 'Cells talk', subtitle: '', points: [], body: '', quote: '', by: '', big: '', visual: '', notes: '' }] }, folderId: biology.id })!;
    const { props } = setup({ sets: [] });
    fireEvent.click(screen.getByRole('button', { name: 'More actions for Biology' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Delete' }));
    expect(deckStore.get(deck.id)?.folderId).toBeNull();
    pressUndo(props);
    expect(deckStore.get(deck.id)?.folderId).toBe(biology.id);
  });

  it('sets a folder exam from the calendar and its pace from the row of numbers', () => {
    const biology = createFolder('Biology')!;
    setup({ folderId: biology.id, sets: [] });
    const link = screen.getByRole('button', { name: 'Set exam date' });
    fireEvent.click(link);
    const calendar = screen.getByRole('group', { name: 'Folder exam date' });
    fireEvent.click(calendar.querySelector('[aria-current="date"]')!);
    expect(folderStore.get(biology.id)?.examDate).toBe(todayInputValue());
    expect(calendar.isConnected).toBe(false);
    expect(link.textContent).toMatch(/^Exam .* · today$/);
    fireEvent.click(link);
    fireEvent.click(screen.getByRole('radio', { name: '50' }));
    expect(folderStore.get(biology.id)?.examCapacity).toBe(50);
    fireEvent.click(screen.getByRole('button', { name: 'Remove exam' }));
    expect(folderStore.get(biology.id)?.examDate).toBeUndefined();
    expect(document.activeElement).toBe(link);
    act(() => folderStore.change(biology.id, (folder) => ({ ...folder, examDate: '2020-01-01' })));
    fireEvent.click(screen.getByRole('button', { name: 'Exam date passed' }));
    expect(screen.getByText('Exam passed')).toBeTruthy();
    fireEvent.click(link);
    expect(screen.queryByRole('group', { name: 'Folder exam date' })).toBeNull();
  });

  it('removes a folder pace set without an exam date', () => {
    const biology = createFolder('Biology')!;
    setup({ folderId: biology.id, sets: [] });
    fireEvent.click(screen.getByRole('button', { name: 'Set exam date' }));
    fireEvent.click(screen.getByRole('radio', { name: '50' }));
    expect(folderStore.get(biology.id)?.examCapacity).toBe(50);
    fireEvent.click(screen.getByRole('button', { name: 'Remove exam' }));
    expect(folderStore.get(biology.id)?.examCapacity).toBeUndefined();
    expect(screen.getByRole('button', { name: 'Set exam date' })).toBeTruthy();
  });

  it('shows a nested folder plan inherited from its nearest ancestor', () => {
    const biology = createFolder('Biology')!;
    const unit = createFolder('Unit 1', biology.id)!;
    act(() => folderStore.change(biology.id, (folder) => ({ ...folder, examDate: todayInputValue(), examCapacity: 30 })));
    setup({ folderId: unit.id, sets: [] });
    fireEvent.click(screen.getByRole('button', { name: /^Exam .* · today · 30 reviews a day$/ }));
    expect(screen.getByText('From Biology')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Remove exam' })).toBeNull();
  });

  it('overrides a nested folder pace while keeping the inherited date, and removal restores the ancestor plan', () => {
    const biology = createFolder('Biology')!;
    const unit = createFolder('Unit 1', biology.id)!;
    act(() => {
      folderStore.change(biology.id, (folder) => ({ ...folder, examDate: todayInputValue(), examCapacity: 30 }));
      folderStore.change(unit.id, (folder) => ({ ...folder, examCapacity: 50 }));
    });
    setup({ folderId: unit.id, sets: [] });
    fireEvent.click(screen.getByRole('button', { name: /^Exam .* · today · 50 reviews a day$/ }));
    expect(screen.getByText('From Biology')).toBeTruthy();
    expect((screen.getByRole('radio', { name: '50' }) as HTMLInputElement).checked).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Remove exam' }));
    expect(folderStore.get(unit.id)?.examCapacity).toBeUndefined();
    expect(folderStore.get(unit.id)?.examDate).toBeUndefined();
    expect(screen.getByRole('button', { name: /^Exam .* · today · 30 reviews a day$/ })).toBeTruthy();
  });

  it('does not name an ancestor as the source of a nested folder's own passed date', () => {
    const biology = createFolder('Biology')!;
    const unit = createFolder('Unit 1', biology.id)!;
    act(() => {
      folderStore.change(biology.id, (folder) => ({ ...folder, examCapacity: 30 }));
      folderStore.change(unit.id, (folder) => ({ ...folder, examDate: '2020-01-01' }));
    });
    setup({ folderId: unit.id, sets: [] });
    fireEvent.click(screen.getByRole('button', { name: 'Exam date passed' }));
    expect(screen.getByText('Exam passed')).toBeTruthy();
    expect(screen.queryByText('From Biology')).toBeNull();
    expect(screen.getByRole('button', { name: 'Remove exam' })).toBeTruthy();
  });

  it('opens a folder tile and a note card menu with a right-click, where it was pressed', () => {
    const biology = createFolder('Biology')!;
    createNote({ title: 'Leaves', body: 'Green.', folderId: null });
    setup();
    fireEvent.contextMenu(screen.getByRole('button', { name: 'More actions for Biology' }).closest('.lib-folder')!, { clientX: 40, clientY: 60 });
    const menu = document.querySelector<HTMLElement>(`[data-folder-menu="${biology.id}"]`)!;
    expect(menu.style.left).toBe('40px');
    expect(within(menu).getByRole('menuitem', { name: 'Delete' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'More actions for Biology' }));

    const card = screen.getByRole('button', { name: 'More for Leaves' }).closest('li')!;
    expect(fireEvent.contextMenu(card, { clientX: 40, clientY: 60 })).toBe(false);
    expect(screen.getByRole('menu', { name: 'More for Leaves' })).toBeTruthy();
  });

  it('offers Study folder for a folder of photos, with nothing to read above them', () => {
    const biology = createFolder('Biology')!;
    createNote({ title: 'Board', body: '![Board](media:board0001)', folderId: biology.id });
    setup({ folderId: biology.id });
    expect(document.querySelector('.note-card .photo-thumb')).toBeTruthy();
    expect(document.querySelector('.note-card-foot')?.textContent).toContain('Photo');
    expect(screen.getByRole('button', { name: 'Study folder' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Turn into text|Set up AI/ })).toBeNull();
  });

  describe('on a phone', () => {
    beforeEach(() => {
      vi.stubGlobal('matchMedia', (query: string) => ({ matches: query === '(max-width: 640px)', addEventListener: vi.fn(), removeEventListener: vi.fn() }));
    });
    afterEach(() => {
      vi.unstubAllGlobals();
    });

    it('keeps search and sort behind icons, and goes back one folder at a time', () => {
      const biology = createFolder('Biology')!;
      const lab = createFolder('Lab', biology.id)!;
      createNote({ title: 'Rivers', body: 'water', folderId: lab.id });
      createNote({ title: 'Atoms', body: 'matter', folderId: lab.id });
      const { props } = setup({ folderId: lab.id });
      expect(screen.queryByRole('navigation', { name: 'Breadcrumb' })).toBeNull();
      fireEvent.click(screen.getByRole('button', { name: 'Back to Biology' }));
      expect(props.onOpenFolder).toHaveBeenCalledWith(biology.id);

      expect(screen.queryByLabelText('Search notes')).toBeNull();
      fireEvent.click(screen.getByRole('button', { name: 'Search' }));
      const search = screen.getByLabelText('Search notes');
      expect(document.activeElement).toBe(search);
      fireEvent.change(search, { target: { value: 'Atoms' } });
      expect(screen.queryByText('Rivers')).toBeNull();
      // Closing the search shows everything again, never a hidden filter.
      fireEvent.click(screen.getByRole('button', { name: 'Close search' }));
      expect(screen.queryByLabelText('Search notes')).toBeNull();
      expect(screen.getByText('Rivers')).toBeTruthy();

      fireEvent.change(screen.getByLabelText('Sort'), { target: { value: 'az' } });
      expect([...document.querySelectorAll('.note-card-title')].map((title) => title.textContent)).toEqual(['Atoms', 'Rivers']);
      expect(screen.getAllByRole('button', { name: 'Study folder' })).toHaveLength(1);
    });
  });

  it('focuses the folder picker when a row move popover opens', async () => {
    createNote({ title: 'Sunlight notes', body: 'plants' });
    setup({ sets: [makeSet('Rivers')] });
    pickMore('Sunlight notes', 'Move to folder: Sunlight notes');
    await waitFor(() => expect(document.activeElement).toBe(screen.getByLabelText('Folder for Sunlight notes')));
  });

  it('returns focus to the row menu when a row move popover is cancelled or a folder is chosen', async () => {
    const biology = createFolder('Biology')!;
    // Filed in Biology and browsed there, so choosing Biology again keeps the row on screen.
    createNote({ title: 'Sunlight notes', body: 'plants', folderId: biology.id });
    setup({ folderId: biology.id, sets: [makeSet('Rivers')] });
    const moreButton = screen.getByRole('button', { name: 'More for Sunlight notes' });
    pickMore('Sunlight notes', 'Move to folder: Sunlight notes');
    fireEvent.click(await screen.findByRole('button', { name: 'Cancel' }));
    expect(screen.queryByLabelText('Folder for Sunlight notes')).toBeNull();
    expect(document.activeElement).toBe(moreButton);

    pickMore('Sunlight notes', 'Move to folder: Sunlight notes');
    fireEvent.change(await screen.findByLabelText('Folder for Sunlight notes'), { target: { value: biology.id } });
    expect(screen.queryByLabelText('Folder for Sunlight notes')).toBeNull();
    await waitFor(() => expect(document.activeElement).toBe(moreButton));
  });

  it('dismisses a row move popover with Escape, returning focus to the row menu', () => {
    createNote({ title: 'Sunlight notes', body: 'plants' });
    setup({ sets: [makeSet('Rivers')] });
    const moreButton = screen.getByRole('button', { name: 'More for Sunlight notes' });
    pickMore('Sunlight notes', 'Move to folder: Sunlight notes');
    fireEvent.keyDown(screen.getByLabelText('Folder for Sunlight notes'), { key: 'Escape' });
    expect(screen.queryByLabelText('Folder for Sunlight notes')).toBeNull();
    expect(document.activeElement).toBe(moreButton);
  });

  it('a move Undo does not clobber a later move of the same note', () => {
    const biology = createFolder('Biology')!;
    const chemistry = createFolder('Chemistry')!;
    const note = createNote({ title: 'Sunlight notes', body: 'plants' });
    const { props } = setup({ sets: [makeSet('Rivers')] });
    pickMore('Sunlight notes', 'Move to folder: Sunlight notes');
    fireEvent.change(screen.getByLabelText('Folder for Sunlight notes'), { target: { value: biology.id } });
    expect(noteStore.get(note.id)?.folderId).toBe(biology.id);
    // The learner then files it into Chemistry instead.
    act(() => noteStore.change(note.id, (n) => ({ ...n, folderId: chemistry.id })));

    pressUndo(props);
    expect(noteStore.get(note.id)?.folderId).toBe(chemistry.id);
  });

  it('a folder move Undo does not clobber a later move of that folder', () => {
    const biology = createFolder('Biology')!;
    const chemistry = createFolder('Chemistry')!;
    const unit = createFolder('Unit 1', biology.id)!;
    const { props } = setup({ folderId: biology.id, sets: [makeSet('Rivers')] });
    fireEvent.click(screen.getByRole('button', { name: 'More actions for Unit 1' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Move to…' }));
    fireEvent.change(screen.getByLabelText('Move Unit 1 to folder'), { target: { value: '' } });
    expect(folderStore.get(unit.id)?.parentId).toBeNull();
    // The learner then puts Unit 1 under Chemistry instead.
    act(() => folderStore.change(unit.id, (f) => ({ ...f, parentId: chemistry.id })));

    pressUndo(props);
    expect(folderStore.get(unit.id)?.parentId).toBe(chemistry.id);
  });

  it('puts focus on the library heading when a row delete removes the focused button', async () => {
    const rivers = makeSet('Rivers');
    const { props, view } = setup({ place: 'study', sets: [rivers] });
    pickMore('Rivers', 'Delete Rivers');
    // The app removes the row; LibraryPage alone receives the shorter list.
    view.rerender(<LibraryPage {...props} sets={[]} />);
    await waitFor(() => expect(document.activeElement).toBe(document.getElementById('library-heading')));
  });

  it('deletes a set through the lead, keeping its name', () => {
    const rivers = makeSet('Rivers');
    const { props } = setup({ place: 'study', sets: [rivers] });
    pickMore('Rivers', 'Delete Rivers');
    expect(props.onDeleteSets).toHaveBeenCalledWith([rivers.id]);
  });
});

describe('bulk actions', () => {
  it('clears the ticks when the folder, search or tab changes, so bulk actions cannot hit unseen sets', () => {
    const biology = createFolder('Biology')!;
    const chemistry = createFolder('Chemistry')!;
    const rivers = makeSet('Rivers', biology.id);
    const atoms = makeSet('Atoms', chemistry.id);
    const { props, view } = setup({ place: 'study', folderId: biology.id, sets: [rivers, atoms, ...['Salts', 'Acids', 'Bases'].map((title) => makeSet(title, chemistry.id))] });
    fireEvent.click(screen.getByRole('checkbox', { name: 'Select Rivers' }));
    expect(screen.getByText('1 selected')).toBeTruthy();

    // Another folder: the ticked set is not on screen any more.
    view.rerender(<LibraryPage {...props} folderId={chemistry.id} />);
    expect(screen.queryByRole('toolbar', { name: 'Selected sets' })).toBeNull();

    fireEvent.click(screen.getByRole('checkbox', { name: 'Select Atoms' }));
    expect(screen.getByText('1 selected')).toBeTruthy();
    // A search that hides the ticked set clears it too.
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'rivers' } });
    expect(screen.queryByRole('toolbar', { name: 'Selected sets' })).toBeNull();
  });

  it('excludes a ticked set moved out of the open folder from subsequent bulk actions', () => {
    const biology = createFolder('Biology')!;
    const chemistry = createFolder('Chemistry')!;
    const rivers = makeSet('Rivers', biology.id);
    const atoms = makeSet('Atoms', biology.id);
    const { props, view } = setup({ place: 'study', folderId: biology.id, sets: [rivers, atoms] });
    fireEvent.click(screen.getByRole('checkbox', { name: 'Select Rivers' }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'Select Atoms' }));
    pickMore('Rivers', 'Move to folder: Rivers');
    fireEvent.change(screen.getByLabelText('Folder for Rivers'), { target: { value: chemistry.id } });
    expect(props.onMoveSets).toHaveBeenCalledWith([rivers.id], chemistry.id);
    // App updates its set props immediately after a successful row move.
    view.rerender(<LibraryPage {...props} sets={[{ ...rivers, folderId: chemistry.id }, atoms]} />);
    expect(screen.queryByRole('checkbox', { name: 'Select Rivers' })).toBeNull();
    const bar = within(screen.getByRole('toolbar', { name: 'Selected sets' }));
    fireEvent.click(bar.getByRole('button', { name: 'Delete' }));
    expect(props.onDeleteSets).toHaveBeenCalledWith([atoms.id]);
  });

  it('does not silently reselect a set when it returns to the displayed folder', () => {
    const biology = createFolder('Biology')!;
    const chemistry = createFolder('Chemistry')!;
    const rivers = makeSet('Rivers', biology.id);
    const { props, view } = setup({ place: 'study', folderId: biology.id, sets: [rivers] });
    fireEvent.click(screen.getByRole('checkbox', { name: 'Select Rivers' }));
    pickMore('Rivers', 'Move to folder: Rivers');
    fireEvent.change(screen.getByLabelText('Folder for Rivers'), { target: { value: chemistry.id } });
    view.rerender(<LibraryPage {...props} sets={[{ ...rivers, folderId: chemistry.id }]} />);
    expect(screen.queryByRole('toolbar', { name: 'Selected sets' })).toBeNull();
    // A move back into this folder must not restore a stale destructive selection.
    view.rerender(<LibraryPage {...props} sets={[rivers]} />);
    expect(screen.getByRole<HTMLInputElement>('checkbox', { name: 'Select Rivers' }).checked).toBe(false);
  });

  it('ticks sets and offers Merge, Download notes, Move to… and Delete', () => {
    const biology = createFolder('Biology')!;
    const rivers = makeSet('Rivers', null, 2000);
    const atoms = makeSet('Atoms', null, 1000);
    const { props } = setup({ place: 'study', sets: [rivers, atoms] });
    expect(screen.queryByRole('toolbar', { name: 'Selected sets' })).toBeNull();

    fireEvent.click(screen.getByRole('checkbox', { name: 'Select Rivers' }));
    const bar = () => within(screen.getByRole('toolbar', { name: 'Selected sets' }));
    expect(bar().getByText('1 selected')).toBeTruthy();
    expect(bar().queryByRole('button', { name: 'Merge' })).toBeNull();

    fireEvent.click(bar().getByRole('button', { name: 'Select all' }));
    expect(bar().getByText('2 selected')).toBeTruthy();
    fireEvent.click(bar().getByRole('button', { name: 'Merge' }));
    expect(props.onMergeSets).toHaveBeenCalledWith([rivers.id, atoms.id]);
    fireEvent.click(bar().getByRole('button', { name: 'Download notes' }));
    expect(props.onExportSets).toHaveBeenCalledWith([rivers.id, atoms.id]);

    fireEvent.click(bar().getByRole('button', { name: 'Move to…' }));
    fireEvent.change(screen.getByLabelText('Move selected sets to folder'), { target: { value: biology.id } });
    expect(props.onMoveSets).toHaveBeenCalledWith([rivers.id, atoms.id], biology.id);
    expect(screen.queryByRole('toolbar', { name: 'Selected sets' })).toBeNull();

    fireEvent.click(screen.getByRole('checkbox', { name: 'Select Rivers' }));
    fireEvent.click(bar().getByRole('button', { name: 'Delete' }));
    expect(props.onDeleteSets).toHaveBeenCalledWith([rivers.id]);
    expect(screen.queryByRole('toolbar', { name: 'Selected sets' })).toBeNull();
  });

  it('dismisses the bulk move popover with Escape, and when tabbing away', () => {
    setup({ place: 'study', sets: [makeSet('Rivers')] });
    fireEvent.click(screen.getByRole('checkbox', { name: 'Select Rivers' }));
    const bar = within(screen.getByRole('toolbar', { name: 'Selected sets' }));
    const moveButton = bar.getByRole('button', { name: 'Move to…' });
    fireEvent.click(moveButton);
    fireEvent.keyDown(screen.getByLabelText('Move selected sets to folder'), { key: 'Escape' });
    expect(screen.queryByLabelText('Move selected sets to folder')).toBeNull();
    expect(document.activeElement).toBe(moveButton);
    // Tabbing away closes it too, instead of leaving it floating over the page.
    fireEvent.click(moveButton);
    fireEvent.focusOut(screen.getByLabelText('Move selected sets to folder'), { relatedTarget: document.body });
    expect(screen.queryByLabelText('Move selected sets to folder')).toBeNull();
  });

  it('keeps keyboard focus when the bulk bar or its picker closes', async () => {
    const biology = createFolder('Biology')!;
    setup({ place: 'study', sets: [makeSet('Rivers'), makeSet('Lakes')] });
    const tick = () => fireEvent.click(screen.getByRole('checkbox', { name: 'Select Rivers' }));
    const bar = () => within(screen.getByRole('toolbar', { name: 'Selected sets' }));
    const heading = screen.getByRole('heading', { name: 'Sets and quizzes', level: 2 });

    // Cancel returns to the Move button instead of the page body.
    tick();
    const moveButton = bar().getByRole('button', { name: 'Move to…' });
    fireEvent.click(moveButton);
    const cancel = screen.getByRole('button', { name: 'Cancel' });
    cancel.focus();
    fireEvent.click(cancel);
    expect(document.activeElement).toBe(moveButton);

    // Choosing a folder clears the ticks, which unmounts the whole bar.
    fireEvent.click(moveButton);
    const picker = screen.getByLabelText('Move selected sets to folder');
    picker.focus();
    fireEvent.change(picker, { target: { value: biology.id } });
    expect(screen.queryByRole('toolbar', { name: 'Selected sets' })).toBeNull();
    await waitFor(() => expect(document.activeElement).toBe(heading));

    // Clearing the selection unmounts it too.
    fireEvent.click(screen.getByRole('checkbox', { name: 'Select Lakes' }));
    const clear = bar().getByRole('button', { name: 'Clear selection' });
    clear.focus();
    fireEvent.click(clear);
    await waitFor(() => expect(document.activeElement).toBe(heading));
  });

  it('moves ticked sets out of their folder from the bulk picker', () => {
    const biology = createFolder('Biology')!;
    const rivers = makeSet('Rivers', biology.id);
    const { props } = setup({ place: 'study', folderId: biology.id, sets: [rivers] });
    fireEvent.click(screen.getByRole('checkbox', { name: 'Select Rivers' }));
    const bar = within(screen.getByRole('toolbar', { name: 'Selected sets' }));
    fireEvent.click(bar.getByRole('button', { name: 'Move to…' }));
    const picker = screen.getByLabelText('Move selected sets to folder') as HTMLSelectElement;
    // The picker starts on a placeholder, not on "No folder", so choosing the
    // top level is a real change the select can report.
    expect(picker.value).not.toBe('');
    fireEvent.change(picker, { target: { value: '' } });
    expect(props.onMoveSets).toHaveBeenCalledWith([rivers.id], null);
  });

  it('a bulk move Undo does not clobber a later move of one set', () => {
    const biology = createFolder('Biology')!;
    const chemistry = createFolder('Chemistry')!;
    saveRecent([makeSet('Rivers'), makeSet('Atoms')]);
    const [rivers, atoms] = loadRecent();
    const { props } = setup({ place: 'study', sets: [rivers!, atoms!], onMoveSets: persistingMoveSets() });
    fireEvent.click(screen.getByRole('checkbox', { name: 'Select Rivers' }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'Select Atoms' }));
    const bar = within(screen.getByRole('toolbar', { name: 'Selected sets' }));
    fireEvent.click(bar.getByRole('button', { name: 'Move to…' }));
    fireEvent.change(screen.getByLabelText('Move selected sets to folder'), { target: { value: biology.id } });
    expect(loadRecent().every((s) => s.folderId === biology.id)).toBe(true);
    // The learner then files Atoms into Chemistry.
    act(() => saveRecent(loadRecent().map((s) => (s.id === atoms!.id ? { ...s, folderId: chemistry.id } : s))));

    pressUndo(props);
    expect(loadRecent().find((s) => s.id === rivers!.id)?.folderId).toBeUndefined();
    expect(loadRecent().find((s) => s.id === atoms!.id)?.folderId).toBe(chemistry.id);
  });

});

describe('hover peek', () => {
  it('leads to the Study page from a set\'s peek, not into a mode', () => {
    vi.useFakeTimers();
    const rivers = makeSet('Rivers');
    updateStoredProgress(rivers.id, (p) => ({ ...p, cardCount: 4 }));
    const { props } = setup({ place: 'study', sets: [rivers] });
    const anchor = document.querySelector('.hc-anchor')!;
    fireEvent.mouseEnter(anchor);
    act(() => {
      vi.advanceTimersByTime(500);
    });
    const study = within(document.querySelector<HTMLElement>('.hovercard')!).getByRole('button', { name: 'Study' });
    fireEvent.pointerDown(study);
    expect(document.querySelector('.hovercard')).toBeTruthy();
    fireEvent.click(study);
    expect(props.onStudySet).toHaveBeenCalledWith(rivers.id);
  });
});
