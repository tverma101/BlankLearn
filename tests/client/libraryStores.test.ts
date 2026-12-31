// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createCollection, ID_PATTERN, newId, type Collection } from '../../src/client/collection';
import {
  childFolders,
  createFolder,
  folderOptions,
  folderPath,
  folderStore,
  FOLDERS_KEY,
  parseFolder,
  renameFolder,
  type Folder
} from '../../src/client/folders';
import { createNote, createNotes, editNote, NOTES_KEY, noteStore, parseNote, type Note } from '../../src/client/notes';
import { createQuiz, dueQuizQuestions, nextQuizDueDay, parseQuestion, parseQuiz, quizStore, recordQuiz, recordQuizOutcomes, replaceQuizQuestions, QUIZZES_KEY } from '../../src/client/quizzes';
import { resetSaveHealth, retryUnsaved, unsavedEntries } from '../../src/client/saveHealth';
import { libraryTools } from '../../src/client/ai/libraryTools';
import { undoMade } from '../../src/client/ai/undoMade';

beforeEach(() => {
  localStorage.clear();
  resetSaveHealth();
});
afterEach(() => {
  vi.restoreAllMocks();
  resetSaveHealth();
});

type Row = { id: string; v: number };
const parseRow = (value: unknown): Row | null => {
  if (!value || typeof value !== 'object') return null;
  const v = value as Record<string, unknown>;
  return typeof v.id === 'string' && ID_PATTERN.test(v.id) && typeof v.v === 'number' ? { id: v.id, v: v.v } : null;
};
const row = (v: number): Row => ({ id: newId(), v });
const storedIds = <T extends { id: string }>(key: string): string[] =>
  (JSON.parse(localStorage.getItem(key) ?? '[]') as T[]).map((r) => r.id);
/** What another tab does: read the stored list, add its row, write it back. */
const otherTabPut = <T extends { id: string }>(key: string, next: T) => {
  const current = JSON.parse(localStorage.getItem(key) ?? '[]') as T[];
  localStorage.setItem(key, JSON.stringify([next, ...current.filter((r) => r.id !== next.id)]));
};
const quota = () =>
  vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
    throw new DOMException('full', 'QuotaExceededError');
  });

