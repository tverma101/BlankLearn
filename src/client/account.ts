/**
 * Who is signed in, and how account sync is doing. Small, because it is in the
 * first download; the syncing itself (sync/engine.ts) loads once someone is
 * signed in. Only used in builds with Google sign-in.
 */
import { useSyncExternalStore } from 'react';
import type { Passkey } from './ai/keyVault';

/** `account` is there when the site can sync; `sync` when they signed in knowing that it does. */
export type SignedIn = { signedIn: true; email: string | null; account?: string; sync?: boolean };
export type Session = { signedIn: false } | SignedIn;
export type SyncState =
  | 'off' | 'syncing' | 'synced'
  /** Tries again by itself. */
  | 'offline' | 'retrying'
  /** Needs the learner. */
  | 'full' | 'gone' | 'other' | 'update' | 'unreadable'
  /** This browser has nowhere to keep a library safely. */
  | 'unsupported';
export type SyncStatus = { state: SyncState; tooBig: number };

function store<T>(initial: T) {
  let value = initial;
  const listeners = new Set<() => void>();
  return {
    get: () => value,
    set: (next: T) => {
      value = next;
      listeners.forEach((listener) => listener());
    },
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    }
  };
}

const session = store<Session | 'loading' | 'unavailable'>('loading');
const status = store<SyncStatus>({ state: 'off', tooBig: 0 });
export const setSyncStatus = (next: Partial<SyncStatus>): void => {
  const now = status.get();
  if ((next.state ?? now.state) !== now.state || (next.tooBig ?? now.tooBig) !== now.tooBig) status.set({ ...now, ...next });
};
export const syncStatus = status.get;
export const useSyncStatus = (): SyncStatus => useSyncExternalStore(status.subscribe, status.get);
/** Whether what is saved here also goes to an account. */
export const useSyncing = (): boolean => !['off', 'gone', 'other', 'unsupported'].includes(useSyncStatus().state);

/** The AI keys the account holds: none, open on this device, or still locked here. */
export type KeyLock = { state: 'none' | 'open' | 'locked'; passkeys: Passkey[] };
const lock = store<KeyLock>({ state: 'none', passkeys: [] });
export const setKeyLock = (state: KeyLock['state'], passkeys: Passkey[] = []): void => {
  const now = lock.get();
  if (now.state !== state || now.passkeys.map((one) => one.id).join() !== passkeys.map((one) => one.id).join()) lock.set({ state, passkeys });
};
export const keyLock = lock.get;
export const useKeyLock = (): KeyLock => useSyncExternalStore(lock.subscribe, lock.get);

let controller: AbortController | undefined;
/** Ask again who is signed in. What is known stays until there is an answer. */
export async function checkSession(): Promise<void> {
  controller?.abort();
  const next = new AbortController();
  controller = next;
  try {
    const response = await fetch('/api/auth/session', { signal: next.signal, cache: 'no-store' });
    if (!response.ok) throw new Error('Session unavailable');
    const body: Session = await response.json();
    if (typeof body.signedIn !== 'boolean') throw new Error('Invalid session response');
    if (!next.signal.aborted) session.set(body);
  } catch {
    if (!next.signal.aborted && session.get() === 'loading') session.set('unavailable');
  }
}

let watchers = 0;
const recheck = () => void checkSession();
const onVisibility = () => { if (document.visibilityState === 'visible') recheck(); };
/** Follow the session: another tab may sign out, and offline there was no answer yet. */
function watch(listener: () => void): () => void {
  const stop = session.subscribe(listener);
  watchers += 1;
  if (watchers === 1) {
    recheck();
    window.addEventListener('focus', recheck);
    window.addEventListener('pageshow', recheck);
    window.addEventListener('online', recheck);
    document.addEventListener('visibilitychange', onVisibility);
  }
  return () => {
    stop();
    watchers -= 1;
    if (watchers) return;
    controller?.abort();
    window.removeEventListener('focus', recheck);
    window.removeEventListener('pageshow', recheck);
    window.removeEventListener('online', recheck);
    document.removeEventListener('visibilitychange', onVisibility);
  };
}
export const useSession = (): Session | 'loading' | 'unavailable' => useSyncExternalStore(watch, session.get);

/** The syncing code, fetched when it is first needed. */
export const syncEngine = () => import('./sync/engine');

/** Keep the library in step with the account for as long as this page is open. */
export function startSync(): void {
  let started = false;
  watch(() => {
    const now = session.get();
    if (typeof now !== 'object') return;
    const account = now.signedIn && now.account ? now : null;
    if (!account && !started) return;
    started = true;
    void syncEngine().then((engine) => engine.follow(account)).catch(() => setSyncStatus({ state: 'retrying' }));
  });
}
