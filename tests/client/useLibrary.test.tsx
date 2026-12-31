// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { shortenGluedCards } from '../../src/core/card-shorten';
import { applyCardEdits, extractCards } from '../../src/core/facts';
import { mediaDataUrl, mediaKey, saveMedia } from '../../src/client/media';
import { RECENT_KEY, readRecent, saveRecent, type RecentQuiz } from '../../src/client/recent';
import { resetSaveHealth, retryUnsaved } from '../../src/client/saveHealth';
import { loadProgress } from '../../src/client/studyStore';
import { useLibrary } from '../../src/client/useLibrary';

const fetchCards = vi.fn();
const generateCloze = vi.fn();
vi.mock('../../src/client/api', async (importOriginal) => ({
  ...(await importOriginal()),
  fetchCards: (...args: unknown[]) => fetchCards(...args),
  generateCloze: (...args: unknown[]) => generateCloze(...args)
}));

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  resetSaveHealth();
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const recentRow = (id: string, title: string, updatedAt: number): RecentQuiz => ({
  id,
  title,
  sourceMarkdown: `# ${title}`,
  difficulty: 45,
  blankCount: 0,
  updatedAt,
  score: null
});

function renderLibrary(showToast = vi.fn()) {
  return renderHook(() =>
    useLibrary({
      showToast,
      setError: vi.fn(),
      setErrorOperation: vi.fn(),
      setImportOpen: vi.fn(),
      sessionRef: { current: null },
      navRef: { current: null }
    })
  );
}

describe('useLibrary saveCards', () => {
  beforeEach(() => {
    localStorage.clear();
    fetchCards.mockReset();
    generateCloze.mockReset();
    generateCloze.mockResolvedValue({ blanks: [] });
  });

  it('joins only identical concurrent saves and still saves distinct cards (#384)', async () => {
    const firstRead = deferred<{ cards: [] }>();
    const secondRead = deferred<{ cards: [] }>();
    fetchCards.mockImplementationOnce(() => firstRead.promise).mockImplementationOnce(() => secondRead.promise);
    const { result } = renderLibrary();
    const firstPairs = [{ term: 'ATP', definition: 'Energy carrier' }];
    const secondPairs = [{ term: 'NADH', definition: 'Electron carrier' }];
    let first!: Promise<string | null>;
    let duplicate!: Promise<string | null>;
    let distinct!: Promise<string | null>;
    await act(async () => {
      first = result.current.saveCards(firstPairs, 'Energy');
      duplicate = result.current.saveCards(firstPairs, 'Energy');
      distinct = result.current.saveCards(secondPairs, 'Carriers');
    });
    expect(duplicate).toBe(first);
    // The distinct save is not dropped or stuck behind the first one.
    expect(fetchCards).toHaveBeenCalledTimes(2);

    await act(async () => {
      firstRead.resolve({ cards: [] });
      await first;
    });
    await act(async () => {
      secondRead.resolve({ cards: [] });
      await distinct;
    });

    const firstId = await first;
    const distinctId = await distinct;
    expect(firstId).toBeTruthy();
    expect(distinctId).toBeTruthy();
    expect(distinctId).not.toBe(firstId);
    expect(readRecent()?.map((row) => row.id).sort()).toEqual([firstId, distinctId].sort());
  });
});

describe('useLibrary updateRecent storage reads', () => {
  it('parses the stored recent list once per update and merges what is stored', () => {
    localStorage.clear();
    const mine = recentRow('mine0001', 'Mine', 1);
    const theirs = recentRow('their001', 'Theirs', 2);
    expect(saveRecent([theirs])).toBe(true);
    const { result } = renderLibrary();
    const getItem = vi.spyOn(Storage.prototype, 'getItem');
    try {
      act(() => result.current.updateRecent((list) => [mine, ...list]));
      expect(getItem.mock.calls.filter(([key]) => key === RECENT_KEY)).toHaveLength(1);
    } finally {
      getItem.mockRestore();
    }
    expect(readRecent()?.map((row) => row.id).sort()).toEqual([mine.id, theirs.id].sort());
  });

  it("merges another tab's changes when a refused recent write is retried", () => {
    localStorage.clear();
    const mine = recentRow('mine0001', 'Mine', 1);
    const theirs = recentRow('their001', 'Theirs', 2);
    const { result } = renderLibrary();
    const setItem = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('full', 'QuotaExceededError');
    });
    try {
      act(() => result.current.updateRecent((list) => [mine, ...list]));
      expect(readRecent()).toEqual([]);
    } finally {
      setItem.mockRestore();
    }
    // Another tab saves its own set while this tab's write is waiting.
    expect(saveRecent([theirs])).toBe(true);
    expect(retryUnsaved()).toBe(true);
    expect(readRecent()?.map((row) => row.id).sort()).toEqual([mine.id, theirs.id].sort());
  });
});

