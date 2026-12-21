// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import App from '../../src/client/App';
import { publishChats, resetChatIndex, SIDEBAR_CHATS, useChatIndex } from '../../src/client/ai/chatIndex';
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

describe('chats in the app sidebar', () => {
  it('lists recent chats, newest first, and opens the one picked in Ask AI', async () => {
    localStorage.setItem('blanklearn:settings:v1', JSON.stringify({ nav: 'labels' }));
    saveConversations([chat('chatold01', 'Photosynthesis basics', 1_000), chat('chatnew01', 'Cells, then a quiz', 2_000), chat('chatempty', 'New conversation', 3_000, 0)]);
    render(<App />);
    const list = await screen.findByRole('list', { name: 'Recent' });
    const items = within(list).getAllByRole('button');
    // Empty chats are not listed.
    expect(items.map((b) => b.textContent)).toEqual(['Cells, then a quiz', 'Photosynthesis basics']);

    await act(async () => {
      fireEvent.click(within(list).getByRole('button', { name: 'Photosynthesis basics' }));
    });
    await waitFor(() => expect(location.hash).toBe('#/ask'));
    await waitFor(() => expect(within(list).getByRole('button', { name: 'Photosynthesis basics' }).getAttribute('aria-current')).toBe('page'));

    // On the page already, a pick switches the open chat in place.
    await act(async () => {
      fireEvent.click(within(list).getByRole('button', { name: 'Cells, then a quiz' }));
    });
    await waitFor(() => expect(within(list).getByRole('button', { name: 'Cells, then a quiz' }).getAttribute('aria-current')).toBe('page'));
    expect(within(list).getByRole('button', { name: 'Photosynthesis basics' }).getAttribute('aria-current')).toBeNull();
  });

  it('has no chat list in the icon rail', async () => {
    localStorage.setItem('blanklearn:settings:v1', JSON.stringify({ nav: 'icons' }));
    saveConversations([chat('chatold01', 'Photosynthesis basics', 1_000)]);
    render(<App />);
    await screen.findByRole('navigation', { name: 'Main' });
    expect(screen.queryByRole('list', { name: 'Recent' })).toBeNull();
  });

  it('keeps the list short and skips republishing an unchanged one', () => {
    const many = Array.from({ length: SIDEBAR_CHATS + 4 }, (_, i) => chat(`chatmany${i}`, `Chat ${i}`, 1_000 + i));
    let renders = 0;
    const { result } = renderHook(() => {
      renders += 1;
      return useChatIndex(false);
    });
    act(() => publishChats(many, 'chatmany3'));
    expect(result.current.chats).toHaveLength(SIDEBAR_CHATS);
    expect(result.current.chats[0]!.title).toBe(`Chat ${SIDEBAR_CHATS + 3}`);
    const snapshot = result.current;
    const count = renders;
    act(() => publishChats(many.map((c) => ({ ...c })), 'chatmany3'));
    expect(result.current).toBe(snapshot);
    expect(renders).toBe(count);
    act(() => publishChats(many, 'chatmany4'));
    expect(result.current.activeId).toBe('chatmany4');
  });
});
