// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { describe, expect, it, vi } from 'vitest';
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

  it('treats a row rewritten with a different key order as unchanged', () => {
    const base = text([{ id: 'a', body: 'x', meta: { n: 1, tags: ['t'] } }]);
    const current = text([{ id: 'a', meta: { tags: ['t'], n: 1 }, body: 'x' }]);
    const next = text([{ id: 'a', body: 'y', meta: { n: 1, tags: ['t'] } }]);
    // The other tab only reordered keys, so this tab's body edit is the one
    // change and the merged row keeps this tab's shape.
    expect(mergeStoredText(base, current, next)).toBe(next);
  });

  it('unions per-set answers when two tabs save study sessions (#2)', () => {
    const sess = (answersBySet: Record<string, unknown>, draftMarkdown: string, sourceMarkdown: string) =>
      JSON.stringify({ version: 1, sourceMarkdown, difficulty: 45, answers: {}, answersBySet, draftMarkdown, grade: null, retryBlankIds: [] });
    const entry = (value: string) => ({ answers: { b1: value }, blanks: [] });
    const base = sess({ setA111111: entry('x') }, 'base draft', 'base notes');
    const current = sess({ setB222222: entry('y') }, 'other tab draft', 'base notes');
    const next = sess({ setA111111: entry('x2') }, 'base draft', 'my notes');
    const merged = JSON.parse(mergeStoredText(base, current, next));
    expect(merged.answersBySet).toEqual({ setB222222: entry('y'), setA111111: entry('x2') });
    // Fields this write left alone take the other tab's value; its own change wins.
    expect(merged.draftMarkdown).toBe('other tab draft');
    expect(merged.sourceMarkdown).toBe('my notes');
  });

  it('keeps the other tab’s nested edit when this tab left the row alone', () => {
    const base = text([{ id: 'a', meta: { n: 1 } }]);
    const current = text([{ id: 'a', meta: { n: 2 } }]);
    const next = text([{ id: 'a', meta: { n: 1 } }]);
    expect(mergeStoredText(base, current, next)).toBe(current);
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

    // A retry of the same cached edit still uses the durable value as its merge
    // base. Otherwise it looks unchanged to the merger and the old value wins.
    let failTransactions = false;
    const transaction = IDBDatabase.prototype.transaction;
    const spy = vi.spyOn(IDBDatabase.prototype, 'transaction').mockImplementation(function (this: IDBDatabase, storeNames: string | Iterable<string>, mode?: IDBTransactionMode, options?: IDBTransactionOptions) {
      if (failTransactions && mode === 'readwrite') throw new DOMException('IndexedDB is full', 'QuotaExceededError');
      return transaction.call(this, storeNames, mode, options);
    });
    try {
      failTransactions = true;
      storage.clientStorage.setItem('blanklearn:library-sort', 'overdue');
      await storage.flushClientStorage();
      expect(await rawValue('blanklearn:library-sort')).toBe('due');
      failTransactions = false;
      storage.clientStorage.setItem('blanklearn:library-sort', 'overdue');
      await storage.flushClientStorage();
      expect(await rawValue('blanklearn:library-sort')).toBe('overdue');
    } finally {
      spy.mockRestore();
    }

    const backupText = buildFullBackup(new Date('2026-01-01T00:00:00Z'), storage.clientStorage);
    const backup = parseFullBackup(backupText);
    expect(backup?.entries[NOTES_KEY]).toBe(notesJson);
    storage.clientStorage.removeItem(NOTES_KEY);
    await storage.flushClientStorage();
    expect(storage.clientStorage.getItem(NOTES_KEY)).toBeNull();

    const supersededWrite = 'blanklearn-journal:v1:testwriter:superseded';
    localStorage.setItem(supersededWrite, JSON.stringify({ v: 1, writer: 'testwriter', seq: 3, time: Date.now(), op: 'put', key: NOTES_KEY, value: legacyJson, base: null }));
    expect(await restoreFullBackup(backup!, storage.clientStorage)).toBe(true);
    expect(localStorage.getItem(supersededWrite)).toBeNull();
    await storage.flushClientStorage();
    expect(storage.clientStorage.getItem(NOTES_KEY)).toBe(notesJson);
    expect(await rawValue(NOTES_KEY)).toBe(notesJson);

    // An untouched old copy that failed to delete is recognised and ignored;
    // it must not overwrite newer IndexedDB work on the next launch.
    localStorage.setItem(NOTES_KEY, legacyJson);
    vi.resetModules();
    const second = await import('../../src/client/clientStorage');
    await second.initClientStorage();
    expect(second.clientStorage.getItem(NOTES_KEY)).toBe(notesJson);
    expect(localStorage.getItem(NOTES_KEY)).toBeNull();

    // A pre-upgrade tab can still write to localStorage after migration. That
    // late write is imported on the next launch rather than stranded (#275).
    const lateJson = JSON.stringify([{ id: 'note0002', title: 'Late', body: 'written by an old tab', folderId: null, createdAt: 2, updatedAt: 2 }]);
    localStorage.setItem(NOTES_KEY, lateJson);
    vi.resetModules();
    const third = await import('../../src/client/clientStorage');
    await third.initClientStorage();
    expect(JSON.parse(third.clientStorage.getItem(NOTES_KEY)!).map((row: { id: string }) => row.id)).toEqual(['note0002', 'note0001']);
    expect(localStorage.getItem(NOTES_KEY)).toBeNull();

    // A journaled save interrupted after deleting one note keeps that deletion:
    // its stored merge base proves note0001 was deliberately removed, not unseen.
    const interruptedEdit = 'blanklearn-journal:v1:testwriter:1';
    localStorage.setItem(interruptedEdit, JSON.stringify({ v: 1, writer: 'testwriter', seq: 1, time: 1, op: 'patch', key: NOTES_KEY, upserts: [], removeIds: ['note0001'], order: ['note0002'] }));
    vi.resetModules();
    const fourth = await import('../../src/client/clientStorage');
    await fourth.initClientStorage();
    expect(JSON.parse(fourth.clientStorage.getItem(NOTES_KEY)!).map((row: { id: string }) => row.id)).toEqual(['note0002']);
    expect(localStorage.getItem(interruptedEdit)).toBeNull();

    // Removing the last record removes the whole key, so the journal operation
    // itself is the only deletion evidence. It still replays after a reload.
    const interruptedDelete = 'blanklearn-journal:v1:testwriter:2';
    localStorage.setItem(interruptedDelete, JSON.stringify({ v: 1, writer: 'testwriter', seq: 2, time: 2, op: 'remove', key: NOTES_KEY }));
    vi.resetModules();
    const fifth = await import('../../src/client/clientStorage');
    await fifth.initClientStorage();
    expect(fifth.clientStorage.getItem(NOTES_KEY)).toBeNull();
    expect(await rawValue(NOTES_KEY)).toBeNull();
    expect(localStorage.getItem(interruptedDelete)).toBeNull();

    // A fresh journal from another live tab is replayed for durability and then
    // removed: it is already durable, so keeping it would replay it forever.
    const activeWrite = 'blanklearn-journal:v1:otherwriter:1';
    localStorage.setItem(activeWrite, JSON.stringify({ v: 1, writer: 'otherwriter', seq: 1, time: Date.now(), op: 'put', key: 'blanklearn:settings:v1', value: 'active', base: null }));
    vi.resetModules();
    const sixth = await import('../../src/client/clientStorage');
    await sixth.initClientStorage();
    expect(sixth.clientStorage.getItem('blanklearn:settings:v1')).toBe('active');
    expect(localStorage.getItem(activeWrite)).toBeNull();

    // A write too large for the synchronous journal supersedes the key's older
    // journal entry rather than leaving it to overwrite the committed large edit.
    const journalKeys = () => {
      const keys: string[] = [];
      for (let i = 0; i < localStorage.length; i += 1) {
        const key = localStorage.key(i);
        if (key?.startsWith('blanklearn-journal:v1:')) keys.push(key);
      }
      return keys;
    };
    const largeSort = 'x'.repeat(1_100_000);
    sixth.clientStorage.setItem('blanklearn:library-sort', 'small');
    expect(journalKeys().length).toBe(1);
    sixth.clientStorage.setItem('blanklearn:library-sort', largeSort);
    expect(journalKeys()).toEqual([]);
    await sixth.flushClientStorage();
    expect(await rawValue('blanklearn:library-sort')).toBe(largeSort);

    // If replay itself keeps failing, the entries already saved in IndexedDB
    // still open; the pending journal stays for a later successful launch.
    const failedWrite = 'blanklearn-journal:v1:testwriter:failed';
    localStorage.setItem(failedWrite, JSON.stringify({ v: 1, writer: 'testwriter', seq: 4, time: 4, op: 'put', key: 'blanklearn:settings:v1', value: 'recovered', base: 'active' }));
    let failReplayTransactions = false;
    const realTransaction = IDBDatabase.prototype.transaction;
    const replaySpy = vi.spyOn(IDBDatabase.prototype, 'transaction').mockImplementation(function (this: IDBDatabase, storeNames: string | Iterable<string>, mode?: IDBTransactionMode, options?: IDBTransactionOptions) {
      if (failReplayTransactions && mode === 'readwrite') throw new DOMException('IndexedDB is full', 'QuotaExceededError');
      return realTransaction.call(this, storeNames, mode, options);
    });
    try {
      failReplayTransactions = true;
      vi.resetModules();
      const seventh = await import('../../src/client/clientStorage');
      await seventh.initClientStorage();
      expect(seventh.clientStorageKind()).toBe('indexeddb');
      expect(seventh.clientStorage.getItem('blanklearn:settings:v1')).toBe('active');
      expect(localStorage.getItem(failedWrite)).not.toBeNull();
      failReplayTransactions = false;
    } finally {
      replaySpy.mockRestore();
    }
    vi.resetModules();
    const eighth = await import('../../src/client/clientStorage');
    await eighth.initClientStorage();
    expect(eighth.clientStorage.getItem('blanklearn:settings:v1')).toBe('recovered');
    expect(localStorage.getItem(failedWrite)).toBeNull();
  }, 20_000);
});

