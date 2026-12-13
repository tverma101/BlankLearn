// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createDeck, DECK_LAYOUTS, DECK_THEMES, deckSource, deckStore, deckText, parseDeck, parseDeckSlide, type Deck } from '../../src/client/decks';
import { LAYOUTS, parseSlides, THEMES } from '../../src/client/visuals/artifacts/design';
import { parseRoute, routeHash } from '../../src/client/route';
import { backupContents } from '../../src/client/backup';
import { libraryTools } from '../../src/client/ai/libraryTools';
import { createdItems, parseCreated, resultDetail, resultHref, SAVE_TOOLS } from '../../src/client/ai/actions';
import { prepareCall, runTool, type ToolContext } from '../../src/client/ai/tools';
import { TOOLS_PROMPT } from '../../src/client/ai/chat';
import { isChoiceHref } from '../../src/client/ai/choices';

const spec = (source: unknown) => {
  const read = parseSlides(JSON.stringify(source));
  if (!read.ok) throw new Error(read.error);
  return read.value;
};

const CELLS = {
  title: 'Cells',
  theme: 'forest',
  slides: [
    { title: 'Cells', subtitle: 'The basics' },
    { title: 'Parts', points: ['Nucleus holds DNA', 'Membrane controls entry'], notes: 'Point at the diagram.' },
    { big: '37T', subtitle: 'cells in a body' }
  ]
};

beforeEach(() => {
  localStorage.clear();
});

describe('deck store', () => {
  it('keeps the same layouts and themes as the slide parser', () => {
    expect([...DECK_LAYOUTS]).toEqual([...LAYOUTS]);
    expect([...DECK_THEMES]).toEqual([...THEMES]);
  });

  it('saves a parsed deck and draws it back through the slide parser unchanged', () => {
    const deck = createDeck({ spec: spec(CELLS), folderId: null });
    expect(deck).not.toBeNull();
    expect(deckStore.get(deck!.id)?.slides).toHaveLength(3);
    const again = parseSlides(deckSource(deck!));
    expect(again.ok && again.value).toEqual({ title: 'Cells', theme: 'forest', slides: deck!.slides });
    expect(deckText(deck!)).toContain('Point at the diagram.');
    expect(deckText(deck!)).toContain('Nucleus holds DNA');
  });

  it('checks stored rows field by field: drops empty slides, caps text, falls back on layout and theme', () => {
    expect(parseDeckSlide({ layout: 'points', notes: 'only notes' })).toBeNull();
    expect(parseDeckSlide('Title')).toBeNull();
    const slide = parseDeckSlide({ layout: 'weird', title: 'x'.repeat(500), points: ['a', 3, '', 'b'] });
    expect(slide?.layout).toBe('points');
    expect(slide?.title).toHaveLength(140);
    expect(slide?.points).toEqual(['a', 'b']);
    const deck = parseDeck({ id: 'deck0001', theme: 'neon', slides: [{ notes: 'x' }, { title: 'Kept' }], createdAt: 'no' });
    expect(deck).toMatchObject({ id: 'deck0001', title: 'Kept', theme: 'auto', folderId: null, createdAt: 0 });
    expect(deck?.slides).toHaveLength(1);
    expect(parseDeck({ id: 'deck0001', slides: [] })).toBeNull();
    expect(parseDeck({ id: '../../x', slides: [{ title: 'a' }] })).toBeNull();
    expect(parseDeck({ id: 'deck0001', slides: Array.from({ length: 40 }, (_, i) => ({ title: `S${i}` })) })?.slides).toHaveLength(30);
  });

  it('has its own route, is backed up and counted', () => {
    expect(parseRoute('#/deck/abc123d4')).toEqual({ view: 'deck', deckId: 'abc123d4' });
    expect(routeHash({ view: 'deck', deckId: 'abc123d4' })).toBe('#/deck/abc123d4');
    const deckRow = (id: string) => ({ id, title: 'D', folderId: null, theme: 'auto', slides: [{ layout: 'title', title: 'D', subtitle: '', points: [], body: '', quote: '', by: '', big: '', visual: '', notes: '' }], createdAt: 1, updatedAt: 1 });
    expect(backupContents({ entries: { 'blanklearn:decks:v1': JSON.stringify([deckRow('deckaa1234'), deckRow('deckbb1234')]) } })).toBe('2 presentations');
    expect(isChoiceHref('#/deck/abc123d4')).toBe(true);
  });
});

describe('libraryTools for decks', () => {
  it('moves a deck, undoes only an untouched deck, and keeps a folder that holds a deck', () => {
    const folder = libraryTools.createFolder('Biology', null)!;
    const deck = libraryTools.createDeck({ spec: spec(CELLS), folderId: folder.id })!;
    expect(libraryTools.decks().map((d) => d.id)).toEqual([deck.id]);
    expect(libraryTools.undoItem('folder', folder.id, folder.createdAt)).toBe(false);
    expect(libraryTools.moveItem('deck', deck.id, null)).toBe(true);
    const moved = deckStore.get(deck.id)!;
    expect(moved.folderId).toBeNull();
    expect(libraryTools.undoItem('deck', deck.id, deck.updatedAt)).toBe(moved.updatedAt === deck.updatedAt);
    const fresh = libraryTools.createDeck({ spec: spec(CELLS), folderId: null })!;
    expect(libraryTools.undoItem('deck', fresh.id, fresh.updatedAt)).toBe(true);
    expect(deckStore.get(fresh.id)).toBeUndefined();
    expect(libraryTools.moveItem('deck', 'missing1', null)).toBe(false);
  });
});

