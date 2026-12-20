// @vitest-environment jsdom
import { renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Note } from '../../src/client/notes';

const fetchCards = vi.fn();
vi.mock('../../src/client/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/client/api')>()),
  fetchCards: (...args: unknown[]) => fetchCards(...args)
}));

const { useItemCards } = await import('../../src/client/components/StudyStrip');

const note = (setId: string | null): Note => ({
  id: 'note1',
  title: 'Cells',
  body: '# Cells\n\n- Mitochondria: makes ATP\n- Nucleus: holds DNA\n',
  folderId: null,
  createdAt: 1,
  updatedAt: 1,
  setId
});

beforeEach(() => {
  fetchCards.mockReset();
  fetchCards.mockResolvedValue({
    cards: [
      { id: 'c1', term: 'Mitochondria', definition: 'makes ATP' },
      { id: 'c2', term: 'Nucleus', definition: 'holds DNA' }
    ]
  });
});

describe('a note in the Study and Games choosers', () => {
  it('uses its own text when the set it once made was deleted', async () => {
    const { result } = renderHook(() => useItemCards({ kind: 'note', id: 'note1' }, [], [note('setgone001')], [], []));
    await waitFor(() => expect(result.current).toHaveLength(2));
    expect(fetchCards).toHaveBeenCalledWith({ sourceMarkdown: expect.stringContaining('Mitochondria') });
  });

  it('uses its own text when it has never made a set', async () => {
    const { result } = renderHook(() => useItemCards({ kind: 'note', id: 'note1' }, [], [note(null)], [], []));
    await waitFor(() => expect(result.current).toHaveLength(2));
  });
});