describe('clientStorage verification (#275, #286)', () => {
  it('journals a bulk collection write larger than one journal slot and replays it after a crash (#3)', async () => {
    const KEY = 'blanklearn:quizzes:v1';
    const row = (id: string, body: string) => ({ id, title: body, folderId: null, questions: [], createdAt: 1, updatedAt: 1 });
    vi.resetModules();
    const storage = await import('../../src/client/clientStorage');
    await storage.initClientStorage();
    storage.clientStorage.setItem(KEY, JSON.stringify([row('quizbase1', 'v1')]));
    await storage.flushClientStorage();

    const big = Array.from({ length: 400 }, (_, i) => row(`quizbig${i}`, 'x'.repeat(4000) + i));
    const bigText = JSON.stringify(big);
    expect(bigText.length).toBeGreaterThan(1_000_000);
    storage.clientStorage.setItem(KEY, bigText);

    // The recovery copy exists synchronously, split so no slot exceeds the cap,
    // and its parts cover every changed row exactly once.
    const slots: Array<{ upserts: Array<{ id: string }>; removeIds: string[] }> = [];
    for (let i = 0; i < localStorage.length; i += 1) {
      const slotKey = localStorage.key(i);
      const text = slotKey ? localStorage.getItem(slotKey) : null;
      if (!slotKey?.startsWith('blanklearn-journal:v1:') || !text?.includes(KEY)) continue;
      expect(text.length).toBeLessThanOrEqual(1_000_000);
      slots.push(JSON.parse(text) as { upserts: Array<{ id: string }>; removeIds: string[] });
    }
    expect(slots.length).toBeGreaterThan(1);
    expect(new Set(slots.flatMap((slot) => slot.upserts.map((r) => r.id)))).toEqual(new Set(big.map((r) => r.id)));
    expect(slots.flatMap((slot) => slot.removeIds)).toEqual(['quizbase1']);

    // The tab "crashes" before the queued commit lands: transactions refuse,
    // then a fresh module over the same database replays the journal parts.
    const transaction = IDBDatabase.prototype.transaction;
    const spy = vi.spyOn(IDBDatabase.prototype, 'transaction').mockImplementation(function (this: IDBDatabase, storeNames: string | Iterable<string>, mode?: IDBTransactionMode, options?: IDBTransactionOptions) {
      if (mode === 'readwrite') throw new DOMException('IndexedDB is full', 'QuotaExceededError');
      return transaction.call(this, storeNames, mode, options);
    });
    try {
      await storage.flushClientStorage();
    } finally {
      spy.mockRestore();
    }
    vi.resetModules();
    const restarted = await import('../../src/client/clientStorage');
    await restarted.initClientStorage();
    expect(JSON.parse(restarted.clientStorage.getItem(KEY)!).map((r: { id: string }) => r.id)).toEqual(big.map((r) => r.id));
    restarted.clientStorage.removeItem(KEY);
    await restarted.flushClientStorage();
  }, 30_000);

  it('coalesces queued writes to one key instead of one transaction per keystroke (#4)', async () => {
    const KEY = 'blanklearn:coalesce:v1';
    vi.resetModules();
    const storage = await import('../../src/client/clientStorage');
    await storage.initClientStorage();
    storage.clientStorage.setItem(KEY, JSON.stringify([{ id: 'rowone1', text: 'v0' }]));
    await storage.flushClientStorage();

    const transaction = IDBDatabase.prototype.transaction;
    let readWriteTransactions = 0;
    const spy = vi.spyOn(IDBDatabase.prototype, 'transaction').mockImplementation(function (this: IDBDatabase, storeNames: string | Iterable<string>, mode?: IDBTransactionMode, options?: IDBTransactionOptions) {
      if (mode === 'readwrite') readWriteTransactions += 1;
      return transaction.call(this, storeNames, mode, options);
    });
    try {
      for (let i = 1; i <= 20; i += 1) storage.clientStorage.setItem(KEY, JSON.stringify([{ id: 'rowone1', text: `v${i}` }]));
      await storage.flushClientStorage();
    } finally {
      spy.mockRestore();
    }
    // Superseded writes never start; only the newest commits.
    expect(readWriteTransactions).toBeLessThanOrEqual(2);
    expect(JSON.parse((await rawValue(KEY))!)).toEqual([{ id: 'rowone1', text: 'v20' }]);
    expect(JSON.parse(storage.clientStorage.getItem(KEY)!)).toEqual([{ id: 'rowone1', text: 'v20' }]);
    storage.clientStorage.removeItem(KEY);
    await storage.flushClientStorage();
  }, 30_000);

  it('delete everything stays deleted when the tab closes before the flush (#11)', async () => {
    vi.resetModules();
    const storage = await import('../../src/client/clientStorage');
    await storage.initClientStorage();
    storage.clientStorage.setItem(NOTES_KEY, '[{"id":"note0001","body":"keep? no"}]');
    await storage.flushClientStorage();
    expect(await rawValue(NOTES_KEY)).not.toBeNull();

    // Another (closed) tab left a pending put journal behind.
    const otherSlot = 'blanklearn-journal:v1:othertab1:blanklearn%3Anotes%3Av1';
    localStorage.setItem(
      otherSlot,
      JSON.stringify({ v: 1, writer: 'othertab1', seq: 1, time: Date.now(), op: 'put', key: NOTES_KEY, value: '[{"id":"note9999","body":"resurrect"}]', base: null })
    );

    const { deleteAllData } = await import('../../src/client/backup');
    deleteAllData(storage.clientStorage);

    // Synchronously after the call: this tab's clear journal exists and the
    // other tab's pending put is forgotten, not the other way round.
    const journalOps: string[] = [];
    for (let i = 0; i < localStorage.length; i += 1) {
      const key = localStorage.key(i);
      if (!key?.startsWith('blanklearn-journal:v1:')) continue;
      journalOps.push((JSON.parse(localStorage.getItem(key)!) as { op: string }).op);
    }
    expect(journalOps).toContain('clear');
    expect(localStorage.getItem(otherSlot)).toBeNull();

    // The tab "crashes" before the queued wipe lands; the clear replays.
    const transaction = IDBDatabase.prototype.transaction;
    const spy = vi.spyOn(IDBDatabase.prototype, 'transaction').mockImplementation(function (this: IDBDatabase, storeNames: string | Iterable<string>, mode?: IDBTransactionMode, options?: IDBTransactionOptions) {
      if (mode === 'readwrite') throw new DOMException('IndexedDB is full', 'QuotaExceededError');
      return transaction.call(this, storeNames, mode, options);
    });
    try {
      await storage.flushClientStorage();
    } finally {
      spy.mockRestore();
    }
    vi.resetModules();
    const restarted = await import('../../src/client/clientStorage');
    await restarted.initClientStorage();
    expect(restarted.clientStorage.getItem(NOTES_KEY)).toBeNull();
    expect(await rawValue(NOTES_KEY)).toBeNull();
  }, 30_000);

  it('journal replay does not overwrite a newer committed row (#10)', async () => {
    const KEY = 'blanklearn:replay-guard:v1';
    vi.resetModules();
    const storage = await import('../../src/client/clientStorage');
    await storage.initClientStorage();
    const row = (body: string, updatedAt: number) => ({ id: 'replayrow1', title: body, folderId: null, questions: [], createdAt: 1, updatedAt });
    storage.clientStorage.setItem(KEY, JSON.stringify([row('newer', 2000)]));
    await storage.flushClientStorage();
    // A crashed tab's older patch for the same row replays on the next launch.
    localStorage.setItem(
      'blanklearn-journal:v1:othertab1:blanklearn%3Areplay-guard%3Av1',
      JSON.stringify({ v: 1, writer: 'othertab1', seq: 1, time: Date.now(), op: 'patch', key: KEY, upserts: [row('stale', 1000)], removeIds: [], order: ['replayrow1'] })
    );
    vi.resetModules();
    const restarted = await import('../../src/client/clientStorage');
    await restarted.initClientStorage();
    expect(JSON.parse(restarted.clientStorage.getItem(KEY)!)).toEqual([row('newer', 2000)]);
    restarted.clientStorage.removeItem(KEY);
    await restarted.flushClientStorage();
  });


  it('keeps both tabs’ concurrent collection writes instead of overwriting (#275)', async () => {
    const KEY = 'blanklearn:tabs:v1';
    const row = (id: string) => ({ id, text: id });
    vi.resetModules();
    const tabA = await import('../../src/client/clientStorage');
    await tabA.initClientStorage();
    vi.resetModules();
    const tabB = await import('../../src/client/clientStorage');
    await tabB.initClientStorage();

    // Each tab writes its own new row from the same empty base, before either commits.
    tabA.clientStorage.setItem(KEY, JSON.stringify([row('tab-a')]));
    tabB.clientStorage.setItem(KEY, JSON.stringify([row('tab-b')]));
    await tabA.flushClientStorage();
    await tabB.flushClientStorage();

    const durable = JSON.parse((await rawValue(KEY))!) as Array<{ id: string }>;
    expect(new Set(durable.map((r) => r.id))).toEqual(new Set(['tab-a', 'tab-b']));
    tabA.clientStorage.removeItem(KEY);
    await tabA.flushClientStorage();
  });

  it('round-trips a card image through a full backup in IndexedDB mode (#286)', async () => {
    vi.resetModules();
    const storage = await import('../../src/client/clientStorage');
    await storage.initClientStorage();
    const media = await import('../../src/client/media');
    const backup = await import('../../src/client/backup');
    const saved = await media.saveMedia(new File([new Uint8Array([137, 80, 78, 71, 13, 10])], 'cell.png', { type: 'image/png' }), 'cell.png');
    storage.clientStorage.setItem(
      'blanklearn:set:v1:tabtest1',
      JSON.stringify({ edits: { added: [{ term: media.occlusionMarkdown(saved.id, { x: 0.1, y: 0.1, w: 0.2, h: 0.2 }), definition: 'Mitochondria' }] } })
    );
    await storage.flushClientStorage();

    const text = backup.buildFullBackup(new Date('2026-01-01T00:00:00Z'), storage.clientStorage);
    storage.clientStorage.removeItem(media.mediaKey(saved.id));
    storage.clientStorage.removeItem('blanklearn:set:v1:tabtest1');
    await storage.flushClientStorage();
    expect(media.mediaDataUrl(saved.id)).toBeNull();

    const parsed = backup.parseFullBackup(text);
    expect(parsed?.entries[media.mediaKey(saved.id)]).toBeTypeOf('string');
    expect(await backup.restoreFullBackup(parsed!, storage.clientStorage)).toBe(true);
    await storage.flushClientStorage();
    expect(media.mediaDataUrl(saved.id)).toMatch(/^data:image\/png;base64,/);
    expect(storage.clientStorage.getItem('blanklearn:set:v1:tabtest1')).toContain('Mitochondria');
    storage.clientStorage.removeItem(media.mediaKey(saved.id));
    storage.clientStorage.removeItem('blanklearn:set:v1:tabtest1');
    await storage.flushClientStorage();
  });

  it('keeps a per-key version counter across writes, deletes and restarts (#275)', async () => {
    const KEY = 'blanklearn:versions-test:v1';
    vi.resetModules();
    const storage = await import('../../src/client/clientStorage');
    await storage.initClientStorage();

    storage.clientStorage.setItem(KEY, 'one');
    await storage.flushClientStorage();
    const first = storage.clientStorageVersion(KEY);
    expect(first?.version).toBeGreaterThanOrEqual(1);
    expect(typeof first?.updatedAt).toBe('number');

    storage.clientStorage.setItem(KEY, 'two');
    await storage.flushClientStorage();
    expect(storage.clientStorageVersion(KEY)?.version).toBe((first?.version ?? 0) + 1);

    // Deleting keeps the counter as a tombstone, risen by one.
    const before = storage.clientStorageVersion(KEY)!.version;
    storage.clientStorage.removeItem(KEY);
    await storage.flushClientStorage();
    expect(storage.clientStorage.getItem(KEY)).toBeNull();
    expect(storage.clientStorageVersion(KEY)?.version).toBe(before + 1);

    // The counter lives in its own meta row, never in a backup's entries.
    const meta = JSON.parse((await rawValue('__blanklearn_storage_versions_v1'))!) as Record<string, { version: number }>;
    expect(meta[KEY]?.version).toBe(before + 1);
    expect(buildFullBackup(new Date('2026-01-01T00:00:00Z'), storage.clientStorage)).not.toContain('__blanklearn_storage_versions');

    // A fresh module over the same database reads the same counter back.
    vi.resetModules();
    const restarted = await import('../../src/client/clientStorage');
    await restarted.initClientStorage();
    expect(restarted.clientStorageVersion(KEY)?.version).toBe(before + 1);
    expect(restarted.clientStorageVersions().map((row) => row.key)).toContain(KEY);
  });
});

