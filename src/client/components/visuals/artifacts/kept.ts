import { createContext, useCallback, useContext, useRef, useSyncExternalStore } from 'react';

/**
 * What the learner did in an artifact, kept while the app is open: opening
 * the big view, peeking at the source or the reply finishing all remount the
 * drawing, and none of them should undo the learner's work.
 */
const kept = new Map<string, unknown>();
const watching = new Map<string, Set<() => void>>();
const MAX_KEPT = 400;

/** Forget everything (tests). */
export const resetKept = () => kept.clear();

const KeptKey = createContext('');
export const KeptProvider = KeptKey.Provider;

export function useKept<T>(name: string, initial: T): [T, (next: T | ((prev: T) => T)) => void] {
  const key = `${useContext(KeptKey)}\u0000${name}`;
  const start = useRef(initial);
  const subscribe = useCallback(
    (fn: () => void) => {
      const set = watching.get(key) ?? new Set();
      watching.set(key, set.add(fn));
      return () => {
        set.delete(fn);
        if (!set.size) watching.delete(key);
      };
    },
    [key]
  );
  const read = () => (kept.has(key) ? (kept.get(key) as T) : start.current);
  const value = useSyncExternalStore(subscribe, read, read);
  const set = useCallback(
    (next: T | ((prev: T) => T)) => {
      const prev = kept.has(key) ? (kept.get(key) as T) : start.current;
      kept.delete(key);
      kept.set(key, typeof next === 'function' ? (next as (prev: T) => T)(prev) : next);
      if (kept.size > MAX_KEPT) kept.delete(kept.keys().next().value as string);
      watching.get(key)?.forEach((fn) => fn());
    },
    [key]
  );
  return [value, set];
}