describe('useLibrary saveCards and code in a definition (#638)', () => {
  it('saves only the cards it was given', async () => {
    localStorage.clear();
    generateCloze.mockReset().mockResolvedValue({ blanks: [] });
    // The real engine: the extra card comes from how it reads the notes.
    fetchCards.mockReset().mockImplementation(async (request: { sourceMarkdown: string }) => ({ cards: extractCards(request.sourceMarkdown) }));
    const pairs = [
      { term: 'Iteration', definition: '```python\nfor x in xs:\n    print(x)\n```\n\nA loop is a control structure that repeats a block of code.' },
      { term: 'Variables', definition: 'Names bound to values' },
      { term: 'Modules', definition: 'Files of reusable Python code' }
    ];
    const { result } = renderLibrary();
    let id: string | null = null;
    await act(async () => {
      id = await result.current.saveCards(pairs, 'Python');
    });
    const source = readRecent()!.find((row) => row.id === id)!.sourceMarkdown;
    expect(extractCards(source).map((c) => c.term)).toContain('loop');
    const cards = applyCardEdits(extractCards(source), loadProgress(id!).edits);
    expect(cards.map((c) => c.term).sort()).toEqual(['Iteration', 'Modules', 'Variables']);
    const iteration = cards.find((c) => c.term === 'Iteration')!.definition;
    expect(iteration).toContain('print(x)');
    expect(iteration).toContain('A loop is a control structure');
  });

  it('keeps a given card when the notes shorten another definition of its term', async () => {
    localStorage.clear();
    generateCloze.mockReset().mockResolvedValue({ blanks: [] });
    fetchCards.mockReset().mockImplementation(async (request: { sourceMarkdown: string }) => ({ cards: shortenGluedCards(extractCards(request.sourceMarkdown)) }));
    const { result } = renderLibrary();
    let id: string | null = null;
    await act(async () => {
      id = await result.current.saveCards(
        [
          { term: 'Iteration', definition: '```python\nprint(x)\n```\n\nA loop is the block of code for repeated tasks. 3 kinds are used in Python.' },
          { term: 'Loop', definition: 'the block of code for repeated tasks until its condition is false' }
        ],
        'Python'
      );
    });
    const source = readRecent()!.find((row) => row.id === id)!.sourceMarkdown;
    expect(shortenGluedCards(extractCards(source)).map((c) => c.definition)).toContain('the block of code for repeated tasks');
    const cards = applyCardEdits(extractCards(source), loadProgress(id!).edits);
    expect(cards.find((c) => c.term === 'Loop')?.definition).toBe('the block of code for repeated tasks until its condition is false');
  });

  it('never loses a card whose definition has code and says its own term', async () => {
    localStorage.clear();
    generateCloze.mockReset().mockResolvedValue({ blanks: [] });
    fetchCards.mockReset().mockImplementation(async (request: { sourceMarkdown: string }) => ({ cards: extractCards(request.sourceMarkdown) }));
    const { result } = renderLibrary();
    let id: string | null = null;
    await act(async () => {
      id = await result.current.saveCards(
        [
          { term: 'Loop', definition: '```python\nprint(x)\n```\n\nA loop is a control structure that repeats a block of code.' },
          { term: 'Variables', definition: 'Names bound to values' }
        ],
        'Python'
      );
    });
    const source = readRecent()!.find((row) => row.id === id)!.sourceMarkdown;
    expect(applyCardEdits(extractCards(source), loadProgress(id!).edits).map((c) => c.term.toLowerCase()).sort()).toEqual(['loop', 'variables']);
  });

  it('keeps a given card whose term the notes also define', async () => {
    localStorage.clear();
    generateCloze.mockReset().mockResolvedValue({ blanks: [] });
    fetchCards.mockReset().mockImplementation(async (request: { sourceMarkdown: string }) => ({ cards: extractCards(request.sourceMarkdown) }));
    const { result } = renderLibrary();
    let id: string | null = null;
    await act(async () => {
      id = await result.current.saveCards(
        [
          { term: 'Iteration', definition: '```python\nprint(x)\n```\n\nA loop is a control structure that repeats a block of code.' },
          { term: 'loop', definition: 'My own words' },
          { term: 'Module', definition: 'A file. It holds **reusable** code.' }
        ],
        'Python'
      );
    });
    const source = readRecent()!.find((row) => row.id === id)!.sourceMarkdown;
    const { edits } = loadProgress(id!);
    const cards = applyCardEdits(extractCards(source), edits);
    expect(cards.map((c) => c.term).sort()).toEqual(['Iteration', 'Module', 'loop']);
    expect(cards.find((c) => c.term === 'loop')!.definition).toBe('My own words');
    // A card the notes give as written is left as it is.
    expect(edits.added?.map((c) => c.term)).toEqual(['Iteration', 'loop']);
  });
});

