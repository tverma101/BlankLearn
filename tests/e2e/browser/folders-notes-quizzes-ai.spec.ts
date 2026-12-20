/**
 * End-to-end flows across the library, notes and quizzes, and Ask AI (#282):
 * folders that hold a moved note, set and quiz across a reload and a search;
 * a note that survives a reload mid-typing and becomes a set; a study pack
 * saved by the mock AI, opened and undone; and no sideways scroll at 390px.
 * The AI is the local mock server only: the browser talks browser-to-server,
 * no key or answer key is involved, and nothing leaves localhost.
 */
import { expect, test, type Locator } from '@playwright/test';
import {
  MOCK_ORIGIN,
  SEED,
  connectMock,
  createFolderInLibrary,
  expectNoHorizontalScroll,
  libraryRegion,
  moveRowToFolder,
  seedLibrary,
  noteSource,
  pickMore
} from './helpers';

test('make a folder, move a note, set and quiz into it, reload, then find them by search', async ({ page }) => {
  await seedLibrary(page);
  await page.goto('/#/library');
  const library = libraryRegion(page);
  await expect(page.getByRole('heading', { name: 'Library', exact: true })).toBeVisible();
  for (const title of [SEED.noteTitle, SEED.setTitle, SEED.quizTitle]) {
    await expect(library.getByText(title, { exact: true })).toBeVisible();
  }

  await createFolderInLibrary(page, SEED.folderName);
  for (const title of [SEED.noteTitle, SEED.setTitle, SEED.quizTitle]) {
    await moveRowToFolder(page, title, SEED.folderName);
    // Moved rows leave the top level.
    await expect(library.getByText(title, { exact: true })).toHaveCount(0);
  }

  await library.getByRole('button', { name: SEED.folderName, exact: true }).click();
  await expect(page.getByRole('heading', { name: SEED.folderName, exact: true })).toBeVisible();
  for (const title of [SEED.noteTitle, SEED.setTitle, SEED.quizTitle]) {
    await expect(library.getByText(title, { exact: true })).toBeVisible();
  }

  // A reload inside the folder keeps everything where it was put.
  await page.reload();
  await expect(page.getByRole('heading', { name: SEED.folderName, exact: true })).toBeVisible();
  for (const title of [SEED.noteTitle, SEED.setTitle, SEED.quizTitle]) {
    await expect(library.getByText(title, { exact: true })).toBeVisible();
  }

  // Search looks everywhere and names the folder each hit lives in.
  await page.goto('/#/library');
  await page.getByLabel('Search library').fill('Photosynthesis');
  for (const title of [SEED.noteTitle, SEED.setTitle, SEED.quizTitle]) {
    await expect(library.getByText(title, { exact: true })).toBeVisible();
    await expect(library.locator('li').filter({ hasText: title })).toContainText(SEED.folderName);
  }
  await expect(library.getByText(SEED.extraNoteTitle, { exact: true })).toHaveCount(0);
});

test('a note reloaded mid-typing keeps its text, then makes a study set', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: /New note/ }).click();

  const title = page.getByLabel('Note title');
  const body = page.getByLabel('Note body');
  const firstLines = '- **Mitochondria**: makes ATP\n- **Ribosome**: makes proteins\n';
  await title.pressSequentially('Cell parts');
  await body.pressSequentially(firstLines);

  // Reloading while still typing loses nothing already written.
  await page.reload();
  await expect(title).toHaveValue('Cell parts');
  await expect(await noteSource(page)).toHaveValue(firstLines);
  const noteUrl = page.url();

  await body.pressSequentially('- **Nucleus**: holds DNA\n- **Membrane**: controls what enters the cell\n');
  await pickMore(page, 'Cell parts', 'Make a study set');

  await expect(page.getByRole('heading', { name: 'Cell parts', exact: true })).toBeVisible();

  // The note now knows its set, and the set is in the library.
  await page.goto(noteUrl);
  await page.getByRole('button', { name: 'More for Cell parts', exact: true }).click();
  await expect(page.getByRole('menuitem', { name: 'Update study set' })).toBeVisible();
  await expect(page.getByRole('menuitem', { name: 'Open study set' })).toBeVisible();
  await page.goto('/#/library');
  // The note and the set made from it sit side by side in the library.
  await expect(libraryRegion(page).getByText('Cell parts', { exact: true })).toHaveCount(2);
});

