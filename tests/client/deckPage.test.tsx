// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import DeckPage from '../../src/client/components/DeckPage';
import { downloadDeckPptx } from '../../src/client/exportPptx';
import Markdown from '../../src/client/components/Markdown';
import { resetKept } from '../../src/client/components/visuals/artifacts/kept';
import { VisualHostContext } from '../../src/client/components/visuals/context';
import { createDeck, deckStore } from '../../src/client/decks';
import { parseSlides, type SlidesSpec } from '../../src/client/visuals/artifacts/design';
import type { ToastValue } from '../../src/client/components/Toast';
import { pickAsk, pickMore } from './moreMenu';

vi.mock('../../src/client/exportPptx', () => ({
  downloadDeckPptx: vi.fn(async () => ({ ok: true, undrawn: 1, fileName: 'cells.pptx' }))
}));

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
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

function renderPage(deckId: string, onAsk?: (q: string, c?: unknown) => void) {
  const props = { onBack: vi.fn(), onDeleted: vi.fn(), showToast: vi.fn<(t: ToastValue) => void>() };
  render(<DeckPage deckId={deckId} {...props} onAsk={onAsk} />);
  return props;
}

describe('DeckPage', () => {
  it('renders a saved 30-slide deck beyond the inline visual limit', async () => {
    const slides = Array.from({ length: 30 }, (_, i) => ({
      title: 'Topic ' + (i + 1), points: Array(8).fill('x'.repeat(240)), notes: 'n'.repeat(1500)
    }));
    const deck = createDeck({ spec: specOf({ slides }) })!;
    renderPage(deck.id);
    expect(await screen.findByRole('group', { name: 'Slide 1 of 30: Topic 1' })).toBeTruthy();
  });


  it('downloads a PowerPoint file and says when a picture is missing from it', async () => {
    const deck = createDeck({ spec: specOf(CELLS) })!;
    const props = renderPage(deck.id);
    fireEvent.click(screen.getByRole('button', { name: 'Download PowerPoint' }));
    await vi.waitFor(() => expect(props.showToast).toHaveBeenCalled());
    expect(downloadDeckPptx).toHaveBeenCalledWith(expect.objectContaining({ title: 'Cells' }));
    const text = props.showToast.mock.calls[0]?.[0].text ?? '';
    expect(text).toContain('cells.pptx');
    expect(text).toContain('One picture couldn’t be drawn');
    // Ready for another go once it has finished.
    expect((await screen.findByRole('button', { name: 'Download PowerPoint' })).hasAttribute('disabled')).toBe(false);
  });

  it('shows the deck, renames it, changes its theme and folder', async () => {
    const deck = createDeck({ spec: specOf(CELLS) })!;
    renderPage(deck.id);
    expect(screen.getByText(/2 slides/)).toBeTruthy();
    // In the page's facts, and on the viewer's button once it has loaded.
    expect(screen.getAllByText('Speaker notes').length).toBeGreaterThan(0);
    expect(await screen.findByRole('group', { name: 'Slide 1 of 2: Cells' })).toBeTruthy();
    // A deck already in the library never offers to save itself again.
    expect(screen.queryByRole('button', { name: 'Save to Library' })).toBeNull();

    const title = screen.getByLabelText('Presentation title');
    fireEvent.change(title, { target: { value: '  Cell biology  ' } });
    fireEvent.blur(title);
    expect(deckStore.get(deck.id)?.title).toBe('Cell biology');
    fireEvent.change(title, { target: { value: '   ' } });
    fireEvent.blur(title);
    expect(deckStore.get(deck.id)?.title).toBe('Cell biology');

    fireEvent.change(screen.getByLabelText('Slide colours'), { target: { value: 'ocean' } });
    expect(deckStore.get(deck.id)?.theme).toBe('ocean');
    expect(document.querySelector('.dz-theme-ocean')).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Folder'), { target: { value: 'folder01' } });
    expect(deckStore.get(deck.id)?.folderId).toBe('folder01');
  });

  it('asks the AI for a better copy or a quiz, with the slides as context', () => {
    const deck = createDeck({ spec: specOf(CELLS) })!;
    const onAsk = vi.fn();
    renderPage(deck.id, onAsk);
    pickAsk(/^Improve it/);
    const [question, context] = onAsk.mock.calls[0]!;
    expect(question).toMatch(/create_presentation/);
    expect(question).toMatch(/Keep my original/);
    expect((context as { text: string }).text).toContain('- Nucleus holds DNA');
    expect((context as { text: string }).text).toContain('Speaker notes: Point at the diagram.');
    pickAsk('Quiz me on it');
    expect(onAsk.mock.calls[1]![0]).toMatch(/Quiz me/);
  });

  it('hides the AI buttons without an AI connection', () => {
    const deck = createDeck({ spec: specOf(CELLS) })!;
    renderPage(deck.id);
    expect(screen.queryByRole('button', { name: /^Ask AI/ })).toBeNull();
  });

  it('deletes after a confirm, and Undo puts it back', () => {
    const deck = createDeck({ spec: specOf(CELLS) })!;
    const props = renderPage(deck.id);
    pickMore('Cells', 'Delete presentation');
    expect(deckStore.get(deck.id)).toBeDefined();
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
    expect(deckStore.get(deck.id)).toBeUndefined();
    expect(props.onDeleted).toHaveBeenCalledWith(expect.objectContaining({ id: deck.id }));
    act(() => props.showToast.mock.calls[0]![0].undo?.());
    expect(deckStore.get(deck.id)?.title).toBe('Cells');
  });

  it('says when the deck is gone', () => {
    const props = renderPage('missing1');
    expect(screen.getByText('This presentation is gone')).toBeTruthy();
    fireEvent.click(screen.getAllByRole('button', { name: /Back/ })[0]!);
    expect(props.onBack).toHaveBeenCalled();
  });
});

