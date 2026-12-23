// @vitest-environment jsdom
import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../src/client/recent', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/client/recent')>();
  return { ...actual, contentHashFor: vi.fn(actual.contentHashFor) };
});

vi.mock('../../src/client/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/client/api')>();
  return {
    ...actual,
    fetchCards: vi.fn(async () => ({ cards: [], totalCards: 0, droppedEdits: { changed: 0, added: 0, deleted: 0 } }))
  };
});

import { fetchCards } from '../../src/client/api';
import { contentHashFor, type RecentQuiz } from '../../src/client/recent';
import { useSetPeeks } from '../../src/client/setPeek';
import { loadProgress, saveProgress } from '../../src/client/studyStore';

const mockedHash = vi.mocked(contentHashFor);
const mockedFetch = vi.mocked(fetchCards);

const SET: RecentQuiz = {
  id: 'peekset01',
  title: 'Cells',
  sourceMarkdown: '# Cells\n\nThe **mitochondria** makes ATP.',
  difficulty: 45,
  blankCount: 1,
  updatedAt: 1,
  score: null
};

describe('Home set peeks', () => {
  beforeEach(() => {
    localStorage.clear();
    mockedHash.mockClear();
    mockedFetch.mockClear();
  });

  it('hashes an unchanged set once and re-hashes only the part that changed', async () => {
    const { rerender } = renderHook(({ sets }: { sets: RecentQuiz[] }) => useSetPeeks(sets), {
      initialProps: { sets: [SET] }
    });
    await waitFor(() => expect(mockedFetch).toHaveBeenCalledTimes(1));
    // Source text and edits are each hashed once for the first read.
    expect(mockedHash).toHaveBeenCalledTimes(2);

    rerender({ sets: [SET] });
    await waitFor(() => expect(mockedFetch).toHaveBeenCalledTimes(1));
    expect(mockedHash).toHaveBeenCalledTimes(2);

    const edits = { deleted: ['card_0000000000000001'] };
    saveProgress(SET.id, { ...loadProgress(SET.id), edits });
    await act(async () => {
      rerender({ sets: [SET] });
    });
    await waitFor(() => expect(mockedFetch).toHaveBeenCalledTimes(2));
    // Only the changed edits hash is new; the source hash is reused.
    expect(mockedHash).toHaveBeenCalledTimes(3);

    const changedSource = { ...SET, sourceMarkdown: '# Cells\n\nChanged notes.' };
    await act(async () => {
      rerender({ sets: [changedSource] });
    });
    await waitFor(() => expect(mockedFetch).toHaveBeenCalledTimes(3));
    // Only the new source is hashed; the cached edits hash is reused.
    expect(mockedHash).toHaveBeenCalledTimes(4);
  });
});
