/**
 * AI keys on every signed-in device: each key the learner saved, together with
 * its connection (provider, address, chosen models), which it is no use without.
 * A key and the address it is sent to are always taken as one, never mixed.
 *
 * Much smaller than the library, so all of it is one value the server seals.
 * The rules are the library's (core.ts): a write names the version it was made
 * from, and only what differs from the last agreed version is a change.
 */
import { MAX_CONNECTIONS, newConnection, parseConnection, type AiConnection } from '../ai/connections';
import { adoptKey, keysVersion, loadKeys } from '../ai/keyStore';
import { agreedKeys, saveAgreedKeys, type Agreed } from '../ai/keyVault';
import { parseSettings, SETTINGS_KEY } from '../settings';
import { readMarker, SyncStop, type Library } from './core';
import { canonical, isJson } from './merge';

export interface KeyRemote {
  pullKeys(): Promise<{ v: number; value: string | null }>;
  pushKeys(gen: string, base: number, body: string): Promise<{ v: number | null }>;
}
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

type Here = { raw: string | null; version: number; items: Items; seen: Record<string, string>; v: number; changes: number };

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
  return { raw, version, items, seen, v: known?.v ?? 0, changes };
}

/** What the account holds. `other`: made by a newer version of the app, so passed on as it is. */
async function readThere(value: string | null): Promise<{ items: Items; other: Record<string, unknown> }> {
  const items: Items = new Map();
  const other: Record<string, unknown> = {};
  const all: unknown = JSON.parse(value ?? '{}');
  for (const [id, row] of Object.entries(isJson(all) ? all : {})) {
    const connection = isJson(row) ? parseConnection({ ...row, id }) : null;
    if (connection && isJson(row) && typeof row.key === 'string') items.set(id, await item(connection, row.key));
    else other[id] = row;
  }
  return { items, other };
}

/** Bring this device and the account together. `v`: the version the account holds. */
export async function syncKeys(library: Library, remote: KeyRemote, v: number): Promise<void> {
  const marker = readMarker(library);
  if (!marker) return;
  for (let tries = 0; tries < 4; tries += 1) {
    const here = await readHere(library, marker.token);
    if (!here || (here.v === v && !here.changes)) return;
    const answer = v ? await remote.pullKeys() : { v, value: '{}' };
    // The account's copy can't be opened any more: send ours again.
    const seen = answer.value === null ? {} : here.seen;
    const there = await readThere(answer.value);
    const merged = mergeKeys(seen, here.items, there.items);
    for (const [id, one] of merged) if (!one.print) merged.set(id, await item(one.connection, one.key));

    // Changed or cleared while this waited: start over with what is there now.
    if (library.get(SETTINGS_KEY) !== here.raw || keysVersion() !== here.version) continue;
    if (readMarker(library)?.token !== marker.token) throw new SyncStop('unlinked');
    const kept = await apply(library, here, merged);

    const send = [...merged].filter(([id, one]) => one.key || there.items.has(id) || seen[id]);
    const next = { ...there.other, ...Object.fromEntries(send.map(([id, one]) => [id, shared(one.connection, one.key)])) };
    let at: number | null = answer.v;
    if (send.length !== there.items.size || send.some(([id, one]) => there.items.get(id)?.print !== one.print)) {
      at = (await remote.pushKeys(marker.gen, answer.v, JSON.stringify(next))).v;
    }
    if (at !== null) {
      return saveAgreedKeys({ token: marker.token, v: at, seen: Object.fromEntries(send.filter(([id]) => kept.has(id)).map(([id, one]) => [id, one.print])) });
    }
    // Another device saved first.
    v = Math.max(answer.v, 1);
  }
  throw new SyncStop('full');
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
    const active = settings.ai.active && ids.includes(settings.ai.active.connectionId) ? settings.ai.active : null;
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
  return (marker && (await readHere(library, marker.token))?.changes) || 0;
}

/** Take the account's connections and keys off this device; the account keeps them. */
export async function leaveKeys(library: Library): Promise<void> {
  const marker = readMarker(library);
  const here = marker && (await readHere(library, marker.token));
  if (here) await apply(library, here, new Map([...here.items].filter(([id]) => !here.seen[id])));
}
