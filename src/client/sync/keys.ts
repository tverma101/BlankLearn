/**
 * AI keys on every signed-in device: each key the learner saved, together with
 * its connection (provider, address, chosen models), which it is no use without.
 * A key and the address it is sent to are always taken as one, never mixed.
 *
 * Much smaller than the library, so all of it is one value, locked with a code
 * only the learner's devices have (lock.ts). Without that code this device
 * leaves both its own keys and the account's as they are.
 * The rules are the library's (core.ts): a write names the version it was made
 * from, and only what differs from the last agreed version is a change.
 */
import { MAX_CONNECTIONS, newConnection, parseConnection, resolveChoice, type AiConnection } from '../ai/connections';
import { adoptKey, keysVersion, loadKeys } from '../ai/keyStore';
import { setKeyLock } from '../account';
import { agreedKeys, dropCode, OFFERED, readCode, saveAgreedKeys, saveCode, type Agreed, type Passkey } from '../ai/keyVault';
import { parseSettings, SETTINGS_KEY } from '../settings';
import { readMarker, SyncStop, type Library, type Marker } from './core';
import { cleanCode, lockFor, newCode, type Lock } from './lock';
import { canonical, isJson } from './merge';

export interface KeyRemote {
  pullKeys(): Promise<{ v: number; value: string | null }>;
  pushKeys(gen: string, base: number, body: string): Promise<{ v: number | null }>;
}
/** What the account holds. `lock` names the code that opens `keys`; each passkey can open that code. */
type Held = { lock: string; keys: string; passkeys: Passkey[] };
/** `print` tells two versions apart without keeping a key to compare with. */
export type KeyItem = { connection: AiConnection; key: string; print: string };
type Items = Map<string, KeyItem>;

/** The parts that travel: a model list or test result is each device's own. */
const shared = ({ type, name, baseUrl, picked, defaultModel, disabled }: AiConnection, key: string) => ({ type, name, baseUrl, picked, defaultModel, disabled, key });

async function item(connection: AiConnection, key: string): Promise<KeyItem> {
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(canonical(shared(connection, key))));
  return { connection, key, print: Array.from(new Uint8Array(hash), (byte) => byte.toString(16).padStart(2, '0')).join('') };
}

const sameServer = (a: AiConnection, b: AiConnection) => a.type === b.type && a.baseUrl === b.baseUrl;

/** Both sides brought together. `seen` holds the print each connection had when they last agreed. */
export function mergeKeys(seen: Readonly<Record<string, string>>, mine: Items, theirs: Items): Items {
  const out: Items = new Map();
  const both: KeyItem[] = [];
  for (const id of new Set([...mine.keys(), ...theirs.keys()])) {
    const [here, there, was] = [mine.get(id), theirs.get(id), seen[id]];
    const take = (one: KeyItem | undefined) => void (one && out.set(id, one));
    if (here?.print === there?.print || there?.print === was) take(here);
    else if (!here || here.print === was) take(there);
    else if (!there) take(here);
    else if (sameServer(here.connection, there.connection) && here.key === there.key) take(there);
    // A key forgotten on one side stays forgotten; a device that never had one gets it.
    else if (sameServer(here.connection, there.connection) && !here.key) take(was ? here : there);
    else if (sameServer(here.connection, there.connection) && !there.key) take(was ? there : here);
    else {
      take(there);
      both.push(here);
    }
  }
  // Two different keys or servers under one name: keep both.
  for (const { connection, key } of both) {
    const { id, name } = newConnection(connection.type, [...mine.values(), ...theirs.values(), ...out.values()].map((one) => one.connection));
    out.set(id, { connection: { ...connection, id, name: connection.name === theirs.get(connection.id)?.connection.name ? name : connection.name }, key, print: '' });
  }
  return out;
}

type Here = { raw: string | null; version: number; items: Items; seen: Record<string, string>; v: number; passkeys: Passkey[]; changes: number };

/** This device's connections and what it last agreed on; null when the keys can't be read, or were just all forgotten. */
async function readHere(library: Library, token: string): Promise<Here | null> {
  let saved: Awaited<ReturnType<typeof loadKeys>>;
  let version: number;
  do {
    version = keysVersion();
    saved = await loadKeys();
  } while (version !== keysVersion());
  if (!saved) return null;
  const agreed: Agreed | undefined = await agreedKeys();
  const raw = library.get(SETTINGS_KEY);
  let readable = false;
  try {
    readable = isJson(JSON.parse(raw ?? 'null'));
  } catch {
    // Settings that can't be read have not removed anything.
  }
  const known = agreed?.token === token && readable ? agreed : null;
  const seen = { ...known?.seen };
  const items: Items = new Map();
  let changes = 0;
  for (const connection of parseSettings(raw).ai.connections) {
    const { id } = connection;
    if (saved.get(id) === '') {
      // Stored but unreadable, which is not forgotten: fetch it again.
      delete seen[id];
      changes += 1;
    }
    const one = await item(connection, saved.get(id) ?? '');
    items.set(id, one);
    if ((one.key || seen[id]) && one.print !== seen[id]) changes += 1;
  }
  changes += Object.keys(seen).filter((id) => !items.has(id)).length;
  return { raw, version, items, seen, v: known?.v ?? 0, passkeys: known?.passkeys ?? [], changes };
}