describe('useLibrary duplicate saves and delete undo', () => {
  beforeEach(() => {
    localStorage.clear();
    fetchCards.mockReset();
    generateCloze.mockReset();
    generateCloze.mockResolvedValue({ blanks: [] });
  });

  it('returns duplicate saves without moving folders or rewriting progress', async () => {
    const { result } = renderLibrary();
    let setOne: string | null = null;
    await act(async () => {
      setOne = await result.current.saveSet('# Cells\n\nMitochondria make ATP.', 'folder001');
    });
    expect(setOne).toBeTruthy();
    const firstSetId = String(setOne);
    await act(async () => {
      expect(await result.current.saveSet('# Cells\n\nMitochondria make ATP.', 'folder002')).toBe(firstSetId);
    });
    expect(readRecent()?.find((row) => row.id === firstSetId)?.folderId).toBe('folder001');

    const pairs = [{ term: 'ATP', definition: 'energy' }];
    fetchCards.mockResolvedValueOnce({ cards: [] });
    let cardSet: string | null = null;
    await act(async () => {
      cardSet = await result.current.saveCards(pairs, 'Energy', 'folder001');
    });
    expect(cardSet).toBeTruthy();
    const before = loadProgress(cardSet!);
    fetchCards.mockClear();
    await act(async () => {
      expect(await result.current.saveCards(pairs, 'Energy', 'folder002')).toBe(cardSet);
    });
    expect(fetchCards).not.toHaveBeenCalled();
    expect(readRecent()?.find((row) => row.id === String(cardSet))?.folderId).toBe('folder001');
    expect(loadProgress(cardSet!)).toEqual(before);
  });

  it('sweeps a deleted set image after capture, and Undo restores it', async () => {
    const bytes = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
    const saved = await saveMedia(new File([bytes], 'photo.png', { type: 'image/png' }), 'photo.png');
    const entry = JSON.parse(localStorage.getItem(mediaKey(saved.id))!) as { at?: number };
    localStorage.setItem(mediaKey(saved.id), JSON.stringify({ ...entry, at: 0 }));
    const showToast = vi.fn();
    const { result } = renderLibrary(showToast);
    let setId: string | null = null;
    await act(async () => {
      setId = await result.current.saveSet(`# Photo\n\n${saved.markdown}`, null);
    });
    expect(setId).toBeTruthy();
    act(() => result.current.deleteSets([setId!]));
    await waitFor(() => expect(mediaDataUrl(saved.id)).toBeNull());
    const toast = showToast.mock.calls[0]?.[0] as { undo?: () => void } | undefined;
    expect(toast?.undo).toBeTypeOf('function');
    act(() => toast?.undo?.());
    await waitFor(() => expect(mediaDataUrl(saved.id)).toMatch(/^data:image\/png;base64,/));
    expect(readRecent()?.some((row) => row.id === String(setId))).toBe(true);
  });
});