describe('collection', () => {
  let store: Collection<Row>;
  beforeEach(() => {
    store = createCollection<Row>('test:rows:v1', parseRow);
  });

  it('puts, changes and removes rows by id', () => {
    const a = row(1);
    const b = row(2);
    store.put(a, b);
    expect(store.all().map((r) => r.id)).toEqual([a.id, b.id]);
    store.change(a.id, (r) => ({ ...r, v: 9 }));
    expect(store.get(a.id)?.v).toBe(9);
    store.change('zzzzzz', () => row(0));
    expect(store.all()).toHaveLength(2);
    store.put({ ...b, v: 3 });
    expect(store.get(b.id)?.v).toBe(3);
    store.remove(b.id);
    expect(store.all().map((r) => r.id)).toEqual([a.id]);
    expect(storedIds<Row>('test:rows:v1')).toEqual([a.id]);
  });

  it('does not write or notify for a no-op change or a remove of unknown ids', () => {
    const a = row(1);
    store.put(a);
    const listener = vi.fn();
    const off = store.subscribe(listener);
    const setItem = vi.spyOn(Storage.prototype, 'setItem');
    store.change(a.id, (r) => r);
    store.remove('zzzzzz');
    expect(listener).not.toHaveBeenCalled();
    expect(setItem).not.toHaveBeenCalled();
    expect(store.all()).toEqual([a]);
    store.change(a.id, (r) => ({ ...r, v: 2 }));
    expect(listener).toHaveBeenCalledTimes(1);
    expect(setItem).toHaveBeenCalled();
    off();
  });

  it("merges with another tab's write instead of overwriting it", () => {
    const mine = row(1);
    store.put(mine);
    const theirs = row(2);
    otherTabPut('test:rows:v1', theirs);
    const later = row(3);
    store.put(later);
    expect(new Set(store.all().map((r) => r.id))).toEqual(new Set([mine.id, theirs.id, later.id]));
    expect(new Set(storedIds<Row>('test:rows:v1'))).toEqual(new Set([mine.id, theirs.id, later.id]));
  });

  it('announces another tab\'s storage write to subscribers', () => {
    store.put(row(1));
    const listener = vi.fn();
    const off = store.subscribe(listener);
    otherTabPut('test:rows:v1', row(2));
    window.dispatchEvent(new StorageEvent('storage', { key: 'test:rows:v1' }));
    expect(listener).toHaveBeenCalled();
    expect(store.all()).toHaveLength(2);
    off();
  });

  it('drops unsaved rows when the storage-cleared broadcast arrives, so deleted work cannot come back (W3-06)', () => {
    const kept = row(1);
    quota();
    store.put(kept);
    vi.restoreAllMocks();
    expect(store.get(kept.id)).toEqual(kept);
    // The store is subscribed, as every screen subscribes it.
    const off = store.subscribe(vi.fn());
    // An ordinary other-tab write to this key does not drop the unsaved row.
    const theirs = row(2);
    otherTabPut('test:rows:v1', theirs);
    window.dispatchEvent(new StorageEvent('storage', { key: 'test:rows:v1' }));
    expect(store.get(kept.id)).toEqual(kept);
    // Delete-everything in another tab: the stored list is gone and the
    // cleared broadcast (null key) arrives. The unsaved row is dropped, not
    // re-committed by this tab's next save.
    localStorage.removeItem('test:rows:v1');
    window.dispatchEvent(new StorageEvent('storage', { key: null }));
    expect(store.all()).toEqual([]);
    const later = row(3);
    store.put(later);
    expect(new Set(storedIds<Row>('test:rows:v1'))).toEqual(new Set([later.id]));
    off();
  });

  it('keeps a refused write in memory and retries it later', () => {
    const kept = row(1);
    quota();
    store.put(kept);
    vi.restoreAllMocks();
    expect(store.get(kept.id)).toEqual(kept);
    expect(localStorage.getItem('test:rows:v1')).toBeNull();
    expect(unsavedEntries()['test:rows:v1']).toContain(kept.id);
    expect(retryUnsaved()).toBe(true);
    expect(storedIds<Row>('test:rows:v1')).toEqual([kept.id]);
    expect(unsavedEntries()).toEqual({});
  });

  it('merges a refused write with what another tab stored meanwhile', () => {
    const mine = row(1);
    quota();
    store.put(mine);
    vi.restoreAllMocks();
    const theirs = row(2);
    otherTabPut('test:rows:v1', theirs);
    store.put(row(3));
    expect(store.all().map((r) => r.id)).toContain(mine.id);
    expect(new Set(storedIds<Row>('test:rows:v1'))).toHaveLength(3);
  });

  it('reads junk in storage as an empty list', () => {
    localStorage.setItem('test:rows:v1', 'not json');
    expect(store.all()).toEqual([]);
    localStorage.setItem('test:rows:v1', '{"id":"abc123"}');
    expect(store.all()).toEqual([]);
    localStorage.setItem('test:rows:v1', JSON.stringify([{ id: 'bad id!', v: 1 }, { id: newId(), v: 'x' }, row(5)]));
    expect(store.all()).toHaveLength(1);
  });

  it('makes patterned, unlike ids', () => {
    const ids = new Set(Array.from({ length: 50 }, () => newId()));
    expect(ids.size).toBe(50);
    expect([...ids].every((id) => ID_PATTERN.test(id))).toBe(true);
  });
});

