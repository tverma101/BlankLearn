// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import App from '../../src/client/App';
import { publishChats, resetChatIndex, RECENT_CHATS, useChatIndex } from '../../src/client/ai/chatIndex';
import { newConversation, saveConversations, type Conversation } from '../../src/client/ai/conversations';

function chat(id: string, title: string, updatedAt: number, messages = 1): Conversation {
  return {
    ...newConversation({ id, now: updatedAt }),
    title,
    updatedAt,
    messages: Array.from({ length: messages }, (_, i) => ({ role: 'user' as const, content: `${title} ${i}`, at: updatedAt + i }))
  };
}

beforeEach(() => {
  localStorage.clear();
  resetChatIndex();
  history.replaceState(null, '', '/#/');
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => ({ ok: true, status: 200, text: async () => JSON.stringify({ status: 'ok' }) }) as Response)
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('chats in Search', () => {
  it('lists recent chats with everything else, newest first, and opens the one picked in Ask AI', async () => {
    saveConversations([chat('chatold01', 'Photosynthesis basics', 1_000), chat('chatnew01', 'Cells, then a quiz', 2_000), chat('chatempty', 'New conversation', 3_000, 0)]);
    localStorage.setItem('blanklearn:notes:v1', JSON.stringify([{ id: 'notemid01', title: 'Leaf note', body: 'Leaves', folderId: null, createdAt: 1_500, updatedAt: 1_500, setId: null }]));
    render(<App />);
    const search = () => fireEvent.click(screen.getByRole('button', { name: 'Search' }));
    const options = async () => within(await screen.findByRole('listbox')).findAllByRole('option');
    search();
    // Empty chats are not listed.
    await waitFor(async () => expect((await options()).map((o) => o.textContent)).toEqual(['Cells, then a quizChat', 'Leaf noteNote', 'Photosynthesis basicsChat', 'New note', 'Add sources']));

    await act(async () => {
      fireEvent.click(screen.getByRole('option', { name: /^Photosynthesis basics/ }));
    });
    await waitFor(() => expect(location.hash).toBe('#/ask'));

    // The open chat is not offered again; on the page already, a pick switches the chat in place.
    search();
    await waitFor(async () => expect((await options()).map((o) => o.textContent)).toEqual(['Cells, then a quizChat', 'Leaf noteNote', 'New note', 'Add sources']));
    await act(async () => {
      fireEvent.click(screen.getByRole('option', { name: /^Cells, then a quiz/ }));
    });
    search();
    await waitFor(async () => expect((await options()).map((o) => o.textContent)).toEqual(['Leaf noteNote', 'Photosynthesis basicsChat', 'New note', 'Add sources']));
  });

  it('keeps the list short and skips republishing an unchanged one', () => {
    const many = Array.from({ length: RECENT_CHATS + 4 }, (_, i) => chat(`chatmany${i}`, `Chat ${i}`, 1_000 + i));
    let renders = 0;
    const { result } = renderHook(() => {
      renders += 1;
      return useChatIndex(false);
    });
    act(() => publishChats(many, 'chatmany3'));
    expect(result.current.chats).toHaveLength(RECENT_CHATS);
    expect(result.current.chats[0]!.title).toBe(`Chat ${RECENT_CHATS + 3}`);
    const snapshot = result.current;
    const count = renders;
    act(() => publishChats(many.map((c) => ({ ...c })), 'chatmany3'));
    expect(result.current).toBe(snapshot);
    expect(renders).toBe(count);
    act(() => publishChats(many, 'chatmany4'));
    expect(result.current.activeId).toBe('chatmany4');
  });
});
