import { expect, test } from '@playwright/test';
import { goStudy, seedLibrary, SEED, studyTile } from './helpers';
import { encodeShareItem } from '../../../src/client/share';

/**
 * Sharing a set by link (#291): the set page makes a link with the content
 * in its fragment, a fresh browser context (no library, no account) opens
 * it to a preview, saves a copy under a new id and studies it.
 * Browsers run headless and silent: no audio, no speech.
 */

test.use({ launchOptions: { args: ['--mute-audio'] } });

function silence(page: Parameters<typeof seedLibrary>[0]): void {
  void page.addInitScript(() => {
    const w = window as unknown as {
      speechSynthesis?: unknown;
      HTMLMediaElement: typeof HTMLMediaElement;
    };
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
}

test('shares a set by link; a fresh context previews, saves a copy and studies it', async ({ page }) => {
  silence(page);
  await seedLibrary(page);
  await page.goto(`/#/set/${SEED.setId}`);
  await expect(page.getByRole('heading', { name: SEED.setTitle })).toBeVisible();

  await page.getByRole('button', { name: 'Share link', exact: true }).click();
  const link = page.getByRole('textbox', { name: 'Share link' });
  await expect(link).toHaveCount(1);
  const url = await link.inputValue();
  expect(url).toContain('#/shared/v1.');
  await expect(page.getByText(/Anyone with this link can see this set/)).toBeVisible();
  await expect(page.getByText(/isn.t stored anywhere/)).toBeVisible();

  // A fresh context has its own empty library: the link alone must be enough.
  const browser = page.context().browser();
  if (!browser) throw new Error('no browser');
  const fresh = await browser.newContext();
  const visitor = await fresh.newPage();
  silence(visitor);
  await visitor.goto(url);
  await expect(visitor.getByRole('heading', { name: SEED.setTitle })).toBeVisible();
  await expect(visitor.getByText(/Anyone with this link can see this set/)).toBeVisible();
  await expect(visitor.getByText('Chlorophyll').first()).toBeVisible();

  await visitor.getByRole('button', { name: 'Save to my library' }).click();
  await expect(visitor.getByRole('button', { name: 'Saved to your library' })).toBeVisible();

  // Study now opens the Study page for the saved copy, which has a new id (the
  // library store may be IndexedDB, so it is checked through the app).
  await visitor.getByRole('button', { name: 'Study now' }).click();
  await visitor.waitForURL(/#\/study$/);
  await expect(visitor.locator('.study-source-name')).toHaveText(SEED.setTitle);
  await studyTile(visitor, 'Flashcards').click();
  await visitor.waitForURL(new RegExp(`#/set/(?!${SEED.setId})[a-z0-9]{6,24}/flashcards$`));
  await expect(visitor.getByRole('region', { name: 'Flashcards' })).toBeVisible();
  await expect(visitor.getByText('Chlorophyll').first()).toBeVisible();

  // A tampered copy of the link is refused politely, not rendered.
  const at = Math.floor(url.length / 2);
  const tampered = `${url.slice(0, at)}${url[at] === 'A' ? 'B' : 'A'}${url.slice(at + 1)}`;
  await visitor.goto(tampered);
  await expect(visitor.getByRole('heading', { name: /can.t be opened/ })).toBeVisible();
  await expect(visitor.getByText(/damaged or incomplete/)).toBeVisible();

  await fresh.close();
});

test('a fresh signed-out copy preserves added, corrected and removed cards after reload', async ({ page }) => {
  await seedLibrary(page);
  await page.goto(`/#/set/${SEED.setId}`);
  const cards = page.locator('.set-cards');
  await expect(cards.getByRole('button', { name: 'Edit Oxygen' })).toBeVisible();

  // Persist changes through the real editor; the study store can use IndexedDB.
  await cards.getByRole('button', { name: 'Star Chlorophyll' }).click();
  await cards.getByRole('button', { name: 'Edit Chlorophyll' }).click();
  await cards.getByRole('textbox', { name: 'Definition' }).fill('Corrected study text');
  await cards.getByRole('button', { name: 'Save', exact: true }).click();
  await cards.getByRole('button', { name: 'Edit Oxygen' }).click();
  await cards.getByRole('button', { name: 'Delete', exact: true }).click();
  await cards.getByRole('button', { name: 'Delete card', exact: true }).click();
  await cards.getByRole('button', { name: 'Add card', exact: true }).click();
  await cards.getByRole('textbox', { name: 'Term' }).fill('Thylakoid');
  await cards.getByRole('textbox', { name: 'Definition' }).fill('Membranous compartment');
  await cards.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(cards.getByText('Thylakoid', { exact: true })).toBeVisible();
  await expect(cards.getByText('Corrected study text', { exact: true })).toBeVisible();
  await expect(cards.getByRole('button', { name: 'Edit Oxygen' })).toHaveCount(0);
  await expect(cards.getByRole('button', { name: 'Star Chlorophyll' })).toHaveAttribute('aria-pressed', 'true');
  await page.getByRole('button', { name: 'Share link', exact: true }).click();
  const url = await page.getByRole('textbox', { name: 'Share link' }).inputValue();
  const fresh = await page.context().browser()!.newContext();
  try {
    const visitor = await fresh.newPage();
    await visitor.goto(url);
    const preview = visitor.getByRole('region', { name: 'Flashcard preview' });
    await expect(preview.getByText('Corrected study text', { exact: true })).toBeVisible();
    await expect(preview.getByText('Thylakoid', { exact: true })).toBeVisible();
    await expect(preview.getByText('Oxygen', { exact: true })).not.toBeVisible();
    await expect(preview.getByText('absorbs sunlight', { exact: true })).not.toBeVisible();
    await expect(preview.getByText('Showing 3 of 3 flashcards.', { exact: false })).toBeVisible();
    await visitor.getByRole('button', { name: 'Save to my library' }).click();
    await visitor.getByRole('button', { name: 'Open the saved copy' }).click();
    await visitor.waitForURL(new RegExp(`#/set/(?!${SEED.setId})[a-z0-9]{6,24}$`));
    await visitor.reload();
    const list = visitor.locator('.set-cards');
    await expect(list.getByText('Corrected study text', { exact: true })).toBeVisible();
    await expect(list.getByText('Thylakoid', { exact: true })).toBeVisible();
    await expect(list.getByText('Oxygen', { exact: true })).toHaveCount(0);
    await expect(list.getByRole('button', { name: 'Star Chlorophyll' })).toHaveAttribute('aria-pressed', 'false');
    await goStudy(visitor);
    await studyTile(visitor, 'Flashcards').click();
    await expect(visitor.getByRole('region', { name: 'Flashcards' })).toBeVisible();
    await expect(visitor.locator('.flash-count')).toHaveText('1 / 3');
  } finally {
    await fresh.close();
  }
});

for (const width of [390, 1280]) {
  test(`shared note keeps long unbroken text within a ${width}px viewport`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 });
    const title = 'W'.repeat(120);
    const body = 'longword'.repeat(180);
    const encoded = encodeShareItem({ kind: 'note', title, body }, '');
    if (!encoded.ok) throw new Error('Expected an encodable sample note');
    await page.goto(encoded.url);
    await expect(page.getByRole('heading', { name: title })).toBeVisible();
    await expect(page.getByText(body, { exact: true })).toBeVisible();
    const { scrollWidth, clientWidth } = await page.evaluate(() => ({
      scrollWidth: document.documentElement.scrollWidth,
      clientWidth: document.documentElement.clientWidth
    }));
    expect(scrollWidth).toBeLessThanOrEqual(clientWidth);
    await page.getByRole('button', { name: 'Save to my library' }).click();
    await expect(page.getByRole('button', { name: 'Saved to your library' })).toBeVisible();
  });
}