describe('folders', () => {
  it('nests to the allowed depth, then starts again at the top', () => {
    const biology = createFolder('Biology');
    const unit = createFolder('Unit 1', biology!.id);
    expect(unit?.parentId).toBe(biology!.id);
    const week = createFolder('Week 1', unit!.id);
    expect(week?.parentId).toBeNull();
    const stray = createFolder('Stray', 'zzzzzz');
    expect(stray?.parentId).toBeNull();
  });

  it('reuses a folder with the same name in the same place', () => {
    const first = createFolder('Chemistry');
    const again = createFolder('chemistry');
    expect(again?.id).toBe(first!.id);
    expect(folderStore.all()).toHaveLength(1);
    const nested = createFolder('Chemistry', first!.id);
    expect(nested?.id).not.toBe(first!.id);
    expect(nested?.parentId).toBe(first!.id);
  });

  it('lists options with their full path, parents first', () => {
    const biology = createFolder('Biology')!;
    createFolder('Unit 2', biology.id);
    createFolder('Unit 1', biology.id);
    expect(folderOptions(folderStore.all()).map((o) => o.label)).toEqual(['Biology', 'Biology / Unit 1', 'Biology / Unit 2']);
    expect(folderPath(folderStore.all(), biology.id).map((f) => f.name)).toEqual(['Biology']);
  });

  it('shows folders in a parent cycle or naming themselves at the top level', () => {
    const row = (id: string, name: string, parentId: string | null): Folder => ({ id, name, color: 'cobalt', parentId, createdAt: 1, updatedAt: 1 });
    const alpha = row('folderaa1', 'Alpha', 'folderbb1');
    const beta = row('folderbb1', 'Beta', 'folderaa1');
    const self = row('foldercc1', 'Self', 'foldercc1');
    const top = row('folderdd1', 'Top', null);
    const child = row('folderaa2', 'Child', 'folderaa1');
    const all = [alpha, beta, self, top, child];
    expect(childFolders(all, null).map((f) => f.name)).toEqual(['Alpha', 'Beta', 'Self', 'Top']);
    // A folder filed inside a cycle member stays inside it.
    expect(childFolders(all, alpha.id).map((f) => f.name)).toEqual(['Child']);
    expect(folderOptions(all).map((o) => o.label)).toContain('Alpha / Child');
    expect(folderPath(all, child.id).map((f) => f.name)).toEqual(['Alpha', 'Child']);
    expect(folderPath(all, alpha.id).map((f) => f.name)).toEqual(['Alpha']);
  });

  it('shows every member of a three-folder cycle at the top level, children still inside', () => {
    const row = (id: string, name: string, parentId: string | null): Folder => ({ id, name, color: 'cobalt', parentId, createdAt: 1, updatedAt: 1 });
    const a = row('folderaa1', 'Alpha', 'foldercc1');
    const b = row('folderbb1', 'Beta', 'folderaa1');
    const c = row('foldercc1', 'Gamma', 'folderbb1');
    const child = row('folderaa2', 'Child', 'folderaa1');
    const all = [a, b, c, child];
    expect(childFolders(all, null).map((f) => f.name)).toEqual(['Alpha', 'Beta', 'Gamma']);
    expect(childFolders(all, a.id).map((f) => f.name)).toEqual(['Child']);
    expect(folderPath(all, a.id).map((f) => f.name)).toEqual(['Alpha']);
    expect(folderPath(all, child.id).map((f) => f.name)).toEqual(['Alpha', 'Child']);
    expect(folderOptions(all).map((o) => o.label)).toEqual(['Alpha', 'Alpha / Child', 'Beta', 'Gamma']);
  });

  it('keeps a depth-two lead-in chain into a cycle nested under the cycle member', () => {
    const row = (id: string, name: string, parentId: string | null): Folder => ({ id, name, color: 'cobalt', parentId, createdAt: 1, updatedAt: 1 });
    const alpha = row('folderaa1', 'Alpha', 'folderbb1');
    const beta = row('folderbb1', 'Beta', 'folderaa1');
    const mid = row('foldercc1', 'Mid', 'folderaa1');
    const leaf = row('folderdd1', 'Leaf', 'foldercc1');
    const all = [alpha, beta, mid, leaf];
    expect(folderPath(all, leaf.id).map((f) => f.name)).toEqual(['Alpha', 'Mid', 'Leaf']);
    expect(childFolders(all, alpha.id).map((f) => f.name)).toEqual(['Mid']);
    expect(folderOptions(all).map((o) => o.label)).toContain('Alpha / Mid / Leaf');
  });

  it('refuses a rename onto a cycle sibling using effective parents (W3-10)', () => {
    const row = (id: string, name: string, parentId: string | null): Folder => ({ id, name, color: 'cobalt', parentId, createdAt: 1, updatedAt: 1 });
    folderStore.put(row('folderaa1', 'Alpha', 'folderbb1'), row('folderbb1', 'Beta', 'folderaa1'));
    // Both count as top-level siblings, so neither name is free for the other.
    expect(renameFolder('folderbb1', 'alpha')).toBe(false);
    expect(folderStore.get('folderbb1')?.name).toBe('Beta');
    expect(renameFolder('folderaa1', 'Gamma')).toBe(true);
    expect(folderStore.get('folderaa1')?.name).toBe('Gamma');
  });

  it('renders the folder picker for 3000 nested folders well under 50 ms (W3-09)', () => {
    const chain: Folder[] = Array.from({ length: 3000 }, (_, i) => ({
      id: `f${String(i).padStart(7, '0')}`,
      name: `Level ${i}`,
      color: 'cobalt',
      parentId: i === 0 ? null : `f${String(i - 1).padStart(7, '0')}`,
      createdAt: 1,
      updatedAt: 1
    }));
    // Warm any per-list memoisation, then measure repeated picker walks on
    // the same list identity: best of three, so machine load does not flake it.
    expect(folderOptions(chain)).toHaveLength(3);
    let best = Number.POSITIVE_INFINITY;
    for (let i = 0; i < 3; i += 1) {
      const start = performance.now();
      folderOptions(chain);
      childFolders(chain, null);
      childFolders(chain, 'f0000001');
      folderPath(chain, 'f0000002');
      best = Math.min(best, performance.now() - start);
    }
    expect(best).toBeLessThan(50);
  }, 30_000);

  it('treats a folder whose parent is gone as top-level', () => {
    const orphan: Folder = { id: newId(), name: 'Orphan', color: 'mint', parentId: newId(), createdAt: 1, updatedAt: 1 };
    folderStore.put(orphan);
    expect(childFolders(folderStore.all(), null).map((f) => f.id)).toContain(orphan.id);
    expect(folderPath(folderStore.all(), orphan.id).map((f) => f.id)).toEqual([orphan.id]);
    expect(folderPath(folderStore.all(), 'zzzzzz')).toEqual([]);
  });

  it('refuses to rename a folder onto a sibling with the same name', () => {
    const biology = createFolder('Biology')!;
    const chemistry = createFolder('Chemistry')!;
    expect(renameFolder(chemistry.id, 'biology')).toBe(false);
    expect(folderStore.get(chemistry.id)?.name).toBe('Chemistry');
    // The same folder under a new case is still its own rename.
    expect(renameFolder(biology.id, 'BIOLOGY')).toBe(true);
    expect(folderStore.get(biology.id)?.name).toBe('BIOLOGY');
    // A blank name and a missing folder refuse too.
    expect(renameFolder(biology.id, '   ')).toBe(false);
    expect(renameFolder('zzzzzz', 'New name')).toBe(false);
  });

  it('stamps updatedAt on create and rename, and backfills it from createdAt', () => {
    const folder = createFolder('Stamped')!;
    expect(folder.updatedAt).toBe(folder.createdAt);
    expect(renameFolder(folder.id, 'Restamped')).toBe(true);
    expect(folderStore.get(folder.id)?.updatedAt).toBeGreaterThanOrEqual(folder.createdAt);
    // A folder saved before updatedAt existed counts as changed when it was made.
    expect(parseFolder({ id: newId(), name: 'Old', createdAt: 42 })?.updatedAt).toBe(42);
  });

  it('stamps updatedAt on every folder change, moves included, and not on a no-op', () => {
    const folder: Folder = { id: newId(), name: 'Moved', color: 'mint', parentId: null, createdAt: 5, updatedAt: 5 };
    folderStore.put(folder);
    folderStore.change(folder.id, (f) => f);
    expect(folderStore.get(folder.id)?.updatedAt).toBe(5);
    const parent = createFolder('Parent')!;
    folderStore.change(folder.id, (f) => ({ ...f, parentId: parent.id }));
    expect(folderStore.get(folder.id)?.parentId).toBe(parent.id);
    expect(folderStore.get(folder.id)?.updatedAt).toBeGreaterThan(5);
  });

  it('rejects junk folders and defaults a bad colour', () => {
    expect(parseFolder(null)).toBeNull();
    expect(parseFolder('Biology')).toBeNull();
    expect(parseFolder({ id: 'no!', name: 'Biology' })).toBeNull();
    expect(parseFolder({ id: newId(), name: '   ' })).toBeNull();
    const good = parseFolder({ id: newId(), name: '  My   folder ', color: 'neon', parentId: 9, createdAt: 'x' });
    expect(good).toMatchObject({ name: 'My folder', color: 'cobalt', parentId: null, createdAt: 0 });
  });
});

