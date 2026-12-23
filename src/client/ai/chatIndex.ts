/**
 * The chat list the app sidebar shows, shared with Ask AI without parsing the
 * conversation store on every render. Ask AI publishes its titles whenever
 * they change; the sidebar reads them and asks Ask AI to open one.
 */
import { useEffect, useSyncExternalStore } from 'react';
// Types only: the conversation store pulls in the chat code, which stays out of the first load.
import type { Conversation } from './conversations';
import { clientStorage } from '../clientStorage';
import { CONVERSATIONS_KEY, LEGACY_CHAT_KEY } from './chatKeys';

export type ChatEntry = { id: string; title: string; updatedAt: number };
export type ChatIndex = { chats: readonly ChatEntry[]; activeId: string | null };

/** How many recent chats the sidebar lists. Older ones are in Ask AI → History. */
export const SIDEBAR_CHATS = 8;

let index: ChatIndex = { chats: [], activeId: null };
let loaded = false;
let pending: string | null = null;
const listeners = new Set<() => void>();
const openers = new Set<(id: string) => void>();

const emit = () => listeners.forEach((listener) => listener());

function entriesOf(conversations: readonly Conversation[]): ChatEntry[] {
  return conversations
    .filter((c) => c.messages.length > 0)
    .sort((a, b) => b.updatedAt - a.updatedAt)
    .slice(0, SIDEBAR_CHATS)
    .map((c) => ({ id: c.id, title: c.title, updatedAt: c.updatedAt }));
}

/** Ask AI calls this with its conversations (newest first) and the open one. Unchanged lists notify no one. */
export function publishChats(conversations: readonly Conversation[], activeId: string | null): void {
  const chats = entriesOf(conversations);
  loaded = true;
  const same =
    index.activeId === activeId && index.chats.length === chats.length && index.chats.every((c, i) => c.id === chats[i]!.id && c.title === chats[i]!.title && c.updatedAt === chats[i]!.updatedAt);
  if (same) return;
  index = { chats, activeId };
  emit();
}

/** The sidebar asks for a chat. Ask AI opens it at once if it is listening, or on its next mount. */
export function requestChat(id: string): void {
  if (openers.size) openers.forEach((open) => open(id));
  else pending = id;
}

/** Ask AI on mount: the chat the sidebar asked for before it was open, if any. */
export function requestedChat(): string | null {
  return pending;
}

/** Ask AI, once mounted, marks the request handled. */
export function clearRequestedChat(): void {
  pending = null;
}

/** Ask AI listens for sidebar picks while it is the page. */
export function onChatRequest(open: (id: string) => void): () => void {
  openers.add(open);
  return () => openers.delete(open);
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Whether storage holds chat data worth importing. An explicitly empty list is the empty sidebar already. */
function hasSavedChats(): boolean {
  try {
    const v2 = clientStorage.getItem(CONVERSATIONS_KEY);
    if (v2 !== null) {
      const trimmed = v2.trim();
      return trimmed !== '' && trimmed !== '[]';
    }
    const legacy = clientStorage.getItem(LEGACY_CHAT_KEY);
    if (legacy === null) return false;
    const trimmed = legacy.trim();
    return trimmed !== '' && trimmed !== '[]';
  } catch {
    return true;
  }
}

/** The sidebar's view of the chats. The store is read once, in its own chunk, after the first paint. */
export function useChatIndex(enabled = true): ChatIndex {
  const value = useSyncExternalStore(subscribe, () => index, () => index);
  useEffect(() => {
    if (!enabled || loaded) return;
    // A fresh or explicitly emptied library needs neither the parser nor the chat code.
    if (!hasSavedChats()) {
      loaded = true;
      return;
    }
    let live = true;
    void import('./conversations').then(({ loadConversations }) => {
      if (!live || loaded) return;
      loaded = true;
      index = { chats: entriesOf(loadConversations()), activeId: null };
      emit();
    });
    return () => {
      live = false;
    };
  }, [enabled]);
  return value;
}

/** Tests only: forget everything. */
export function resetChatIndex(): void {
  index = { chats: [], activeId: null };
  loaded = false;
  pending = null;
  listeners.clear();
  openers.clear();
}
