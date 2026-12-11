// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { describe, expect, it } from 'vitest';
import { buildFullBackup, parseFullBackup, restoreFullBackup } from '../../src/client/backup';
import { mergeStoredText } from '../../src/client/clientStorage';

const DB_NAME = 'blanklearn-library';
const NOTES_KEY = 'blanklearn:notes:v1';

function rawValue(key: string): Promise<string | null> {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open(DB_NAME);
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const db = open.result;
      const tx = db.transaction('entries', 'readonly');
      const request = tx.objectStore('entries').get(key);
      request.onsuccess = () => {
        const row = request.result as { value?: string } | undefined;
        resolve(typeof row?.value === 'string' ? row.value : null);
      };
      request.onerror = () => reject(request.error);
      tx.oncomplete = () => db.close();
    };
  });
}

describe('mergeStoredText', () => {
  const row = (id: string, text = id) => ({ id, text });
  const text = (rows: unknown[]) => JSON.stringify(rows);

  it('keeps rows added independently in two tabs', () => {
    expect(mergeStoredText(text([]), text([row('a')]), text([row('b')]))).toBe(text([row('b'), row('a')]));
  });

  it('keeps another tab’s deletion when this tab did not revive that row', () => {
    expect(mergeStoredText(text([row('a'), row('b')]), text([row('a')]), text([row('a'), row('b'), row('c')]))).toBe(text([row('a'), row('c')]));
  });

  it('keeps this tab’s deletion when the other tab did not change that row', () => {
    expect(mergeStoredText(text([row('a'), row('b')]), text([row('a'), row('b')]), text([row('a')]))).toBe(text([row('a')]));
  });
});

describe('clientStorage (#275)', () => {
  it('migrates localStorage once, stores large notes in IndexedDB, and restores them through backup', async () => {
    // About 52 MB as a UTF-16 browser string: past the old shared 5 MB localStorage quota.
    const body = 'notes '.repeat(4_400_000);
    const legacyJson = JSON.stringify([{ id: 'note0000', title: 'Legacy', body: 'legacy', folderId: null, createdAt: 1, updatedAt: 1 }]);
    const notesJson = JSON.stringify([{ id: 'note0001', title: 'Large', body, folderId: null, createdAt: 1, updatedAt: 1 }]);
    localStorage.setItem(NOTES_KEY, legacyJson);
    localStorage.setItem('blanklearn:settings:v1', JSON.stringify({ dailyGoal: 20 }));

    const storage = await import('../../src/client/clientStorage');
    await storage.initClientStorage();

    expect(storage.clientStorageKind()).toBe('indexeddb');
    expect(storage.clientStorage.getItem(NOTES_KEY)).toBe(legacyJson);
    // The copy was read back from IndexedDB before this old copy was removed.
    expect(localStorage.getItem(NOTES_KEY)).toBeNull();
    expect(await rawValue(NOTES_KEY)).toBe(legacyJson);

    storage.clientStorage.setItem(NOTES_KEY, notesJson);
    await storage.flushClientStorage();
    expect(await rawValue(NOTES_KEY)).toBe(notesJson);

    storage.clientStorage.setItem('blanklearn:library-sort', 'due');
    await storage.flushClientStorage();
    expect(await rawValue('blanklearn:library-sort')).toBe('due');

    const backupText = buildFullBackup(new Date('2026-01-01T00:00:00Z'), storage.clientStorage);
    const backup = parseFullBackup(backupText);
    expect(backup?.entries[NOTES_KEY]).toBe(notesJson);
    storage.clientStorage.removeItem(NOTES_KEY);
    await storage.flushClientStorage();
    expect(storage.clientStorage.getItem(NOTES_KEY)).toBeNull();

    expect(await restoreFullBackup(backup!, storage.clientStorage)).toBe(true);
    await storage.flushClientStorage();
    expect(storage.clientStorage.getItem(NOTES_KEY)).toBe(notesJson);
    expect(await rawValue(NOTES_KEY)).toBe(notesJson);
  }, 20_000);
});
