/**
 * Presentations by hand and the Library around every item type (areas 3-4):
 * create/edit/theme/present/download/delete a presentation; nested folders,
 * breadcrumbs, moving notes, sets, quizzes and decks; type-chip filtering,
 * A-Z sort; bulk-select sets to move and delete (with Undo); folder rename
 * and delete that leaves its items at the top level.
 * Browsers run headless and silent: --mute-audio plus stubs below.
 */
import { expect, test, type Page } from '@playwright/test';
import { notesRegion, pickMore, setsRegion } from './helpers';

test.use({ launchOptions: { args: ['--mute-audio'] } });

async function silence(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const w = window as unknown as {
      speechSynthesis?: { speak: () => void; cancel: () => void; getVoices: () => unknown[] };
      AudioContext?: unknown;
      webkitAudioContext?: unknown;
      mediaDevices?: unknown;
    };
    if (w.speechSynthesis) {
      w.speechSynthesis.speak = () => {};
      w.speechSynthesis.cancel = () => {};
      w.speechSynthesis.getVoices = () => [];
    }
    HTMLMediaElement.prototype.play = function play() {
      return Promise.resolve();
    };
    const node = { connect() {}, disconnect() {}, start() {}, stop() {} };
    class StubAudioContext {
      createOscillator() { return node; }
      createGain() { return { ...node, gain: { value: 0 } }; }
      createBufferSource() { return node; }
      createMediaStreamDestination() { return node; }
      createMediaStreamSource() { return node; }
      decodeAudioData() { return Promise.resolve({}); }
      resume() { return Promise.resolve(); }
      close() { return Promise.resolve(); }
    }
    w.AudioContext = StubAudioContext;
    w.webkitAudioContext = StubAudioContext;
    w.mediaDevices = {
      getUserMedia: () => Promise.resolve({ getTracks: () => [{ stop() {} }] }),
      enumerateDevices: () => Promise.resolve([])
    };
  });
}

/** Two nested folders, one of each item type at the top, two sets. */
async function seedLibrary(page: Page): Promise<void> {
  await silence(page);
  await page.goto('/');
  const now = Date.now();
  await page.evaluate((now) => {
    localStorage.setItem(
      'blanklearn:folders:v1',
      JSON.stringify([
        { id: 'folder001', name: 'Science folder', color: 'cobalt', parentId: null, createdAt: now - 5_000 },
        { id: 'folder002', name: 'Cells inner', color: 'mint', parentId: 'folder001', createdAt: now - 4_500 }
      ])
    );
    localStorage.setItem(
      'blanklearn:notes:v1',
      JSON.stringify([
        { id: 'notelib0001', title: 'Rich markdown note', body: 'A note.', folderId: null, createdAt: now - 4_000, updatedAt: now - 4_000, setId: null }
      ])
    );
    localStorage.setItem(
      'blanklearn:quizzes:v1',
      JSON.stringify([
        {
          id: 'quizlib0001',
          title: 'Cell quiz',
          folderId: null,
          questions: [
            { prompt: 'What makes ATP?', choices: ['Mitochondria', 'Nucleus'], answer: 0, why: 'Mitochondria.' }
          ],
          createdAt: now - 2_000,
          updatedAt: now - 2_000,
          best: null,
          last: null
        }
      ])
    );
    localStorage.setItem(
      'blanklearn:decks:v1',
      JSON.stringify([
        {
          id: 'decklib0001',
          title: 'Cell slides',
          folderId: null,
          theme: 'ocean',
          slides: [
            { layout: 'title', title: 'Cell slides', subtitle: 'Inside a cell', points: [], body: '', quote: '', by: '', big: '', visual: '', notes: 'Welcome.' },
            { layout: 'points', title: 'Mitochondria', subtitle: '', points: ['Makes ATP'], body: '', quote: '', by: '', big: '', visual: '', notes: '' }
          ],
          createdAt: now - 1_500,
          updatedAt: now - 1_500
        }
      ])
    );
    localStorage.setItem(
      'blanklearn:recent:v1',
      JSON.stringify([
        {
          id: 'abc123d4',
          title: 'Photosynthesis set',
          sourceMarkdown: '# Photosynthesis set\n\n- **Chlorophyll**: absorbs sunlight\n- **Glucose**: stores energy\n- **Oxygen**: released from water',
          difficulty: 45,
          blankCount: 3,
          updatedAt: now,
          score: null
        },
        {
          id: 'def456e7',
          title: 'Zoology set for sorting',
          sourceMarkdown: '# Zoology\n\n- **Zebra**: striped horse\n- **Yak**: hairy ox',
          difficulty: 45,
          blankCount: 2,
          updatedAt: now - 60_000,
          score: null
        }
      ])
    );
  }, now);
  await page.reload();
}

