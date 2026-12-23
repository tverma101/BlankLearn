// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resetChatIndex, useChatIndex } from '../../src/client/ai/chatIndex';
import { CONVERSATIONS_KEY, LEGACY_CHAT_KEY } from '../../src/client/ai/chatKeys';

const { moduleLoaded, loadConversations } = vi.hoisted(() => ({
  moduleLoaded: vi.fn(),
  loadConversations: vi.fn()
}));

vi.mock('../../src/client/ai/conversations', () => {
  moduleLoaded();
  return { loadConversations };
});

beforeEach(() => {
  localStorage.clear();
  resetChatIndex();
  moduleLoaded.mockClear();
  loadConversations.mockReset();
});
afterEach(() => cleanup());

describe('leaving the chat store unloaded on startup', () => {
  it('skips importing the conversation store when no chats are saved', async () => {
    const { result } = renderHook(() => useChatIndex(true));
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(result.current.chats).toEqual([]);
    expect(moduleLoaded).not.toHaveBeenCalled();
    expect(loadConversations).not.toHaveBeenCalled();
  });

  it('still loads and lists saved chats, including a legacy v1 chat', async () => {
    localStorage.setItem(LEGACY_CHAT_KEY, JSON.stringify([{ role: 'user', content: 'Legacy question', at: 1_000 }]));
    loadConversations.mockReturnValue([
      { id: 'chat0001', title: 'Legacy question', createdAt: 1_000, updatedAt: 1_000, messages: [{ role: 'user', content: 'Legacy question', at: 1_000 }] }
    ]);
    const { result } = renderHook(() => useChatIndex(true));
    await waitFor(() => expect(result.current.chats).toHaveLength(1));
    expect(result.current.chats[0]?.title).toBe('Legacy question');
    expect(moduleLoaded).toHaveBeenCalledTimes(1);
    expect(loadConversations).toHaveBeenCalledTimes(1);
  });

  it('loads saved v2 chats', async () => {
    localStorage.setItem(CONVERSATIONS_KEY, JSON.stringify([{ id: 'chat0002', title: 'New question', createdAt: 1_000, updatedAt: 2_000, messages: [] }]));
    loadConversations.mockReturnValue([
      { id: 'chat0002', title: 'New question', createdAt: 1_000, updatedAt: 2_000, messages: [{ role: 'user', content: 'New question', at: 2_000 }] }
    ]);
    const { result } = renderHook(() => useChatIndex(true));
    await waitFor(() => expect(result.current.chats).toHaveLength(1));
    expect(result.current.chats[0]?.title).toBe('New question');
    expect(loadConversations).toHaveBeenCalledTimes(1);
  });
});
