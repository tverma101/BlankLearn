/** Runs account sync in the browser: when to sync, one tab at a time, and what to say about it. The syncing itself is core.ts. */
import { checkSession, keyLock, setKeyLock, setSyncStatus, syncStatus, type SignedIn } from '../account';
import {
  clientStorage,
  clientStorageKind,
  libraryEpochStale,
  onLocalStorageChange,
  rereadClientStorage,
  storedDurably,
  writeSyncedValue
} from '../clientStorage';
import { onKeyEdit } from '../ai/keyStore';
import { readCode, saveCode } from '../ai/keyVault';
import { SETTINGS_KEY } from '../settings';
import { bases } from './bases';
import { COLLECTIONS, MARKER_KEY, MEDIA, PROGRESS, readMarker, SyncCore, SyncStop, syncs, type Library, type Page, type Remote } from './core';
import { leaveKeys, sharePasskey, startOver, syncKeys, unlockKeys, unsyncedKeys, type KeyRemote } from './keys';
import { addPasskey, newCode, openPasskey } from './lock';

/** On this device only, and outside the library so clearing the library doesn't turn sync back on. */
const OFF_KEY = 'blanklearn-sync-off';
const AFTER_EDIT_MS = 4_000;
const AFTER_EDIT_MAX_MS = 30_000;
/** How often an open page looks for other devices' changes: often while notes are changing, and otherwise rarely (the free plan counts requests). */
const POLL_MS = 15_000;
const POLL_QUIET_MS = 60_000;
const ACTIVE_MS = 5 * 60_000;
const RETRY_MS = [15_000, 30_000, 60_000, 120_000, 300_000];

let applying = false;
const library: Library = {
  get: (key) => clientStorage.getItem(key),
  set: (key, value) => {
    applying = true;
    lastChange = Date.now();
    try {
      writeSyncedValue(key, value);
    } finally {
      applying = false;
    }
  },
  keys: () => Array.from({ length: clientStorage.length }, (_, i) => clientStorage.key(i) ?? ''),
  stored: storedDurably,
  reread: rereadClientStorage
};

class RequestFailed extends Error {
  constructor(readonly status: number) {
    super(`Sync answered ${status}`);
  }
}

/** The version of the account's AI keys, as the last answer had it. */
let keysAt: number | undefined;

function remoteFor(account: string, active = () => true): Remote & KeyRemote {
  const send = async <T>(path: string, body?: string | null): Promise<T> => {
    if (!active()) throw new SyncStop('paused');
    const response = await fetch(`/api/sync${path}`, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { 'X-Sync-Account': account },
      cache: 'no-store',
      signal: AbortSignal.timeout(60_000),
      ...(body ? { body, keepalive: document.visibilityState === 'hidden' && body.length < 50_000 } : {})
    });
    if (!active()) throw new SyncStop('paused');
    if (response.status === 410) throw new SyncStop('gone');
    if (!response.ok) throw new RequestFailed(response.status);
    const value = (await response.json()) as T;
    if (!active()) throw new SyncStop('paused');
    return value;
  };
  return {
    pull: async (seq, after) => {
      const page = await send<Page>(`?seq=${seq}&after=${encodeURIComponent(after)}`);
      keysAt = page.keys;
      return page;
    },
    one: (key) => send<Page>(`?key=${encodeURIComponent(key)}`),
    open: () => send('/open', null),
    push: (gen, body) => send(`/push?gen=${encodeURIComponent(gen)}`, body),
    pullKeys: () => send('/keys'),
    pushKeys: (gen, base, body) => send(`/keys/push?gen=${encodeURIComponent(gen)}&base=${base}`, body)
  };
}

const coreFor = (account: string, active = () => true) => new SyncCore(library, bases, remoteFor(account, active), account, active);

/** One tab at a time; the others wait their turn. */
const alone = <T>(work: () => Promise<T>): Promise<T> => (navigator.locks ? navigator.locks.request('blanklearn-sync', work) as Promise<T> : work());

function isOff(): boolean {
  try {
    return localStorage.getItem(OFF_KEY) !== null;
  } catch {
    return false;
  }
}
function setOff(off: boolean): void {
  try {
    if (off) localStorage.setItem(OFF_KEY, '1');
    else localStorage.removeItem(OFF_KEY);
  } catch {
    // Blocked storage: the library can't be in IndexedDB either, so nothing syncs.
  }
}

