// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import DeckPage from '../../src/client/components/DeckPage';
import { resetKept } from '../../src/client/components/visuals/artifacts/kept';
import { readChart } from '../../src/client/deckChart';
import { createBlankDeck, createDeck, deckStore, MAX_DECK_SLIDES, parseDeck } from '../../src/client/decks';
import { resetSaveHealth } from '../../src/client/saveHealth';
import { parseSlides, type SlidesSpec } from '../../src/client/visuals/artifacts/design';
import type { ToastValue } from '../../src/client/components/Toast';

vi.mock('../../src/client/components/FolderPicker', async () => {
  const React = await import('react');
  type P = { value: string | null; onChange: (id: string | null) => void; label?: string };
  return {
    default: ({ value, onChange, label }: P) =>
      React.createElement(
        'select',
        { 'aria-label': label ?? 'Folder', value: value ?? '', onChange: (e: { target: { value: string } }) => onChange(e.target.value || null) },
        React.createElement('option', { value: '' }, 'No folder'),
        React.createElement('option', { value: 'folder01' }, 'Biology')
      )
  };
});

const CELLS = {
  title: 'Cells',
  slides: [
    { title: 'Cells', subtitle: 'The basics' },
    { title: 'Parts', points: ['Nucleus holds DNA', 'Membrane controls entry'], notes: 'Point at the diagram.' }
  ]
};

const specOf = (source: unknown): SlidesSpec => {
  const read = parseSlides(JSON.stringify(source));
  if (!read.ok) throw new Error(read.error);
  return read.value;
};

beforeEach(() => {
  localStorage.clear();
  resetKept();
  resetSaveHealth();
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  resetSaveHealth();
  vi.clearAllMocks();
});

/** Fire the editor's 500ms autosave debounce at once in tests that wait on saved state; every other timer keeps its real delay. */
function fireAutosaveAtOnce() {
  const realSetTimeout = globalThis.setTimeout;
  vi.stubGlobal(
    'setTimeout',
    ((fn: TimerHandler, ms?: number, ...args: unknown[]) =>
      realSetTimeout(fn, ms === 500 ? 0 : ms, ...args)) as typeof setTimeout
  );
}

function renderPage(deckId: string, startEditing = false) {
  const props = { onBack: vi.fn(), onDeleted: vi.fn(), showToast: vi.fn<(t: ToastValue) => void>() };
  render(<DeckPage deckId={deckId} {...props} startEditing={startEditing} />);
  return props;
}

const openEditor = async () => {
  fireEvent.click(screen.getByRole('button', { name: 'Edit slides' }));
  return screen.findByRole('region', { name: 'Slide editor' });
};
const list = () => within(screen.getByRole('listbox', { name: 'Slides' }));
const thumb = (name: string) => list().getByRole('option', { name });
const field = (label: string) => screen.getByLabelText<HTMLTextAreaElement>(label);
const type = (label: string, value: string) => fireEvent.change(field(label), { target: { value } });
const press = (name: string) => fireEvent.click(screen.getByRole('button', { name }));
const titles = (id: string) => deckStore.get(id)?.slides.map((s) => s.title);

