/**
 * A list of records kept under one browser-storage key, shared by every screen.
 * Storage is the source of truth, so another tab's changes show up here and a
 * write only ever changes the records it names. A refused write stays in
 * memory and is retried through saveHealth.
 */

import { useSyncExternalStore } from 'react';
import { clientStorage } from './clientStorage';
export { clientStorage };
import { persist } from './saveHealth';

type Row = { id: string };

export type Collection<T extends Row> = {
  readonly key: string;
  all: () => readonly T[];
  get: (id: string) => T | undefined;
  /** Add or replace records by id. */
  put: (...rows: T[]) => void;
  /** Change one record; does nothing when it's gone. */
  change: (id: string, change: (row: T) => T) => void;
  remove: (...ids: string[]) => void;
  subscribe: (listener: () => void) => () => void;
  /** The list, re-rendering when it changes. */
  useAll: () => readonly T[];
};

/** A short id no other record is likely to have. */
export function newId(now = Date.now()): string {
  const random = new Uint32Array(1);
  globalThis.crypto.getRandomValues(random);
  return `${now.toString(36)}${(random[0] ?? 0).toString(36).padStart(7, '0')}`;
}

export const ID_PATTERN = /^[a-z0-9]{6,24}$/;

/** `parse` checks one stored record field by field and returns null to skip it. */
export function createCollection<T extends Row>(key: string, parse: (value: unknown) => T | null): Collection<T> {
  let raw: string | null | undefined;
  let rows: readonly T[] = [];
  /** Changes a refused write left out of storage. */
  const unsaved = new Map<string, T | null>();
  const listeners = new Set<() => void>();
  // A storage-cleared broadcast (key null) fires only for delete-everything
  // and backup restore (W3-06): this tab's unsaved rows were written against
  // the library being replaced, so they are dropped here rather than
  // re-committed over the cleared/restored data on the next save. Registered
  // at creation, not on subscribe, so an unmounted store drops them too.
  try {
    globalThis.window?.addEventListener('storage', (event: StorageEvent) => {
      // Invalidating `raw` too: the next read re-decodes storage without the
      // dropped changes, even when the stored text itself did not change.
      if (event.key === null) {
        unsaved.clear();
        raw = undefined;
      }
    });
  } catch {
    // No window (a worker): cross-tab storage events cannot arrive anyway.
  }

  const read = (): string | null => {
    try {
      return clientStorage.getItem(key);
    } catch {
      return null;
    }
  };
  const decode = (text: string | null): T[] => {
    let value: unknown;
    try {
      value = text ? JSON.parse(text) : [];
    } catch {
      value = [];
    }
    return (Array.isArray(value) ? value : []).map(parse).filter((row): row is T => row !== null);
  };
  const apply = (base: readonly T[], changes: ReadonlyMap<string, T | null>): T[] => {
    const seen = new Set<string>();
    const kept = base.flatMap((row) => {
      if (!changes.has(row.id)) return [row];
      seen.add(row.id);
      const next = changes.get(row.id);
      return next ? [next] : [];
    });
    const added = [...changes].flatMap(([id, row]) => (row && !seen.has(id) ? [row] : []));
    return [...added, ...kept];
  };
  const refresh = () => {
    const text = read();
    if (text === raw) return;
    raw = text;
    rows = apply(decode(text), unsaved);
  };
  const all = () => {
    refresh();
    return rows;
  };
  const commit = (changes: ReadonlyMap<string, T | null>) => {
    if (!changes.size) return;
    changes.forEach((row, id) => unsaved.set(id, row));
    // Merge from the rows already in memory (refresh parses the stored text
    // only when another tab changed it) instead of decoding the whole
    // stored list before the write and again after it: typing in a large
    // note used to JSON-parse and re-validate every record twice per
    // keystroke. The value function re-merges on a save-health retry, so a
    // retry still writes the newest stored list plus these changes. Rows
    // keep the callers' objects, as the refused-write path already did;
    // the next external change re-decodes through parse as before.
    let list: readonly T[] = rows;
    persist(
      key,
      () => {
        refresh();
        list = apply(rows, unsaved);
        return list.length ? JSON.stringify(list) : null;
      },
      () => unsaved.clear()
    );
    raw = read();
    rows = list;
    listeners.forEach((listener) => listener());
  };
  const subscribe = (listener: () => void) => {
    const onStorage = (event: StorageEvent) => {
      if (event.key === null) {
        unsaved.clear();
        raw = undefined;
      }
      if (event.key === key || event.key === null) listener();
    };
    listeners.add(listener);
    globalThis.window?.addEventListener('storage', onStorage);
    return () => {
      listeners.delete(listener);
      globalThis.window?.removeEventListener('storage', onStorage);
    };
  };

  return {
    key,
    all,
    get: (id) => all().find((row) => row.id === id),
    put: (...next) => commit(new Map(next.map((row) => [row.id, row]))),
    change: (id, change) => {
      const row = all().find((r) => r.id === id);
      if (!row) return;
      const next = change(row);
      // Callers return the same row to mean "nothing changed" (for example
      // recordQuizOutcomes); do not rewrite the collection or notify screens.
      if (next === row) return;
      commit(new Map([[id, next]]));
    },
    remove: (...ids) => {
      const present = new Set(all().map((r) => r.id));
      const removed = ids.filter((id) => present.has(id));
      if (removed.length) commit(new Map(removed.map((id) => [id, null])));
    },
    subscribe,
    useAll: () => useSyncExternalStore(subscribe, all, all)
  };
}