let signedIn: SignedIn | null = null;
let generation = 0;
let core: { account: string; it: SyncCore } | null = null;
/** They pressed Turn on, so an account that wasn't linked here may be now. */
let asked = false;
let running: Promise<void> | null = null;
let again = false;
let timer: ReturnType<typeof setTimeout> | undefined;
let poll: ReturnType<typeof setInterval> | undefined;
let firstEdit = 0;
/** When something last changed, here or elsewhere, and when the last sync began. */
let lastChange = 0;
let lastSync = 0;
let failures = 0;

function soon(ms: number): void {
  clearTimeout(timer);
  timer = setTimeout(() => void syncNow(), ms);
}

async function once(): Promise<void> {
  const account = signedIn?.account;
  // The library was replaced in another tab: this page only knows the old one.
  if (!account || libraryEpochStale()) return;
  if (clientStorageKind() !== 'indexeddb') return setSyncStatus({ state: 'unsupported' });
  if (isOff() || (!readMarker(library) && !signedIn?.sync && !asked)) return setSyncStatus({ state: 'off' });
  if (['off', 'offline', 'retrying'].includes(syncStatus().state)) setSyncStatus({ state: 'syncing' });
  firstEdit = 0;
  lastSync = Date.now();
  const started = generation;
  const active = () => generation === started && signedIn?.account === account && !isOff();
  if (core?.account !== account) core = { account, it: coreFor(account, active) };
  const { it } = core;
  await alone(async () => {
    if (!active()) throw new SyncStop('paused');
    if (!readMarker(library)) {
      // Another tab may have linked it while this one waited.
      await rereadClientStorage();
      if (!readMarker(library)) await it.link();
    }
    await it.sync();
    if (!active()) throw new SyncStop('paused');
    if (keysAt !== undefined) await syncKeys(library, remoteFor(account), keysAt);
  }).catch((error: unknown) => {
    if (!active()) throw new SyncStop('paused');
    throw error;
  });
  if (!active()) return;
  asked = false;
  failures = 0;
  // Signed out, or turned off, while this was under way.
  if (signedIn?.account === account && !isOff()) setSyncStatus({ state: 'synced', tooBig: it.tooBig.size });
}

function failed(error: unknown): void {
  if (!signedIn || isOff()) return;
  if (error instanceof SyncStop) {
    switch (error.reason) {
      case 'paused':
        return;
      case 'gone': case 'other': case 'update': case 'unreadable':
        return setSyncStatus({ state: error.reason });
      case 'full':
        setSyncStatus({ state: 'full' });
        return soon(RETRY_MS.at(-1)!);
      case 'unlinked':
        // The library was cleared or replaced meanwhile. Start over with what is there now.
        return soon(1_000);
      case 'busy':
        return soon(AFTER_EDIT_MS);
      default:
    }
  }
  if (error instanceof RequestFailed && (error.status === 401 || error.status === 409)) return void checkSession();
  setSyncStatus({ state: navigator.onLine === false || error instanceof TypeError ? 'offline' : 'retrying' });
  soon(RETRY_MS[Math.min(failures, RETRY_MS.length - 1)]!);
  failures += 1;
}

/** Sync now, or once more after the sync that is running. */
export function syncNow(): Promise<void> {
  clearTimeout(timer);
  if (running) {
    again = true;
    return running;
  }
  running = once().catch(failed).finally(() => {
    running = null;
    if (!again) return;
    again = false;
    soon(1_000);
  });
  return running;
}

const onEdit = (key: string | null) => {
  if (applying || (key !== null && key !== SETTINGS_KEY && !syncs(key)) || !['synced', 'syncing', 'full'].includes(syncStatus().state)) return;
  const now = Date.now();
  firstEdit ||= now;
  lastChange = now;
  if (syncStatus().state === 'synced') setSyncStatus({ state: 'syncing' });
  // A pause in typing, but not forever for someone who doesn't pause.
  soon(Math.max(0, Math.min(AFTER_EDIT_MS, firstEdit + AFTER_EDIT_MAX_MS - now)));
};
const onHidden = () => {
  // Leaving with edits still waiting for their pause.
  if (document.visibilityState === 'hidden' && firstEdit) void syncNow();
};
let stopListening: (() => void) | null = null;

