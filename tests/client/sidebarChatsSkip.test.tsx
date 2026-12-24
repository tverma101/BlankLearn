// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CONVERSATIONS_KEY, LEGACY_CHAT_KEY } from '../../src/client/ai/chatKeys';

const { moduleLoaded, loadConversations } = vi.hoisted(() => ({
  moduleLoaded: vi.fn(),
  loadConversations: vi.fn()
}));

vi.mock('../../src/client/ai/conversations', () => {
  moduleLoaded();
  return { loadConversations };
});

async function expectNoChatImport() {
  const { useChatIndex } = await import('../../src/client/ai/chatIndex');
  const { result } = renderHook(() => useChatIndex(true));
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
  expect(result.current.chats).toEqual([]);
  expect(moduleLoaded).not.toHaveBeenCalled();
  expect(loadConversations).not.toHaveBeenCalled();
}

beforeEach(() => {
  vi.resetModules();
  localStorage.clear();
  moduleLoaded.mockClear();
  loadConversations.mockReset();
});
afterEach(() => cleanup());

describe('leaving the chat store unloaded on startup', () => {
  it('does not import the conversation store when no chats are saved', async () => {
    await expectNoChatImport();
  });

  it('does not import the conversation store when the v2 list is explicitly empty', async () => {
    localStorage.setItem(CONVERSATIONS_KEY, '[]');
    await expectNoChatImport();
  });

  it('does not import the conversation store when the legacy list is explicitly empty', async () => {
    localStorage.setItem(LEGACY_CHAT_KEY, '[]');
    await expectNoChatImport();
  });
});
