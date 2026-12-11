/**
 * The learner's AI keys. The app reads them from this tab's memory; a key the
 * learner asks to remember is also kept, encrypted, in this browser's
 * keyVault. Never in localStorage, sessionStorage, cookies, the URL, a backup
 * or BlankLearn's server.
 *
 * Keys are kept per connection (see settings.ts), so a request only ever
 * carries the key the learner gave for that connection, never one company's
 * key sent to another.
 */

import { useSyncExternalStore } from 'react';
import { canRemember, dropAllKeys, dropKey, rememberedKeys, rememberKey } from './keyVault';

const keys = new Map<string, string>();
const remembered = new Set<string>();
/** Changed here since the app opened, so a slow load can't bring an old key back. */
const touched = new Set<string>();
let allForgotten = false;
const listeners = new Set<() => void>();
let version = 0;
/** Vault work runs one at a time, in the order it was asked for. */
let queue: Promise<unknown> = Promise.resolve();

const changed = () => {
  version += 1;
  listeners.forEach((l) => l());
};

function inOrder(work: () => Promise<void>): Promise<void> {
  if (!canRemember()) return Promise.resolve();
  // Refused storage leaves the key in this tab only, which the key row says.
  const next = queue.then(work).catch(() => undefined);
  queue = next;
  return next;
}

/** Bring back the keys remembered on this device. */
export function loadKeys(): Promise<void> {
  return inOrder(async () => {
    for (const [id, value] of await rememberedKeys()) {
      if (allForgotten || touched.has(id)) continue;
      keys.set(id, value);
      remembered.add(id);
    }
    changed();
  });
}

export function getApiKey(connectionId: string): string {
  return keys.get(connectionId) ?? '';
}

/** Use a key in this tab, and after a reload too when asked to remember it. Empty forgets it. */
export function setApiKey(connectionId: string, next: string, remember = false): void {
  const value = next.trim();
  touched.add(connectionId);
  remembered.delete(connectionId);
  if (value) keys.set(connectionId, value);
  else keys.delete(connectionId);
  changed();
  void inOrder(async () => {
    if (!value || !remember) return dropKey(connectionId);
    await rememberKey(connectionId, value);
    if (keys.get(connectionId) !== value) return;
    remembered.add(connectionId);
    changed();
  });
}

/** Forget every key, here and on this device. Wait for it before reloading the page. */
export function forgetAllKeys(): Promise<void> {
  allForgotten = true;
  keys.clear();
  remembered.clear();
  changed();
  return inOrder(dropAllKeys);
}

/** Whether this connection's key will still be here after a reload. */
export function isRemembered(connectionId: string): boolean {
  return remembered.has(connectionId);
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