/** Sync for this session from now on; null after signing out. Called again whenever the session was checked. */
export function follow(next: SignedIn | null): void {
  const changed = next?.account !== signedIn?.account;
  signedIn = next;
  if (changed) {
    generation += 1;
    core = null;
    asked = false;
  }
  if (!next) {
    clearTimeout(timer);
    clearInterval(poll);
    stopListening?.();
    stopListening = null;
    core = null;
    asked = false;
    setSyncStatus({ state: 'off', tooBig: 0 });
    setKeyLock('none');
    return;
  }
  if (!stopListening) {
    const stop = onLocalStorageChange(onEdit);
    const stopKeys = onKeyEdit(() => onEdit(SETTINGS_KEY));
    document.addEventListener('visibilitychange', onHidden);
    poll = setInterval(() => {
      const wait = Date.now() - lastChange < ACTIVE_MS ? POLL_MS : POLL_QUIET_MS;
      if (document.visibilityState === 'visible' && syncStatus().state === 'synced' && Date.now() - lastSync >= wait - 1_000) void syncNow();
    }, POLL_MS);
    stopListening = () => {
      stop();
      stopKeys();
      document.removeEventListener('visibilitychange', onHidden);
    };
  }
  if (changed || !running) void syncNow();
}

export async function turnOn(): Promise<void> {
  setOff(false);
  asked = true;
  // The account's old copy is gone: join whatever is there now instead.
  if (syncStatus().state === 'gone') library.set(MARKER_KEY, null);
  setSyncStatus({ state: 'syncing' });
  await syncNow();
}

/** Stop on this device. The notes here and in the account both stay. */
export function turnOff(): void {
  generation += 1;
  core = null;
  asked = false;
  setOff(true);
  clearTimeout(timer);
  setSyncStatus({ state: 'off', tooBig: 0 });
  setKeyLock('none');
}

/** Delete what the account holds, and stop here so this device doesn't put it back. False if the site couldn't. */
export async function deleteAccountCopy(): Promise<boolean> {
  const account = signedIn?.account;
  if (!account) return false;
  turnOff();
  try {
    return await alone(async () => {
      const response = await fetch('/api/sync/delete', { method: 'POST', headers: { 'X-Sync-Account': account } });
      if (!response.ok) return false;
      library.set(MARKER_KEY, null);
      await storedDurably([MARKER_KEY]);
      return true;
    });
  } catch {
    return false;
  }
}

/** Sync, then count what still isn't in the account. */
export async function leftToSync(): Promise<number> {
  const account = signedIn?.account;
  if (!account) return 1;
  await syncNow();
  if (syncStatus().state !== 'synced') return 1;
  return alone(async () => (await coreFor(account).unsynced()) + syncStatus().tooBig).catch(() => 1);
}

/** The notes here came from another account: add them to this one. */
export async function addToThisAccount(): Promise<void> {
  library.set(MARKER_KEY, null);
  await turnOn();
}

/** The notes here came from another account: show this one's instead. Returns how many changes that would lose, and then does nothing. */
export async function showThisAccount(): Promise<number> {
  const marker = readMarker(library);
  if (marker) {
    const lost = await alone(async () => (await coreFor(marker.account).unsynced()) + (await unsyncedKeys(library))).catch(() => 1);
    if (lost) return lost;
    // Before the marker goes, or they would be taken into this account.
    await alone(() => leaveKeys(library));
  }
  const synced = new Set([MARKER_KEY, 'blanklearn:v1', ...COLLECTIONS.map((one) => one.key)]);
  for (const key of library.keys()) if (synced.has(key) || key.startsWith(PROGRESS) || key.startsWith(MEDIA)) library.set(key, null);
  await storedDurably([MARKER_KEY]);
  await turnOn();
  return 0;
}

/** The code that opens the synced AI keys, to give to another device. */
export const keyCode = async (): Promise<string | null> => (signedIn?.account ? readCode(signedIn.account) : null);

/** Open the account's AI keys here with a code from another device. False if it isn't the right one. */
export async function openKeys(code: string): Promise<boolean> {
  if (!(await alone(() => unlockKeys(library, code)))) return false;
  await syncNow();
  return true;
}
export const openKeysWithPasskey = async (): Promise<boolean> => openKeys(await openPasskey(keyLock().passkeys));

export async function addKeyPasskey(): Promise<boolean> {
  const account = signedIn?.account;
  const known = await keyCode();
  if (!account || (!known && keyLock().state !== 'none')) return false;
  const code = known ?? newCode();
  const passkey = await addPasskey(code, account, signedIn?.email ?? 'BlankLearn');
  const added = await alone(async () => {
    // A sync may have made the account's code while they were asked.
    const now = await readCode(account);
    if (now !== null && now !== code) return false;
    if (now === null) await saveCode(account, code);
    return (await readCode(account)) === code && sharePasskey(library, remoteFor(account), passkey);
  });
  await syncNow();
  return added;
}

export async function replaceKeys(): Promise<boolean> {
  const account = signedIn?.account;
  if (!account || !(await alone(() => startOver(library, remoteFor(account))))) return false;
  await syncNow();
  return true;
}