test('presentation: made by hand, retitled, recoloured, presented with the keyboard, downloaded as .pptx, deleted with Undo', async ({ page }) => {
  await seedLibrary(page);
  await page.goto('/#/notes');
  const notes = notesRegion(page);
  await notes.getByRole('button', { name: 'Add', exact: true }).click();
  await notes.getByRole('menuitem', { name: 'Presentation' }).click();

  const slides = page.getByRole('region', { name: 'Slide editor' });
  await expect(slides).toBeVisible();
  await slides.getByLabel('Title on slide 1', { exact: true }).fill('My handmade talk');
  await slides.getByLabel('Subtitle on slide 1', { exact: true }).fill('Typed by a learner');
  // The colour picker lives in the deck settings row, above the editor.
  await page.getByLabel('Slide colours').selectOption('night');
  await expect(page.locator('.dz-theme-night').first()).toBeVisible();
  // A second slide, so presenting can step through the talk.
  await slides.getByRole('button', { name: 'New slide', exact: true }).click();
  await slides.getByLabel('Title on slide 2', { exact: true }).fill('Second slide');
  await page.getByRole('button', { name: 'Done' }).click();

  // Back on the deck page, the talk is there and presenting it works.
  await expect(page.getByLabel('Presentation title')).toHaveValue('My handmade talk');
  const present = page.getByRole('button', { name: 'Present', exact: true });
  const exitShow = page.getByRole('button', { name: 'Exit', exact: true });
  for (let i = 0; i < 3 && (await exitShow.count()) === 0; i++) await present.click();
  await expect(exitShow).toBeVisible();
  await expect(page.getByRole('dialog')).toContainText('1 / 2');
  await page.keyboard.press('ArrowRight');
  await expect(page.getByRole('dialog')).toContainText('2 / 2');
  await page.keyboard.press('Escape');
  await expect(exitShow).toHaveCount(0);

  // PowerPoint download from the deck page carries the typed title.
  const downloadPromise = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Download PowerPoint' }).click();
  const download = await downloadPromise;
  expect(download.suggestedFilename()).toContain('.pptx');
  const buffer = await download.path();
  expect(buffer).toBeTruthy();
  const { unzipSync, strFromU8 } = await import('fflate');
  const { readFileSync } = await import('node:fs');
  const zip = unzipSync(new Uint8Array(readFileSync(buffer as string)));
  const slide1 = zip['ppt/slides/slide1.xml'] ? strFromU8(zip['ppt/slides/slide1.xml'] as Uint8Array) : '';
  expect(slide1).toContain('My handmade talk');

  // Delete asks first; Undo restores the deck.
  await pickMore(page, 'My handmade talk', 'Delete presentation');
  await expect(page.getByText(/Delete this presentation/)).toBeVisible();
  await page.getByRole('button', { name: 'Delete', exact: true }).click();
  await page.goto('/#/notes');
  const after = notesRegion(page);
  await expect(after.getByText('My handmade talk', { exact: true })).toHaveCount(0);
  await page.locator('.toast').getByRole('button', { name: 'Undo' }).click();
  await expect(after.getByText('My handmade talk', { exact: true })).toBeVisible();
});