describe('notes', () => {
  it('takes a leading heading as the title when none is given', () => {
    const note = createNote({ body: '# Cells\n\nThe **nucleus**.' });
    expect(note.title).toBe('Cells');
    expect(note.body).toBe('The **nucleus**.');
    const kept = createNote({ title: 'Given', body: '# Heading\n\nText' });
    expect(kept.title).toBe('Given');
    expect(kept.body).toContain('# Heading');
  });

  it('edits title and body, stamping the change time', () => {
    const note = createNote({ title: 'A', body: 'one' });
    editNote(note.id, { title: 'My   note', body: 'two' });
    const after = noteStore.get(note.id)!;
    expect(after.title).toBe('My note');
    expect(after.body).toBe('two');
    expect(after.updatedAt).toBeGreaterThanOrEqual(note.updatedAt);
    editNote('zzzzzz', { body: 'gone' });
    expect(noteStore.all()).toHaveLength(1);
  });

  it('rejects junk notes and drops a malformed set link', () => {
    expect(parseNote(null)).toBeNull();
    expect(parseNote({ id: newId() })).toBeNull();
    expect(parseNote({ id: 'bad!', body: 'x' })).toBeNull();
    const note = parseNote({ id: newId(), title: 4, body: 'x', folderId: 'no!', setId: 'xyz' });
    expect(note).toMatchObject({ title: '', folderId: null, setId: null });
    expect(parseNote({ id: newId(), body: 'x', setId: 'abcdef12' })?.setId).toBe('abcdef12');
  });

  it('creates many notes in one storage write, keeping each body exact', () => {
    const writes: string[] = [];
    const original = Storage.prototype.setItem;
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (this: Storage, key: string, value: string) {
      if (key === NOTES_KEY) writes.push(value);
      return original.call(this, key, value);
    });
    const inputs = Array.from({ length: 50 }, (_unused, i) => ({
      title: `Note ${i}`,
      body: `# Note ${i}\n\n\`\`\`js\nconst x${i} = ${i};\n\`\`\`\n\nMath $x_${i} + y$ stays.`
    }));
    const notes = createNotes(inputs);
    vi.restoreAllMocks();
    expect(notes).toHaveLength(50);
    expect(new Set(notes.map((n) => n.id)).size).toBe(50);
    // The heading repeats the given title, so createNote's rule strips it once.
    expect(notes[3]?.body).toBe('```js\nconst x3 = 3;\n```\n\nMath $x_3 + y$ stays.');
    expect(writes).toHaveLength(1);
    expect(JSON.parse(writes[0] ?? '[]')).toHaveLength(50);
    expect(noteStore.all()).toHaveLength(50);
    expect(createNotes([])).toEqual([]);
    expect(writes).toHaveLength(1);
  });

  it('re-rolls a clashing id so no note in a batch replaces another', () => {
    vi.spyOn(Date, 'now').mockReturnValue(1_700_000_000_000);
    let calls = 0;
    // The first two notes draw the same random part; the re-roll draws a new one.
    vi.spyOn(globalThis.crypto, 'getRandomValues').mockImplementation(<T extends ArrayBufferView | null>(array: T): T => {
      calls += 1;
      if (array instanceof Uint32Array) array[0] = calls <= 2 ? 42 : calls;
      return array;
    });
    const notes = createNotes([{ body: 'one' }, { body: 'two' }]);
    vi.restoreAllMocks();
    expect(new Set(notes.map((n) => n.id)).size).toBe(2);
    expect(noteStore.all().map((n) => n.body).sort()).toEqual(['one', 'two']);
  });

  it('keeps a refused note write and retries it', () => {
    quota();
    const note = createNote({ title: 'Kept', body: 'still here' });
    vi.restoreAllMocks();
    expect(noteStore.get(note.id)?.title).toBe('Kept');
    expect(localStorage.getItem(NOTES_KEY)).toBeNull();
    expect(retryUnsaved()).toBe(true);
    expect(storedIds<Note>(NOTES_KEY)).toEqual([note.id]);
  });
});

