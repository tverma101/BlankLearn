// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it, vi } from 'vitest';

type Storage = typeof import('../../../src/client/clientStorage');
const NOTES = 'blanklearn:notes:v1';
const note = (body: string, updatedAt: number, id = 'note0001') => ({ id, title: 'Cells', body, updatedAt });
const json = (...rows: unknown[]) => JSON.stringify(rows);
const texts = (storage: Storage) => (JSON.parse(storage.clientStorage.getItem(NOTES) ?? '[]') as Array<{ body: string }>).map((row) => row.body);

/** Another tab of the same browser: its own copy of the module over the same database. */
async function tab(): Promise<Storage> {
  vi.resetModules();
  const storage = await import('../../../src/client/clientStorage');
  await storage.initClientStorage();
  return storage;
}
/** Let the queue start its commit without finishing it. */
const commitUnderWay = () => new Promise((resolve) => setTimeout(resolve, 0));

let a: Storage;
beforeEach(async () => {
  a = await tab();
  a.clientStorage.removeItem(NOTES);
  await a.flushClientStorage();
});

describe('typing while the last keystroke is still being saved', () => {
  it('builds on that keystroke instead of merging with it as another tab’s edit', async () => {
    a.clientStorage.setItem(NOTES, json(note('Great Intro', 1)));
    await a.flushClientStorage();
    for (const [at, body] of ['Great nIntro', 'Great neIntro', 'Great newIntro', 'Great new Intro'].entries()) {
      a.clientStorage.setItem(NOTES, json(note(body, 2 + at)));
      await commitUnderWay();
    }
    await a.flushClientStorage();
    expect(texts(a)).toEqual(['Great new Intro']);
    expect(texts(await tab())).toEqual(['Great new Intro']);
  });

  it('a row added and deleted at once stays deleted', async () => {
    a.clientStorage.setItem(NOTES, json(note('kept', 1)));
    await a.flushClientStorage();
    a.clientStorage.setItem(NOTES, json(note('kept', 1), note('oops', 2, 'note0002')));
    await commitUnderWay();
    a.clientStorage.setItem(NOTES, json(note('kept', 1)));
    await a.flushClientStorage();
    expect(texts(await tab())).toEqual(['kept']);
  });
});

describe('one note changed in two tabs at once', () => {
  it('keeps both texts', async () => {
    a.clientStorage.setItem(NOTES, json(note('Top\n\nEnd', 1)));
    await a.flushClientStorage();
    const b = await tab();
    a.clientStorage.setItem(NOTES, json(note('Top, here\n\nEnd', 2)));
    b.clientStorage.setItem(NOTES, json(note('Top\n\nEnd, there', 3)));
    await Promise.all([a.flushClientStorage(), b.flushClientStorage()]);
    expect(texts(await tab())).toEqual(['Top, here\n\nEnd, there']);
  });
});

describe('what account sync needs from the library', () => {
  it('hears of this tab’s changes, a wipe included', async () => {
    const heard: Array<string | null> = [];
    const stop = a.onLocalStorageChange((key) => heard.push(key));
    a.clientStorage.setItem(NOTES, json(note('one', 1)));
    a.clientStorage.removeItem(NOTES);
    a.clearAllClientStorageEntries();
    stop();
    a.clientStorage.setItem(NOTES, json(note('two', 1)));
    expect(heard).toEqual([NOTES, NOTES, null]);
  });

  it('shows a fetched value on the page as another tab’s change would be', async () => {
    const events: Array<string | null> = [];
    const listen = (event: StorageEvent) => events.push(event.key);
    window.addEventListener('storage', listen);
    a.writeSyncedValue(NOTES, json(note('fetched', 1)));
    window.removeEventListener('storage', listen);
    expect([events, texts(a)]).toEqual([[NOTES], ['fetched']]);
  });

  it('says a value is stored only when the database has it', async () => {
    a.clientStorage.setItem(NOTES, json(note('one', 1)));
    expect((await a.storedDurably([NOTES]))(NOTES)).toBe(true);
    const put = vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(() => {
      throw new DOMException('Full', 'QuotaExceededError');
    });
    try {
      a.clientStorage.setItem(NOTES, json(note('two', 2)));
      expect((await a.storedDurably([NOTES]))(NOTES)).toBe(false);
    } finally {
      put.mockRestore();
    }
  });

  it('rereads what another tab stored without losing what this one just wrote', async () => {
    const b = await tab();
    b.clientStorage.setItem(NOTES, json(note('theirs', 1)));
    b.clientStorage.setItem('blanklearn:folders:v1', json({ id: 'folder01', name: 'Biology' }));
    await b.flushClientStorage();
    a.clientStorage.setItem('blanklearn:folders:v1', json({ id: 'folder02', name: 'Physics' }));
    await a.rereadClientStorage();
    expect(texts(a)).toEqual(['theirs']);
    expect(a.clientStorage.getItem('blanklearn:folders:v1')).toContain('Physics');
  });
});