test('presentation: the deck page folder picker moves it, and the move sticks', async ({ page }) => {
  await seedLibrary(page);
  await page.goto('/#/deck/decklib0001');
  await page.getByLabel('Folder').selectOption('folder002');
  await page.goto('/#/notes');
  const notes = notesRegion(page);
  await notes.getByRole('button', { name: 'Science folder', exact: true }).click();
  await notes.getByRole('button', { name: 'Cells inner', exact: true }).click();
  await expect(page.getByRole('main').getByText('Cell slides', { exact: true })).toBeVisible();
});

test('notes: nested folder made inside a folder, breadcrumbs walk back up, a new note lands inside', async ({ page }) => {
  await seedLibrary(page);
  await page.goto('/#/notes');
  const notes = notesRegion(page);
  await notes.getByRole('button', { name: 'Science folder', exact: true }).click();
  await notes.getByRole('button', { name: 'Add', exact: true }).click();
  await notes.getByRole('menuitem', { name: 'Folder' }).click();
  await notes.getByLabel('Folder name').fill('Deep folder');
  await notes.getByLabel('Folder name').press('Enter');
  await expect(notes.getByText('Deep folder', { exact: true })).toBeVisible();

  await notes.getByRole('button', { name: 'Deep folder', exact: true }).click();
  // Breadcrumb: Notes / Science folder / Deep folder (Deep is current).
  const crumbs = page.getByRole('navigation', { name: 'Breadcrumb' });
  await expect(crumbs.getByRole('button', { name: 'Science folder' })).toBeVisible();
  await expect(crumbs.getByText('Deep folder')).toBeVisible();

  await page.locator('main').getByRole('button', { name: 'Add', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Note' }).click();
  await expect(page.getByLabel('Note title')).toBeVisible();
  await page.getByLabel('Note title').fill('Deep note');
  await page.goto('/#/notes');
  await notes.getByRole('button', { name: 'Science folder', exact: true }).click();
  await notes.getByRole('button', { name: 'Deep folder', exact: true }).click();
  await expect(page.getByRole('main').getByText('Deep note', { exact: true })).toBeVisible();

  // The Notes crumb returns to the top level.
  await page.getByRole('navigation', { name: 'Breadcrumb' }).getByRole('button', { name: 'Notes' }).click();
  await expect(page.getByRole('main').getByText('Rich markdown note', { exact: true })).toBeVisible();
});

test('every item type moves into the inner folder from its own menu', async ({ page }) => {
  await seedLibrary(page);
  const moveItem = async (title: string) => {
    // Every item's ⋯ menu carries Move, opening a folder popover.
    await pickMore(page, title, `Move to folder: ${title}`);
    await page.getByRole('main').getByLabel(`Folder for ${title}`).selectOption('folder002');
    await expect(page.locator('.toast')).toContainText(new RegExp(`Moved ${title} to .*Cells inner`));
  };
  await page.goto('/#/notes');
  await moveItem('Rich markdown note');
  await moveItem('Cell slides');
  await page.goto('/#/sets');
  await moveItem('Cell quiz');
  await moveItem('Photosynthesis set');

  // The folder shows its notes and slides, and says what it keeps in Study.
  await page.goto('/#/notes');
  const notes = notesRegion(page);
  await notes.getByRole('button', { name: 'Science folder', exact: true }).click();
  await notes.getByRole('button', { name: 'Cells inner', exact: true }).click();
  for (const title of ['Rich markdown note', 'Cell slides']) await expect(notes.getByText(title, { exact: true })).toBeVisible();
  await notes.getByRole('button', { name: '1 set and 1 quiz in Study' }).click();
  await expect(page).toHaveURL(/#\/sets\/folder002$/);
  const sets = setsRegion(page);
  for (const title of ['Cell quiz', 'Photosynthesis set']) await expect(sets.getByText(title, { exact: true })).toBeVisible();
  await expect(sets.getByText('Zoology set for sorting', { exact: true })).toHaveCount(0);
});

test('notes hold no sets, sets hold no notes; folder rename and delete keep items', async ({ page }) => {
  await seedLibrary(page);
  await page.goto('/#/sets');
  const sets = setsRegion(page);
  // Sort A-Z: Photosynthesis set comes before Zoology set.
  await sets.locator('label.sort-pick select').last().selectOption('az');
  const photoBox = await sets.getByText('Photosynthesis set', { exact: true }).boundingBox();
  const zooBox = await sets.getByText('Zoology set for sorting', { exact: true }).boundingBox();
  expect(photoBox).toBeTruthy();
  expect(zooBox).toBeTruthy();
  // Tiles run left to right, then down.
  expect(zooBox!.y * 10_000 + zooBox!.x).toBeGreaterThan(photoBox!.y * 10_000 + photoBox!.x);
  for (const title of ['Rich markdown note', 'Cell slides']) await expect(sets.getByText(title, { exact: true })).toHaveCount(0);

  // Presentations sit under the notes, in a section of their own.
  await page.goto('/#/notes');
  const notes = notesRegion(page);
  await expect(notes.getByRole('heading', { name: 'Presentations' })).toBeVisible();
  await expect(notes.getByText('Cell slides', { exact: true })).toBeVisible();
  for (const title of ['Photosynthesis set', 'Cell quiz']) await expect(notes.getByText(title, { exact: true })).toHaveCount(0);

  // Rename the folder from its actions menu; the new name sticks.
  await notes.getByRole('button', { name: 'More actions for Science folder' }).click();
  await notes.getByRole('menuitem', { name: 'Rename' }).click();
  await notes.getByLabel('Rename Science folder').fill('Science renamed');
  await notes.getByLabel('Rename Science folder').press('Enter');
  await expect(notes.getByText('Science renamed', { exact: true })).toBeVisible();

  // Delete the folder (immediate, with Undo): its child folder surfaces at the top level.
  await notes.getByRole('button', { name: 'More actions for Science renamed' }).click();
  await notes.getByRole('menuitem', { name: 'Delete' }).click();
  await expect(page.locator('.toast')).toContainText('Deleted folder Science renamed.');
  await expect(notes.getByText('Science renamed', { exact: true })).toHaveCount(0);
  await expect(notes.getByText('Cells inner', { exact: true })).toBeVisible();
});

test('sets: bulk-select two, move them together, bulk-delete them, Undo restores both', async ({ page }) => {
  await seedLibrary(page);
  await page.goto('/#/sets');
  const sets = setsRegion(page);
  await sets.getByLabel('Select Photosynthesis set').check();
  await sets.getByLabel('Select Zoology set for sorting').check();
  await expect(page.getByText('2 selected')).toBeVisible();

  await page.getByRole('button', { name: 'Move to…' }).click();
  await page.getByLabel('Move selected sets to folder').selectOption('folder001');
  await expect(page.locator('.toast')).toContainText('Moved 2 sets to Science folder.');

  await sets.getByLabel('Folder', { exact: true }).selectOption('folder001');
  await expect(page).toHaveURL(/#\/sets\/folder001$/);
  await expect(sets.getByText('Photosynthesis set', { exact: true })).toBeVisible();
  await expect(sets.getByText('Zoology set for sorting', { exact: true })).toBeVisible();

  await sets.getByLabel('Select Photosynthesis set').check();
  await sets.getByLabel('Select Zoology set for sorting').check();
  await page.getByRole('button', { name: 'Delete', exact: true }).click();
  await expect(sets.getByText('Photosynthesis set', { exact: true })).toHaveCount(0);
  await page.locator('.toast').getByRole('button', { name: 'Undo' }).click();
  await expect(sets.getByText('Photosynthesis set', { exact: true })).toBeVisible();
  await expect(sets.getByText('Zoology set for sorting', { exact: true })).toBeVisible();
});