describe('quizzes', () => {
  const question = { prompt: 'Which cell makes energy?', choices: ['Nucleus', 'Mitochondria'], answer: 1, why: 'It makes ATP.' };

  it('saves a quiz and records sittings, keeping the best', () => {
    const quiz = createQuiz({ title: 'Cells', questions: [question] })!;
    expect(quiz.questions).toHaveLength(1);
    recordQuiz(quiz.id, { correct: 3, total: 4 }, 100);
    recordQuiz(quiz.id, { correct: 1, total: 4 }, 200);
    const after = quizStore.get(quiz.id)!;
    expect(after.last).toMatchObject({ correct: 1, total: 4, at: 200 });
    expect(after.best).toMatchObject({ correct: 3, total: 4, at: 100 });
    expect(storedIds<Note>(QUIZZES_KEY)).toEqual([quiz.id]);
  });

  it('migrates legacy quiz scores once and bounds recent history without collapsing equal-time sittings', () => {
    const quiz = createQuiz({ title: 'Cells', questions: [question] })!;
    const { sittings: _history, ...legacy } = quiz;
    const first = { correct: 1, total: 1, at: 100 };
    quizStore.put(parseQuiz({ ...legacy, best: first, last: first })!);
    expect(quizStore.get(quiz.id)?.sittings).toEqual([first]);
    recordQuiz(quiz.id, { correct: 0, total: 1 }, 200);
    recordQuiz(quiz.id, { correct: 0, total: 1 }, 200);
    expect(quizStore.get(quiz.id)?.sittings).toHaveLength(3);
    for (let i = 0; i < 60; i++) recordQuiz(quiz.id, { correct: 0, total: 1 }, 300 + i);
    const stored = parseQuiz(JSON.parse(localStorage.getItem(QUIZZES_KEY)!)[0])!;
    expect(stored.sittings).toHaveLength(60);
    expect(stored.sittings?.[0]?.at).toBe(300);
    expect(stored.best).toEqual(first);
    expect(parseQuiz({ ...stored, sittings: [first, { correct: 3, total: 2, at: 100 }, { correct: 0.5, total: 1, at: 100 }, { correct: 0, total: 1, at: 'invalid' }] })?.sittings).toEqual([first]);
  });

  it('rejects questions that cannot be answered', () => {
    expect(parseQuestion(null)).toBeNull();
    expect(parseQuestion({ prompt: 'Q?', choices: ['Only'], answer: 0 })).toBeNull();
    expect(parseQuestion({ prompt: 'Q?', choices: ['A', 'a'], answer: 0 })).toBeNull();
    expect(parseQuestion({ prompt: 'Q?', choices: ['A', 'B'], answer: 2 })).toBeNull();
    expect(parseQuestion({ prompt: 'Q?', choices: ['A', ' '], answer: 0 })).toBeNull();
    expect(parseQuestion({ ...question, choices: ['A', 'B', 'C', 'D', 'E', 'F', 'G'] })).toBeNull();
    expect(createQuiz({ title: 'Empty', questions: [null, { prompt: 'Q?' }] })).toBeNull();
    expect(parseQuiz({ id: newId(), title: 'T', questions: [] })).toBeNull();
    expect(parseQuiz({ id: 'bad!', questions: [question] })).toBeNull();
  });

  it('sends a missed question into review due tomorrow, and a right answer moves it out (#281)', () => {
    const DAY = 20_000;
    const other = { prompt: 'Where is DNA held?', choices: ['Nucleus', 'Golgi'], answer: 0, why: '' };
    const quiz = createQuiz({ title: 'Cells', questions: [question, other] })!;
    recordQuizOutcomes(quiz.id, [{ question: 0, correct: false }, { question: 1, correct: true }], DAY, 100);
    let after = quizStore.get(quiz.id)!;
    // The second question was right but never missed, so it is not enrolled.
    expect(after.review).toEqual({
      '0': {
        box: 1,
        due: DAY + 1,
        seen: 1,
        misses: 1,
        fsrs: expect.objectContaining({ due: DAY + 1, reviews: 1, lapses: 0 })
      }
    });
    expect(dueQuizQuestions([after], DAY)).toEqual([]);
    expect(dueQuizQuestions([after], DAY + 1).map((d) => d.questionIndex)).toEqual([0]);
    expect(nextQuizDueDay([after])).toBe(DAY + 1);

    recordQuizOutcomes(quiz.id, [{ question: 0, correct: true }], DAY + 1, 200);
    after = quizStore.get(quiz.id)!;
    expect(after.review?.['0']).toEqual({
      box: 2,
      due: DAY + 3,
      seen: 2,
      misses: 1,
      fsrs: expect.objectContaining({ due: DAY + 3, reviews: 2 })
    });
    expect(dueQuizQuestions([after], DAY + 1)).toEqual([]);

    recordQuizOutcomes(quiz.id, [{ question: 0, correct: false }], DAY + 3, 300);
    after = quizStore.get(quiz.id)!;
    expect(after.review?.['0']).toEqual({
      box: 1,
      due: DAY + 4,
      seen: 3,
      misses: 2,
      fsrs: expect.objectContaining({ due: DAY + 4, reviews: 3, lapses: 1 })
    });
    // Out-of-range and unknown quizzes change nothing.
    recordQuizOutcomes(quiz.id, [{ question: 9, correct: false }], DAY + 4, 400);
    recordQuizOutcomes('zzzzzz', [{ question: 0, correct: false }], DAY + 4, 400);
    expect(quizStore.get(quiz.id)).toEqual(after);
  });

  it('keeps review history when questions are edited, removed or added (#281)', () => {
    const DAY = 20_000;
    const q1 = { prompt: 'First?', choices: ['A', 'B'], answer: 0, why: '' };
    const q2 = { prompt: 'Second?', choices: ['C', 'D'], answer: 1, why: '' };
    const q3 = { prompt: 'Third?', choices: ['E', 'F'], answer: 0, why: '' };
    const quiz = createQuiz({ title: 'Cells', questions: [q1, q2, q3] })!;
    recordQuizOutcomes(quiz.id, [{ question: 0, correct: false }, { question: 1, correct: false }, { question: 2, correct: false }], DAY, 100);
    // Keep the third and first questions (edited), drop the second: histories follow their questions.
    replaceQuizQuestions(quiz.id, [{ ...q3, prompt: 'Third, edited?' }, { ...q1, prompt: 'First, edited?' }], [2, 0], 200);
    const after = quizStore.get(quiz.id)!;
    expect(after.questions.map((q) => q.prompt)).toEqual(['Third, edited?', 'First, edited?']);
    expect(after.review).toEqual({
      '0': {
        box: 1,
        due: DAY + 1,
        seen: 1,
        misses: 1,
        fsrs: expect.objectContaining({ due: DAY + 1, reviews: 1, lapses: 0 })
      },
      '1': {
        box: 1,
        due: DAY + 1,
        seen: 1,
        misses: 1,
        fsrs: expect.objectContaining({ due: DAY + 1, reviews: 1, lapses: 0 })
      }
    });
    expect(dueQuizQuestions(quizStore.all(), DAY + 1).map((d) => d.question.prompt)).toEqual(['Third, edited?', 'First, edited?']);
    // A deleted quiz contributes nothing to review.
    quizStore.remove(quiz.id);
    expect(dueQuizQuestions(quizStore.all(), DAY + 1)).toEqual([]);
    expect(nextQuizDueDay(quizStore.all())).toBeNull();
  });

  it('parses review items defensively and defaults quizzes saved before #281 to none', () => {
    const other = { prompt: 'Where is DNA held?', choices: ['Nucleus', 'Golgi'], answer: 0, why: '' };
    const valid = { box: 2, due: 5, seen: 3, misses: 1 };
    const quiz = parseQuiz({
      id: newId(),
      title: 'Cells',
      questions: [question, other],
      review: { '0': valid, '1': { box: 9, due: 5, seen: 1, misses: 0 }, '2': valid, x: valid, '01': valid }
    })!;
    expect(quiz.review).toEqual({
      '0': { ...valid, fsrs: expect.objectContaining({ due: 5, reviews: 3, lapses: 1 }) }
    });
    expect(parseQuiz({ id: newId(), title: 'Old', questions: [question] })?.review).toEqual({});
    expect(parseQuiz({ id: newId(), title: 'Old', questions: [question], review: 'junk' })?.review).toEqual({});
  });

  it('keeps the folder link and defaults scores from junk', () => {
    const folderId = newId();
    const quiz = parseQuiz({ id: newId(), title: '', folderId, questions: [question], best: { correct: 9, total: 4 }, last: 'x' });
    expect(quiz?.title).toBe('Quiz');
    expect(quiz?.folderId).toBe(folderId);
    expect(quiz?.best).toMatchObject({ correct: 4, total: 4 });
    expect(quiz?.last).toBeNull();
  });
});

