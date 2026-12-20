// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readRecent } from '../../src/client/recent';
import { useLibrary } from '../../src/client/useLibrary';
import { loadProgress } from '../../src/client/studyStore';

const fetchCards = vi.fn();
const generateCloze = vi.fn();
vi.mock('../../src/client/api', async (importOriginal) => ({
  ...(await importOriginal()),
  fetchCards: (...args: unknown[]) => fetchCards(...args),
  generateCloze: (...args: unknown[]) => generateCloze(...args)
}));

afterEach(cleanup);

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function renderLibrary() {
  return renderHook(() =>
    useLibrary({
      showToast: vi.fn(),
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
  it('gives repeated Add Sources imports a new ID so undo cannot delete earlier study material', async () => {
    fetchCards.mockResolvedValue({ cards: [] });
    const { result } = renderLibrary();
    const pairs = [{ term: 'Osmosis', definition: 'Water crosses a membrane' }];
    let original: string | null = null;
    let copy: string | null = null;
    await act(async () => { original = await result.current.saveCards(pairs, 'Repeated', null, true); });
    await act(async () => { copy = await result.current.saveCards(pairs, 'Repeated', 'demo-folder', true); });
    expect(original).toBeTruthy();
    expect(copy).toBeTruthy();
    expect(copy).not.toBe(original);
    const ids = readRecent()?.map((row) => row.id);
    expect(ids).toEqual([copy, original]);
    expect(readRecent()?.find((row) => row.id === original)?.folderId).toBeUndefined();
    const originalEdits = loadProgress(original!).edits;
    expect(originalEdits.added?.[0]?.term).toBe('Osmosis');
    await act(async () => { result.current.deleteSets([copy!]); });
    expect(readRecent()?.map((row) => row.id)).toEqual([original]);
    expect(loadProgress(original!).edits).toEqual(originalEdits);
  });
});
