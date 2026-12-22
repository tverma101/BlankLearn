import { expect, test, type Page } from '@playwright/test';
import { NOTES, createSetViaHome, openMode, setHash, silence } from './study-helpers';
import { pickMore } from './helpers';

test.beforeEach(async ({ page }) => {
  await silence(page);
});

test('editing the notes updates the cards', async ({ page }) => {
  const { setId } = await createSetViaHome(page);
  await page.goto(`/${setHash(setId)}`);
  await page.getByRole('button', { name: 'Edit notes' }).click();
  const notesBox = page.getByLabel('Your notes');
  await expect(notesBox).toBeVisible();
  await notesBox.fill(NOTES.replace('released from water during photosynthesis', 'released when water splits'));
  await page.getByRole('button', { name: 'Save notes' }).click();

  await expect(page.locator('.set-cards')).toContainText('released when water splits');
  await expect(page.locator('.set-cards')).not.toContainText('released from water during photosynthesis');
});

test('card editor adds a card', async ({ page }) => {
  const { setId } = await createSetViaHome(page);
  await page.goto(`/${setHash(setId)}`);
  await page.getByRole('button', { name: 'Add card' }).click();
  await page.getByLabel('Term').fill('Vacuole');
  await page.getByLabel('Definition').fill('stores water and salts');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByRole('heading', { name: /Cards 6/ })).toBeVisible();
  await expect(page.locator('.set-cards')).toContainText('Vacuole');

  await openMode(page, setId, 'flashcards');
  await expect(page.locator('.play-count')).toHaveText('1 of 6');
});

test('card editor edits a definition', async ({ page }) => {
  const { setId } = await createSetViaHome(page);
  await page.goto(`/${setHash(setId)}`);
  await page.getByRole('button', { name: 'Edit Stomata', exact: true }).click();
  await page.getByLabel('Definition').fill('open pores for gas exchange');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.locator('.set-cards')).toContainText('open pores for gas exchange');
  await expect(page.getByRole('heading', { name: /Cards 5/ })).toBeVisible();
});

test('deleting a card asks first, then Undo brings it back', async ({ page }) => {
  const { setId } = await createSetViaHome(page);
  await page.goto(`/${setHash(setId)}`);
  await page.getByRole('button', { name: 'Edit Glucose', exact: true }).click();
  await page.locator('.card-row-edit').getByRole('button', { name: 'Delete', exact: true }).click();
  await page.locator('.card-row-edit').getByRole('button', { name: 'Delete card' }).click();
  await expect(page.getByRole('heading', { name: /Cards 4/ })).toBeVisible();
  await expect(page.locator('.set-cards')).toContainText('Deleted “Glucose”.');

  await page.locator('.set-cards').getByRole('button', { name: 'Undo' }).click();
  await expect(page.getByRole('heading', { name: /Cards 5/ })).toBeVisible();
  await expect(page.locator('.set-cards')).toContainText('Glucose');
});

test('starring a card on the set page persists', async ({ page }) => {
  const { setId } = await createSetViaHome(page);
  await page.goto(`/${setHash(setId)}`);
  const star = page.getByRole('button', { name: 'Star Glucose' });
  await star.click();
  await expect(star).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByRole('heading', { name: /Cards 5 · 1 starred/ })).toBeVisible();
  await page.reload();
  await expect(page.getByRole('button', { name: 'Star Glucose' })).toHaveAttribute('aria-pressed', 'true');
});

test('moving a set into a new folder from the set page', async ({ page }) => {
  const { setId } = await createSetViaHome(page);
  await page.goto(`/${setHash(setId)}`);
  const folderSelect = page.getByLabel('Folder');
  await folderSelect.selectOption({ label: 'New folder…' });
  await page.getByLabel('New folder name').fill('Biology');
  await page.getByRole('button', { name: 'Create folder' }).click();
  await expect(folderSelect).not.toHaveValue('');

  await page.goto('/#/notes');
  await page.getByRole('main').getByRole('button', { name: 'Biology', exact: true }).click();
  await page.getByRole('button', { name: '1 set in Study' }).click();
  await expect(page.locator('main')).toContainText('Photosynthesis basics');
});

test('Share link makes a link that opens the set fresh', async ({ page }) => {
  const { setId } = await createSetViaHome(page);
  await page.goto(`/${setHash(setId)}`);
  await page.getByRole('button', { name: 'Share link', exact: true }).click();
  const link = page.getByRole('textbox', { name: 'Share link' });
  await expect(link).toBeVisible();
  const url = await link.inputValue();
  expect(url).toContain('#/shared/v1.');

  const browser = page.context().browser();
  if (!browser) throw new Error('no browser');
  const fresh = await browser.newContext();
  const visitor = await fresh.newPage();
  await silence(visitor);
  await visitor.goto(url);
  await expect(visitor.getByRole('heading', { name: 'Photosynthesis basics' })).toBeVisible();
  await fresh.close();
});

test('deleting a set from Sets and quizzes offers Undo, and Undo restores it', async ({ page }) => {
  await createSetViaHome(page);
  await page.goto('/#/sets');
  const row = page.locator('.library-row', { hasText: 'Photosynthesis basics' }).first();
  await row.scrollIntoViewIfNeeded();
  await row.hover();
  await pickMore(page, 'Photosynthesis basics', 'Delete Photosynthesis basics');
  await expect(page.getByText(/Deleted Photosynthesis basics\./)).toBeVisible();
  await expect(page.locator('.library-row', { hasText: 'Photosynthesis basics' })).toHaveCount(0);

  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await expect(page.locator('.library-row', { hasText: 'Photosynthesis basics' })).toBeVisible();
});

const PNG_8X8 = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAgAAAAIAQMAAAD+wSzIAAAABlBMVEX///+/v7+jQ3Y5AAAADklEQVQI12P4AIX8EAgALgAD/aNpbtEAAAAASUVORK5CYII=',
  'base64'
);

test('the occlusion maker turns a drawn box into a card', async ({ page }) => {
  const { setId } = await createSetViaHome(page);
  await page.goto(`/${setHash(setId)}`);
  await page.getByRole('button', { name: 'Image occlusion' }).click();
  await page.getByLabel('Occlusion image file').setInputFiles({ name: 'cells.png', mimeType: 'image/png', buffer: PNG_8X8 });
  const wrap = page.locator('.occlusion-surface');
  await expect(wrap.locator('img.occlusion-img')).toBeVisible();
  const box = await wrap.boundingBox();
  expect(box).toBeTruthy();
  await page.mouse.move(box!.x + box!.width * 0.15, box!.y + box!.height * 0.2);
  await page.mouse.down();
  await page.mouse.move(box!.x + box!.width * 0.65, box!.y + box!.height * 0.6, { steps: 6 });
  await page.mouse.up();
  await page.locator('.occlusion-labels input').fill('Chloroplast');
  await page.getByRole('button', { name: /Add 1 card/ }).click();
  await expect(page.getByRole('heading', { name: /Cards 6/ })).toBeVisible();

  await openMode(page, setId, 'flashcards');
  await expect(page.locator('.play-count')).toHaveText('1 of 6');
});