describe('journal replay vs newer committed rows (W3-03)', () => {
  const timed = (body: string, updatedAt: unknown) => ({ id: 'rowone001', body, updatedAt });
  const one = (row: unknown) => JSON.stringify([row]);

  it('keeps the newer committed row when a put journal is older, with or without a base', () => {
    const base = one(timed('v0', 500));
    const current = one(timed('newer', 2000));
    const journalPut = one(timed('stale', 1000));
    expect(JSON.parse(mergeStoredText(base, current, journalPut))[0].body).toBe('newer');
    expect(JSON.parse(mergeStoredText(null, current, journalPut))[0].body).toBe('newer');
  });

  it('keeps the journal row when it is newer than the committed row', () => {
    const base = one(timed('v0', 500));
    const current = one(timed('older', 1000));
    const journalPut = one(timed('newest', 2000));
    expect(JSON.parse(mergeStoredText(base, current, journalPut))[0].body).toBe('newest');
  });

  it('keeps today’s behaviour on equal, missing or non-numeric updatedAt', () => {
    const base = one(timed('v0', 500));
    const current = one(timed('committed', 1000));
    expect(JSON.parse(mergeStoredText(base, current, one(timed('journal', 1000))))[0].body).toBe('journal');
    expect(JSON.parse(mergeStoredText(base, current, one({ id: 'rowone001', body: 'journal' })))[0].body).toBe('journal');
    expect(JSON.parse(mergeStoredText(base, current, one(timed('journal', 'soon'))))[0].body).toBe('journal');
    // A committed row with no numeric updatedAt never blocks the journal either.
    expect(JSON.parse(mergeStoredText(base, one({ id: 'rowone001', body: 'committed' }), one(timed('journal', 1000))))[0].body).toBe('journal');
  });

  it('replay: a patch delete older than the committed row leaves the row standing', async () => {
    const KEY = 'blanklearn:replaydel2:v1';
    vi.resetModules();
    const storage = await import('../../src/client/clientStorage');
    await storage.initClientStorage();
    const journalTime = Date.now();
    const newer = { id: 'rowdel0002', title: 'newer', folderId: null, body: 'newer', createdAt: 1, updatedAt: journalTime + 60_000 };
    storage.clientStorage.setItem(KEY, JSON.stringify([newer]));
    await storage.flushClientStorage();
    localStorage.setItem(
      'blanklearn-journal:v1:othertab1:blanklearn%3Areplaydel2%3Av1',
      JSON.stringify({ v: 1, writer: 'othertab1', seq: 1, time: journalTime, op: 'patch', key: KEY, upserts: [], removeIds: ['rowdel0002'], order: [] })
    );
    vi.resetModules();
    const restarted = await import('../../src/client/clientStorage');
    await restarted.initClientStorage();
    expect(JSON.parse(restarted.clientStorage.getItem(KEY)!)).toEqual([newer]);
    restarted.clientStorage.removeItem(KEY);
    await restarted.flushClientStorage();
  }, 30_000);

  it('replay: a patch delete newer than the committed row still deletes it', async () => {
    const KEY = 'blanklearn:replaydel3:v1';
    vi.resetModules();
    const storage = await import('../../src/client/clientStorage');
    await storage.initClientStorage();
    const older = { id: 'rowdel0003', title: 'older', folderId: null, body: 'older', createdAt: 1, updatedAt: 1000 };
    storage.clientStorage.setItem(KEY, JSON.stringify([older]));
    await storage.flushClientStorage();
    localStorage.setItem(
      'blanklearn-journal:v1:othertab1:blanklearn%3Areplaydel3%3Av1',
      JSON.stringify({ v: 1, writer: 'othertab1', seq: 1, time: Date.now(), op: 'patch', key: KEY, upserts: [], removeIds: ['rowdel0003'], order: [] })
    );
    vi.resetModules();
    const restarted = await import('../../src/client/clientStorage');
    await restarted.initClientStorage();
    expect(JSON.parse(restarted.clientStorage.getItem(KEY)!)).toEqual([]);
    restarted.clientStorage.removeItem(KEY);
    await restarted.flushClientStorage();
  }, 30_000);
});

