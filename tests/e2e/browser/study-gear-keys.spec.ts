import { expect, test } from '@playwright/test';

for (const [width, height] of [[320, 568], [568, 320], [1280, 800]]) {
  test(`study shortcuts resume after closing gear at ${width}×${height}`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await page.goto('/');
    await page.getByRole('button', { name: 'Try the sample' }).click();
    for (const mode of ['flashcards', 'learn'] as const) {
      await page.goto(`/#/set/sample000/${mode}`);
      const gear = page.locator('.play-bar').getByRole('button', { name: 'Settings' });
      await expect(gear).toBeVisible();
      if (mode === 'flashcards') await page.getByRole('button', { name: 'Flip card' }).click();
      await gear.click();
      const panel = page.getByRole('region', { name: 'Settings' });
      await expect(panel).toBeVisible();
      const before = await page.locator('.play-count').innerText();
      await page.keyboard.press(mode === 'flashcards' ? 'ArrowRight' : '1');
      await expect(page.locator('.play-count')).toHaveText(before);
      await expect(page.locator('.play-verdict')).toHaveCount(0);
      await panel.getByRole('button', { name: 'Done' }).click();
      await expect(gear).toBeFocused();
      // Space/Enter still activates the gear, rather than grading a card.
      await page.keyboard.press('Enter');
      await expect(panel).toBeVisible();
      await panel.getByRole('button', { name: 'Done' }).click();
      if (width < 650) {
        await page.locator('.play-menu-btn').click();
        await expect(page.getByRole('dialog', { name: 'Menu' })).toBeVisible();
        await page.keyboard.press(mode === 'flashcards' ? 'ArrowRight' : '1');
        await expect(page.locator('.play-count')).toHaveText(before);
        await expect(page.locator('.play-verdict')).toHaveCount(0);
        await page.keyboard.press('Escape');
        await expect(page.getByRole('dialog', { name: 'Menu' })).toHaveCount(0);
      }
      // Reopen, so closing reliably restores focus to the gear.
      await gear.click();
      await panel.getByRole('button', { name: 'Done' }).click();
      await expect(gear).toBeFocused();
      await page.keyboard.press(mode === 'flashcards' ? 'ArrowRight' : '1');
      if (mode === 'flashcards') await expect(page.locator('.play-count')).toHaveText('2 of 12');
      else await expect(page.locator('.play-verdict')).toBeVisible();
      await page.getByRole('button', { name: 'Back to Study' }).click();
      await expect(page).toHaveURL(/#\/study$/);
    }
  });
}