describe('deck slide editor', () => {
  it('edits text on the slide, autosaves, and Done returns to the reader', async () => {
    fireAutosaveAtOnce();
    const deck = createDeck({ spec: specOf(CELLS) })!;
    renderPage(deck.id);
    await openEditor();

    fireEvent.click(thumb('Slide 2: Parts'));
    type('Title on slide 2', 'Parts of a cell');
    // Switching slides flushes the pending edit at once.
    fireEvent.click(thumb('Slide 1: Cells'));
    expect(titles(deck.id)).toEqual(['Cells', 'Parts of a cell']);
    fireEvent.click(thumb('Slide 2: Parts of a cell'));
    type('Speaker notes for slide 2', 'Ask what DNA does.');
    await waitFor(() => expect(screen.getByRole('status').textContent).toBe('Saved'), { timeout: 4000 });
    expect(deckStore.get(deck.id)?.slides[1]).toMatchObject({ points: ['Nucleus holds DNA', 'Membrane controls entry'], notes: 'Ask what DNA does.' });

    press('Done');
    expect(await screen.findByRole('button', { name: 'Edit slides' })).toBeTruthy();
    expect(await screen.findByRole('group', { name: 'Slide 1 of 2: Cells' })).toBeTruthy();
  });

  it('edits bullets like a slide tool: Return splits, Backspace joins, a pasted list becomes bullets', async () => {
    const deck = createDeck({ spec: specOf(CELLS) })!;
    renderPage(deck.id);
    await openEditor();
    fireEvent.click(thumb('Slide 2: Parts'));
    const points = () => screen.getAllByLabelText<HTMLTextAreaElement>(/^Point \d on slide 2$/).map((el) => el.value);

    const first = field('Point 1 on slide 2');
    first.setSelectionRange(7, 7);
    fireEvent.keyDown(first, { key: 'Enter' });
    expect(points()).toEqual(['Nucleus', ' holds DNA', 'Membrane controls entry']);
    expect(document.activeElement).toBe(field('Point 2 on slide 2'));

    field('Point 2 on slide 2').setSelectionRange(0, 0);
    fireEvent.keyDown(field('Point 2 on slide 2'), { key: 'Backspace' });
    expect(points()).toEqual(['Nucleus holds DNA', 'Membrane controls entry']);
    expect(field('Point 1 on slide 2').selectionStart).toBe(7);

    const last = field('Point 2 on slide 2');
    last.setSelectionRange(last.value.length, last.value.length);
    fireEvent.paste(last, { clipboardData: { getData: () => '.\n- Ribosomes\n2. Golgi\n' + Array.from({ length: 6 }, (_, i) => `More ${i + 1}`).join('\n') } });
    // Eight is the most a slide holds: the rest joins the last bullet, and no text is lost.
    expect(points()).toEqual(['Nucleus holds DNA', 'Membrane controls entry.', 'Ribosomes', 'Golgi', 'More 1', 'More 2', 'More 3', 'More 4 More 5 More 6']);
  });

  it('rejects a multi-line paste that would silently clip an existing point', async () => {
    const deck = createDeck({ spec: specOf(CELLS) })!;
    renderPage(deck.id);
    await openEditor();
    fireEvent.click(thumb('Slide 2: Parts'));
    const target = field('Point 1 on slide 2');
    target.setSelectionRange(0, 0);
    const paste = (text: string) => fireEvent.paste(target, { clipboardData: { getData: () => text } });
    paste('New point\n' + 'x'.repeat(240));
    expect(screen.getAllByLabelText<HTMLTextAreaElement>(/^Point \d on slide 2$/).map((el) => el.value).join(' ')).toContain('Nucleus holds DNA');
    expect(field('Point 1 on slide 2').value).toBe('Nucleus holds DNA');
    expect(field('Point 2 on slide 2').value).toBe('Membrane controls entry');
    expect(screen.getByRole('alert').textContent).toMatch(/Paste not added/);
    // A smaller paste can be retried without losing the point or its suffix.
    paste('New point\nShort ');
    expect(field('Point 1 on slide 2').value).toBe('New point');
    expect(field('Point 2 on slide 2').value).toBe('ShortNucleus holds DNA');
    expect(screen.queryByRole('alert')).toBeNull();
    press('Done');
    expect(deckStore.get(deck.id)?.slides[1]?.points).toEqual(['New point', 'ShortNucleus holds DNA', 'Membrane controls entry']);
  });

  it('keeps hidden text when the layout switches away and back', async () => {
    const deck = createDeck({ spec: specOf(CELLS) })!;
    renderPage(deck.id);
    await openEditor();
    fireEvent.click(thumb('Slide 2: Parts'));
    const pick = (name: string) => {
      press('Slide layout');
      fireEvent.click(screen.getByRole('menuitemradio', { name }));
    };
    pick('Big number');
    type('Big number on slide 2', '37T');
    pick('Title');
    expect(screen.queryByLabelText('Point 1 on slide 2')).toBeNull();
    pick('Points');
    expect(field('Point 1 on slide 2').value).toBe('Nucleus holds DNA');
    press('Done');
    expect(deckStore.get(deck.id)?.slides[1]).toMatchObject({ layout: 'points', big: '37T', points: ['Nucleus holds DNA', 'Membrane controls entry'] });
  });

  it('adds, moves and deletes slides, with Undo after a delete', async () => {
    fireAutosaveAtOnce();
    const deck = createDeck({ spec: specOf(CELLS) })!;
    const props = renderPage(deck.id);
    await openEditor();

    press('New slide');
    expect(thumb('Slide 2: Empty slide').getAttribute('aria-selected')).toBe('true');
    await waitFor(() => expect(document.activeElement).toBe(field('Title on slide 2')));
    type('Title on slide 2', 'Added');
    press('Move slide earlier');
    await waitFor(() => expect(titles(deck.id)).toEqual(['Added', 'Cells', 'Parts']));
    press('Delete slide');
    await waitFor(() => expect(titles(deck.id)).toEqual(['Cells', 'Parts']));
    const toast = props.showToast.mock.calls.at(-1)![0];
    expect(toast.text).toBe('Slide deleted.');
    act(() => toast.undo?.());
    await waitFor(() => expect(titles(deck.id)).toEqual(['Added', 'Cells', 'Parts']));

    // The toast outlives the editor: after Done it puts the slide back in the saved deck.
    press('Delete slide');
    press('Done');
    expect(titles(deck.id)).toEqual(['Cells', 'Parts']);
    act(() => props.showToast.mock.calls.at(-1)![0].undo?.());
    expect(titles(deck.id)).toEqual(['Added', 'Cells', 'Parts']);
  });

  it('does not restore a deleted slide twice through the history and toast undo', async () => {
    const deck = createDeck({ spec: specOf(CELLS) })!;
    const props = renderPage(deck.id);
    await openEditor();
    press('Delete slide');
    const toast = props.showToast.mock.calls.at(-1)![0];
    expect(toast.text).toBe('Slide deleted.');

    press('Undo');
    expect(list().getAllByRole('option')).toHaveLength(2);
    // A toast can still be visible after the toolbar Undo already restored it.
    act(() => toast.undo?.());
    expect(list().getAllByRole('option')).toHaveLength(2);
    press('Done');
    expect(titles(deck.id)).toEqual(['Cells', 'Parts']);
    // A stale callback must not revive the same deletion after leaving the editor.
    act(() => toast.undo?.());
    expect(titles(deck.id)).toEqual(['Cells', 'Parts']);
  });

  it('can still undo a deletion after undoing an unrelated edit', async () => {
    const deck = createDeck({ spec: specOf(CELLS) })!;
    const props = renderPage(deck.id);
    await openEditor();
    press('Delete slide');
    const toast = props.showToast.mock.calls.at(-1)![0];
    type('Title on slide 1', 'Edited');
    press('Undo');
    expect(list().getAllByRole('option')).toHaveLength(1);
    act(() => toast.undo?.());
    press('Done');
    expect(titles(deck.id)).toEqual(['Cells', 'Parts']);
  });

  it('works the slide list from the keyboard', async () => {
    const deck = createDeck({ spec: specOf(CELLS) })!;
    renderPage(deck.id);
    await openEditor();
    const key = (init: object) => fireEvent.keyDown(list().getByRole('option', { selected: true }), init);
    key({ key: 'ArrowDown' });
    expect(thumb('Slide 2: Parts').getAttribute('aria-selected')).toBe('true');
    key({ key: 'ArrowUp', altKey: true });
    expect(thumb('Slide 1: Parts').getAttribute('aria-selected')).toBe('true');
    key({ key: 'd', metaKey: true });
    key({ key: 'Delete' });
    press('Done');
    expect(titles(deck.id)).toEqual(['Parts', 'Cells']);
  });

  it('moves a slide by dragging it', async () => {
    const deck = createDeck({ spec: specOf({ title: 'D', slides: [{ title: 'A' }, { title: 'B' }, { title: 'C' }] }) })!;
    renderPage(deck.id);
    await openEditor();
    const dataTransfer = { setData: vi.fn(), effectAllowed: '' };
    fireEvent.dragStart(thumb('Slide 1: A'), { dataTransfer });
    // jsdom drags carry no pointer position, which lands before the slide; the browser spec drops after one.
    fireEvent.dragOver(thumb('Slide 3: C'), { dataTransfer });
    fireEvent.drop(thumb('Slide 3: C'), { dataTransfer });
    press('Done');
    expect(titles(deck.id)).toEqual(['B', 'A', 'C']);
  });

  it('undoes and redoes, taking a run of typing as one step', async () => {
    const deck = createDeck({ spec: specOf(CELLS) })!;
    renderPage(deck.id);
    const editor = await openEditor();
    type('Title on slide 1', 'Cells!');
    type('Title on slide 1', 'Cells!!');
    press('Duplicate slide');
    expect(list().getAllByRole('option')).toHaveLength(3);
    press('Undo');
    expect(list().getAllByRole('option')).toHaveLength(2);
    fireEvent.keyDown(editor, { key: 'z', metaKey: true });
    expect(field('Title on slide 1').value).toBe('Cells');
    fireEvent.keyDown(editor, { key: 'z', metaKey: true, shiftKey: true });
    expect(field('Title on slide 1').value).toBe('Cells!!');
    press('Redo');
    press('Done');
    expect(titles(deck.id)).toEqual(['Cells!!', 'Cells!!', 'Parts']);
  });

  it('adds a chart and edits it as a table', async () => {
    const deck = createDeck({ spec: specOf(CELLS) })!;
    renderPage(deck.id);
    await openEditor();
    fireEvent.click(thumb('Slide 2: Parts'));
    press('Slide layout');
    fireEvent.click(screen.getByRole('menuitemradio', { name: 'Points and visual' }));
    press('Add a chart');
    type('Label 1', 'Skin');
    type('Number 1', '1.');
    // Still being typed: the cell shows what was typed, not the number so far.
    expect(field('Number 1').value).toBe('1.');
    type('Number 1', '1.5');
    press('Pie');
    press('Remove row 3');
    press('Done');
    expect(readChart(deckStore.get(deck.id)!.slides[1]!.visual)).toMatchObject({ type: 'pie', rows: [{ label: 'Skin', value: '1.5' }, { label: 'B', value: '7' }] });
  });

  it('presents from the slide being edited and comes back to the slide shown last', async () => {
    const deck = createDeck({ spec: specOf(CELLS) })!;
    renderPage(deck.id);
    await openEditor();
    press('Present');
    expect(screen.getByRole('dialog', { name: 'Presenting Cells' })).toBeTruthy();
    fireEvent.keyDown(document.activeElement!, { key: 'ArrowRight' });
    press('Exit');
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(thumb('Slide 2: Parts').getAttribute('aria-selected')).toBe('true');
  });

  it('refuses to delete the last slide and to add past the limit', async () => {
    const one = createBlankDeck()!;
    renderPage(one.id, true);
    await screen.findByRole('region', { name: 'Slide editor' });
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Delete slide' }).disabled).toBe(true);
    cleanup();

    const full = createDeck({ spec: specOf({ title: 'Full', slides: Array.from({ length: MAX_DECK_SLIDES }, (_, i) => ({ title: `S${i + 1}` })) }) })!;
    renderPage(full.id, true);
    await screen.findByRole('region', { name: 'Slide editor' });
    for (const name of ['New slide', 'New slide with a layout', 'Duplicate slide']) expect(screen.getByRole<HTMLButtonElement>('button', { name }).disabled).toBe(true);
    expect(screen.getByText(`This presentation has ${MAX_DECK_SLIDES} slides, the most it can hold.`)).toBeTruthy();
  });

  it('names a new deck after its first slide until the learner names it', async () => {
    fireAutosaveAtOnce();
    const deck = createBlankDeck()!;
    renderPage(deck.id, true);
    await screen.findByRole('region', { name: 'Slide editor' });
    type('Title on slide 1', 'Plants');
    await waitFor(() => expect(field('Presentation title').value).toBe('Plants'));
    type('Title on slide 1', 'Plant cells');
    await waitFor(() => expect(field('Presentation title').value).toBe('Plant cells'));
    type('Presentation title', 'Biology talk');
    fireEvent.blur(field('Presentation title'));
    type('Title on slide 1', 'Welcome');
    press('Done');
    expect(deckStore.get(deck.id)).toMatchObject({ title: 'Biology talk', slides: [{ title: 'Welcome' }] });
  });

  it('never loses a presentation whose only slide was emptied', async () => {
    const deck = createBlankDeck()!;
    renderPage(deck.id, true);
    await screen.findByRole('region', { name: 'Slide editor' });
    fireEvent.change(screen.getByLabelText('Title on slide 1'), { target: { value: '' } });
    cleanup();
    // What a reload reads: the stored rows, through the store's own parser.
    const [row] = JSON.parse(localStorage.getItem(deckStore.key)!) as unknown[];
    expect(parseDeck(row)?.slides).toHaveLength(1);
  });

  it('shows in the slide list what the reader will show, not a layout it would drop', async () => {
    const deck = createDeck({ spec: specOf(CELLS) })!;
    renderPage(deck.id);
    await openEditor();
    fireEvent.click(thumb('Slide 2: Parts'));
    press('Slide layout');
    fireEvent.click(screen.getByRole('menuitemradio', { name: 'Quote' }));
    // No quote yet: the finished slide keeps its points, and so does the thumbnail.
    expect(thumb('Slide 2: Parts').textContent).toContain('Nucleus holds DNA');
  });

  it('stops saving when the deck changes elsewhere, and lets the learner choose', async () => {
    const deck = createDeck({ spec: specOf(CELLS) })!;
    renderPage(deck.id);
    await openEditor();
    fireEvent.change(screen.getByLabelText('Title on slide 1'), { target: { value: 'My edit' } });

    act(() => {
      deckStore.change(deck.id, (d) => ({
        ...d,
        slides: d.slides.map((s, i) => (i === 0 ? { ...s, title: 'Elsewhere' } : s)),
        updatedAt: Date.now() + 1000
      }));
    });
    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(screen.getByRole('alert').textContent).toMatch(/changed in another tab/);
    // Not silently overwritten: the stored title is still the other tab's.
    expect(deckStore.get(deck.id)?.slides[0]?.title).toBe('Elsewhere');
    expect((screen.getByLabelText('Title on slide 1') as HTMLInputElement).value).toBe('My edit');

    fireEvent.click(screen.getByRole('button', { name: 'Keep my edits' }));
    await waitFor(() => expect(deckStore.get(deck.id)?.slides[0]?.title).toBe('My edit'));
  });

  it('can load the changed version instead of keeping its own edits', async () => {
    const deck = createDeck({ spec: specOf(CELLS) })!;
    renderPage(deck.id);
    await openEditor();
    fireEvent.change(screen.getByLabelText('Title on slide 1'), { target: { value: 'My edit' } });
    act(() => {
      deckStore.change(deck.id, (d) => ({
        ...d,
        slides: d.slides.map((s, i) => (i === 0 ? { ...s, title: 'Elsewhere' } : s)),
        updatedAt: Date.now() + 1000
      }));
    });
    fireEvent.click(await screen.findByRole('button', { name: 'Load the changed version' }));
    expect((screen.getByLabelText('Title on slide 1') as HTMLInputElement).value).toBe('Elsewhere');
    expect(deckStore.get(deck.id)?.slides[0]?.title).toBe('Elsewhere');
  });

  it('says the work is not saved when storage refuses the write, and keeps the text', async () => {
    const deck = createDeck({ spec: specOf(CELLS) })!;
    renderPage(deck.id);
    await openEditor();
    const title = screen.getByLabelText('Title on slide 1') as HTMLInputElement;
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('full', 'QuotaExceededError');
    });
    fireEvent.change(title, { target: { value: 'Unsaved title' } });
    // The debounced autosave runs, storage refuses it, and the editor says so
    // while keeping the typed text on screen.
    await waitFor(() => expect(screen.getByRole('status').textContent).toMatch(/storage may be full/), { timeout: 4000 });
    expect(title.value).toBe('Unsaved title');
  });
});