describe('presentation tools', () => {
  const saved: Deck = { id: 'deck0001', title: 'Cells', folderId: null, theme: 'auto', slides: spec(CELLS).slides, createdAt: 1, updatedAt: 1 };
  const context = (overrides: Partial<ToolContext> = {}): ToolContext => ({
    sets: () => [],
    progress: () => ({ starred: [], known: [], learning: [], mastery: {}, testBest: null, matchBest: null, cardCount: null, edits: {}, review: {}, attempts: [] }),
    cards: async () => [],
    today: () => 1,
    dailyGoal: () => 20,
    createSet: vi.fn(),
    addCards: vi.fn(),
    createNotesSet: vi.fn(),
    moveSet: vi.fn(),
    folders: () => [{ id: 'folder001', name: 'Biology', parentId: null, createdAt: 1, updatedAt: 1, color: 'cobalt' }],
    notes: () => [],
    quizzes: () => [],
    decks: () => [saved],
    createFolder: vi.fn(),
    createNote: vi.fn(),
    createQuiz: vi.fn(),
    createDeck: vi.fn(({ spec: s, folderId }) => ({ ...saved, id: 'deck0002', title: s.title, theme: s.theme, slides: s.slides, folderId })),
    moveItem: vi.fn(() => true),
    undoItem: vi.fn(() => true),
    ...overrides
  });

  it('create_presentation reads the slides like a ```slides block and saves them', async () => {
    const ctx = context();
    const result = (await runTool('create_presentation', { ...CELLS, slides: [...CELLS.slides, { notes: 'nothing shown' }], folderId: 'folder001' }, ctx)) as Record<string, unknown>;
    expect(result).toMatchObject({ id: 'deck0002', title: 'Cells', slides: 3, folderId: 'folder001' });
    expect(result.note).toMatch(/1 slide had nothing to show/);
    const made = (ctx.createDeck as ReturnType<typeof vi.fn>).mock.calls[0]![0];
    expect(made.spec.theme).toBe('forest');
    expect(made.spec.slides[2].layout).toBe('big');
    expect(prepareCall('create_presentation', { title: 'Cells', slides: [{}, {}] }, ctx)).toMatchObject({ ok: true, summary: 'Save presentation “Cells” with 2 slides' });
  });

  it('create_presentation refuses a deck with nothing to show, an unknown folder, or no store', async () => {
    expect(await runTool('create_presentation', { title: 'Empty', slides: [{ notes: 'x' }] }, context())).toMatchObject({ error: expect.stringMatching(/at least one slide/) });
    expect(await runTool('create_presentation', { title: 'Cells', slides: CELLS.slides, folderId: 'nofolder1' }, context())).toMatchObject({ error: expect.stringMatching(/No folder/) });
    expect(await runTool('create_presentation', { title: 'Cells', slides: CELLS.slides }, context({ createDeck: undefined }))).toMatchObject({ error: expect.stringMatching(/not available/) });
    expect(await runTool('create_presentation', { title: 'Big', slides: [{ title: 'x', body: 'y'.repeat(260_000) }] }, context())).toMatchObject({ error: expect.stringMatching(/too long/) });
  });

  it('reads, lists, searches and moves saved decks', async () => {
    const ctx = context();
    const read = (await runTool('read_presentation', { deckId: 'deck0001' }, ctx)) as { slides: Array<{ text: string; notes?: string }> };
    expect(read.slides[1]!.text).toContain('- Nucleus holds DNA');
    expect(read.slides[1]!.notes).toBe('Point at the diagram.');
    expect(await runTool('read_presentation', { deckId: 'nothere1' }, ctx)).toMatchObject({ error: expect.stringMatching(/No saved presentation/) });
    expect(await runTool('list_library', {}, ctx)).toMatchObject({ presentations: [{ id: 'deck0001', title: 'Cells', slides: 3 }] });
    expect(await runTool('search', { query: 'membrane' }, ctx)).toMatchObject({ presentations: [{ id: 'deck0001' }] });
    expect(await runTool('move_to_folder', { kind: 'deck', id: 'deck0001', folderId: 'folder001' }, ctx)).toEqual({ kind: 'deck', id: 'deck0001', folderId: 'folder001' });
    expect(ctx.moveItem).toHaveBeenCalledWith('deck', 'deck0001', 'folder001');
    expect(await runTool('move_to_folder', { kind: 'deck', id: 'nothere1', folderId: null }, ctx)).toMatchObject({ error: expect.stringMatching(/No saved presentation/) });
    expect(await runTool('open_screen', { destination: '#/deck/nothere1' }, ctx)).toMatchObject({ error: expect.stringMatching(/Nothing saved/) });
  });

  it('action cards link, describe and remember a saved deck', () => {
    expect(SAVE_TOOLS).toContain('create_presentation');
    expect(resultHref('create_presentation', { id: 'deck0002' })).toBe('#/deck/deck0002');
    expect(resultHref('move_to_folder', { kind: 'deck', id: 'deck0002', folderId: null })).toBe('#/deck/deck0002');
    expect(resultDetail('create_presentation', { slides: 4 })).toBe('Saved as a presentation (4 slides).');
    expect(createdItems('create_presentation', { id: 'deck0002', title: 'Cells' })).toEqual([{ kind: 'deck', id: 'deck0002', title: 'Cells' }]);
    expect(parseCreated([{ kind: 'deck', id: 'deck0002', title: 'Cells' }])).toEqual([{ kind: 'deck', id: 'deck0002', title: 'Cells' }]);
    expect(TOOLS_PROMPT).toContain('create_presentation');
  });
});