describe('oversize patch journals keep their deletions (W3-07)', () => {
  it('journals removeIds of a dropped oversize chunk, and replay lands them', async () => {
    const KEY = 'blanklearn:oversize-journal:v1';
    vi.resetModules();
    const storage = await import('../../src/client/clientStorage');
    await storage.initClientStorage();
    const gone1 = { id: 'notegone01', title: 'G1', body: 'v1', folderId: null, createdAt: 1, updatedAt: 1 };
    const gone2 = { id: 'notegone02', title: 'G2', body: 'v1', folderId: null, createdAt: 1, updatedAt: 1 };
    storage.clientStorage.setItem(KEY, JSON.stringify([gone1, gone2]));
    await storage.flushClientStorage();

    const huge = { id: 'notehuge01', title: 'H', body: 'y'.repeat(1_100_000), folderId: null, createdAt: 1, updatedAt: 2 };
    const small = { id: 'notesmall1', title: 'S', body: 'small', folderId: null, createdAt: 1, updatedAt: 2 };
    storage.clientStorage.setItem(KEY, JSON.stringify([huge, small]));

    const slots: Array<{ upserts: Array<{ id: string }>; removeIds: string[] }> = [];
    for (let i = 0; i < localStorage.length; i += 1) {
      const slotKey = localStorage.key(i);
      const text = slotKey ? localStorage.getItem(slotKey) : null;
      if (!slotKey?.startsWith('blanklearn-journal:v1:') || !text?.includes(KEY)) continue;
      slots.push(JSON.parse(text) as { upserts: Array<{ id: string }>; removeIds: string[] });
    }
    // The huge row itself stays unjournaled (out of scope), but both staged
    // deletions survive in a removes-only chunk.
    expect(slots.flatMap((s) => s.upserts.map((r) => r.id))).toEqual(['notesmall1']);
    expect(new Set(slots.flatMap((s) => s.removeIds))).toEqual(new Set(['notegone01', 'notegone02']));

    // Crash before the commit lands; replay applies the small row and the
    // deletions, and the huge row is absent rather than half-present.
    const transaction = IDBDatabase.prototype.transaction;
    const spy = vi.spyOn(IDBDatabase.prototype, 'transaction').mockImplementation(function (this: IDBDatabase, storeNames: string | Iterable<string>, mode?: IDBTransactionMode, options?: IDBTransactionOptions) {
      if (mode === 'readwrite') throw new DOMException('IndexedDB is full', 'QuotaExceededError');
      return transaction.call(this, storeNames, mode, options);
    });
    try {
      await storage.flushClientStorage();
    } finally {
      spy.mockRestore();
    }
    vi.resetModules();
    const restarted = await import('../../src/client/clientStorage');
    await restarted.initClientStorage();
    expect(JSON.parse(restarted.clientStorage.getItem(KEY)!)).toEqual([small]);
    restarted.clientStorage.removeItem(KEY);
    await restarted.flushClientStorage();
  }, 30_000);

  it('a queued put followed by a remove leaves the key absent after the flush (#4)', async () => {
    const KEY = 'blanklearn:put-then-remove:v1';
    vi.resetModules();
    const storage = await import('../../src/client/clientStorage');
    await storage.initClientStorage();
    storage.clientStorage.setItem(KEY, JSON.stringify([{ id: 'rowone1', text: 'queued' }]));
    storage.clientStorage.removeItem(KEY);
    await storage.flushClientStorage();
    expect(storage.clientStorage.getItem(KEY)).toBeNull();
    expect(await rawValue(KEY)).toBeNull();
  }, 30_000);
});
