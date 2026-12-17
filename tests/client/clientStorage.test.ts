// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { describe, expect, it, vi } from 'vitest';
import { buildFullBackup, parseFullBackup, restoreFullBackup } from '../../src/client/backup';
import { mergeAnswersByBlank, mergeStoredText } from '../../src/client/clientStorage';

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

function putRaw(key: string, value: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open(DB_NAME);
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

/**
 * The library epoch currently stored for this database, read from the
 * synchronous record. Journal fixtures that must replay (or must be turned
 * away for their own reason, not the epoch rule) stamp this value; an
 * unstamped entry counts as epoch 0 and is skipped once a replace has
 * advanced the stored epoch.
 */
function currentEpoch(): number {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem('blanklearn:epoch:v1') ?? 'null');
    const epoch = (parsed as { epoch?: unknown } | null)?.epoch;
    return typeof epoch === 'number' ? epoch : 0;
  } catch {
    return 0;
  }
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

  it('merges answers per blank when two tabs study the same set (D1)', () => {
    const sess = (answers: Record<string, string>, answersBySet: Record<string, unknown>) =>
      JSON.stringify({ version: 1, sourceMarkdown: 'notes', difficulty: 45, answers, answersBySet, draftMarkdown: 'draft', grade: null, retryBlankIds: [] });
    const withBlanks = (answers: Record<string, string>, tag: string) => ({ answers, blanks: [{ blankId: tag }] });
    const base = sess(
      { B1: 'base', B2: 'base', B3: 'base', B4: 'base' },
      {
        setA111111: withBlanks({ B1: 'x', B2: 'y', B3: 'z' }, 'base'),
        setB222222: withBlanks({ B1: 'only-base' }, 'base'),
        setC333333: withBlanks({ B1: 'g' }, 'base')
      }
    );
    // The other tab: changed B1 and B4, deleted B3, left B2; in setA changed
    // B2 and deleted B3; setC changed its only blank; regenerated blanks.
    const current = sess(
      { B1: 'theirs', B2: 'base', B4: 'theirs4' },
      {
        setA111111: withBlanks({ B1: 'x', B2: 'theirs2' }, 'stored'),
        setB222222: withBlanks({ B1: 'only-base' }, 'base'),
        setC333333: withBlanks({ B1: 'g2' }, 'stored')
      }
    );
    // This tab: changed B1 and B2, left B3, deleted B4; in setA changed B1
    // only; deleted the setB and setC entries outright.
    const next = sess(
      { B1: 'mine', B2: 'mine2', B3: 'base' },
      { setA111111: withBlanks({ B1: 'mine1', B2: 'y', B3: 'z' }, 'base') }
    );
    const merged = JSON.parse(mergeStoredText(base, current, next));
    // Top-level answers: both-changed B1 takes this tab's newer write; its
    // deletion of B4 loses to the other tab's edit; the other tab's deletion
    // of the untouched B3 stands.
    expect(merged.answers).toEqual({ B1: 'mine', B2: 'mine2', B4: 'theirs4' });
    // Per-set answers merge the same way. setB ends empty and this tab
    // deleted it, so it is removed; setC's stored edit keeps it alive with
    // the stored blanks. setA's blanks are the stored ones (this tab left
    // them unchanged from the base).
    expect(merged.answersBySet).toEqual({
      setA111111: { answers: { B1: 'mine1', B2: 'theirs2' }, blanks: [{ blankId: 'stored' }] },
      setC333333: { answers: { B1: 'g2' }, blanks: [{ blankId: 'stored' }] }
    });
  });

  it('does not merge top-level answers across tabs studying different sets (#375)', () => {
    const sess = (setId: string, answers: Record<string, string>) =>
      JSON.stringify({ version: 1, sourceMarkdown: 'notes', difficulty: 45, setId, answers, answersBySet: {}, draftMarkdown: '', grade: null, retryBlankIds: [] });
    const base = sess('setA111111', {});
    const current = sess('setA111111', { BL000001: 'answer from set A' });
    const next = sess('setB222222', { BL000001: 'answer from set B' });
    const merged = JSON.parse(mergeStoredText(base, current, next));
    // Every set numbers its blanks from BL000001: set A's answer must not
    // survive into set B's active session, but it is kept with set A.
    expect(merged.answers).toEqual({ BL000001: 'answer from set B' });
    expect(merged.setId).toBe('setB222222');
    expect(merged.answersBySet.setA111111.answers).toEqual({ BL000001: 'answer from set A' });
  });

  it('keys active answers to the stored set when only the other tab switched sets (#375)', () => {
    const sess = (setId: string, answers: Record<string, string>) =>
      JSON.stringify({ version: 1, sourceMarkdown: 'notes', difficulty: 45, setId, answers, answersBySet: {}, draftMarkdown: '', grade: null, retryBlankIds: [] });
    const base = sess('setA111111', {});
    // The stored write is the other tab's new set B session; this write is
    // still set A, so the merged active session must not take this write's answers.
    const current = sess('setB222222', { BL000001: 'answer from set B' });
    const next = sess('setA111111', { BL000001: 'answer from set A' });
    const merged = JSON.parse(mergeStoredText(base, current, next));
    expect(merged.setId).toBe('setB222222');
    expect(merged.answers).toEqual({ BL000001: 'answer from set B' });
    expect(merged.answersBySet.setA111111.answers).toEqual({ BL000001: 'answer from set A' });
  });

  it('keeps the winning set cohesive when the losing write regenerated its own set (#375)', () => {
    const session = (overrides: Record<string, unknown>) =>
      JSON.stringify({
        version: 1,
        sourceMarkdown: 'notes A',
        difficulty: 45,
        setId: 'setA111111',
        generationInput: { sourceMarkdown: 'notes A', difficulty: 45 },
        exercise: { exerciseId: 'exercise-a-original' },
        answers: { BL000001: '' },
        answersBySet: {},
        draftMarkdown: '',
        grade: null,
        retryBlankIds: [],
        ...overrides
      });
    const base = session({});
    const current = session({
      sourceMarkdown: 'notes B',
      setId: 'setB222222',
      generationInput: { sourceMarkdown: 'notes B', difficulty: 45 },
      exercise: { exerciseId: 'exercise-b' },
      answers: { BL000001: 'answer from set B' }
    });
    const next = session({
      sourceMarkdown: 'notes A regenerated',
      difficulty: 60,
      generationInput: { sourceMarkdown: 'notes A regenerated', difficulty: 60 },
      exercise: { exerciseId: 'exercise-a-regenerated' }
    });
    const merged = JSON.parse(mergeStoredText(base, current, next));
    expect(merged.setId).toBe('setB222222');
    expect(merged.sourceMarkdown).toBe('notes B');
    expect(merged.difficulty).toBe(45);
    expect(merged.generationInput).toEqual({ sourceMarkdown: 'notes B', difficulty: 45 });
    expect(merged.exercise).toEqual({ exerciseId: 'exercise-b' });
    expect(merged.answers).toEqual({ BL000001: 'answer from set B' });
  });

  it('keeps the winning set cohesive when both writes grade different sets (#375)', () => {
    const session = (overrides: Record<string, unknown>) =>
      JSON.stringify({
        version: 1,
        sourceMarkdown: 'notes A',
        difficulty: 45,
        setId: 'setA111111',
        generationInput: { sourceMarkdown: 'notes A', difficulty: 45 },
        exercise: { exerciseId: 'exercise-a' },
        answers: { BL000001: '' },
        answersBySet: {},
        draftMarkdown: '',
        grade: null,
        retryBlankIds: [],
        ...overrides
      });
    const base = session({});
    const current = session({
      sourceMarkdown: 'notes B',
      setId: 'setB222222',
      generationInput: { sourceMarkdown: 'notes B', difficulty: 45 },
      exercise: { exerciseId: 'exercise-b' },
      answers: { BL000001: 'answer from set B' },
      grade: { exerciseId: 'exercise-b' },
      retryBlankIds: ['BL000002']
    });
    const next = session({
      answers: { BL000001: 'answer from set A' },
      grade: { exerciseId: 'exercise-a' },
      retryBlankIds: ['BL000001']
    });
    const merged = JSON.parse(mergeStoredText(base, current, next));
    expect(merged.setId).toBe('setB222222');
    expect(merged.exercise).toEqual({ exerciseId: 'exercise-b' });
    expect(merged.answers).toEqual({ BL000001: 'answer from set B' });
    expect(merged.grade).toEqual({ exerciseId: 'exercise-b' });
    expect(merged.retryBlankIds).toEqual(['BL000002']);
  });

  it('does not erase stashed typed answers with untouched placeholders from a stale write (#375)', () => {
    const session = (overrides: Record<string, unknown>) =>
      JSON.stringify({
        version: 1,
        sourceMarkdown: 'notes',
        difficulty: 45,
        setId: 'setA111111',
        generationInput: null,
        exercise: null,
        answers: { BL000001: '', BL000002: '' },
        answersBySet: {},
        draftMarkdown: '',
        grade: null,
        retryBlankIds: [],
        ...overrides
      });
    const base = session({});
    const current = session({
      setId: 'setB222222',
      answersBySet: { setA111111: { answers: { BL000001: 'typed answer from set A', BL000002: '' }, blanks: [] } }
    });
    const next = session({ draftMarkdown: 'unrelated keystroke' });
    const merged = JSON.parse(mergeStoredText(base, current, next));
    expect(merged.setId).toBe('setB222222');
    expect(merged.answersBySet.setA111111.answers.BL000001).toBe('typed answer from set A');
  });

  it('stashes unchanged typed answers when the winning write has no copy of them (#375)', () => {
    const session = (overrides: Record<string, unknown>) =>
      JSON.stringify({
        version: 1,
        sourceMarkdown: 'notes',
        difficulty: 45,
        setId: 'setA111111',
        generationInput: null,
        exercise: null,
        answers: { BL000001: 'typed answer from set A', BL000002: '' },
        answersBySet: {},
        draftMarkdown: '',
        grade: null,
        retryBlankIds: [],
        ...overrides
      });
    const base = session({});
    const current = session({ setId: 'setB222222', answers: { BL000001: '', BL000002: '' } });
    const next = session({ draftMarkdown: 'unrelated keystroke' });
    const merged = JSON.parse(mergeStoredText(base, current, next));
    expect(merged.answersBySet.setA111111.answers.BL000001).toBe('typed answer from set A');
  });

  it('does not erase stashed typed answers when the stale write is the stored one (#375)', () => {
    const session = (overrides: Record<string, unknown>) =>
      JSON.stringify({
        version: 1,
        sourceMarkdown: 'notes',
        difficulty: 45,
        setId: 'setA111111',
        generationInput: null,
        exercise: null,
        answers: { BL000001: '', BL000002: '' },
        answersBySet: {},
        draftMarkdown: '',
        grade: null,
        retryBlankIds: [],
        ...overrides
      });
    const base = session({});
    const current = session({ draftMarkdown: 'stored unrelated keystroke' });
    const next = session({
      setId: 'setB222222',
      answersBySet: { setA111111: { answers: { BL000001: 'typed answer from set A', BL000002: '' }, blanks: [] } }
    });
    const merged = JSON.parse(mergeStoredText(base, current, next));
    expect(merged.setId).toBe('setB222222');
    expect(merged.answersBySet.setA111111.answers.BL000001).toBe('typed answer from set A');
  });

  it('still propagates a deliberate clear from the losing active set (#375)', () => {
    const session = (overrides: Record<string, unknown>) =>
      JSON.stringify({
        version: 1,
        sourceMarkdown: 'notes',
        difficulty: 45,
        setId: 'setA111111',
        generationInput: null,
        exercise: null,
        answers: { BL000001: 'typed answer from set A', BL000002: '' },
        answersBySet: {},
        draftMarkdown: '',
        grade: null,
        retryBlankIds: [],
        ...overrides
      });
    const base = session({});
    const current = session({
      setId: 'setB222222',
      answers: { BL000001: '', BL000002: '' },
      answersBySet: { setA111111: { answers: { BL000001: 'typed answer from set A', BL000002: '' }, blanks: [] } }
    });
    const next = session({ answers: { BL000001: '', BL000002: '' } });
    const merged = JSON.parse(mergeStoredText(base, current, next));
    expect(merged.answersBySet.setA111111.answers.BL000001).toBe('');
  });

  it('mergeAnswersByBlank keeps stored edits to blanks this side deleted (D1)', () => {    expect(mergeAnswersByBlank({ a: '1', b: '2' }, { a: 'changed', b: '2' }, { b: '2' })).toEqual({ a: 'changed', b: '2' });
    // Deleting a blank the other side left alone still lands.
    expect(mergeAnswersByBlank({ a: '1', b: '2' }, { a: '1', b: '2' }, { b: '2' })).toEqual({ b: '2' });
    // Both sides changed the same blank: the outgoing (newer) write wins.
    expect(mergeAnswersByBlank({ a: '1' }, { a: 'theirs' }, { a: 'mine' })).toEqual({ a: 'mine' });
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
    localStorage.setItem(supersededWrite, JSON.stringify({ v: 1, writer: 'testwriter', seq: 3, time: Date.now(), op: 'put', key: NOTES_KEY, value: legacyJson, base: null, epoch: currentEpoch() }));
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
    localStorage.setItem(interruptedEdit, JSON.stringify({ v: 1, writer: 'testwriter', seq: 1, time: 1, op: 'patch', key: NOTES_KEY, upserts: [], removeIds: ['note0001'], order: ['note0002'], epoch: currentEpoch() }));
    vi.resetModules();
    const fourth = await import('../../src/client/clientStorage');
    await fourth.initClientStorage();
    expect(JSON.parse(fourth.clientStorage.getItem(NOTES_KEY)!).map((row: { id: string }) => row.id)).toEqual(['note0002']);
    expect(localStorage.getItem(interruptedEdit)).toBeNull();

    // Removing the last record removes the whole key, so the journal operation
    // itself is the only deletion evidence. It still replays after a reload.
    const interruptedDelete = 'blanklearn-journal:v1:testwriter:2';
    localStorage.setItem(interruptedDelete, JSON.stringify({ v: 1, writer: 'testwriter', seq: 2, time: 2, op: 'remove', key: NOTES_KEY, epoch: currentEpoch() }));
    vi.resetModules();
    const fifth = await import('../../src/client/clientStorage');
    await fifth.initClientStorage();
    expect(fifth.clientStorage.getItem(NOTES_KEY)).toBeNull();
    expect(await rawValue(NOTES_KEY)).toBeNull();
    expect(localStorage.getItem(interruptedDelete)).toBeNull();

    // A fresh journal from another live tab is replayed for durability and then
    // removed: it is already durable, so keeping it would replay it forever.
    const activeWrite = 'blanklearn-journal:v1:otherwriter:1';
    localStorage.setItem(activeWrite, JSON.stringify({ v: 1, writer: 'otherwriter', seq: 1, time: Date.now(), op: 'put', key: 'blanklearn:settings:v1', value: 'active', base: null, epoch: currentEpoch() }));
    vi.resetModules();
    const sixth = await import('../../src/client/clientStorage');
    await sixth.initClientStorage();
    expect(sixth.clientStorage.getItem('blanklearn:settings:v1')).toBe('active');
    expect(localStorage.getItem(activeWrite)).toBeNull();

    // A write too large for the synchronous journal supersedes the key's older
    // journal entry rather than leaving it to overwrite the committed large edit,
    // and leaves an oversize marker (D3) that the successful commit clears.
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
    expect(journalKeys().length).toBe(1);
    expect(JSON.parse(localStorage.getItem(journalKeys()[0]!)!)).toMatchObject({
      op: 'oversize',
      key: 'blanklearn:library-sort'
    });
    await sixth.flushClientStorage();
    expect(await rawValue('blanklearn:library-sort')).toBe(largeSort);
    expect(journalKeys()).toEqual([]);

    // If replay itself keeps failing, the entries already saved in IndexedDB
    // still open; the pending journal stays for a later successful launch.
    const failedWrite = 'blanklearn-journal:v1:testwriter:failed';
    localStorage.setItem(failedWrite, JSON.stringify({ v: 1, writer: 'testwriter', seq: 4, time: 4, op: 'put', key: 'blanklearn:settings:v1', value: 'recovered', base: 'active', epoch: currentEpoch() }));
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
      JSON.stringify({ v: 1, writer: 'othertab1', seq: 1, time: Date.now(), op: 'put', key: NOTES_KEY, value: '[{"id":"note9999","body":"resurrect"}]', base: null, epoch: currentEpoch() })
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
      JSON.stringify({ v: 1, writer: 'othertab1', seq: 1, time: Date.now(), op: 'patch', key: KEY, upserts: [row('stale', 1000)], removeIds: [], order: ['replayrow1'], epoch: currentEpoch() })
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

  it('preserves stashed typed answers through the real IndexedDB write-time merge (#375)', async () => {
    vi.resetModules();
    const storage = await import('../../src/client/clientStorage');
    await storage.initClientStorage();
    const KEY = 'blanklearn:v1';
    const session = (overrides: Record<string, unknown>) =>
      JSON.stringify({
        version: 1,
        sourceMarkdown: 'notes',
        difficulty: 45,
        setId: 'setA111111',
        generationInput: null,
        exercise: null,
        answers: { BL000001: '', BL000002: '' },
        answersBySet: {},
        draftMarkdown: '',
        grade: null,
        retryBlankIds: [],
        ...overrides
      });
    const base = session({});
    const stored = session({
      setId: 'setB222222',
      answersBySet: { setA111111: { answers: { BL000001: 'typed answer from set A', BL000002: '' }, blanks: [] } }
    });
    const outgoing = session({ draftMarkdown: 'unrelated keystroke' });
    try {
      storage.clientStorage.setItem(KEY, base);
      await storage.flushClientStorage();
      // Another tab commits its switch to set B after this tab's durable base
      // was taken, without this stale tab observing the committed value first.
      await putRaw(KEY, stored);
      storage.clientStorage.setItem(KEY, outgoing);
      await storage.flushClientStorage();
      const merged = JSON.parse((await rawValue(KEY))!);
      expect(merged.setId).toBe('setB222222');
      expect(merged.answersBySet.setA111111.answers.BL000001).toBe('typed answer from set A');
    } finally {
      storage.clientStorage.removeItem(KEY);
      await storage.flushClientStorage();
    }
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
      JSON.stringify({ v: 1, writer: 'othertab1', seq: 1, time: journalTime, op: 'patch', key: KEY, upserts: [], removeIds: ['rowdel0002'], order: [], epoch: currentEpoch() })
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
      JSON.stringify({ v: 1, writer: 'othertab1', seq: 1, time: Date.now(), op: 'patch', key: KEY, upserts: [], removeIds: ['rowdel0003'], order: [], epoch: currentEpoch() })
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

    const journaled: Array<{ op: string; key: string; rowId?: string; upserts?: Array<{ id: string }>; removeIds?: string[] }> = [];
    for (let i = 0; i < localStorage.length; i += 1) {
      const slotKey = localStorage.key(i);
      const text = slotKey ? localStorage.getItem(slotKey) : null;
      if (!slotKey?.startsWith('blanklearn-journal:v1:') || !text?.includes(KEY)) continue;
      journaled.push(JSON.parse(text) as (typeof journaled)[number]);
    }
    const slots = journaled.filter((entry) => entry.op === 'patch');
    // The huge row itself cannot journal, so it leaves an oversize marker
    // naming it (D3); both staged deletions survive in a removes-only chunk.
    expect(journaled.filter((entry) => entry.op === 'oversize')).toEqual([
      expect.objectContaining({ op: 'oversize', key: KEY, rowId: 'notehuge01' })
    ]);
    expect(slots.flatMap((s) => (s.upserts ?? []).map((r) => r.id))).toEqual(['notesmall1']);
    expect(new Set(slots.flatMap((s) => s.removeIds ?? []))).toEqual(new Set(['notegone01', 'notegone02']));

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

describe('library epoch (D2) and oversize markers (D3)', () => {
  const journalEntriesFor = (key: string): Array<Record<string, unknown>> => {
    const entries: Array<Record<string, unknown>> = [];
    for (let i = 0; i < localStorage.length; i += 1) {
      const slotKey = localStorage.key(i);
      const text = slotKey ? localStorage.getItem(slotKey) : null;
      if (!slotKey?.startsWith('blanklearn-journal:v1:') || !text) continue;
      const parsed = JSON.parse(text) as Record<string, unknown>;
      if (parsed.key === key) entries.push(parsed);
    }
    return entries;
  };

  it('replay skips journal entries stamped with an older epoch than the stored one (D2)', async () => {
    const KEY = 'blanklearn:epochreplay:v1';
    localStorage.setItem('blanklearn:epoch:v1', JSON.stringify({ epoch: 41, writer: 'stamper0001' }));
    const staleSlot = 'blanklearn-journal:v1:oldtab0001:blanklearn%3Aepochreplay%3Av1';
    const currentSlot = 'blanklearn-journal:v1:newtab0001:blanklearn%3Aepochsettings%3Av1';
    localStorage.setItem(
      staleSlot,
      JSON.stringify({ v: 1, writer: 'oldtab0001', seq: 1, time: 1, op: 'put', key: KEY, value: '[{"id":"ghost001","body":"resurrect"}]', base: null, epoch: 40 })
    );
    localStorage.setItem(
      currentSlot,
      JSON.stringify({ v: 1, writer: 'newtab0001', seq: 1, time: 2, op: 'put', key: 'blanklearn:epochsettings:v1', value: 'current', base: null, epoch: 41 })
    );
    vi.resetModules();
    const restarted = await import('../../src/client/clientStorage');
    await restarted.initClientStorage();
    // The older-epoch put never resurrects its key; the current-epoch one lands.
    expect(restarted.clientStorage.getItem(KEY)).toBeNull();
    expect(restarted.clientStorage.getItem('blanklearn:epochsettings:v1')).toBe('current');
    expect(localStorage.getItem(staleSlot)).toBeNull();
    expect(localStorage.getItem(currentSlot)).toBeNull();
    restarted.clientStorage.removeItem('blanklearn:epochsettings:v1');
    await restarted.flushClientStorage();
  }, 30_000);

  it('replay skips an unstamped pre-epoch entry after a library replace (D2)', async () => {
    const KEY = 'blanklearn:unstampedreplaced:v1';
    vi.resetModules();
    const storage = await import('../../src/client/clientStorage');
    await storage.initClientStorage();
    storage.clientStorage.setItem(KEY, '[{"id":"rowone1","body":"before"}]');
    await storage.flushClientStorage();

    const { deleteAllData } = await import('../../src/client/backup');
    deleteAllData(storage.clientStorage);
    await storage.flushClientStorage();
    expect(await rawValue(KEY)).toBeNull();

    // A journal from before epochs existed carries no stamp. Once a replace
    // has advanced the stored epoch it counts as epoch 0, so replaying it
    // must not resurrect the replaced library.
    const slot = 'blanklearn-journal:v1:preepoch01:blanklearn%3Aunstampedreplaced%3Av1';
    localStorage.setItem(
      slot,
      JSON.stringify({ v: 1, writer: 'preepoch01', seq: 1, time: Date.now(), op: 'put', key: KEY, value: '[{"id":"ghost001","body":"resurrect"}]', base: null })
    );
    vi.resetModules();
    const restarted = await import('../../src/client/clientStorage');
    await restarted.initClientStorage();
    expect(restarted.clientStorage.getItem(KEY)).toBeNull();
    expect(await rawValue(KEY)).toBeNull();
    expect(localStorage.getItem(slot)).toBeNull();
  }, 30_000);

  it('replay still applies an unstamped pre-epoch entry while the stored epoch is 0 (D2)', async () => {
    const KEY = 'blanklearn:unstampedzero:v1';
    // Earlier tests advanced the stored epoch; put both epoch records back
    // to 0 so the unstamped entry belongs to the current library.
    localStorage.setItem('blanklearn:epoch:v1', JSON.stringify({ epoch: 0, writer: 'testwriter' }));
    await putRaw('__blanklearn_epoch_v1', JSON.stringify({ epoch: 0, writer: 'testwriter' }));
    vi.resetModules();
    const storage = await import('../../src/client/clientStorage');
    await storage.initClientStorage();
    const base = '[{"id":"rowone001","body":"base"}]';
    storage.clientStorage.setItem(KEY, base);
    await storage.flushClientStorage();

    const slot = 'blanklearn-journal:v1:preepoch01:blanklearn%3Aunstampedzero%3Av1';
    localStorage.setItem(
      slot,
      JSON.stringify({ v: 1, writer: 'preepoch01', seq: 1, time: Date.now(), op: 'put', key: KEY, value: '[{"id":"rowone001","body":"replayed"}]', base })
    );
    vi.resetModules();
    const restarted = await import('../../src/client/clientStorage');
    await restarted.initClientStorage();
    expect(restarted.clientStorage.getItem(KEY)).toBe('[{"id":"rowone001","body":"replayed"}]');
    expect(localStorage.getItem(slot)).toBeNull();
    restarted.clientStorage.removeItem(KEY);
    await restarted.flushClientStorage();
  }, 30_000);

  it('a stale tab refuses writes after another tab deletes everything (D2)', async () => {
    const KEY = 'blanklearn:stalereplay:v1';
    vi.resetModules();
    const tabA = await import('../../src/client/clientStorage');
    await tabA.initClientStorage();
    vi.resetModules();
    const tabB = await import('../../src/client/clientStorage');
    await tabB.initClientStorage();

    tabA.clientStorage.setItem(KEY, '[{"id":"rowone1","body":"before"}]');
    await tabA.flushClientStorage();
    expect(await rawValue(KEY)).not.toBeNull();

    // Tab A deletes everything: it stamps a new epoch and adopts it.
    tabA.clearAllClientStorageEntries();
    await tabA.flushClientStorage();
    expect(await rawValue(KEY)).toBeNull();
    expect(localStorage.getItem('blanklearn:epoch:v1')).not.toBeNull();
    expect(tabA.libraryEpochStale()).toBe(false);

    // Tab B loaded before the wipe: its writes are dropped, not committed,
    // and it learns it is now stale.
    tabB.clientStorage.setItem(KEY, '[{"id":"rowone1","body":"resurrect"}]');
    await tabB.flushClientStorage();
    expect(await rawValue(KEY)).toBeNull();
    expect(tabB.libraryEpochStale()).toBe(true);

    // The tab that cleared keeps working in the new library.
    tabA.clientStorage.setItem(KEY, '[{"id":"rowone1","body":"after"}]');
    await tabA.flushClientStorage();
    expect(await rawValue(KEY)).toBe('[{"id":"rowone1","body":"after"}]');
    tabA.clientStorage.removeItem(KEY);
    await tabA.flushClientStorage();
  }, 30_000);

  it('an oversize whole value leaves a marker that the successful commit clears (D3)', async () => {
    const KEY = 'blanklearn:oversizecommit:v1';
    vi.resetModules();
    const storage = await import('../../src/client/clientStorage');
    await storage.initClientStorage();
    const big = 'x'.repeat(1_100_000);
    storage.clientStorage.setItem(KEY, big);
    const markers = journalEntriesFor(KEY);
    expect(markers).toHaveLength(1);
    expect(markers[0]).toMatchObject({ op: 'oversize', key: KEY });
    expect(typeof markers[0]!.epoch).toBe('number');
    await storage.flushClientStorage();
    expect(await rawValue(KEY)).toBe(big);
    expect(journalEntriesFor(KEY)).toEqual([]);
    storage.clientStorage.removeItem(KEY);
    await storage.flushClientStorage();
  }, 30_000);

  it('a leftover oversize marker reports through saveHealth at replay (D3)', async () => {
    const KEY = 'blanklearn:notes:v1';
    const base = { id: 'note0001', title: 'Base', body: 'v1', folderId: null, createdAt: 1, updatedAt: 1 };
    vi.resetModules();
    const storage = await import('../../src/client/clientStorage');
    await storage.initClientStorage();
    storage.clientStorage.setItem(KEY, JSON.stringify([base]));
    await storage.flushClientStorage();

    const huge = { ...base, id: 'notehuge99', body: 'y'.repeat(1_100_000), updatedAt: 2 };
    storage.clientStorage.setItem(KEY, JSON.stringify([huge]));
    expect(journalEntriesFor(KEY).some((entry) => entry.op === 'oversize' && entry.rowId === 'notehuge99')).toBe(true);

    // The tab "crashes" before the commit lands; a fresh module replays.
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
    const health = await import('../../src/client/saveHealth');
    await restarted.initClientStorage();
    expect(health.currentSaveProblem()).toBe('oversize');
    expect(health.oversizeKind()).toBe('note');
    // The huge row never landed; its staged deletion of the base row did.
    expect(JSON.parse(restarted.clientStorage.getItem(KEY)!)).toEqual([]);
    expect(journalEntriesFor(KEY)).toEqual([]);
    health.resetSaveHealth();
    restarted.clientStorage.removeItem(KEY);
    await restarted.flushClientStorage();
  }, 30_000);
});

describe('mergeStoredText session merges per blank (D1)', () => {
  // The IndexedDB path merges the same session JSON the localStorage path
  // merges in storage.ts; D1 requires the same per-set, per-blank rule there.
  const sessText = (answers: Record<string, string>, answersBySet: Record<string, unknown>) =>
    JSON.stringify({ version: 1, sourceMarkdown: 'notes', difficulty: 45, answers, answersBySet, draftMarkdown: '', grade: null, retryBlankIds: [] });
  const setEntry = (answers: Record<string, string>, blanks: unknown[] = []) => ({ answers, blanks });
  const merged = (base: string, current: string, next: string) => JSON.parse(mergeStoredText(base, current, next));

  it('keeps both tabs’ edits to different blanks of the same set', () => {
    const base = sessText({}, { set000001: setEntry({ B1: 'one', B2: 'two' }) });
    const current = sessText({}, { set000001: setEntry({ B1: 'A-one', B2: 'two' }) });
    const next = sessText({}, { set000001: setEntry({ B1: 'one', B2: 'B-two' }) });
    expect(merged(base, current, next).answersBySet.set000001.answers).toEqual({ B1: 'A-one', B2: 'B-two' });
  });

  it('keeps both tabs’ edits to different blanks of the open session', () => {
    const base = sessText({ B1: 'one', B2: 'two' }, {});
    const current = sessText({ B1: 'A-one', B2: 'two' }, {});
    const next = sessText({ B1: 'one', B2: 'B-two' }, {});
    expect(merged(base, current, next).answers).toEqual({ B1: 'A-one', B2: 'B-two' });
  });

  it('lets this write win a blank both tabs changed, keeping the other tab’s other blank', () => {
    const base = sessText({}, { set000001: setEntry({ B1: 'one', B2: 'two' }) });
    const current = sessText({}, { set000001: setEntry({ B1: 'A-val', B2: 'A-two' }) });
    const next = sessText({}, { set000001: setEntry({ B1: 'B-val', B2: 'two' }) });
    expect(merged(base, current, next).answersBySet.set000001.answers).toEqual({ B1: 'B-val', B2: 'A-two' });
  });

  it('lands a blank deletion when the stored side left that blank unchanged', () => {
    const base = sessText({}, { set000001: setEntry({ B1: 'one', B2: 'two' }) });
    const current = sessText({}, { set000001: setEntry({ B1: 'one', B2: 'A-two' }) });
    const next = sessText({}, { set000001: setEntry({ B2: 'two' }) });
    expect(merged(base, current, next).answersBySet.set000001.answers).toEqual({ B2: 'A-two' });
  });

  it('keeps the stored blank when this write deletes a blank the other tab changed', () => {
    const base = sessText({}, { set000001: setEntry({ B1: 'one', B2: 'two' }) });
    const current = sessText({}, { set000001: setEntry({ B1: 'A-one', B2: 'two' }) });
    const next = sessText({}, { set000001: setEntry({ B2: 'two' }) });
    expect(merged(base, current, next).answersBySet.set000001.answers).toEqual({ B1: 'A-one', B2: 'two' });
  });

  it('removes a set entry this write deleted when the stored side left it unchanged', () => {
    const base = sessText({}, { set000001: setEntry({ B1: 'one' }), set000002: setEntry({ B1: 't-one' }) });
    const current = sessText({}, { set000001: setEntry({ B1: 'one' }), set000002: setEntry({ B1: 'A-t1' }) });
    const next = sessText({}, { set000002: setEntry({ B1: 't-one' }) });
    const result = merged(base, current, next);
    expect(result.answersBySet.set000001).toBeUndefined();
    expect(result.answersBySet.set000002.answers).toEqual({ B1: 'A-t1' });
  });

  it('keeps a set entry this write deleted when the stored side changed it', () => {
    const base = sessText({}, { set000001: setEntry({ B1: 'one', B2: 'two' }), set000002: setEntry({ B1: 't-one', B2: 't-two' }) });
    const current = sessText({}, { set000001: setEntry({ B1: 'A-one', B2: 'two' }), set000002: setEntry({ B1: 'A-t1', B2: 't-two' }) });
    // This write deletes set000001 and edits a different blank of set000002.
    const next = sessText({}, { set000002: setEntry({ B1: 't-one', B2: 'B-t2' }) });
    const result = merged(base, current, next);
    // Per blank (D1): the stored side's changed answer survives; the blank it
    // left alone takes this write's deletion.
    expect(result.answersBySet.set000001.answers).toEqual({ B1: 'A-one' });
    expect(result.answersBySet.set000002.answers).toEqual({ B1: 'A-t1', B2: 'B-t2' });
  });

  it('compares blank identity rather than incidental full-or-parsed object shape', () => {
    const fullBase = [{ blankId: 'B1', range: { start: 0, end: 2 }, displayLength: 8 }];
    const parsedBase = [{ blankId: 'B1', range: { start: 0, end: 2 } }];
    const moved = [{ blankId: 'B1', range: { start: 5, end: 9 }, displayLength: 8 }];
    const base = sessText({}, { set000001: setEntry({ B1: 'one' }, fullBase) });
    const current = sessText({}, { set000001: setEntry({ B1: 'one' }, moved) });
    const next = sessText({}, { set000001: setEntry({ B1: 'one' }, parsedBase) });
    expect(merged(base, current, next).answersBySet.set000001.blanks).toEqual(moved);
  });

  it('takes blanks metadata from the side that changed it', () => {
    const baseBlanks = [{ blankId: 'B1', range: { start: 0, end: 2 } }];
    const movedBlanks = [{ blankId: 'B1', range: { start: 5, end: 9 } }];
    const base = sessText({}, { set000001: setEntry({ B1: 'one', B2: 'two' }, baseBlanks) });
    const current = sessText({}, { set000001: setEntry({ B1: 'one', B2: 'two' }, movedBlanks) });
    const next = sessText({}, { set000001: setEntry({ B1: 'one', B2: 'B-two' }, baseBlanks) });
    const result = merged(base, current, next);
    expect(result.answersBySet.set000001.blanks).toEqual(movedBlanks);
    expect(result.answersBySet.set000001.answers).toEqual({ B1: 'one', B2: 'B-two' });
  });
});

describe('deletion epoch (D2)', () => {
  // D2 stamps a rising library epoch in the synchronous record
  // `blanklearn:epoch:v1` on delete-everything and on backup restore. The
  // record's exact shape beyond "a monotonically increasing integer" is the
  // coder's choice, so these tests read whichever numeric field it carries.
  function epochNumber(): number | null {
    const text = localStorage.getItem('blanklearn:epoch:v1');
    if (text === null) return null;
    try {
      const parsed: unknown = JSON.parse(text);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        for (const field of ['epoch', 'libraryEpoch', 'value', 'n', 'seq']) {
          const value = (parsed as Record<string, unknown>)[field];
          if (typeof value === 'number') return value;
        }
        return null;
      }
      return typeof parsed === 'number' ? parsed : null;
    } catch {
      const asNumber = Number(text);
      return Number.isFinite(asNumber) ? asNumber : null;
    }
  }

  function blockCommits(): () => void {
    const transaction = IDBDatabase.prototype.transaction;
    const spy = vi.spyOn(IDBDatabase.prototype, 'transaction').mockImplementation(function (this: IDBDatabase, storeNames: string | Iterable<string>, mode?: IDBTransactionMode, options?: IDBTransactionOptions) {
      if (mode === 'readwrite') throw new DOMException('IndexedDB is full', 'QuotaExceededError');
      return transaction.call(this, storeNames, mode, options);
    });
    return () => spy.mockRestore();
  }

  it('stamps a rising epoch on delete-everything, and the clearing tab keeps working', async () => {
    const KEY = 'blanklearn:epoch-clear:v1';
    vi.resetModules();
    const stale = await import('../../src/client/clientStorage');
    await stale.initClientStorage();
    stale.clientStorage.setItem(KEY, 'before-clear');
    await stale.flushClientStorage();

    vi.resetModules();
    const clearer = await import('../../src/client/clientStorage');
    await clearer.initClientStorage();
    const { deleteAllData } = await import('../../src/client/backup');
    const epochBefore = epochNumber();
    deleteAllData(clearer.clientStorage);
    // The stamp is synchronous: it exists before the queued wipe commits.
    expect(localStorage.getItem('blanklearn:epoch:v1')).not.toBeNull();
    await clearer.flushClientStorage();
    const epochAfter = epochNumber();
    expect(epochAfter).not.toBeNull();
    if (epochBefore !== null && epochAfter !== null) expect(epochAfter).toBeGreaterThan(epochBefore);
    expect(await rawValue(KEY)).toBeNull();

    // The tab that cleared adopts the new epoch itself and is unaffected.
    clearer.clientStorage.setItem(KEY, 'after-clear');
    await clearer.flushClientStorage();
    expect(await rawValue(KEY)).toBe('after-clear');
    clearer.clientStorage.removeItem(KEY);
    await clearer.flushClientStorage();
  }, 30_000);

  it('drops a stale tab’s writes after another tab cleared, without reporting a save problem', async () => {
    const KEY = 'blanklearn:epoch-stale:v1';
    vi.resetModules();
    const stale = await import('../../src/client/clientStorage');
    const health = await import('../../src/client/saveHealth');
    await stale.initClientStorage();
    stale.clientStorage.setItem(KEY, 'stale-base');
    await stale.flushClientStorage();

    vi.resetModules();
    const clearer = await import('../../src/client/clientStorage');
    await clearer.initClientStorage();
    const { deleteAllData } = await import('../../src/client/backup');
    deleteAllData(clearer.clientStorage);
    await clearer.flushClientStorage();
    expect(await rawValue(KEY)).toBeNull();

    // The stale tab has not reloaded: its next write is dropped, not saved
    // and not reported as a refused save.
    stale.clientStorage.setItem(KEY, 'resurrect');
    await stale.flushClientStorage();
    expect(health.currentSaveProblem()).toBeNull();

    vi.resetModules();
    const restarted = await import('../../src/client/clientStorage');
    await restarted.initClientStorage();
    expect(restarted.clientStorage.getItem(KEY)).toBeNull();
    expect(await rawValue(KEY)).toBeNull();
  }, 30_000);

  it('never replays a stale tab’s crashed journal written after another tab cleared', async () => {
    const KEY = 'blanklearn:epoch-crash:v1';
    vi.resetModules();
    const stale = await import('../../src/client/clientStorage');
    await stale.initClientStorage();
    stale.clientStorage.setItem(KEY, 'stale-base');
    await stale.flushClientStorage();

    vi.resetModules();
    const clearer = await import('../../src/client/clientStorage');
    await clearer.initClientStorage();
    const { deleteAllData } = await import('../../src/client/backup');
    deleteAllData(clearer.clientStorage);
    await clearer.flushClientStorage();

    // The stale tab writes after the clear but closes before the commit
    // lands, leaving only its journal behind.
    const unblock = blockCommits();
    try {
      stale.clientStorage.setItem(KEY, 'crash-resurrect');
      await stale.flushClientStorage();
    } finally {
      unblock();
    }

    vi.resetModules();
    const restarted = await import('../../src/client/clientStorage');
    await restarted.initClientStorage();
    // Whether the write was refused before journaling or its journal entry
    // was stamped with the older epoch and skipped on replay, the deleted
    // data stays deleted.
    expect(restarted.clientStorage.getItem(KEY)).toBeNull();
    expect(await rawValue(KEY)).toBeNull();
  }, 30_000);

  it('treats restore like clear: a stale tab cannot write over restored data', async () => {
    // A key the backup allow-list accepts (restore drops unknown keys).
    const KEY = 'blanklearn:library-sort';
    vi.resetModules();
    const stale = await import('../../src/client/clientStorage');
    await stale.initClientStorage();
    stale.clientStorage.setItem(KEY, 'old-value');
    await stale.flushClientStorage();

    vi.resetModules();
    const restorer = await import('../../src/client/clientStorage');
    await restorer.initClientStorage();
    const backup = await import('../../src/client/backup');
    const parsed = backup.parseFullBackup(
      JSON.stringify({ format: backup.BACKUP_ALL_FORMAT, exportedAt: '2026-01-01T00:00:00Z', entries: { [KEY]: 'restored-value' } })
    );
    expect(parsed).not.toBeNull();
    const epochBefore = epochNumber();
    expect(await backup.restoreFullBackup(parsed!, restorer.clientStorage)).toBe(true);
    const epochAfter = epochNumber();
    expect(epochAfter).not.toBeNull();
    if (epochBefore !== null && epochAfter !== null) expect(epochAfter).toBeGreaterThan(epochBefore);
    expect(await rawValue(KEY)).toBe('restored-value');

    stale.clientStorage.setItem(KEY, 'stale-value');
    await stale.flushClientStorage();
    expect(await rawValue(KEY)).toBe('restored-value');

    restorer.clientStorage.removeItem(KEY);
    await restorer.flushClientStorage();
  }, 30_000);
});

describe('oversize writes report instead of vanishing (D3)', () => {
  // D3: a value (or single row) too large for the synchronous journal leaves
  // a small `oversize` marker entry instead of nothing. If the commit never
  // finishes, the next launch reports it through saveHealth. These tests
  // read the marker by its decided op name and observe the report through
  // saveHealth's public currentSaveProblem.
  function journalRows(): Array<{ id: string; raw: string; entry: { op?: string; key?: string } }> {
    const rows: Array<{ id: string; raw: string; entry: { op?: string; key?: string } }> = [];
    for (let i = 0; i < localStorage.length; i += 1) {
      const id = localStorage.key(i);
      const raw = id ? localStorage.getItem(id) : null;
      if (!id?.startsWith('blanklearn-journal:v1:') || raw === null) continue;
      try {
        rows.push({ id, raw, entry: JSON.parse(raw) as { op?: string; key?: string } });
      } catch {
        // Not a journal entry this test needs to read.
      }
    }
    return rows;
  }

  function oversizeMarkersFor(key: string) {
    return journalRows().filter((row) => row.entry.op === 'oversize' && row.entry.key === key);
  }

  function forgetAllJournals(): void {
    journalRows().forEach((row) => localStorage.removeItem(row.id));
  }

  function blockCommits(): () => void {
    const transaction = IDBDatabase.prototype.transaction;
    const spy = vi.spyOn(IDBDatabase.prototype, 'transaction').mockImplementation(function (this: IDBDatabase, storeNames: string | Iterable<string>, mode?: IDBTransactionMode, options?: IDBTransactionOptions) {
      if (mode === 'readwrite') throw new DOMException('IndexedDB is full', 'QuotaExceededError');
      return transaction.call(this, storeNames, mode, options);
    });
    return () => spy.mockRestore();
  }

  it('a blocked >1M single-row note write leaves a small marker and reports on restart', async () => {
    const KEY = 'blanklearn:oversize-note:v1';
    forgetAllJournals();
    vi.resetModules();
    const storage = await import('../../src/client/clientStorage');
    await storage.initClientStorage();
    const small = { id: 'notesmall9', title: 'S', body: 'small', folderId: null, createdAt: 1, updatedAt: 1 };
    storage.clientStorage.setItem(KEY, JSON.stringify([small]));
    await storage.flushClientStorage();

    const huge = { id: 'notehuge99', title: 'H', body: 'y'.repeat(1_100_000), folderId: null, createdAt: 1, updatedAt: 2 };
    const unblock = blockCommits();
    try {
      storage.clientStorage.setItem(KEY, JSON.stringify([huge, small]));
      // The marker is there synchronously, before any commit is attempted,
      // and it is small enough for the journal slot it protects.
      const markers = oversizeMarkersFor(KEY);
      expect(markers).toHaveLength(1);
      expect(markers[0]!.raw.length).toBeLessThan(10_000);
      await storage.flushClientStorage();
    } finally {
      unblock();
    }

    // The commit never landed; a restart finds the marker and reports it.
    vi.resetModules();
    const restarted = await import('../../src/client/clientStorage');
    const health = await import('../../src/client/saveHealth');
    await restarted.initClientStorage();
    expect(health.currentSaveProblem()).not.toBeNull();
    expect(JSON.parse(restarted.clientStorage.getItem(KEY)!)).toEqual([small]);
    restarted.clientStorage.removeItem(KEY);
    await restarted.flushClientStorage();
    forgetAllJournals();
  }, 30_000);

  it('a blocked >1M whole-value write leaves a marker keyed to its item and reports on restart', async () => {
    const KEY = 'blanklearn:oversize-whole:v1';
    forgetAllJournals();
    vi.resetModules();
    const storage = await import('../../src/client/clientStorage');
    await storage.initClientStorage();

    const unblock = blockCommits();
    try {
      storage.clientStorage.setItem(KEY, 'x'.repeat(1_100_000));
      const markers = oversizeMarkersFor(KEY);
      expect(markers).toHaveLength(1);
      expect(markers[0]!.raw.length).toBeLessThan(10_000);
      await storage.flushClientStorage();
    } finally {
      unblock();
    }

    vi.resetModules();
    const restarted = await import('../../src/client/clientStorage');
    const health = await import('../../src/client/saveHealth');
    await restarted.initClientStorage();
    expect(health.currentSaveProblem()).not.toBeNull();
    expect(restarted.clientStorage.getItem(KEY)).toBeNull();
    forgetAllJournals();
  }, 30_000);

  it('a successful oversize commit clears its marker and reports nothing on restart', async () => {
    const KEY = 'blanklearn:oversize-saved:v1';
    forgetAllJournals();
    vi.resetModules();
    const storage = await import('../../src/client/clientStorage');
    await storage.initClientStorage();
    const huge = { id: 'notehuge98', title: 'H', body: 'z'.repeat(1_100_000), folderId: null, createdAt: 1, updatedAt: 2 };
    storage.clientStorage.setItem(KEY, JSON.stringify([huge]));
    await storage.flushClientStorage();
    expect(oversizeMarkersFor(KEY)).toEqual([]);
    expect(JSON.parse((await rawValue(KEY))!)).toEqual([huge]);

    vi.resetModules();
    const restarted = await import('../../src/client/clientStorage');
    const health = await import('../../src/client/saveHealth');
    await restarted.initClientStorage();
    expect(health.currentSaveProblem()).toBeNull();
    restarted.clientStorage.removeItem(KEY);
    await restarted.flushClientStorage();
    forgetAllJournals();
  }, 30_000);
});
