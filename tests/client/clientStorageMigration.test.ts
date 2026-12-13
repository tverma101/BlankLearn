// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { describe, expect, it, vi } from 'vitest';

const DB_NAME = 'blanklearn-library';
const NOTES_KEY = 'blanklearn:notes:v1';
const SETTINGS_KEY = 'blanklearn:settings:v1';

function putRaw(key: string, value: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open(DB_NAME, 1);
    open.onupgradeneeded = () => open.result.createObjectStore('entries', { keyPath: 'key' });
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const db = open.result;
      const tx = db.transaction('entries', 'readwrite');
      tx.objectStore('entries').put({ key, value });
      tx.oncomplete = () => {
        db.close();
        resolve();
      };
      tx.onerror = () => reject(tx.error);
    };
  });
}

describe('first localStorage migration with another tab (#275)', () => {
  it('never overwrites a value another tab already committed, and keeps a legacy copy written mid-migration', async () => {
    // Another tab finished migrating and committed a newer notes value, but
    // this tab read localStorage before that tab wrote its migration marker.
    const stale = JSON.stringify([{ id: 'note0000', title: 'Stale', body: 'old', folderId: null, createdAt: 1, updatedAt: 1 }]);
    const newer = JSON.stringify([{ id: 'note0001', title: 'Newer', body: 'new', folderId: null, createdAt: 2, updatedAt: 2 }]);
    const late = JSON.stringify({ dailyGoal: 30 });
    await putRaw(NOTES_KEY, newer);
    localStorage.setItem(NOTES_KEY, stale);
    localStorage.setItem(SETTINGS_KEY, JSON.stringify({ dailyGoal: 20 }));

    // A pre-upgrade tab writes settings while this tab is copying.
    const transaction = IDBDatabase.prototype.transaction;
    let wrote = false;
    const spy = vi.spyOn(IDBDatabase.prototype, 'transaction').mockImplementation(function (this: IDBDatabase, names: string | Iterable<string>, mode?: IDBTransactionMode, options?: IDBTransactionOptions) {
      if (mode === 'readwrite' && !wrote) {
        wrote = true;
        localStorage.setItem(SETTINGS_KEY, late);
      }
      return transaction.call(this, names, mode, options);
    });
    try {
      const storage = await import('../../src/client/clientStorage');
      await storage.initClientStorage();
      expect(storage.clientStorage.getItem(NOTES_KEY)).toBe(newer);
      // The untouched legacy copy is removed; the one changed mid-migration stays for the next launch.
      expect(localStorage.getItem(NOTES_KEY)).toBeNull();
      expect(localStorage.getItem(SETTINGS_KEY)).toBe(late);
    } finally {
      spy.mockRestore();
    }

    vi.resetModules();
    const next = await import('../../src/client/clientStorage');
    await next.initClientStorage();
    expect(next.clientStorage.getItem(SETTINGS_KEY)).toBe(late);
    expect(localStorage.getItem(SETTINGS_KEY)).toBeNull();
  });

  it('leaves the old localStorage library usable when IndexedDB cannot open (#275)', async () => {
    const legacy = JSON.stringify([{ id: 'note0000', title: 'Legacy', body: 'still here', folderId: null, createdAt: 1, updatedAt: 1 }]);
    localStorage.setItem(NOTES_KEY, legacy);

    // The open request fails outright (private mode), then the blocked form
    // (another tab holding an older database): both must fall back the same way.
    const failOpen = (fire: 'error' | 'blocked') =>
      vi.spyOn(indexedDB, 'open').mockImplementation((() => {
        const request = {
          error: new Error('IndexedDB unavailable'),
          result: undefined,
          onsuccess: null as null | (() => void),
          onerror: null as null | (() => void),
          onblocked: null as null | (() => void),
          onupgradeneeded: null as null | (() => void)
        };
        queueMicrotask(() => {
          if (fire === 'error') request.onerror?.();
          else request.onblocked?.();
        });
        return request as unknown as IDBOpenDBRequest;
      }) as typeof indexedDB.open);

    for (const fire of ['error', 'blocked'] as const) {
      const spy = failOpen(fire);
      try {
        vi.resetModules();
        const storage = await import('../../src/client/clientStorage');
        await storage.initClientStorage();
        expect(storage.clientStorageKind()).toBe('localstorage');
        expect(storage.clientStorage.getItem(NOTES_KEY)).toBe(legacy);
        const updated = JSON.stringify([{ id: 'note0000', title: 'Legacy', body: 'edited on the fallback', folderId: null, createdAt: 1, updatedAt: 2 }]);
        storage.clientStorage.setItem(NOTES_KEY, updated);
        expect(localStorage.getItem(NOTES_KEY)).toBe(updated);
      } finally {
        spy.mockRestore();
        localStorage.setItem(NOTES_KEY, legacy);
      }
    }
    localStorage.clear();
  });

  it('leaves the old localStorage library usable when the migration write itself fails (#275)', async () => {
    const legacy = JSON.stringify([{ id: 'note0000', title: 'Legacy', body: 'still here', folderId: null, createdAt: 1, updatedAt: 1 }]);
    localStorage.setItem(NOTES_KEY, legacy);

    // IndexedDB opens and reads, but every write is refused (a full disk):
    // the copy that was just written must never be the step that deletes the old one.
    const transaction = IDBDatabase.prototype.transaction;
    const spy = vi.spyOn(IDBDatabase.prototype, 'transaction').mockImplementation(function (this: IDBDatabase, names: string | Iterable<string>, mode?: IDBTransactionMode, options?: IDBTransactionOptions) {
      if (mode === 'readwrite') throw new DOMException('IndexedDB is full', 'QuotaExceededError');
      return transaction.call(this, names, mode, options);
    });
    try {
      vi.resetModules();
      const storage = await import('../../src/client/clientStorage');
      await storage.initClientStorage();
      expect(storage.clientStorageKind()).toBe('localstorage');
      expect(storage.clientStorage.getItem(NOTES_KEY)).toBe(legacy);
      expect(localStorage.getItem(NOTES_KEY)).toBe(legacy);
      const updated = JSON.stringify([{ id: 'note0000', title: 'Legacy', body: 'edited on the fallback', folderId: null, createdAt: 1, updatedAt: 2 }]);
      storage.clientStorage.setItem(NOTES_KEY, updated);
      expect(localStorage.getItem(NOTES_KEY)).toBe(updated);
    } finally {
      spy.mockRestore();
    }
    localStorage.clear();
  });
});
