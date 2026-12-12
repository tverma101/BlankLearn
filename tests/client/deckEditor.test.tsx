// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import DeckPage from '../../src/client/components/DeckPage';
import { resetKept } from '../../src/client/components/visuals/artifacts/kept';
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

function renderPage(deckId: string, startEditing = false) {
  const props = { onBack: vi.fn(), onDeleted: vi.fn(), showToast: vi.fn<(t: ToastValue) => void>() };
  render(<DeckPage deckId={deckId} {...props} startEditing={startEditing} />);
  return props;
}

const openEditor = async () => {
  fireEvent.click(screen.getByRole('button', { name: 'Edit slides' }));
  return screen.findByRole('heading', { name: 'Edit slides' });
};

describe('deck slide editor', () => {
  it('edits a slide, autosaves, and Done returns to the reader', async () => {
    const deck = createDeck({ spec: specOf(CELLS) })!;
    renderPage(deck.id);
    await openEditor();

    fireEvent.click(screen.getByRole('button', { name: 'Slide 2: Parts' }));
    fireEvent.change(screen.getByLabelText('Title for slide 2'), { target: { value: 'Parts of a cell' } });
    // Switching slides flushes the pending edit at once.
    fireEvent.click(screen.getByRole('button', { name: 'Slide 1: Cells' }));
    expect(deckStore.get(deck.id)?.slides[1]?.title).toBe('Parts of a cell');
    fireEvent.click(screen.getByRole('button', { name: 'Slide 2: Parts of a cell' }));

    fireEvent.change(screen.getByLabelText('Points for slide 2'), {
      target: { value: 'Nucleus holds DNA\nMembrane controls entry\nRibosomes make protein' }
    });
    fireEvent.change(screen.getByLabelText('Speaker notes for slide 2'), { target: { value: 'Ask what DNA does.' } });
    await waitFor(() => expect(screen.getByRole('status').textContent).toBe('Saved'), { timeout: 4000 });
    expect(deckStore.get(deck.id)?.slides[1]).toMatchObject({
      title: 'Parts of a cell',
      points: ['Nucleus holds DNA', 'Membrane controls entry', 'Ribosomes make protein'],
      notes: 'Ask what DNA does.'
    });

    fireEvent.click(screen.getByRole('button', { name: 'Done' }));
    expect(await screen.findByRole('button', { name: 'Edit slides' })).toBeTruthy();
    expect(await screen.findByRole('group', { name: 'Slide 1 of 2: Cells' })).toBeTruthy();
  });

  it('keeps hidden text when the layout switches away and back', async () => {
    const deck = createDeck({ spec: specOf(CELLS) })!;
    renderPage(deck.id);
    await openEditor();
    fireEvent.click(screen.getByRole('button', { name: 'Slide 2: Parts' }));

    fireEvent.change(screen.getByLabelText('Layout for slide 2'), { target: { value: 'big' } });
    fireEvent.change(screen.getByLabelText('Big text for slide 2'), { target: { value: '37T' } });
    // A title layout hides the points field entirely.
    fireEvent.change(screen.getByLabelText('Layout for slide 2'), { target: { value: 'title' } });
    expect(screen.queryByLabelText('Points for slide 2')).toBeNull();
    fireEvent.change(screen.getByLabelText('Layout for slide 2'), { target: { value: 'points' } });
    expect((screen.getByLabelText('Points for slide 2') as HTMLTextAreaElement).value).toBe('Nucleus holds DNA\nMembrane controls entry');

    fireEvent.click(screen.getByRole('button', { name: 'Done' }));
    await waitFor(() => expect(deckStore.get(deck.id)?.slides[1]?.layout).toBe('points'));
    expect(deckStore.get(deck.id)?.slides[1]).toMatchObject({
      layout: 'points',
      big: '37T',
      points: ['Nucleus holds DNA', 'Membrane controls entry']
    });
  });

  it('adds, moves and deletes slides, with Undo after a delete', async () => {
    const deck = createDeck({ spec: specOf(CELLS) })!;
    const props = renderPage(deck.id);
    await openEditor();

    fireEvent.click(screen.getByRole('button', { name: 'Add a slide after slide 1' }));
    expect(screen.getByRole('button', { name: 'Slide 2: New slide' })).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Title for slide 2'), { target: { value: 'Added slide' } });
    await waitFor(() => expect(deckStore.get(deck.id)?.slides.map((s) => s.title)).toEqual(['Cells', 'Added slide', 'Parts']));

    fireEvent.click(screen.getByRole('button', { name: 'Move slide 2 up' }));
    await waitFor(() => expect(deckStore.get(deck.id)?.slides.map((s) => s.title)).toEqual(['Added slide', 'Cells', 'Parts']));
    await waitFor(() => expect(document.activeElement?.getAttribute('aria-label')).toBe('Slide 1: Added slide'));

    fireEvent.click(screen.getByRole('button', { name: 'Delete slide 1' }));
    await waitFor(() => expect(deckStore.get(deck.id)?.slides.map((s) => s.title)).toEqual(['Cells', 'Parts']));
    expect(props.showToast.mock.calls.at(-1)![0].text).toBe('Slide deleted.');
    act(() => props.showToast.mock.calls.at(-1)![0].undo?.());
    await waitFor(() => expect(deckStore.get(deck.id)?.slides.map((s) => s.title)).toEqual(['Added slide', 'Cells', 'Parts']));
    expect(screen.getByRole('button', { name: 'Slide 1: Added slide' })).toBeTruthy();
  });

  it('duplicates a slide under its original', async () => {
    const deck = createDeck({ spec: specOf(CELLS) })!;
    renderPage(deck.id);
    await openEditor();
    fireEvent.click(screen.getByRole('button', { name: 'Duplicate slide 1' }));
    await waitFor(() => expect(deckStore.get(deck.id)?.slides.map((s) => s.title)).toEqual(['Cells', 'Cells', 'Parts']));
  });

  it('refuses to delete the last slide and to add past the limit, saying why', async () => {
    const one = createBlankDeck()!;
    renderPage(one.id, true);
    await screen.findByRole('heading', { name: 'Edit slides' });
    expect((screen.getByRole('button', { name: 'Delete slide 1' }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText('A presentation needs at least one slide.')).toBeTruthy();
    cleanup();

    const full = createDeck({
      spec: specOf({ title: 'Full', slides: Array.from({ length: MAX_DECK_SLIDES }, (_, i) => ({ title: `S${i + 1}` })) })
    })!;
    renderPage(full.id, true);
    await screen.findByRole('heading', { name: 'Edit slides' });
    expect((screen.getByRole('button', { name: 'Add a slide after slide 1' }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole('button', { name: 'Duplicate slide 1' }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText(`This presentation already has ${MAX_DECK_SLIDES} slides, the maximum.`)).toBeTruthy();
  });

  it('opens a just-started blank deck already editing', async () => {
    const deck = createBlankDeck()!;
    renderPage(deck.id, true);
    expect(await screen.findByRole('heading', { name: 'Edit slides' })).toBeTruthy();
    expect((screen.getByLabelText('Title for slide 1') as HTMLInputElement).value).toBe('Untitled presentation');
  });

  it('never loses a presentation whose only slide was emptied', async () => {
    const deck = createBlankDeck()!;
    renderPage(deck.id, true);
    await screen.findByRole('heading', { name: 'Edit slides' });
    fireEvent.change(screen.getByLabelText('Title for slide 1'), { target: { value: '' } });
    cleanup();
    // What a reload reads: the stored rows, through the store's own parser.
    const [row] = JSON.parse(localStorage.getItem(deckStore.key)!) as unknown[];
    expect(parseDeck(row)?.slides).toHaveLength(1);
  });

  it('previews what the reader will show, not a layout or visual it would drop', async () => {
    const deck = createDeck({ spec: specOf(CELLS) })!;
    renderPage(deck.id);
    await openEditor();
    fireEvent.click(screen.getByRole('button', { name: 'Slide 2: Parts' }));
    fireEvent.change(screen.getByLabelText('Layout for slide 2'), { target: { value: 'visual' } });
    fireEvent.change(screen.getByLabelText('Visual (Markdown) for slide 2'), { target: { value: 'just words' } });
    const preview = screen.getByRole('group', { name: 'Slide 2 of 2 preview: Parts' });
    expect(preview.textContent).toContain('Nucleus holds DNA');
    expect(preview.textContent).not.toContain('just words');
    expect(screen.getByText(/cannot be drawn yet/)).toBeTruthy();
  });

  it('stops saving when the deck changes elsewhere, and lets the learner choose', async () => {
    const deck = createDeck({ spec: specOf(CELLS) })!;
    renderPage(deck.id);
    await openEditor();
    fireEvent.change(screen.getByLabelText('Title for slide 1'), { target: { value: 'My edit' } });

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
    expect((screen.getByLabelText('Title for slide 1') as HTMLInputElement).value).toBe('My edit');

    fireEvent.click(screen.getByRole('button', { name: 'Keep my edits' }));
    await waitFor(() => expect(deckStore.get(deck.id)?.slides[0]?.title).toBe('My edit'));
  });

  it('can load the changed version instead of keeping its own edits', async () => {
    const deck = createDeck({ spec: specOf(CELLS) })!;
    renderPage(deck.id);
    await openEditor();
    fireEvent.change(screen.getByLabelText('Title for slide 1'), { target: { value: 'My edit' } });
    act(() => {
      deckStore.change(deck.id, (d) => ({
        ...d,
        slides: d.slides.map((s, i) => (i === 0 ? { ...s, title: 'Elsewhere' } : s)),
        updatedAt: Date.now() + 1000
      }));
    });
    fireEvent.click(await screen.findByRole('button', { name: 'Load the changed version' }));
    expect((screen.getByLabelText('Title for slide 1') as HTMLInputElement).value).toBe('Elsewhere');
    expect(deckStore.get(deck.id)?.slides[0]?.title).toBe('Elsewhere');
  });

  it('says the work is not saved when storage refuses the write, and keeps the text', async () => {
    const deck = createDeck({ spec: specOf(CELLS) })!;
    renderPage(deck.id);
    await openEditor();
    const title = screen.getByLabelText('Title for slide 1') as HTMLInputElement;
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
