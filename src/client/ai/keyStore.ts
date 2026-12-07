/**
 * The learner's AI keys live here, in this tab's memory, and nowhere else:
 * never localStorage, sessionStorage, cookies, the URL, a backup or
 * BlankLearn's server. Reloading or closing the tab forgets them.
 *
 * Keys are kept per provider, so switching provider never sends one
 * company's key to another.
 */

import { useSyncExternalStore } from 'react';
import type { ProviderId } from './providers';

const keys = new Map<ProviderId, string>();
const listeners = new Set<() => void>();
let version = 0;

export function getApiKey(provider: ProviderId): string {
  return keys.get(provider) ?? '';
}

export function setApiKey(provider: ProviderId, next: string): void {
  const value = next.trim();
  if (value) keys.set(provider, value);
  else keys.delete(provider);
  version += 1;
  listeners.forEach((l) => l());
}

export function forgetAllKeys(): void {
  keys.clear();
  version += 1;
  listeners.forEach((l) => l());
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

const snapshot = () => version;

/** A provider's key for rendering; components re-render when any key changes. */
export function useApiKey(provider: ProviderId): string {
  useSyncExternalStore(subscribe, snapshot, snapshot);
  return getApiKey(provider);
}
