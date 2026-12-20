// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import FolderPicker from '../../src/client/components/FolderPicker';
import LibraryPage, { type LibraryPageProps } from '../../src/client/components/LibraryPage';
import * as folders from '../../src/client/folders';
import { createFolder, folderStore } from '../../src/client/folders';
import { LIBRARY_SORT_KEY } from '../../src/client/librarySort';
import { createNote, noteStore, noteTitle } from '../../src/client/notes';
import { today } from '../../src/client/progress';
import { createQuiz, quizStore, recordQuizOutcomes } from '../../src/client/quizzes';
import { createDeck, deckStore } from '../../src/client/decks';
import { loadRecent, recentIdFor, saveRecent, type RecentQuiz } from '../../src/client/recent';
import { resetSaveHealth } from '../../src/client/saveHealth';
import { updateStoredProgress } from '../../src/client/studyStore';
import { clientStorage } from '../../src/client/clientStorage';
import { mediaKey } from '../../src/client/media';
import type { ToastValue } from '../../src/client/components/Toast';
import { zipSync } from 'fflate';
import { pickMore } from './moreMenu';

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
    folderId: null,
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

describe('library page', () => {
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
    expect(screen.getByText('Rivers')).toBeTruthy();
    const card = document.querySelector('.lib-folder')!;
    expect(card.textContent).not.toContain('Rivers');
    fireEvent.click(screen.getByRole('button', { name: 'Biology' }));
    expect(props.onOpenFolder).toHaveBeenCalledWith(biology.id);
    expect(screen.queryByRole('navigation', { name: 'Breadcrumb' })).toBeNull();
    // Filing the note gives the card its count.
    act(() => noteStore.change(note.id, (n) => ({ ...n, folderId: biology.id })));
    expect(within(card as HTMLElement).getByText('1 item')).toBeTruthy();
  });

  it('breadcrumbs into a folder and lists only what is in it', () => {
    const biology = createFolder('Biology')!;
    const unit = createFolder('Unit 1', biology.id)!;
    const inside = makeSet('Inside set', biology.id);
    const top = makeSet('Top set');
    const { props } = setup({ folderId: biology.id, sets: [inside, top] });
    const crumbs = screen.getByRole('navigation', { name: 'Breadcrumb' });
    expect(crumbs.textContent).toContain('Library');
    expect(within(crumbs).getByText('Biology')).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Biology' })).toBeTruthy();
    expect(screen.getByText('Inside set')).toBeTruthy();
    expect(screen.queryByText('Top set')).toBeNull();
    expect(screen.getByRole('button', { name: 'Unit 1' })).toBeTruthy();
    fireEvent.click(within(crumbs).getByRole('button', { name: 'Library' }));
    expect(props.onOpenFolder).toHaveBeenCalledWith(null);
    void unit;
  });

  it('searches set notes, note text, quiz titles and folder names everywhere', () => {
    const biology = createFolder('Biology')!;
    const note = createNote({ title: 'Sunlight notes', body: 'Plants convert sunlight', folderId: biology.id });
    const quiz = createQuiz({
      title: 'Cell quiz',
      questions: [{ prompt: 'Which organelle?', choices: ['Nucleus', 'Mitochondria'], answer: 1, why: '' }]
    })!;
    const rivers = makeSet('Rivers');
    const atoms = makeSet('Atoms');
    const poems = makeSet('Poems');
    setup({ sets: [rivers, atoms, poems] });
    const search = screen.getByLabelText('Search library');

    fireEvent.change(search, { target: { value: 'sunlight' } });
    const row = screen.getByText('Sunlight notes').closest('li')!;
    expect(row.textContent).toContain('Biology');
    expect(screen.queryByText('Rivers')).toBeNull();

    fireEvent.change(search, { target: { value: 'cell quiz' } });
    expect(screen.getByText('Cell quiz')).toBeTruthy();

    fireEvent.change(search, { target: { value: 'Biology' } });
    expect(screen.getByRole('button', { name: 'Biology' })).toBeTruthy();
    expect(screen.queryByText('Sunlight notes')).toBeNull();

    fireEvent.change(search, { target: { value: 'other things' } });
    expect(screen.getAllByText(/^(Rivers|Atoms|Poems)$/).length).toBeGreaterThan(0);

    fireEvent.change(search, { target: { value: 'zzz' } });
    expect(screen.getByText(/Nothing matches “zzz”/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Clear search' }));
    expect(screen.getByText('Rivers')).toBeTruthy();
    void note;
    void quiz;
  });

  it('batches folders and items in search and only selects shown sets', () => {
    createFolder('Course folder A');
    createFolder('Course folder B');
    const sets = Array.from({ length: 65 }, (_, i) => makeSet(`Course ${String(i).padStart(3, '0')}`, null, i));
    setup({ sets });
    const search = screen.getByRole('searchbox', { name: 'Search library' });
    fireEvent.change(search, { target: { value: 'Course' } });

    expect(screen.getByText(/Showing 50 of 67 matches/)).toBeTruthy();
    expect(screen.getAllByRole('checkbox', { name: /^Select Course/ })).toHaveLength(48);
    fireEvent.click(screen.getByRole('checkbox', { name: 'Select Course 064' }));
    fireEvent.click(screen.getByRole('button', { name: 'Select shown' }));
    expect(screen.getByText('48 selected')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Show 17 more' }));
    expect(screen.getAllByRole('checkbox', { name: /^Select Course/ })).toHaveLength(65);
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
      const search = screen.getByLabelText('Search library');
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
    const rivers = makeSet('Rivers');
    createNote({ title: 'River notes', body: 'about rivers flowing' });
    createNote({ title: 'Other one', body: 'unrelated text' });
    createNote({ title: 'Other two', body: 'more text' });
    createNote({ title: 'Other three', body: 'even more text' });
    setup({ sets: [rivers] });
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'river' } });
    expect(screen.getByText('2 of 5')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /Notes/ }));
    expect(screen.getByText('1 of 4')).toBeTruthy();
  });

  it('finds accented titles and notes without the accents, across line breaks', () => {
    createNote({ title: 'Café notes', body: 'The Żubr\nsurvey results' });
    createFolder('Café');
    setup({ sets: [makeSet('Rivers'), makeSet('Atoms'), makeSet('Poems'), makeSet('Rocks')] });
    const search = screen.getByLabelText('Search library');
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
    setup({ sets: [makeSet('Rivers'), makeSet('Atoms'), makeSet('Poems')] });
    fireEvent.change(screen.getByLabelText('Search library'), { target: { value: 'organelle' } });
    expect(screen.getByText('Cell quiz')).toBeTruthy();
    expect(screen.queryByText('Rivers')).toBeNull();
  });

  it('filters by type only when more than one type is around', () => {
    const note = createNote({ title: 'Sunlight notes', body: 'plants' });
    const quiz = createQuiz({
      title: 'Cell quiz',
      questions: [{ prompt: 'Which organelle?', choices: ['Nucleus', 'Mitochondria'], answer: 1, why: '' }]
    })!;
    setup({ sets: [makeSet('Rivers')] });
    const tabs = screen.getByRole('group', { name: 'Filter by type' });
    // Each chip carries its count for this folder.
    expect(within(tabs).getByRole('button', { name: /All 3/ })).toBeTruthy();
    expect(within(tabs).getByRole('button', { name: /Notes 1/ })).toBeTruthy();
    expect(within(tabs).getByRole('button', { name: /Study sets 1/ })).toBeTruthy();
    expect(within(tabs).getByRole('button', { name: /Quizzes 1/ })).toBeTruthy();
    fireEvent.click(within(tabs).getByRole('button', { name: /Notes/ }));
    expect(screen.getByText('Sunlight notes')).toBeTruthy();
    expect(screen.queryByText('Rivers')).toBeNull();
    fireEvent.click(within(tabs).getByRole('button', { name: /Quizzes/ }));
    expect(screen.getByText('Cell quiz')).toBeTruthy();
    fireEvent.click(within(tabs).getByRole('button', { name: /^All/ }));
    expect(screen.getByText('Rivers')).toBeTruthy();
    void note;
    void quiz;
  });

  it('remembers the type filter on this device', () => {
    createNote({ title: 'Sunlight notes', body: 'plants' });
    const { props, view } = setup({ sets: [makeSet('Rivers')] });
    const tabs = screen.getByRole('group', { name: 'Filter by type' });
    fireEvent.click(within(tabs).getByRole('button', { name: /Notes/ }));
    expect(localStorage.getItem('blanklearn:library-filter')).toBe('note');
    // A fresh library visit starts on the remembered filter.
    view.unmount();
    setup({ sets: [makeSet('Rivers')] });
    const tabsAgain = screen.getByRole('group', { name: 'Filter by type' });
    expect(within(tabsAgain).getByRole('button', { name: /Notes/ })).toHaveProperty('ariaPressed', 'true');
    expect(screen.getByText('Sunlight notes')).toBeTruthy();
    expect(screen.queryByText('Rivers')).toBeNull();
    void props;
  });

  it('shows a search match of another type instead of saying nothing matches', () => {
    createNote({ title: 'Sunlight notes', body: 'plants' });
    setup({ sets: [makeSet('Rivers'), makeSet('Atoms'), makeSet('Poems'), makeSet('Rocks')] });
    const tabs = screen.getByRole('group', { name: 'Filter by type' });
    fireEvent.click(within(tabs).getByRole('button', { name: /Notes/ }));
    fireEvent.change(screen.getByLabelText('Search library'), { target: { value: 'Rivers' } });
    expect(screen.getByText('Rivers')).toBeTruthy();
    expect(screen.queryByText(/Nothing matches/)).toBeNull();
  });

  it('falls back to every type in a folder that has none of the filtered type', () => {
    const biology = createFolder('Biology')!;
    const chemistry = createFolder('Chemistry')!;
    createNote({ title: 'Sunlight notes', body: 'plants', folderId: biology.id });
    const rivers = makeSet('Rivers', biology.id);
    const atoms = makeSet('Atoms', chemistry.id);
    const { props, view } = setup({ folderId: biology.id, sets: [rivers, atoms] });
    const tabs = screen.getByRole('group', { name: 'Filter by type' });
    fireEvent.click(within(tabs).getByRole('button', { name: /Notes/ }));
    expect(screen.getByText('Sunlight notes')).toBeTruthy();
    view.rerender(<LibraryPage {...props} folderId={chemistry.id} sets={[rivers, atoms]} />);
    expect(screen.getByText('Atoms')).toBeTruthy();
    expect(screen.queryByText('Nothing here yet')).toBeNull();
  });

  it('offers search when folders are there to search, even with one item', () => {
    createFolder('Biology');
    setup({ sets: [makeSet('Rivers')] });
    fireEvent.change(screen.getByLabelText('Search library'), { target: { value: 'bio' } });
    expect(screen.getByRole('button', { name: 'Biology' })).toBeTruthy();
    expect(screen.queryByText('Rivers')).toBeNull();
  });

  it('leaves for the library when the folder in the address is gone', () => {
    const { props } = setup({ folderId: 'zzzzzzzzzz', sets: [makeSet('Rivers')] });
    expect(props.onOpenFolder).toHaveBeenCalledWith(null);
  });

  it('hides the type filter when only one type is around', () => {
    setup({ sets: [makeSet('Rivers'), makeSet('Atoms')] });
    expect(screen.queryByRole('group', { name: 'Filter by type' })).toBeNull();
  });

  it('opens a set', () => {
    const rivers = makeSet('Rivers');
    const { props } = setup({ sets: [rivers] });
    const row = screen.getByText('Rivers').closest('li')!;
    expect(row.textContent).toContain('Open');
    fireEvent.click(screen.getByText('Rivers'));
    expect(props.onOpenSet).toHaveBeenCalledWith(rivers.id);
  });

  it('sorts A–Z and remembers the choice', () => {
    const beta = makeSet('Beta', null, 2000);
    const alpha = makeSet('Alpha', null, 1000);
    setup({ sets: [beta, alpha] });
    const order = () => screen.getAllByRole('checkbox', { name: /^Select / }).map((b) => b.getAttribute('aria-label'));
    expect(order()).toEqual(['Select Beta', 'Select Alpha']);
    fireEvent.change(screen.getByLabelText('Sort'), { target: { value: 'az' } });
    expect(order()).toEqual(['Select Alpha', 'Select Beta']);
    expect(localStorage.getItem(LIBRARY_SORT_KEY)).toBe('az');
  });

  it('counts due missed quiz questions in the summary and on the quiz row, and leaves reviewing to Study (#281)', () => {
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
    setup({ sets: [rivers] });
    // One due card plus one due quiz question.
    expect(screen.getByText(/2 due today/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: /^Review/ })).toBeNull();
    expect(screen.getAllByText(/1 due/).length).toBeGreaterThan(0);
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
    for (const swatch of within(folderMenu).getAllByRole('button', { name: /^Colour / })) expect(swatch.tabIndex).toBe(-1);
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
    fireEvent.change(screen.getByLabelText('Search library'), { target: { value: 'Notes' } });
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
    const { props, view } = setup({ sets: [makeSet('Rivers')] });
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
    const { props, view } = setup({ folderId: biology.id, sets: [makeSet('Rivers', biology.id)] });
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
    await waitFor(() => expect(props.showToast).toHaveBeenCalledWith({ text: 'Imported 2 notes.' }));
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
    fireEvent.click(screen.getByRole('button', { name: 'Colour mint' }));
    expect(folderStore.get(biology.id)?.color).toBe('mint');
    expect(document.querySelector('.lib-folder')?.className).toContain('c-mint');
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
    // Note, quiz, set and the sub-folder.
    expect(screen.getByText('4 items')).toBeTruthy();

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
    pickMore('Sunlight notes', 'Move Sunlight notes to folder');
    fireEvent.change(screen.getByLabelText('Folder for Sunlight notes'), { target: { value: biology.id } });
    expect(noteStore.get(note.id)?.folderId).toBe(biology.id);
    expect(screen.queryByText('Sunlight notes')).toBeNull();
  });

  it('moves a set with its Move control through the lead', () => {
    const biology = createFolder('Biology')!;
    const rivers = makeSet('Rivers');
    const { props } = setup({ sets: [rivers] });
    pickMore('Rivers', 'Move Rivers to folder');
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
    const { props } = setup({ sets: [makeSet('Rivers')] });
    pickMore('Cell quiz', 'Delete Cell quiz');
    expect(quizStore.get(quiz.id)).toBeUndefined();
    pressUndo(props);
    expect(quizStore.get(quiz.id)?.title).toBe('Cell quiz');
  });

  it('lists a presentation with its slide count, filters, finds and opens it, and deletes it with Undo', () => {
    const slide = (title: string, points: string[] = []) => ({ layout: 'points' as const, title, subtitle: '', points, body: '', quote: '', by: '', big: '', visual: '', notes: '' });
    const deck = createDeck({ spec: { title: 'Cells talk', theme: 'auto', slides: [slide('Cells talk'), slide('Parts', ['Membrane controls entry'])] } })!;
    const { props } = setup({ sets: [makeSet('Rivers'), makeSet('Atoms'), makeSet('Poems')] });
    const row = screen.getByText('Cells talk').closest('li')!;
    expect(row.textContent).toContain('2 slides');
    const tabs = screen.getByRole('group', { name: 'Filter by type' });
    fireEvent.click(within(tabs).getByRole('button', { name: /Presentations/ }));
    expect(screen.queryByText('Rivers')).toBeNull();
    fireEvent.click(within(tabs).getByRole('button', { name: /^All/ }));
    fireEvent.change(screen.getByLabelText('Search library'), { target: { value: 'membrane' } });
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

  it('lets the reviews-per-day field be cleared and retyped while focused', () => {
    const biology = createFolder('Biology')!;
    setup({ folderId: biology.id, sets: [] });
    fireEvent.click(screen.getByRole('button', { name: 'Set exam date' }));
    const input = screen.getByLabelText('Reviews/day') as HTMLInputElement;
    expect(input.value).toBe('20');
    fireEvent.focus(input);
    fireEvent.change(input, { target: { value: '' } });
    expect(input.value).toBe('');
    fireEvent.change(input, { target: { value: '5' } });
    expect(input.value).toBe('5');
    expect(folderStore.get(biology.id)?.examCapacity).toBe(5);
    // Put away, the link says what was set.
    fireEvent.click(screen.getByRole('button', { name: '5 reviews a day' }));
    expect(screen.queryByLabelText('Reviews/day')).toBeNull();
    act(() => folderStore.change(biology.id, (folder) => ({ ...folder, examDate: '2020-01-01' })));
    expect(screen.getByRole('button', { name: 'Exam date passed' })).toBeTruthy();
  });

  it('offers Study folder for a folder of photos, with nothing to read above them', () => {
    const biology = createFolder('Biology')!;
    createNote({ title: 'Board', body: '![Board](media:board0001)', folderId: biology.id });
    setup({ folderId: biology.id });
    expect(screen.getByText('1 photo')).toBeTruthy();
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

      expect(screen.queryByLabelText('Search library')).toBeNull();
      fireEvent.click(screen.getByRole('button', { name: 'Search' }));
      const search = screen.getByLabelText('Search library');
      expect(document.activeElement).toBe(search);
      fireEvent.change(search, { target: { value: 'Atoms' } });
      expect(screen.queryByText('Rivers')).toBeNull();
      // Closing the search shows everything again, never a hidden filter.
      fireEvent.click(screen.getByRole('button', { name: 'Close search' }));
      expect(screen.queryByLabelText('Search library')).toBeNull();
      expect(screen.getByText('Rivers')).toBeTruthy();

      fireEvent.change(screen.getByLabelText('Sort'), { target: { value: 'az' } });
      expect([...document.querySelectorAll('.item-list .lead-title')].map((title) => title.textContent)).toEqual(['Atoms', 'Rivers']);
      expect(screen.getAllByRole('button', { name: 'Study folder' })).toHaveLength(1);
    });
  });

  it('focuses the folder picker when a row move popover opens', async () => {
    createNote({ title: 'Sunlight notes', body: 'plants' });
    setup({ sets: [makeSet('Rivers')] });
    pickMore('Sunlight notes', 'Move Sunlight notes to folder');
    await waitFor(() => expect(document.activeElement).toBe(screen.getByLabelText('Folder for Sunlight notes')));
  });

  it('returns focus to the row menu when a row move popover is cancelled or a folder is chosen', async () => {
    const biology = createFolder('Biology')!;
    // Filed in Biology and browsed there, so choosing Biology again keeps the row on screen.
    createNote({ title: 'Sunlight notes', body: 'plants', folderId: biology.id });
    setup({ folderId: biology.id, sets: [makeSet('Rivers')] });
    const moreButton = screen.getByRole('button', { name: 'More for Sunlight notes' });
    pickMore('Sunlight notes', 'Move Sunlight notes to folder');
    fireEvent.click(await screen.findByRole('button', { name: 'Cancel' }));
    expect(screen.queryByLabelText('Folder for Sunlight notes')).toBeNull();
    expect(document.activeElement).toBe(moreButton);

    pickMore('Sunlight notes', 'Move Sunlight notes to folder');
    fireEvent.change(await screen.findByLabelText('Folder for Sunlight notes'), { target: { value: biology.id } });
    expect(screen.queryByLabelText('Folder for Sunlight notes')).toBeNull();
    await waitFor(() => expect(document.activeElement).toBe(moreButton));
  });

  it('dismisses a row move popover with Escape, returning focus to the row menu', () => {
    createNote({ title: 'Sunlight notes', body: 'plants' });
    setup({ sets: [makeSet('Rivers')] });
    const moreButton = screen.getByRole('button', { name: 'More for Sunlight notes' });
    pickMore('Sunlight notes', 'Move Sunlight notes to folder');
    fireEvent.keyDown(screen.getByLabelText('Folder for Sunlight notes'), { key: 'Escape' });
    expect(screen.queryByLabelText('Folder for Sunlight notes')).toBeNull();
    expect(document.activeElement).toBe(moreButton);
  });

  it('a move Undo does not clobber a later move of the same note', () => {
    const biology = createFolder('Biology')!;
    const chemistry = createFolder('Chemistry')!;
    const note = createNote({ title: 'Sunlight notes', body: 'plants' });
    const { props } = setup({ sets: [makeSet('Rivers')] });
    pickMore('Sunlight notes', 'Move Sunlight notes to folder');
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
    const { props, view } = setup({ sets: [rivers] });
    pickMore('Rivers', 'Delete Rivers');
    // The app removes the row; LibraryPage alone receives the shorter list.
    view.rerender(<LibraryPage {...props} sets={[]} />);
    await waitFor(() => expect(document.activeElement).toBe(document.getElementById('library-heading')));
  });

  it('deletes a set through the lead, keeping its name', () => {
    const rivers = makeSet('Rivers');
    const { props } = setup({ sets: [rivers] });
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
    const { props, view } = setup({ folderId: biology.id, sets: [rivers, atoms] });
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

  it('ticks sets and offers Merge, Download notes, Move to… and Delete', () => {
    const biology = createFolder('Biology')!;
    const rivers = makeSet('Rivers', null, 2000);
    const atoms = makeSet('Atoms', null, 1000);
    const { props } = setup({ sets: [rivers, atoms] });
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
    setup({ sets: [makeSet('Rivers')] });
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
    setup({ sets: [makeSet('Rivers'), makeSet('Lakes')] });
    const tick = () => fireEvent.click(screen.getByRole('checkbox', { name: 'Select Rivers' }));
    const bar = () => within(screen.getByRole('toolbar', { name: 'Selected sets' }));
    const heading = screen.getByRole('heading', { name: /library/i, level: 2 });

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

  it('moves ticked sets back to the Library from the bulk picker', () => {
    const biology = createFolder('Biology')!;
    const rivers = makeSet('Rivers', biology.id);
    const { props } = setup({ folderId: biology.id, sets: [rivers] });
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
    const { props } = setup({ sets: [rivers!, atoms!], onMoveSets: persistingMoveSets() });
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

  it('a drag move Undo does not clobber a later move of one ticked set', () => {
    const biology = createFolder('Biology')!;
    const chemistry = createFolder('Chemistry')!;
    saveRecent([makeSet('Rivers'), makeSet('Atoms')]);
    const [rivers, atoms] = loadRecent();
    const { props } = setup({ sets: [rivers!, atoms!], onMoveSets: persistingMoveSets() });
    fireEvent.click(screen.getByRole('checkbox', { name: 'Select Rivers' }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'Select Atoms' }));
    const row = screen.getByText('Rivers').closest('li')!;
    fireEvent.dragStart(row, { dataTransfer: { setData: vi.fn(), getData: vi.fn(() => '') } });
    const card = screen.getByRole('button', { name: 'Biology' }).closest('.lib-folder')!;
    fireEvent.drop(card, { dataTransfer: { getData: vi.fn(() => ''), setData: vi.fn() } });
    expect(loadRecent().every((s) => s.folderId === biology.id)).toBe(true);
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
    const { props } = setup({ sets: [rivers] });
    const anchor = document.querySelector('.hc-anchor')!;
    fireEvent.mouseEnter(anchor);
    act(() => {
      vi.advanceTimersByTime(500);
    });
    fireEvent.click(screen.getByRole('button', { name: 'Study' }));
    expect(props.onStudySet).toHaveBeenCalledWith(rivers.id);
  });
});