/** The keys inside. `other`: made by a newer version of the app, so passed on as it is. */
async function readThere(text: string): Promise<{ items: Items; other: Record<string, unknown> }> {
  const items: Items = new Map();
  const other: Record<string, unknown> = {};
  const all: unknown = JSON.parse(text);
  for (const [id, row] of Object.entries(isJson(all) ? all : {})) {
    const connection = isJson(row) ? parseConnection({ ...row, id }) : null;
    if (connection && isJson(row) && typeof row.key === 'string') items.set(id, await item(connection, row.key));
    else other[id] = row;
  }
  return { items, other };
}

function readHeld(value: string | null): Held | null {
  if (value === null) return null;
  const held: unknown = JSON.parse(value);
  if (!isJson(held) || typeof held.lock !== 'string' || typeof held.keys !== 'string') return { lock: '', keys: '', passkeys: [] };
  const passkeys = (Array.isArray(held.passkeys) ? held.passkeys : []).filter((one): one is Passkey => isJson(one) && typeof one.id === 'string' && typeof one.code === 'string');
  return { lock: held.lock, keys: held.keys, passkeys };
}

/** What this device last agreed on counts only for the code it was locked with: after a new one, nothing was removed, just not sent yet. */
const agreedAs = (marker: Marker, lock: Lock | null) => `${marker.token} ${lock?.id ?? ''}`;
async function lockHere(marker: Marker): Promise<Lock | null> {
  const code = await readCode(marker.account);
  return code === null ? null : lockFor(code);
}

/** The account's keys, found locked with a code this device doesn't have. */
let closed: { token: string; v: number; held: Held } | null = null;

/** Bring this device and the account together. `v`: the version the account holds. */
export async function syncKeys(library: Library, remote: KeyRemote, v: number): Promise<void> {
  const marker = readMarker(library);
  if (!marker) return;
  for (let tries = 0; tries < 5; tries += 1) {
    let lock = await lockHere(marker);
    const here = await readHere(library, agreedAs(marker, lock));
    if (!here) return;
    if (here.v === v && !here.changes) return setKeyLock(v ? 'open' : 'none', here.passkeys);
    const offered = cleanCode((await readCode(OFFERED)) ?? '');
    if (!offered && closed?.v === v && closed.token === agreedAs(marker, lock)) return setKeyLock('locked', closed.held.passkeys);
    const answer = v ? await remote.pullKeys() : { v, value: null };
    const held = readHeld(answer.value);
    if (held && offered) {
      // Followed a link from another device. Used only if it is this account's.
      await dropCode(OFFERED);
      if ((await lockFor(offered)).id === held.lock) await saveCode(marker.account, offered);
      lock = await lockHere(marker);
      if (held.lock === lock?.id) continue;
    }
    const inside = held ? held.lock === lock?.id && (await lock.open(held.keys).catch(() => null)) : '{}';
    if (!inside) {
      closed = { token: agreedAs(marker, lock), v: answer.v, held: held! };
      return setKeyLock('locked', held!.passkeys);
    }
    if (!lock) {
      // The account's first keys. Kept here before they are sent, or nothing could open them.
      const code = newCode();
      await saveCode(marker.account, code);
      if ((await readCode(marker.account)) !== code) throw new SyncStop('storage');
      lock = await lockFor(code);
    }
    const there = await readThere(inside);
    const merged = mergeKeys(here.seen, here.items, there.items);
    for (const [id, one] of merged) if (!one.print) merged.set(id, await item(one.connection, one.key));

    // Changed or cleared while this waited: start over with what is there now.
    if (library.get(SETTINGS_KEY) !== here.raw || keysVersion() !== here.version) continue;
    if (readMarker(library)?.token !== marker.token) throw new SyncStop('unlinked');
    const kept = await apply(library, here, merged);

    const send = [...merged].filter(([id, one]) => one.key || there.items.has(id) || here.seen[id]);
    const next = { ...there.other, ...Object.fromEntries(send.map(([id, one]) => [id, shared(one.connection, one.key)])) };
    const passkeys = held?.passkeys ?? [];
    let at: number | null = answer.v;
    if (send.length !== there.items.size || send.some(([id, one]) => there.items.get(id)?.print !== one.print)) {
      at = await store(remote, marker, answer.v, { lock: lock.id, keys: await lock.seal(JSON.stringify(next)), passkeys });
    }
    if (at !== null) {
      await saveAgreedKeys({ token: agreedAs(marker, lock), v: at, passkeys, seen: Object.fromEntries(send.filter(([id]) => kept.has(id)).map(([id, one]) => [id, one.print])) });
      return setKeyLock(at ? 'open' : 'none', passkeys);
    }
    // Another device saved first.
    v = Math.max(answer.v, 1);
  }
  throw new SyncStop('full');
}