test('Ask AI saves a whole pack; open its note, then undo just that save', async ({ page, request }) => {
  await connectMock(page, 'mock-pack');

  await page.goto('/#/ask');
  await page.getByRole('button', { name: 'Study pack', exact: true }).click();
  await page.getByLabel('Message').fill('Make a full study pack on cells');
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(page.getByText('Your pack is ready.')).toBeVisible();

  for (const summary of [
    /^Done: Create folder “Mock pack”/,
    /^Done: Save note “Mock pack notes”/,
    /^Done: Create set “Mock pack cards”/,
    /^Done: Create quiz “Mock pack quiz”/
  ]) {
    await expect(page.getByRole('group', { name: summary })).toBeVisible();
  }

  // Open what the AI saved: the note itself.
  const noteCard = page.getByRole('group', { name: /^Done: Save note “Mock pack notes”/ });
  await noteCard.getByRole('link', { name: 'Open' }).click();
  await expect(page.getByLabel('Note title')).toHaveValue('Mock pack notes');
  await expect(await noteSource(page)).toHaveValue(/Mitochondria/);

  // Back in the chat, Undo removes that note save (and only that save).
  await page.goto('/#/ask');
  await expect(page.getByText('Your pack is ready.')).toBeVisible();
  await noteCard.getByRole('button', { name: 'Undo' }).click();
  await expect(page.getByRole('group', { name: /^Undone: Save note “Mock pack notes”/ })).toBeVisible();

  await page.goto('/#/library');
  const library = libraryRegion(page);
  await library.getByRole('button', { name: 'Mock pack', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Mock pack', exact: true })).toBeVisible();
  await expect(library.getByText('Mock pack notes', { exact: true })).toHaveCount(0);
  await expect(library.getByText('Mock pack cards', { exact: true })).toBeVisible();
  await expect(library.getByText('Mock pack quiz', { exact: true })).toBeVisible();

  // The browser called the local mock directly (never the app server), and
  // the tool results really went back to it. The mock's log holds no key.
  const seen = (await (await request.get(`${MOCK_ORIGIN}/__requests`)).json()) as Array<{
    url: string;
    body?: { messages?: Array<{ role?: string }>; model?: string };
  }>;
  expect(seen.length).toBeGreaterThan(0);
  expect(new Set(seen.map((entry) => entry.url))).toEqual(new Set(['/v1/models', '/v1/chat/completions']));
  expect(seen.some((entry) => entry.body?.messages?.some((message) => message.role === 'tool'))).toBe(true);
  expect(seen.every((entry) => entry.body?.model !== 'mock-pack' || entry.url === '/v1/chat/completions')).toBe(true);
});

test('no page scrolls sideways at 390px', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await seedLibrary(page, { withFolder: true });
  // Connect the mock so Ask AI shows its working form.
  await connectMock(page, 'mock-pack');

  const pages: Array<[string, string, () => Locator]> = [
    ['home', '/#/', () => page.getByRole('heading', { name: 'Home', exact: true })],
    ['library', '/#/library', () => page.getByRole('heading', { name: 'Library', exact: true })],
    ['folder', `/#/folder/${SEED.folderId}`, () => page.getByRole('heading', { name: SEED.folderName, exact: true })],
    ['note', `/#/note/${SEED.noteId}`, () => page.getByLabel('Note title')],
    ['quiz', `/#/quiz/${SEED.quizId}`, () => page.getByRole('region', { name: SEED.quizTitle })],
    ['set', `/#/set/${SEED.setId}`, () => page.getByRole('heading', { name: SEED.setTitle, exact: true })],
    ['dashboard', '/#/dashboard', () => page.getByRole('heading', { name: 'Progress', exact: true })],
    ['review', '/#/review', () => page.getByRole('heading', { name: 'Review', exact: true })],
    ['ask', '/#/ask', () => page.getByRole('heading', { name: 'What are you studying?' })],
    ['settings', '/#/settings', () => page.getByRole('heading', { name: 'Settings', exact: true })],
    ['settings AI', '/#/settings/ai', () => page.getByRole('heading', { name: 'Settings', exact: true })]
  ];

  for (const [label, hash, ready] of pages) {
    await page.goto(hash, { waitUntil: 'domcontentloaded' });
    await expect(ready(), label).toBeVisible();
    await expectNoHorizontalScroll(page, label);
  }

  // The old Make address lands on Ask AI instead.
  await page.goto('/#/create', { waitUntil: 'domcontentloaded' });
  await expect(page.getByRole('heading', { name: 'What are you studying?' }), 'create redirect').toBeVisible();
  await expectNoHorizontalScroll(page, 'create redirect');
});
