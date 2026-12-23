import { expect, test } from '@playwright/test';
import { SEED, seedLibrary } from './helpers';

test.use({ isMobile: true, hasTouch: true });

for (const viewport of [{ width: 320, height: 568 }, { width: 375, height: 667 }, { width: 568, height: 240 }]) {
  test(`Cards toolbar stays reachable at ${viewport.width}×${viewport.height}`, async ({ page }) => {
    await page.setViewportSize(viewport);
    await seedLibrary(page);
    for (const [id, title] of [['sample000', 'Cellular respiration'], [SEED.setId, SEED.setTitle]]) {
      await page.goto(`/#/set/${id}`);
      const add = page.getByRole('button', { name: 'Add card', exact: true });
      const more = page.getByRole('button', { name: `More for ${title}`, exact: true });
      await expect(add).toBeVisible();
      await expect(more).toBeVisible();
      await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(viewport.width);
      for (const control of [add, more]) {
        const box = await control.boundingBox();
        expect(box).not.toBeNull();
        expect(box!.x).toBeGreaterThanOrEqual(0);
        expect(box!.x + box!.width).toBeLessThanOrEqual(viewport.width + 1);
      }
      await more.tap();
      await expect(page.getByRole('menu')).toBeVisible();
      await page.keyboard.press('Escape');
      await add.tap();
      await expect(page.getByRole('textbox', { name: 'Term' })).toBeVisible();
      await page.getByRole('button', { name: 'Cancel', exact: true }).tap();
    }
  });
}
