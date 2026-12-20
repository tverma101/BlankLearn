/**
 * The library lives in IndexedDB (#275): a library seeded the old way, in
 * localStorage, opens unchanged after a reload and its values now sit in
 * IndexedDB; and two pages of one browser context editing different notes
 * keep both edits. Silent browser: no audio, no speech.
 */
import { expect, test, type Page } from '@playwright/test';
import { SEED, noteSource, notesRegion, seedLibrary, setsRegion } from './helpers';

test.use({ launchOptions: { args: ['--mute-audio'] } });

/** Read every row of the library database, as the app itself never exposes it. */
async function readLibraryEntries(page: Page): Promise<Array<{ key: string; value: string }>> {
  return page.evaluate(
    () =>
      new Promise<Array<{ key: string; value: string }>>((resolve, reject) => {
        const open = indexedDB.open('blanklearn-library');
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const db = open.result;
          const request = db.transaction('entries', 'readonly').objectStore('entries').getAll();
          request.onsuccess = () => {
            const rows = request.result as Array<{ key: string; value: string }>;
            db.close();
            resolve(rows);
          };
          request.onerror = () => reject(request.error);
        };
      })
  );
}

async function storedNoteTitles(page: Page): Promise<string[]> {
  const rows = await readLibraryEntries(page);
  const notes = rows.find((row) => row.key === 'blanklearn:notes:v1');
  const list = JSON.parse(notes?.value ?? '[]') as Array<{ title: string }>;
  return list.map((note) => note.title);
}

test('a library seeded in localStorage opens unchanged and now lives in IndexedDB', async ({ page }) => {
  await seedLibrary(page);
  await page.goto('/#/notes');
  for (const title of [SEED.noteTitle, SEED.extraNoteTitle]) {
    await expect(notesRegion(page).getByText(title, { exact: true })).toBeVisible();
  }
  await page.goto('/#/sets');
  for (const title of [SEED.quizTitle, SEED.setTitle]) {
    await expect(setsRegion(page).getByText(title, { exact: true })).toBeVisible();
  }

  // The old localStorage copies were removed only after the IndexedDB copies
  // were read back, and the values are really there now.
  const migrated = await page.evaluate(() => ({
    notes: localStorage.getItem('blanklearn:notes:v1'),
    recent: localStorage.getItem('blanklearn:recent:v1'),
    quizzes: localStorage.getItem('blanklearn:quizzes:v1')
  }));
  expect(migrated.notes).toBeNull();
  expect(migrated.recent).toBeNull();
  expect(migrated.quizzes).toBeNull();

  const rows = await readLibraryEntries(page);
  const byKey = new Map(rows.map((row) => [row.key, row.value]));
  expect(JSON.parse(byKey.get('blanklearn:notes:v1') ?? '[]').map((n: { id: string }) => n.id)).toEqual(
    expect.arrayContaining([SEED.noteId, 'notee2e0002'])
  );
  // The per-key change counter travelled with the migration (#275).
  const versions = JSON.parse(byKey.get('__blanklearn_storage_versions_v1') ?? '{}') as Record<string, { version: number }>;
  expect(versions['blanklearn:notes:v1']?.version).toBeGreaterThanOrEqual(1);
});

test('two pages editing different notes keep both edits', async ({ page }) => {
  await page.context().addInitScript(() => {
    const w = window as unknown as { speechSynthesis?: unknown; HTMLMediaElement: typeof HTMLMediaElement };
    w.speechSynthesis = {
      speak() {},
      cancel() {},
      getVoices: () => [],
      speaking: false,
      pending: false,
      paused: false,
      addEventListener() {},
      removeEventListener() {}
    };
    w.HTMLMediaElement.prototype.play = function play() {
      return Promise.resolve();
    };
  });

  await seedLibrary(page);
  const other = await page.context().newPage();
  await other.goto('/#/notes');
  await expect(notesRegion(other).getByText(SEED.noteTitle, { exact: true })).toBeVisible();

  // Each page makes its own new note, from the same starting library.
  await page.goto('/');
  await page.getByRole('button', { name: /New note/ }).click();
  await page.getByLabel('Note title').pressSequentially('Alpha note');
  await page.getByLabel('Note body').pressSequentially('Written in the first page.');

  await other.goto('/');
  await other.getByRole('button', { name: /New note/ }).click();
  await other.getByLabel('Note title').pressSequentially('Beta note');
  await other.getByLabel('Note body').pressSequentially('Written in the second page.');

  // Each page also edits a different seeded note.
  await page.goto(`/#/note/${SEED.noteId}`);
  await (await noteSource(page)).fill('- **Chlorophyll**: absorbs sunlight (edited in page one)');

  await other.goto('/#/note/notee2e0002');
  await (await noteSource(other)).fill('Rivers flow downhill to the sea (edited in page two).');

  // Both new notes reach both pages, with no reload.
  for (const p of [page, other]) {
    await p.goto('/#/notes');
    await expect(notesRegion(p).getByText('Alpha note', { exact: true })).toBeVisible();
    await expect(notesRegion(p).getByText('Beta note', { exact: true })).toBeVisible();
    await expect(notesRegion(p).getByText(SEED.noteTitle, { exact: true })).toBeVisible();
    await expect(notesRegion(p).getByText(SEED.extraNoteTitle, { exact: true })).toBeVisible();
  }

  // And the durable copy holds both new notes and both edits.
  await expect
    .poll(() => storedNoteTitles(page), { timeout: 10_000 })
    .toEqual(expect.arrayContaining(['Alpha note', 'Beta note', SEED.noteTitle, SEED.extraNoteTitle]));
  // Note edits save after a short pause, so wait for both bodies too; a lost update never arrives.
  const storedBodies = async () => {
    const rows = await readLibraryEntries(page);
    const notes = JSON.parse(rows.find((row) => row.key === 'blanklearn:notes:v1')?.value ?? '[]') as Array<{ id: string; body: string }>;
    const byId = new Map(notes.map((note) => [note.id, note.body]));
    return [byId.get(SEED.noteId) ?? '', byId.get('notee2e0002') ?? ''];
  };
  await expect
    .poll(storedBodies, { timeout: 10_000 })
    .toEqual([expect.stringContaining('edited in page one'), expect.stringContaining('edited in page two')]);
});