describe('a chat deck', () => {
  const fence = `\`\`\`slides\n${JSON.stringify(CELLS)}\n\`\`\``;

  it('saves to the library once, then links to the saved deck', async () => {
    const onSaveDeck = vi.fn((spec: SlidesSpec) => createDeck({ spec })?.id ?? null);
    render(
      <VisualHostContext.Provider value={{ onSaveDeck }}>
        <Markdown text={fence} />
      </VisualHostContext.Provider>
    );
    const figure = await screen.findByRole('figure');
    fireEvent.click(await within(figure).findByRole('button', { name: 'Save to Library' }));
    expect(onSaveDeck).toHaveBeenCalledTimes(1);
    expect(onSaveDeck.mock.calls[0]![0].slides).toHaveLength(2);
    const saved = deckStore.all();
    expect(saved).toHaveLength(1);
    const link = within(figure).getByRole('link', { name: 'Saved · Open in Library' });
    expect(link.getAttribute('href')).toBe(`#/deck/${saved[0]!.id}`);
    expect(within(figure).queryByRole('button', { name: 'Save to Library' })).toBeNull();
  });

  it('says so when the deck could not be saved', async () => {
    render(
      <VisualHostContext.Provider value={{ onSaveDeck: () => null }}>
        <Markdown text={fence} />
      </VisualHostContext.Provider>
    );
    const figure = await screen.findByRole('figure');
    fireEvent.click(await within(figure).findByRole('button', { name: 'Save to Library' }));
    expect(within(figure).getByRole('alert').textContent).toMatch(/Couldn’t save/);
  });

  it('has no save button where the screen does not offer one', async () => {
    render(<Markdown text={fence} />);
    const figure = await screen.findByRole('figure');
    await within(figure).findByRole('button', { name: 'Next slide' });
    expect(within(figure).queryByRole('button', { name: 'Save to Library' })).toBeNull();
  });
});