const store = async (remote: KeyRemote, marker: Marker, base: number, held: Held): Promise<number | null> => (await remote.pushKeys(marker.gen, base, JSON.stringify(held))).v;

/** Try a code for the account's keys. False when it isn't theirs. */
export async function unlockKeys(library: Library, text: string): Promise<boolean> {
  const marker = readMarker(library);
  const code = cleanCode(text);
  if (!marker || !code || !closed || (await lockFor(code)).id !== closed.held.lock) return false;
  await saveCode(marker.account, code);
  closed = null;
  return true;
}

/** Let a passkey open the account's keys as well. With no keys there yet, it opens the ones saved later. */
export async function sharePasskey(library: Library, remote: KeyRemote, passkey: Passkey): Promise<boolean> {
  const marker = readMarker(library);
  const lock = marker && (await lockHere(marker));
  for (let tries = 0; lock && tries < 3; tries += 1) {
    const { v, value } = await remote.pullKeys();
    const held = readHeld(value) ?? { lock: lock.id, keys: await lock.seal('{}'), passkeys: [] };
    if (held.lock !== lock.id) return false;
    if ((await store(remote, marker, v, { ...held, passkeys: [...held.passkeys, passkey].slice(-10) })) !== null) return true;
  }
  return false;
}

/** Nothing opens the account's keys any more: replace them with this device's, under a new code. */
export async function startOver(library: Library, remote: KeyRemote): Promise<boolean> {
  const marker = readMarker(library);
  if (!marker) return false;
  const code = newCode();
  const lock = await lockFor(code);
  const { v } = await remote.pullKeys();
  if ((await store(remote, marker, v, { lock: lock.id, keys: await lock.seal('{}'), passkeys: [] })) === null) return false;
  await saveCode(marker.account, code);
  closed = null;
  return true;
}

/** Put the merged connections and keys on this device. Returns the ids it now has: a list that is full takes no more. */
async function apply(library: Library, here: Here, merged: Items): Promise<Set<string>> {
  const ids = [...[...here.items.keys()].filter((id) => merged.has(id)), ...[...merged.keys()].filter((id) => !here.items.has(id))].slice(0, MAX_CONNECTIONS);
  const changed = [...new Set([...here.items.keys(), ...ids])].filter((id) => !ids.includes(id) || merged.get(id)!.print !== here.items.get(id)?.print);
  if (changed.length) {
    const settings = parseSettings(here.raw);
    const connections = ids.map((id) => {
      const [now, next] = [here.items.get(id)?.connection, merged.get(id)!.connection];
      return now && sameServer(now, next) ? { ...next, models: now.models, fetchedAt: now.fetchedAt, test: now.test } : next;
    });
    // Show which one is used when they haven't chosen, or their choice went away.
    const choice = resolveChoice({ ...settings.ai, connections });
    const active = choice && { connectionId: choice.connection.id, model: choice.model };
    // Together, before anything can wait: a key is never beside another connection's address.
    library.set(SETTINGS_KEY, JSON.stringify({ ...settings, ai: { ...settings.ai, connections, active } }));
    const stored = await Promise.all(changed
      .filter((id) => (merged.get(id)?.key ?? '') !== (here.items.get(id)?.key ?? ''))
      .map((id) => adoptKey(id, ids.includes(id) ? merged.get(id)!.key : '')));
    if (stored.includes(false) || !(await library.stored([SETTINGS_KEY]))(SETTINGS_KEY)) throw new SyncStop('storage');
  }
  return new Set(ids);
}

/** Key changes here that the account this library belongs to doesn't have. */
export async function unsyncedKeys(library: Library): Promise<number> {
  const marker = readMarker(library);
  return (marker && (await readHere(library, agreedAs(marker, await lockHere(marker))))?.changes) || 0;
}

/** Take the account's connections and keys off this device; the account keeps them. */
export async function leaveKeys(library: Library): Promise<void> {
  const marker = readMarker(library);
  const here = marker && (await readHere(library, agreedAs(marker, await lockHere(marker))));
  if (here) await apply(library, here, new Map([...here.items].filter(([id]) => !here.seen[id])));
}
