/**
 * The learner's AI keys. The app reads them from this tab's memory; a key the
 * learner asks to remember is also kept, encrypted, in this browser's
 * keyVault, and while they are signed in and syncing it also goes to their
 * account (sync/keys.ts). Never in localStorage, sessionStorage, cookies, the
 * URL or a backup.
 *
 * Keys are kept per connection (see settings.ts), so a request only ever
 * carries the key the learner gave for that connection, never one company's
 * key sent to another.
 */

import { useSyncExternalStore } from 'react';
import { canRemember, dropAllKeys, dropKey, rememberedKeys, rememberKey } from './keyVault';

const keys = new Map<string, string>();
const remembered = new Set<string>();
/** Changed here and not stored yet, so a slow load can't bring an old key back. */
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

/** Bring back the keys remembered on this device, ones another tab added included. Null if they can't be read now. */
export async function loadKeys(): Promise<Map<string, string> | null> {
  let saved: Map<string, string> | null = null;
  await inOrder(async () => {
    const found = await rememberedKeys();
    let news = false;
    for (const [id, value] of found) {
      if (!value || allForgotten || touched.has(id) || (remembered.has(id) && keys.get(id) === value)) continue;
      keys.set(id, value);
      remembered.add(id);
      news = true;
    }
    if (news) changed();
    saved = found;
  });
  return allForgotten ? null : saved;
}

export function getApiKey(connectionId: string): string {
  return keys.get(connectionId) ?? '';
}

const edits = new Set<() => void>();
/** Hear when the learner has added or forgotten a key, once that is stored. */
export function onKeyEdit(listener: () => void): () => void {
  edits.add(listener);
  return () => void edits.delete(listener);
}

/** Use a key in this tab, and after a reload too when asked to remember it. Empty forgets it. */
export function setApiKey(connectionId: string, next: string, remember = false): void {
  void keep(connectionId, next, remember).then(() => edits.forEach((listener) => listener()));
}

/** Take a key from the account; '' forgets it. False if this browser couldn't store that. */
export async function adoptKey(connectionId: string, next: string): Promise<boolean> {
  if (allForgotten) return false;
  await keep(connectionId, next, true);
  return !touched.has(connectionId);
}

function keep(connectionId: string, next: string, remember: boolean): Promise<void> {
  const value = next.trim();
  touched.add(connectionId);
  remembered.delete(connectionId);
  if (value) keys.set(connectionId, value);
  else keys.delete(connectionId);
  changed();
  return inOrder(async () => {
    if (value && remember) await rememberKey(connectionId, value);
    else await dropKey(connectionId);
    // Changed again meanwhile: that change is next in the queue.
    if ((keys.get(connectionId) ?? '') !== value) return;
    touched.delete(connectionId);
    if (!value || !remember) return;
    remembered.add(connectionId);
    changed();
  });
}

/** Forget every key, here and on this device. Wait for it before reloading the page. `keepCodes`: a signed-in learner's come back from the account. */
export function forgetAllKeys(keepCodes = false): Promise<void> {
  allForgotten = true;
  keys.clear();
  remembered.clear();
  changed();
  return inOrder(() => dropAllKeys(keepCodes));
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
export const keysVersion = snapshot;

/** Re-render when any key is added or forgotten. */
export function useKeys(): void {
  useSyncExternalStore(subscribe, snapshot, snapshot);
}

/** A connection's key for rendering; components re-render when any key changes. */
export function useApiKey(connectionId: string): string {
  useKeys();
  return getApiKey(connectionId);
}
