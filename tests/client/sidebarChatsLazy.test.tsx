// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resetChatIndex, useChatIndex } from '../../src/client/ai/chatIndex';
import { LEGACY_CHAT_KEY, loadConversations } from '../../src/client/ai/conversations';

vi.mock('../../src/client/ai/conversations', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/client/ai/conversations')>();
  return { ...actual, loadConversations: vi.fn(actual.loadConversations) };
});

beforeEach(() => {
  localStorage.clear();
  resetChatIndex();
  vi.mocked(loadConversations).mockClear();
});
afterEach(() => cleanup());

describe('leaving the chat store unloaded on startup', () => {
  it('skips loading conversations when no chats are saved', async () => {
    const { result } = renderHook(() => useChatIndex(true));
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    expect(result.current.chats).toEqual([]);
    expect(loadConversations).not.toHaveBeenCalled();
  });

  it('still loads and lists saved chats, including a legacy v1 chat', async () => {
    localStorage.setItem(LEGACY_CHAT_KEY, JSON.stringify([{ role: 'user', content: 'Legacy question', at: 1_000 }]));
    const { result } = renderHook(() => useChatIndex(true));
    await waitFor(() => expect(result.current.chats).toHaveLength(1));
    expect(result.current.chats[0]?.title).toBe('Legacy question');
    expect(loadConversations).toHaveBeenCalledTimes(1);
  });
});
