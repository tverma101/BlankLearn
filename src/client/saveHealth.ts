/**
 * Storage writes the browser refused (#193). A refused write is remembered by
 * key so the app can say the work isn't saved, include it in a backup export,
 * and retry once the learner frees space. Nothing here is ever sent anywhere.
 */

import { useSyncExternalStore } from 'react';
import { clientStorage, libraryEpochStale, onClientStorageWriteFailure, subscribeLibraryEpoch } from './clientStorage';

export type SaveProblem = 'quota' | 'blocked' | 'oversize';

type StorageLike = Pick<Storage, 'setItem' | 'removeItem'>;
/** Produces the value to store now (null removes the key), so a retry writes the latest. */
type Value = () => string | null;
type Write = { value: Value; onSaved?: () => void };

const pending = new Map<string, Write>();
let problem: SaveProblem | null = null;
const listeners = new Set<() => void>();
/**
 * Keys whose oversize journal marker survived a close (D3): the large value
 * itself was never journaled, so there is nothing to retry — the banner
 * names the kind of item that may not have saved, and Retry acknowledges it.
 */
const oversizeKeys: string[] = [];

function defaultStorage(): StorageLike | null {
  return clientStorage;
}

// IndexedDB writes finish after the synchronous store APIs return. A failure
// re-enters the same recovery path as a synchronous refusal, retrying the
// newest cached value rather than the bytes that happened to fail first.
/** Record a leftover oversize marker for `key` (D3): banner, but nothing to retry. */
export function reportOversize(key: string): void {
  if (!oversizeKeys.includes(key)) oversizeKeys.push(key);
  setProblem('oversize');
}

onClientStorageWriteFailure((key, error) => {
  if (problemOf(error) === 'oversize') {
    reportOversize(key);
    return;
  }
  pending.set(key, { value: () => clientStorage.getItem(key) });
  setProblem(problemOf(error));
});

function setProblem(next: SaveProblem | null) {
  if (next === problem) return;
  problem = next;
  listeners.forEach((listener) => listener());
}

/** Quota errors differ by browser; anything else means storage is blocked. */
export function problemOf(error: unknown): SaveProblem {
  if ((error as { name?: unknown } | null)?.name === 'OversizeJournal') return 'oversize';
  if (!(error instanceof DOMException)) return 'blocked';
  return error.name === 'QuotaExceededError' || error.name === 'NS_ERROR_DOM_QUOTA_REACHED' || error.code === 22 || error.code === 1014
    ? 'quota'
    : 'blocked';
}

/** Write one key. On refusal the write is kept to retry, and false is returned. */
export function persist(key: string, value: Value, onSaved?: () => void, store: StorageLike | null = defaultStorage()): boolean {
  try {
    if (!store) throw new Error('No storage');
    const text = value();
    if (text === null) store.removeItem(key);
    else store.setItem(key, text);
  } catch (error) {
    pending.set(key, { value, onSaved });
    // The latest refusal names the cause.
    setProblem(problemOf(error));
    return false;
  }
  pending.delete(key);
  onSaved?.();
  if (pending.size === 0 && oversizeKeys.length === 0) setProblem(null);
  return true;
}

/** Drop a waiting write whose data was deleted, so a retry can't bring it back. */
export function forgetWrite(key: string): void {
  if (!pending.delete(key)) return;
  if (pending.size === 0 && oversizeKeys.length === 0) setProblem(null);
}

/** Try every refused write again. True when everything is now saved. */
export function retryUnsaved(store: StorageLike | null = defaultStorage()): boolean {
  for (const [key, write] of [...pending]) persist(key, write.value, write.onSaved, store);
  // An oversize marker holds nothing to retry; pressing Retry acknowledges it.
  // With nothing left waiting, any banner (even a later quota one) clears.
  if (pending.size === 0) {
    oversizeKeys.length = 0;
    setProblem(null);
  }
  return pending.size === 0;
}

/** The value a refused write is waiting to store under this key, if any. */
export function unsavedValue(key: string): string | null {
  return pending.get(key)?.value() ?? null;
}

/** Whether a refused write or unverified oversize marker remains for this key. */
export function hasUnconfirmedSave(key: string): boolean {
  return pending.has(key) || oversizeKeys.includes(key);
}

/** The refused writes' current values, so a backup export can include unsaved work. */
export function unsavedEntries(): Record<string, string> {
  const entries: Record<string, string> = {};
  pending.forEach((write, key) => {
    try {
      const text = write.value();
      if (text !== null) entries[key] = text;
    } catch {
      // A value that can't be built is left out.
    }
  });
  return entries;
}

export function currentSaveProblem(): SaveProblem | null {
  return problem;
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useSaveProblem(): SaveProblem | null {
  return useSyncExternalStore(subscribe, currentSaveProblem, currentSaveProblem);
}

/** Plain-language kinds for the keys an oversize marker named (D3). */
const OVERSIZE_KINDS: Record<string, string> = {
  v1: 'open set',
  recent: 'list of sets',
  set: 'set',
  media: 'card image',
  notes: 'note',
  quizzes: 'quiz',
  decks: 'presentation',
  folders: 'folder',
  chat: 'chat',
  create: 'Create item'
};

/** The kind of item an oversize report names, or null when none is pending. */
export function oversizeKind(): string | null {
  if (oversizeKeys.length === 0) return null;
  const kinds = new Set(oversizeKeys.map((key) => OVERSIZE_KINDS[key.split(':')[1] ?? ''] ?? 'item'));
  return kinds.size === 1 ? [...kinds][0]! : 'item';
}

export function useOversizeKind(): string | null {
  return useSyncExternalStore(subscribe, oversizeKind, oversizeKind);
}

/** True when this tab's library was replaced in another tab (D2). */
export function useLibraryReplaced(): boolean {
  return useSyncExternalStore(subscribeLibraryEpoch, libraryEpochStale, libraryEpochStale);
}

/** Tests only: forget every refused write. */
export function resetSaveHealth(): void {
  pending.clear();
  oversizeKeys.length = 0;
  setProblem(null);
}
