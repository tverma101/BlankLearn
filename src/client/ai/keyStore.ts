/**
 * The learner's AI keys live here, in this tab's memory, and nowhere else:
 * never localStorage, sessionStorage, cookies, the URL, a backup or
 * BlankLearn's server. Reloading or closing the tab forgets them.
 *
 * Keys are kept per connection (see settings.ts), so a request only ever
 * carries the key the learner gave for that connection, never one company's
 * key sent to another.
 */

import { useSyncExternalStore } from 'react';

const keys = new Map<string, string>();
const listeners = new Set<() => void>();
let version = 0;

const changed = () => {
  version += 1;
  listeners.forEach((l) => l());
};

export function getApiKey(connectionId: string): string {
  return keys.get(connectionId) ?? '';
}

export function setApiKey(connectionId: string, next: string): void {
  const value = next.trim();
  if (value) keys.set(connectionId, value);
  else keys.delete(connectionId);
  changed();
}

export function forgetAllKeys(): void {
  keys.clear();
  changed();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

const snapshot = () => version;

/** Re-render when any key is added or forgotten. */
export function useKeys(): void {
  useSyncExternalStore(subscribe, snapshot, snapshot);
}

/** A connection's key for rendering; components re-render when any key changes. */
export function useApiKey(connectionId: string): string {
  useKeys();
  return getApiKey(connectionId);
}
