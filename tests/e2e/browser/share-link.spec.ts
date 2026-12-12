import { expect, test } from '@playwright/test';
import { seedLibrary, SEED } from './helpers';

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

  // Study now opens the saved copy under a new id (the library store may be
  // IndexedDB, so the copy is checked through the app, not localStorage).
  await visitor.getByRole('button', { name: 'Study now' }).click();
  await visitor.waitForURL(new RegExp(`#/set/(?!${SEED.setId})[a-z0-9]{6,24}$`));
  expect(visitor.url()).not.toContain(SEED.setId);
  await expect(visitor.getByText(/3 cards/)).toBeVisible();
  await visitor.getByRole('button', { name: /Flashcards/ }).click();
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