describe('folder keys', () => {
  it('stores folders under their own key', () => {
    const folder = createFolder('Geography')!;
    expect(storedIds<Folder>(FOLDERS_KEY)).toEqual([folder.id]);
  });
});

describe('AI undo of a folder', () => {
  it('refuses to remove a folder that now holds things, and removes an empty one', () => {
    const folder = createFolder('AI folder')!;
    const note = createNote({ title: 'Inside', body: 'x', folderId: folder.id });
    expect(libraryTools.undoItem('folder', folder.id, folder.createdAt)).toBe(false);
    expect(folderStore.get(folder.id)).toBeTruthy();
    noteStore.remove(note.id);
    expect(libraryTools.undoItem('folder', folder.id, folder.createdAt)).toBe(true);
    expect(folderStore.get(folder.id)).toBeUndefined();
  });
});

describe('AI append quiz questions', () => {
  const q = (prompt: string) => ({ prompt, choices: ['a', 'b'], answer: 0, why: '' });

  it('appends to the end, clears stale scores, and undo removes only that tail', () => {
    const quiz = createQuiz({ title: 'Append me', questions: [q('First?')] })!;
    recordQuiz(quiz.id, { correct: 1, total: 1 }, 1000);
    const made = libraryTools.appendQuizQuestions!(quiz.id, [q('Second?'), q('Third?')])!;
    expect(made).toMatchObject({ quizId: quiz.id, added: 2, total: 3 });
    expect(quizStore.get(quiz.id)?.questions.map((x) => x.prompt)).toEqual(['First?', 'Second?', 'Third?']);
    expect(quizStore.get(quiz.id)).toMatchObject({ best: null, last: null });

    recordQuiz(quiz.id, { correct: 3, total: 3 }, 2000);
    expect(libraryTools.undoAppendQuizQuestions!(quiz.id, made.appended)).toBe(true);
    expect(quizStore.get(quiz.id)?.questions.map((x) => x.prompt)).toEqual(['First?']);
    expect(quizStore.get(quiz.id)).toMatchObject({ best: null, last: null });
  });

  it('undo refuses when the quiz grew after, or its tail changed', () => {
    const quiz = createQuiz({ title: 'Append me', questions: [q('First?')] })!;
    const made = libraryTools.appendQuizQuestions!(quiz.id, [q('Second?')])!;
    libraryTools.appendQuizQuestions!(quiz.id, [q('Later?')]);
    expect(libraryTools.undoAppendQuizQuestions!(quiz.id, made.appended)).toBe(false);
    expect(quizStore.get(quiz.id)?.questions).toHaveLength(3);

    const quiz2 = createQuiz({ title: 'Append me 2', questions: [q('First?')] })!;
    const made2 = libraryTools.appendQuizQuestions!(quiz2.id, [q('Second?')])!;
    quizStore.change(quiz2.id, (old) => ({ ...old, questions: old.questions.map((x, i) => (i === 1 ? { ...x, prompt: 'Edited?' } : x)) }));
    expect(libraryTools.undoAppendQuizQuestions!(quiz2.id, made2.appended)).toBe(false);
    expect(quizStore.get(quiz2.id)?.questions.map((x) => x.prompt)).toEqual(['First?', 'Edited?']);
  });

  it('append refuses past 100 questions, and undoing nothing refuses', () => {
    const quiz = createQuiz({ title: 'Full', questions: Array.from({ length: 100 }, (_, i) => q(`Q${i}?`)) })!;
    expect(libraryTools.appendQuizQuestions!(quiz.id, [q('One more?')])).toBeNull();
    expect(libraryTools.undoAppendQuizQuestions!(quiz.id, [])).toBe(false);
    expect(quizStore.get(quiz.id)?.questions).toHaveLength(100);
  });
});

