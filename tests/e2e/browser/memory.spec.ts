import { expect, test } from '@playwright/test';
import { expectNoHorizontalScroll, seedLibrary } from './helpers';

test.use({ launchOptions: { args: ['--mute-audio'] } });

test('Match face down: flip a seeded set to the finish screen at phone width', async ({ page }) => {
  // The game never plays sound; stub speech and media playback anyway so no
  // browser run in this repo can make noise.
  await page.addInitScript(() => {
    try {
      Object.defineProperty(window, 'speechSynthesis', {
        value: { speak: () => undefined, cancel: () => undefined, getVoices: () => [] },
        configurable: true
      });
    } catch {
      // The property may already be set; the game never speaks.
    }
    HTMLMediaElement.prototype.play = () => Promise.resolve();
  });
  await seedLibrary(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/#/set/abc123d4/memory');
  await page.getByRole('button', { name: 'Start game' }).click();

  const tiles = page.locator('.memory-tile');
  const count = await tiles.count();
  expect(count).toBeGreaterThanOrEqual(6);
  expect(count % 2).toBe(0);
  await expectNoHorizontalScroll(page, 'Match, tiles face down');

  // Pairs are on the client by design in a game mode (SEC-1), so the test
  // pairs tiles by their card id, the way a player who remembers would.
  const ids = await tiles.evaluateAll((els) => els.map((el) => el.getAttribute('data-card-id')));
  const byId = new Map<string, number[]>();
  ids.forEach((id, index) => {
    if (!id) return;
    const pair = byId.get(id) ?? [];
    pair.push(index);
    byId.set(id, pair);
  });
  for (const pair of byId.values()) {
    await tiles.nth(pair[0]!).click();
    await tiles.nth(pair[1]!).click();
  }

  await expect(page.getByRole('button', { name: 'Play again' })).toBeVisible();
  await expect(page.getByText(/moves/)).toBeVisible();
  await expectNoHorizontalScroll(page, 'Match finish screen');
});
