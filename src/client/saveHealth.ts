/**
 * Storage writes the browser refused (#193). A refused write is remembered by
 * key so the app can say the work isn't saved, include it in a backup export,
 * and retry once the learner frees space. Nothing here is ever sent anywhere.
 */

import { useSyncExternalStore } from 'react';
import { clientStorage, onClientStorageWriteFailure } from './clientStorage';

export type SaveProblem = 'quota' | 'blocked';

type StorageLike = Pick<Storage, 'setItem' | 'removeItem'>;
/** Produces the value to store now (null removes the key), so a retry writes the latest. */
type Value = () => string | null;
type Write = { value: Value; onSaved?: () => void };

const pending = new Map<string, Write>();
let problem: SaveProblem | null = null;
const listeners = new Set<() => void>();

function defaultStorage(): StorageLike | null {
  return clientStorage;
}

// IndexedDB writes finish after the synchronous store APIs return. A failure
// re-enters the same recovery path as a synchronous refusal, retrying the
// newest cached value rather than the bytes that happened to fail first.
onClientStorageWriteFailure((key, error) => {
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
  if (pending.size === 0) setProblem(null);
  return true;
}

/** Drop a waiting write whose data was deleted, so a retry can't bring it back. */
export function forgetWrite(key: string): void {
  if (!pending.delete(key)) return;
  if (pending.size === 0) setProblem(null);
}

/** Try every refused write again. True when everything is now saved. */
export function retryUnsaved(store: StorageLike | null = defaultStorage()): boolean {
  for (const [key, write] of [...pending]) persist(key, write.value, write.onSaved, store);
  return pending.size === 0;
}

/** The value a refused write is waiting to store under this key, if any. */
export function unsavedValue(key: string): string | null {
  return pending.get(key)?.value() ?? null;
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

/** Tests only: forget every refused write. */
export function resetSaveHealth(): void {
  pending.clear();
  setProblem(null);
}