describe('AI undo after the learner changed something else (#642)', () => {
  const question = { prompt: 'Q', choices: ['a', 'b'], answer: 0, why: '' };

  it('keeps a note, quiz or presentation the learner moved, and a note made into a set', () => {
    const folder = createFolder('Mine')!;
    const note = libraryTools.createNote({ title: 'Cells', markdown: 'x' });
    const linked = libraryTools.createNote({ title: 'Linked', markdown: 'x' });
    const quiz = libraryTools.createQuiz({ title: 'Quiz', questions: [question] })!;
    const undo = [undoMade(libraryTools, { kind: 'note', item: note }), undoMade(libraryTools, { kind: 'note', item: linked }), undoMade(libraryTools, { kind: 'quiz', item: quiz })];
    noteStore.change(note.id, (n) => ({ ...n, folderId: folder.id }));
    noteStore.change(linked.id, (n) => ({ ...n, setId: 'set000001' }));
    quizStore.change(quiz.id, (q) => ({ ...q, folderId: folder.id }));
    expect(undo.map((run) => run())).toEqual([false, false, false]);
    expect([noteStore.get(note.id), noteStore.get(linked.id), quizStore.get(quiz.id)].every(Boolean)).toBe(true);
  });

  it.each([{ name: 'Renamed' }, { color: 'lime' as const }, { examDate: '2027-05-01' }, { examCapacity: 20 }])('keeps a folder the learner changed: %o', (change) => {
    const folder = libraryTools.createFolder('AI folder', null)!;
    const undo = undoMade(libraryTools, { kind: 'folder', item: folder });
    folderStore.change(folder.id, (f) => ({ ...f, ...change }));
    expect(undo()).toBe(false);
    expect(folderStore.get(folder.id)).toBeTruthy();
  });

  it('still undoes untouched items, and ones whose later AI change was undone', () => {
    const folder = libraryTools.createFolder('AI folder', null)!;
    const note = libraryTools.createNote({ title: 'Cells', markdown: 'x' });
    const undo = [undoMade(libraryTools, { kind: 'note', item: note }), undoMade(libraryTools, { kind: 'folder', item: folder })];
    libraryTools.moveItem('note', note.id, folder.id);
    libraryTools.moveItem('note', note.id, null, note.updatedAt);
    folderStore.change(folder.id, (f) => ({ ...f, examDate: '2027-05-01' }));
    folderStore.change(folder.id, ({ examDate: _examDate, ...f }) => f);
    expect(undo.map((run) => run())).toEqual([true, true]);
  });
});
